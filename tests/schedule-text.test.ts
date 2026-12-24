// The runner gives each test file its own process, so the time zone set here stays in this file.
process.env.TZ = 'Europe/Vienna'

import test from 'node:test'
import assert from 'node:assert/strict'
import {describe, sender} from '../src/shared/schedule-text.ts'

test('a repeating schedule names its days and its time', () => {
 assert.equal(describe({kind: 'hourly', minute: 15}), 'Every hour at :15')
 assert.equal(describe({kind: 'hourly', minute: 5}), 'Every hour at :05')
 assert.equal(describe({kind: 'daily', time: '09:00'}), 'Every day at 09:00')
 assert.equal(describe({kind: 'weekdays', time: '09:00'}), 'Every weekday at 09:00')
 assert.equal(describe({kind: 'weekly', day: 0, time: '18:30'}), 'Every Sunday at 18:30')
 assert.equal(describe({kind: 'weekly', day: 6, time: '08:00'}), 'Every Saturday at 08:00')
})

test('a single time is shown as a local date', () => {
 assert.equal(describe({kind: 'once', at: Date.parse('2027-01-03T14:00:00+01:00')}), 'Once on 3 Jan 2027, 14:00')
 assert.equal(describe({kind: 'once', at: Date.parse('2027-09-30T08:05:00+02:00')}), 'Once on 30 Sep 2027, 08:05')
})

test('a job without a time says how it starts', () => {
 assert.equal(describe({kind: 'manual'}), 'Only when you press Run now')
})

test('a message that a job sent names the job instead of the owner', () => {
 assert.equal(sender({who: 'You', job: 'Morning check'}), 'Scheduled: Morning check')
 assert.equal(sender({who: 'You'}), 'You')
 assert.equal(sender({who: 'Coordinator'}), 'Coordinator')
})
