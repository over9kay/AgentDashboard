import assert from 'node:assert/strict'
import {test} from 'node:test'
import {KINDS, localInput, nextLabel, scheduleFields, scheduleFrom, switchedOn} from '../src/features/schedule/schedule-form.ts'

process.env.TZ = 'Europe/Vienna'
const now = Date.parse('2027-01-04T08:00:00+01:00')

test('each choice in the form becomes its schedule', () => {
 const fields: Record<string, string> = {minute: '15', time: '07:30', day: '0', at: '2027-01-05T18:45'}
 const read = (name: string) => fields[name]
 assert.deepEqual(
  KINDS.map(([kind]) => scheduleFrom(kind, read)),
  [
   {kind: 'hourly', minute: 15},
   {kind: 'daily', time: '07:30'},
   {kind: 'weekdays', time: '07:30'},
   {kind: 'weekly', day: 0, time: '07:30'},
   {kind: 'once', at: Date.parse('2027-01-05T18:45:00+01:00')},
   {kind: 'manual'}
  ]
 )
})

test('a new job starts with nine in the morning, and an edited one with its own values', () => {
 assert.deepEqual(scheduleFields(undefined, now), {minute: 0, time: '09:00', day: 1, at: '2027-01-05T09:00'})
 assert.deepEqual(scheduleFields({kind: 'weekly', day: 5, time: '16:20'}, now), {minute: 0, time: '16:20', day: 5, at: '2027-01-05T09:00'})
 assert.deepEqual(scheduleFields({kind: 'once', at: Date.parse('2027-07-01T06:05:00+02:00')}, now).at, '2027-07-01T06:05')
})

test('a date field shows local time across the clock change', () => {
 for (const text of ['2027-03-28T01:59', '2027-03-28T03:00', '2027-10-31T12:00']) assert.equal(localInput(new Date(text).getTime()), text)
})

test('the next run is a local time, or says what it waits for', () => {
 const next = now + 3600000
 assert.match(nextLabel({active: true, next}, now), /\b4\b.*\b09:00$/)
 assert.equal(nextLabel({active: false}, now), 'Switched off')
 assert.equal(nextLabel({active: true, next: now}, now), 'As soon as it can start')
})

test('an edited job keeps its switch, unless it was given its first own time', () => {
 const daily = {kind: 'daily', time: '09:00'} as const
 const once = {kind: 'once', at: now + 3600000} as const
 assert.equal(switchedOn(undefined, daily), true)
 assert.equal(switchedOn({active: true, schedule: daily}, once), true)
 assert.equal(switchedOn({active: false, schedule: daily}, {kind: 'daily', time: '10:00'}), false)
 assert.equal(switchedOn({active: false, schedule: once}, once), false)
 // Its run switched it off, so a new time is a new run.
 assert.equal(switchedOn({active: false, schedule: {kind: 'once', at: now - 3600000}}, once), true)
 assert.equal(switchedOn({active: false, schedule: daily}, once), true)
 // A job for Run now shows no switch, so nobody can have switched it off on purpose.
 assert.equal(switchedOn({active: false, schedule: {kind: 'manual'}}, daily), true)
})
