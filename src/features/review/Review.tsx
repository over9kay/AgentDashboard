import {useEffect, useMemo, useRef, useState} from 'react'
import {
 Activity,
 ArrowRight,
 Camera,
 Check,
 ChevronRight,
 Circle,
 CircleCheck,
 CircleDashed,
 Clock3,
 Columns3,
 Copy,
 FileDiff,
 FileText,
 GitBranch,
 GitCommitHorizontal,
 GitMerge,
 ListChecks,
 MessageSquarePlus,
 RefreshCw,
 RotateCcw,
 Search,
 Send,
 ShieldCheck,
 Square,
 Terminal,
 X
} from 'lucide-react'
import {Heading, useOrbit} from '../../app/client'
import {studio} from '../../../integrations/remote/studio'
import {contestOf, discarded, workerOf} from '../../shared/contest.ts'
import {ChooseAttempt} from './Contest'
import {Pictures} from './Pictures'
import {readable} from './remote-review.ts'
import './review.css'

const needsReview = (r: any) => ['Awaiting approval', 'Needs review'].includes(r.status)
const short = (sha?: string) => sha?.slice(0, 10)
export const titleOf = (b: any, r: any) => b.tasks.find((t: any) => t.id === r.task)?.title || (r.role === 'Coordinator' ? 'Project plan' : workerOf(r))
const tone = (s: string) =>
 ['Succeeded', 'passed', 'Merged'].includes(s)
  ? 'mint'
  : ['Failed', 'failed', 'Blocked', 'Needs review'].includes(s)
    ? 'red'
    : ['Awaiting approval', 'Interrupted', 'running'].includes(s)
      ? 'gold'
      : s === 'Running'
        ? 'blue'
        : 'dim'
export const time = (at: number) => new Date(at).toLocaleString(undefined, {month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit'})

export function runFiles(r: any): string[] {
 if (studio) return []
 if (r.live && r.workingFiles?.length) return r.workingFiles
 return r.files?.split('\n').filter(Boolean) || []
}

// A colon, a double quote or a control character (U+0000 to U+001F) keeps a path inert.
const reserved = (name: string) => [...name].some(c => c === ':' || c === '"' || c.charCodeAt(0) < 0x20)

// List keys for values without IDs: each value's own text, numbered when it repeats, so equal
// values never share a key.
export function keyed<T>(items: T[], text: (item: T) => string): [string, T][] {
 const seen = new Map<string, number>()
 return items.map((item): [string, T] => {
  const id = text(item)
  const n = (seen.get(id) ?? 0) + 1
  seen.set(id, n)
  return [n > 1 ? id + '\u0000' + n : id, item]
 })
}

function FileLink({path, close, compact = false}: {path: string; close?: () => void; compact?: boolean}) {
 const {showFile} = useOrbit()
 if (studio) return null
 const name = path.replaceAll('\\', '/').replace(/^\.\//, '')
 if (name.length > 512 || reserved(name) || name.split('/').some(part => !part || part === '.' || part === '..' || part.toLowerCase() === '.git')) {
  return compact ? null : <code>{path}</code>
 }
 return (
  <button
   className="file-shortcut"
   type="button"
   title={'Show ' + name + ' in Files'}
   onClick={() => {
    close?.()
    showFile(name)
   }}>
   {compact ? 'Show in Files' : name}
   <ArrowRight />
  </button>
 )
}

export function ChangedFiles({files, close}: {files: string[]; close?: () => void}) {
 if (!files.length || studio) return null
 return (
  <details className="rv-files">
   <summary>
    <FileDiff />
    {files.length} changed {files.length === 1 ? 'file' : 'files'}
   </summary>
   <div className="stack">
    {keyed(files, file => file).map(([key, file]) => (
     <FileLink key={key} path={file} close={close} />
    ))}
   </div>
  </details>
 )
}

export function State({run: r}: {run: any}) {
 const status = r.merge ? 'Merged' : r.status
 return (
  <span className="rv-state" style={{color: 'var(--' + tone(status) + ')'}}>
   {(r.live && r.phase) || status}
  </span>
 )
}

type MergeSummary = {id: string; title: string; status: string; meta: string; at: number}
type MergePage = {key: string; rows: MergeSummary[]; next: number | null; error?: boolean}
// What the list orders by: builder runs from the board, and merged changes outside it that History
// supplies, which have no start time and finished when they merged.
type ListedRun = {id: string; time: number; finished?: number; entry?: undefined}
type MergedEntry = {id: string; finished: number; time?: undefined; entry: MergeSummary}

// The live board deliberately excludes archived tasks, and Studio limits older
// runs. Use History's existing redacted projection for everything outside it.
function useMergeIndex(enabled: boolean, query: string) {
 const {b, online, send} = useOrbit()
 // send changes identity with every update of the app, so the effect reads it from a ref instead
 // of re-running. Each request still uses the send of the render that started it.
 const api = useRef(send)
 api.current = send
 const key = JSON.stringify([b.name, b.archiveCount, query])
 const [page, setPage] = useState<MergePage>()
 const [request, load] = useState({key, offset: 0})
 const offset = request.key === key ? request.offset : 0
 useEffect(() => {
  if (!enabled || !online) return
  if (request.key !== key) {
   load({key, offset: 0})
   return
  }
  let stale = false
  const list = api.current
  const timer = setTimeout(
   async () => {
    const reply = await list('archive', {action: 'list', tab: 'changes', q: query || 'Merged', offset})
    if (stale) return
    setPage(old => {
     const prior = offset && old?.key === key ? old.rows : []
     if (!reply) return {key, rows: prior, next: offset, error: true}
     const rows = [...prior, ...reply.items.filter((row: MergeSummary) => row.status === 'Merged')]
     return {key, rows, next: reply.next ?? null}
    })
   },
   query && !offset ? 240 : 0
  )
  return () => {
   stale = true
   clearTimeout(timer)
  }
 }, [enabled, key, online, request, query, offset])
 const data = page?.key === key ? page : null
 const next = data?.next
 const loading = enabled && online && (!data || (data.next === offset && !data.error))
 return {
  rows: data?.rows || [],
  footer: !enabled ? null : !online ? (
   <p role="status">Reconnect to load merge history.</p>
  ) : loading ? (
   <p role="status">Loading merge history…</p>
  ) : data && next != null ? (
   <button
    onClick={() => {
     setPage({...data, error: false})
     load({key, offset: next})
    }}>
    {data.error ? 'Retry merge history' : 'Load older changes'}
   </button>
  ) : null
 }
}

export function Review() {
 const {db, b, view, openRun, setView, showHistory} = useOrbit()
 const merged = view === 'merged'
 const [filter, setFilter] = useState('All')
 const [query, setQuery] = useState('')
 const runs: ListedRun[] = b.runs.filter((r: any) => r.role === 'Builder' && !!r.merge === merged)
 const history = useMergeIndex(merged, query.trim())
 // filter holds the name of one of these groups.
 const groups: Record<string, ListedRun[]> = {
  All: runs,
  'Needs review': runs.filter(needsReview),
  Running: runs.filter((r: any) => r.live)
 }
 const term = query.trim().toLowerCase()
 const visible: (ListedRun | MergedEntry)[] = (merged ? runs : groups[filter]).filter((r: any) => {
  if (!term) return true
  const fields = [titleOf(b, r), r.profile, r.merge, r.status, r.phase, r.mode, r.checkStatus, r.reviewStatus]
  if (!studio) fields.push(r.branch, r.files, r.workingFiles, r.target, r.commit, r.candidate)
  return fields.join(' ').toLowerCase().includes(term)
 })
 if (merged) {
  const known = new Set(runs.map(r => r.id))
  for (const entry of history.rows) {
   if (known.has(entry.id)) continue
   known.add(entry.id)
   visible.push({id: entry.id, finished: entry.at, entry})
  }
  // Number() makes the subtraction's coercion explicit: a missing time still compares as NaN.
  visible.sort((a, b) => Number(b.finished || b.time) - Number(a.finished || a.time))
 }
 const filtered = !!term || filter !== 'All'
 const caption = studio
  ? merged
   ? 'Completed merges, including archived tasks. Select a record to see details.'
   : db.remoteControl?.review
     ? 'Recent builder runs and check results. Open one to read its change and decide.'
     : 'Recent builder runs and check results. Inspect patches and manage merges on the PC.'
  : merged
    ? 'Inspect merged commits, check results or prepare a rollback.'
    : 'Inspect builder changes, check results and approve local merges.'
 return (
  <section className="review-page stack">
   <div className="row spread rv-wrap">
    <Heading caption={caption}>{merged ? 'Merged' : 'Changes'}</Heading>
    {!studio && !merged && (
     <button onClick={() => setView('settings')}>
      <ShieldCheck />
      Merge settings
     </button>
    )}
   </div>
   <div className="row spread rv-wrap">
    {merged ? (
     <span className="row muted">
      <GitMerge />
      {visible.length} {visible.length === 1 ? 'merge' : 'merges'} shown
     </span>
    ) : (
     <div className="rv-filters row">
      {Object.entries(groups).map(([name, list]) => (
       <button key={name} aria-pressed={name === filter} onClick={() => setFilter(name)}>
        {name}
        <small>{list.length}</small>
       </button>
      ))}
     </div>
    )}
    <label className="row rv-search">
     <Search />
     <input
      type="search"
      aria-label="Search reviews"
      maxLength={200}
      placeholder={studio ? 'Task, agent or status' : 'Task, file or commit'}
      value={query}
      onChange={e => setQuery(e.target.value)}
     />
    </label>
   </div>
   <div className="rv-list">
    {visible.map((r: any) => {
     if (r.entry)
      return (
       <button className="rv-record" key={r.id} onClick={() => showHistory('changes', r.id)}>
        <GitMerge className="green" />
        <span className="rv-text">
         <strong>{r.entry.title}</strong>
         <small>{r.entry.meta}</small>
        </span>
        <span className="rv-text rv-ident">
         <small>{time(r.finished)}</small>
        </span>
        <State run={r.entry} />
        <ChevronRight />
       </button>
      )
     const Icon = merged ? GitMerge : r.live ? Activity : FileDiff
     const files = runFiles(r).length
     const commit = short(studio ? r.merge : r.merge || r.candidate || r.commit)
     const checks = [
      r.checkStatus && 'Checks ' + r.checkStatus,
      tested(r) && 'Browser tests ' + r.browserStatus,
      r.reviewStatus && 'Review ' + r.reviewStatus
     ].filter(Boolean)
     return (
      <button className="rv-record" key={r.id} onClick={() => openRun(r.id)}>
       <Icon style={{color: 'var(--' + tone(merged ? 'Merged' : r.status) + ')'}} />
       <span className="rv-text">
        <strong>{titleOf(b, r)}</strong>
        <small>
         {workerOf(r)} · {time(merged ? r.finished || r.time : r.time)}
         {files ? ' · ' + files + ' file' + (files > 1 ? 's' : '') : ''}
        </small>
        {!!checks.length && <small>{checks.join(' · ')}</small>}
       </span>
       <span className="rv-text rv-ident">
        <code>{studio ? r.mode : r.target || 'Worktree'}</code>
        {(commit || !studio) && <small>{commit || r.mode}</small>}
       </span>
       <State run={r} />
       <ChevronRight />
      </button>
     )
    })}
    {!visible.length && !history.footer && (
     <div className="rv-empty stack">
      <GitBranch />
      <h2>{filtered ? 'No matching reviews' : merged ? 'No merges yet' : 'No unmerged runs'}</h2>
      <p className="muted">
       {filtered
        ? 'Try a different search or filter.'
        : merged
          ? 'Completed builder merges will appear here.'
          : 'Builder runs appear here until their changes merge.'}
      </p>
      <button
       onClick={() => {
        if (filtered) {
         setFilter('All')
         setQuery('')
        } else setView(merged ? 'review' : 'map')
       }}>
       {filtered ? 'Clear filters' : merged ? 'View changes' : 'Open mission map'}
       <ArrowRight />
      </button>
     </div>
    )}
   </div>
   {history.footer}
  </section>
 )
}

// id is the row's position in its file's diff, which identifies it within the parsed patch.
type Row = {id: number; text: string; kind: string; old?: number; next?: number; path?: string}
type FilePatch = {path: string; rows: Row[]; add: number; remove: number}

// Git hunk ranges track two independent counters. A deletion belongs to the old
// path and old line, including in renames and complete file deletions.
function parsePatch(patch: string): FilePatch[] {
 const files: FilePatch[] = []
 let old = 0,
  next = 0,
  inHunk = false,
  before = '',
  after = ''
 for (const text of patch.replace(/\n$/, '').split('\n')) {
  if (!files.length || text.startsWith('diff --git ')) {
   inHunk = false
   before = after = ''
   files.push({path: text.replace(/^diff --git a\/.* b\//, ''), rows: [], add: 0, remove: 0})
  }
  const file = files.at(-1)!
  const range = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(text)
  if (range) {
   old = Number(range[1])
   next = Number(range[2])
   inHunk = true
   file.rows.push({id: file.rows.length, text, kind: 'header'})
  } else if (!inHunk) {
   if (text.startsWith('--- ')) before = text.slice(4).replace(/^a\//, '').trimEnd()
   if (text.startsWith('+++ ')) {
    after = text.slice(4).replace(/^b\//, '').trimEnd()
    file.path = after === '/dev/null' ? before : after
   }
   file.rows.push({id: file.rows.length, text, kind: 'meta'})
  } else if (text.startsWith('+')) {
   file.add++
   file.rows.push({id: file.rows.length, text, kind: 'plus', path: after, next: next++})
  } else if (text.startsWith('-')) {
   file.remove++
   file.rows.push({id: file.rows.length, text, kind: 'minus', path: before, old: old++})
  } else if (text.startsWith(' ')) {
   file.rows.push({id: file.rows.length, text, kind: 'context', path: after, old: old++, next: next++})
  } else file.rows.push({id: file.rows.length, text, kind: 'meta'})
 }
 return files
}

// first names the file to open with. Without close there is no way from here to the files of the project.
export function Patch({
 first = '',
 patch,
 loading,
 refresh,
 comment,
 close
}: {
 first?: string
 patch: string
 loading: boolean
 refresh?: () => void
 comment?: (row: Row) => void
 close?: () => void
}) {
 const files = useMemo(() => (patch ? parsePatch(patch) : []), [patch])
 const [selection, setSelection] = useState(first)
 const [limit, setLimit] = useState(600)
 const index = Math.max(
  0,
  files.findIndex(f => f.path === selection)
 )
 const file = files[index]
 const shown = useMemo(() => readable(file?.rows ?? []), [file])
 function choose(next: number) {
  setSelection(files[next].path)
  setLimit(600)
 }
 return (
  <div className="rv-patch stack">
   <div className="row rv-wrap">
    {file && (
     <>
      <select aria-label="File to review" value={index} onChange={e => choose(Number(e.target.value))}>
       {keyed(files, f => f.path).map(([key, f], i) => (
        <option key={key} value={i}>
         {i + 1} / {files.length} · {f.path}
        </option>
       ))}
      </select>
      <code className="rv-plus">+{file.add}</code>
      <code className="rv-minus">−{file.remove}</code>
      {close && file.rows[0]?.text.startsWith('diff --git a/') && <FileLink path={file.path} close={close} compact />}
     </>
    )}
    {refresh && (
     <button className="ghost" disabled={loading} onClick={refresh}>
      <RefreshCw />
      {loading ? 'Loading' : 'Reload diff'}
     </button>
    )}
   </div>
   {!file && !loading && <p className="muted">No file changes to display.</p>}
   {patch.includes('[Diff truncated.') && <p className="rv-warning">Partial preview. Inspect the remaining changes in Git before approval.</p>}
   {file && (
    <>
     {comment && (
      <small className="row muted">
       <MessageSquarePlus />
       Select a line number to attach it to your message.
      </small>
     )}
     <div className="rv-code" key={file.path}>
      {file.rows.slice(0, limit).map(row => {
       const gutter = (
        <>
         <span>{row.old}</span>
         <span>{row.next}</span>
        </>
       )
       return (
        <div key={row.id} className={'rv-line rv-' + row.kind}>
         {comment && row.path ? (
          <button className="rv-gutter" title={'Comment on ' + row.path + ' line ' + (row.next ?? row.old)} onClick={() => comment(row)}>
           {gutter}
          </button>
         ) : (
          <span className="rv-gutter">{gutter}</span>
         )}
         <code>{shown(row.text)}</code>
        </div>
       )
      })}
     </div>
     {file.rows.length > limit && <button onClick={() => setLimit(limit + 600)}>Show more lines</button>}
     {studio && files[index + 1] && (
      <button className="rv-next" onClick={() => choose(index + 1)}>
       Next file
       <ArrowRight />
      </button>
     )}
    </>
   )}
  </div>
 )
}

export function Trace({id}: {id: string}) {
 const {b, send} = useOrbit()
 const [older, setOlder] = useState<any[]>([])
 // The website holds only the newest activity.
 const [done, setDone] = useState(studio)
 const [busy, setBusy] = useState(false)
 const all = [...b.events, ...older]
 async function more() {
  setBusy(true)
  const page = await send('history', {before: all.at(-1)?.seq})
  if (page) {
   setOlder(prev => [...prev, ...page.events])
   setDone(page.events.length < 250)
  }
  setBusy(false)
 }
 const entries = all.filter(e => e.run === id)
 return (
  <div className="rv-trace stack">
   {!entries.length && <p className="muted">No events for this run in the current window.</p>}
   {entries.map(e => (
    <div key={e.seq}>
     <div className="row">
      <time>{time(e.time)}</time>
      <strong>{e.title}</strong>
      <small>{e.type}</small>
     </div>
     <pre>{e.msg}</pre>
    </div>
   ))}
   {!done && (
    <button onClick={more} disabled={busy}>
     {busy ? 'Loading' : 'Load earlier activity'}
    </button>
   )}
  </div>
 )
}

type PlanItem = {step?: string; text?: string; status?: string}

function RunOverview({r, task, close}: {r: any; task: any; close: () => void}) {
 const {b, openRun, notify} = useOrbit()
 const related = b.runs.filter((a: any) => a.parentRun === r.id || a.id === r.parentRun || a.id === r.reading)
 const copy = async (text: string) => {
  try {
   await navigator.clipboard.writeText(text)
   notify('Copied to clipboard')
  } catch {
   notify('Select the text to copy it manually')
  }
 }
 return (
  <div className="rv-overview stack">
   {!!r.plan?.length && (
    <section className="stack">
     <h3>Agent plan</h3>
     {keyed<PlanItem>(r.plan, item => String(item.step || item.text)).map(([key, item]) => {
      const Icon = item.status === 'completed' ? CircleCheck : item.status === 'inProgress' || item.status === 'in_progress' ? CircleDashed : Circle
      return (
       <p className="row" key={key}>
        <Icon className={Icon === CircleCheck ? 'green' : Icon === Circle ? 'muted' : 'gold'} />
        {item.step || item.text}
       </p>
      )
     })}
    </section>
   )}
   <section className="stack">
    <h3>{r.live ? 'Latest activity' : 'Run report'}</h3>
    <p>{r.live ? r.action || r.message || r.phase : r.result || r.report || 'No report recorded.'}</p>
    {r.lastError && (
     <details>
      <summary>Last diagnostic</summary>
      <pre>{r.lastError}</pre>
     </details>
    )}
   </section>
   <ChangedFiles files={runFiles(r)} close={close} />
   {task && (task.detail || task.criteria) && (
    <details>
     <summary>Assignment and acceptance criteria</summary>
     <p>{[task.detail, task.criteria].filter(Boolean).join('\n\n')}</p>
    </details>
   )}
   {!!related.length && (
    <section className="stack">
     <h3>Related runs</h3>
     {related.map((a: any) => (
      <button key={a.id} onClick={() => openRun(a.id)}>
       {a.profile || a.role}
       <span className="space" />
       <State run={a} />
       <ChevronRight />
      </button>
     ))}
    </section>
   )}
   <dl className="rv-info">
    {[
     ['Model', [r.model, r.effort, r.backend].filter(Boolean).join(' · ')],
     ['Attempt', r.attempt || 1],
     ['Branch', r.branch],
     ['Target', r.target],
     ['Builder base', r.base],
     ['Builder commit', r.commit],
     ['Candidate base', r.candidateBase],
     [r.merge ? 'Merged commit' : 'Candidate', r.merge || r.candidate],
     ['Reverts', r.reverts],
     ['Worktree', r.cleaned ? 'Removed' : r.dir],
     ['Run ID', r.id]
    ]
     .filter(([, value]) => value)
     .map(([name, value]) => (
      <div key={name}>
       <dt>{name}</dt>
       <dd>
        {value}
        {String(value).length > 24 && (
         <button className="ghost icon" title={'Copy ' + name} onClick={() => copy(String(value))}>
          <Copy />
         </button>
        )}
       </dd>
      </div>
     ))}
   </dl>
  </div>
 )
}

// They run only after a passed project check, so their result says that much as well.
const tested = (r: {browserStatus?: string}) => r.browserStatus === 'passed' || r.browserStatus === 'failed'

function Checks({r}: {r: any}) {
 const {b, openRun} = useOrbit()
 const reviews = b.runs.filter((a: any) => a.parentRun === r.id)
 return (
  <div className="rv-checks stack">
   <h3 className="row">
    <ListChecks />
    Configured check
   </h3>
   <p>
    {r.mode === 'direct'
     ? 'Automatic merges use Git checks only.'
     : r.checkStatus
       ? tested(r)
        ? 'The project check passed. The browser tests ' + r.browserStatus + '.'
        : 'Check ' + r.checkStatus + '.'
       : b.check
         ? 'No result yet.'
         : 'No test command configured.'}
   </p>
   {r.checkOutput && <pre>{r.checkOutput}</pre>}
   {r.setupLog && (
    <details>
     <summary>Worktree setup</summary>
     <pre>{r.setupLog}</pre>
    </details>
   )}
   <h3 className="row">
    <ShieldCheck />
    Independent review
   </h3>
   {!reviews.length && <p>{r.mode === 'verified' ? 'Waiting for the configured check to pass.' : 'No independent review requested.'}</p>}
   {reviews.map((a: any) => (
    <section className="stack" key={a.id}>
     <button onClick={() => openRun(a.id)}>
      {a.profile}
      <span className="space" />
      <State run={a} />
      <ChevronRight />
     </button>
     <p>{a.live ? a.action : a.result}</p>
    </section>
   ))}
  </div>
 )
}

const tabIcons = {Pictures: Camera, Overview: FileText, Changes: FileDiff, Checks: ListChecks, Activity: Terminal}
type Tab = keyof typeof tabIcons
function Detail({summary: s, close}: {summary: any; close: () => void}) {
 const {b, openRun, openContest, send, notify, setView, select} = useOrbit()
 const task = b.tasks.find((t: any) => t.id === s.task)
 const builder = s.role === 'Builder'
 const pictured = !!s.pictures?.length
 const [chosen, setTab] = useState<Tab>(pictured ? 'Pictures' : builder && needsReview(s) ? 'Changes' : 'Overview')
 // A new attempt starts without pictures.
 const tab = chosen === 'Pictures' && !pictured ? 'Overview' : chosen
 const [info, setInfo] = useState<any>(null)
 const [busy, setBusy] = useState(false)
 const [loading, setLoading] = useState(false)
 const [refresh, setRefresh] = useState(0)
 const [text, setText] = useState('')
 const [line, setLine] = useState('')
 const composer = useRef<HTMLTextAreaElement>(null)
 const scroll = useRef<HTMLDivElement>(null)
 const api = useRef(send)
 api.current = send
 const onDiff = tab === 'Changes'
 // The evidence request. Another run, live state or tab, a new attempt, finish, candidate or check
 // result, or a manual reload replaces it while rendering, so the load below restarts in that commit.
 const revision = [s.id, s.live, onDiff, s.attempt, s.finished, s.candidate, s.checkStatus, refresh]
 const [request, setRequest] = useState({revision, id: s.id, live: s.live, diff: onDiff})
 if (revision.some((value, i) => !Object.is(value, request.revision[i]))) setRequest({revision, id: s.id, live: s.live, diff: onDiff})
 useEffect(() => {
  let cancelled = false,
   timer: ReturnType<typeof setTimeout>
  async function read() {
   if (!cancelled) setLoading(true)
   const data = await api.current('evidence', {id: request.id, diff: request.diff})
   if (cancelled) return
   if (data) setInfo({...data, withDiff: request.diff})
   setLoading(false)
   if (request.live && request.diff) timer = setTimeout(read, 5000)
  }
  void read()
  return () => {
   cancelled = true
   clearTimeout(timer)
  }
 }, [request])
 // Each tab opens at its top.
 const topped = useRef<string | null>(null)
 useEffect(() => {
  if (topped.current === tab) return
  topped.current = tab
  scroll.current?.scrollTo(0, 0)
 }, [tab])
 const evidence = info?.run
 const r = {
  ...s,
  result: evidence?.finished === s.finished ? evidence?.result || s.result : s.result,
  checkOutput: evidence?.checkStatus === s.checkStatus ? evidence?.checkOutput : ''
 }
 // An attempt that its step went on without stays as a record. Nexus would refuse to continue or merge it.
 const over = discarded(b.tasks, r)
 const enabled = builder && !over && !r.live && !r.cleaned && !r.merge && !!r.dir && !!task && needsReview(r)
 const ready = enabled && r.mode === 'manual' && r.status === 'Awaiting approval' && !!r.candidate
 // The attempts of several models are chosen between, not approved or declined one by one.
 const contest = contestOf<{id: string; status: string}>(b.tasks, r)
 const canSteer = r.live && !r.stop && ['Implementing', 'Inspecting', 'Planning'].includes(r.phase) && r.backend !== 'cli' && !r.model?.startsWith('claude-')
 const canResume = !!task && !over && !r.live && !r.parentRun && !r.merge && !r.cleaned && r.role !== 'Coordinator'
 const canMessage = canSteer || canResume
 const matching = info?.withDiff && evidence?.candidate === r.candidate && evidence?.attempt === r.attempt && evidence?.finished === r.finished
 // Whether the change that would be merged is on screen.
 const shownWhole = !loading && matching && !!info?.patch?.startsWith('diff --git ')
 const tabs: Tab[] = builder ? ['Overview', 'Changes', 'Checks', 'Activity'] : ['Overview', 'Activity']
 if (pictured) tabs.unshift('Pictures')
 const elapsed = Math.max(0, Math.floor(((r.finished || Date.now()) - r.time) / 1000))
 async function action(op: string) {
  if (busy) return
  if (op === 'stop' && !confirm('Stop this run and retain its worktree?')) return
  if (op === 'decline' && !confirm('Decline this merge? The builder branch and worktree will be kept.')) return
  if (op === 'rollback' && !confirm('Prepare a revert of ' + short(r.merge) + ' for manual review?')) return
  if (op === 'retryMerge' && r.mode !== 'manual' && !confirm('Retry integration? Passing changes will merge automatically.')) return
  const input = [line, text.trim()].filter(Boolean).join('\n')
  setBusy(true)
  try {
   const data = await send(op, {id: r.id, candidate: r.candidate, text: input})
   if (!data) return
   if (op === 'rollback') openRun(data.id)
   if (op === 'steer' || op === 'resume') {
    setText('')
    setLine('')
    notify(op === 'steer' ? 'Guidance sent' : 'Run resumed')
   }
  } finally {
   setBusy(false)
  }
 }
 function comment(row: Row) {
  const ref = row.next === undefined ? 'old' : 'new'
  const context = short(r.candidate || r.commit || r.base)
  setLine('Review ' + row.path + ' (' + ref + ' line ' + (row.next ?? row.old) + ', ' + context + '): ' + row.text.slice(0, 300))
  composer.current?.focus()
 }
 return (
  <article className="rv-detail">
   <header className="stack">
    <div className="row spread">
     <span className="row">
      <strong>{workerOf(r)}</strong>
      <State run={r} />
     </span>
     <button className="ghost icon" aria-label="Close run" onClick={close}>
      <X />
     </button>
    </div>
    <h2>{titleOf(b, r)}</h2>
    <div className="row rv-wrap rv-meta">
     <Clock3 />
     {time(r.time)} · {Math.floor(elapsed / 60)}m {elapsed % 60}s<span>{(r.tokens || 0).toLocaleString()} tokens</span>
     {r.target && (
      <span className="row">
       <GitBranch />
       {r.target}
      </span>
     )}
     {(r.merge || r.candidate) && (
      <span className="row">
       <GitCommitHorizontal />
       {short(r.merge || r.candidate)}
      </span>
     )}
     {task && (
      <button
       className="ghost"
       onClick={() => {
        close()
        setView('chat')
        select(task.id)
       }}>
       View task
       <ArrowRight />
      </button>
     )}
    </div>
   </header>
   <div className="row rv-tabs">
    {tabs.map(name => {
     const Icon = tabIcons[name]
     return (
      <button key={name} onClick={() => setTab(name)} aria-pressed={name === tab}>
       <Icon />
       {name}
       {name === 'Checks' && (r.checkStatus || r.reviewStatus) && (
        <i className="signal" style={{color: 'var(--' + tone(r.reviewStatus || r.checkStatus) + ')'}} />
       )}
      </button>
     )
    })}
   </div>
   <div className="rv-content stack" ref={scroll}>
    {!!r.conflicts?.length && <p className="rv-warning">Merge conflicts in {r.conflicts.join(', ')}. The builder worktree is retained.</p>}
    {r.warning && <p className="rv-warning">{r.warning}</p>}
    {r.approvals?.length > 0 && (
     <button
      onClick={() => {
       close()
       setView('attention')
      }}>
      Review permission requests
      <ArrowRight />
     </button>
    )}
    {tab === 'Pictures' && <Pictures run={r} />}
    {tab === 'Overview' && <RunOverview r={r} task={task} close={close} />}
    {onDiff && (
     <Patch
      close={close}
      patch={matching ? info.patch : ''}
      loading={loading}
      refresh={() => setRefresh(n => n + 1)}
      comment={canMessage ? comment : undefined}
     />
    )}
    {tab === 'Checks' && <Checks r={r} />}
    {tab === 'Activity' && <Trace id={r.id} />}
   </div>
   {(canMessage || enabled || r.live || r.merge || over) && (
    <footer className="stack">
     {over && <small>This attempt was not chosen. You can read it here, but it cannot be continued or merged.</small>}
     {canMessage && (
      <form
       className="stack"
       onSubmit={e => {
        e.preventDefault()
        if (text.trim()) void action(canSteer ? 'steer' : 'resume')
       }}>
       {line && (
        <div className="row rv-anchor">
         <code>{line}</code>
         <button type="button" className="ghost icon" title="Remove line reference" onClick={() => setLine('')}>
          <X />
         </button>
        </div>
       )}
       <div className="row">
        <textarea
         ref={composer}
         rows={2}
         placeholder={line ? 'Describe the change you want…' : canSteer ? 'Guide this agent while it works…' : 'Describe what the agent should do next…'}
         aria-label="Guidance for this run"
         value={text}
         onChange={e => setText(e.target.value)}
         maxLength={11999 - line.length}
         required
        />
        <button disabled={busy || !text.trim() || text.length + line.length >= 12000}>
         <Send />
         {canSteer ? 'Send guidance' : 'Resume'}
        </button>
       </div>
      </form>
     )}
     {r.live && (
      <div className="row spread">
       <small>{r.stop || (r.backend === 'cli' || r.backend === 'claude' ? 'Live guidance requires the Codex app server.' : r.phase)}</small>
       <button className="danger" disabled={busy || !!r.stop} onClick={() => action('stop')}>
        <Square />
        Stop run
       </button>
      </div>
     )}
     {enabled && (
      <div className="row rv-wrap">
       {contest ? (
        <button
         onClick={() => {
          close()
          openContest(contest.id)
         }}>
         <Columns3 />
         Compare attempts
        </button>
       ) : (
        <button className="danger" disabled={busy} onClick={() => action('decline')}>
         <X />
         Decline
        </button>
       )}
       <span className="space" />
       <button disabled={busy} onClick={() => action('retryMerge')}>
        <RefreshCw />
        {r.mode === 'manual' ? 'Refresh candidate' : 'Retry integration'}
       </button>
       {ready &&
        (onDiff ? (
         contest ? (
          <ChooseAttempt
           id={contest.id}
           attempt={r.contest}
           candidate={r.candidate}
           primary
           disabled={busy || !shownWhole}
           done={() => {
            close()
            openContest('')
           }}
          />
         ) : (
          <button className="primary" disabled={busy || !shownWhole} onClick={() => action('approve')}>
           <Check />
           Approve and merge
          </button>
         )
        ) : (
         <button className="primary" onClick={() => setTab('Changes')}>
          <FileDiff />
          Review diff
         </button>
        ))}
      </div>
     )}
     {r.merge && (
      <div className="row spread rv-wrap">
       <small>Rollback creates a new change for approval.</small>
       <button disabled={busy} onClick={() => action('rollback')}>
        <RotateCcw />
        Prepare rollback
       </button>
      </div>
     )}
    </footer>
   )}
  </article>
 )
}

// The run record of an evidence reply, read only from an object that has one.
const replyRun = (reply: unknown) => (reply && typeof reply === 'object' && 'run' in reply ? reply.run : undefined)

export function RunDetail({id, close}: {id: string; close: () => void}) {
 const {b, send} = useOrbit()
 const [saved, save] = useState<any>()
 const live = b.runs.find((r: any) => r.id === id)
 // Only the run leaving or rejoining the board reloads the saved copy, not each board update.
 const present = !!live
 const api = useRef(send)
 api.current = send
 useEffect(() => {
  let cancelled = false
  if (!present)
   api.current('evidence', {id}).then((data: unknown) => {
    if (!cancelled) save(replyRun(data) || null)
   })
  return () => {
   cancelled = true
  }
 }, [id, present])
 const run = live || saved
 return run ? (
  <Detail key={id} summary={run} close={close} />
 ) : (
  <div className="rv-empty stack">
   <p>{saved === null ? 'Run unavailable.' : 'Waiting for run details…'}</p>
   <button onClick={close}>Close</button>
  </div>
 )
}
