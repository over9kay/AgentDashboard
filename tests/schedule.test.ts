// Every expected time is written as an instant with its offset, so nothing is computed the way the module computes it.
// The runner gives each test file its own process, so the time zone set here stays in this file.
process.env.TZ = 'Europe/Vienna'

import test from 'node:test'
import assert from 'node:assert/strict'
import {missedRun, nextRun, parseJob, readJobs} from '../engine/coordinator/schedule.ts'
import type {Schedule} from '../engine/coordinator/schedule.ts'

const at = (iso: string) => Date.parse(iso)
const iso = (time: number | undefined) => (time === undefined ? undefined : new Date(time).toISOString())
const daily: Schedule = {kind: 'daily', time: '09:00'}
const job = {name: 'Morning check', prompt: 'Look for failing tests.', schedule: daily, active: true, start: 'auto'}

test('daily 09:00 after 08:59 is today, after 09:00 is tomorrow', () => {
 assert.equal(iso(nextRun(daily, at('2027-01-04T08:59:00+01:00'))), '2027-01-04T08:00:00.000Z')
 assert.equal(iso(nextRun(daily, at('2027-01-04T09:00:00+01:00'))), '2027-01-05T08:00:00.000Z')
})

test('weekdays skips Saturday and Sunday', () => {
 // 8 January 2027 is a Friday.
 const weekdays: Schedule = {kind: 'weekdays', time: '09:00'}
 assert.equal(iso(nextRun(weekdays, at('2027-01-07T09:00:00+01:00'))), '2027-01-08T08:00:00.000Z')
 assert.equal(iso(nextRun(weekdays, at('2027-01-08T09:00:00+01:00'))), '2027-01-11T08:00:00.000Z')
})

test('weekly rolls to the next week', () => {
 // 5 January 2027 is a Tuesday.
 const tuesday: Schedule = {kind: 'weekly', day: 2, time: '18:30'}
 assert.equal(iso(nextRun(tuesday, at('2027-01-05T18:29:59+01:00'))), '2027-01-05T17:30:00.000Z')
 assert.equal(iso(nextRun(tuesday, at('2027-01-05T18:30:00+01:00'))), '2027-01-12T17:30:00.000Z')
 assert.equal(iso(nextRun({kind: 'weekly', day: 0, time: '18:30'}, at('2027-01-05T18:30:00+01:00'))), '2027-01-10T17:30:00.000Z')
})

test('hourly at minute 15', () => {
 const hourly: Schedule = {kind: 'hourly', minute: 15}
 assert.equal(iso(nextRun(hourly, at('2027-01-04T10:14:59+01:00'))), '2027-01-04T09:15:00.000Z')
 assert.equal(iso(nextRun(hourly, at('2027-01-04T10:15:00+01:00'))), '2027-01-04T10:15:00.000Z')
 assert.equal(iso(nextRun(hourly, at('2027-01-04T23:40:00+01:00'))), '2027-01-04T23:15:00.000Z')
})

test('hourly runs once in each hour of the night the clocks go back', () => {
 // 02:15 happens twice on 31 October 2027, an hour apart.
 const hourly: Schedule = {kind: 'hourly', minute: 15}
 const times: (string | undefined)[] = []
 for (let time: number | undefined = at('2027-10-31T01:15:00+02:00'); times.length < 4; ) {
  time = nextRun(hourly, time ?? 0)
  times.push(iso(time))
 }
 assert.deepEqual(times, ['2027-10-31T00:15:00.000Z', '2027-10-31T01:15:00.000Z', '2027-10-31T02:15:00.000Z', '2027-10-31T03:15:00.000Z'])
})

test('once in the past gives undefined', () => {
 const once: Schedule = {kind: 'once', at: at('2027-01-03T14:00:00+01:00')}
 assert.equal(iso(nextRun(once, at('2027-01-03T13:59:59+01:00'))), '2027-01-03T13:00:00.000Z')
 assert.equal(nextRun(once, at('2027-01-03T14:00:00+01:00')), undefined)
})

test('manual gives undefined', () => {
 assert.equal(nextRun({kind: 'manual'}, at('2027-01-03T14:00:00+01:00')), undefined)
 assert.equal(missedRun({kind: 'manual'}, at('2027-01-01T00:00:00+01:00'), at('2027-01-03T14:00:00+01:00')), undefined)
})

test('a daily 02:30 job runs exactly once on 28 March 2027 and once on 31 October 2027', () => {
 const night: Schedule = {kind: 'daily', time: '02:30'}
 const runs = (from: string, count: number) => {
  const times: (string | undefined)[] = []
  let time: number | undefined = at(from)
  while (times.length < count) {
   time = nextRun(night, time ?? 0)
   times.push(iso(time))
  }
  return times
 }
 // 02:30 does not exist on 28 March, so the PC's clock shows 03:30 when the job runs.
 assert.deepEqual(runs('2027-03-27T12:00:00+01:00', 2), ['2027-03-28T01:30:00.000Z', '2027-03-29T00:30:00.000Z'])
 // 02:30 happens twice on 31 October. Only the first one counts, also when the PC starts between the two.
 assert.deepEqual(runs('2027-10-30T12:00:00+02:00', 2), ['2027-10-31T00:30:00.000Z', '2027-11-01T01:30:00.000Z'])
 assert.equal(iso(nextRun(night, at('2027-10-31T02:10:00+01:00'))), '2027-11-01T01:30:00.000Z')
})

test('missedRun over a 7-day gap answers the latest time and count 7', () => {
 const missed = missedRun(daily, at('2027-01-04T09:00:00+01:00'), at('2027-01-11T14:00:00+01:00'))
 assert.deepEqual([iso(missed?.at), missed?.count], ['2027-01-11T08:00:00.000Z', 7])
})

test('missedRun counts the end of the range and not its start', () => {
 const start = at('2027-01-04T09:00:00+01:00')
 assert.equal(missedRun(daily, start, start), undefined)
 assert.deepEqual(missedRun(daily, start - 1, start), {at: start, count: 1})
})

test('missedRun older than 7 days gives undefined', () => {
 const time = at('2027-01-04T09:00:00+01:00')
 const once: Schedule = {kind: 'once', at: time}
 assert.deepEqual(missedRun(once, time - 1, at('2027-01-11T09:00:00+01:00')), {at: time, count: 1})
 assert.equal(missedRun(once, time - 1, at('2027-01-11T09:00:01+01:00')), undefined)
})

test('parseJob answers a tidy copy with only the fields of a job', () => {
 const parsed = parseJob({...job, name: '  Morning \n check ', prompt: '  Look for\nfailing tests. '})
 assert.deepEqual(parsed, {
  ok: true,
  job: {name: 'Morning check', prompt: 'Look for\nfailing tests.', schedule: {kind: 'daily', time: '09:00'}, active: true, start: 'auto'}
 })
})

test('parseJob accepts every kind of schedule', () => {
 const schedules: Schedule[] = [
  {kind: 'hourly', minute: 0},
  {kind: 'hourly', minute: 59},
  {kind: 'daily', time: '00:00'},
  {kind: 'weekdays', time: '23:59'},
  {kind: 'weekly', day: 6, time: '09:05'},
  {kind: 'once', at: 1798980000000},
  {kind: 'manual'}
 ]
 for (const schedule of schedules) {
  const parsed = parseJob({...job, schedule})
  assert.deepEqual(parsed.ok && parsed.job.schedule, schedule)
 }
})

test('parseJob accepts a name of 60 and a text of 6000 characters', () => {
 const parsed = parseJob({...job, name: 'n'.repeat(60), prompt: 'p'.repeat(6000)})
 assert.deepEqual(parsed.ok && [parsed.job.name.length, parsed.job.prompt.length], [60, 6000])
})

test("parseJob refuses an empty name, a 6001-character prompt, time '24:00' and day 7", () => {
 const refused: [string, unknown, RegExp][] = [
  ['empty name', {...job, name: ' '}, /name/i],
  ['61-character name', {...job, name: 'n'.repeat(61)}, /name/i],
  ['empty prompt', {...job, prompt: '\n'}, /text/i],
  ['6001-character prompt', {...job, prompt: 'p'.repeat(6001)}, /text/i],
  ['24:00', {...job, schedule: {kind: 'daily', time: '24:00'}}, /time/i],
  ['9:00', {...job, schedule: {kind: 'weekdays', time: '9:00'}}, /time/i],
  ['day 7', {...job, schedule: {kind: 'weekly', day: 7, time: '09:00'}}, /day/i],
  ['minute 60', {...job, schedule: {kind: 'hourly', minute: 60}}, /minute/i],
  ['half a minute', {...job, schedule: {kind: 'hourly', minute: 1.5}}, /minute/i],
  ['a date that is no number', {...job, schedule: {kind: 'once', at: '2027-01-03'}}, /date/i],
  ['a date out of range', {...job, schedule: {kind: 'once', at: 9e15}}, /date/i],
  ['an unknown kind', {...job, schedule: {kind: 'yearly'}}, /when/i],
  ['no schedule', {...job, schedule: undefined}, /when/i],
  ['a time on an hourly schedule', {...job, schedule: {kind: 'hourly', minute: 5, time: '09:00'}}, /when/i],
  ['no switch', {...job, active: 'yes'}, /on or off/i],
  ['an unknown start', {...job, start: 'now'}, /start/i],
  ['an unknown field', {...job, board: 'other'}, /job/i],
  ['no object', 'job', /job/i],
  ['nothing', null, /job/i]
 ]
 for (const [name, input, reason] of refused) {
  const parsed = parseJob(input)
  assert.equal(parsed.ok, false, name)
  assert.match(parsed.ok ? '' : parsed.reason, reason, name)
 }
})

test('readJobs keeps what is valid in a saved job and leaves out the rest', () => {
 const saved = {...job, id: 'a', created: 5}
 const history = [
  {at: 1, status: 'done', reason: 'Fine.', extra: true},
  {at: 2, status: 'lost'},
  {at: 'now', status: 'done'},
  null,
  {at: 3, status: 'started', reason: 7}
 ]
 assert.deepEqual(readJobs([{...saved, next: 9, tasks: ['t', 4], history, extra: true}]), [
  {
   ...saved,
   next: 9,
   tasks: ['t'],
   history: [
    {at: 1, status: 'done', reason: 'Fine.'},
    {at: 3, status: 'started'}
   ]
  }
 ])
 assert.deepEqual(readJobs([{...saved, next: 'soon', tasks: 'none'}]), [{...saved, history: []}])
 for (const damaged of [null, 'job', {...saved, id: 7}, {...saved, created: undefined}, {...saved, name: ''}]) assert.deepEqual(readJobs([damaged]), [])
 for (const list of [undefined, null, 'jobs', {}]) assert.deepEqual(readJobs(list), [])
})
