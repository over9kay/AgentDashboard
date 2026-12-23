import {useCallback, useEffect, useId, useMemo, useRef, useState, type KeyboardEvent, type ReactNode} from 'react'
import {
 Activity,
 ChevronLeft,
 ChevronRight,
 Clock3,
 FileText,
 Hourglass,
 Lock,
 Monitor,
 Users,
 Workflow,
 ArrowLeftRight,
 ArrowRight,
 GitBranch,
 GitCompareArrows,
 GitPullRequest,
 Link2,
 Network,
 Search
} from 'lucide-react'
import {ProfileIcon} from '../mission-map/NodeActivity'
import {taskInk} from '../../shared/task-ink'
import {studio} from '../../../integrations/remote/studio'
import {
 GROUPS,
 LINK_TYPES,
 buildFiles,
 buildFlow,
 buildTimeline,
 changeLabel,
 chordLayout,
 describeLink,
 describeNode,
 describeRow,
 describeTile,
 formatDuration,
 normalizeBoard,
 resolveScope,
 squarify,
 strandAnchors,
 timeTicks,
 type Files,
 type Flow,
 type FlowNode,
 type LinkType,
 type Model,
 type Inspection,
 type RoleGroup,
 type Segment,
 type Timeline
} from './activity.ts'
import './visualizer-charts.css'

type View = 'flow' | 'timeline' | 'files'
type Size = {w: number; h: number}
type ItemProps = (key: string, label: string) => Record<string, any>

const f = (n: number) => (Number.isFinite(n) ? n.toFixed(1) : '0')
const clip = (s: string, n: number) => (s.length > n ? s.slice(0, Math.max(1, n - 1)) + '…' : s)
const groupLabel = (g: RoleGroup) => GROUPS.find(x => x.id === g)?.label || 'Other'
const clock = (t: number) => new Date(t).toLocaleString(undefined, {month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', second: '2-digit'})

function useStageSize(ref: {current: HTMLElement | null}) {
 const [size, setSize] = useState<Size>({w: 690, h: 420})
 useEffect(() => {
  const el = ref.current
  if (!el) return
  const measure = () => {
   const w = Math.round(el.clientWidth),
    h = Math.round(el.clientHeight)
   if (w > 0 && h > 0) setSize(s => (s.w === w && s.h === h ? s : {w, h}))
  }
  measure()
  if (typeof ResizeObserver === 'undefined') return
  const observer = new ResizeObserver(measure)
  observer.observe(el)
  return () => observer.disconnect()
 }, [ref])
 return size
}
function useSystemReducedMotion() {
 const query = '(prefers-reduced-motion: reduce)'
 const [value, setValue] = useState(() => typeof matchMedia === 'function' && matchMedia(query).matches)
 useEffect(() => {
  if (typeof matchMedia !== 'function') return
  const list = matchMedia(query),
   update = () => setValue(list.matches)
  list.addEventListener('change', update)
  return () => list.removeEventListener('change', update)
 }, [])
 return value
}
// Ticks only while an open interval is on screen and the page is visible. Board updates refresh it too.
function useNow(active: boolean, board: unknown) {
 const [now, setNow] = useState(() => Date.now())
 // The board the clock was last sampled for. Empty until the first commit, so mounting samples it too.
 const sampled = useRef<{board: unknown} | null>(null)
 useEffect(() => {
  if (sampled.current && sampled.current.board === board) return
  sampled.current = {board}
  setNow(Date.now())
 }, [board])
 useEffect(() => {
  if (!active) return
  const timer = setInterval(() => {
   if (!document.hidden) setNow(Date.now())
  }, 1000)
  return () => clearInterval(timer)
 }, [active])
 return now
}

function when(i: Inspection, now: number) {
 if (i.start != null && i.end != null) return clock(i.start) + ' – ' + clock(i.end) + ' · ' + formatDuration(i.end - i.start)
 if (i.start != null && i.live) return 'Since ' + clock(i.start) + ' · ' + formatDuration(Math.max(0, now - i.start)) + ' so far'
 if (i.start != null) return 'Started ' + clock(i.start) + ' · end not recorded'
 if (i.end != null) return 'Last recorded ' + clock(i.end)
 return i.kind === 'Relationship' ? 'Structural relationship · no time recorded' : 'Time not recorded'
}
// The footer keeps its own clock for a live selection, so elapsed time stays current in every view
// without re-rendering the chart. It ticks only while the selection is live and the page is visible.
function When({info, now}: {info: Inspection; now: number}) {
 const live = info.live && info.start != null
 const [tick, setTick] = useState(() => Date.now())
 useEffect(() => {
  if (!live) return
  setTick(Date.now())
  const timer = setInterval(() => {
   if (!document.hidden) setTick(Date.now())
  }, 1000)
  return () => clearInterval(timer)
 }, [live])
 return <>{when(info, live ? Math.max(now, tick) : now)}</>
}

function Empty({icon, title, children}: {icon: ReactNode; title: string; children: ReactNode}) {
 return (
  <div className="vc-empty" role="status">
   {icon}
   <strong>{title}</strong>
   <p>{children}</p>
  </div>
 )
}
function Chip({tone, children, kind = 'dot'}: {tone?: string; children: ReactNode; kind?: 'dot' | 'line' | 'hatch' | 'shared' | 'dash' | 'phase'}) {
 return (
  <span className={'vc-chip vc-chip-' + kind + (tone ? ' vc-g-' + tone : '')}>
   <i aria-hidden="true" />
   {children}
  </span>
 )
}
function LineSample({type}: {type: string}) {
 return (
  <svg className="vc-sample" width="22" height="8" aria-hidden="true">
   <line x1="1" y1="4" x2="21" y2="4" className={'vc-sample-line vc-type-' + type} />
  </svg>
 )
}

// Stable profile colours connect a thread to its files even when several builders are active.
function profileInk(name: string, group: RoleGroup) {
 if (group === 'other') return '#9daec2'
 if (group === 'coord') return '#ffca82'
 return taskInk(name || {review: 'Reviewer', research: 'Researcher', build: 'Developer'}[group])
}
const ink = (color: string) => ({'--tone': color}) as React.CSSProperties

// ---------------------------------------------------------------- Thread flow

const flowOrder: LinkType[] = ['review', 'shared', 'dependency', 'parent', 'inspection']
// Travelling specks on a live strand, identified by their position across the bundle.
const SPECKS = [
 {id: 'centre', u: 0},
 {id: 'outer', u: 0.6},
 {id: 'inner', u: -0.6}
]
const flowGlyph = {review: GitPullRequest, shared: GitCompareArrows, dependency: GitBranch, parent: Network, inspection: Search}
const nodeInk = (n: FlowNode) => profileInk(n.profiles[0], n.group)
const profileName = (n: FlowNode) => n.profiles.join(' + ') || 'Unassigned'

function activityLabel(n: FlowNode, model: Model) {
 if (n.noRuns) return n.status
 if (!model.remote) {
  const files = new Set(n.runs.flatMap(id => model.runById.get(id)?.files.map(f => f.path) || []))
  if (files.size) return files.size + (files.size === 1 ? ' file' : ' files')
 }
 const events = n.runs.reduce((count, id) => count + (model.eventsByRun.get(id)?.length || 0), 0)
 return events ? events + (events === 1 ? ' event' : ' events') : n.status
}

function FlowChart({flow, model, size, still, item, active}: {flow: Flow; model: Model; size: Size; still: boolean; item: ItemProps; active: string}) {
 const {w, h} = size,
  compact = w < 490
 const cx = w / 2,
  cy = h / 2
 const uid = useId().replace(/[^a-zA-Z0-9]/g, '')
 const ring = compact ? 5 : 7
 const R = Math.max(42, Math.min(cy - 33, cx - (compact ? 30 : Math.min(169, w * 0.3))))
 const {segments} = useMemo(() => chordLayout(flow.nodes, flow.nodes.length > 12 ? 0.06 : 0.135), [flow])
 const anchors = useMemo(() => strandAnchors(flow.links, segments), [flow, segments])
 const byKey = new Map(flow.nodes.map(n => [n.key, n]))
 const pt = (a: number, r: number) => [cx + r * Math.cos(a), cy + r * Math.sin(a)]
 const point = (a: number, r: number) => pt(a, r).map(f).join(' ')
 const arc = (a0: number, a1: number, r: number) => 'M' + point(a0, r) + 'A' + f(r) + ' ' + f(r) + ' 0 ' + (a1 - a0 > Math.PI ? 1 : 0) + ' 1 ' + point(a1, r)
 const selNode = active.startsWith('n:') ? active.slice(2) : ''
 const selLink = flow.links.find(l => 'l:' + l.key === active)
 const hot = new Set(selNode ? [selNode] : selLink ? [selLink.source, selLink.target] : [])
 const marks = (step: number, len: number) =>
  Array.from({length: step}, (_, i) => {
   const a = (i / step) * Math.PI * 2
   return 'M' + point(a, R + 20) + 'L' + point(a, R + 20 + len)
  }).join('')

 // Fit the callouts in two non-overlapping columns, keeping selected and active agents visible.
 const callouts = new Map<string, {y: number; side: number}>()
 const spacing = 46,
  budget = Math.floor((h - 38) / spacing)
 if (!compact)
  for (const side of [-1, 1]) {
   const points = flow.nodes
    .flatMap(n => {
     const seg = segments.get(n.key)
     if (!seg) return []
     const angle = (seg.a0 + seg.a1) / 2
     return Math.sign(Math.cos(angle)) === side ? [{n, y: pt(angle, R + ring + 9)[1], priority: hot.has(n.key) ? 2 : n.live ? 1 : 0}] : []
    })
    .sort((a, b) => b.priority - a.priority)
    .slice(0, budget)
    .sort((a, b) => a.y - b.y)
   let last = 14
   for (const [i, p] of points.entries()) {
    const y = Math.min(h - 22 - spacing * (points.length - i - 1), Math.max(last + spacing, p.y))
    callouts.set(p.n.key, {side, y})
    last = y
   }
  }
 // One selectable bundle per recorded relationship. Spread its strands within
 // the angular slot that strandAnchors allocated to this endpoint.
 const degree = new Map<string, number>()
 for (const l of flow.links) for (const k of [l.source, l.target]) degree.set(k, (degree.get(k) || 0) + 1)
 const spread = (key: string) => {
  const s = segments.get(key),
   count = degree.get(key) || 1
  return s ? Math.min(0.6, ((s.a1 - s.a0) / (count + 1)) * (count === 1 ? 0.79 : 0.47)) : 0
 }
 const density = Math.min(compact ? 12 : 24, Math.floor(150 / Math.max(1, flow.links.length)))
 return (
  <svg
   className="vc-svg vc-flow"
   width={w}
   height={h}
   role="group"
   aria-roledescription="chord diagram"
   aria-label={'Thread flow: ' + flow.nodes.length + ' agent threads and ' + flow.links.length + ' observed relationships'}>
   <g className="vc-orbit" aria-hidden="true">
    <circle cx={cx} cy={cy} r={R - 8} fill="#07161c" fillOpacity=".65" />
    <circle cx={cx} cy={cy} r={R + 29} />
    <path d={marks(R < 110 ? 72 : 144, 3)} stroke="#31444f" />
    <path d={marks(R < 110 ? 12 : 24, 7)} stroke="#567484" />
   </g>
   <g className="vc-links">
    {flow.links.map((l, i) => {
     const a = anchors.get(l.key),
      src = byKey.get(l.source),
      dst = byKey.get(l.target)
     if (!a || !src || !dst) return null
     const selected = 'l:' + l.key === active,
      related = selected || selNode === l.source || selNode === l.target
     const label = l.label + ': ' + src.label + ' to ' + dst.label + (l.live ? ' · live' : '')
     const gradient = 'strand' + uid + '-' + i
     const [x0, y0] = pt(a.s, R),
      [x1, y1] = pt(a.t, R)
     const s = spread(l.source),
      t = spread(l.target)
     const count = Math.max(1, Math.min(density, Math.ceil((R * (s + t)) / 3)))
     const strand = (u: number) => {
      const from = a.s + s * u,
       to = a.t - t * u
      const bend = 0.41 + 0.17 * Math.sin(i + u * 1.57),
       twist = 0.27 * Math.sin(i + u)
      return 'M' + point(from, R - 2) + 'C' + point(from + twist, R * bend) + ' ' + point(to + twist, R * bend) + ' ' + point(to, R - 2)
     }
     const d = strand(0)
     // Keep dense graphs bounded. Extra filaments are decorative, never extra events.
     const strands = Array.from({length: count}, (_, j) => strand(((j + 0.5) * 2) / count - 1)).join('')
     const color = nodeInk(src)
     return (
      <g
       key={l.key}
       {...item('l:' + l.key, label)}
       style={ink(color)}
       className={
        'vc-item vc-link vc-type-' +
        l.type +
        (selected ? ' is-selected' : '') +
        (related && !selected ? ' is-related' : '') +
        (active && !related ? ' is-dim' : '') +
        (l.focus ? '' : ' is-context')
       }>
       <title>{label}</title>
       <defs>
        <linearGradient id={gradient} gradientUnits="userSpaceOnUse" x1={x0} y1={y0} x2={x1} y2={y1}>
         <stop stopColor={color} />
         <stop offset="1" stopColor={nodeInk(dst)} />
        </linearGradient>
       </defs>
       <path d={d} className="vc-link-hit" />
       <g stroke={'url(#' + gradient + ')'}>
        {count > 1 && <path d={strands} className="vc-filaments" />}
        <path d={d} className="vc-link-line" />
       </g>
       {l.live &&
        !still &&
        SPECKS.slice(0, count > 8 ? 3 : 1).map((speck, j) => (
         <g key={speck.id} className="vc-speck" fill={j % 2 ? nodeInk(dst) : color}>
          <circle r="5.5" opacity=".17" />
          <circle r="2" stroke="#e4faff" strokeWidth=".6" />
          <animateMotion
           begin={-i * 0.37 - j * 1.41 + 's'}
           dur={3.5 + (i % 5) * 0.24 + 's'}
           repeatCount="indefinite"
           path={strand(speck.u)}
           {...(l.type === 'shared' && j === 1 ? {keyPoints: '1;0', keyTimes: '0;1', calcMode: 'linear'} : {})}
          />
         </g>
        ))}
      </g>
     )
    })}
   </g>
   <g className="vc-nodes">
    {flow.nodes.map(n => {
     const s = segments.get(n.key)
     if (!s) return null
     const selected = 'n:' + n.key === active,
      related = hot.has(n.key)
     const detail = activityLabel(n, model),
      name = profileName(n)
     const label =
      groupLabel(n.group).replace(/s$/, '') +
      ': ' +
      name +
      ' · ' +
      n.label +
      ' · ' +
      n.status +
      ' · ' +
      detail +
      (n.live ? ' · live' : '') +
      (n.focus ? '' : ' · context')
     const [lx, ly] = pt((s.a0 + s.a1) / 2, R + ring + 9)
     const pos = callouts.get(n.key),
      color = nodeInk(n)
     const elbow = cx + (pos?.side || 1) * (R + 33)
     const available = Math.min(138, cx - R - 65)
     const path = arc(s.a0, s.a1, R + ring / 2)
     return (
      <g
       key={n.key}
       {...item('n:' + n.key, label)}
       style={ink(color)}
       className={
        'vc-item vc-node vc-g-' +
        n.group +
        (selected ? ' is-selected' : '') +
        (related && !selected ? ' is-related' : '') +
        (active && !related ? ' is-dim' : '') +
        (n.focus ? '' : ' is-context') +
        (n.noRuns ? ' is-idle' : '')
       }>
       <title>{label}</title>
       <path d={path} className="vc-seg-hit" />
       <path d={path} className="vc-seg" strokeWidth={ring} />
       <path d={arc(s.a0, s.a1, R + ring + 5)} stroke={color} fill="none" strokeWidth="1.25" opacity=".78" />
       <path d={arc(s.a0, s.a1, R - 5)} stroke={color} fill="none" strokeWidth="4" strokeDasharray="1 3" opacity=".62" />
       {pos && (
        <g transform={'translate(' + elbow + ' ' + pos.y + ')'} className="vc-callout">
         <path d={'M' + (lx - elbow) + ' ' + (ly - pos.y) + ' L0 0 H' + pos.side * 4} fill="none" stroke={color} opacity=".63" />
         <circle cx={pos.side * 4} cy="0" r="2.6" fill={color} />
         <svg x={pos.side > 0 ? 13 : -available - 13} y={-21} width={available} height={42} overflow="hidden">
          <rect width="100%" height="100%" rx={5} className="vc-callout-hit" />
          <g transform="translate(1 3)" color={color}>
           <ProfileIcon name={n.profiles[0]} />
          </g>
          <text x="23" y="16" className="vc-name">
           {clip(name, Math.floor((available - 22) / 7.6))}
          </text>
          <text x="1" y="35" className="vc-data">
           {clip(detail, Math.floor(available / 6.5))}
          </text>
         </svg>
        </g>
       )}
       {n.live && <circle cx={f(lx)} cy={f(ly)} r="2.6" className={'vc-live' + (still ? '' : ' is-pulse')} />}
      </g>
     )
    })}
   </g>
  </svg>
 )
}

function FlowInspection({flow, info, slot, now}: {flow: Flow; info: Inspection; slot: string; now: number}) {
 const link = flow.links.find(l => 'l:' + l.key === slot)
 const src = flow.nodes.find(n => n.key === (link?.source ?? slot.slice(2)))
 const dst = link && flow.nodes.find(n => n.key === link.target)
 if (!src) return null
 const Icon = link && flowGlyph[link.type]
 const Arrow = link?.type === 'shared' ? ArrowLeftRight : ArrowRight
 const summary = link?.type === 'review' && src.task === dst?.task ? src.label + ' · ' + link.label + (link.count > 1 ? ' × ' + link.count : '') : info.what
 return (
  <>
   <span className="vc-relation-icon" style={ink(nodeInk(src))}>
    {Icon ? <Icon size={21} aria-hidden="true" /> : <ProfileIcon name={src.profiles[0]} />}
   </span>
   <div className="vc-inspect">
    <div className="vc-inspect-head" title={info.who}>
     <strong className="truncate" style={{color: nodeInk(src)}}>
      {profileName(src)}
     </strong>
     {dst && (
      <>
       <Arrow aria-hidden="true" />
       <strong className="truncate" style={{color: nodeInk(dst)}}>
        {profileName(dst)}
       </strong>
      </>
     )}
     {info.live && (
      <span className="vc-live-chip">
       <i className="signal" aria-hidden="true" />
       Live
      </span>
     )}
     <span className="vc-flow-time truncate" title={when(info, now)}>
      {info.live && info.start != null ? <When info={info} now={now} /> : info.end != null ? clock(info.end) : link?.label || info.kind}
     </span>
    </div>
    <p className="vc-what" title={info.title + ' · ' + info.what}>
     {!link && info.title + ' · '}
     {summary}
    </p>
   </div>
  </>
 )
}

// ---------------------------------------------------------------- Run timeline

// Only phases with a recorded end are drawn as bars.
type EndedSegment = Segment & {end: number}
const ended = (s: Segment): s is EndedSegment => s.end != null

function TimelineChart({
 tl,
 size,
 now,
 still,
 item,
 active,
 pid
}: {
 tl: Timeline
 size: Size
 now: number
 still: boolean
 item: ItemProps
 active: string
 pid: string
}) {
 const compact = size.w < 520
 const labelW = compact ? 0 : Math.round(Math.min(200, Math.max(128, size.w * 0.25)))
 const axisH = 30
 const rowH = Math.max(compact ? 52 : 44, Math.floor((size.h - axisH - 2) / Math.max(1, tl.rows.length)))
 const height = axisH + tl.rows.length * rowH + 2
 const x0 = labelW + 10,
  x1 = Math.max(x0 + 40, size.w - (compact ? 10 : 76))
 const span = Math.max(1, tl.t1 - tl.t0)
 const sx = (t: number) => x0 + ((t - tl.t0) / span) * (x1 - x0)
 const ticks = timeTicks(tl.t0, tl.t1, Math.max(1, Math.floor((x1 - x0) / 70)))
 const showNow = tl.open && now >= tl.t0 && now <= tl.t1
 const badgeX = Math.max(20, Math.min(size.w - 20, sx(now)))
 const elapsed = (ms: number) =>
  span < 3600000 ? String(Math.floor(ms / 60000)).padStart(2, '0') + ':' + String(Math.floor(ms / 1000) % 60).padStart(2, '0') : formatDuration(ms)
 const index = new Map(tl.rows.map((r, i) => [r.key, i]))
 const sel = active.startsWith('r:') ? active.slice(2) : ''
 const rowY = (i: number) => axisH + i * rowH
 const barH = Math.min(compact ? 26 : 38, rowH - (compact ? 30 : 18))
 const barOf = (i: number) => ({y: rowY(i) + Math.round((rowH - barH) / 2) + (compact ? 9 : 0), h: barH})
 const fills: Record<string, string> = {wait: 'url(#' + pid + '-wait)', unrecorded: 'url(#' + pid + '-unknown)'}
 const brief = {wait: 'Wait', review: 'Review', test: 'Check', start: 'Start', work: 'Work', unrecorded: 'No log', phase: 'Private'}
 return (
  <svg
   className="vc-svg vc-timeline"
   width={size.w}
   height={height}
   role="group"
   aria-roledescription="Gantt chart"
   aria-label={'Run timeline: ' + tl.rows.length + ' runs over ' + formatDuration(span)}>
   <defs>
    <pattern id={pid + '-wait'} width="6" height="6" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
     <rect width="6" height="6" className="vc-hatch-bg vc-hatch-wait" />
     <line x1="0" y1="0" x2="0" y2="6" className="vc-hatch-line vc-hatch-wait" />
    </pattern>
    <pattern id={pid + '-unknown'} width="6" height="6" patternUnits="userSpaceOnUse" patternTransform="rotate(-45)">
     <rect width="6" height="6" className="vc-hatch-bg vc-hatch-unknown" />
     <line x1="0" y1="0" x2="0" y2="6" className="vc-hatch-line vc-hatch-unknown" />
    </pattern>
   </defs>
   <g className="vc-axis" aria-hidden="true">
    {!compact && (
     <>
      <text x={8} y={18} className="vc-lane-heading">
       Agent / task
      </text>
      <text x={size.w - 5} y={18} textAnchor="end" className="vc-lane-heading">
       Elapsed
      </text>
     </>
    )}
    {ticks.map(t => {
     const x = sx(t.t),
      label = elapsed(t.t - tl.t0)
     // Keep the entire label inside the stage and reserve the live marker's space.
     const half = label.length * 3.6,
      cx = Math.max(half + 3, Math.min(size.w - half - 3, x))
     return (
      <g key={t.t}>
       <line x1={f(x)} x2={f(x)} y1={axisH - 4} y2={height} className="vc-grid" />
       {(!showNow || Math.abs(cx - badgeX) > half + 24) && (
        <text x={f(cx)} y={18} textAnchor="middle" className="vc-tick">
         {label}
        </text>
       )}
      </g>
     )
    })}
    {showNow && (
     <g className="vc-now">
      <line x1={f(sx(now))} x2={f(sx(now))} y1={axisH - 7} y2={height} />
      <rect x={f(badgeX - 18)} y={3} width={36} height={20} rx={5} fill="var(--mint)" fillOpacity=".14" />
      <text x={f(badgeX)} y={17} textAnchor="middle">
       Now
      </text>
     </g>
    )}
   </g>
   {tl.rows.map((row, i) => {
    const y = rowY(i),
     bar = barOf(i)
    const selected = row.key === sel
    const r = row.run
    const label = r.profile + ' · ' + row.title
    const aria =
     label +
     ' · ' +
     r.status +
     (row.waiting ? ' · ' + row.waiting : '') +
     (row.start != null && row.end != null ? ' · ' + formatDuration(row.end - row.start) : '')
    const lastEnd = row.end != null ? sx(row.end) : row.start != null ? sx(row.start) : x0
    const labelX = 8 + Math.min(row.depth, 3) * 12
    const chars = Math.max(5, Math.floor(((compact ? size.w - 85 : labelW) - labelX - 8) / 7))
    const mid = bar.y + bar.h / 2
    const tone = profileInk(r.profile, r.group)
    return (
     <g
      key={row.key}
      {...item('r:' + row.key, aria)}
      color={tone}
      style={ink(tone)}
      className={'vc-item vc-row vc-g-' + r.group + (selected ? ' is-selected' : '') + (row.focus ? '' : ' is-context')}>
      <title>{aria}</title>
      <line x1={0} x2={size.w} y1={y} y2={y} stroke="var(--vc-line)" />
      <rect x="1" y={y} width={size.w - 2} height={rowH} rx={5} className="vc-row-bg" />
      <svg x={labelX} y={y} width={Math.max(1, (compact ? size.w - 85 : labelW) - labelX)} height={rowH} overflow="hidden">
       <text x={0} y={compact ? bar.y - y - 7 : rowH / 2 - 2} className="vc-row-label">
        {row.depth ? '↳ ' : ''}
        {clip(compact ? label : r.profile, chars)}
       </text>
       {!compact && (
        <text x={0} y={rowH / 2 + 14} className="vc-row-task">
         {clip(row.title, chars)}
        </text>
       )}
      </svg>
      {row.start == null ? (
       <text x={x0} y={mid + 4} className="vc-row-note">
        No start time recorded
       </text>
      ) : (
       <>
        {row.segments
         .filter(ended)
         .map(s => {
          const a = sx(s.start),
           width = Math.max(1.5, sx(s.end) - a - 1)
          const room = Math.floor((width - 12) / 6.8)
          const full = s.kind === 'unrecorded' ? 'No phase log' : s.label
          const caption = full.length <= room ? full : brief[s.kind]
          const phase =
           s.kind === 'wait'
            ? 'var(--gold)'
            : s.kind === 'test'
              ? 'var(--blue)'
              : s.kind === 'review'
                ? 'var(--vc-violet)'
                : s.kind === 'unrecorded' || s.kind === 'phase'
                  ? '#9dadbf'
                  : tone
          return (
           <g key={s.key} color={phase}>
            <title>{s.label + ' · ' + formatDuration(s.end - s.start)}</title>
            <rect
             x={f(a)}
             y={bar.y}
             width={f(width)}
             height={bar.h}
             rx={Math.min(5, width / 5)}
             className={'vc-bar vc-kind-' + s.kind + (s.current ? ' is-current' : '')}
             style={fills[s.kind] ? {fill: fills[s.kind]} : undefined}
            />
            {caption.length <= room && (
             <svg x={f(a + 6)} y={bar.y} width={f(width - 12)} height={bar.h} overflow="hidden">
              <text y={bar.h / 2 + 4} className="vc-phase">
               {caption}
              </text>
             </svg>
            )}
           </g>
          )
         })}
        {row.endState === 'unknown' && (
         <>
          <path
           d={'M' + f(sx(row.start)) + ' ' + (bar.y - 1) + 'l4 ' + (bar.h / 2 + 1) + 'l-4 ' + (bar.h / 2 + 1) + 'l-4 ' + (-bar.h / 2 - 1) + 'z'}
           className="vc-start-mark"
          />
          {!row.segments.some(s => s.end != null) && (
           <text x={f(Math.min(x1 - 101, sx(row.start) + 8))} y={mid + 4} className="vc-row-note">
            End not recorded
           </text>
          )}
         </>
        )}
        {row.endState === 'live' && <circle cx={f(lastEnd)} cy={bar.y + bar.h / 2} r="3" className={'vc-live' + (still ? '' : ' is-pulse')} />}
        {row.waiting && <Hourglass x={size.w - 74} y={compact ? bar.y - 17 : mid - 6} width={12} height={12} className="vc-wait-icon" aria-hidden="true" />}
        {row.end != null && (
         <text x={size.w - 5} y={compact ? bar.y - 7 : mid + 4} textAnchor="end" className="vc-duration">
          {formatDuration(row.end - row.start)}
         </text>
        )}
       </>
      )}
     </g>
    )
   })}
   <g className="vc-handoffs" aria-hidden="true">
    {tl.handoffs.map(hf => {
     const a = index.get(hf.from),
      b = index.get(hf.to)
     if (a == null || b == null) return null
     const x = sx(hf.time),
      ya = barOf(a),
      yb = barOf(b)
     const hot = sel === hf.from || sel === hf.to
     return (
      <g key={hf.key} className={'vc-handoff vc-type-' + hf.type + (hot ? ' is-related' : '')}>
       <line x1={f(x)} x2={f(x)} y1={ya.y + ya.h} y2={yb.y - 1} />
       <path d={'M' + f(x - 3) + ' ' + (yb.y - 4) + 'L' + f(x) + ' ' + yb.y + 'L' + f(x + 3) + ' ' + (yb.y - 4)} />
      </g>
     )
    })}
   </g>
  </svg>
 )
}

// ---------------------------------------------------------------- File activity

function FilesChart({files, size, item, active, pid}: {files: Files; size: Size; item: ItemProps; active: string; pid: string}) {
 const rects = useMemo(() => squarify(files.tiles, {x: 0, y: 0, w: size.w, h: size.h}), [files, size.w, size.h])
 const sel = active.startsWith('t:') ? active.slice(2) : ''
 return (
  <svg
   className="vc-svg"
   width={size.w}
   height={size.h}
   role="group"
   aria-roledescription="treemap"
   aria-label={files.remote ? 'Anonymized working-file activity per run' : 'File activity treemap: ' + files.tiles.length + ' tiles'}>
   <defs>
    <pattern id={pid + '-unknown'} width="6" height="6" patternUnits="userSpaceOnUse" patternTransform="rotate(-45)">
     <line x1="0" y1="0" x2="0" y2="6" className="vc-hatch-line vc-hatch-unknown" />
    </pattern>
   </defs>
   {rects.map(t => {
    const {x, y, w, h} = t.rect
    const selected = t.key === sel
    const counts = files.remote
     ? t.events + (t.events === 1 ? ' update' : ' updates')
     : t.measure === 'aggregate'
       ? t.contributorCount + ' runs'
       : changeLabel(t.added, t.removed, t.measure).replace(' (some counts unknown)', ' · partial').replace(' (no line changes)', '')
    const label = files.remote
     ? t.label + ' · ' + t.dir + ' · ' + counts
     : t.measure === 'aggregate'
       ? t.label
       : t.path + ' · ' + counts + (t.shared ? ' · shared across ' + t.worktrees + ' worktrees' : '')
    const chars = Math.floor((w - 17) / 7.2)
    const owners = Array.from(new Set(t.contributors.map(c => c.profile))).filter(Boolean)
    const large = w > 145 && h > 113
    return (
     <g
      key={t.key}
      {...item('t:' + t.key, label)}
      style={ink(profileInk(owners[0], t.group))}
      className={
       'vc-item vc-tile vc-g-' +
       t.group +
       ' vc-measure-' +
       t.measure +
       (t.shared ? ' is-shared' : '') +
       (selected ? ' is-selected' : '') +
       (active && !selected ? ' is-dim' : '')
      }>
      <title>{label}</title>
      <rect x={f(x + 1)} y={f(y + 1)} width={f(Math.max(0, w - 2))} height={f(Math.max(0, h - 2))} rx="7" className="vc-tile-box" />
      {t.measure === 'unknown' && w > 6 && h > 6 && (
       <rect x={f(x + 1)} y={f(y + 1)} width={f(w - 2)} height={f(h - 2)} rx="4" className="vc-tile-hatch" style={{fill: 'url(#' + pid + '-unknown)'}} />
      )}
      {t.shared && w > 10 && h > 10 && <rect x={f(x + 4)} y={f(y + 4)} width={f(w - 8)} height={f(h - 8)} rx="3" className="vc-tile-shared" />}
      {h > 80 && w > 76 && owners.length > 0 && (
       <text x={f(x + 9)} y={f(y + h - 12)} fontSize="11.5" fill="var(--tone)">
        {clip(owners.join(' + '), chars)}
       </text>
      )}
      {w > 58 && h > 24 && chars > 3 && (
       <text x={f(x + 8)} y={f(y + 17)} className="vc-tile-label">
        {clip(t.label, chars)}
       </text>
      )}
      {w > 58 && h > 40 && chars > 3 && (
       <text x={f(x + 8)} y={f(y + 31)} className="vc-tile-sub">
        {clip(files.remote ? t.dir : t.dir || 'project root', chars)}
       </text>
      )}
      {w > 58 && h > 56 && chars > 3 && (
       <text
        x={f(x + 8)}
        y={f(y + (large ? 59 : 45))}
        style={large ? {fontSize: 14, fontWeight: 600} : undefined}
        className={'vc-tile-count' + (t.measure === 'unknown' ? ' is-unknown' : '')}>
        {clip(counts + (t.shared ? ' · shared' : ''), large ? Math.floor((w - 15) / 9) : chars)}
       </text>
      )}
     </g>
    )
   })}
  </svg>
 )
}

// ---------------------------------------------------------------- Window

const HINTS: Record<View, string> = {
 flow: 'Select a thread arc or strand to see what happened, who was involved and when. Arrow keys move between items.',
 timeline: 'Select a run to inspect its recorded phases, waits and handoffs. Arrow keys move between runs.',
 files: 'Select a file to see its contributors and recorded line counts. Arrow keys move between files.'
}

export default function VisualizerCharts({board, scope, view, reduced}: {board: any; scope: string[]; view: 'flow' | 'timeline' | 'files'; reduced: boolean}) {
 const remote = studio
 const current: View = view === 'timeline' || view === 'files' ? view : 'flow'
 const model = useMemo(() => normalizeBoard(board, studio), [board])
 const scopeKey = JSON.stringify(Array.isArray(scope) ? scope.slice(0, 200) : [])
 const sc = useMemo(() => resolveScope(model, JSON.parse(scopeKey)), [model, scopeKey])
 const systemReduced = useSystemReducedMotion()
 const still = !!reduced || systemReduced
 const now = useNow(current === 'timeline' && model.hasOpen, board)
 const stageRef = useRef<HTMLDivElement>(null)
 const size = useStageSize(stageRef)
 const rawId = useId()
 const pid = 'vc' + rawId.replace(/[^a-zA-Z0-9_-]/g, '')
 const flow = useMemo(() => (current === 'flow' ? buildFlow(model, sc) : null), [current, model, sc])
 const timeline = useMemo(() => (current === 'timeline' ? buildTimeline(model, sc, now) : null), [current, model, sc, now])
 const files = useMemo(() => (current === 'files' ? buildFiles(model, sc) : null), [current, model, sc])
 const [selected, setSelected] = useState<Record<View, string>>({flow: '', timeline: '', files: ''})
 // Start with an observed handoff when available, without dimming the remaining diagram.
 const keys = useMemo(
  () =>
   flow
    ? [
       ...flow.links
        .slice()
        .sort((a, b) => flowOrder.indexOf(a.type) - flowOrder.indexOf(b.type))
        .map(l => 'l:' + l.key),
       ...flow.nodes.map(n => 'n:' + n.key)
      ]
    : timeline
      ? timeline.rows.map(r => 'r:' + r.key)
      : files
        ? files.tiles.map(t => 't:' + t.key)
        : [],
  [flow, timeline, files]
 )
 const indexOf = useMemo(() => new Map(keys.map((k, i) => [k, i])), [keys])
 // Selections are keyed by stable IDs, so live updates keep them. A vanished item simply shows nothing.
 const sel = selected[current]
 const active = indexOf.has(sel) ? sel : ''
 const inspected = active || (flow ? keys[0] : '')
 const index = indexOf.get(inspected) ?? -1
 const tabStop = active || keys[0] || ''
 const pending = useRef('')
 const rootRef = useRef<HTMLDivElement>(null)
 const choose = useCallback(
  (key: string, focus = false) => {
   setSelected(s => (s[current] === key ? s : {...s, [current]: key}))
   if (focus) pending.current = key
  },
  [current]
 )
 useEffect(() => {
  const key = pending.current
  if (!key) return
  pending.current = ''
  const i = indexOf.get(key)
  const el = i == null ? null : (rootRef.current?.querySelector('[data-vc-i="' + i + '"]') as HTMLElement | SVGElement | null)
  el?.focus({preventScroll: false})
  if (el && 'scrollIntoView' in el) el.scrollIntoView({block: 'nearest', inline: 'nearest'})
 })
 const step = (delta: number, focus: boolean) => {
  if (!keys.length) return
  const i = index < 0 ? (delta > 0 ? 0 : keys.length - 1) : (index + delta + keys.length) % keys.length
  choose(keys[i], focus)
 }
 const onKeyDown = (e: KeyboardEvent) => {
  const target = e.target as Element
  if (!target.closest?.('.vc-item')) return
  if (e.key === 'ArrowRight' || e.key === 'ArrowDown') {
   e.preventDefault()
   step(1, true)
  } else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') {
   e.preventDefault()
   step(-1, true)
  } else if (e.key === 'Home' && keys.length) {
   e.preventDefault()
   choose(keys[0], true)
  } else if (e.key === 'End' && keys.length) {
   e.preventDefault()
   choose(keys[keys.length - 1], true)
  } else if (e.key === 'Escape' && active) {
   e.preventDefault()
   choose('')
  }
 }
 const item: ItemProps = (key, label) => ({
  role: 'button',
  tabIndex: key === tabStop ? 0 : -1,
  'aria-pressed': key === active,
  'aria-label': label,
  'data-vc-i': indexOf.get(key),
  onClick: () => choose(key),
  onKeyDown: (e: KeyboardEvent) => {
   if (e.key === 'Enter' || e.key === ' ') {
    e.preventDefault()
    choose(key)
   }
  }
 })
 const inspection: Inspection | null = useMemo(() => {
  if (!inspected) return null
  const id = inspected.slice(2)
  if (flow && inspected.startsWith('n:')) {
   const n = flow.nodes.find(x => x.key === id)
   return n ? describeNode(model, flow, n) : null
  }
  if (flow && inspected.startsWith('l:')) {
   const l = flow.links.find(x => x.key === id)
   return l ? describeLink(flow, l, model.remote) : null
  }
  if (timeline) {
   const r = timeline.rows.find(x => x.key === id)
   return r ? describeRow(r, timeline.rows) : null
  }
  if (files) {
   const t = files.tiles.find(x => x.key === id)
   return t ? describeTile(t, files.remote) : null
  }
  return null
 }, [inspected, flow, timeline, files, model])

 const notes: ReactNode[] = []
 if (!sc.all)
  notes.push(
   <span key="scope">
    {'Focused on ' +
     sc.focus.size +
     (sc.focus.size === 1 ? ' thread' : ' threads') +
     ' with connected context' +
     (sc.missing.length ? ' · ' + sc.missing.length + ' not found' : '')}
   </span>
  )
 if (flow && flow.omittedNodes) notes.push(<span key="on">{flow.omittedNodes + ' quieter threads not shown'}</span>)
 if (flow && flow.omittedLinks) notes.push(<span key="ol">{flow.omittedLinks + ' links not shown'}</span>)
 if (timeline && timeline.omitted) notes.push(<span key="to">{timeline.omitted + ' earlier or untimed runs not shown'}</span>)
 if (timeline && timeline.rows.some(r => r.segments.some(s => s.kind === 'unrecorded')))
  notes.push(<span key="tu">Hatched bars predate the recent activity log</span>)
 if (files && files.hidden && !files.remote)
  notes.push(
   <span key="fh">
    <Lock aria-hidden="true" />
    {files.hidden + ' private ' + (files.hidden === 1 ? 'path' : 'paths') + ' hidden'}
   </span>
  )
 if (files && files.capped) notes.push(<span key="fc">Grouped tile size is capped</span>)
 if (model.truncated.tasks)
  notes.push(<span key="tt">{'Newest ' + model.tasks.length + ' tasks analysed · ' + model.truncated.tasks + ' older not shown'}</span>)
 if (model.truncated.runs) notes.push(<span key="tr">{'Latest ' + model.runs.length + ' runs analysed'}</span>)

 const legend =
  current === 'flow' ? null : current === 'timeline' ? (
   <>
    <Chip tone="build">Work phase</Chip>
    <Chip kind="hatch" tone="coord">
     Wait
    </Chip>
    <Chip tone="review">Review</Chip>
    <Chip tone="research">Check</Chip>
    {remote && <Chip kind="phase">Phase details on This PC</Chip>}
    <Chip kind="hatch">Phases not recorded</Chip>
    <Chip kind="dash" tone="review">
     Handoff
    </Chip>
   </>
  ) : remote ? null : (
   <>
    <span>Area by lines changed</span>
    <Chip kind="shared">Shared path</Chip>
    <Chip kind="hatch">Counts unknown</Chip>
   </>
  )

 const noActivity = !model.tasks.length && !model.runs.length
 const notFound = !sc.all && !sc.focus.size
 let body: ReactNode
 if (noActivity)
  body = (
   <Empty icon={<Activity aria-hidden="true" />} title="No activity yet">
    Agent threads, runs and file changes appear here once work starts on this project.
   </Empty>
  )
 else if (notFound)
  body = (
   <Empty icon={<Workflow aria-hidden="true" />} title="Selected threads are not on this board">
    They may be archived or removed. Clear the selection to see all threads.
   </Empty>
  )
 else if (flow)
  body = flow.nodes.length ? (
   <FlowChart model={model} flow={flow} size={size} still={still} item={item} active={active} />
  ) : (
   <Empty icon={<Workflow aria-hidden="true" />} title="No threads in this view">
    There are no active threads or recorded relationships for this selection.
   </Empty>
  )
 else if (timeline)
  body = timeline.rows.length ? (
   <TimelineChart tl={timeline} size={size} now={now} still={still} item={item} active={active} pid={pid} />
  ) : (
   <Empty icon={<Clock3 aria-hidden="true" />} title="No runs recorded">
    Runs appear on the timeline when an agent starts work on these threads.
   </Empty>
  )
 else if (files)
  body = files.tiles.length ? (
   <FilesChart files={files} size={size} item={item} active={active} pid={pid} />
  ) : files.remote ? (
   <Empty icon={<Monitor aria-hidden="true" />} title="No anonymized file activity">
    Studio Remote receives no file names or line counts. Detailed file information is available on This PC.
   </Empty>
  ) : (
   <Empty icon={<FileText aria-hidden="true" />} title="No file changes recorded">
    Changed files appear when builders report working files or merge their changes.
   </Empty>
  )

 return (
  <div className={'vc vc-view-' + current + (still ? ' vc-still' : '')} ref={rootRef}>
   {(legend || notes.length > 0 || remote) && (
    <div className="vc-meta">
     {legend && (
      <div className="vc-legend" aria-label="Legend">
       {legend}
      </div>
     )}
     {(notes.length > 0 || remote) && (
      <div className="vc-notes">
       {remote && (
        <span className="vc-remote">
         <Lock aria-hidden="true" />
         {current === 'files'
          ? 'Studio Remote shows anonymized activity only. Detailed file information is available on This PC.'
          : current === 'flow'
            ? 'Studio Remote · shared-file links and detailed file information are available on This PC.'
            : 'Studio Remote · sanitized phases only.'}
        </span>
       )}
       {notes}
      </div>
     )}
    </div>
   )}
   <div className="vc-stage" ref={stageRef} onKeyDown={onKeyDown}>
    {body}
    {!!flow?.nodes.length && (
     <div className="vc-link-count">
      <Link2 aria-hidden="true" />
      <strong>{flow.links.length}</strong>
      {flow.links.length === 1 ? 'connection' : 'connections'}
     </div>
    )}
   </div>
   {!!flow?.links.length && (
    <div className="vc-legend vc-flow-key" aria-label="Legend">
     {flowOrder
      .filter(t => flow.links.some(l => l.type === t))
      .map(t => (
       <span key={t} className="vc-chip" title={LINK_TYPES[t].legend}>
        <LineSample type={t} />
        {LINK_TYPES[t].label}
       </span>
      ))}
    </div>
   )}
   <footer className="vc-footer" aria-label="Inspection">
    <button type="button" className="icon vc-nav" onClick={() => step(-1, false)} disabled={!keys.length} aria-label="Previous item">
     <ChevronLeft />
    </button>
    {flow && inspection ? (
     <FlowInspection flow={flow} info={inspection} slot={inspected} now={now} />
    ) : (
     <div className="vc-inspect">
      {inspection ? (
       <>
        <div className="vc-inspect-head">
         <span className="label vc-kind">{inspection.kind}</span>
         <strong className="truncate" title={inspection.title}>
          {inspection.title}
         </strong>
         {inspection.live && (
          <span className="vc-live-chip">
           <i className="signal" aria-hidden="true" />
           Live
          </span>
         )}
         <span className="mono vc-pos">
          {index + 1} / {keys.length}
         </span>
        </div>
        <p className="vc-what">{inspection.what}</p>
        <div className="vc-facts">
         <span title="Who was involved">
          <Users aria-hidden="true" />
          <span className="truncate">{inspection.who || 'No agent recorded'}</span>
         </span>
         <span title="When">
          <Clock3 aria-hidden="true" />
          <span className="truncate">
           <When info={inspection} now={now} />
          </span>
         </span>
        </div>
       </>
      ) : (
       <p className="vc-hint">{keys.length ? HINTS[current] : 'Nothing to inspect yet.'}</p>
      )}
     </div>
    )}
    {flow && inspection && (
     <span className="vc-pos">
      {index + 1} / {keys.length}
     </span>
    )}
    <button type="button" className="icon vc-nav" onClick={() => step(1, false)} disabled={!keys.length} aria-label="Next item">
     <ChevronRight />
    </button>
    <span className="vc-sr" aria-live="polite">
     {inspection ? inspection.kind + ': ' + inspection.title : ''}
    </span>
   </footer>
  </div>
 )
}
