import {useEffect, useState} from 'react'
import {Activity, ArrowRight, Bot, ChevronRight, Clock3, ListChecks} from 'lucide-react'
import {Heading, effortName, issues, modelName, useOrbit} from '../../app/client'
import {ChangedFiles, runFiles, titleOf} from '../review/Review'
import {studio} from '../../../integrations/remote/studio'
import './activeRuns.css'

function elapsed(start: number, now: number) {
 if (!start) return '—'
 const seconds = Math.max(0, Math.floor((now - start) / 1000))
 const hours = Math.floor(seconds / 3600)
 const minutes = Math.floor(seconds / 60) % 60
 return (hours ? hours + 'h ' : '') + minutes + 'm ' + (seconds % 60) + 's'
}

// Engine fields this view reads. Runs arrive as JSON from the engine on This PC or from Studio Remote.
type Recovery = {id: string; label: string; automatic?: boolean}
type PlanItem = {status: string; step?: string; text?: string}
type ActiveRun = {
 id: string
 role?: string
 profile?: string
 status: string
 model: string
 live?: boolean
 parentRun?: string
 conversationTurn?: boolean
 actual?: {model?: string; effort?: string} | null
}

const failureKinds: Record<string, string> = {
 stall: 'Stalled',
 provider: 'Provider',
 permission: 'Permission',
 verification: 'Verification',
 interrupted: 'Interrupted',
 unknown: 'Unclassified'
}

// The recorded model and effort, preferring what the provider reported over the request.
function RunModel({r}: {r: any}) {
 const a = r.actual && typeof r.actual === 'object' ? r.actual : null
 const model = a?.model || r.model,
  effort = a?.effort || r.effort
 const source = !a
  ? ''
  : a.modelSource === 'provider' && a.effortSource === 'provider'
    ? 'Reported by provider'
    : a.modelSource === 'provider'
      ? 'Model reported · effort as requested'
      : 'As requested'
 return (
  <div className="stack">
   <span>{modelName(model) || (r.role === 'Verification' ? 'Configured check' : 'Model unavailable')}</span>
   {effort && <small>{effortName(r.model, effort)} effort</small>}
   {source && <small className="active-source">{source}</small>}
  </div>
 )
}

// Failure kind, safe summary and recovery options. Only options with an existing action are buttons:
// inspect opens the run, resume opens the run's existing Resume form when that form is available.
// A finished run has no pending approval to act on, so request-approval stays text.
function FailureNote({r}: {r: any}) {
 const {b, inspectRun, openRun} = useOrbit()
 const f = r.failure
 if (!f || typeof f !== 'object') return null
 const kind = Object.hasOwn(failureKinds, f.kind) ? f.kind : 'unknown'
 const recovery: Recovery[] = Array.isArray(f.recovery) ? f.recovery.filter((x: Partial<Recovery> | null) => x && typeof x.label === 'string') : []
 // Mirrors the run view's resume conditions so the button never promises a missing form.
 const resumable = !studio && !r.live && !r.parentRun && !r.merge && !r.cleaned && r.role !== 'Coordinator' && b.tasks.some((t: any) => t.id === r.task)
 return (
  <div className="active-failure stack">
   <span className="row">
    <span className={'failure-chip ' + kind}>{failureKinds[kind]}</span>
    {typeof f.summary === 'string' && <span>{f.summary}</span>}
   </span>
   {recovery.length > 0 && (
    <div className="row active-recovery" aria-label="Recovery options">
     {recovery.map(x =>
      x.id === 'inspect' ? (
       <button key={x.id} onClick={() => inspectRun(r)}>
        {x.label}
       </button>
      ) : x.id === 'resume' && resumable ? (
       <button key={x.id} onClick={() => openRun(r.id)}>
        {x.label}
       </button>
      ) : (
       <small key={x.id}>
        {x.label}
        {x.automatic ? ' · automatic' : ''}
       </small>
      )
     )}
    </div>
   )}
  </div>
 )
}

function LiveRuns({runs}: {runs: any[]}) {
 const {b, online, openRun, setView} = useOrbit()
 const [now, setNow] = useState(Date.now)
 useEffect(() => {
  if (!online) return
  const tick = setInterval(() => setNow(Date.now()), 1000)
  return () => clearInterval(tick)
 }, [online])
 return (
  <div className="active-list">
   {runs.map(r => {
    const name = r.profile || r.role
    const title = titleOf(b, r)
    const pending = studio ? r.approvalCount : r.approvals?.length
    const stopping = !studio && !!r.stop
    const status = stopping ? 'Stopping' : pending ? 'Permission requested' : r.status
    const files = runFiles(r)
    const step = studio ? null : r.plan?.find((item: PlanItem) => ['inProgress', 'in_progress'].includes(item.status))
    const work = studio ? '' : step?.step || step?.text || r.action
    return (
     <article className="active-run" key={r.id}>
      <div className="stack">
       <div className="row active-agent">
        <Bot />
        {name}
        {name !== r.role && <small>{r.role}</small>}
       </div>
       <h2>{title}</h2>
      </div>
      <div className="stack">
       <span className={'row ' + (pending || stopping ? 'gold' : 'green')}>
        <i className="signal" />
        {status}
       </span>
       {r.phase && r.phase !== status && <span>{r.phase}</span>}
       {!!pending &&
        (studio ? (
         <small>Review on the PC</small>
        ) : (
         <button onClick={() => setView('attention')}>
          Review permission
          <ArrowRight />
         </button>
        ))}
      </div>
      <RunModel r={r} />
      <div className="stack">
       <span className="row mono" role="timer" aria-label="Elapsed time">
        <Clock3 />
        {elapsed(r.time, now)}
       </span>
       {r.tokens != null && <small>{r.tokens.toLocaleString()} tokens</small>}
      </div>
      <button className="active-open" aria-label={'Open run for ' + name + ' · ' + title} onClick={() => openRun(r.id)}>
       Open run
       <ChevronRight />
      </button>
      {(work || files.length > 0) && (
       <div className="active-work stack">
        {work && <p>{work}</p>}
        <ChangedFiles files={files} />
       </div>
      )}
      {r.failure && (
       <div className="active-work stack">
        <small>Previous attempt</small>
        <FailureNote r={r} />
       </div>
      )}
     </article>
    )
   })}
  </div>
 )
}

export default function ActiveRuns() {
 const {b, online, inspectRun, setView} = useOrbit()
 const live: ActiveRun[] = b.runs.filter((r: ActiveRun) => r.live)
 const pending: ActiveRun[] = issues(b).filter((r: ActiveRun) => !r.live)
 // Independent review runs share their builder's slot.
 const occupied = live.filter(r => !r.parentRun && !r.conversationTurn).length
 return (
  <section className="active-runs">
   <Heading
    caption={
     studio
      ? 'Track agent progress here. Open Nexus on the PC for working files, logs and permissions.'
      : 'See what each agent is working on. Open a run to inspect activity, send guidance or stop it.'
    }>
    Active Runs
   </Heading>
   <div className="row active-load">
    <strong className="row">
     <Activity />
     {live.length} active
    </strong>
    <span>
     {occupied} / {b.slots} project slots
    </span>
    <span>{b.auto.length} queued</span>
    {b.paused && <span className="gold">Queue paused</span>}
    {!online && (
     <span className="gold" role="status">
      Reconnecting · Showing last update
     </span>
    )}
   </div>
   {live.length ? (
    <LiveRuns runs={live} />
   ) : (
    <div className="panel stack active-empty">
     <Bot />
     <h2>No active runs</h2>
     <p>{b.auto.length ? 'Check the task board for waiting work and prerequisites.' : 'Start a task on the map to follow its progress here.'}</p>
     <button onClick={() => setView(b.auto.length ? 'tasks' : 'map')}>
      {b.auto.length ? 'Open task board' : 'Open mission map'}
      <ArrowRight />
     </button>
    </div>
   )}
   {pending.length > 0 && (
    <section className="active-issues stack">
     <div className="row spread">
      <h2>Needs attention · {pending.length}</h2>
      <button onClick={() => setView('attention')}>
       <ListChecks />
       Open Attention
       <ArrowRight />
      </button>
     </div>
     <div className="active-list">
      {pending.slice(0, 3).map(r => (
       <div className="active-issue-item stack" key={r.id}>
        <button className="active-issue" onClick={() => inspectRun(r)}>
         <span className="stack">
          <strong>{titleOf(b, r)}</strong>
          <small>
           {r.profile || r.role}
           {r.actual?.model ? ' · ' + modelName(r.actual.model) + (r.actual.effort ? ' · ' + effortName(r.model, r.actual.effort) + ' effort' : '') : ''}
          </small>
         </span>
         <span className={['Failed', 'Blocked'].includes(r.status) ? 'red' : 'gold'}>{r.status}</span>
         <ChevronRight />
        </button>
        <FailureNote r={r} />
       </div>
      ))}
     </div>
    </section>
   )}
  </section>
 )
}
