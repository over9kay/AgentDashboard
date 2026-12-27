import {memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties} from 'react'
import {
 Background,
 BackgroundVariant,
 BaseEdge,
 Handle,
 Panel,
 Position,
 ReactFlow,
 ReactFlowProvider,
 getBezierPath,
 useReactFlow,
 useViewport,
 useViewportStore,
 type Edge,
 type EdgeProps,
 type FitViewOptions,
 type Node,
 type NodeProps,
 type XYPosition
} from '@xyflow/react'
import type ELK from 'elkjs/lib/elk.bundled.js'

import Orb from '../../components/Globe'
import {sharpness} from '../../components/globe-canvas'
import Traveler from '../../components/Traveler'
import {globeWorkers} from '../../components/planet'
import type {GlobeWorker} from '../../components/planet'
import {useAppearanceSettings} from '../settings/Appearance'
import {Observation, VisualizerNode, useVisualizers, type VisualNode, type View} from '../visualizers/VisualizerDock'
import VisualizerCharts from '../visualizers/VisualizerCharts'
import NodeActivity, {ContextActivity, ProfileIcon} from './NodeActivity'
import {ACTIVE_MS, activityIndex, liveClock, scrub, summarizeActivity} from './node-activity'

import {
 Activity as ActivityIcon,
 Archive,
 ArrowLeft,
 ArrowRight,
 ArrowUpRight,
 Boxes,
 ChartGantt,
 FileStack,
 Workflow,
 ChartNoAxesColumn,
 CheckCheck,
 ChevronDown,
 ChevronRight,
 CircleCheck,
 CircleDashed,
 CircleAlert,
 ClipboardPaste,
 Copy,
 CopyPlus,
 CornerDownRight,
 Ellipsis,
 Eye,
 FileText,
 Flag,
 Focus,
 GitFork,
 GitPullRequest,
 Group,
 History,
 Layers,
 LayoutGrid,
 Link2,
 ListFilter,
 ListTree,
 LoaderCircle,
 MessageSquare,
 Minus,
 MousePointer2,
 Network,
 PanelsTopLeft,
 PencilLine,
 Pin,
 PinOff,
 Play,
 Plus,
 Redo2,
 Rocket,
 Route,
 Save,
 Scan,
 ShieldCheck,
 SlidersHorizontal,
 SquareCheck,
 StickyNote,
 Trash2,
 Undo2,
 Unlink,
 UserRound,
 X,
 type LucideIcon
} from 'lucide-react'
import {useOrbit} from '../../app/client'
import {MapMenu, menuPoint, type Choice, type MenuPoint} from './MapMenu'
import {
 descendants,
 descriptive,
 executable,
 fitPadding,
 freePosition,
 hub,
 layoutInput,
 linkProblem,
 offset,
 placeNodes,
 sameRecord,
 share,
 shortcuts,
 sizes,
 type Layout,
 type Link,
 type Relation
} from './mapGraph'
import {resolveScope} from '../visualizers/visualizer-scope'
import {MAX_ZOOM, MIN_ZOOM, detailFor, hubScale, mapDetail, plainDetailFor} from './zoom'
import {PlainControls, PlainHub, PlainStep, fitPlain, type PlainView} from './PlainMap'
import type {Look} from '../lazy/overview'
// Tokens and density variables only. It styles ds- classes, never map elements.
import '../../styles/design-system.css'
import './map.css'
import './task-card.css'
import {contestPaused, contestText} from '../../shared/contest'
import {taskInk} from '../../shared/task-ink'

// Keep chart rendering independent of dragging and camera changes.
const Charts = memo(VisualizerCharts)

// Shows run activity for nodes that agents or checks can execute.
const runnable = (t: any) => executable(t) || t?.kind === 'verification'

const kinds = {
 task: {name: 'Task', icon: SquareCheck, color: 'var(--blue)'},
 note: {name: 'Note', icon: StickyNote, color: '#ffd48b'},
 decision: {name: 'Decision', icon: GitFork, color: '#d2b5ff'},
 verification: {name: 'Verification', icon: ShieldCheck, color: '#8bdeff'},
 milestone: {name: 'Milestone', icon: Flag, color: '#ffb38b'},
 group: {name: 'Group', icon: Boxes, color: 'var(--mint)'}
}
type Kind = keyof typeof kinds
const isKind = (key: string): key is Kind => Object.hasOwn(kinds, key)
// Converts the value to a key as indexing does, but matches own entries only, so
// a missing, unknown or inherited name such as 'constructor' falls back.
const kindOf = (value: unknown) => {
 const key = String(value)
 return isKind(key) ? kinds[key] : undefined
}
type Controller = {
 onNew: (profile?: string) => void
 onChat: () => void
 onSettings: () => void
 onDeploy: (id: string, profile: string) => void
 onAction?: (action: string, info?: any) => void
 /** Lazy mode: plain cards, and nothing on the map can be changed. */
 plain?: PlainView
}
// Board records arrive as untyped JSON. These name the fields the map reads.
type Run = {
 task?: string
 live?: boolean
 main?: boolean
 role?: string
 profile?: string
 phase?: string
 checkStatus?: string
 fileStats?: {path: string}[]
 workingFiles?: string[]
}
type BoardPin = {kind: string; id: string}
// The task fields that decide its label on the map.
type TaskState = {id: string; status: string; depends?: string[]}
type NodeData = {
 title: string
 description?: string
 tone: string
 open: () => void
 menu?: (point: MenuPoint) => void
 task?: any
 count?: number
 crew?: GlobeWorker[]
 collapsed?: boolean
 toggle?: () => void
 onProfile?: (name: string) => void
 index?: number
 live?: Run[]
 chosen?: boolean
 pinned?: boolean
 board?: any
 reduced?: boolean
 /** How far the attempts of several models are, for a step that has them. */
 progress?: string
 /** How a task stands, in the words of lazy mode. Only on its plain map. */
 look?: Look
}
// Every map card type has a footprint in sizes.
export type Item = Node<NodeData, 'hub' | 'step' | 'action'>
// The map's own threads: dependencies, parent links and coordinator links.
type ThreadData = {relation?: Relation; hierarchy?: boolean; tone: string; live: boolean; moving: boolean; reducedMotion: boolean}
type ThreadEdge = Edge<ThreadData, 'thread'>

const category = (s: string) => (['Planned', 'Running', 'Succeeded', 'Waiting', 'Reviewing'].includes(s) ? s : 'Attention')
export const tone = (s: string) =>
 ({
  Planned: 'var(--blue)',
  Running: 'var(--gold)',
  Succeeded: 'var(--mint)',
  Waiting: '#f2a872',
  Reviewing: '#c2a8ff',
  'Awaiting approval': '#c2a8ff',
  Retrying: 'var(--gold)'
 })[s] || 'var(--red)'
const style = (color: string) => ({'--tone': color}) as CSSProperties
const profileType = 'application/x-orbit-profile'

function MenuButton({data}: {data: NodeData}) {
 return (
  <button
   className="nodrag map-node-menu"
   aria-label={'Actions for ' + data.title}
   aria-haspopup="menu"
   title={'Actions for ' + data.title + ' (Shift+F10)'}
   onClick={e => {
    e.stopPropagation()
    data.menu?.(menuPoint(e.currentTarget))
   }}>
   <Ellipsis />
  </button>
 )
}

const hubPorts = [
 ['all-bottom', Position.Bottom],
 ['all-left', Position.Left],
 ['all-top', Position.Top]
] as const
function Hub({data}: NodeProps<Item>) {
 // Workload comes only from observed live runs: planning or active workers.
 const planning = data.description === 'Planning'
 const load = planning ? 'planning' : data.crew?.length ? 'busy' : undefined
 // Set on this node alone, so a growing globe restyles nothing else on the map.
 const scale = useViewportStore(s => Math.round(hubScale(s.transform[2]) * 100) / 100)
 // Finer when it is larger on the screen, in the steps the globe knows, so most of a zoom draws nothing again.
 const fine = useViewportStore(s => sharpness(s.transform[2] * hubScale(s.transform[2])))
 return (
  <div className={'map-coordinator' + (data.reduced ? ' motion-off' : '')} data-load={load} style={{'--map-hub-scale': scale} as CSSProperties}>
   <button className="hub" onClick={data.open}>
    <Orb planning={planning} workers={data.crew || []} reduced={!!data.reduced} scale={fine} />
    <b>Coordinator</b>
    <span className="label">
     <i className="signal" style={style(data.tone)} />
     {data.description}
    </span>
   </button>
   <MenuButton data={data} />
   <Handle type="source" position={Position.Right} style={{top: 124}} title="Drag to empty space to add a node" />
   {/* Anchors for the coordinator's All threads link, after the default port
        so task edges without a handle id keep using the right-hand port. */}
   {hubPorts.map(([id, position]) => (
    <Handle key={id} type="source" id={id} position={position} className="map-hub-anchor" isConnectable={false} isConnectableStart={false} aria-hidden="true" />
   ))}
  </div>
 )
}

function Action({id, data}: NodeProps<Item>) {
 const Icon = id === 'chat' ? MessageSquare : id === 'create' ? Plus : SlidersHorizontal
 return (
  <button className="graph-action" onClick={data.open} style={style(data.tone)}>
   <Handle type="target" position={Position.Left} isConnectable={false} isConnectableStart={false} />
   <span className="action-icon">
    <Icon size={20} />
   </span>
   <span className="stack">
    <b>{data.title}</b>
    <span>{data.description}</span>
   </span>
   <ArrowUpRight size={16} />
  </button>
 )
}

function Step({data: d, selected}: NodeProps<Item>) {
 const [over, setOver] = useState(false)
 const {task: t, live = []} = d
 const kind = kindOf(t.kind || 'task') || kinds.task
 const activity = runnable(t) && !!d.board
 const Strip = activity ? NodeActivity : ContextActivity
 const profile = t.kind === 'verification' ? 'Verification' : t.profile || 'Developer'
 const status = d.description || t.status
 const main = live.find(r => r.main) || live[0]
 const phase = scrub(main?.phase)
 // Only count actual reported paths. Remote boards intentionally omit them.
 const recent =
  activity && !live.length && t.status === 'Succeeded'
   ? activityIndex(d.board)
      .tracks.get(t.id)
      ?.runs.find(r => r.main && r.status === 'Succeeded')
   : null
 const files = new Set((recent ? [recent] : live).flatMap((r: Run) => (r.fileStats?.length ? r.fileStats.map(f => f.path) : r.workingFiles || []))).size
 const verifying = t.kind === 'verification' || live.some(r => r.checkStatus === 'running' || r.role === 'Verification')
 const label = !activity
  ? kind.name
  : status === 'Succeeded'
    ? 'Completed'
    : !live.length
      ? status
      : verifying
        ? 'Verifying'
        : status === 'Reviewing'
          ? 'Reviewing'
          : main.phase === 'Implementing' && files
            ? 'Editing'
            : status
 const attention = ['Failed', 'Interrupted', 'Needs review', 'Blocked', 'Stopped', 'Declined'].includes(status)
 const State = !activity
  ? kind.icon
  : attention
    ? CircleAlert
    : live.length
      ? verifying || status === 'Reviewing'
       ? ShieldCheck
       : ActivityIcon
      : status === 'Succeeded'
        ? CircleCheck
        : status === 'Retrying'
          ? LoaderCircle
          : CircleDashed
 const byline = live.length
  ? [...new Set(live.map(r => r.profile || r.role))].join(', ')
  : activity
    ? profile
    : t.kind === 'note'
      ? t.detail || 'Linked details'
      : t.kind === 'group'
        ? (d.count || 0) + ' direct members'
        : d.description
 const detail = d.progress || (files ? files + (files === 1 ? ' file' : ' files') : phase !== label ? phase : '')
 return (
  <div
   style={style(activity ? taskInk(profile) : d.tone)}
   data-kind={t.kind || 'task'}
   data-activity={!!d.board || undefined}
   data-attention={attention || undefined}
   data-status={category(status).toLowerCase()}
   className={'step nokey' + (over ? ' dropping' : '') + (d.chosen ? ' chosen' : '') + (selected ? ' picked' : '')}
   onDragOver={e => {
    if (executable(t) && e.dataTransfer.types.includes(profileType)) {
     e.preventDefault()
     setOver(true)
    }
   }}
   onDragLeave={e => {
    if (!e.currentTarget.contains(e.relatedTarget as HTMLElement)) setOver(false)
   }}
   onDrop={e => {
    const profile = e.dataTransfer.getData(profileType)
    if (profile && executable(t)) {
     e.preventDefault()
     setOver(false)
     d.onProfile?.(profile)
    }
   }}>
   <Handle type="target" position={Position.Left} title={descriptive(t) ? 'Parent input' : 'Incoming link · Drag out for a prerequisite'} />
   <button
    className="step-body"
    title={d.title}
    onClick={e => {
     if (!e.shiftKey && !e.ctrlKey && !e.metaKey) d.open()
    }}
    aria-pressed={d.chosen || !!selected}>
    <span className="row label">
     <State size={15} className={status === 'Retrying' && !d.reduced ? 'spinning' : ''} />
     <span className="truncate" title={phase || status}>
      {label}
     </span>
     {d.pinned && <Pin className="gold" />}
     {activity && t.attempts > 1 && (
      <span className="muted" title="Attempt">
       #{t.attempts}
      </span>
     )}
     <span className="space" />
     <span className="muted">{String(d.index).padStart(2, '0')}</span>
    </span>
    <b>{d.title}</b>
    <span className="row step-who">
     {activity && <ProfileIcon name={profile} />}
     <span className="truncate" title={byline}>
      {byline}
     </span>
     {detail && (
      <>
       <span className="muted">·</span>
       <span className="truncate step-detail" title={d.progress || phase || detail}>
        {detail}
       </span>
      </>
     )}
    </span>
   </button>
   {/* Outside the button so its name stays the title. The strip ignores the
        pointer, so presses, drags and context menus reach the card beneath. */}
   {d.board && (
    <div className="step-activity">
     <Strip board={d.board} task={t} status={status} reduced={!!d.reduced} />
    </div>
   )}
   <MenuButton data={d} />
   {!!d.count && (
    <button
     className="nodrag fold"
     onClick={e => {
      e.stopPropagation()
      d.toggle?.()
     }}
     aria-expanded={!d.collapsed}
     title={d.collapsed ? 'Expand subtasks' : 'Collapse subtasks'}>
     {d.collapsed ? <ChevronRight /> : <ChevronDown />}
     {d.count}
    </button>
   )}
   {!descriptive(t) && <Handle type="source" id="depends" position={Position.Right} title="Drag to add a dependency or create a follow-up" />}
   <Handle
    type="source"
    id="parent"
    className="map-child-port"
    position={Position.Right}
    style={{top: descriptive(t) ? '50%' : 99}}
    title="Drag to add a subtask or linked note"
   />
  </div>
 )
}

function Thread(props: EdgeProps<ThreadEdge>) {
 const [path] = getBezierPath(props)
 const live = !!props.data?.live
 const color = String(props.data?.tone)
 // Live threads keep a faint static glow. Light travels only while the task
 // shows recent events; proven quiet runs stay still.
 const moving = live && props.data?.moving !== false
 return (
  <>
   {live && <path d={path} className="thread-glow" style={{stroke: color, strokeDasharray: props.data?.hierarchy ? '5 5' : undefined}} />}
   <BaseEdge
    id={props.id}
    path={path}
    interactionWidth={24}
    style={{stroke: color, strokeOpacity: live ? 0.9 : 0.65, strokeWidth: live ? 1.55 : 1.35, strokeDasharray: props.data?.hierarchy ? '5 5' : undefined}}
   />
   {moving && !props.data?.reducedMotion && <Traveler path={path} color={color} seconds={2.8} />}
  </>
 )
}
const nodeTypes = {hub: Hub, step: Step, action: Action, visualizer: VisualizerNode}
const plainTypes = {...nodeTypes, hub: PlainHub, step: PlainStep}
const edgeTypes = {thread: Thread, observe: Observation}
const fit = {padding: {x: '4%', y: 55}, maxZoom: 1.15, minZoom: MIN_ZOOM} as const
export type FitOptions = FitViewOptions<Item | VisualNode>
// Measured at call time. An expanded Activity drawer overlays the bottom of
// the map, so fitting leaves that strip free. Every node, including
// visualizers, is part of the fitted bounds.
function fitFor(panel: HTMLElement | null): FitOptions {
 let covered = 0,
  height = 0
 const drawer = panel?.closest('.map-column')?.querySelector('.activity-drawer')
 if (panel && drawer) {
  const area = panel.getBoundingClientRect(),
   over = drawer.getBoundingClientRect()
  height = area.height
  covered = Math.max(0, Math.min(area.bottom, over.bottom) - Math.max(area.top, over.top))
 }
 return {...fit, padding: fitPadding(covered, height, panel?.clientWidth)}
}
// Shared by every flow node, so unchanged nodes keep equal props.
const passThrough = {pointerEvents: 'all'} as const
const NONE: any[] = []
function Controls({
 reset,
 arrange,
 undo,
 redo,
 menu,
 canUndo,
 canRedo,
 hasNodes,
 fitOptions
}: {
 reset: () => void
 arrange: () => void
 undo: () => void
 redo: () => void
 menu: (p: MenuPoint) => void
 canUndo: boolean
 canRedo: boolean
 hasNodes: boolean
 fitOptions: () => FitOptions
}) {
 const {zoomIn, zoomOut, fitView} = useReactFlow()
 const {zoom} = useViewport()
 return (
  <Panel position="bottom-left" className="map-tools row">
   <button className="map-add" aria-label="Map menu" title="Map menu (Shift+F10)" aria-haspopup="menu" onClick={e => menu(menuPoint(e.currentTarget))}>
    <Plus />
    <span>Node</span>
   </button>
   <button title="Zoom out" onClick={() => zoomOut()}>
    <Minus />
   </button>
   <span className="mono">{Math.round(zoom * 100)}%</span>
   <button title="Zoom in" onClick={() => zoomIn()}>
    <Plus />
   </button>
   <button title="Fit map" onClick={() => fitView(fitOptions())}>
    <Focus />
   </button>
   {hasNodes && (
    <button title="Auto-arrange" onClick={arrange}>
     <Network />
    </button>
   )}
   <button className="map-reset" title="Reset node positions" onClick={reset}>
    <Layers />
   </button>
   <button title="Undo layout (Ctrl+Z)" disabled={!canUndo} onClick={undo}>
    <Undo2 />
   </button>
   <button title="Redo layout (Ctrl+Shift+Z)" disabled={!canRedo} onClick={redo}>
    <Redo2 />
   </button>
  </Panel>
 )
}

// Writes the level of detail onto the map element in steps (see zoom.ts), so panning and
// small zoom changes never re-render the cards. Card footprints never change.
function ZoomDetail({panel, plain}: {panel: {current: HTMLDivElement | null}; plain: boolean}) {
 const detail = useViewportStore(s => (plain ? plainDetailFor : detailFor)(s.transform[2]))
 const scale = useViewportStore(s => mapDetail(s.transform[2]))
 useEffect(() => {
  const el = panel.current
  if (!el) return
  el.dataset.detail = detail
  el.style.setProperty('--map-detail', String(scale))
 }, [detail, scale, panel])
 return null
}

// The follow-all visualizer's footprint, matching new nodes in VisualizerDock.
const ALL_THREADS = {width: 680, height: 598}
const allEdgePrefix = 'coordinator-all-'

let engine: InstanceType<typeof ELK> | undefined
async function arrange(ids: string[], edges: Edge[]) {
 engine ??= new (await import('elkjs/lib/elk.bundled.js')).default()
 // ELK keeps the model order within layers, so order the input by rank and parent first.
 const input = layoutInput(ids, edges)
 const graph = await engine.layout({
  id: 'orbit',
  layoutOptions: {
   'elk.algorithm': 'layered',
   'elk.direction': 'RIGHT',
   'elk.spacing.nodeNode': '32',
   'elk.layered.spacing.nodeNodeBetweenLayers': '100',
   'elk.layered.considerModelOrder.strategy': 'NODES_AND_EDGES',
   'elk.layered.crossingMinimization.forceNodeModelOrder': 'true'
  },
  children: input.ids.map(id => ({id, ...(id === hub ? sizes.hub : sizes.step)})),
  edges: input.edges.map(e => ({id: e.id, sources: [e.source], targets: [e.target]}))
 })
 return Object.fromEntries(graph.children!.map(n => [n.id, {x: n.x!, y: n.y!}]))
}

// The value from the committed render in which key last changed. Memos and
// effects that depend on it run again exactly when they would with key itself
// as their dependency, and read the value of that render.
function useKeyed<T>(key: string, value: T): T {
 const committed = useRef<{key: string; value: T} | null>(null)
 const last = committed.current
 const entry = last && last.key === key ? last : {key, value}
 useLayoutEffect(() => {
  committed.current = entry
 }, [entry])
 return entry.value
}

// Keep only settled moves in the history. The server receives one layout per
// gesture in order, even while streaming status updates or rapidly undoing.
function useMapLayout(nodes: Item[], edges: Edge[], tasks: any[], fitOptions: () => FitOptions, view: any) {
 const {b, send, notify} = useOrbit()
 const {fitView} = useReactFlow()
 const [automatic, setAutomatic] = useState<Layout>({})
 const [drag, setDrag] = useState<Layout>({})
 const [pending, setPending] = useState<Layout | null>(null)
 const [history, setHistory] = useState<{past: Layout[]; future: Layout[]}>({past: [], future: []})
 const writes = useRef(Promise.resolve())
 const revision = useRef(0)
 // Layout work reports through the latest notify and never restarts when it changes.
 const latestNotify = useRef(notify)
 latestNotify.current = notify
 const saved: Layout = pending || b.layout || {}
 const topology = JSON.stringify([nodes.map(n => n.id), edges.map(e => e.id)])
 // Restore a gesture only when returning to the same graph. New nodes or
 // a changed filter need a fresh fit, even if the previous zoom was manual.
 const resume = useRef(view.topology === topology ? view.viewport : null)
 useEffect(() => {
  if (view.topology !== topology) {
   resume.current = null
   delete view.viewport
   view.topology = topology
  }
 }, [topology, view])
 const signature = JSON.stringify(saved)
 // The graph as of its last topology change and the saved layout as of its
 // last content change. Placement and automatic layout follow only those.
 const graphNodes = useKeyed(topology, nodes)
 const graphEdges = useKeyed(topology, edges)
 const savedLayout = useKeyed(signature, saved)
 const positions = useMemo(() => placeNodes(graphNodes, savedLayout, automatic), [graphNodes, savedLayout, automatic])
 const active = new Set([hub, ...shortcuts, ...tasks.map(t => t.id)])
 function save(layout: Layout) {
  const next = Object.fromEntries(Object.entries(layout).filter(([id]) => active.has(id)))
  const token = ++revision.current
  setPending(next)
  writes.current = writes.current.then(async () => {
   const result = await send('graph', {action: 'layout', layout: next})
   if (token !== revision.current) return
   if (!result) {
    setPending(null)
    setHistory({past: [], future: []})
   }
  })
 }
 useEffect(() => {
  // Once confirmed, release optimistic positions so changes made by another client are visible.
  if (!pending) return
  const remote: Layout = b.layout || {}
  if (Object.keys(remote).length === Object.keys(pending).length && Object.entries(pending).every(([id, p]) => remote[id]?.x === p.x && remote[id]?.y === p.y))
   setPending(null)
 }, [b.layout, pending])
 function commit(layout: Layout) {
  setHistory({past: [...history.past.slice(-39), saved], future: []})
  save(layout)
 }
 const fitMap = () => requestAnimationFrame(() => fitView(fitOptions()))
 function undo() {
  const previous = history.past.at(-1)
  if (!previous) return
  setHistory({past: history.past.slice(0, -1), future: [saved, ...history.future]})
  save(previous)
  fitMap()
 }
 function redo() {
  if (!history.future.length) return
  setHistory({past: [...history.past, saved], future: history.future.slice(1)})
  save(history.future[0])
  fitMap()
 }
 function reset() {
  commit({})
  fitMap()
 }
 function organize() {
  commit({...saved, ...automatic})
  fitMap()
 }
 function move(changes: Layout, dragging: boolean) {
  // Moving a group carries its descendants, including any previously folded members.
  const all = {...saved, ...positions}
  for (const t of tasks) {
   const p = changes[t.id],
    start = positions[t.id]
   if (t.kind !== 'group' || !p || !start) continue
   for (const id of descendants([t.id], tasks)) {
    if (!changes[id] && all[id]) changes[id] = offset(all[id], p.x - start.x, p.y - start.y)
   }
  }
  if (dragging) setDrag(changes)
  else {
   setDrag({})
   commit({...all, ...changes})
  }
 }
 useEffect(() => {
  let cancelled = false
  setDrag({})
  if (graphNodes.some(n => n.type === 'step')) {
   arrange(
    graphNodes.map(n => n.id),
    graphEdges
   )
    .then(result => {
     if (!cancelled) setAutomatic(result)
    })
    .catch(() => {
     if (!cancelled) {
      setAutomatic({})
      latestNotify.current('Using the simple map layout')
     }
    })
  } else setAutomatic({})
  return () => {
   cancelled = true
  }
 }, [graphNodes, graphEdges])
 // The automatic layout the view was last fitted to. Each new layout is fitted
 // once it is on screen, unless a saved viewport is being resumed.
 const fitted = useRef<Layout | null>(null)
 useEffect(() => {
  if (resume.current || fitted.current === automatic) return
  const id = requestAnimationFrame(() => {
   fitted.current = automatic
   void fitView(fitOptions())
  })
  return () => cancelAnimationFrame(id)
 }, [automatic, fitView, fitOptions])
 return {
  positions,
  drag,
  move,
  viewport: resume.current,
  // Empty-map shortcuts are saved but never occupy space in the working graph.
  all: Object.fromEntries(Object.entries({...saved, ...positions}).filter(([id]) => !shortcuts.includes(id))),
  actions: {undo, redo, reset, arrange: organize, canUndo: !!history.past.length, canRedo: !!history.future.length}
 }
}

type Menu = {
 point: MenuPoint
 page: 'pane' | 'node' | 'edge' | 'create' | 'selection' | 'link'
 id?: string
 position?: XYPosition
 fromInput?: boolean
 relation?: Relation
}

function Canvas({onChat, onNew, onDeploy, onSettings, onAction, plain}: Controller) {
 const {b, team, selected, select, notify, send, mission} = useOrbit()
 const {gridGap, reducedMotion} = useAppearanceSettings()
 // The plain map shows every task and has a view of its own, so filters and zoom of the full view stay as they were.
 if (plain && !mission.current.plain) mission.current.plain = {}
 const saved = plain ? mission.current.plain : mission.current
 const [filter, setFilter] = useState(saved.filter || 'All')
 const [query, search] = useState(saved.query || '')
 const [folded, setFolded] = useState<string[]>(saved.folded || [])
 const [focus, setFocus] = useState(saved.focus || '')
 useEffect(() => {
  Object.assign(saved, {filter, query, folded, focus})
 }, [filter, query, folded, focus, saved])
 const [picked, setPicked] = useState<string[]>([])
 const [clipboard, setClipboard] = useState<string[]>([])
 const [menu, setMenu] = useState<Menu | null>(null)
 // Bumped once when a travelling edge light may have gone quiet without a board update.
 const [, recheck] = useState(0)
 // Charts use the same board as the map, including remote redaction
 // and the effective motion preference.
 const renderChart = useCallback((view: View, ids: string[]) => <Charts board={b} scope={ids} view={view} reduced={reducedMotion} />, [b, reducedMotion])
 const {fitView, screenToFlowPosition} = useReactFlow()
 const panel = useRef<HTMLDivElement>(null)
 const plainMap = !!plain
 const placed = useRef<() => FitOptions>(() => fit)
 const fitOptions = useCallback(() => (plainMap ? placed.current() : fitFor(panel.current)), [plainMap])
 // Board snapshots arrive as fresh JSON. Unchanged tasks keep their previous
 // objects, and the activity feed (events and runs) is kept as a pair while
 // its content is unchanged, so the shared activity index cache still hits.
 // Cards and edges built from unchanged inputs then keep their identity.
 const snapshot = useRef<{tasks: any[]; runs: any[]; events: any} | null>(null)
 const shared = useMemo(() => {
  const prev = snapshot.current
  const tasks = share(prev?.tasks, b.tasks)
  const quiet = !!prev && sameRecord(prev.events, b.events, 4) && sameRecord(prev.runs, b.runs, 4)
  const next = quiet ? {tasks, runs: prev.runs, events: prev.events} : {tasks, runs: b.runs, events: b.events}
  const kept = prev && sameRecord(prev, next) ? prev : next
  snapshot.current = kept
  return kept
 }, [b.tasks, b.runs, b.events])
 const tasks: any[] = shared.tasks
 const lookup = useMemo(() => new Map(tasks.map(t => [t.id, t])), [tasks])
 // One pass per board update instead of one scan of every run per card.
 const derived = useMemo(() => {
  const children = new Map<string, number>()
  for (const t of tasks) if (t.parent) children.set(t.parent, (children.get(t.parent) || 0) + 1)
  const live = new Map<string, any[]>(),
   reviewing = new Set<string>()
  for (const r of shared.runs)
   if (r.live) {
    const list = live.get(r.task)
    if (list) list.push(r)
    else live.set(r.task, [r])
    if (r.role === 'Reviewer' || r.checkStatus === 'running') reviewing.add(r.task)
   }
  return {children, live, reviewing, order: new Map(tasks.map((t, i) => [t, i + 1]))}
 }, [shared, tasks])
 const {children} = derived
 const pins = useMemo(() => new Set((b.pins || []).filter((p: BoardPin) => p.kind === 'task').map((p: BoardPin) => p.id)), [b.pins])
 const pinned = (id: string) => pins.has(id)
 // A step whose attempts stand still in a paused queue is not at work, whatever its stored status says.
 const label = (t: TaskState) =>
  contestPaused(t, b.paused)
   ? 'Waiting'
   : t.status === 'Running' && derived.reviewing.has(t.id)
     ? 'Reviewing'
     : t.status === 'Planned' && t.depends?.some(id => lookup.get(id)?.status !== 'Succeeded')
       ? 'Waiting'
       : t.status
 const center = lookup.get(focus)
 const visible = tasks.filter(t => {
  if (center && t.id !== focus && t.parent !== focus && t.id !== center.parent && !center.depends?.includes(t.id) && !t.depends?.includes(focus)) return false
  if (filter !== 'All' && category(label(t)) !== filter) return false
  if (
   query &&
   ![t.title, t.profile, t.scope, t.kind, t.detail, ...(derived.live.get(t.id) || NONE).map(r => r.profile)]
    .join(' ')
    .toLowerCase()
    .includes(query.toLowerCase())
  )
   return false
  const seen = new Set()
  let p = t.parent
  while (p && !seen.has(p)) {
   if (folded.includes(p)) return false
   seen.add(p)
   p = lookup.get(p)?.parent
  }
  return true
 })
 const shown = new Set(visible.map(t => t.id))
 const selection = picked.filter(id => shown.has(id))
 const copied = clipboard.filter(id => lookup.has(id))
 const plan = shared.runs.some((r: Run) => r.live && r.role === 'Coordinator')
 const crew = globeWorkers(shared.runs),
  workers = crew.length
 const openNode = useCallback((id: string, point: MenuPoint) => setMenu({id, point, page: 'node'}), [])
 // Node callbacks are created once per id and call the latest handlers, so
 // they never make an otherwise unchanged card look different.
 const openTask = plain?.onOpen ?? select
 const latest = useRef({select: openTask, onDeploy, onChat})
 latest.current = {select: openTask, onDeploy, onChat}
 const handlers = useRef(new Map<string, {open: () => void; menu: (p: MenuPoint) => void; onProfile: (name: string) => void; toggle: () => void}>())
 const handlersFor = (id: string) => {
  let h = handlers.current.get(id)
  if (!h) {
   h = {
    open: () => {
     if (id === hub) latest.current.onChat()
     else latest.current.select(id)
    },
    menu: point => openNode(id, point),
    onProfile: name => latest.current.onDeploy(id, name),
    toggle: () => setFolded(ids => (ids.includes(id) ? ids.filter(x => x !== id) : [...ids, id]))
   }
   handlers.current.set(id, h)
  }
  return h
 }
 // Releases callbacks of tasks removed from the board once a render commits.
 // Every board task stays, including filtered or folded ones, so kept ids
 // never change identity. Ids seen by a newer render are kept as well.
 const boardIds = useMemo(() => [...lookup.keys()].join('\n'), [lookup])
 const rendered = useRef(lookup)
 rendered.current = lookup
 useEffect(() => {
  const present = new Set(boardIds.split('\n'))
  for (const id of handlers.current.keys()) {
   if (id !== hub && !present.has(id) && !rendered.current.has(id)) handlers.current.delete(id)
  }
 }, [boardIds])
 // Previous render's nodes and edges. An equal rebuild returns the previous
 // object, so React Flow and the cards skip unchanged elements.
 const cache = useRef({items: new Map<string, Item>(), edges: new Map<string, ThreadEdge>(), flow: new Map<string, {base: Item; node: Item}>()})
 const items = new Map<string, Item>(),
  threads = new Map<string, ThreadEdge>()
 const keep = (item: Item, depth = 3) => {
  const prev = cache.current.items.get(item.id)
  const kept = prev && sameRecord(prev, item, depth) ? prev : item
  items.set(item.id, kept)
  return kept
 }
 const hubHandlers = handlersFor(hub)
 const nodes: Item[] = [
  keep(
   {
    id: hub,
    type: 'hub',
    position: {x: 0, y: 0},
    draggable: true,
    selectable: false,
    data: {
     title: 'Coordinator',
     crew,
     description: plan ? 'Planning' : workers ? workers + ' active' : 'Standby',
     tone: plan || workers ? 'var(--gold)' : 'var(--mint)',
     reduced: reducedMotion,
     open: hubHandlers.open,
     menu: hubHandlers.menu
    }
   },
   // Down to the id and color of each worker.
   5
  )
 ]
 const edges: ThreadEdge[] = []
 // Shared, cached per board update. Only live targets are summarized.
 const activity = activityIndex(shared)
 const now = Date.now()
 const clock = liveClock(now)
 const quiet = new Set<string>()
 // Earliest local time at which a moving edge can turn still. Event times are
 // fixed per board update, so this value is stable across unrelated renders.
 let wake = Infinity
 function connect(source: string, target: Item, relation?: Relation) {
  const hierarchy = !plain && relation === 'parent'
  const live = !!target.data.live?.length
  const edge: ThreadEdge = {
   id: [source, target.id, relation || 'root'].join('-'),
   source,
   target: target.id,
   type: 'thread',
   selectable: false,
   focusable: !plain && target.type === 'step',
   sourceHandle: relation,
   className: hierarchy ? 'map-edge-parent' : undefined,
   ariaLabel:
    (hierarchy ? 'Parent link' : relation ? 'Dependency' : 'Link') + ' from ' + (lookup.get(source)?.title || 'Coordinator') + ' to ' + target.data.title,
   data: {
    relation,
    hierarchy,
    reducedMotion,
    tone: plain
     ? 'var(--look-' + (target.data.look ?? 'next') + ')'
     : hierarchy
       ? 'var(--mint)'
       : target.data.task && runnable(target.data.task)
         ? taskInk(target.data.task.kind === 'verification' ? 'Verification' : target.data.task.profile)
         : target.data.tone,
    live,
    moving: live && !quiet.has(target.id)
   }
  }
  const prev = cache.current.edges.get(edge.id)
  const kept = prev && sameRecord(prev, edge, 2) ? prev : edge
  threads.set(edge.id, kept)
  edges.push(kept)
 }
 if (!tasks.length && !plain) {
  const choices = [
   b.canRun === false
    ? {id: 'chat', title: 'Test settings', description: 'Set up verified merges', tone: 'var(--mint)', open: onChat}
    : {id: 'chat', title: 'Plan with coordinator', description: 'Describe a goal and get a plan', tone: 'var(--mint)', open: onChat},
   {id: 'create', title: 'Create a task', description: 'Define your own step', tone: 'var(--blue)', open: () => onNew()},
   {
    id: 'agents',
    title: b.canRun === false ? 'View agents' : 'Configure agents',
    description: team.name + ' · ' + team.profiles.length + ' profiles',
    tone: 'var(--gold)',
    open: onSettings
   }
  ]
  choices.forEach(({id, ...data}, i) => {
   const item: Item = {id, type: 'action', position: {x: 400, y: -29 + i * 116}, draggable: true, selectable: false, data}
   nodes.push(item)
   connect(hub, item)
  })
 }
 visible.forEach((task, i) => {
  const {id, parent, title} = task
  const live = derived.live.get(id) || NONE
  const description = label(task)
  // Observed silence of at least 15 seconds stills the thread's light.
  if (live.length) {
   const summary = summarizeActivity(activity, task, description, clock)
   if (summary.state === 'quiet') quiet.add(id)
   else if (!reducedMotion) {
    // The light still travels. Find when the shared summary must call it
    // quiet: ACTIVE_MS after its last observed event, or, for silence not
    // yet proven, once the unchanged feed spans ACTIVE_MS. The window end is
    // never before now plus host skew, so waking at that moment is enough.
    let deadline = NaN
    if (summary.state === 'active') {
     const times = activity.tracks.get(id)?.times || []
     let last = 0
     for (let j = times.length - 1; j >= 0; j--)
      if (times[j] <= summary.end) {
       last = times[j]
       break
      }
     if (last > 0) deadline = last + ACTIVE_MS
    } else if (summary.state === 'unavailable' && activity.valid && activity.oldest > 0) deadline = activity.oldest + ACTIVE_MS
    const at = deadline - activity.skew
    // Past deadlines cannot change the state any more; skipping them prevents a render loop.
    if (at > now && at < wake) wake = at
   }
  }
  const h = handlersFor(id)
  const item = keep({
   id,
   type: 'step',
   position: {x: 395, y: 62 + (i - (visible.length - 1) / 2) * (sizes.step.height + 32)},
   selected: selection.includes(id),
   data: {
    title,
    task,
    live,
    index: derived.order.get(task),
    description,
    chosen: (plain ? plain.open : selected) === id,
    look: plain?.looks.get(id),
    pinned: pinned(id),
    // Only the activity feed and tasks: cards and strips read nothing else.
    board: shared,
    progress: contestText(task, b.paused),
    reduced: reducedMotion,
    tone: executable(task) || live.length || task.status === 'Succeeded' ? tone(description) : kindOf(task.kind)?.color || tone(description),
    count: children.get(id),
    collapsed: folded.includes(id),
    open: h.open,
    onProfile: h.onProfile,
    menu: h.menu,
    toggle: h.toggle
   }
  })
  nodes.push(item)
  const deps = (task.depends || []).filter((d: string) => shown.has(d))
  deps.forEach((d: string) => {
   connect(d, item, 'depends')
  })
  if (shown.has(parent)) connect(parent, item, 'parent')
  if (!shown.has(parent) && !deps.length) connect(hub, item)
 })
 cache.current.items = items
 cache.current.edges = threads
 const {positions, drag, move, all, actions, viewport} = useMapLayout(nodes, edges, tasks, fitOptions, saved)
 placed.current = () =>
  fitPlain(
   panel.current,
   nodes.map(n => ({id: n.id, ...positions[n.id], ...sizes[n.type], look: n.data.look})),
   hub
  )
 const viz = useVisualizers({
  board: b,
  panel,
  tasks: visible,
  positions: {...positions, ...drag},
  moving: new Set(edges.filter(e => e.data?.moving).map(e => e.target)),
  reduced: reducedMotion,
  renderChart,
  notify
 })
 // Follow-all visualizers are local to this project's map. The coordinator
 // links to each one; the edges never enter the task layout or the board.
 const following = viz.nodes.filter(n => n.data.win.mode === 'all')
 const allThreadsNode = following.find(n => !n.data.win.status) || following[0]
 const hubAt = drag[hub] || positions[hub] || {x: 0, y: 0}
 // Leaves the coordinator on the side facing the node, so the link never doubles back.
 const hubPort = ({x, y, w, h}: {x: number; y: number; w: number; h: number}) =>
  x >= hubAt.x + sizes.hub.width
   ? undefined
   : y >= hubAt.y + sizes.hub.height
     ? 'all-bottom'
     : x + w <= hubAt.x
       ? 'all-left'
       : y + h <= hubAt.y
         ? 'all-top'
         : 'all-bottom'
 const coordinatorEdges: ThreadEdge[] = following.map(n => ({
  id: allEdgePrefix + n.id,
  source: hub,
  target: n.id,
  sourceHandle: hubPort(n.data.win.rect),
  targetHandle: 'watch',
  type: 'thread',
  selectable: false,
  deletable: false,
  focusable: true,
  className: 'map-edge-all',
  ariaLabel: 'Coordinator link to ' + n.data.label + ' visualizer',
  data: {tone: 'var(--mint)', live: plan || workers > 0, moving: false, reducedMotion}
 }))
 // The count matches the node's own hidden chip, including its status
 // filter. The map's Reveal appears only when map filters, focus or folding
 // hide threads the node would otherwise show.
 const allWin = allThreadsNode?.data.win
 const mapHidden = allWin && resolveScope(b, allWin, shown).hidden > resolveScope(b, allWin).hidden ? allThreadsNode.data.coverage.hidden : 0
 // A single timer while some live edge still moves. Board updates recompute
 // the deadline and replace it; unmounting or reduced motion cancels it. In a
 // hidden tab the redraw waits for the tab to be shown instead of running in
 // the background.
 useEffect(() => {
  if (!Number.isFinite(wake)) return
  let unwatch = () => {}
  const timer = setTimeout(
   () => {
    if (!document.hidden) {
     recheck(n => n + 1)
     return
    }
    const shown = () => {
     if (document.hidden) return
     unwatch()
     recheck(n => n + 1)
    }
    document.addEventListener('visibilitychange', shown)
    unwatch = () => document.removeEventListener('visibilitychange', shown)
   },
   Math.max(0, wake - Date.now()) + 25
  )
  return () => {
   clearTimeout(timer)
   unwatch()
  }
 }, [wake])
 useEffect(() => {
  const el = panel.current
  if (!el) return
  const observer = new ResizeObserver(([entry]) => {
   const {width, height} = entry.contentRect
   if (!width || !height) return
   const size = width + 'x' + height
   // The plain map gets a new height whenever the list below it does. A view the owner chose stays then.
   if (saved.size !== size && !(plainMap && saved.viewport)) void fitView(fitOptions())
   saved.size = size
  })
  observer.observe(el)
  return () => observer.disconnect()
 }, [fitView, fitOptions, saved, plainMap])
 function clear() {
  setFilter('All')
  search('')
  setFocus('')
  setFolded([])
 }
 function showFocus(id: string) {
  clear()
  select(id)
  setFocus(id)
 }
 function spot(p: XYPosition) {
  return freePosition(offset(screenToFlowPosition(p), -sizes.step.width / 2, -sizes.step.height / 2), tasks.length ? all : {[hub]: positions[hub]})
 }
 function adjacent(id: string, before = false) {
  const at = offset(positions[id], before ? -355 : 355, id === hub ? 62 : 0)
  return tasks.length ? freePosition(at, all) : at
 }
 // Below, left of or above the coordinator, whichever is clear of every card
 // and visualizer. Otherwise step further away until it fits.
 function besideHub(): XYPosition {
  const h = positions[hub] || {x: 0, y: 0}
  const {width, height} = ALL_THREADS
  const taken = [
   ...Object.entries({...positions, ...drag}).map(([id, p]) => {
    const size = id === hub ? sizes.hub : lookup.has(id) ? sizes.step : sizes.action
    return {x: p.x, y: p.y, w: size.width, h: size.height}
   }),
   ...viz.nodes.map(n => n.data.win.rect)
  ]
  const gap = 40
  const free = (p: XYPosition) => !taken.some(r => p.x < r.x + r.w + gap && p.x + width + gap > r.x && p.y < r.y + r.h + gap && p.y + height + gap > r.y)
  const below = {x: h.x, y: h.y + sizes.hub.height + 56}
  const left = {x: h.x - width - 96, y: Math.round(h.y + (sizes.hub.height - height) / 2)}
  const above = {x: h.x, y: h.y - height - 56}
  for (const p of [below, left, above]) if (free(p)) return p
  for (let i = 1; i <= 250; i++) {
   const lower = offset(below, 0, i * 80),
    further = offset(left, -i * 80, 0)
   if (free(lower)) return lower
   if (free(further)) return further
  }
  return offset(left, -20000, 0)
 }
 // Brings a visualizer into view beside the coordinator and moves focus to it.
 function revealVisualizer(id: string) {
  requestAnimationFrame(() =>
   requestAnimationFrame(() => {
    void fitView({nodes: [{id: hub}, {id}], padding: {x: '4%', y: 55}, maxZoom: 1.08, minZoom: MIN_ZOOM})
    panel.current?.querySelector<HTMLElement>('.react-flow [data-vdock-window="' + CSS.escape(id) + '"]')?.focus({preventScroll: true})
   })
  )
 }
 // One follow-all node per project. Asking again reveals the existing one.
 function allThreads(view?: View) {
  const current = allThreadsNode
  if (current) {
   current.data.activate()
   if (view && current.data.win.view !== view) current.data.patch({view})
   revealVisualizer(current.id)
   return
  }
  const id = viz.openAll(besideHub(), view)
  if (id) revealVisualizer(id)
 }
 function create(kind: Kind, info: any = {}) {
  if (info.parent) setFolded(ids => ids.filter(id => id !== info.parent))
  onAction?.('new', {kind, ...info})
 }
 function copy(ids: string[]) {
  if (!ids.length) return
  setClipboard(ids)
  panel.current?.focus({preventScroll: true})
  notify(ids.length === 1 ? 'Node copied. Paste on the map with Ctrl+V.' : ids.length + ' nodes copied. Paste on the map with Ctrl+V.')
 }
 function duplicate(ids: string[], at?: XYPosition) {
  if (!ids.length) return
  const first = all[ids[0]]
  if (!first) return
  const target = at || offset(first, 36, sizes.step.height + 30)
  const next: Layout = {}
  for (const id of ids) {
   const pos = all[id] || first
   next[id] = freePosition(offset(target, pos.x - first.x, pos.y - first.y), {...all, ...next})
  }
  void send('graph', {action: 'duplicate', ids, positions: next})
 }
 function group(ids: string[]) {
  if (!ids.length) return
  const pts = ids.map(id => positions[id])
  const position = freePosition({x: Math.min(...pts.map(p => p.x)) - 350, y: pts.reduce((n, p) => n + p.y, 0) / pts.length}, all)
  void send('graph', {action: 'group', ids, position})
 }
 function menuFor(target: Element, point: MenuPoint) {
  const id = target.closest('.react-flow__node')?.getAttribute('data-id')
  const edge = target.closest('.react-flow__edge')?.getAttribute('data-id')
  if (typeof id === 'string' && (id === hub || lookup.has(id))) openNode(id, point)
  else if (edge) setMenu({page: 'edge', id: edge, point})
  else if (target.closest('.react-flow__nodesselection') && selection.length) setMenu({page: 'selection', point})
  else setMenu({page: 'pane', point, position: spot(point)})
 }
 function mapMenu(point: MenuPoint) {
  const el = panel.current
  if (!el) return
  setMenu({point, page: 'pane', position: spot(menuPoint(el))})
 }
 function connectNodes(link: Link) {
  const error = linkProblem(link, lookup)
  if (error) {
   notify(error)
   return
  }
  if (link.relation === 'parent') setFolded(ids => ids.filter(id => id !== link.source))
  void send('graph', {action: 'connect', ...link})
 }
 function popup(m: Menu) {
  const choices: Choice[] = []
  const {id, point, page, position} = m
  let title = 'Mission map',
   searchable = false
  const add = (icon: LucideIcon, label: string, run: () => void, options: Partial<Choice> = {}) => choices.push({icon, label, run, ...options})
  const t = lookup.get(id)
  function addVisualizers(ids: string[]) {
   add(ActivityIcon, 'Add visualizer', () => viz.open(ids), {group: 'visualizer'})
   add(Focus, 'Focus in visualizer', () => viz.open(ids, 'flow', true), {group: 'visualizer'})
   add(Workflow, 'Thread flow', () => viz.open(ids, 'flow'), {group: 'charts'})
   add(ChartGantt, 'Run timeline', () => viz.open(ids, 'timeline'), {group: 'charts'})
   add(FileStack, 'File activity', () => viz.open(ids, 'files'), {group: 'charts'})
  }
  function addSelection(ids: string[]) {
   if (!ids.length) return
   add(Group, 'Group selection', () => group(ids), {group: 'selection', hint: 'Ctrl+G'})
   add(Copy, 'Copy selection', () => copy(ids), {group: 'selection', hint: 'Ctrl+C'})
   add(CopyPlus, 'Duplicate selection', () => duplicate(ids), {group: 'selection', hint: 'Ctrl+D'})
   add(Save, 'Save as template', () => onAction?.('templateSave', {ids}), {group: 'selection'})
   add(X, 'Clear selection', () => setPicked([]), {group: 'selection'})
  }
  function addKinds() {
   for (const kind of Object.keys(kinds) as Kind[]) {
    const {name, icon} = kinds[kind]
    const parent = m.relation === 'parent' || descriptive(t) || descriptive({kind})
    if (m.fromInput && parent) continue
    const options = !t ? {} : m.fromInput ? {before: id} : parent ? {parent: id} : {depends: [id]}
    const hint = !t ? '' : m.fromInput ? 'Prerequisite' : parent ? 'Child' : 'Follow-up'
    add(icon, kind === 'note' && t ? 'Add linked note' : 'Add ' + name.toLowerCase(), () => create(kind, {position, ...options}), {hint})
   }
  }
  if (page === 'selection') {
   title = selection.length + ' selected'
   addVisualizers(selection)
   addSelection(selection)
  } else if (page === 'pane') {
   addVisualizers([])
   searchable = true
   addKinds()
   add(LayoutGrid, 'Use template', () => onAction?.('templates'))
   add(ClipboardPaste, 'Paste', () => duplicate(copied, position), {group: 'edit', hint: 'Ctrl+V', disabled: !copied.length})
   add(MousePointer2, 'Select all', () => setPicked([...shown]), {group: 'edit', hint: 'Ctrl+A', disabled: !shown.size})
   addSelection(selection)
   add(Network, 'Auto-arrange', actions.arrange, {group: 'layout', disabled: !shown.size})
   add(Focus, 'Fit map', () => fitView(fitOptions()), {group: 'layout'})
   add(Layers, 'Reset node positions', actions.reset, {group: 'layout'})
   add(ListTree, 'Manage nodes', () => onAction?.('manage'), {group: 'board'})
  } else if (page === 'create') {
   if (!t && id !== hub) return null
   searchable = true
   title = id === hub ? 'Add to mission' : m.fromInput ? 'Add prerequisite for ' + t.title : 'Connect to ' + t.title
   addKinds()
  } else if (page === 'link') {
   if (!t || id === undefined) return null
   searchable = true
   title = 'Connect from ' + t.title
   for (const relation of ['depends', 'parent'] as Relation[]) {
    for (const target of visible) {
     const link = {source: id, target: target.id, relation}
     if (linkProblem(link, lookup)) continue
     const child = relation === 'parent'
     add(child ? CornerDownRight : ArrowRight, target.title, () => connectNodes(link), {
      group: relation,
      hint: child ? 'Child' : 'Follow-up',
      id: relation + ':' + target.id
     })
    }
   }
  } else if (page === 'edge') {
   const linked = id?.startsWith(allEdgePrefix) && following.find(n => allEdgePrefix + n.id === id)
   if (linked) {
    title = 'Coordinator · ' + linked.data.label
    add(Focus, 'Show visualizer', () => {
     linked.data.activate()
     revealVisualizer(linked.id)
    })
    add(MessageSquare, 'Plan with coordinator', onChat, {group: 'work'})
    return <MapMenu key={id} point={point} title={title} choices={choices} close={() => setMenu(null)} />
   }
   const observation = viz.edges.find(e => e.id === id)
   if (observation) {
    const {source, target} = observation
    title = 'Following · ' + lookup.get(source)?.title
    add(Focus, 'Focus in visualizer', () => viz.open([source], 'flow', true, target))
    add(Unlink, 'Stop following', () => viz.detach(target, source))
    return <MapMenu key={id} point={point} title={title} choices={choices} close={() => setMenu(null)} />
   }
   const edge = edges.find(e => e.id === id)
   if (!edge) return null
   const {source, target} = edge
   const relation = edge.data?.relation
   const destination = lookup.get(target)
   if (!destination) return null
   title = (relation === 'parent' ? 'Parent link' : relation ? 'Dependency' : 'Coordinator') + ' · ' + destination.title
   addVisualizers([source, target])
   if (relation) {
    const insert = {source, target, relation}
    // With automatic layout, let ELK open space between the endpoints.
    const between = Object.keys(b.layout || {}).length ? spot(point) : undefined
    add(Plus, 'Insert task', () => create('task', {insert, position: between}))
    if (relation === 'depends') {
     add(ShieldCheck, 'Insert verification', () => create('verification', {insert, position: between}))
     add(GitFork, 'Insert decision', () => create('decision', {insert, position: between}))
    } else add(Boxes, 'Insert group', () => create('group', {insert, position: between}))
    add(Unlink, 'Disconnect', () => send('graph', {action: 'disconnect', ...insert}), {danger: true})
    add(ArrowLeft, 'Open source', () => select(source), {group: 'view'})
   } else if (!descriptive(destination)) {
    add(Plus, 'Add prerequisite', () => create('task', {before: target, position: adjacent(target, true)}))
   }
   add(ArrowRight, 'Open destination', () => select(target), {group: 'view'})
   add(Focus, 'Focus on destination', () => showFocus(target), {group: 'view'})
  } else if (id === hub) {
   title = 'Coordinator'
   // One action, no submenu: creates the project's follow-all visualizer at
   // once, linked to every shown thread and following new ones, or reveals
   // the existing one. Its visible hint and accessible name say All threads.
   add(ActivityIcon, 'Add visualizer', () => allThreads(), {group: 'visualizer', primary: true, hint: 'All threads', name: 'Add visualizer: All threads'})
   add(Workflow, 'Thread flow', () => allThreads('flow'), {group: 'visualizer'})
   add(ChartGantt, 'Run timeline', () => allThreads('timeline'), {group: 'visualizer'})
   add(FileStack, 'File activity', () => allThreads('files'), {group: 'visualizer'})
   add(Plus, 'Add task', () => create('task', {position: adjacent(hub)}))
   add(Flag, 'Add milestone', () => create('milestone', {position: adjacent(hub)}))
   add(ListTree, 'Manage nodes', () => onAction?.('manage'), {hint: 'Add / remove'})
   add(MessageSquare, 'Plan with coordinator', onChat, {group: 'work'})
   add(SlidersHorizontal, 'Coordinator model and effort', () => onAction?.('coordinatorSettings'), {group: 'work'})
   add(Route, 'Create roadmap', () => onAction?.('roadmap'), {group: 'work'})
   add(Rocket, 'Deploy agents', () => onAction?.('deploy', {}), {group: 'work', disabled: !tasks.some(executable)})
   add(UserRound, 'Configure agents', onSettings, {group: 'work'})
   add(ChartNoAxesColumn, 'Review progress', () => onAction?.('progress'), {group: 'board'})
   add(History, 'Project history', () => onAction?.('history', {}), {group: 'board'})
   add(LayoutGrid, 'Use template', () => onAction?.('templates'), {group: 'board'})
   add(Archive, 'Archive completed', () => onAction?.('completed'), {group: 'cleanup', disabled: !tasks.some(t => t.status === 'Succeeded')})
   add(PanelsTopLeft, 'Start fresh', () => onAction?.('fresh'), {group: 'cleanup', danger: true})
  } else {
   if (!t || id === undefined) return null
   title = t.title
   const details = () => onAction?.('details', {id})
   const action = (key: string) => () => onAction?.(key, {id})
   const active = t.status === 'Running' || b.runs.some((r: Run) => r.task === id && r.live)
   const chosen = selection.includes(id)
   const multi = chosen && selection.length > 1
   addVisualizers(multi ? selection : [id])
   if (multi) addSelection(selection)
   add(CornerDownRight, 'Add subtask', () => create('task', {parent: id, position: adjacent(id)}))
   add(StickyNote, 'Add linked note', () => create('note', {parent: id, position: adjacent(id)}))
   if (!descriptive(t)) {
    add(ArrowLeft, 'Add prerequisite', () => create('task', {before: id, position: adjacent(id, true)}))
    add(ArrowRight, 'Add follow-up', () => create('task', {depends: [id], position: adjacent(id)}))
   }
   add(Plus, 'Add connected node', () => setMenu({page: 'create', id, point, position: adjacent(id)}), {hint: 'More'})
   if (tasks.length > 1) add(Link2, 'Link existing node', () => setMenu({page: 'link', id, point}), {hint: 'More'})
   if (executable(t)) add(Rocket, 'Assign or deploy agent', action('deploy'), {group: 'run', disabled: active})
   if (executable(t) || t.kind === 'verification')
    add(Play, t.kind === 'verification' ? 'Run verification' : 'Run task', action('run'), {group: 'run', disabled: active || t.status === 'Succeeded'})
   if ((t.kind === 'decision' || t.kind === 'milestone') && t.status !== 'Succeeded')
    add(CheckCheck, t.kind === 'decision' ? 'Approve decision' : 'Complete milestone', action('approve'), {group: 'run'})
   add(FileText, 'Open details', details, {group: 'view'})
   add(PencilLine, 'Edit node', action('edit'), {group: 'view', disabled: active})
   if (executable(t)) add(GitPullRequest, t.contest?.attempts ? 'Compare attempts' : 'View changes', action('changes'), {group: 'view'})
   add(History, 'View history', action('history'), {group: 'view'})
   add(Scan, focus === id ? 'Exit focus' : 'Focus on node', () => (focus === id ? clear() : showFocus(id)), {group: 'view'})
   if (children.has(id))
    add(ListTree, folded.includes(id) ? 'Expand subtasks' : 'Collapse subtasks', () => nodes.find(n => n.id === id)?.data.toggle?.(), {group: 'view'})
   add(pinned(id) ? PinOff : Pin, pinned(id) ? 'Unpin node' : 'Pin node', () => send('graph', {action: 'pin', kind: 'task', id}), {group: 'view'})
   add(MousePointer2, chosen ? 'Remove from selection' : 'Add to selection', () => setPicked(chosen ? selection.filter(i => i !== id) : [...selection, id]), {
    group: 'edit',
    hint: 'Shift+click'
   })
   if (!multi) {
    add(CopyPlus, 'Duplicate', () => duplicate([id]), {group: 'edit', hint: 'Ctrl+D'})
    add(Copy, 'Copy', () => copy([id]), {group: 'edit', hint: 'Ctrl+C'})
    add(Save, 'Save as template', () => onAction?.('templateSave', {ids: [id]}), {group: 'edit'})
   }
   add(Archive, 'Archive node', action('archive'), {group: 'cleanup', disabled: active})
   add(Trash2, 'Delete node', action('delete'), {group: 'cleanup', danger: true, disabled: active})
  }
  return <MapMenu key={page + id} point={point} title={title} choices={choices} searchable={searchable} close={() => setMenu(null)} />
 }

 const press = useRef<{point: MenuPoint; timeout: number} | null>(null)
 const longPressed = useRef(false)
 const cancelPress = useCallback(() => {
  if (press.current) window.clearTimeout(press.current.timeout)
  press.current = null
 }, [])
 useEffect(() => cancelPress, [cancelPress])
 const clientPoint = (e: {clientX: number; clientY: number}) => ({x: e.clientX, y: e.clientY})
 function keyboard(e: React.KeyboardEvent<HTMLDivElement>) {
  const target = e.target as Element
  if (!e.currentTarget.contains(target) || target.closest('input,textarea,select,[contenteditable=true],[data-vdock-window]')) return
  const key = e.key.toLowerCase(),
   edge = target.closest('.react-flow__edge')
  const nodeId = target.closest('.react-flow__node')?.getAttribute('data-id')
  const ids = selection.length ? selection : typeof nodeId === 'string' && lookup.has(nodeId) ? [nodeId] : []
  if ((e.shiftKey && key === 'f10') || key === 'contextmenu' || (edge && (key === 'enter' || key === ' '))) {
   e.preventDefault()
   e.stopPropagation()
   menuFor(target, menuPoint(target))
   return
  }
  if (key === 'escape') {
   if (menu) setMenu(null)
   else if (focus) setFocus('')
   setPicked([])
   return
  }
  if (!(e.ctrlKey || e.metaKey) || e.altKey) return
  const command: Record<string, () => void> = {
   a: () => setPicked([...shown]),
   c: () => copy(ids),
   v: () => duplicate(copied),
   d: () => duplicate(ids),
   g: () => group(ids),
   z: e.shiftKey ? actions.redo : actions.undo,
   y: actions.redo
  }
  if (command[key]) {
   e.preventDefault()
   e.stopPropagation()
   command[key]()
  }
 }
 const link = ({source, target, sourceHandle}: {source: string; target: string; sourceHandle?: string | null}): Link => ({
  source,
  target,
  relation: sourceHandle === 'parent' ? 'parent' : 'depends'
 })
 // While dragging, only moved nodes get new objects; the rest keep theirs.
 const placedNodes = new Map<string, {base: Item; node: Item}>()
 const flowNodes = nodes.map(n => {
  const position = drag[n.id] || positions[n.id]
  const prev = cache.current.flow.get(n.id)
  const node = prev && prev.base === n && sameRecord(prev.node.position, position) ? prev.node : {...n, position, measured: sizes[n.type], style: passThrough}
  placedNodes.set(n.id, {base: n, node})
  return node
 })
 cache.current.flow = placedNodes

 if (plain) {
  // Windows opened in the full view stay on the map. A narrow screen has no room for them.
  const windows = plain.windows ? viz : {nodes: [], edges: []}
  return (
   <div className="flow-area plain-map" ref={panel} role="group" aria-label="Map">
    <ReactFlow<Item | VisualNode>
     nodes={[...flowNodes, ...windows.nodes.map(n => ({...n, draggable: false}))]}
     edges={[...edges, ...windows.edges]}
     nodeTypes={plainTypes}
     edgeTypes={edgeTypes}
     nodesDraggable={false}
     nodesConnectable={false}
     nodesFocusable={false}
     edgesFocusable={false}
     elementsSelectable={false}
     deleteKeyCode={null}
     attributionPosition="bottom-left"
     defaultViewport={viewport || undefined}
     onMoveEnd={(event, value) => {
      // Only a view the owner chose is kept, not one that the map fitted itself.
      if (event) saved.viewport = value
     }}
     fitView={!viewport}
     fitViewOptions={fit}
     minZoom={MIN_ZOOM}
     maxZoom={MAX_ZOOM}
     className="dark">
     <Background variant={BackgroundVariant.Dots} gap={gridGap} size={1.35} color="#2a373f" />
     <PlainControls
      moved={value => {
       saved.viewport = value
      }}
     />
     <ZoomDetail panel={panel} plain />
    </ReactFlow>
   </div>
  )
 }
 return (
  <div
   className="flow-area orbit-map"
   ref={panel}
   tabIndex={0}
   role="region"
   aria-label="Mission map. Shift and click to select multiple nodes. Shift and F10 opens actions."
   aria-description="Drag a card or the coordinator to reposition it. Drag a port to make a connection."
   onKeyDownCapture={keyboard}
   onContextMenu={e => {
    const target = e.target as HTMLElement
    if (!e.currentTarget.contains(target) || target.closest('.react-flow__panel,[data-vdock-window]')) return
    e.preventDefault()
    if (press.current) longPressed.current = true
    cancelPress()
    menuFor(target, clientPoint(e))
   }}
   onPointerDownCapture={e => {
    const target = e.target as HTMLElement
    longPressed.current = false
    if (!e.currentTarget.contains(target)) return
    cancelPress()
    if (target.closest('.react-flow__panel,.react-flow__handle,[data-vdock-window]')) return
    if (!target.closest('button,input,select')) e.currentTarget.focus({preventScroll: true})
    if (e.pointerType === 'mouse' || !e.isPrimary) return
    const point = clientPoint(e)
    press.current = {
     point,
     timeout: window.setTimeout(() => {
      longPressed.current = true
      menuFor(target, point)
      cancelPress()
     }, 550)
    }
   }}
   onPointerMoveCapture={e => {
    const p = press.current?.point
    if (p && Math.hypot(p.x - e.clientX, p.y - e.clientY) > 9) cancelPress()
   }}
   onPointerCancelCapture={cancelPress}
   onPointerUpCapture={cancelPress}
   onClickCapture={e => {
    // A touch release can dispatch a synthetic click on the portal beneath the finger.
    if (longPressed.current && e.detail > 0) {
     longPressed.current = false
     e.preventDefault()
     e.stopPropagation()
    }
   }}>
   <ReactFlow<Item | VisualNode>
    nodes={[...flowNodes, ...viz.nodes]}
    edges={[...edges, ...coordinatorEdges, ...viz.edges]}
    nodeTypes={nodeTypes}
    edgeTypes={edgeTypes}
    // Anchor at pointer-down. With a positive threshold XYDrag takes the first
    // movement as its origin, losing the entire drag on coalesced input.
    nodesDraggable
    nodeDragThreshold={0}
    nodesFocusable={false}
    deleteKeyCode={null}
    multiSelectionKeyCode={['Meta', 'Control', 'Shift']}
    onNodesChange={changes => {
     const entries = changes.toArray()
     if (entries.some(c => c.type === 'select'))
      setPicked(old => {
       const next = new Set(old.filter(id => shown.has(id)))
       for (const c of entries)
        if (c.type === 'select' && shown.has(c.id)) {
         if (c.selected) next.add(c.id)
         else next.delete(c.id)
        }
       return [...next]
      })
     const moved: Layout = {}
     let dragging = false
     for (const c of entries)
      if (c.type === 'position' && c.position) {
       if (viz.has(c.id)) {
        viz.move(c.id, c.position, !!c.dragging)
        continue
       }
       moved[c.id] = c.position
       dragging = dragging || !!c.dragging
      }
     if (Object.keys(moved).length) move(moved, dragging)
    }}
    onPaneClick={() => {
     setPicked([])
     setMenu(null)
    }}
    onEdgeClick={(e, edge) => {
     if (lookup.has(edge.target) || viz.has(edge.target)) setMenu({page: 'edge', id: edge.id, point: clientPoint(e)})
    }}
    isValidConnection={c => (viz.has(c.target) ? lookup.has(c.source) : !linkProblem(link(c), lookup))}
    onConnect={c => (viz.has(c.target) ? viz.follow(c.target, c.source) : connectNodes(link(c)))}
    onConnectEnd={(e, state) => {
     if (state.isValid || !state.fromNode) return
     const pointer = 'changedTouches' in e ? e.changedTouches[0] : e
     if (!pointer) return
     const point = clientPoint(pointer)
     const el = document.elementFromPoint(point.x, point.y)
     if (!el || !panel.current?.contains(el) || el.closest('.react-flow__panel')) return
     const id = state.fromNode.id,
      fromInput = state.fromHandle.type === 'target'
     const to = state.toNode?.id || el.closest('.react-flow__node')?.getAttribute('data-id')
     if (viz.has(id)) return
     if (to && viz.has(to)) {
      if (!fromInput) viz.follow(to, id)
      return
     }
     if (to) {
      if (state.toHandle?.type === state.fromHandle.type) {
       notify('Connect an output on the right to an input on the left.')
       return
      }
      const source = fromInput ? to : id,
       target = fromInput ? id : to
      const output = fromInput ? state.toHandle : state.fromHandle
      const relation = output?.id === 'parent' || (!output && descriptive(lookup.get(source))) ? 'parent' : 'depends'
      connectNodes({source, target, relation})
      return
     }
     if (fromInput && descriptive(lookup.get(id))) {
      notify('Use an existing parent output to link a note or group.')
      return
     }
     setMenu({page: 'create', point, id, fromInput, position: spot(point), relation: state.fromHandle.id === 'parent' ? 'parent' : 'depends'})
    }}
    connectionLineStyle={{stroke: 'var(--mint)', strokeWidth: 2}}
    defaultViewport={viewport || undefined}
    onMoveEnd={(_, value) => {
     saved.viewport = value
    }}
    fitView={!viewport}
    fitViewOptions={fit}
    minZoom={MIN_ZOOM}
    maxZoom={MAX_ZOOM}
    className="dark">
    <Background variant={BackgroundVariant.Dots} gap={gridGap} size={1.35} color="#2a373f" />
    <Controls {...actions} menu={mapMenu} hasNodes={!!tasks.length} fitOptions={fitOptions} />
    {!!tasks.length && (
     <Panel position="top-left" className="filters row">
      <label className="row">
       <ListFilter />
       <select aria-label="Filter map by status" value={filter} onChange={e => setFilter(e.target.value)}>
        <option value="All">All tasks</option>
        {['Planned', 'Waiting', 'Running', 'Reviewing', 'Succeeded', 'Attention'].map(x => (
         <option key={x}>{x}</option>
        ))}
       </select>
      </label>
      <input aria-label="Filter by agent, step or path" placeholder="Agent, step, path" value={query} onChange={e => search(e.target.value)} />
      {center && (
       <button className="map-focus" onClick={() => setFocus('')} title="Exit focus">
        <Scan />
        <span className="truncate">{center.title}</span>
        <X />
       </button>
      )}
      {!!folded.length && <button onClick={() => setFolded([])}>Expand all</button>}
      {!visible.length && <button onClick={clear}>Clear filters</button>}
      {!!visible.length && mapHidden > 0 && (
       <button
        className="map-reveal"
        onClick={clear}
        title="Clear the map filter, search, focus and folding. The visualizer's own filter stays."
        aria-label={mapHidden + (mapHidden === 1 ? ' thread' : ' threads') + ' hidden from All threads. Reveal by clearing map filters'}>
        <Eye />
        <span>{mapHidden} hidden</span>
        <b>Reveal</b>
       </button>
      )}
     </Panel>
    )}
    {!!tasks.length && !center && !folded.length && (
     <Panel position="top-right" className="map-viz-actions row">
      <div className="relationships row">
       <span /> Dependency <span /> Subtask
      </div>
     </Panel>
    )}
    <ZoomDetail panel={panel} plain={false} />
    {selection.length > 1 && (
     <Panel position="bottom-right" className="map-selection row">
      <button onClick={e => setMenu({page: 'selection', point: menuPoint(e.currentTarget)})}>
       <MousePointer2 />
       {selection.length} selected
       <Ellipsis />
      </button>
     </Panel>
    )}
   </ReactFlow>
   {viz.overlay}
   {menu && popup(menu)}
  </div>
 )
}

// Role quick actions (click, keyboard and drag onto a task) live in the Activity drawer's Agents
// tab, wired to this map's onNew and onDeploy handlers in main.tsx. Task cards keep their drop target.
export default function MissionMap(props: Controller) {
 const {b} = useOrbit()
 return (
  <ReactFlowProvider key={b.name}>
   <Canvas {...props} />
  </ReactFlowProvider>
 )
}
