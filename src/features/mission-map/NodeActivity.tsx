import {memo, useEffect, useId, useMemo, useState} from 'react'
import {Bot, Boxes, CircleCheck, ClipboardCheck, CodeXml, Compass, Flag, Gauge, GitFork, Link2, Palette, Search, ShieldCheck, StickyNote} from 'lucide-react'
import {BUCKETS, activityIndex, createTicker, liveClock, scrub, summarizeActivity, type ActivitySummary} from './node-activity'
import {descendants, descriptive} from './mapGraph'
import './node-activity.css'

const profileIcons = new Map([
 ['Developer', CodeXml],
 ['Frontend', Palette],
 ['Architect', Compass],
 ['Integrator', ShieldCheck],
 ['Verification', ShieldCheck],
 ['Reviewer', ClipboardCheck],
 ['QA Engineer', ClipboardCheck],
 ['Performance Engineer', Gauge],
 ['Researcher', Search]
])
export function ProfileIcon({name}: {name: string}) {
 const Icon = profileIcons.get(name) || Bot
 return <Icon size={15} aria-hidden="true" />
}

// One timer for every node. It runs only while some node shows a live,
// changing window and the tab is visible, fires on bucket edges and stops
// with the last subscriber. Hiding the tab cancels it; its visibility
// listener redraws at once and re-arms when the tab is shown again.
const ticker = createTicker({
 now: () => Date.now(),
 set: (fn, ms) => setTimeout(fn, ms),
 clear: id => clearTimeout(id),
 hidden: () => typeof document !== 'undefined' && document.hidden,
 watch: fn => {
  if (typeof document === 'undefined') return () => {}
  document.addEventListener('visibilitychange', fn)
  return () => document.removeEventListener('visibilitychange', fn)
 }
})

const W = 100,
 H = 20,
 TOP = 2,
 BOTTOM = H - 1.5
const x = (i: number) => ((i + 0.5) * W) / BUCKETS

function Spark({a}: {a: ActivitySummary}) {
 const fill = 'activity-fill-' + useId()
 // A floor of four events per bucket keeps a single event small instead of full height.
 const scale = Math.max(4, a.peak)
 const y = (v: number) => BOTTOM - (v / scale) * (BOTTOM - TOP)
 // One segment per stretch of known buckets, identified by the bucket it starts at.
 const segments: {start: number; line: string; area: string}[] = []
 let run: [number, number][] = []
 let start = 0
 const flush = () => {
  if (!run.length) return
  const pts: [number, number][] =
   run.length === 1
    ? [
       [run[0][0] - W / BUCKETS / 2, run[0][1]],
       [run[0][0] + W / BUCKETS / 2, run[0][1]]
      ]
    : run
  const d = pts.map(([px, py], i) => (i ? 'L' : 'M') + px.toFixed(2) + ' ' + py.toFixed(2)).join('')
  // pts is never empty here: it holds two points or the non-empty run.
  segments.push({start, line: d, area: d + 'L' + pts[pts.length - 1][0].toFixed(2) + ' ' + BOTTOM + 'L' + pts[0][0].toFixed(2) + ' ' + BOTTOM + 'Z'})
  run = []
 }
 a.buckets.forEach((v, i) => {
  if (v === null) flush()
  else {
   if (!run.length) start = i
   run.push([x(i), y(v)])
  }
 })
 flush()
 const firstKnown = a.buckets.findIndex(v => v !== null)
 const unknownTo = firstKnown < 0 ? W : x(firstKnown)
 return (
  <svg className="node-activity-spark" viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" aria-hidden="true" focusable="false">
   <defs>
    <linearGradient id={fill} x1="0" x2="0" y1="0" y2="1">
     <stop stopColor="var(--na-tone)" stopOpacity=".33" />
     <stop offset="1" stopColor="var(--na-tone)" stopOpacity=".02" />
    </linearGradient>
   </defs>
   {unknownTo > 0 && <line className="node-activity-unknown" x1="0" x2={unknownTo} y1={BOTTOM} y2={BOTTOM} />}
   {a.starts.map(i => (
    <line key={i} className="node-activity-start" x1={x(i)} x2={x(i)} y1={TOP} y2={H} />
   ))}
   {segments.map(s => (
    <path key={'a' + s.start} fill={'url(#' + fill + ')'} d={s.area} />
   ))}
   {segments.map(s => (
    <path key={'l' + s.start} className="node-activity-line" d={s.line} />
   ))}
  </svg>
 )
}

type Props = {board: any; task: any; status: string; reduced: boolean}
// The engine fields the context card reads from board tasks and runs. Everything else is ignored.
type TaskEntry = {archivedAt?: unknown}
type RunEntry = {live?: unknown; task?: unknown}

function NodeActivity({board, task, status, reduced}: Props) {
 const [, redraw] = useState(0)
 const index = activityIndex(board)
 // Render reads the quantized clock; only ticking nodes subscribe to redraws.
 const clock = liveClock(Date.now())
 const a = useMemo(() => summarizeActivity(index, task, status, clock), [index, task, status, clock])
 useEffect(() => {
  if (!a.ticking) return
  return ticker.subscribe(() => redraw(liveClock(Date.now())))
 }, [a.ticking])
 const last = a.buckets.at(-1)
 const scale = Math.max(4, a.peak)
 const finished =
  status === 'Succeeded' &&
  index.tracks.get(task.id)?.runs.find(r => r.main !== false && r.status === 'Succeeded' && r.finished > 0 && r.time > 0 && r.finished >= r.time)
 const seconds = finished ? Math.floor((finished.finished - finished.time) / 1000) : null
 const duration = seconds === null ? '' : String(Math.floor(seconds / 60)).padStart(2, '0') + ':' + String(seconds % 60).padStart(2, '0')
 // pointer-events:none in CSS sends every press, drag and wheel to the node beneath.
 return (
  <div
   className={'node-activity' + (reduced ? ' node-activity-reduced' : '')}
   data-state={a.state}
   data-tone={a.tone}
   data-frozen={a.frozen || undefined}
   role="img"
   aria-label={a.text + (duration ? ' Last successful run took ' + seconds + ' seconds.' : '')}
   title={a.text}>
   <span className="node-activity-plot" aria-hidden="true">
    <Spark a={a} />
    {last != null && (
     <i className="node-activity-end" style={{left: x(BUCKETS - 1) + '%', top: ((BOTTOM - (last / scale) * (BOTTOM - TOP)) / H) * 100 + '%'}} />
    )}
   </span>
   <span className="node-activity-rate" aria-hidden="true">
    {duration ? (
     <>
      <strong>{duration}</strong> done
     </>
    ) : (
     <>
      <strong>{a.state === 'unavailable' ? '—' : (a.partial ? '≥' : '') + a.count}</strong> events/min
     </>
    )}
   </span>
  </div>
 )
}

export default memo(NodeActivity)

// Context cards report relationships, never a fabricated event rate. Include
// folded work in group totals, but not containers and notes that cannot finish.
export const ContextActivity = memo(function ContextActivity({board, task, status, reduced}: Props) {
 const tasks: any[] = (board?.tasks || []).filter((t: TaskEntry) => !t.archivedAt)
 const live = new Set((board?.runs || []).filter((r: RunEntry) => r.live).map((r: RunEntry) => r.task))
 const active = (t: any) => t && (live.has(t.id) || t.status === 'Running' || t.status === 'Reviewing')
 const group = task.kind === 'group',
  note = task.kind === 'note',
  decision = task.kind === 'decision'
 const parent = note && task.parent ? tasks.find(t => t.id === task.parent) : null
 const ids = group ? descendants([task.id], tasks) : new Set<string>(task.depends || [])
 const steps = tasks.filter(t => ids.has(t.id) && !descriptive(t))
 // Keep missing prerequisites in the denominator so they never appear satisfied.
 const total = group ? steps.length : ids.size
 const done = steps.filter(t => t.status === 'Succeeded').length
 const running = note ? Number(!!active(parent)) : steps.filter(active).length
 const finished = status === 'Succeeded'
 const Icon = note ? (parent ? Link2 : StickyNote) : group ? Boxes : finished ? CircleCheck : decision ? GitFork : Flag
 const label = note
  ? !task.parent
   ? 'Standalone note'
   : !parent
     ? 'Parent unavailable'
     : descriptive(parent)
       ? 'Linked to ' + parent.kind
       : 'Parent · ' + (scrub(parent.status, 32) || 'Linked')
  : group
    ? total
     ? 'done'
     : 'No child tasks'
    : finished
      ? decision
       ? 'Approved'
       : 'Reached'
      : done < total
        ? 'Waiting'
        : status === 'Planned' && decision
          ? 'Pending'
          : scrub(status, 32) || 'Planned'
 const unit = (group ? 'step' : 'prerequisite') + (total === 1 ? '' : 's')
 const summary = total ? done + ' of ' + total + ' ' + unit + ' complete' + (group ? '' : ', ' + label) : label
 return (
  <div className="context-activity" role="img" aria-label={summary + (running ? ', ' + running + ' active' : '')} data-reduced={reduced || undefined}>
   <Icon aria-hidden="true" />
   {total ? (
    <span className="context-activity-track" aria-hidden="true">
     <i style={{width: (100 * done) / total + '%'}} />
    </span>
   ) : (
    <span className="context-activity-link" aria-hidden="true" />
   )}
   {!!running && <i className="context-activity-live" aria-hidden="true" />}
   {!!total && (
    <strong aria-hidden="true">
     {done}/{total}
    </strong>
   )}
   <span className="truncate" aria-hidden="true">
    {!group && total ? 'done · ' : ''}
    {label}
   </span>
  </div>
 )
})
