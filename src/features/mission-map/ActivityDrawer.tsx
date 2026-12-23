import {useEffect, useId, useLayoutEffect, useMemo, useRef, useState} from 'react'
import type {DragEvent, KeyboardEvent, PointerEvent, ReactNode, SyntheticEvent} from 'react'
import {Activity, Bot, ChevronDown, CircleAlert, Clock3, Search, Terminal, Users, X} from 'lucide-react'
import {effortName, modelName} from '../../app/client'
import {
 ALL,
 BAR_HEIGHT,
 MOBILE_BREAKPOINT,
 PROFILE_DRAG_TYPE,
 ROW_CAP,
 TAB_LABELS,
 TABS,
 barLabel,
 barSegments,
 buildAgentRows,
 buildRunRows,
 buildTraceRows,
 boardProfiles,
 clampHeight,
 eligibleTasks,
 elapsedLabel,
 filterRows,
 keyHeight,
 loadState,
 maxHeight,
 outlookText,
 quickAction,
 safeStorage,
 saveState,
 statusOptions,
 statusTone,
 summarize,
 windowRows,
 type AgentRow,
 type DrawerState,
 type QuickAction,
 type RunRow,
 type Tab,
 type TaskChoice,
 type TraceRow
} from './activity-drawer.ts'
import './activity-drawer.css'

type Props = {
 board: unknown
 storageKey: string
 onOpenTask: (taskId: string) => void
 onAssign: (taskId: string, profile: string) => void | Promise<void>
 reduced: boolean
 /** The selected task, used by a role's quick action exactly like the former map role shelf. */
 selected?: string | null
 /** Quick action for a role (click, Enter or Space). Without it a role is only a drag source. */
 onRole?: (profile: string) => void
}
type DrawerRow = RunRow | TraceRow | AgentRow

// Same wording as the former map role shelf tooltip.
const routeLabel = (model: string, effort: string) => (model ? modelName(model) + ' · ' + effortName(model, effort) : 'Not set')
const routeText = (row: AgentRow) =>
 (row.role || 'Worker') +
 ' · ' +
 routeLabel(row.route.model, row.route.effort) +
 (row.route.source === 'override' ? ' override' : row.route.source === 'mixed' ? ' team default or Mixed' : ' team default')

const TAB_ICONS = {runs: Bot, trace: Terminal, agents: Users}
const EMPTY: Record<Tab, string> = {
 runs: 'No agent runs yet. Runs appear here when agents start work.',
 trace: 'Commands and results will appear here.',
 agents: 'No worker profiles in this team.'
}
// Keeps pointer and wheel input that lands on the drawer away from the map's pan and zoom.
// Only the drawer's own box receives these events, so the map outside it is unaffected.
const stop = (e: SyntheticEvent) => e.stopPropagation()

function useNarrow() {
 const query = '(max-width: ' + (MOBILE_BREAKPOINT - 0.02) + 'px)'
 const read = () => typeof window !== 'undefined' && typeof window.matchMedia === 'function' && window.matchMedia(query).matches
 const [narrow, setNarrow] = useState(read)
 useEffect(() => {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return
  const list = window.matchMedia(query)
  const change = () => setNarrow(list.matches)
  change()
  list.addEventListener('change', change)
  return () => list.removeEventListener('change', change)
 }, [query])
 return narrow
}

function safely<T>(build: () => T, fallback: T): [T, boolean] {
 try {
  return [build(), false]
 } catch {
  return [fallback, true]
 }
}

function Row({
 taskId,
 label,
 onOpenTask,
 className,
 children
}: {
 taskId: string
 label: string
 onOpenTask: (id: string) => void
 className: string
 children: ReactNode
}) {
 return (
  <li className={'nx-activity-item ' + className}>
   {taskId ? (
    <button type="button" className="nx-activity-row" title={label} onClick={() => onOpenTask(taskId)}>
     <span className="nx-activity-sr">Open task · </span>
     {children}
    </button>
   ) : (
    <div className="nx-activity-row nx-activity-static">{children}</div>
   )}
  </li>
 )
}

function RunItem({row, now, onOpenTask}: {row: RunRow; now: number; onOpenTask: (id: string) => void}) {
 const tone = statusTone(row.status, row.live)
 const model = modelName(row.model) || (row.role === 'Verification' ? 'Configured check' : 'Model unavailable')
 const effort = row.effort ? effortName(row.model, row.effort) + ' effort' : ''
 const time = elapsedLabel(row.start, row.end, now)
 const outlook = row.outlook ? outlookText(row.outlook, now) : ''
 const exact = row.evidence?.kind === 'exact' || row.evidence?.kind === 'snapshot'
 return (
  <Row taskId={row.taskId} className="nx-activity-run" onOpenTask={onOpenTask} label={'Open task ' + row.title + ' · ' + row.profile + ' · ' + row.status}>
   <span className="nx-activity-main">
    <b className="truncate">{row.title}</b>
    <small className="truncate">
     {row.profile}
     {row.role && row.role !== row.profile ? ' · ' + row.role : ''}
    </small>
   </span>
   <span className={'nx-activity-status row ' + tone}>
    <i className="signal" />
    <span className="truncate">{row.status}</span>
    {row.phase && <small className="truncate">{row.phase}</small>}
   </span>
   <span className="nx-activity-model">
    {exact ? (
     <span className="row">
      <span className="truncate">{model}</span>
      <span className="nx-activity-chip green">Exact</span>
     </span>
    ) : (
     <span className="truncate">{model}</span>
    )}
    {row.evidence && (
     <small className={'truncate' + (row.evidence.kind === 'mismatch' ? ' gold' : '')} title={row.evidence.text}>
      {row.evidence.text}
     </small>
    )}
    {effort && <small className="truncate">{effort}</small>}
    {row.route && (
     <small className={'truncate' + (row.route.mismatch ? ' gold' : '')} title={row.route.detail}>
      {row.route.label}
      {row.route.mismatch && <span className="nx-activity-sr"> · {row.route.detail}</span>}
     </small>
    )}
   </span>
   <span className="nx-activity-time row mono" title={row.live ? 'Elapsed' : 'Duration'}>
    <Clock3 />
    {time}
   </span>
   {outlook && (
    <span className="nx-activity-outlook truncate muted" title={outlook}>
     {outlook}
    </span>
   )}
   {row.failure && (
    <span className="nx-activity-failure row">
     <span className="nx-activity-chip red">
      <CircleAlert />
      {row.failure.kind}
     </span>
     {row.failure.summary && (
      <span className="truncate" title={row.failure.summary}>
       {row.failure.summary}
      </span>
     )}
    </span>
   )}
  </Row>
 )
}

function TraceItem({row, onOpenTask}: {row: TraceRow; onOpenTask: (id: string) => void}) {
 const time = row.time ? new Date(row.time).toTimeString().slice(0, 8) : '—'
 return (
  <Row taskId={row.taskId} className="nx-activity-trace" onOpenTask={onOpenTask} label={'Open task for event ' + row.title + ' at ' + time}>
   <time>{time}</time>
   <b className="truncate">{row.title || row.group}</b>
   <span className="truncate muted" title={row.msg}>
    {row.msg}
   </span>
  </Row>
 )
}

function AgentItem({
 row,
 tasks,
 quick,
 onOpenTask,
 onAssign,
 onRole
}: {
 row: AgentRow
 tasks: TaskChoice[]
 quick: QuickAction
 onOpenTask: (id: string) => void
 onAssign: Props['onAssign']
 onRole?: Props['onRole']
}) {
 const [choice, setChoice] = useState('')
 const [busy, setBusy] = useState(false)
 const [problem, setProblem] = useState('')
 const valid = tasks.some(t => t.id === choice)
 const select = useId()
 const described = useId()
 // Counts assignments. Unmounting bumps it too, so only the latest assignment of a mounted row
 // reports its result.
 const attempt = useRef(0)
 useEffect(() => {
  const counter = attempt
  return () => {
   counter.current += 1
  }
 }, [])
 async function assign() {
  if (!valid || busy) return
  attempt.current += 1
  const own = attempt.current
  setBusy(true)
  setProblem('')
  try {
   await onAssign(choice, row.name)
   if (attempt.current === own) setChoice('')
  } catch {
   if (attempt.current === own) setProblem('Assignment did not complete.')
  } finally {
   if (attempt.current === own) setBusy(false)
  }
 }
 // Drag source for the map: same MIME type and payload as the former role shelf, accepted by the
 // task card's drop handler in Map.tsx. Not dragging: the role itself is a button (Enter or Space),
 // and the task picker with Assign is the explicit alternative.
 const start = (e: DragEvent<HTMLElement>) => {
  e.dataTransfer.effectAllowed = 'copy'
  e.dataTransfer.setData(PROFILE_DRAG_TYPE, row.name)
 }
 const route = routeText(row)
 const content = (
  <>
   <Bot />
   <span className="nx-activity-main">
    <b className="truncate">{row.name}</b>
    <small className="truncate">{row.role || 'Worker'}</small>
   </span>
  </>
 )
 return (
  <li className="nx-activity-item nx-activity-agent">
   {onRole ? (
    <button
     type="button"
     className="nx-activity-drag row"
     draggable
     onDragStart={start}
     title={route + ' · ' + quick.label + ' · Drag onto a task to assign'}
     aria-label={quick.label}
     aria-describedby={described}
     onClick={() => onRole(row.name)}>
     {content}
     <span id={described} className="nx-activity-sr">
      {route}. Drag onto a task on the map to assign, or choose a task below.
     </span>
    </button>
   ) : (
    <div className="nx-activity-drag row" draggable onDragStart={start} title={route + ' · Drag onto a task to assign'}>
     {content}
    </div>
   )}
   <span className={'nx-activity-load row ' + (row.load ? 'green' : 'muted')}>
    <i className="signal" />
    {row.load ? row.load + (row.load === 1 ? ' live run' : ' live runs') : 'Idle'}
    <small>
     {row.assigned} open {row.assigned === 1 ? 'task' : 'tasks'} assigned
    </small>
   </span>
   {row.currentTaskId ? (
    <button type="button" className="nx-activity-current truncate" title={'Open ' + row.currentTitle} onClick={() => onOpenTask(row.currentTaskId)}>
     {row.currentTitle || 'Current task'}
    </button>
   ) : (
    <span />
   )}
   <span className="nx-activity-assign row">
    <label className="nx-activity-sr" htmlFor={select}>
     Task to assign to {row.name}
    </label>
    <select id={select} value={choice} disabled={busy || !tasks.length} onChange={e => setChoice(e.target.value)}>
     <option value="">{tasks.length ? 'Choose a task' : 'No eligible tasks'}</option>
     {tasks.map(t => (
      <option key={t.id} value={t.id}>
       {t.title}
      </option>
     ))}
    </select>
    <button type="button" disabled={!valid || busy} onClick={assign}>
     {busy ? 'Assigning…' : 'Assign'}
    </button>
   </span>
   {problem && (
    <small className="nx-activity-problem red" role="status">
     {problem}
    </small>
   )}
  </li>
 )
}

export default function ActivityDrawer({board, storageKey, onOpenTask, onAssign, reduced, selected, onRole}: Props) {
 const storage = useMemo(safeStorage, [])
 const [stored, setStored] = useState(() => ({key: storageKey, state: loadState(storage, storageKey)}))
 // A different storage key is a different workspace: read its own saved state.
 const current = stored.key === storageKey ? stored : {key: storageKey, state: loadState(storage, storageKey)}
 if (current !== stored) setStored(current)
 const state = current.state
 const update = (patch: Partial<DrawerState>) =>
  setStored(prev => {
   const next = {key: prev.key, state: {...prev.state, ...patch}}
   saveState(storage, next.key, next.state)
   return next
  })

 const root = useRef<HTMLDivElement>(null)
 const tabRefs = useRef<Partial<Record<Tab, HTMLButtonElement>>>({})
 const drag = useRef<{y: number; height: number; id: number} | null>(null)
 const [dragHeight, setDragHeight] = useState<number | null>(null)
 const [parentHeight, setParentHeight] = useState(0)
 const [query, setQuery] = useState('')
 const [offset, setOffset] = useState(0)
 const [now, setNow] = useState(Date.now)
 const narrow = useNarrow()
 const ids = useId()
 const bodyId = ids + '-body'

 // Measure the positioned parent the drawer is docked in.
 useLayoutEffect(() => {
  const el = root.current
  const parent = (el?.offsetParent as HTMLElement | null) || el?.parentElement
  if (!parent) return
  const measure = () => setParentHeight(parent.clientHeight)
  measure()
  if (typeof ResizeObserver === 'undefined') return
  const observer = new ResizeObserver(measure)
  observer.observe(parent)
  return () => observer.disconnect()
 }, [])

 // Wheel input inside the drawer scrolls the drawer, never the map underneath.
 useEffect(() => {
  const el = root.current
  if (!el) return
  const wheel = (e: WheelEvent) => e.stopPropagation()
  el.addEventListener('wheel', wheel, {passive: true})
  return () => el.removeEventListener('wheel', wheel)
 }, [])

 const loading = board == null
 const summary = useMemo(() => summarize(board), [board])
 const tab = state.tab
 const status = state.filters[tab] || ALL
 const hasLive = !!summary.active

 // Display clock for elapsed times only; it never starts or schedules work.
 useEffect(() => {
  if (!state.open || tab !== 'runs' || !hasLive) return
  setNow(Date.now())
  const tick = setInterval(() => setNow(Date.now()), 1000)
  return () => clearInterval(tick)
 }, [state.open, tab, hasLive])

 // Paging restarts at the newest rows when the tab, status filter, search or workspace changes.
 // Adjusted while rendering, like `stored` above, so a stale page is never drawn.
 const pageKey = JSON.stringify([tab, status, query, storageKey])
 const [pagedFor, setPagedFor] = useState(pageKey)
 if (pagedFor !== pageKey) {
  setPagedFor(pageKey)
  setOffset(0)
 }

 const [rows, failed] = useMemo((): [DrawerRow[], boolean] => {
  if (loading) return [[], false]
  return safely<DrawerRow[]>(() => (tab === 'runs' ? buildRunRows(board) : tab === 'trace' ? buildTraceRows(board) : buildAgentRows(board)), [])
 }, [board, tab, loading])
 const tasks = useMemo(() => (tab === 'agents' && !loading ? safely(() => eligibleTasks(board), [])[0] : []), [board, tab, loading])
 const profilesKnown = tab !== 'agents' || loading || !!safely(() => boardProfiles(board), null)[0]
 const filtered = filterRows(rows, query, status)
 const page = windowRows(filtered.rows, offset, ROW_CAP)
 const options = statusOptions(rows, status)

 const open = state.open
 const sheet = narrow
 const height = open && !sheet ? clampHeight(dragHeight ?? state.height, parentHeight) : undefined
 const max = maxHeight(parentHeight)

 function selectTab(next: Tab, focus = false) {
  update({tab: next})
  if (focus) tabRefs.current[next]?.focus()
 }
 function tabKey(e: KeyboardEvent<HTMLButtonElement>) {
  const index = TABS.indexOf(tab)
  const next =
   e.key === 'ArrowRight'
    ? TABS[(index + 1) % TABS.length]
    : e.key === 'ArrowLeft'
      ? TABS[(index + TABS.length - 1) % TABS.length]
      : e.key === 'Home'
        ? TABS[0]
        : e.key === 'End'
          ? TABS[TABS.length - 1]
          : null
  if (!next) return
  e.preventDefault()
  selectTab(next, true)
 }
 function clearFilters() {
  setQuery('')
  update({filters: {...state.filters, [tab]: ALL}})
 }

 function resizeStart(e: PointerEvent<HTMLDivElement>) {
  if (e.button !== 0) return
  e.preventDefault()
  const start = clampHeight(state.height, parentHeight)
  drag.current = {y: e.clientY, height: start, id: e.pointerId}
  e.currentTarget.setPointerCapture?.(e.pointerId)
  setDragHeight(start)
 }
 function resizeMove(e: PointerEvent<HTMLDivElement>) {
  const d = drag.current
  if (!d || d.id !== e.pointerId) return
  setDragHeight(clampHeight(d.height + d.y - e.clientY, parentHeight))
 }
 function resizeEnd(e: PointerEvent<HTMLDivElement>) {
  const d = drag.current
  if (!d || d.id !== e.pointerId) return
  drag.current = null
  e.currentTarget.releasePointerCapture?.(e.pointerId)
  const value = clampHeight(d.height + d.y - e.clientY, parentHeight)
  setDragHeight(null)
  update({height: value})
 }
 function resizeKey(e: KeyboardEvent<HTMLDivElement>) {
  const value = keyHeight(e.key, state.height, parentHeight, e.shiftKey)
  if (value == null) return
  e.preventDefault()
  update({height: value})
 }

 // One line: zero counts are left out; only genuinely unknown worker slots show an em dash.
 const segments = loading ? [] : barSegments(summary)
 const label = barLabel(summary, loading)

 const classes = [
  'activity-drawer',
  'nowheel',
  'nopan',
  'nodrag',
  open ? 'is-open' : '',
  sheet ? 'is-sheet' : '',
  reduced ? 'is-reduced' : '',
  dragHeight != null ? 'is-resizing' : ''
 ]
  .filter(Boolean)
  .join(' ')

 // `nowheel nopan nodrag` make React Flow ignore input that starts here, and the existing
 // [data-vdock-window] opt-out (Map.tsx:738, 779, 790) keeps map shortcuts, context menus and
 // pane focus away when the drawer is mounted inside the map panel. React-level stops cover the
 // map's own React handlers; everything outside the drawer's box is untouched.
 return (
  <div
   ref={root}
   className={classes}
   style={height != null ? {height} : undefined}
   data-vdock-window="activity-drawer"
   role="region"
   aria-label="Activity"
   onPointerDown={stop}
   onMouseDown={stop}
   onTouchStart={stop}
   onDoubleClick={stop}>
   {open && !sheet && (
    <div
     className="nx-activity-handle"
     role="separator"
     tabIndex={0}
     aria-orientation="horizontal"
     aria-label="Resize activity drawer"
     aria-controls={bodyId}
     aria-valuemin={BAR_HEIGHT}
     aria-valuemax={max ?? undefined}
     aria-valuenow={height}
     title="Drag or use the arrow keys to resize"
     onPointerDown={resizeStart}
     onPointerMove={resizeMove}
     onPointerUp={resizeEnd}
     onPointerCancel={resizeEnd}
     onKeyDown={resizeKey}>
     <span />
    </div>
   )}
   <button type="button" className="nx-activity-bar row" aria-expanded={open} aria-controls={bodyId} aria-label={label} onClick={() => update({open: !open})}>
    <Activity className="nx-activity-mark" />
    <span className="nx-activity-title">Activity</span>
    {segments.map(s => (
     <span key={s.key} data-stat={s.key} className={'nx-activity-stat' + (s.key === 'attention' ? ' gold' : '')} title={s.title}>
      <b>{s.value}</b> {s.label}
      {s.detail && <small className="nx-activity-detail">{s.detail}</small>}
     </span>
    ))}
    {!loading && !segments.length && <small className="nx-activity-idle">No active runs</small>}
    <span className="space" />
    {loading && <small className="nx-activity-detail">Loading…</small>}
    <ChevronDown className="nx-activity-chevron" />
   </button>
   {open && (
    <div className="nx-activity-body" id={bodyId}>
     <div className="nx-activity-tools row">
      <div className="nx-activity-tabs row" role="tablist" aria-label="Activity">
       {TABS.map(id => {
        const Icon = TAB_ICONS[id]
        return (
         <button
          key={id}
          type="button"
          role="tab"
          id={ids + '-tab-' + id}
          aria-selected={tab === id}
          aria-controls={ids + '-panel'}
          tabIndex={tab === id ? 0 : -1}
          className="nx-activity-tab row"
          ref={el => {
           tabRefs.current[id] = el || undefined
          }}
          onClick={() => selectTab(id)}
          onKeyDown={tabKey}>
          <Icon />
          {TAB_LABELS[id]}
         </button>
        )
       })}
      </div>
      <span className="space" />
      <label className="nx-activity-search row">
       <Search />
       <span className="nx-activity-sr">Search {TAB_LABELS[tab]}</span>
       <input
        type="search"
        value={query}
        placeholder="Search"
        onChange={e => setQuery(e.target.value)}
        onKeyDown={e => {
         if (e.key === 'Escape' && query) {
          e.stopPropagation()
          setQuery('')
         }
        }}
       />
      </label>
      <label className="nx-activity-filter row">
       <span className="nx-activity-sr">Filter {TAB_LABELS[tab]} by status</span>
       <select value={status} onChange={e => update({filters: {...state.filters, [tab]: e.target.value}})}>
        {options.map(o => (
         <option key={o} value={o}>
          {o === ALL ? 'All statuses' : o}
         </option>
        ))}
       </select>
      </label>
      {filtered.hidden > 0 && (
       <span className="nx-activity-hidden row" role="status">
        {filtered.hidden} hidden by filter
        <button type="button" className="ghost" onClick={clearFilters}>
         <X />
         Clear
        </button>
       </span>
      )}
     </div>
     <div className="nx-activity-panel" role="tabpanel" id={ids + '-panel'} aria-labelledby={ids + '-tab-' + tab}>
      {loading ? (
       <p className="nx-activity-empty" role="status">
        Loading activity…
       </p>
      ) : failed ? (
       <p className="nx-activity-empty">Activity is not available for this board right now.</p>
      ) : !profilesKnown ? (
       <p className="nx-activity-empty">This board does not report agent profiles.</p>
      ) : !rows.length ? (
       <p className="nx-activity-empty">{EMPTY[tab]}</p>
      ) : !filtered.rows.length ? (
       <p className="nx-activity-empty">No {TAB_LABELS[tab].toLowerCase()} match the search or filter.</p>
      ) : (
       <>
        {page.newer > 0 && (
         <button type="button" className="nx-activity-more ghost" onClick={() => setOffset(page.start - ROW_CAP)}>
          Show newer
         </button>
        )}
        <ul className="nx-activity-list" aria-label={TAB_LABELS[tab]}>
         {page.rows.map(row =>
          row.kind === 'run' ? (
           <RunItem key={row.key} row={row} now={now} onOpenTask={onOpenTask} />
          ) : row.kind === 'trace' ? (
           <TraceItem key={row.key} row={row} onOpenTask={onOpenTask} />
          ) : (
           <AgentItem
            key={row.key}
            row={row}
            tasks={tasks}
            quick={quickAction(board, selected, row.name)}
            onOpenTask={onOpenTask}
            onAssign={onAssign}
            onRole={onRole}
           />
          )
         )}
        </ul>
        {page.older > 0 && (
         <button type="button" className="nx-activity-more ghost" onClick={() => setOffset(page.start + ROW_CAP)}>
          Show older · {page.older} more
         </button>
        )}
       </>
      )}
     </div>
    </div>
   )}
  </div>
 )
}
