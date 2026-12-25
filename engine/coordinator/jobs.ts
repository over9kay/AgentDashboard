// Runs scheduled jobs. A job is a stored chat message: this decides when the coordinator gets it and records what became
// of it. The steps that come out of it are ordinary tasks, so every check, review and approval applies to them unchanged.
import {randomUUID as uid} from 'node:crypto'
import {isDeepStrictEqual} from 'node:util'
import {requireThat as check} from './core.ts'
import {redactSummary} from './failure-class.ts'
import {missedRun, nextRun, parseJob, type Job, type JobRun, type Schedule} from './schedule.ts'
import {runnable} from '../workspace/graph.ts'
import {MAX_JOBS} from '../../src/shared/schedule-text.ts'

const MAX_HISTORY = 30

type JobBoard = {
 paused: boolean
 pausedBy?: string
 auto: string[]
 tasks: {id: string; title: string; status: string; kind?: string; archivedAt?: number; depends: string[]}[]
 runs: {job?: string; live?: boolean; status?: string; result?: string}[]
 jobs?: Job[]
}
export type JobPorts<B extends JobBoard> = {
 // Gives the job's text to the coordinator as if it was typed in the chat. No id means that the chat answered by itself.
 send: (b: B, job: Job) => Promise<{id?: string}>
 // Whether the coordinator has to finish something else first.
 busy: (b: B) => boolean
 exhausted: (b: B) => boolean
 flush: () => void
}
type Progress = {state: 'working' | 'approval' | 'proposed' | 'done' | 'failed'; note?: string}

const working = ['Running', 'Retrying']
const paused = 'The project is paused.'

export function jobRunner<B extends JobBoard>(ports: JobPorts<B>) {
 // Why a due job could not start when it was first looked at. It names the times that pass until the coordinator is free.
 const causes = new Map<string, string>()

 function record(job: Job, status: JobRun['status'], reason = '') {
  job.history.push({at: Date.now(), status, ...(reason ? {reason: reason.slice(0, 200)} : {})})
  // The open entry stays until its run has ended, however many skipped times follow it.
  if (job.history.length > MAX_HISTORY)
   job.history.splice(
    job.history.findIndex(entry => entry.status !== 'started'),
    1
   )
 }
 function plan(job: Job, next: number | undefined) {
  if (next === undefined) delete job.next
  else job.next = next
 }
 function advance(job: Job, now: number) {
  if (job.schedule.kind === 'once') job.active = false
  plan(job, job.active ? nextRun(job.schedule, now) : undefined)
 }
 // The queued steps that can still start by themselves: whatever they wait for has succeeded, is at work or is queued like them.
 function startable(b: B) {
  const steps = new Map(b.tasks.map(t => [t.id, t]))
  const ids = new Set(b.auto)
  const ahead = (id: string) => {
   const status = steps.get(id)?.status ?? 'Succeeded'
   return ids.has(id) || working.includes(status) || status === 'Succeeded'
  }
  for (let before = -1; before !== ids.size; ) {
   before = ids.size
   for (const id of ids) if (!steps.get(id)?.depends.every(ahead)) ids.delete(id)
  }
  return ids
 }
 // What became of the job's latest run: its coordinator turn, then the steps that came out of it.
 function progress(b: B, job: Job): Progress {
  const run = b.runs.find(r => r.job === job.id)
  if (!run) return {state: 'done'}
  if (run.live) return {state: 'working'}
  if (run.status === 'Interrupted') return {state: 'failed', note: 'Nexus restarted during this run.'}
  if (run.status !== 'Succeeded') return {state: 'failed', note: redactSummary(run.result ?? '')}
  const steps = b.tasks.filter(t => job.tasks?.includes(t.id) && runnable(t))
  const queued = startable(b)
  if (steps.some(t => working.includes(t.status) || queued.has(t.id))) return {state: 'working'}
  if (steps.some(t => t.status === 'Awaiting approval')) return {state: 'approval'}
  const failed = steps.filter(t => t.status !== 'Planned' && t.status !== 'Succeeded')
  if (failed.length) return {state: 'failed', note: 'Needs attention: ' + failed.map(t => `${t.title} (${t.status})`).join(', ')}
  const open = steps.filter(t => t.status === 'Planned').length
  if (open) return {state: 'proposed', note: open === 1 ? '1 task waits for you.' : open + ' tasks wait for you.'}
  return {state: 'done'}
 }
 // Closes the open history entry once its run has ended. A proposal is the end of a run: from there it is up to the owner.
 function settle(b: B, job: Job): boolean {
  const entry = job.history.find(h => h.status === 'started')
  if (!entry) return false
  const {state, note} = progress(b, job)
  if (state === 'working' || state === 'approval') return false
  entry.status = state === 'failed' ? 'failed' : 'done'
  if (note) entry.reason = note.slice(0, 200)
  return true
 }
 // Why the job may not run now, or nothing.
 function blocked(b: B, job: Job): string {
  if (b.paused && !(b.pausedBy === 'budget' && ports.exhausted(b))) return paused
  if (ports.exhausted(b)) return 'The budget is used up.'
  const {state} = progress(b, job)
  if (state === 'working') return 'The previous run is still working.'
  return state === 'approval' || state === 'proposed' ? 'The previous run is waiting for you.' : ''
 }
 // Answers why the run could not start, or nothing. The time counts as handled first, so it can never start a second run.
 async function begin(b: B, job: Job, now: number): Promise<string> {
  causes.delete(job.id)
  if (job.next !== undefined && job.next <= now) advance(job, now)
  delete job.tasks
  let problem = ''
  try {
   const {id} = await ports.send(b, job)
   record(job, id ? 'started' : 'done')
  } catch (e) {
   problem = redactSummary(e instanceof Error ? e.message : String(e))
   record(job, 'failed', problem)
  }
  ports.flush()
  return problem
 }
 function runDue(b: B, job: Job, now: number): boolean {
  if (!job.active) return false
  if (job.next === undefined || job.next > now) {
   // Follows a corrected clock or a new time zone, and plans a job that a restored backup left without a time.
   const next = nextRun(job.schedule, now)
   const over = next === undefined && job.schedule.kind === 'once'
   if (over) job.active = false
   if (next !== job.next) plan(job, next)
   else if (!over) return false
   return true
  }
  const missed = missedRun(job.schedule, job.next - 1, now)
  if (!missed) {
   record(job, 'skipped', 'More than seven days late.')
   advance(job, now)
   return true
  }
  const cause = causes.get(job.id) ?? (missed.count > 1 ? 'Nexus was not running' : 'Nexus was busy with this project')
  const reason = blocked(b, job)
  if (!reason && ports.busy(b)) {
   causes.set(job.id, cause)
   return false
  }
  // Skipping a one-time job would lose it. So would skipping the run that came due while the PC was off, when Nexus found
  // work in the queue on its way back and paused the project itself. Both stay due until the reason is gone, name that
  // reason once, and count the times that pass meanwhile only when they start.
  if (reason && (job.schedule.kind === 'once' || (reason === paused && b.pausedBy === 'restart'))) {
   const since = job.next
   if (job.history.some(entry => entry.status === 'skipped' && entry.reason === reason && entry.at >= since)) return false
   record(job, 'skipped', reason)
   if (job.schedule.kind !== 'once') causes.set(job.id, missed.count > 1 ? cause : 'The project was paused')
   return true
  }
  if (missed.count > 1) record(job, 'skipped', `${cause} (${missed.count} runs missed).`)
  if (!reason) {
   void begin(b, job, now)
   return true
  }
  record(job, 'skipped', reason)
  causes.delete(job.id)
  advance(job, now)
  return true
 }
 /** Closes finished runs and, when `due`, starts or skips every job whose time has come. */
 function pass(b: B, now: number, due: boolean) {
  let changed = false
  for (const job of b.jobs ?? []) {
   if (settle(b, job)) changed = true
   if (due && runDue(b, job, now)) changed = true
  }
  if (changed) ports.flush()
 }
 // The next run of a job that is switched on.
 function upcoming(schedule: Schedule, now: number) {
  const next = nextRun(schedule, now)
  check(next !== undefined || schedule.kind !== 'once', 'Choose a time in the future.')
  return next
 }
 function save(b: B, job: Job | undefined, input: unknown, now: number) {
  const jobs = b.jobs ?? []
  check(job || jobs.length < MAX_JOBS, `A project can hold ${MAX_JOBS} jobs. Remove one first.`)
  const parsed = parseJob(input)
  if (!parsed.ok) throw Error(parsed.reason)
  const {active, schedule} = parsed.job
  // Only a new time or a job that is switched on again gets a new next run, so a job that is due stays due.
  const same = job?.active && active && isDeepStrictEqual(job.schedule, schedule)
  const next = same ? job.next : active ? upcoming(schedule, now) : undefined
  const saved = job ?? {id: uid(), created: now, history: [], ...parsed.job}
  plan(Object.assign(saved, parsed.job), next)
  if (!job) b.jobs = [...jobs, saved]
  return saved
 }
 async function action(b: B, d: Record<string, unknown>) {
  const now = Date.now()
  const job = b.jobs?.find(j => j.id === d.id)
  check(job || (d.action === 'save' && d.id === undefined), 'Unknown job')
  let id = job?.id
  if (d.action === 'save') id = save(b, job, d.job, now).id
  else if (job && d.action === 'remove') b.jobs = b.jobs?.filter(j => j !== job)
  else if (job && d.action === 'toggle') {
   check(typeof d.active === 'boolean', 'Switch the job on or off.')
   plan(job, d.active ? upcoming(job.schedule, now) : undefined)
   job.active = d.active === true
  } else if (job && d.action === 'run') {
   settle(b, job)
   const reason = blocked(b, job) || (ports.busy(b) ? 'The coordinator is busy.' : '')
   if (reason) record(job, 'skipped', reason)
   const problem = reason || (await begin(b, job, now))
   if (problem) {
    ports.flush()
    throw Error(problem)
   }
  } else throw Error('Unknown job action')
  ports.flush()
  return {id}
 }
 return {pass, action}
}
