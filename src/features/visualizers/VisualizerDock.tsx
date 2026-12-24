import {
 Component,
 useCallback,
 useEffect,
 useId,
 useLayoutEffect,
 useMemo,
 useRef,
 useState,
 type CSSProperties,
 type KeyboardEvent as ReactKeyboardEvent,
 type PointerEvent as ReactPointerEvent,
 type ReactNode
} from 'react'
import {
 BaseEdge,
 Handle,
 Position,
 getBezierPath,
 useReactFlow,
 useViewportStore,
 type Edge,
 type EdgeProps,
 type Node,
 type NodeProps,
 type XYPosition
} from '@xyflow/react'
import {
 Activity,
 CircleAlert,
 ChartGantt,
 EyeOff,
 FileStack,
 GripVertical,
 Maximize2,
 Minimize2,
 MoveDiagonal2,
 Pin,
 Workflow,
 X,
 type LucideIcon
} from 'lucide-react'
import {descriptive, hub, sizes, type Layout} from '../mission-map/mapGraph'
import {MIN_ZOOM} from '../mission-map/zoom'
import {taskInk} from '../../shared/task-ink'
import {STATUS_FILTERS, isStatusFilter, resolveScope, reveal as revealNode, type StatusFilter} from './visualizer-scope'
import './visualizer-dock.css'

export type View = 'flow' | 'timeline' | 'files'
type Rect = {x: number; y: number; w: number; h: number}
// mode:'all' follows every current thread of this project. It is presentation
// only: the board, controller and scheduler never see it.
type Win = {id: string; view: View; ids: string[]; rect: Rect; pinned: boolean; z: number; mode?: 'all'; status?: StatusFilter}
// The board fields this hook reads. Tasks and runs keep their other board fields.
type DockBoard = {name: string; tasks: {id: string}[]; runs: {task?: string; live?: boolean}[]}
type BoardProps = {
 board: DockBoard
 panel: {current: HTMLDivElement | null}
 tasks: any[]
 positions: Layout
 moving: Set<string>
 reduced: boolean
 renderChart: (view: View, ids: string[]) => ReactNode
 notify: (text: string) => void
}

const VIEWS: {key: View; label: string; icon: LucideIcon}[] = [
 {key: 'flow', label: 'Thread flow', icon: Workflow},
 {key: 'timeline', label: 'Run timeline', icon: ChartGantt},
 {key: 'files', label: 'File activity', icon: FileStack}
]
const MAX_WINDOWS = 4
const WIDTH = 680,
 HEIGHT = 598
const MIN_W = 332,
 MIN_H = 398
const MAX_IDS = 40,
 MAX_COORD = 1000000,
 MAX_RAW = 20000,
 MAX_OPTIONS = 250
const ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,63}$/
const STORAGE_PREFIX = 'orbit.visualizers.v1.'
let serial = 0
const nextId = () => 'viz-' + (++serial).toString(36)
const memory = new Map<string, string>()
const isView = (value: unknown): value is View => value === 'flow' || value === 'timeline' || value === 'files'
const viewName = (view: View) => VIEWS.find(v => v.key === view)?.label || 'Thread flow'
const clamp = (n: number, min: number, max: number) => Math.min(Math.max(n, min), Math.max(min, max))
const finite = (n: unknown): n is number => typeof n === 'number' && Number.isFinite(n)

function rank(wins: Win[]): Win[] {
 const order = [...wins].sort((a, b) => a.z - b.z)
 return wins.map(w => {
  const z = order.indexOf(w) + 1
  return w.z === z ? w : {...w, z}
 })
}

function cleanIds(value: unknown): string[] {
 if (!Array.isArray(value)) return []
 const out: string[] = []
 for (const id of value) {
  if (typeof id === 'string' && ID_PATTERN.test(id) && !out.includes(id)) out.push(id)
  if (out.length >= MAX_IDS) break
 }
 return out
}

function fnv(text: string, seed: number) {
 let h = seed >>> 0
 for (let i = 0; i < text.length; i++) {
  h ^= text.charCodeAt(i)
  h = Math.imul(h, 16777619) >>> 0
 }
 return h.toString(16).padStart(8, '0')
}

// Keys are derived from the project label, never from its location on disk.
const storageKey = (project: string) => (project ? STORAGE_PREFIX + fnv(project, 0x811c9dc5) + fnv(project, 0x9747b28c) : '')

function readRaw(key: string): string | null {
 const cached = memory.get(key)
 if (cached !== undefined) return cached
 try {
  return localStorage.getItem(key)
 } catch {
  return null
 }
}

function writeRaw(key: string, value: string) {
 memory.set(key, value)
 try {
  if (value) localStorage.setItem(key, value)
  else localStorage.removeItem(key)
 } catch {
  /* Denied or full storage keeps the in-memory copy for this session. */
 }
}

// Place charts beside their sources in graph coordinates. Keep manual positions
// intact when the map changes. Never include these rectangles in the task layout.
function place(anchors: Rect[], taken: Rect[]): Rect {
 let x = anchors.length ? Math.max(...anchors.map(r => r.x + r.w)) + 68 : 400
 const top = anchors.length ? Math.min(...anchors.map(r => r.y)) : 0
 const bottom = anchors.length ? Math.max(...anchors.map(r => r.y + r.h)) : HEIGHT
 const y = Math.round((top + bottom - HEIGHT) / 2)
 const intersects = (r: Rect) => x < r.x + r.w + 36 && x + WIDTH + 36 > r.x && y < r.y + r.h + 24 && y + HEIGHT + 24 > r.y
 let hit = taken.find(intersects)
 while (hit) {
  x = hit.x + hit.w + 68
  hit = taken.find(intersects)
 }
 return {x, y, w: WIDTH, h: HEIGHT}
}

function load(project: string, anchors: Rect[]): Win[] {
 const raw = readRaw(storageKey(project))
 if (!raw || raw.length > MAX_RAW) return []
 let data: any
 try {
  data = JSON.parse(raw)
 } catch {
  return []
 }
 if (!data || ![1, 2].includes(data.v) || !Array.isArray(data.wins)) return []
 const wins: Win[] = []
 for (const item of data.wins.slice(0, MAX_WINDOWS)) {
  if (!item || !isView(item.view) || ![item.x, item.y, item.w, item.h].every(finite)) continue
  // v1 positions were screen pixels. Preserve the charts, scopes and pins,
  // but allocate real graph positions instead of projecting stale viewport pixels.
  const rect =
   data.v === 1
    ? place(anchors, [...anchors, ...wins.map(w => w.rect)])
    : {
       x: clamp(item.x, -MAX_COORD, MAX_COORD),
       y: clamp(item.y, -MAX_COORD, MAX_COORD),
       w: clamp(item.w, MIN_W, 2400),
       h: clamp(item.h, MIN_H, 1800)
      }
  const all = item.mode === 'all'
  wins.push({
   id: nextId(),
   view: item.view,
   ids: all ? [] : cleanIds(item.ids),
   pinned: item.pinned === true,
   rect,
   z: wins.length + 1,
   ...(all ? {mode: 'all' as const} : {}),
   ...(all && isStatusFilter(item.status) ? {status: item.status} : {})
  })
 }
 return wins
}

function persist(project: string, wins: Win[]) {
 const key = storageKey(project)
 if (!key) return
 const value = wins.length
  ? JSON.stringify({
     v: 2,
     wins: [...wins]
      .sort((a, b) => a.z - b.z)
      .map(w => ({
       view: w.view,
       ids: w.ids.slice(0, MAX_IDS),
       x: w.rect.x,
       y: w.rect.y,
       w: w.rect.w,
       h: w.rect.h,
       pinned: w.pinned,
       // Additive fields. Older builds ignore them and read ids:[] as All threads.
       ...(w.mode === 'all' ? {mode: 'all'} : {}),
       ...(w.mode === 'all' && w.status ? {status: w.status} : {})
      }))
    })
  : ''
 if (value.length > MAX_RAW || readRaw(key) === value) return
 writeRaw(key, value)
}

function titleOf(task: any) {
 const title = typeof task?.title === 'string' ? task.title.trim() : ''
 return title ? title.slice(0, 90) : 'Untitled task'
}

class ChartBoundary extends Component<{reset: string; children: ReactNode}, {failed: boolean}> {
 state = {failed: false}
 static getDerivedStateFromError() {
  return {failed: true}
 }
 componentDidUpdate(prev: {reset: string}) {
  if (prev.reset !== this.props.reset && this.state.failed) this.setState({failed: false})
 }
 render() {
  return this.state.failed ? (
   <div className="vdock-fallback" role="alert">
    <CircleAlert />
    This view could not be displayed.
   </div>
  ) : (
   this.props.children
  )
 }
}

type Options = {id: string; title: string}[]
// What a follow-all node currently shows. chart is the scope given to the
// charts: [] (all threads) unless filters hide some of them.
type Coverage = {follow: boolean; shown: number; hidden: number; chart: string[]}
type VizData = {
 win: Win
 label: string
 options: Options
 active: boolean
 live: number
 coverage: Coverage
 renderChart: BoardProps['renderChart']
 activate: () => void
 patch: (change: Partial<Win>) => void
 reveal: () => void
 close: () => void
 expand: () => void
 resizing: (busy: boolean) => void
}
export type VisualNode = Node<VizData, 'visualizer'>

export function Observation(props: EdgeProps) {
 // useVisualizers gives every observation edge its data. Without it there is nothing to draw.
 const data = props.data
 if (!data) return null
 const targetX = props.targetX + 6,
  targetY = props.targetY + Number(data.offset)
 const [path] = getBezierPath({...props, targetX, targetY})
 const color = String(data.color)
 const live = !!data.live
 return (
  <>
   <BaseEdge
    id={props.id}
    path={path}
    interactionWidth={16}
    style={{stroke: color, strokeOpacity: live ? 0.85 : 0.58, strokeWidth: 1.55, strokeDasharray: '1 5', strokeLinecap: 'round'}}
   />
   <circle cx={targetX} cy={targetY} r={5} fill={color} stroke="#0a141c" strokeWidth={1} pointerEvents="none" />
   {live && !data.reduced && (
    <g fill={color} className="viz-signal" pointerEvents="none">
     <circle r="7" opacity=".23" />
     <circle r="3" />
     <animateMotion dur="2.7s" repeatCount="indefinite" path={path} />
    </g>
   )}
  </>
 )
}

// Enlarges the hidden-thread chip as the map zooms out. Bucketed so panning
// and small zoom steps do not re-render the node.
const boostOf = (zoom: number) => (finite(zoom) && zoom > 0 ? clamp(Math.round((0.9 / zoom) * 4) / 4, 1, 3) : 1)

export function VisualizerNode({data}: NodeProps<VisualNode>) {
 const boost = useViewportStore(s => boostOf(s.transform[2]))
 return (
  <div className="vdock" style={{'--vdock-boost': boost} as CSSProperties}>
   <Handle type="target" id="watch" position={Position.Left} isConnectableStart={false} className="viz-input" title="Drag a task output here to follow it" />
   <VisualizerCard data={data} />
  </div>
 )
}

function VisualizerCard({data, expanded = false}: {data: VizData; expanded?: boolean}) {
 const {win, label, options, active, live, coverage, renderChart, activate, patch, reveal, close, expand, resizing} = data
 const {getZoom} = useReactFlow()
 const uid = useId()
 const {ids} = win
 const locked = win.pinned || expanded
 const follow = coverage.follow
 const scopeValue = follow && win.status ? '@' + win.status : !ids.length ? '*' : ids.length === 1 ? ids[0] : '~'
 const chartIds = follow ? coverage.chart : ids
 // Every followed thread is filtered out. An empty scope would mean all threads to the charts.
 const allHidden = follow && !coverage.shown && coverage.hidden > 0
 const hiddenText = coverage.hidden + ' hidden'
 const hiddenWhy = win.status ? 'Outside this view’s ' + win.status + ' filter or the map filters' : 'Hidden by map filters'
 function chooseScope(value: string) {
  if (value === '*') patch({ids: [], status: undefined})
  else if (value.startsWith('@')) {
   if (isStatusFilter(value.slice(1))) patch({ids: [], mode: 'all', status: value.slice(1) as StatusFilter})
  } else patch({ids: cleanIds([value]), mode: undefined, status: undefined})
 }
 const tabId = (v: View) => uid + '-tab-' + v
 const panelId = uid + '-panel'
 const resize = useRef<{pointer: number; x: number; y: number; zoom: number; rect: Rect} | null>(null)
 function changeSize(rect: Rect, w: number, h: number) {
  patch({rect: {...rect, w: clamp(Math.round(w), MIN_W, 2400), h: clamp(Math.round(h), MIN_H, 1800)}})
 }
 function begin(e: ReactPointerEvent<HTMLButtonElement>) {
  if (locked || !e.isPrimary || e.button !== 0) return
  e.preventDefault()
  e.currentTarget.setPointerCapture(e.pointerId)
  resize.current = {pointer: e.pointerId, x: e.clientX, y: e.clientY, zoom: getZoom(), rect: win.rect}
  resizing(true)
 }
 function drag(e: ReactPointerEvent<HTMLButtonElement>) {
  const g = resize.current
  if (!g || e.pointerId !== g.pointer) return
  changeSize(g.rect, g.rect.w + (e.clientX - g.x) / g.zoom, g.rect.h + (e.clientY - g.y) / g.zoom)
 }
 function end(e: ReactPointerEvent<HTMLButtonElement>) {
  if (e.pointerId !== resize.current?.pointer) return
  resize.current = null
  resizing(false)
 }
 function nudge(e: ReactKeyboardEvent, kind: 'move' | 'resize') {
  const d = ({ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1]} as Record<string, number[]>)[e.key]
  if (!d) return
  e.preventDefault()
  if (locked) return
  const step = e.shiftKey ? 64 : 16
  const r = win.rect
  if (kind === 'move') patch({rect: {...r, x: r.x + d[0] * step, y: r.y + d[1] * step}})
  else changeSize(r, r.w + d[0] * step, r.h + d[1] * step)
 }
 function tabKey(e: ReactKeyboardEvent) {
  const i = VIEWS.findIndex(v => v.key === win.view)
  const n =
   e.key === 'ArrowRight'
    ? (i + 1) % VIEWS.length
    : e.key === 'ArrowLeft'
      ? (i + VIEWS.length - 1) % VIEWS.length
      : e.key === 'Home'
        ? 0
        : e.key === 'End'
          ? VIEWS.length - 1
          : -1
  if (n < 0) return
  e.preventDefault()
  patch({view: VIEWS[n].key})
  requestAnimationFrame(() => document.getElementById(tabId(VIEWS[n].key))?.focus({preventScroll: true}))
 }
 return (
  <section
   data-vdock-window={win.id}
   tabIndex={-1}
   className={'vdock-win nokey nopan' + (active ? ' is-active' : '') + (win.pinned ? ' is-pinned' : '') + (expanded ? ' is-expanded' : '')}
   aria-label={'Activity visualizer · ' + label}
   aria-roledescription="visualizer node"
   onPointerDownCapture={activate}
   onFocus={activate}
   onContextMenu={e => {
    e.preventDefault()
    e.stopPropagation()
   }}>
   <header
    className="vdock-head"
    onDoubleClick={e => {
     if (!win.pinned && !(e.target as Element).closest('.nodrag')) expand()
    }}>
    <button
     type="button"
     className="vdock-btn vdock-grip"
     aria-label="Move window"
     aria-disabled={locked || undefined}
     aria-keyshortcuts="ArrowUp ArrowDown ArrowLeft ArrowRight"
     title={locked ? 'Position locked' : 'Drag or use arrow keys to move · Shift for larger steps'}
     onKeyDown={e => nudge(e, 'move')}>
     <GripVertical />
    </button>
    <span className="vdock-icon">
     <Activity />
    </span>
    <h2 className="vdock-title">Activity visualizer</h2>
    <select
     className="vdock-select nodrag nowheel"
     aria-label="Visualizer scope"
     title={'Scope · ' + label + (coverage.hidden ? ' · ' + hiddenText : '')}
     value={scopeValue}
     data-follow={follow ? 'all' : undefined}
     onChange={e => chooseScope(e.target.value)}>
     <option value="*">{follow && !win.status ? label : 'All threads'}</option>
     {follow &&
      STATUS_FILTERS.map(s => (
       <option key={s} value={'@' + s}>
        {win.status === s ? label : s + ' threads only'}
       </option>
      ))}
     {ids.length > 1 && <option value="~">{label}</option>}
     {ids.length === 1 && !options.some(o => o.id === ids[0]) && <option value={ids[0]}>{label}</option>}
     {options.map(o => (
      <option key={o.id} value={o.id}>
       {o.title}
      </option>
     ))}
    </select>
    <button
     type="button"
     className="vdock-btn nodrag"
     aria-label="Pin window"
     aria-pressed={win.pinned}
     title={win.pinned ? 'Unpin position and size' : 'Pin position and size'}
     onClick={() => patch({pinned: !win.pinned})}>
     <Pin />
    </button>
    <button
     type="button"
     className="vdock-btn nodrag"
     aria-label={expanded ? 'Restore window' : 'Expand window'}
     title={expanded ? 'Restore to map (Esc)' : 'Expand to fill map'}
     onClick={expand}>
     {expanded ? <Minimize2 /> : <Maximize2 />}
    </button>
    <button type="button" className="vdock-btn vdock-close nodrag" aria-label="Close visualizer" title="Close visualizer" onClick={close}>
     <X />
    </button>
   </header>
   {follow && coverage.hidden > 0 && (
    <div className="vdock-scope nodrag">
     <span className="vdock-chip" role="status" title={hiddenWhy}>
      <EyeOff aria-hidden="true" />
      {hiddenText}
     </span>
     <span className="vdock-scope-note">{hiddenWhy}</span>
     {!!win.status && (
      <button
       type="button"
       className="vdock-reveal"
       title={'Show all threads in this visualizer. Map filters stay as they are.'}
       aria-label={'Reveal threads hidden by this visualizer’s ' + win.status + ' filter'}
       onClick={reveal}>
       Reveal
      </button>
     )}
    </div>
   )}
   <div className="vdock-bar nodrag">
    <div className="vdock-tabs" role="tablist" aria-label="Visualizer views">
     {VIEWS.map(({key, icon: Icon, label}) => (
      <button
       type="button"
       key={key}
       role="tab"
       id={tabId(key)}
       className="vdock-tab"
       aria-selected={key === win.view}
       aria-controls={panelId}
       aria-label={label}
       title={label}
       tabIndex={key === win.view ? 0 : -1}
       onClick={() => patch({view: key})}
       onKeyDown={tabKey}>
       <Icon />
       <span>{label}</span>
      </button>
     ))}
    </div>
    <small className="vdock-live" data-live={!!live}>
     <Activity />
     {live ? live + ' active' : 'No active runs'}
    </small>
   </div>
   {/* On the map the wheel zooms the map, also over a chart. At full size it scrolls the chart. */}
   <div className={'vdock-body nodrag' + (expanded ? ' nowheel' : '')} role="tabpanel" id={panelId} aria-labelledby={tabId(win.view)} tabIndex={0}>
    {allHidden ? (
     <div className="vdock-fallback" role="status">
      <EyeOff />
      {'All ' + coverage.hidden + ' threads are hidden by filters.'}
     </div>
    ) : (
     <ChartBoundary reset={win.view + '|' + chartIds.join(',')}>{renderChart(win.view, chartIds)}</ChartBoundary>
    )}
   </div>
   {!locked && (
    <button
     type="button"
     className="vdock-resize nodrag"
     aria-label="Resize window"
     aria-keyshortcuts="ArrowUp ArrowDown ArrowLeft ArrowRight"
     title="Drag or use arrow keys to resize · Shift for larger steps"
     onPointerDown={begin}
     onPointerMove={drag}
     onPointerUp={end}
     onPointerCancel={end}
     onLostPointerCapture={end}
     onKeyDown={e => nudge(e, 'resize')}>
     <MoveDiagonal2 />
    </button>
   )}
  </section>
 )
}

// Viewer state belongs to this project in this browser. The task graph, its
// history, the scheduler and the server never receive these nodes or edges.
export function useVisualizers({board, panel, tasks, positions, moving, reduced, renderChart, notify}: BoardProps) {
 const {setViewport, fitView} = useReactFlow()
 const lookup = useMemo(() => new Map<string, any>(board.tasks.map(t => [t.id, t])), [board.tasks])
 const options = useMemo(() => board.tasks.slice(0, MAX_OPTIONS).map(t => ({id: t.id, title: titleOf(t)})), [board.tasks])
 const bounds = (id: string): Rect => {
  const size = id === hub ? sizes.hub : lookup.has(id) ? sizes.step : sizes.action
  return {...positions[id], w: size.width, h: size.height}
 }
 const occupied = Object.keys(positions).map(bounds)
 const [wins, setWins] = useState(() => load(board.name, occupied))
 const [expanded, setExpanded] = useState('')
 const [changing, setChanging] = useState(false)
 const latest = useRef(wins)
 // Stable for the hook's lifetime: it reads the list through the ref and only calls the state setter.
 const apply = useCallback((next: Win[]) => {
  latest.current = rank(next)
  setWins(latest.current)
 }, [])
 function update(id: string, patch: Partial<Win>) {
  apply(latest.current.map(w => (w.id === id ? {...w, ...patch} : w)))
 }
 useEffect(() => {
  const list = latest.current
  if (list.some(w => w.ids.some(id => !lookup.has(id)))) {
   apply(list.map(w => ({...w, ids: w.ids.filter(id => lookup.has(id))})))
  }
 }, [lookup, apply])
 useEffect(() => {
  if (!changing) persist(board.name, wins)
 }, [board.name, changing, wins])
 useEffect(() => {
  const save = () => persist(board.name, latest.current)
  window.addEventListener('pagehide', save)
  return () => {
   window.removeEventListener('pagehide', save)
   save()
  }
 }, [board.name])
 useLayoutEffect(() => {
  if (!expanded) return
  const map = panel.current?.querySelector<HTMLElement>('.react-flow')
  if (map) map.inert = true
  panel.current?.querySelector<HTMLElement>('.vdock-full .vdock-win')?.focus({preventScroll: true})
  const onEscape = (event: KeyboardEvent) => {
   if (event.key !== 'Escape') return
   event.stopPropagation()
   setExpanded('')
  }
  window.addEventListener('keydown', onEscape, true)
  return () => {
   window.removeEventListener('keydown', onEscape, true)
   if (map) map.inert = false
   panel.current?.querySelector<HTMLElement>('.react-flow [data-vdock-window="' + expanded + '"]')?.focus({preventScroll: true})
  }
 }, [expanded, panel])

 function show(rect: Rect) {
  requestAnimationFrame(() => {
   const el = panel.current
   if (!el) return
   const {clientWidth: w, clientHeight: h} = el
   if (!w || !h) return
   // Include the coordinator on compact maps. On sprawling graphs keep
   // the viewer readable, with its closest sources visible to the left.
   const left = w < 600 ? 56 : w < 940 ? 358 : 702
   const zoom = clamp(Math.min((w - 32) / (rect.w + left), (h - 82) / rect.h), MIN_ZOOM, 1.08)
   const graph = [...occupied, rect]
   const width = Math.max(...graph.map(r => r.x + r.w)) - Math.min(...graph.map(r => r.x))
   const height = Math.max(...graph.map(r => r.y + r.h)) - Math.min(...graph.map(r => r.y))
   if (latest.current.length === 1 && w >= 600 && Math.min((w - 40) / width, (h - 108) / height) >= zoom * 0.82) {
    void fitView({padding: {x: '3%', y: 55}, maxZoom: 1.08, minZoom: MIN_ZOOM})
    return
   }
   const right = Math.min(w - 16, (w + (rect.w + 665) * zoom) / 2)
   void setViewport({x: right - (rect.x + rect.w) * zoom, y: (h + 32) / 2 - (rect.y + rect.h / 2) * zoom, zoom})
  })
 }
 const has = (id: string) => latest.current.some(w => w.id === id)
 function open(input: string[], view: View = 'flow', focus = false, target?: string) {
  const requested = [...new Set(input)].filter(id => lookup.has(id))
  const ids = cleanIds(requested)
  if (ids.length < requested.length) {
   notify('Select up to ' + MAX_IDS + ' tasks or choose All threads.')
   return
  }
  const list = latest.current
  const byAge = [...list].sort((a, b) => a.z - b.z)
  const current = target ? list.find(w => w.id === target) : byAge.at(-1)
  if (focus && current) {
   update(current.id, {ids, z: MAX_WINDOWS + 1, ...(ids.length ? {mode: undefined, status: undefined} : {})})
   show(current.rect)
   return
  }
  const replace = list.length >= MAX_WINDOWS ? byAge.find(w => !w.pinned) : undefined
  if (list.length >= MAX_WINDOWS && !replace) {
   notify('All four visualizers are pinned. Unpin or close one first.')
   return
  }
  const others = list.filter(w => w !== replace)
  const anchors = ids.filter(id => positions[id]).map(bounds)
  const rect = place(anchors.length ? anchors : occupied, [...occupied, ...others.map(w => w.rect)])
  apply([...others, {id: nextId(), view, ids, pinned: false, rect, z: MAX_WINDOWS + 1}])
  show(rect)
 }
 // Creates a node that follows every current thread of this project, anchored
 // at a graph position. Returns its id at once, or '' when every slot is pinned.
 function openAll(position: XYPosition, view: View = 'flow'): string {
  const list = latest.current
  const byAge = [...list].sort((a, b) => a.z - b.z)
  const replace = list.length >= MAX_WINDOWS ? byAge.find(w => !w.pinned) : undefined
  if (list.length >= MAX_WINDOWS && !replace) {
   notify('All four visualizers are pinned. Unpin or close one first.')
   return ''
  }
  const at = (n: unknown) => (finite(n) ? clamp(Math.round(n), -MAX_COORD, MAX_COORD) : 0)
  const id = nextId()
  apply([
   ...list.filter(w => w !== replace),
   {
    id,
    view: isView(view) ? view : 'flow',
    ids: [],
    mode: 'all',
    pinned: false,
    rect: {x: at(position?.x), y: at(position?.y), w: WIDTH, h: HEIGHT},
    z: MAX_WINDOWS + 1
   }
  ])
  return id
 }
 // The map passes the tasks it currently shows. Anything else counts as hidden.
 const coverageOf = (win: Win) =>
  resolveScope(
   board,
   win,
   tasks.map(t => t.id)
  )
 function move(id: string, position: XYPosition, dragging: boolean) {
  const win = latest.current.find(w => w.id === id)
  if (!win || win.pinned) return
  setChanging(dragging)
  update(id, {rect: {...win.rect, ...position}})
 }
 function follow(id: string, task: string) {
  const win = latest.current.find(w => w.id === id)
  if (!win || !lookup.has(task) || win.ids.includes(task)) return
  if (win.mode === 'all') {
   if (!coverageOf(win).ids.includes(task)) notify('This visualizer follows all threads. Reveal or clear filters to see this task.')
   return
  }
  if (win.ids.length >= MAX_IDS) {
   notify('Choose All threads to follow more than ' + MAX_IDS + ' tasks.')
   return
  }
  update(id, {ids: [...win.ids, task], z: MAX_WINDOWS + 1})
 }
 const runnable = (t: any) => !t.kind || t.kind === 'task' || t.kind === 'verification'
 function detach(id: string, task: string) {
  const win = latest.current.find(w => w.id === id)
  if (!win) return
  if (win.mode === 'all') {
   // Stopping one thread turns a follow-all node into a fixed selection.
   const ids = coverageOf(win).ids.filter(i => i !== task)
   if (ids.length > MAX_IDS) {
    notify('Select up to ' + MAX_IDS + ' tasks to customize this scope.')
    return
   }
   if (!ids.length) {
    notify('This visualizer follows all threads. Choose a thread in its scope menu instead.')
    return
   }
   update(id, {ids, mode: undefined, status: undefined})
   return
  }
  const ids = (win.ids.length ? win.ids : board.tasks.filter(runnable).map(t => t.id)).filter(i => i !== task)
  if (ids.length > MAX_IDS) {
   notify('Select up to ' + MAX_IDS + ' tasks to customize this scope.')
   return
  }
  if (!ids.length) notify('Last selected task removed. Showing all threads.')
  update(id, {ids})
 }
 function close(id: string) {
  const next = latest.current.filter(w => w.id !== id)
  setExpanded('')
  setChanging(false)
  apply(next)
  panel.current?.focus({preventScroll: true})
  if (!next.length) requestAnimationFrame(() => fitView({padding: {x: '4%', y: 55}, maxZoom: 1.15, minZoom: MIN_ZOOM}))
 }
 const edges: Edge[] = []
 const nodes: VisualNode[] = wins.map(win => {
  const {id, rect, ids} = win
  const followAll = win.mode === 'all'
  // Recomputed from the board on every render, so new threads join without user action.
  const scope = followAll ? coverageOf(win) : null
  const inScope = scope && new Set(scope.ids)
  const coverage: Coverage = scope
   ? {follow: true, shown: scope.total - scope.hidden, hidden: scope.hidden, chart: scope.hidden ? scope.ids : []}
   : {follow: false, shown: ids.length, hidden: 0, chart: ids}
  const selected = (t: any) => (inScope ? inScope.has(t.id) : ids.length ? ids.includes(t.id) : runnable(t))
  const sources = tasks.filter(selected).sort((a, b) => positions[a.id].y - positions[b.id].y)
  sources.forEach((t, i) => {
   edges.push({
    id: 'watch-' + id + '-' + t.id,
    type: 'observe',
    source: t.id,
    target: id,
    sourceHandle: descriptive(t) ? 'parent' : 'depends',
    targetHandle: 'watch',
    selectable: false,
    deletable: false,
    focusable: true,
    ariaLabel: 'Following ' + titleOf(t) + ' in ' + viewName(win.view),
    data: {
     offset: 65 + ((i + 0.5) * (rect.h - 104)) / sources.length - rect.h / 2,
     color: taskInk(t.kind === 'verification' ? 'Verification' : t.profile),
     live: moving.has(t.id),
     reduced
    }
   })
  })
  const label = followAll
   ? (win.status ? win.status + ' threads' : 'All threads') + ' · ' + coverage.shown
   : !ids.length
     ? 'All threads'
     : ids.length === 1
       ? titleOf(lookup.get(ids[0]))
       : ids.length + ' threads'
  const active = win.z === wins.length
  const live = board.runs.filter(r => r.live && r.task !== undefined && lookup.has(r.task) && selected(lookup.get(r.task))).length
  const data: VizData = {
   win,
   label,
   options,
   active,
   live,
   coverage,
   renderChart,
   activate: () => {
    if (!active) update(id, {z: MAX_WINDOWS + 1})
   },
   patch: change => update(id, change),
   close: () => close(id),
   // Clears this node's own filter only. Map filters and other nodes are untouched.
   reveal: () => {
    const current = latest.current.find(w => w.id === id)
    if (current?.status) apply(latest.current.map(w => (w.id === id ? revealNode(w) : w)))
   },
   expand: () => setExpanded(expanded ? '' : id),
   resizing: setChanging
  }
  const size = {width: rect.w, height: rect.h}
  return {
   id,
   type: 'visualizer',
   position: {x: rect.x, y: rect.y},
   ...size,
   measured: size,
   style: {...size, pointerEvents: 'all'},
   zIndex: 12 + win.z,
   dragHandle: '.vdock-head',
   draggable: !win.pinned,
   selectable: false,
   deletable: false,
   data
  }
 })
 const full = nodes.find(n => n.id === expanded)
 const overlay = full && (
  <div className="vdock vdock-full">
   <VisualizerCard data={full.data} expanded />
  </div>
 )
 return {nodes, edges, overlay, has, open, openAll, move, follow, detach}
}
