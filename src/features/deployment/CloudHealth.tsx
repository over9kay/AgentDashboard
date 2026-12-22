import {useCallback, useEffect, useRef, useState} from 'react'
import {Activity, Cloud, Settings2, ShieldCheck} from 'lucide-react'
import './cloudHealth.css'
import {monitorRequest} from '../../../integrations/remote/desktop'

type Probe = {path: string; expect: string; status: number; enabled: boolean; autoRollback: boolean; revision: number}
type Sample = {at: number; ok: boolean; ms: number; code: number}
type Project = Probe & {
 worker: string
 label: string
 private: boolean
 version: string
 state: string
 checkedAt: number
 error?: string
 samples: Sample[]
 incidents: {at: number; kind: string; message: string}[]
}
// One bar of the latency chart: the samples recorded in a time window, identified by its start.
type Bucket = {from: number; samples: Sample[]}
const time = (at: number) => new Date(at).toLocaleString(undefined, {month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', second: '2-digit'})
const settings = (s: Project): Probe => ({
 path: s.path,
 expect: s.expect,
 status: s.status,
 enabled: s.enabled,
 autoRollback: s.autoRollback,
 revision: s.revision
})

function History({samples, now}: {samples: Sample[]; now: number}) {
 const [hours, setHours] = useState(1)
 const step = hours * 60000,
  start = now - step * 60
 const buckets = Array.from({length: 60}, (_, i): Bucket => ({from: start + i * step, samples: []}))
 for (const s of samples) if (s.at >= start && s.at <= now) buckets[Math.min(59, Math.floor((s.at - start) / step))].samples.push(s)
 const values = buckets.flatMap(b => b.samples)
 const avg = (b: Sample[]) => (b.length ? Math.round(b.reduce((sum, s) => sum + s.ms, 0) / b.length) : 0)
 const peak = Math.max(1, ...buckets.map(b => avg(b.samples)))
 const ok = values.filter(s => s.ok).length
 return (
  <div className="watch-history">
   <div className="row spread">
    <div className="row">
     <strong>{values.length ? ((ok * 100) / values.length).toFixed(2) + '%' : '—'}</strong> checks passed
     <span>·</span>
     <strong>{values.length ? avg(values) + ' ms' : '—'}</strong> mean latency
    </div>
    <div className="row">
     {[1, 6, 24].map(h => (
      <button type="button" className={h === hours ? 'watch-on' : 'ghost'} key={h} aria-pressed={hours === h} onClick={() => setHours(h)}>
       {h}h
      </button>
     ))}
    </div>
   </div>
   <div className="watch-bars" role="img" aria-label={ok + ' of ' + values.length + ' checks passed in the last ' + hours + ' hours'}>
    {buckets.map(({from, samples: b}) => (
     <div
      key={from}
      className={!b.length ? '' : b.some(s => !s.ok) ? 'failed' : 'passed'}
      title={time(from) + ' · ' + (b.length ? b.filter(s => !s.ok).length + ' failed of ' + b.length + ' · ' + avg(b) + ' ms' : 'No checks')}>
      {b.length > 0 && <i style={{height: Math.max(4, (avg(b) / peak) * 85) + '%'}} />}
     </div>
    ))}
   </div>
   <div className="row spread">
    <small>{hours}h ago</small>
    <small>
     {values.length} probes · {values.length - ok} failed · gray indicates no data
    </small>
    <small>Now</small>
   </div>
  </div>
 )
}

function Monitor({project: s, now, reload}: {project: Project; now: number; reload: () => Promise<void>}) {
 const [draft, edit] = useState<Probe>(),
  [busy, setBusy] = useState(false),
  [note, setNote] = useState('')
 const stale = s.enabled && s.checkedAt && now - s.checkedAt > 180000
 async function submit(action: 'configure' | 'check') {
  if (action === 'configure') {
   if (!draft) return
   if (
    draft.autoRollback &&
    draft.enabled &&
    (!s.autoRollback || s.expect !== draft.expect || s.path !== draft.path || s.status !== draft.status) &&
    !confirm('Allow Cloudflare to restore a healthy Worker version after three failures on a new release? Stored data stays unchanged.')
   )
    return
  }
  setBusy(true)
  setNote('')
  try {
   const r = await monitorRequest('', {
    method: 'POST',
    headers: {'Content-Type': 'application/json'},
    body: JSON.stringify({action, worker: s.worker, ...(action === 'configure' ? draft : {})}),
    signal: AbortSignal.timeout(30000)
   })
   if (!r.ok || !(await r.json()).ok) throw Error()
   if (action === 'configure') edit(undefined)
   await reload()
   setNote(action === 'configure' ? 'Cloud settings saved.' : 'Check complete.')
  } catch {
   setNote('Change unconfirmed. Check the latest settings and retry.')
  } finally {
   setBusy(false)
  }
 }
 return (
  <section className="watch-card stack panel">
   <div className="row spread">
    <h2 className="row">
     <Cloud /> {s.label}{' '}
     <span className={stale ? 'gold' : s.state === 'healthy' ? 'green' : s.state === 'down' ? 'red' : 'muted'}>{stale ? 'Checks delayed' : s.state}</span>
    </h2>
    <div className="row">
     <button disabled={busy || !s.enabled} onClick={() => submit('check')}>
      <Activity />
      Check now
     </button>
     <button
      disabled={busy}
      aria-expanded={!!draft}
      onClick={() => {
       edit(draft ? undefined : settings(s))
       setNote('')
      }}>
      <Settings2 />
      Probe settings
     </button>
    </div>
   </div>
   <div className="row spread">
    <small>
     {s.private ? 'Private · ' : ''}
     {s.worker}
     {s.path} · HTTP {s.status} · {s.version ? s.version.slice(0, 8) : 'Version pending'}
    </small>
    <small className="row">
     <ShieldCheck />
     Automatic rollback {s.autoRollback ? 'on' : 'off'}
    </small>
   </div>
   {s.error && <p className="gold">{s.error}</p>}
   {draft && (
    <form
     className="stack watch-form"
     onSubmit={e => {
      e.preventDefault()
      void submit('configure')
     }}>
     <label className="row">
      <input type="checkbox" checked={draft.enabled} onChange={e => edit({...draft, enabled: e.target.checked})} />
      Monitor from Cloudflare while the PC is offline
     </label>
     <div className="watch-fields">
      <label>
       Read-only path
       <input required maxLength={128} value={draft.path} onChange={e => edit({...draft, path: e.target.value})} />
      </label>
      <label>
       HTTP status
       <input required min={200} max={299} type="number" value={draft.status || ''} onChange={e => edit({...draft, status: Number(e.target.value)})} />
      </label>
      <label>
       Expected text (optional)
       <input maxLength={100} value={draft.expect} onChange={e => edit({...draft, expect: e.target.value})} />
      </label>
     </div>
     <label className="row">
      <input
       type="checkbox"
       disabled={!draft.enabled}
       checked={draft.enabled && draft.autoRollback}
       onChange={e => edit({...draft, autoRollback: e.target.checked})}
      />
      Automatically restore the last healthy version
     </label>
     <small>
      Only a new, verified orbit-deploy release is eligible. Three server errors or missing text checks trigger a restore. Network errors and redirects leave
      the deployment untouched. Probe changes start a fresh history.
     </small>
     {draft.revision !== s.revision && <p className="gold">Settings changed elsewhere. Reopen this form for current values.</p>}
     <div className="row">
      <button className="primary" disabled={busy || draft.revision !== s.revision}>
       Save settings
      </button>
      <button type="button" onClick={() => edit(undefined)}>
       Cancel
      </button>
     </div>
    </form>
   )}
   {note && <p role="status">{note}</p>}
   <History samples={s.samples} now={now} />
   <div className="row spread">
    <h3>Incident history</h3>
    <small>{s.checkedAt ? 'Last probe · ' + time(s.checkedAt) : 'No checks yet'}</small>
   </div>
   {!s.incidents.length ? (
    <small>No incidents recorded</small>
   ) : (
    <div className="watch-events">
     {s.incidents.map(e => (
      <div key={e.at + ':' + e.kind + ':' + e.message}>
       <small>{time(e.at)}</small>
       <b className={['recovery', 'restored'].includes(e.kind) ? 'green' : 'gold'}>{e.kind}</b>
       <span>{e.message}</span>
      </div>
     ))}
    </div>
   )}
  </section>
 )
}

export default function CloudHealth({worker, standalone = false}: {worker?: string; standalone?: boolean}) {
 const [data, setData] = useState<{now: number; projects: Project[]}>(),
  [error, warn] = useState(false)
 const seq = useRef(0)
 // Only the newest request may update the view. A new Worker or unmount discards older responses.
 const reload = useCallback(async () => {
  const n = ++seq.current
  try {
   const response = await monitorRequest(worker ? '?worker=' + encodeURIComponent(worker) : '', {cache: 'no-store', signal: AbortSignal.timeout(10000)})
   const result = await response.json()
   if (!response.ok || !Array.isArray(result.projects)) throw Error()
   if (n === seq.current) {
    setData(result)
    warn(false)
   }
  } catch {
   if (n === seq.current) warn(true)
  }
 }, [worker])
 useEffect(() => {
  void reload()
  const poll = setInterval(() => {
   if (!document.hidden) void reload()
  }, 20000)
  return () => {
   ++seq.current
   clearInterval(poll)
  }
 }, [reload])
 const projects = data?.projects.filter(p => standalone || p.worker === worker) ?? []
 return (
  <div className="watch stack">
   <div className="row spread">
    <h2>Cloud monitoring</h2>
    <small>Cloudflare · independent of this PC</small>
   </div>
   {error ? (
    <p role="alert" className="gold">
     Cloud data unavailable. Displayed checks may be out of date.
    </p>
   ) : !data ? (
    <p>Loading checks…</p>
   ) : (
    !projects.length && <p>Monitoring is not connected. Reconnect this Worker or check its private binding.</p>
   )}
   {data && projects.map(p => <Monitor project={p} now={data.now} key={p.worker} reload={reload} />)}
  </div>
 )
}
