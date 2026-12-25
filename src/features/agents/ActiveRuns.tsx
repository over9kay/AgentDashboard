import {useEffect, useMemo, useState} from 'react'
import {Activity, ArrowRight, Bot, ChevronRight, Clock3, ListChecks} from 'lucide-react'
import {Heading, effortName, issues, modelName, useOrbit} from '../../app/client'
import {ChangedFiles, runFiles, titleOf} from '../review/Review'
import {studio} from '../../../integrations/remote/studio'
import {contestOf, contestText, workerOf} from '../../shared/contest.ts'
import {STAGES, currentStage, readRoute, readTimings, readWait, stageTotals, type Stage} from '../../shared/delivery'
import {describeRoute} from '../../shared/effort-route'
import {boardOutlook, formatOutlook, runOutlook, type Outlook} from '../../shared/estimate'
import {modelEvidence} from '../../shared/model-choice'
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
 contest?: string
 status: string
 model: string
 live?: boolean
 parentRun?: string
 conversationTurn?: boolean
 actual?: {model?: string; effort?: string} | null
 wait?: unknown
}

const MINUTE = 60_000
const stageNames: Record<Stage, string> = {
 active: 'Work',
 install: 'Install',
 queue: 'Queue',
 test: 'Test',
 pictures: 'Pictures',
 review: 'Review',
 publish: 'Publish'
}
function shortTime(ms: number) {
 const minutes = Math.floor(ms / MINUTE)
 if (minutes < 1) return '<1m'
 return minutes < 60 ? minutes + 'm' : Math.floor(minutes / 60) + 'h ' + (minutes % 60) + 'm'
}

const failureKinds: Record<string, string> = {
 stall: 'Stalled',
 provider: 'Provider',
 permission: 'Permission',
 verification: 'Verification',
 interrupted: 'Interrupted',
 unknown: 'Unclassified'
}

// The needs-attention summary of a recorded run: requested model, recorded effort and what the provider reported.
function recordedModel(r: ActiveRun) {
 if (!r.actual?.model) return ''
 const effort = r.actual.effort ? ' · ' + effortName(r.model, r.actual.effort) + ' effort' : ''
 const evidence = modelEvidence(r).text
 return ' · ' + modelName(r.model || r.actual.model) + effort + (evidence ? ' · ' + evidence : '')
}

// The requested model with what the provider reported about it, and the recorded effort.
function RunModel({r}: {r: any}) {
 const a = r.actual && typeof r.actual === 'object' ? r.actual : null
 const model = r.model || a?.model,
  effort = a?.effort || r.effort
 const evidence = modelEvidence(r)
 const exact = evidence.kind === 'exact' || evidence.kind === 'snapshot'
 const source = !a
  ? ''
  : a.modelSource === 'provider' && a.effortSource === 'provider'
    ? 'Reported by provider'
    : a.modelSource === 'provider'
      ? 'Model reported · effort as requested'
      : 'As requested'
 // Why this effort was chosen. The detail also names the wanted and the used effort when they differ.
 const route = readRoute(r.route)
 const routing = route && describeRoute(route)
 const differs = !!route?.mismatch && route.mismatch.wanted !== route.mismatch.used
 return (
  <div className="stack">
   <span className={exact ? 'row' : undefined}>
    {modelName(model) || (r.role === 'Verification' ? 'Configured check' : 'Model unavailable')}
    {exact && <span className="active-stage green">Exact</span>}
   </span>
   {evidence.text && <small className={evidence.kind === 'mismatch' ? 'gold' : undefined}>{evidence.text}</small>}
   {effort && <small>{effortName(r.model, effort)} effort</small>}
   {source && <small className="active-source">{source}</small>}
   {routing && <small>{routing.label}</small>}
   {routing && <small className={differs ? 'gold' : undefined}>{routing.detail}</small>}
  </div>
 )
}

// Time per stage, queue position, blocking reason, estimate and next action, from the validated delivery
// records alone. This PC and Remote render the same block, and a run without those records renders nothing.
function RunOutlook({r, name, title, stopping, now, outlook}: {r: any; name: string; title: string; stopping: boolean; now: number; outlook: Outlook | null}) {
 const {online, send} = useOrbit()
 const [busy, setBusy] = useState(false)
 const timings = readTimings(r.timings)
 const wait = readWait(r.wait)
 if (!wait && !timings?.spans.length) return null
 const totals = timings && stageTotals(timings, now)
 const open = timings && currentStage(timings)?.stage
 const stages = totals ? STAGES.filter(stage => totals[stage] > 0 || stage === open) : []
 async function cancel() {
  // The wait ends by stopping the run, so this asks first like every other stop control.
  if (busy || !confirm('Cancel this wait? The run stops and its worktree is kept.')) return
  setBusy(true)
  await send('stop', {id: r.id})
  setBusy(false)
 }
 return (
  <div className="active-outlook stack">
   {totals && stages.length > 0 && (
    <div className="row" role="group" aria-label="Time per stage">
     {stages.map(stage => (
      <span key={stage} className="active-stage" aria-current={stage === open ? 'step' : undefined}>
       {stageNames[stage]} {shortTime(totals[stage])}
      </span>
     ))}
    </div>
   )}
   <div className="row">
    {outlook?.queuePosition != null && outlook.queueOf != null && (
     <span>
      Position {outlook.queuePosition} of {outlook.queueOf}
     </span>
    )}
    {outlook && outlook.blocking !== 'none' && <span>{outlook.blockingLabel}</span>}
    {outlook?.remaining && <span>{formatOutlook(outlook).estimate}</span>}
    {outlook && <span className="muted">Next: {outlook.next}</span>}
    {wait && (
     <button type="button" aria-label={'Cancel wait for ' + name + ' · ' + title} disabled={busy || stopping || !online} onClick={cancel}>
      Cancel wait
     </button>
    )}
   </div>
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
 const {b, db, online, openRun, setView} = useOrbit()
 const [now, setNow] = useState(Date.now)
 useEffect(() => {
  if (!online) return
  const tick = setInterval(() => setNow(Date.now()), 1000)
  return () => clearInterval(tick)
 }, [online])
 // An outlook reads the whole board, so it is recalculated for a new board and once a minute, not on every tick of the clock.
 const minute = Math.floor(now / MINUTE)
 const outlooks = useMemo(() => new Map(runs.map(r => [r.id, runOutlook(b, r.id, minute * MINUTE)] as const)), [b, runs, minute])
 return (
  <div className="active-list">
   {runs.map(r => {
    const name = workerOf(r)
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
        {(r.profile || r.role) !== r.role && <small>{r.role}</small>}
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
        (studio && !db.remoteControl?.approvals ? (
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
      <RunOutlook r={r} name={name} title={title} stopping={stopping} now={now} outlook={outlooks.get(r.id) ?? null} />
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
 const {b, online, inspectRun, openContest, setView} = useOrbit()
 const live: ActiveRun[] = b.runs.filter((r: ActiveRun) => r.live)
 const pending: ActiveRun[] = issues(b).filter((r: ActiveRun) => !r.live)
 // Independent review runs share their builder's slot.
 const occupied = live.filter(r => !r.parentRun && !r.conversationTurn).length
 // The same count and estimate as the Activity drawer's bar. Both stay hidden while the board has no delivery data.
 const waiting = live.filter(r => readWait(r.wait)?.reason === 'integration-queue').length
 const outlook = useMemo(() => boardOutlook(b, Date.now()), [b])
 return (
  <section className="active-runs">
   <Heading
    caption={
     studio
      ? 'Track agent progress here. Open Nexus on the PC for working files and logs.'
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
    {waiting > 0 && <span>{waiting} waiting to integrate</span>}
    {outlook.remaining && <span>{outlook.label}</span>}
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
      {pending.slice(0, 3).map(r => {
       // This one stands for all attempts at its step.
       const step = contestOf<{id: string; status: string; profile: string}>(b.tasks, r)
       const {status} = step ?? r
       return (
        <div className="active-issue-item stack" key={r.id}>
         <button className="active-issue" onClick={() => (step ? openContest(step.id) : inspectRun(r))}>
          <span className="stack">
           <strong>{titleOf(b, r)}</strong>
           <small>{step ? step.profile : workerOf(r) + recordedModel(r)}</small>
          </span>
          <span className={['Failed', 'Blocked'].includes(status) ? 'red' : 'gold'}>{step ? contestText(step) : status}</span>
          <ChevronRight />
         </button>
         {!step && <FailureNote r={r} />}
        </div>
       )
      })}
     </div>
    </section>
   )}
  </section>
 )
}
