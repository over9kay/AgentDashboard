import {useState, type FormEvent} from 'react'
import {Pencil, Play, Plus, Save, Trash2} from 'lucide-react'
import type {Job, JobRun} from '../../../engine/coordinator/schedule'
import {studio} from '../../../integrations/remote/studio'
import {Heading, useCompatibility, useOrbit, verificationHint} from '../../app/client'
import {ConfirmDialog, StateBlock, StatusChip, type Status} from '../../components/ui-kit'
import {supports} from '../../shared/contract'
import {describe, MAX_JOBS, WEEK_DAYS, type Schedule} from '../../shared/schedule-text'
import {KINDS, localInput, nextLabel, scheduleFields, scheduleFrom, switchedOn, when} from './schedule-form'
import './scheduled.css'

const outcomes: Record<JobRun['status'], [Status, string]> = {
 started: ['running', 'Working'],
 done: ['succeeded', 'Done'],
 failed: ['failed', 'Failed'],
 skipped: ['planned', 'Skipped']
}
function Outcome({run}: {run: JobRun}) {
 const [status, label] = outcomes[run.status]
 return (
  <>
   <StatusChip status={status} label={label} />
   <time dateTime={new Date(run.at).toISOString()}>{when(run.at)}</time>
   {run.reason && <span>{run.reason}</span>}
  </>
 )
}

function JobForm({job, close}: {job?: Job; close: () => void}) {
 const {send, online} = useOrbit()
 const [kind, setKind] = useState<Schedule['kind']>(job?.schedule.kind ?? 'daily')
 const [fields] = useState(() => scheduleFields(job?.schedule, Date.now()))
 const [busy, setBusy] = useState(false)
 async function save(event: FormEvent<HTMLFormElement>) {
  event.preventDefault()
  const data = new FormData(event.currentTarget)
  const read = (name: string) => {
   const value = data.get(name)
   return typeof value === 'string' ? value : ''
  }
  const schedule = scheduleFrom(kind, read)
  setBusy(true)
  const saved = await send('job', {
   action: 'save',
   id: job?.id,
   job: {name: read('name'), prompt: read('prompt'), schedule, active: switchedOn(job, schedule), start: read('start')}
  })
  setBusy(false)
  if (saved) close()
 }
 return (
  <form className="panel stack sj-form" aria-label={job ? 'Edit job' : 'New job'} onSubmit={save}>
   <label>
    Name
    <input name="name" required maxLength={60} defaultValue={job?.name} placeholder="Morning check" />
   </label>
   <label>
    Text for the coordinator
    <textarea name="prompt" required maxLength={6000} rows={5} defaultValue={job?.prompt} placeholder="Look for failing tests and propose fixes." />
   </label>
   {studio && job?.prompt.includes('[path]') && <small>File names are hidden here. Keep each [path] in its place, or replace the whole text.</small>}
   <div className="sj-fields">
    <label>
     When
     <select name="kind" value={kind} onChange={e => setKind(KINDS.find(([value]) => value === e.target.value)?.[0] ?? kind)}>
      {KINDS.map(([value, label]) => (
       <option key={value} value={value}>
        {label}
       </option>
      ))}
     </select>
    </label>
    {kind === 'hourly' && (
     <label>
      Minutes past the hour
      <input type="number" name="minute" required min={0} max={59} defaultValue={fields.minute} />
     </label>
    )}
    {kind === 'weekly' && (
     <label>
      Day
      <select name="day" defaultValue={fields.day}>
       {WEEK_DAYS.map((day, i) => (
        <option key={day} value={i}>
         {day}
        </option>
       ))}
      </select>
     </label>
    )}
    {(kind === 'daily' || kind === 'weekdays' || kind === 'weekly') && (
     <label>
      Time
      <input type="time" name="time" required defaultValue={fields.time} />
     </label>
    )}
    {kind === 'once' && (
     <label>
      Date and time
      <input type="datetime-local" name="at" required min={localInput(Date.now())} defaultValue={fields.at} />
     </label>
    )}
   </div>
   {studio && kind !== 'once' && kind !== 'manual' && <small>The time follows the clock of your PC.</small>}
   <fieldset>
    <legend>Tasks that come out of it</legend>
    <label className="row">
     <input type="radio" name="start" value="propose" defaultChecked={job?.start !== 'auto'} />
     Propose the tasks and wait for me
    </label>
    <label className="row">
     <input type="radio" name="start" value="auto" defaultChecked={job?.start === 'auto'} />
     Start the tasks automatically
    </label>
    <small>Either way, every change goes through the normal checks and reviews.</small>
   </fieldset>
   <div className="row">
    <button className="primary" disabled={busy || !online}>
     <Save />
     {busy ? 'Saving…' : 'Save job'}
    </button>
    <button type="button" onClick={close}>
     Cancel
    </button>
   </div>
  </form>
 )
}

function JobItem({job, locked, edit, remove}: {job: Job; locked: boolean; edit: () => void; remove: () => void}) {
 const {send, notify, online} = useOrbit()
 const [busy, setBusy] = useState(false)
 const off = busy || !online
 const last = job.history.at(-1)
 async function act(data: {action: 'toggle'; active: boolean} | {action: 'run'}) {
  setBusy(true)
  const answer = await send('job', {...data, id: job.id})
  setBusy(false)
  if (answer && data.action === 'run') notify(`“${job.name}” started. Follow it in Chat.`)
 }
 return (
  <li className="panel stack sj-job">
   <div className="row spread">
    <h2>{job.name}</h2>
    {job.schedule.kind !== 'manual' && (
     <button
      type="button"
      role="switch"
      className="sj-switch ghost"
      aria-label={job.name}
      aria-checked={job.active}
      disabled={off || (locked && !job.active)}
      onClick={() => act({action: 'toggle', active: !job.active})}>
      {job.active ? 'On' : 'Off'}
      <span />
     </button>
    )}
   </div>
   <p className="sj-prompt">{job.prompt}</p>
   <dl className="sj-facts">
    <div>
     <dt>When</dt>
     <dd>{describe(job.schedule)}</dd>
    </div>
    <div>
     <dt>Tasks</dt>
     <dd>{job.start === 'auto' ? 'Start automatically' : 'Wait for you as a proposal'}</dd>
    </div>
    {job.schedule.kind !== 'manual' && (
     <div>
      <dt>Next run</dt>
      <dd className="sj-next">{nextLabel(job, Date.now())}</dd>
     </div>
    )}
    {last && (
     <div>
      <dt>Last run</dt>
      <dd className="sj-last sj-run">
       <Outcome run={last} />
      </dd>
     </div>
    )}
   </dl>
   <div className="row sj-actions">
    <button type="button" disabled={off || locked} onClick={() => act({action: 'run'})}>
     <Play />
     Run now
    </button>
    <button type="button" disabled={off || locked} onClick={edit}>
     <Pencil />
     Edit
    </button>
    <button type="button" className="ghost" disabled={off} onClick={remove}>
     <Trash2 />
     Remove
    </button>
   </div>
   {last && (
    <details className="sj-history">
     <summary>History ({job.history.length})</summary>
     <ol>
      {job.history.toReversed().map(run => (
       <li key={run.at + run.status + run.reason} className="sj-run">
        <Outcome run={run} />
       </li>
      ))}
     </ol>
    </details>
   )}
  </li>
 )
}

export default function Scheduled() {
 const {b, send} = useOrbit()
 const available = supports(useCompatibility(), 'jobs')
 // The id of the job in the form, 'new' for a new one.
 const [editing, edit] = useState('')
 const [removing, setRemoving] = useState<Job>()
 const jobs: Job[] = b.jobs ?? []
 const locked = studio && b.canRun === false
 const close = () => edit('')
 return (
  <div className="scheduled">
   <Heading caption="At the set time, Nexus gives the job's text to the coordinator, as if you had typed it in Chat.">Scheduled jobs</Heading>
   {!available ? (
    <StateBlock kind="empty" title="Nexus on your PC is older than this page" detail="Update Nexus on the PC to use scheduled jobs." />
   ) : (
    <div className="stack">
     {locked && (
      <p className="planning-notice" role="status">
       {verificationHint(b)}
      </p>
     )}
     {editing === 'new' ? (
      <JobForm close={close} />
     ) : jobs.length ? (
      <button type="button" className="sj-new" disabled={locked || jobs.length >= MAX_JOBS} onClick={() => edit('new')}>
       <Plus />
       New job
      </button>
     ) : (
      <StateBlock
       kind="empty"
       title="No scheduled jobs yet"
       detail="For example, every weekday at 09:00: look for failing tests and propose fixes."
       action={locked ? undefined : {label: 'New job', run: () => edit('new')}}
      />
     )}
     <ul className="sj-list">
      {jobs.map(job =>
       editing === job.id ? (
        <li key={job.id}>
         <JobForm job={job} close={close} />
        </li>
       ) : (
        <JobItem key={job.id} job={job} locked={locked} edit={() => edit(job.id)} remove={() => setRemoving(job)} />
       )
      )}
     </ul>
    </div>
   )}
   <ConfirmDialog
    open={!!removing}
    danger
    title={`Remove the job “${removing?.name}”?`}
    body="Its history goes with it. Tasks that it already created stay."
    confirmLabel="Remove job"
    onCancel={() => setRemoving(undefined)}
    onConfirm={() => {
     void send('job', {action: 'remove', id: removing?.id})
     setRemoving(undefined)
    }}
   />
  </div>
 )
}
