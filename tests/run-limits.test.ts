import test from 'node:test'
import assert from 'node:assert/strict'
import {QUEUE_LIMIT, REVIEW_LIMIT, RUNTIME_LIMIT, STALL_LIMIT, limitDecision} from '../engine/coordinator/run-limits.ts'
import type {LimitInput} from '../engine/coordinator/run-limits.ts'
import type {RunTimings, Stage} from '../src/shared/delivery.ts'

const NOW = 1_000_000_000
const MIN = 60000
const TIMEOUTS = {queueMinutes: 240, reviewMinutes: 30}

function input(extra: Partial<LimitInput> = {}): LimitInput {
 return {
  now: NOW,
  startedAt: NOW - 5 * MIN,
  lastEventAt: NOW - MIN,
  hasAgent: true,
  attempt: 1,
  runtimeMinutes: 60,
  stallMinutes: 10,
  reviewChild: false,
  ...extra
 }
}

// The 3.7 rule in monitor(), copied verbatim apart from the field names.
function legacy(i: LimitInput): string | null {
 if (i.now - Number(i.startedAt) > 60000 * i.runtimeMinutes) return 'Runtime limit reached'
 if (i.hasAgent && i.now - Number(i.lastEventAt) > i.stallMinutes * 60000) return 'No agent activity within stall limit'
 return null
}

/** Consecutive spans for one attempt ending at NOW. The last span stays open. */
function timeline(steps: [Stage, number][], attempt = 1): RunTimings {
 let at = NOW - steps.reduce((total, [, minutes]) => total + minutes * MIN, 0)
 return {
  spans: steps.map(([stage, minutes], index) => {
   const start = at
   at += minutes * MIN
   return index === steps.length - 1 ? {stage, start, attempt} : {stage, start, end: at, attempt}
  })
 }
}

test('stop reasons keep the exact 3.7 strings', () => {
 assert.equal(RUNTIME_LIMIT, 'Runtime limit reached')
 assert.equal(STALL_LIMIT, 'No agent activity within stall limit')
 assert.equal(QUEUE_LIMIT, 'Integration queue wait limit reached')
 assert.equal(REVIEW_LIMIT, 'Review time limit reached')
})

test('without timeouts limitDecision reproduces the 3.7 verdicts at the exact boundaries', () => {
 assert.equal(limitDecision(input({startedAt: NOW - 60 * MIN})), null)
 assert.equal(limitDecision(input({startedAt: NOW - 60 * MIN - 1})), RUNTIME_LIMIT)
 assert.equal(limitDecision(input({lastEventAt: NOW - 10 * MIN})), null)
 assert.equal(limitDecision(input({lastEventAt: NOW - 10 * MIN - 1})), STALL_LIMIT)
 assert.equal(limitDecision(input({lastEventAt: NOW - 10 * MIN - 1, hasAgent: false})), null)
 assert.equal(limitDecision(input({startedAt: NOW - 61 * MIN, lastEventAt: NOW - 11 * MIN})), RUNTIME_LIMIT)
 assert.equal(limitDecision(input({startedAt: undefined, lastEventAt: NOW - 11 * MIN})), STALL_LIMIT)
 assert.equal(limitDecision(input({startedAt: undefined, lastEventAt: undefined})), null)
 assert.equal(limitDecision(input({startedAt: NOW - 61 * MIN, reviewChild: true})), RUNTIME_LIMIT)
 assert.equal(limitDecision(input({startedAt: NOW - 61 * MIN, timings: timeline([['active', 1]])})), RUNTIME_LIMIT)
})

test('without timeouts every combination matches the 3.7 rule', () => {
 let cases = 0
 for (const startedAt of [undefined, NOW, NOW - 60 * MIN, NOW - 60 * MIN - 1, NOW - 600 * MIN]) {
  for (const lastEventAt of [undefined, NOW, NOW - 10 * MIN, NOW - 10 * MIN - 1]) {
   for (const hasAgent of [true, false]) {
    for (const reviewChild of [true, false]) {
     const value = input({startedAt, lastEventAt, hasAgent, reviewChild, timings: timeline([['queue', 500]])})
     assert.equal(limitDecision(value), legacy(value), JSON.stringify(value))
     cases++
    }
   }
  }
 }
 assert.equal(cases, 80)
})

test('with timeouts queued time never counts against the builder but the queue bound stops it', () => {
 const timings = timeline([
  ['active', 10],
  ['queue', 300]
 ])
 const waiting = input({startedAt: NOW - 310 * MIN, lastEventAt: NOW - 300 * MIN, hasAgent: false, timings})
 assert.equal(legacy(waiting), RUNTIME_LIMIT)
 assert.equal(limitDecision({...waiting, timeouts: TIMEOUTS}), QUEUE_LIMIT)
 assert.equal(limitDecision({...waiting, timeouts: {queueMinutes: 400, reviewMinutes: 30}}), null)
 assert.equal(limitDecision({...waiting, timeouts: {queueMinutes: 300, reviewMinutes: 30}}), null)
 assert.equal(limitDecision({...waiting, timeouts: {queueMinutes: 299, reviewMinutes: 30}}), QUEUE_LIMIT)
})

test('with timeouts the test, review and publish stages do not count as runtime', () => {
 const timings = timeline([
  ['install', 5],
  ['active', 20],
  ['queue', 5],
  ['test', 60],
  ['review', 60],
  ['publish', 30]
 ])
 assert.equal(limitDecision(input({startedAt: NOW - 180 * MIN, timings, timeouts: TIMEOUTS})), null)
 assert.equal(limitDecision(input({startedAt: NOW - 180 * MIN, timings, timeouts: TIMEOUTS, runtimeMinutes: 25})), null)
 assert.equal(limitDecision(input({startedAt: NOW - 180 * MIN, timings, timeouts: TIMEOUTS, runtimeMinutes: 24})), RUNTIME_LIMIT)
})

test('with timeouts active time above the allowance stops the builder at the exact boundary', () => {
 assert.equal(limitDecision(input({timings: timeline([['active', 60]]), timeouts: TIMEOUTS})), null)
 assert.equal(limitDecision(input({timings: timeline([['active', 61]]), timeouts: TIMEOUTS})), RUNTIME_LIMIT)
 const over = timeline([
  ['active', 61],
  ['queue', 300]
 ])
 assert.equal(limitDecision(input({timings: over, timeouts: TIMEOUTS})), RUNTIME_LIMIT)
})

test('with timeouts a review child is bounded by reviewMinutes from startedAt', () => {
 const child = {reviewChild: true, timeouts: TIMEOUTS, runtimeMinutes: 10}
 assert.equal(limitDecision(input({...child, startedAt: NOW - 30 * MIN})), null)
 assert.equal(limitDecision(input({...child, startedAt: NOW - 30 * MIN - 1})), REVIEW_LIMIT)
 assert.equal(limitDecision(input({...child, startedAt: NOW - 31 * MIN, timings: timeline([['active', 1]])})), REVIEW_LIMIT)
 assert.equal(limitDecision(input({...child, startedAt: NOW - 20 * MIN, lastEventAt: NOW - 11 * MIN})), STALL_LIMIT)
 assert.equal(limitDecision(input({...child, startedAt: NOW - 20 * MIN, lastEventAt: NOW - 11 * MIN, hasAgent: false})), null)
})

test('with timeouts a waiting run without an agent never stalls', () => {
 const timings = timeline([
  ['active', 5],
  ['queue', 100]
 ])
 const waiting = input({startedAt: NOW - 105 * MIN, lastEventAt: NOW - 1000 * MIN, hasAgent: false, timings, timeouts: TIMEOUTS})
 assert.equal(limitDecision(waiting), null)
 assert.equal(limitDecision({...waiting, lastEventAt: undefined}), null)
 assert.equal(limitDecision({...waiting, hasAgent: true}), STALL_LIMIT)
})

test('with timeouts missing or unreadable timings fall back to the elapsed rule', () => {
 const unusable: unknown[] = [
  undefined,
  null,
  'spans',
  {spans: 'x'},
  {spans: [{stage: 'nap', start: 1, attempt: 1}]},
  {spans: []},
  timeline([['active', 1]], 2)
 ]
 for (const timings of unusable) {
  const label = String(JSON.stringify(timings))
  assert.equal(limitDecision(input({timings, timeouts: TIMEOUTS, startedAt: NOW - 60 * MIN})), null, label)
  assert.equal(limitDecision(input({timings, timeouts: TIMEOUTS, startedAt: NOW - 60 * MIN - 1})), RUNTIME_LIMIT, label)
  assert.equal(limitDecision(input({timings, timeouts: TIMEOUTS, startedAt: undefined})), null, label)
  assert.equal(limitDecision(input({timings, timeouts: TIMEOUTS, lastEventAt: NOW - 11 * MIN})), STALL_LIMIT, label)
  assert.equal(limitDecision(input({timings, timeouts: TIMEOUTS, lastEventAt: NOW - 11 * MIN, hasAgent: false})), null, label)
 }
})

test('waiting for the owner to answer a permission request is neither a stall nor run time', () => {
 // A request came up after 5 minutes of work and has waited for 90 minutes. Both limits are shorter than that.
 const waiting = {startedAt: NOW - 95 * MIN, lastEventAt: NOW - 90 * MIN, waiting: true, waitedMs: 90 * MIN}
 assert.equal(limitDecision(input({...waiting, waiting: false, waitedMs: 0})), RUNTIME_LIMIT)
 assert.equal(limitDecision(input(waiting)), null)
 assert.equal(limitDecision(input({...waiting, timings: timeline([['active', 95]]), timeouts: TIMEOUTS})), null)
 // Once it is answered, the work before and after it counts as before.
 const answered = {startedAt: NOW - 150 * MIN, waitedMs: 90 * MIN}
 assert.equal(limitDecision(input(answered)), null)
 assert.equal(limitDecision(input({...answered, startedAt: NOW - 150 * MIN - 1})), RUNTIME_LIMIT)
 assert.equal(limitDecision(input({...answered, startedAt: NOW - 150 * MIN - 1, timings: timeline([['active', 151]]), timeouts: TIMEOUTS})), RUNTIME_LIMIT)
 assert.equal(limitDecision(input({...answered, lastEventAt: NOW - 11 * MIN})), STALL_LIMIT)
})

test('one attempt never waits without an end', () => {
 const day = {startedAt: NOW - 24 * 60 * MIN, lastEventAt: NOW - 24 * 60 * MIN, waiting: true}
 assert.equal(limitDecision(input({...day, waitedMs: 24 * 60 * MIN})), RUNTIME_LIMIT)
 assert.equal(limitDecision(input({...day, startedAt: NOW - 8 * 60 * MIN, waitedMs: 8 * 60 * MIN})), null)
})
