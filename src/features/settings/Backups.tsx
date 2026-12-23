import {useEffect, useLayoutEffect, useRef, useState} from 'react'
import {
 ArchiveRestore,
 Bell,
 Cloud,
 Database,
 HardDrive,
 History,
 LoaderCircle,
 LockKeyhole,
 Monitor,
 RefreshCw,
 Search,
 ShieldAlert,
 ShieldCheck,
 X
} from 'lucide-react'
import {useOrbit} from '../../app/client'
import {studio} from '../../../integrations/remote/studio'
import './backups.css'

type Copy = 'local' | 'cloud'
type Point = {id: string; at: string; bytes: number; local: boolean; cloud: boolean}
type Status = {
 ok: boolean
 automatic: boolean
 busy: boolean
 stale: boolean
 attempt?: string
 scheduledAt?: string
 failedAt?: string
 warning?: string
 local?: {at: string}
 cloud?: {at: string}
}
type Inventory = {available: boolean; status: Status; items: Point[]; warnings: string[]}
type Preview = {
 token: string
 created: string
 projects: string[]
 source: 'Local' | 'Cloudflare'
 counts: {projects: number; tasks: number; archivedTasks: number; runs: number; archivedChats: number; messages: number; events: number}
}
// A preview the engine verified, or the reason it could not. Failed backup requests resolve to {error}.
type Verified = Preview & {error?: undefined}
type PreviewReply = Verified | {token?: undefined; error?: string} | null

const date = new Intl.DateTimeFormat(undefined, {month: 'short', day: 'numeric', year: 'numeric'})
const clock = new Intl.DateTimeFormat(undefined, {hour: '2-digit', minute: '2-digit', second: '2-digit'})
const when = (at: string) => date.format(new Date(at)) + ' · ' + clock.format(new Date(at))
function size(bytes: number) {
 const units = ['B', 'KB', 'MB', 'GB']
 let n = 0
 while (bytes >= 1000 && n < units.length - 1) {
  bytes /= 1000
  n++
 }
 return bytes.toLocaleString(undefined, {maximumFractionDigits: n ? 2 : 0}) + ' ' + units[n]
}

const alertKey = 'nexus.backupAlerts'
function alertsEnabled() {
 try {
  return window.Notification?.permission === 'granted' && localStorage.getItem(alertKey) === 'yes'
 } catch {
  return false
 }
}
function BackupAlerts() {
 const [enabled, setEnabled] = useState(alertsEnabled)
 const [error, warn] = useState('')
 const [busy, asking] = useState(false)
 async function toggle() {
  asking(true)
  warn('')
  try {
   if (!enabled && (!window.Notification || (await Notification.requestPermission()) !== 'granted')) {
    warn('Allow notifications in your browser. If Studio blocks the prompt, open the local dashboard directly.')
    return
   }
   localStorage.setItem(alertKey, enabled ? 'no' : 'yes')
   setEnabled(!enabled)
  } catch {
   warn('Check browser notification and site storage permissions.')
  } finally {
   asking(false)
  }
 }
 return (
  <div className="bk-alerts">
   <button type="button" role="switch" aria-label="Browser alerts for failed backups" aria-checked={enabled} disabled={busy} onClick={toggle}>
    <Bell />
    Browser alerts
    <span />
    {enabled ? 'On' : 'Off'}
   </button>
   {error && (
    <small role="alert" className="gold">
     {error}
    </small>
   )}
  </div>
 )
}

function Destination({data, copy}: {data: Inventory; copy: Copy}) {
 const stamp = data.status[copy]?.at
 const points = data.items.filter(item => item[copy])
 const local = copy === 'local'
 const label = local ? 'Local disk' : 'Cloudflare'
 return (
  <section className={'bk-destination ' + copy}>
   <h3 className="row">
    {local ? <HardDrive /> : <Cloud />}
    {label}
   </h3>
   <div className="bk-total">
    <strong>{points.length.toLocaleString()}</strong> {points.length === 1 ? 'backup' : 'backups'}
   </div>
   <small>Last verified</small>
   {stamp ? <time dateTime={stamp}>{when(stamp)}</time> : <small>Not yet confirmed</small>}
  </section>
 )
}

function Summary({data}: {data: Inventory}) {
 const {status: s, warnings = []} = data
 const healthy = s.ok && !s.stale && !warnings.length
 const title = s.busy
  ? 'Backup in progress'
  : s.stale
    ? 'Backup overdue'
    : s.failedAt
      ? 'Automatic backup failed'
      : !s.attempt
        ? 'Awaiting first backup'
        : healthy
          ? 'Backups up to date'
          : 'Backup needs attention'
 const messages = [...new Set([s.warning, ...warnings].filter(Boolean))]
 return (
  <section aria-label="Backup status" className="panel bk-summary">
   <div className="bk-locations">
    <div className="bk-overview">
     <h2 className={'row ' + (s.busy || healthy ? 'green' : 'gold')} role="status">
      {s.busy ? <LoaderCircle className="spinning" /> : healthy ? <ShieldCheck /> : <ShieldAlert />}
      {title}
     </h2>
     <p>Every 30 minutes while this PC is awake and signed in.</p>
     <small>Last automatic success</small>
     {s.scheduledAt ? (
      <time dateTime={s.scheduledAt}>{when(s.scheduledAt)}</time>
     ) : (
      <div>
       <small>No successful run recorded</small>
      </div>
     )}
    </div>
    <Destination data={data} copy="local" />
    <Destination data={data} copy="cloud" />
   </div>
   {s.failedAt && <small className="gold">Failed attempt · {when(s.failedAt)}</small>}
   {messages.length > 0 && (
    <div className="bk-warning gold" role="alert">
     {messages.map(message => (
      <div key={message}>{message}</div>
     ))}
    </div>
   )}
   {!studio && (
    <div className="bk-alert-row">
     <div>
      <h3>Failure notifications</h3>
      <small>Windows alerts are automatic. Browser alerts also work while Nexus is open.</small>
     </div>
     <BackupAlerts />
    </div>
   )}
  </section>
 )
}

function Restore({point, close}: {point: Point; close: () => void}) {
 const {online, send} = useOrbit()
 const dialog = useRef<HTMLDialogElement>(null)
 const [preview, setPreview] = useState<Preview>()
 const [error, warn] = useState('')
 const [confirmation, type] = useState('')
 const [busy, setBusy] = useState(false)
 const [slow, waiting] = useState(false)
 const [pid, restart] = useState<number>()
 // The newest request helper, read when the preview starts, so engine updates never reopen the dialog.
 const latest = useRef(send)
 useLayoutEffect(() => {
  latest.current = send
 })
 useEffect(() => {
  let active = true
  const el = dialog.current
  if (!el) return
  el.showModal()
  latest.current('backup', {action: 'preview', id: point.id}).then((result: PreviewReply) => {
   if (!active) return
   // A verified preview has a token. The counts check also narrows the reply when strict null checks are off.
   if (result?.token && 'counts' in result) setPreview(result)
   else warn(result?.error || 'This copy could not be verified. Close this window and refresh the list.')
  })
  return () => {
   active = false
   el.close()
  }
 }, [point.id])
 useEffect(() => {
  if (!preview || busy) return
  const timer = setTimeout(() => warn('Preview expired. Close this window and select the backup again.'), 300000)
  return () => clearTimeout(timer)
 }, [preview, busy])
 useEffect(() => {
  if (pid == null) return
  let stopped = false,
   timer: ReturnType<typeof setTimeout>
  const timeout = setTimeout(() => waiting(true), 45000)
  async function check() {
   try {
    const response = await fetch('/health', {cache: 'no-store', signal: AbortSignal.timeout(3000)})
    const server = await response.json()
    if (!stopped && response.ok && Number.isInteger(server.pid) && server.pid !== pid) {
     location.reload()
     return
    }
   } catch {
    /* A temporary disconnect is expected during engine restart. */
   }
   if (!stopped) timer = setTimeout(check, 1500)
  }
  void check()
  return () => {
   stopped = true
   clearTimeout(timer)
   clearTimeout(timeout)
  }
 }, [pid])
 const ready = !!preview && !error && online && !busy && confirmation === 'RESTORE'
 async function apply() {
  if (!ready) return
  setBusy(true)
  const result = await send('backup', {action: 'restore', id: point.id, token: preview.token, confirm: confirmation})
  if (result?.restarting) {
   restart(result.pid)
   return
  }
  warn(result?.error || 'The restore was not confirmed. Check the workspace and refresh before trying again.')
  setBusy(false)
 }
 return (
  <dialog className="orbit-modal bk-dialog" ref={dialog} onCancel={e => (busy ? e.preventDefault() : close())} aria-labelledby="bk-dialog-title">
   <div className="stack">
    <div className="row spread">
     <h2 id="bk-dialog-title" className="row">
      <ArchiveRestore className="gold" />
      Restore all projects?
     </h2>
     {!busy && (
      <button type="button" aria-label="Close preview" className="icon" onClick={close}>
       <X />
      </button>
     )}
    </div>
    <div className="bk-source">
     <time dateTime={preview?.created || point.at}>{when(preview?.created || point.at)}</time>
     <small>
      {preview && preview.source + ' · '}
      {size(point.bytes)}
     </small>
    </div>
    {error ? (
     <p role="alert" className="gold">
      {error}
     </p>
    ) : busy ? (
     <div role="status" className="stack">
      <p className="row">
       <LoaderCircle className="spinning" />
       {pid ? 'Nexus is restarting. This page will reload.' : 'Saving a safety backup and preparing the restore…'}
      </p>
      {slow && (
       <>
        <small>Still waiting for the engine. Check that Nexus is running before reloading.</small>
        <button type="button" onClick={() => location.reload()}>
         Reload Nexus
        </button>
       </>
      )}
     </div>
    ) : !preview ? (
     <p className="row" role="status">
      <LoaderCircle className="spinning" />
      Verifying this backup…
     </p>
    ) : (
     <>
      <div className="bk-counts">
       {[
        ['Projects', preview.counts.projects],
        ['Tasks', preview.counts.tasks],
        ['Runs', preview.counts.runs],
        ['Messages', preview.counts.messages]
       ].map(([label, n]) => (
        <div key={label}>
         <strong>{n.toLocaleString()}</strong>
         <small>{label}</small>
        </div>
       ))}
      </div>
      <details>
       <summary>Projects and archived data</summary>
       <p>{preview.projects.join(' · ')}</p>
       <small>
        {preview.counts.archivedTasks} archived tasks · {preview.counts.archivedChats} archived chats · {preview.counts.events.toLocaleString()} events
       </small>
      </details>
      <p className="bk-warning gold">
       Restoring replaces the Nexus database for all projects, including tasks, chats and settings. Newer changes will only be in the safety backup.
      </p>
      <p>
       Nexus must save a safety backup to both locations before it can restore and restart. Queues, approvals and assistant access are cleared. Review automatic
       publishing settings afterward. Project files and Git history stay unchanged.
      </p>
      <label>
       Type <strong>RESTORE</strong> to confirm
       <input value={confirmation} autoComplete="off" autoCorrect="off" spellCheck={false} onChange={e => type(e.target.value)} />
      </label>
      <small>{online ? 'This preview expires after five minutes.' : 'The engine is disconnected.'}</small>
     </>
    )}
    {!busy && (
     <div className="row end">
      <button type="button" onClick={close}>
       Cancel
      </button>
      {!error && preview && (
       <button type="button" className="danger" disabled={!ready} onClick={apply}>
        <ArchiveRestore />
        Restore workspace
       </button>
      )}
     </div>
    )}
   </div>
  </dialog>
 )
}

function HistoryList({items, disabled, choose}: {items: Point[]; disabled: boolean; choose: (point: Point) => void}) {
 const [query, search] = useState('')
 const [filter, select] = useState('all')
 const needle = query.trim().toLocaleLowerCase()
 const matches = items
  .filter(item => {
   if ((filter === 'local' && !item.local) || (filter === 'cloud' && !item.cloud) || (filter === 'both' && !(item.local && item.cloud))) return false
   if (!needle) return true
   const d = new Date(item.at)
   const day = [d.getFullYear(), String(d.getMonth() + 1).padStart(2, '0'), String(d.getDate()).padStart(2, '0')].join('-')
   return [when(item.at), d.toLocaleString(), day].join(' ').toLocaleLowerCase().includes(needle)
  })
  .sort((a, b) => Date.parse(b.at) - Date.parse(a.at))
 return (
  <section className="panel bk-history" aria-labelledby="bk-history-title">
   <div className="bk-tools">
    <h2 className="row" id="bk-history-title">
     <History />
     Restore points <span className="mono">{matches.length}</span>
    </h2>
    <div className="bk-search">
     <Search />
     <input type="search" aria-label="Search backups by date or time" placeholder="Search date or time" value={query} onChange={e => search(e.target.value)} />
    </div>
    <select aria-label="Backup location" value={filter} onChange={e => select(e.target.value)}>
     <option value="all">All locations</option>
     <option value="both">Both locations</option>
     <option value="local">Local disk</option>
     <option value="cloud">Cloudflare</option>
    </select>
   </div>
   {matches.length > 0 ? (
    <ol className="bk-points">
     {matches.map(item => (
      <li key={item.id}>
       <time dateTime={item.at} title={new Date(item.at).toString()}>
        <b>{date.format(new Date(item.at))}</b>
        {clock.format(new Date(item.at))}
       </time>
       <div className="bk-copies">
        {item.local && (
         <span className="local">
          <HardDrive />
          Local disk
         </span>
        )}
        {item.cloud && (
         <span className="cloud">
          <Cloud />
          Cloudflare
         </span>
        )}
       </div>
       <span className="mono muted">{size(item.bytes)}</span>
       {!studio && (
        <button type="button" disabled={disabled} title={'Preview ' + when(item.at)} onClick={() => choose(item)}>
         <ArchiveRestore />
         Restore
        </button>
       )}
      </li>
     ))}
    </ol>
   ) : (
    <div className="empty">
     <p>{items.length ? 'No backups match your filters.' : 'No restore points found.'}</p>
     {items.length > 0 && (
      <button
       type="button"
       className="ghost"
       onClick={() => {
        search('')
        select('all')
       }}>
       Clear filters
      </button>
     )}
    </div>
   )}
  </section>
 )
}

export function Backups() {
 const {db, online, send, notify} = useOrbit()
 const [inventory, update] = useState<Inventory>()
 const [operation, work] = useState('')
 const [error, warn] = useState('')
 const [selected, choose] = useState<Point>()
 const generation = useRef(0)
 const data: Inventory = studio ? db.backups : inventory
 const signal: Status = db.backupStatus
 const locked = !online || !!operation || !!selected
 const busy = locked || !!(signal ?? data?.status)?.busy
 async function load(create = false) {
  if (studio || !online) return
  const current = ++generation.current
  work(create ? 'create' : 'list')
  warn('')
  let issue = ''
  if (create) {
   const result = await send('backup', {action: 'create'})
   if (result?.ok) notify('Backup created and verified.')
   else issue = result?.error || 'Backup not confirmed. Check the latest status before trying again.'
  }
  const result = await send('backup', {action: 'list'})
  if (current !== generation.current) return
  if (result && !result.error) update(result)
  else issue ||= result?.error || 'The backup list could not be refreshed. Try again.'
  warn(issue)
  work('')
 }
 // The newest loader, restore point and operation, read when a refresh is due, so closing a dialog or
 // finishing an operation never refreshes the list on its own.
 const latest = useRef({load, selected, operation})
 useLayoutEffect(() => {
  latest.current = {load, selected, operation}
 })
 // Reconnecting, a new attempt, a failure, a staleness change or a scheduled success refreshes the list.
 // The last status handled is remembered, so each one refreshes it at most once.
 const handled = useRef<string | null>(null)
 useEffect(() => {
  const revision = JSON.stringify([online, signal?.attempt, signal?.failedAt, signal?.stale, signal?.scheduledAt])
  if (handled.current === revision) return
  handled.current = revision
  const {load, selected, operation} = latest.current
  if (!studio && online && !selected && !operation) void load()
 }, [online, signal?.attempt, signal?.failedAt, signal?.stale, signal?.scheduledAt])
 const available = !!data?.available
 return (
  <div className="bk-view">
   <div className="heading bk-head">
    <div>
     <span className="eyebrow">All projects / Nexus</span>
     <h1>Backups</h1>
     <p>Encrypted copies of your Nexus database, including tasks, chats and settings.</p>
    </div>
    {!studio && (
     <div className="row">
      <button type="button" disabled={locked} onClick={() => load()}>
       <RefreshCw className={operation === 'list' ? 'spinning' : ''} />
       Refresh
      </button>
      <button type="button" className="primary" disabled={!available || busy} onClick={() => load(true)}>
       {operation === 'create' ? (
        <>
         <LoaderCircle className="spinning" />
         Backing up…
        </>
       ) : (
        <>
         <Database />
         Back up now
        </>
       )}
      </button>
     </div>
    )}
   </div>
   <div className="stack">
    {studio && (
     <div className="panel bk-remote">
      <Monitor />
      <div>
       <h2>Manage backups on This PC</h2>
       <p>On the paired computer, choose This PC to create or restore a backup. Remote access is read-only here.</p>
      </div>
     </div>
    )}
    {error && (
     <div role="alert" className="gold bk-warning">
      {error}
     </div>
    )}
    {!online && (
     <p role="status" className="gold">
      Waiting for Nexus to reconnect…
     </p>
    )}
    {!data && operation === 'list' && (
     <p role="status" className="row">
      <LoaderCircle className="spinning" />
      Checking backup locations…
     </p>
    )}
    {data && !available && (
     <div className="panel stack">
      <h2>Backup service unavailable</h2>
      <p>{data.status?.warning || 'Check the backup installation on the paired PC, then refresh.'}</p>
     </div>
    )}
    {available && (
     <>
      <Summary data={signal ? {...data, status: signal} : data} />
      <HistoryList items={data.items} disabled={busy} choose={choose} />
      <details className="bk-help">
       <summary>
        <LockKeyhole />
        What is backed up?
       </summary>
       <p>
        Each restore point covers all Nexus projects, including archived tasks, chats, runs and team settings. A restore leaves project files and Git history
        untouched. Keep uncommitted changes safe separately.
       </p>
       <p>Store your recovery key and cloud configuration in a secure place outside this PC. You need them to recover on a replacement computer.</p>
      </details>
     </>
    )}
   </div>
   {selected && !studio && (
    <Restore
     point={selected}
     close={() => {
      choose(undefined)
      void load()
     }}
    />
   )}
  </div>
 )
}
