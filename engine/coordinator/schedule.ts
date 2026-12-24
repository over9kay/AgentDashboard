// Scheduled jobs: their stored shape and the arithmetic of their run times. Pure, so nothing here starts a run.
import type {Schedule} from '../../src/shared/schedule-text.ts'

export type {Schedule}
export type JobRun = {at: number; status: 'started' | 'skipped' | 'done' | 'failed'; reason?: string}
export type Job = {
 id: string
 name: string
 prompt: string
 schedule: Schedule
 active: boolean
 start: 'auto' | 'propose'
 created: number
 next?: number
 tasks?: string[]
 history: JobRun[]
}
export type JobInput = Pick<Job, 'name' | 'prompt' | 'schedule' | 'active' | 'start'>

const MINUTE = 60_000
const WEEK = 7 * 24 * 60 * MINUTE
// The largest time a Date can hold.
const MAX_TIME = 8.64e15
const JOB_KEYS = ['name', 'prompt', 'schedule', 'active', 'start']

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)
const only = (value: Record<string, unknown>, keys: readonly string[]) => Object.keys(value).every(key => keys.includes(key))
const whole = (value: unknown, low: number, high: number): value is number =>
 typeof value === 'number' && Number.isInteger(value) && value >= low && value <= high
const clock = (value: unknown): value is string => typeof value === 'string' && /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(value)

function parseSchedule(input: unknown): Schedule | string {
 const unknown = 'Choose when the job runs.'
 if (!isRecord(input)) return unknown
 const {kind, minute, time, day, at} = input
 switch (kind) {
  case 'hourly':
   if (!only(input, ['kind', 'minute'])) return unknown
   return whole(minute, 0, 59) ? {kind, minute} : 'Choose a minute from 0 to 59.'
  case 'daily':
  case 'weekdays':
   if (!only(input, ['kind', 'time'])) return unknown
   return clock(time) ? {kind, time} : 'Choose a time from 00:00 to 23:59.'
  case 'weekly':
   if (!only(input, ['kind', 'day', 'time'])) return unknown
   if (!whole(day, 0, 6)) return 'Choose a day of the week.'
   return clock(time) ? {kind, day, time} : 'Choose a time from 00:00 to 23:59.'
  case 'once':
   if (!only(input, ['kind', 'at'])) return unknown
   return whole(at, 0, MAX_TIME) ? {kind, at} : 'Choose a date and a time.'
  case 'manual':
   return only(input, ['kind']) ? {kind} : unknown
  default:
   return unknown
 }
}

/** Never throws. Answers a tidy copy with exactly the fields of a job, or the first problem in plain words. */
export function parseJob(input: unknown): {ok: true; job: JobInput} | {ok: false; reason: string} {
 const refuse = (reason: string) => ({ok: false as const, reason})
 if (!isRecord(input) || !only(input, JOB_KEYS)) return refuse('This is not a valid job.')
 const {active, start} = input
 const name = typeof input.name === 'string' ? input.name.replace(/\s+/g, ' ').trim() : ''
 if (!name || name.length > 60) return refuse('Give the job a name of up to 60 characters.')
 const prompt = typeof input.prompt === 'string' ? input.prompt.trim() : ''
 if (!prompt || prompt.length > 6000) return refuse('Enter the text for the coordinator, up to 6000 characters.')
 const schedule = parseSchedule(input.schedule)
 if (typeof schedule === 'string') return refuse(schedule)
 if (typeof active !== 'boolean') return refuse('Switch the job on or off.')
 if (start !== 'auto' && start !== 'propose') return refuse('Choose how the tasks start.')
 return {ok: true, job: {name, prompt, schedule, active, start}}
}

function readRun(value: unknown): JobRun[] {
 if (!isRecord(value) || !whole(value.at, 0, MAX_TIME)) return []
 const {at, status, reason} = value
 if (status !== 'started' && status !== 'skipped' && status !== 'done' && status !== 'failed') return []
 return [{at, status, ...(typeof reason === 'string' ? {reason} : {})}]
}

/** The jobs of a saved project, as copies. A damaged one is left out, so it can never stop the pass that looks at jobs. */
export function readJobs(saved: unknown): Job[] {
 if (!Array.isArray(saved)) return []
 return saved.flatMap((item: unknown) => {
  if (!isRecord(item)) return []
  const {id, created, next, tasks, history, name, prompt, schedule, active, start} = item
  const parsed = parseJob({name, prompt, schedule, active, start})
  if (!parsed.ok || typeof id !== 'string' || !whole(created, 0, MAX_TIME)) return []
  const job: Job = {id, ...parsed.job, created, history: Array.isArray(history) ? history.flatMap(readRun) : []}
  if (whole(next, 0, MAX_TIME)) job.next = next
  if (Array.isArray(tasks)) job.tasks = tasks.filter((task: unknown) => typeof task === 'string')
  return [job]
 })
}

/** The first run time strictly after `after`. A manual job and a single time in the past have none. */
export function nextRun(s: Schedule, after: number): number | undefined {
 if (s.kind === 'manual') return undefined
 if (s.kind === 'once') return s.at > after ? s.at : undefined
 const from = new Date(after)
 if (s.kind === 'hourly') {
  // Steps on the epoch, so the hour that the clock repeats in autumn gets its own run.
  const wait = (s.minute - from.getMinutes() + 60) % 60 || 60
  return (Math.floor(after / MINUTE) + wait) * MINUTE
 }
 const [hours, minutes] = s.time.split(':').map(Number)
 for (let ahead = 0; ahead <= 7; ahead++) {
  const day = (from.getDay() + ahead) % 7
  if (s.kind === 'weekly' ? day !== s.day : s.kind === 'weekdays' && (day === 0 || day === 6)) continue
  // A Date from local parts moves a time that the clock skips to the next existing one and takes the first of a repeated one.
  const time = new Date(from.getFullYear(), from.getMonth(), from.getDate() + ahead, hours, minutes).getTime()
  if (time > after) return time
 }
 return undefined
}

/** The latest scheduled time in (since, now] that is at most seven days old, with how many times were missed in total. */
export function missedRun(s: Schedule, since: number, now: number): {at: number; count: number} | undefined {
 let latest: number | undefined
 let count = 0
 for (let time = nextRun(s, since); time !== undefined && time <= now; time = nextRun(s, time)) {
  latest = time
  count++
 }
 return latest !== undefined && now - latest <= WEEK ? {at: latest, count} : undefined
}
