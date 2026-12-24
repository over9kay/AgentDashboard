import {useEffect, useLayoutEffect, useRef, useState} from 'react'
import {
 Archive,
 ArchiveRestore,
 Bookmark,
 Bot,
 ChevronLeft,
 ChevronRight,
 Copy,
 FileText,
 GitMerge,
 ListChecks,
 MessageSquare,
 MessageSquarePlus,
 RefreshCw,
 Search,
 Trash2
} from 'lucide-react'
import {Heading, useOrbit} from '../../app/client'
import {studio} from '../../../integrations/remote/studio'
import {sender} from '../../shared/schedule-text'
import './history.css'

const tabs = {
 conversations: {label: 'Conversations', icon: MessageSquare, hint: 'Search prompts and replies'},
 tasks: {label: 'Tasks', icon: ListChecks, hint: 'Search tasks, criteria and agents'},
 runs: {label: 'Agent runs', icon: Bot, hint: studio ? 'Search tasks, agents and models' : 'Search tasks, agents and reports'},
 changes: {label: 'Changes', icon: GitMerge, hint: studio ? 'Search tasks and commits' : 'Search files, tasks and commits'}
}
type Tab = keyof typeof tabs
type Entry = {tab: Tab; id: string; offset: number}
// Archive payloads, limited to the fields this view reads.
type Summary = {id: string; title: string; status: string; meta: string; at: number; archived?: boolean; bookmarked?: boolean}
type Row = Summary & {offset?: number; snippet?: string}
type Message = {who: string; text: string; time: number; run: string; job?: string}
type Detail = Summary & {
 detail?: string
 criteria?: string
 scope?: string
 blocked?: string
 parentId?: string
 restoreParents?: number
 canDelete?: boolean
 taskId?: string
 conversationId?: string
 merge?: string
 commit?: string
 candidate?: string
 checks?: string
 review?: string
 tokens?: number
 prompt?: string
 report?: string
 result?: string
 files?: string
}
type Page<T> = {items: T[]; offset: number; total: number; previous: number | null; next: number | null}
type Open = (tab: Tab, id: string, offset?: number) => void
type Params = {id?: string; tab?: Tab; kind?: string; confirm?: string; days?: number}
type Mutate = (action: string, params?: Params) => Promise<void>
// A detail page. Conversations page through their messages, tasks through their agent runs.
type Shown =
 | {tab: 'conversations'; data: Page<Message> & {detail: Detail}}
 | {tab: 'tasks'; data: Page<Row> & {detail: Detail}}
 | {tab: 'runs' | 'changes'; data: {detail: Detail}}
type RecordProps = Shown & {open: Open; onPage: (offset: number) => void; back: () => void; mutate: Mutate; disabled: boolean}
const stamp = (time: number) => (time ? new Date(time).toLocaleString(undefined, {dateStyle: 'medium', timeStyle: 'short'}) : '')
const tone = (status: string) =>
 ['Current', 'Succeeded', 'Merged'].includes(status)
  ? 'green'
  : ['Running', 'Awaiting approval', 'Needs review'].includes(status)
    ? 'gold'
    : ['Failed', 'Blocked'].includes(status)
      ? 'red'
      : 'muted'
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

function Pages({data, onPage}: {data: Page<unknown>; onPage: (offset: number) => void}) {
 const {previous, offset, total, items, next} = data
 if (!total) return null
 return (
  <div className="row spread history-pager">
   <small role="status">
    {offset + 1}–{offset + items.length} of {total}
   </small>
   {(previous != null || next != null) && (
    <div className="row">
     <button disabled={previous == null} onClick={() => previous != null && onPage(previous)}>
      <ChevronLeft />
      Previous
     </button>
     <button disabled={next == null} onClick={() => next != null && onPage(next)}>
      Next
      <ChevronRight />
     </button>
    </div>
   )}
  </div>
 )
}

function RecordList({rows, tab, open}: {rows: Row[]; tab: Tab; open: Open}) {
 const Icon = tabs[tab].icon
 return (
  <div className="history-list">
   {rows.map(r => (
    <button key={r.id} className="history-row" onClick={() => open(tab, r.id, r.offset)}>
     {r.bookmarked ? <Bookmark fill="currentColor" aria-label="Bookmarked" /> : <Icon />}
     <span className="stack">
      <strong>{r.title}</strong>
      <small>
       {r.archived && tab === 'tasks' && 'Archived · '}
       {r.meta}
      </small>
      {r.snippet && <span className="history-hit">{r.snippet}</span>}
     </span>
     <span className={tone(r.status)}>{r.status}</span>
     <time>{stamp(r.at)}</time>
     <ChevronRight />
    </button>
   ))}
  </div>
 )
}

function DeleteEntry({tab, entry, mutate, disabled}: {tab: Tab; entry: Detail; mutate: Mutate; disabled: boolean}) {
 const [value, setValue] = useState('')
 const noun = tab === 'tasks' ? 'task' : 'conversation'
 return (
  <details className="history-delete">
   <summary className="red">Delete permanently</summary>
   <div className="stack">
    <p>This permanently removes the archived {noun}. Run evidence and timeline entries stay in the project.</p>
    <label>
     Type DELETE to confirm
     <input autoComplete="off" value={value} onChange={e => setValue(e.target.value)} />
    </label>
    <button className="danger" disabled={disabled || value !== 'DELETE'} onClick={() => mutate('delete', {id: entry.id, tab, confirm: value})}>
     <Trash2 />
     Delete {noun} permanently
    </button>
   </div>
  </details>
 )
}

function RecordView({data, tab, open, onPage, back, mutate, disabled}: RecordProps) {
 const {openRun, select, setView, showFile} = useOrbit()
 const r = data.detail
 // Locals, so a check before a button still holds in its click handler.
 const {parentId, taskId, conversationId, restoreParents = 0, tokens = 0} = r
 const conversation = tab === 'conversations',
  task = tab === 'tasks',
  run = !conversation && !task
 const goMap = (id: string | null) => {
  select(id)
  setView('map')
 }
 return (
  <div className="stack">
   <button className="ghost history-back" onClick={back}>
    <ChevronLeft />
    Back
   </button>
   <div className="history-detail">
    <aside className="panel stack">
     <div className="row spread">
      <b className={tone(r.status)}>{r.status}</b>
      {r.archived && task && <span className="label">Archived</span>}
     </div>
     <span>{r.meta}</span>
     {r.at > 0 && <time>{stamp(r.at)}</time>}
     {conversation &&
      (r.archived ? (
       <button className="primary" disabled={disabled} onClick={() => mutate('continue', {id: r.id})}>
        <ArchiveRestore />
        Continue conversation
       </button>
      ) : (
       <button
        className="primary"
        onClick={() => {
         select(null)
         setView('chat')
        }}>
        Open conversation
       </button>
      ))}
     {conversation && r.archived && <small>Continuing saves your current conversation in History.</small>}
     {task && (
      <>
       {!r.archived && (
        <button className="primary" onClick={() => goMap(r.id)}>
         Open on map
        </button>
       )}
       {r.archived ? (
        <button className="primary" disabled={disabled} onClick={() => mutate('restoreTask', {id: r.id})}>
         <ArchiveRestore />
         Restore task
        </button>
       ) : (
        <button disabled={disabled || !!r.blocked} onClick={() => mutate('archiveTask', {id: r.id})}>
         <Archive />
         Archive task
        </button>
       )}
       {!r.archived && r.blocked && <small>{r.blocked}</small>}
       {r.archived && restoreParents > 0 && <small>Restoring this task also restores its archived parent tasks.</small>}
       {parentId && <button onClick={() => open('tasks', parentId)}>View parent task</button>}
       {!r.archived && (
        <button aria-pressed={r.bookmarked} disabled={disabled} onClick={() => mutate('pin', {kind: 'task', id: r.id})}>
         <Bookmark fill={r.bookmarked ? 'currentColor' : 'none'} />
         {r.bookmarked ? 'Remove bookmark' : 'Bookmark task'}
        </button>
       )}
       {r.bookmarked && <small>Bookmarked tasks stay at the top of History. Bulk and automatic archiving skip them.</small>}
       <button disabled={disabled} onClick={() => mutate('duplicateTask', {id: r.id})}>
        <Copy />
        Duplicate as new task
       </button>
      </>
     )}
     {run && (
      <>
       {tokens > 0 && <small>{tokens.toLocaleString()} tokens</small>}
       {taskId && (
        <button onClick={() => open('tasks', taskId)}>
         <ListChecks />
         View task
        </button>
       )}
       {studio ? (
        <small>Open Nexus on the PC for complete reports, logs and diffs.</small>
       ) : (
        <button className="primary" onClick={() => openRun(r.id)}>
         <FileText />
         Inspect run evidence
        </button>
       )}
      </>
     )}
     {conversationId && (
      <button onClick={() => open('conversations', conversationId)}>
       <MessageSquare />
       View conversation
      </button>
     )}
     {!studio && (r.canDelete || (conversation && r.archived)) && <DeleteEntry tab={tab} entry={r} mutate={mutate} disabled={disabled} />}
    </aside>
    <article className="panel stack">
     <small className="label green">{tabs[tab].label}</small>
     <h2>{r.title}</h2>
     {tab === 'conversations' && (
      <>
       {keyed(data.items, m => [m.who, m.time, m.run].join(' ')).map(({key, item: m}) => (
        <section key={key} className="history-message stack">
         <div className="row spread">
          <b className={m.who === 'You' ? 'blue' : 'green'}>{sender(m)}</b>
          <time>{stamp(m.time)}</time>
          {m.run && (
           <button className="ghost" onClick={() => open('runs', m.run)}>
            Agent run
            <ChevronRight />
           </button>
          )}
         </div>
         <p>{m.text}</p>
        </section>
       ))}
       <Pages data={data} onPage={onPage} />
      </>
     )}
     {tab === 'tasks' && (
      <>
       {r.detail && (
        <>
         <h3>Instructions</h3>
         <p>{r.detail}</p>
        </>
       )}
       {r.criteria && (
        <>
         <h3>Acceptance criteria</h3>
         <p>{r.criteria}</p>
        </>
       )}
       {r.scope && (
        <>
         <h3>Scope</h3>
         <code>{r.scope}</code>
        </>
       )}
       <h3>Agent runs</h3>
       {data.total ? <RecordList rows={data.items} tab="runs" open={open} /> : <p>No agent runs for this task.</p>}
       <Pages data={data} onPage={onPage} />
      </>
     )}
     {run && (
      <>
       {r.prompt && (
        <>
         <h3>Prompt</h3>
         <p>{r.prompt}</p>
        </>
       )}
       {r.merge && (
        <>
         <h3>Merge commit</h3>
         <code>{r.merge}</code>
        </>
       )}
       {r.commit && (
        <>
         <h3>Builder commit</h3>
         <code>{r.commit}</code>
        </>
       )}
       {r.candidate && !r.merge && (
        <>
         <h3>Candidate</h3>
         <code>{r.candidate}</code>
        </>
       )}
       {(r.checks || r.review) && (
        <div className="row">
         {r.checks && <span className="chip">Checks · {r.checks}</span>}
         {r.review && <span className="chip">Review · {r.review}</span>}
        </div>
       )}
       {r.files && (
        <>
         <h3>Changed files</h3>
         {r.files
          .split(/\r?\n/)
          .filter(Boolean)
          .map(file => (
           <button key={file} className="file-shortcut" onClick={() => showFile(file)}>
            {file}
           </button>
          ))}
        </>
       )}
       {r.report && (
        <>
         <h3>Agent report</h3>
         <p>{r.report}</p>
        </>
       )}
       {r.result && r.result !== r.report && (
        <>
         <h3>{r.merge ? 'Merge report' : 'Result'}</h3>
         <p>{r.report && r.result.startsWith(r.report) ? r.result.slice(r.report.length).trim() : r.result}</p>
        </>
       )}
      </>
     )}
    </article>
   </div>
  </div>
 )
}

export default function History() {
 const {b, send, online, notify, selected, select, setView, historyTarget} = useOrbit()
 const initial = historyTarget || {tab: selected ? 'tasks' : 'conversations', id: selected}
 const [tab, setTab] = useState<Tab>(initial.tab)
 const [q, setQuery] = useState(initial.q || '')
 const [offset, setOffset] = useState(0)
 const [trail, setTrail] = useState<Entry[]>(initial.id ? [{tab, id: initial.id, offset: 0}] : [])
 const [revision, refresh] = useState(0)
 const [pending, setPending] = useState(false)
 const [response, setResponse] = useState<any>()
 const top = useRef<HTMLElement>(null)
 const entry = trail.at(-1)
 const request = entry ? {...entry, action: 'detail'} : {tab, q, offset, action: 'list'}
 const key = JSON.stringify([b.name, request, revision])
 const data = response?.key === key ? response.value : undefined
 const disabled = pending || !online
 const reload = () => refresh(n => n + 1)
 const resetScroll = () => top.current?.scrollIntoView({block: 'start'})
 function changeTab(next: Tab) {
  setTab(next)
  setTrail([])
  setQuery('')
  setOffset(0)
  resetScroll()
 }
 function open(tab: Tab, id: string, offset = 0) {
  setTrail([...trail, {tab, id, offset}])
  resetScroll()
 }
 function back() {
  setTrail(trail.slice(0, -1))
  resetScroll()
 }
 function onPage(offset: number) {
  if (entry) setTrail([...trail.slice(0, -1), {...entry, offset}])
  else setOffset(offset)
  resetScroll()
 }
 const delay = !entry && q ? 250 : 0
 // The newest sender, with the request and delay the key describes. Only a new key or connection reruns the effect.
 const latest = useRef({send, request, delay})
 useLayoutEffect(() => {
  latest.current = {send, request, delay}
 })
 useEffect(() => {
  if (!online) return
  const {send, request, delay} = latest.current
  let stale = false
  const timer = setTimeout(async () => {
   const value = await send('archive', request)
   if (!stale) setResponse({key, value})
  }, delay)
  return () => {
   stale = true
   clearTimeout(timer)
  }
 }, [key, online])
 async function mutate(action: string, params: Params = {}) {
  if (disabled) return
  setPending(true)
  const result = await send(action === 'pin' ? 'graph' : 'archive', {action, ...params})
  setPending(false)
  if (!result || !top.current) return
  switch (action) {
   case 'fresh':
   case 'continue':
    select(null)
    setView('chat')
    return
   case 'duplicateTask':
    select(result.id || null)
    setView('map')
    return
   case 'delete':
    setTrail([])
    notify('Removed from History')
    break
   case 'archiveTask':
    notify('Task archived')
    break
   case 'restoreTask':
    notify('Task restored to the board')
    break
   case 'completed':
    notify(result.count === 1 ? 'Archived one completed task' : 'Archived ' + result.count + ' completed tasks')
    break
   case 'auto':
    notify(params.days ? 'Completed tasks will archive after ' + params.days + (params.days === 1 ? ' day' : ' days') : 'Automatic archiving off')
    break
  }
  reload()
 }
 return (
  <section className="orbit-history" ref={top}>
   <Heading caption="Revisit prompts, restore work and trace changes to their agent runs.">History</Heading>
   <div className="row spread history-bar">
    <div className="row history-tabs" role="group" aria-label="History sections">
     {Object.entries(tabs).map(([name, {label, icon: Icon}]) => (
      <button key={name} disabled={pending} aria-pressed={(entry?.tab || tab) === name} onClick={() => changeTab(name as Tab)}>
       <Icon />
       {label}
      </button>
     ))}
    </div>
    <button className="ghost" disabled={disabled} onClick={reload}>
     <RefreshCw />
     Refresh
    </button>
   </div>
   {!entry && (
    <div className="row history-tools">
     <label className="row history-search">
      <Search />
      <input
       type="search"
       maxLength={200}
       aria-label={'Search ' + tabs[tab].label.toLowerCase()}
       value={q}
       placeholder={tabs[tab].hint}
       onChange={e => {
        setQuery(e.target.value)
        setOffset(0)
       }}
      />
     </label>
     {tab === 'conversations' && (
      <button className="primary" disabled={disabled} title="Save the current chat in History first" onClick={() => mutate('fresh')}>
       <MessageSquarePlus />
       New conversation
      </button>
     )}
     {tab === 'tasks' && (
      <>
       <label className="row" title="Archive completed tasks after this many days">
        Auto-archive
        <select disabled={disabled || !data} value={data?.days || 0} onChange={e => mutate('auto', {days: Number(e.target.value)})}>
         <option value="0">Off</option>
         <option value="1">After 1 day</option>
         <option value="7">After 7 days</option>
         <option value="30">After 30 days</option>
        </select>
       </label>
       <button
        disabled={disabled}
        onClick={() => confirm('Archive all eligible completed tasks in ' + b.name + '? You can restore them from History.') && mutate('completed')}>
        <Archive />
        Archive completed
       </button>
      </>
     )}
    </div>
   )}
   {!online ? (
    <p role="status">Waiting for Nexus to reconnect.</p>
   ) : data === undefined ? (
    <p role="status">Loading history…</p>
   ) : !data ? (
    <div className="row">
     <p>Couldn’t load this history.</p>
     {entry && <button onClick={back}>Back</button>}
     <button onClick={reload}>Try again</button>
    </div>
   ) : entry ? (
    <RecordView key={entry.id} tab={entry.tab} data={data} {...{open, onPage, back, mutate, disabled}} />
   ) : data.total ? (
    <>
     <RecordList rows={data.items} tab={tab} open={open} />
     <Pages data={data} onPage={onPage} />
    </>
   ) : (
    <div className="panel stack history-empty">
     <Archive />
     <h2>{q ? 'No matching ' + tabs[tab].label.toLowerCase() : 'No ' + tabs[tab].label.toLowerCase() + ' yet'}</h2>
     {q ? (
      <button onClick={() => setQuery('')}>Clear search</button>
     ) : (
      <p>
       New {tabs[tab].label.toLowerCase()} for {b.name} will appear here.
      </p>
     )}
    </div>
   )}
  </section>
 )
}
