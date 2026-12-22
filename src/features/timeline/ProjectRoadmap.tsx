import React, {useEffect, useLayoutEffect, useMemo, useRef, useState} from 'react'
import {GitBranch, Flag, Clock, ArrowRight, Plus, Minus, Focus, ChevronLeft, RefreshCw, CalendarDays, Bot} from 'lucide-react'
import type {Release} from '../../../integrations/cloudflare/cloud-types'
import {useOrbit} from '../../app/client'
import {useRoadmapSize, useRoadmapViewport} from './roadmapViewport'
import './roadmap.css'

const mint = '#69e8cb',
 lilac = '#bca2ff',
 gold = '#ffd08a',
 blue = '#78b7ff',
 red = '#ff8389'
const lanes = [mint, blue, lilac, gold, '#e28cd1', '#83daa7']
const day = 86400000
const stamp = (time: number) => new Date(time).toLocaleDateString(undefined, {month: 'short', day: 'numeric', year: 'numeric'})
const short = (label: string, n: number) => (label?.length > n ? label.slice(0, n - 1) + '…' : label)
const planned = (t: any) => !t.archived && t.status === 'Planned'
const date = (t: any) => (planned(t) ? (t.due ? Date.parse(t.due + 'T12:00:00') : Infinity) : t.at || t.created)
const human = (t: any) => t.kind === 'milestone'
const color = (p: any) => (human(p) ? gold : planned(p) ? blue : p.status === 'Running' ? lilac : p.status && p.status !== 'Succeeded' ? red : mint)
function navigate(action: string, payload = {}) {
 window.dispatchEvent(new CustomEvent('orbit-action', {detail: {action, ...payload}}))
}
// Roadmap payloads, limited to the fields this view reads.
type BoardEvent = {type: string; seq: number}
type RoadmapRun = {id: string; at: number; profile: string; status: string; merge: string; check?: string; review?: string}
type Searchable = {id: string; profile: string; title?: string; subject?: string; refs?: string[]; runs?: RoadmapRun[]}
type ChangedFile = {file: string; added: string; removed: string}
type CommitFiles = {files: ChangedFile[]; total: number}
// Rows without ids keep stable keys: their label, numbered when a label repeats.
function keyed<T>(items: T[], label: (item: T) => string) {
 const counts = new Map<string, number>()
 return items.map(item => {
  const name = label(item),
   count = counts.get(name) ?? 0
  counts.set(name, count + 1)
  return {key: count + ':' + name, item}
 })
}

// Assign a lane to every unvisited parent. The first parent continues its
// child's line. Additional parents branch out until their common ancestor.
export function coordinates(commits: any[], tasks: any[], zoom: string, available = 900) {
 const open: string[] = [],
  by = new Map<string, any>(),
  points: any[] = []
 const track = (id: string) => {
  let i = open.indexOf(id)
  if (i < 0) {
   i = open.indexOf('')
   if (i < 0) i = open.length
   open[i] = id
  }
  return i
 }
 let count = 0
 for (const c of commits) {
  const lane = track(c.id)
  open[lane] = ''
  if (c.parents[0] && !open.includes(c.parents[0])) open[lane] = c.parents[0]
  for (const id of c.parents) track(id)
  count = Math.max(count, lane)
  const point = {...c, lane, at: c.at, title: c.subject, git: true}
  by.set(c.id, point)
  points.push(point)
 }
 const now = Date.now(),
  past = tasks.filter(t => !planned(t)),
  future = tasks.filter(t => planned(t) && t.due)
 const stride = Math.max(
  zoom === 'Day' ? 100 : zoom === 'Week' ? 68 : zoom === 'Month' ? 43 : 30,
  Math.min(145, (available - 285) / (commits.length + tasks.length || 1))
 )
 const unit = zoom === 'Day' ? day : zoom === 'Week' ? 7 * day : zoom === 'Month' ? 30 * day : Infinity
 let start = 0,
  x = 38,
  last = 0
 const history = [...points.slice().reverse(), ...past].sort((a, b) => a.at - b.at)
 for (const p of history) {
  const gap = last ? Math.max(0, p.at - last) : 0
  x += Math.max(stride, Math.min(4, Math.floor(gap / unit)) * stride)
  last = p.at
  if (p.git) {
   p.x = x
   continue
  }
  const item = {...p, x, lane: count + 1 + (start++ % 2)}
  points.push(item)
  by.set(p.id, item)
 }
 const today = x + 88
 x = today + 26
 last = now
 for (const t of future.sort((a, b) => date(a) - date(b))) {
  x += Math.max(126, Math.min(4, Math.floor((date(t) - last) / unit)) * stride)
  last = date(t)
  const item = {...t, x, at: last, lane: start++ % 3}
  by.set(t.id, item)
  points.push(item)
 }
 const max = Math.max(2, count + (past.length ? 2 : 0)),
  height = 145 + max * 44
 points.sort((a, b) => a.x - b.x)
 for (const p of points) p.y = 82 + p.lane * 44
 return {points, by, today, height, width: Math.max(available - 2, x + 180)}
}

export default function Roadmap() {
 const {b} = useOrbit()
 return <ProjectRoadmap key={b.name} />
}

function ProjectRoadmap() {
 const {b, send, showHistory, select, setView, showFile} = useOrbit()
 const [commits, setCommits] = useState<any[]>([]),
  [tasks, setTasks] = useState<any[]>([])
 const [zoom, setZoom] = useState('All'),
  [query, search] = useState(''),
  [agent, setAgent] = useState(''),
  [branch, setBranch] = useState('')
 const [pick, choose] = useState(''),
  [head, setHead] = useState(''),
  [more, setMore] = useState(false),
  [busy, loading] = useState(true)
 const [files, changes] = useState<CommitFiles | null>(null),
  [filter, setFilter] = useState('All activity')
 const [failure, setFailure] = useState(false)
 const viewport = useRoadmapSize()
 const {track, size} = viewport
 const available = size.width || 900
 const last: number | undefined = b.events.find((e: BoardEvent) => e.type === 'merge' || e.type === 'task' || e.type === 'state')?.seq
 // The newest sender, read when each request starts.
 const latest = useRef({send})
 useLayoutEffect(() => {
  latest.current = {send}
 })
 // Restarts loading for a new roadmap event or a refresh. The loader below installs it while mounted.
 const restart = useRef(() => {})
 useEffect(() => {
  let stop = () => {}
  function start() {
   stop()
   let cancel = false
   async function load() {
    const data: any[] = []
    do {
     const page = await latest.current.send('roadmap', {action: 'tasks', offset: data.length})
     if (cancel) return
     if (!page) {
      setFailure(true)
      break
     }
     data.push(...page.items)
     if (data.length >= page.total || !page.items.length) break
    } while (!cancel)
    const result = await latest.current.send('roadmap', {action: 'page'})
    if (cancel) return
    if (result) {
     setCommits(prev =>
      prev[0]?.id === result.items[0]?.id && prev.length > result.items.length ? [...result.items, ...prev.slice(result.items.length)] : result.items
     )
     setMore(!!result.more)
     setHead(result.head)
     setFailure(false)
    } else setFailure(true)
    setTasks(data)
    loading(false)
   }
   load()
   const tick = setInterval(() => {
    if (!document.hidden) load()
   }, 60000)
   stop = () => {
    cancel = true
    clearInterval(tick)
   }
  }
  restart.current = start
  start()
  return () => {
   restart.current = () => {}
   stop()
  }
 }, [])
 // A newer roadmap event reloads at once. Mounting already loaded the current one.
 const known = useRef(last)
 useEffect(() => {
  if (known.current === last) return
  known.current = last
  restart.current()
 }, [last])
 const all = useMemo(() => {
  const seen = new Set<string>(),
   byId = new Map(commits.map(c => [c.id, c]))
  function walk(id: string) {
   const pending = [id]
   while (pending.length) {
    const next = pending.pop()!
    if (seen.has(next)) continue
    seen.add(next)
    pending.push(...(byId.get(next)?.parents || []))
   }
  }
  if (branch) for (const c of commits) if (c.refs.includes(branch)) walk(c.id)
  const agents = new Set<string>()
  const entries = new Map<string, any>()
  const allowed = (item: Searchable) => {
   const workers = [item.profile, ...(item.runs || []).map(r => r.profile)].filter(Boolean)
   workers.forEach(a => {
    agents.add(a)
   })
   return (!agent || workers.includes(agent)) && [item.title, item.subject, item.id, ...(item.refs || [])].join(' ').toLowerCase().includes(query.toLowerCase())
  }
  for (const t of tasks) entries.set(t.id, t)
  const visible = commits.filter(
   c =>
    allowed({...c, title: entries.get(c.task)?.title}) &&
    (!branch || seen.has(c.id)) &&
    (filter === 'All activity' || filter === 'Git' || (filter === 'Milestones' && c.refs.some((r: string) => r.startsWith('tag: '))))
  )
  const work = tasks.filter(
   t =>
    allowed(t) &&
    (!branch || t.runs.some((r: RoadmapRun) => seen.has(r.merge))) &&
    (filter === 'All activity' || filter === 'Tasks' || (filter === 'Milestones' && human(t)) || (filter === 'Upcoming' && planned(t)))
  )
  return {
   agents: [...agents],
   entries,
   graph: coordinates(
    visible,
    work.filter(t => Number.isFinite(date(t))),
    zoom,
    available
   ),
   upcoming: work.filter(t => planned(t) && !t.due)
  }
 }, [commits, tasks, zoom, agent, branch, query, filter, available])
 const {graph, upcoming} = all
 const item = graph.by.get(pick) || upcoming.find(t => t.id === pick)
 const {
  scale,
  minimum,
  maximum,
  zoom: zoomBy,
  fit,
  today,
  reset
 } = useRoadmapViewport(viewport, graph, JSON.stringify([busy, zoom, filter, agent, branch, query]))
 const px = (value: number) => Math.round(value * scale)
 const labelSize = Math.round(Math.max(13, Math.min(18, 13 * scale)))
 const marker = Math.max(0.4, Math.min(1.55, Math.sqrt(scale)))
 const occupied: number[] = []
 function shortcuts(e: React.KeyboardEvent) {
  if (e.ctrlKey || e.altKey || e.metaKey) return
  if (e.key === '+' || e.key === '=') zoomBy(1.25)
  else if (e.key === '-') zoomBy(0.8)
  else if (e.key === '0') reset()
  else if (e.key === 'Home') today()
  else return
  e.preventDefault()
 }
 useEffect(() => {
  changes(null)
  if (!item?.git) return
  let alive = true
  latest.current.send('roadmap', {action: 'commit', id: item.id}).then((result: CommitFiles | null) => {
   if (alive) changes(result)
  })
  return () => {
   alive = false
  }
 }, [item?.id, item?.git])
 const jump = (t: any) => {
  if (!t) return
  if (t.archived) showHistory('tasks', t.id)
  else {
   select(t.id)
   setView('map')
  }
 }
 let previous = -200,
  previousDate = ''
 const selectedTask = item?.git ? all.entries.get(item.task) : item
 const colorAt = (p: any) => (p.git ? lanes[p.lane % lanes.length] : color(p))
 return (
  <section className="road panel stack" aria-label="Project roadmap">
   {!!b.releases?.length && (
    <div className="row road-tools" aria-label="Recent Cloudflare builds">
     <button onClick={() => setView('deployments')}>
      Deployments <ArrowRight />
     </button>
     {b.releases.slice(0, 5).map((r: Release) => (
      <button key={r.id} title={new Date(r.at).toLocaleString()} onClick={() => setView('deployments')}>
       <span className={r.status === 'success' ? 'green' : 'gold'}>
        {r.branch === 'orbit-preview' ? 'Preview' : 'Production'} · {r.status}
       </span>
       <code>{r.sha?.slice(0, 7)}</code>
      </button>
     ))}
    </div>
   )}
   <div className="row road-tools">
    <div className="row road-range">
     {['Day', 'Week', 'Month', 'All'].map(key => (
      <button key={key} aria-pressed={key === zoom} onClick={() => setZoom(key)}>
       {key}
      </button>
     ))}
    </div>
    <button onClick={today}>
     <CalendarDays />
     Today
    </button>
    <div className="row road-zoom" role="group" aria-label="Roadmap zoom">
     <button title="Zoom out" aria-label="Zoom out" disabled={scale <= minimum} onClick={() => zoomBy(0.8)}>
      <Minus />
     </button>
     <button className="mono" title="Reset zoom and show today" aria-label="Reset roadmap zoom" onClick={reset}>
      {Math.round(scale * 100)}%
     </button>
     <button title="Zoom in" aria-label="Zoom in" disabled={scale >= maximum} onClick={() => zoomBy(1.25)}>
      <Plus />
     </button>
     <button title="Fit roadmap" aria-label="Fit roadmap" onClick={fit}>
      <Focus />
     </button>
    </div>
    <span className="space" />
    <button className="ghost" title="Refresh roadmap" onClick={() => restart.current()}>
     <RefreshCw />
    </button>
    <button onClick={() => navigate('suggest')}>
     <Bot />
     Suggest milestones
    </button>
    <button className="primary" onClick={() => navigate('new', {kind: 'milestone'})}>
     <Plus />
     Milestone
    </button>
   </div>
   <div className="row road-tools">
    <input type="search" aria-label="Find a change or feature" placeholder="Feature, commit or task" value={query} onChange={e => search(e.target.value)} />
    <select aria-label="Roadmap activity" value={filter} onChange={e => setFilter(e.target.value)}>
     {['All activity', 'Milestones', 'Tasks', 'Git', 'Upcoming'].map(v => (
      <option key={v}>{v}</option>
     ))}
    </select>
    <select aria-label="Roadmap agent" value={agent} onChange={e => setAgent(e.target.value)}>
     <option value="">All agents</option>
     {all.agents.map(v => (
      <option key={v}>{v}</option>
     ))}
    </select>
    <select aria-label="Branch or tag" value={branch} onChange={e => setBranch(e.target.value)}>
     <option value="">All branches</option>
     {[...new Set(commits.flatMap(c => c.refs))].map(v => (
      <option key={v}>{v}</option>
     ))}
    </select>
   </div>
   <div
    className="road-scroll"
    ref={track}
    tabIndex={0}
    role="region"
    aria-label="Scrollable project graph"
    aria-describedby="road-help"
    onKeyDown={shortcuts}
    style={{height: Math.min(430, Math.max(260, graph.height + 24))}}>
    {busy ? (
     <p>Reading project history…</p>
    ) : (
     <div className="road-canvas" style={{padding: size.height / 2 + 'px ' + size.width / 2 + 'px'}}>
      <svg className="road-graph" height={px(graph.height)} width={px(graph.width)} role="group" aria-label="Commit and task graph">
       <rect x={px(graph.today)} width={px(graph.width - graph.today)} height={px(graph.height)} fill="#8aaeff09" />
       <line x1={px(graph.today)} x2={px(graph.today)} y1={px(36)} y2={px(graph.height)} stroke={mint} strokeDasharray="3 5" />
       <text className="road-now" x={px(graph.today)} y={px(28) - 5} textAnchor="middle">
        TODAY
       </text>
       {graph.points.map(p => {
        const x = px(p.x)
        if (x - previous < 124 || Math.abs(x - px(graph.today)) < 91 || stamp(p.at) === previousDate) return null
        previousDate = stamp(p.at)
        previous = x
        return (
         <g key={'d' + p.id}>
          <text x={x} y={px(28) - 5} textAnchor="middle">
           {previousDate}
          </text>
          <line x1={x} x2={x} y1={px(36)} y2={px(graph.height)} stroke="#ffffff0c" />
         </g>
        )
       })}
       {graph.points.flatMap(p =>
        (p.git ? p.parents : p.depends).map((id: string) => {
         const from = graph.by.get(id)
         if (!from) return null
         const m = px((from.x + p.x) / 2)
         return (
          <path
           key={p.id + id}
           d={['M', px(from.x), px(from.y), 'C', m, px(from.y), m, px(p.y), px(p.x), px(p.y)].join(' ')}
           fill="none"
           stroke={colorAt(from)}
           opacity={0.75}
           strokeWidth={1.8 * marker}
           strokeDasharray={planned(p) ? '5 5' : ''}
          />
         )
        })
       )}
       {graph.points.map(p => {
        const c = colorAt(p),
         active = pick === p.id,
         label = short(p.refs?.[0] || p.title, 19)
        const x = px(p.x),
         width = Math.ceil(label.length * labelSize * 0.62)
        const named = !p.git || p.refs?.length || p.parents?.length > 1
        const show = named && scale >= 0.78 && x >= (occupied[p.lane] || 0)
        const lift = Math.round(13 * marker) + 1
        if (show) occupied[p.lane] = x + width + 18
        return (
         <g
          key={p.id}
          transform={'translate(' + x + ' ' + px(p.y) + ')'}
          tabIndex={0}
          role="button"
          className="road-dot"
          aria-label={p.title}
          onKeyDown={e => {
           if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault()
            choose(p.id)
           }
          }}
          onClick={() => choose(p.id)}>
          <title>{stamp(p.at) + ' · ' + p.title}</title>
          {show && (
           <g transform={'translate(-8 ' + -lift + ')'}>
            <rect x={-3} y={-labelSize} width={width + 6} height={labelSize + lift - 3} fill="transparent" pointerEvents="all" />
            <rect x={-3} y={-labelSize} rx={3} width={width + 6} height={labelSize + 4} className="road-backplate" />
            <text fill={c} style={{fontSize: labelSize}}>
             {label}
            </text>
           </g>
          )}
          <g transform={'scale(' + marker + ')'}>
           <circle r={active ? 14 : 11} fill={c} opacity={active ? 0.23 : 0.08} />
           {human(p) || p.refs?.some((s: string) => s.startsWith('tag: ')) ? (
            <path d="M0 -8 L8 0 L0 8 L-8 0Z" fill={planned(p) ? '#101920' : gold} stroke={gold} strokeWidth={2} />
           ) : (
            <circle r={p.id === head ? 7 : p.git ? 4.7 : 6} strokeWidth={2} fill={planned(p) ? '#111923' : c} stroke={c} />
           )}
           {p.parents?.length > 1 && <circle r={2.5} fill="#111923" />}
          </g>
         </g>
        )
       })}
      </svg>
     </div>
    )}
    {!busy && !graph.points.length && <p>No dated activity for this selection.</p>}
   </div>
   <div className="row road-tools road-legend">
    <span>
     <GitBranch />
     Git history
    </span>
    <span>
     <Flag />
     Milestone
    </span>
    <span>
     <Clock />
     Planned
    </span>
    <small className="space">Intervals compressed · {commits.length} commits loaded</small>
    <small id="road-help">Drag to pan · Scroll or pinch to zoom</small>
    {more && (
     <button
      onClick={async () => {
       const page = await send('roadmap', {action: 'page', offset: commits.length})
       if (page) {
        setCommits([...commits, ...page.items])
        setMore(page.more)
       }
      }}>
      <ChevronLeft />
      Older commits
     </button>
    )}
   </div>
   {failure && <small className="gold">The roadmap could not refresh. Try again when the PC is connected.</small>}
   {!!upcoming.length && (
    <div className="road-next">
     <b>Upcoming · No date</b>
     {upcoming.map(t => (
      <button key={t.id} onClick={() => choose(t.id)}>
       {human(t) ? <Flag /> : <Clock />}
       {short(t.title, 60)}
      </button>
     ))}
    </div>
   )}
   {item && (
    <article className="road-details stack">
     <div className="row road-tools">
      <b className="space">{item.title}</b>
      <button onClick={() => choose('')}>Close</button>
     </div>
     <small>
      {item.git ? item.id.slice(0, 12) + ' · ' + item.refs.join(' · ') : item.status + ' · ' + item.profile}{' '}
      {planned(item) ? (item.due ? ' · Target ' + item.due : ' · No target date') : ' · ' + stamp(item.at)}
     </small>
     {selectedTask && (
      <div className="row road-tools">
       <button onClick={() => jump(selectedTask)}>
        {selectedTask.archived ? 'Archived task' : 'Open task'}
        <ArrowRight />
       </button>
       <button onClick={() => showHistory('tasks', selectedTask.id)}>Task history</button>
       {selectedTask.runs.map((r: RoadmapRun) => (
        <button key={r.id} onClick={() => showHistory('runs', r.id)}>
         {r.profile} · {r.status}
         {r.check ? ' · Tests ' + r.check : ''}
         {r.review ? ' · Review ' + r.review : ''}
        </button>
       ))}
      </div>
     )}
     {files && (
      <div className="road-files">
       <small>{files.total} changed files</small>
       {keyed(files.files, f => f.file).map(({key, item: f}) => (
        <div className="row" key={key}>
         {f.file === '[private file]' ? (
          <code className="space">{f.file}</code>
         ) : (
          <button className="space file-shortcut" title="Show in Files" onClick={() => showFile(f.file)}>
           <code>{f.file}</code>
          </button>
         )}
         <span className="green">+{f.added}</span>
         <span className="red">−{f.removed}</span>
        </div>
       ))}
       {files.total > files.files.length && (
        <button
         onClick={async () => {
          const next = await send('roadmap', {action: 'commit', id: item.id, offset: files.files.length})
          if (next) changes({...next, files: [...files.files, ...next.files]})
         }}>
         More files
        </button>
       )}
      </div>
     )}
    </article>
   )}
  </section>
 )
}
