// What the job form holds, how it becomes a schedule, and how the list names a job's times.
import type {Schedule} from '../../shared/schedule-text.ts'

export const KINDS: readonly (readonly [Schedule['kind'], string])[] = [
 ['hourly', 'Every hour'],
 ['daily', 'Every day'],
 ['weekdays', 'On weekdays'],
 ['weekly', 'Once a week'],
 ['once', 'Once at a set time'],
 ['manual', 'Only when I press Run now']
]

export function scheduleFrom(kind: Schedule['kind'], read: (name: string) => string): Schedule {
 switch (kind) {
  case 'hourly':
   return {kind, minute: Number(read('minute'))}
  case 'daily':
  case 'weekdays':
   return {kind, time: read('time')}
  case 'weekly':
   return {kind, day: Number(read('day')), time: read('time')}
  case 'once':
   return {kind, at: new Date(read('at')).getTime()}
  case 'manual':
   return {kind}
 }
}

/**
 * Whether a job is on once it is saved with this schedule. It keeps its switch, but a new one-time run is meant to happen
 * although the last one switched the job off, and a job for Run now had no switch to set.
 */
export function switchedOn(job: {active: boolean; schedule: Schedule} | undefined, schedule: Schedule) {
 if (!job || job.active || job.schedule.kind === 'manual') return true
 return schedule.kind === 'once' && !(job.schedule.kind === 'once' && job.schedule.at === schedule.at)
}

/** The local date and time as a datetime-local field holds it. */
export const localInput = (at: number) => new Date(at - new Date(at).getTimezoneOffset() * 60000).toISOString().slice(0, 16)

/** The value of every time field: the job's own where it has one, else nine in the morning. */
export function scheduleFields(schedule: Schedule | undefined, now: number) {
 const tomorrow = new Date(now)
 tomorrow.setDate(tomorrow.getDate() + 1)
 tomorrow.setHours(9, 0, 0, 0)
 const {minute, time, day, at} = {minute: 0, time: '09:00', day: 1, at: tomorrow.getTime(), ...schedule}
 return {minute, time, day, at: localInput(at)}
}

export const when = (at: number) =>
 new Date(at).toLocaleString(undefined, {weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23'})

export function nextLabel(job: {active: boolean; next?: number}, now: number) {
 if (!job.active) return 'Switched off'
 return job.next === undefined || job.next <= now ? 'As soon as it can start' : when(job.next)
}
