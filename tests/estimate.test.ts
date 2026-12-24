import test from 'node:test'
import assert from 'node:assert/strict'
import {
 ROLES,
 accuracy,
 boardOutlook,
 confidence,
 formatOutlook,
 formatRange,
 nextAction,
 quantile,
 runOutlook,
 stageHistory,
 taskOutlook
} from '../src/shared/estimate.ts'
import type {Stage} from '../src/shared/delivery.ts'

const MIN = 60_000
const HOUR = 60 * MIN
const NOW = 1_800_000_000_000
// Minutes in queue, test, review and publish for every builder sample.
const REST = [5, 4, 6, 1]
// Builder active minutes. Stage quantiles: active 13/15/18/19 min; attempt totals 29/31/34/35 min (p25/p50/p75/p90).
const FAIR = [11, 12, 13, 14, 15, 16, 17, 18, 19, 20]

type Fields = Record<string, unknown>

function doneRun(index: number, active: number, role = 'Builder'): Fields {
 const finished = NOW - (index + 1) * HOUR
 const stages: Stage[] = role === 'Builder' ? ['active', 'queue', 'test', 'review', 'publish'] : ['active']
 const minutes = role === 'Builder' ? [active, ...REST] : [active]
 let at = finished - minutes.reduce((sum, value) => sum + value, 0) * MIN
 const spans = stages.map((stage, position) => {
  const span = {stage, start: at, end: at + minutes[position] * MIN, attempt: 1}
  at = span.end
  return span
 })
 return {id: `h${index}-${role}`, task: `done-${index}`, role, status: 'Succeeded', live: false, finished, timings: {spans}}
}

function history(actives: number[], role = 'Builder'): Fields[] {
 return actives.map((active, index) => doneRun(index, active, role))
}

function liveRun(id: string, taskId: string, stage: Stage, ago: number, extra: Fields = {}): Fields {
 return {id, task: taskId, role: 'Builder', status: 'Running', live: true, attempt: 1, timings: {spans: [{stage, start: NOW - ago, attempt: 1}]}, ...extra}
}

function task(id: string, extra: Fields = {}): Fields {
 return {id, title: id, status: 'Planned', profile: 'Developer', priority: 0, parent: '', depends: [], ...extra}
}

function makeBoard(tasks: Fields[], runs: Fields[], extra: Fields = {}): Fields {
 return {name: 'demo', paused: false, budget: 0, used: 0, parallel: false, slots: 1, auto: tasks.map(item => item.id), tasks, runs, ...extra}
}

// Two independent queued builder tasks on a project with two slots and fair builder history.
function queueBoard(extra: Fields = {}, runs: Fields[] = history(FAIR), tasks: Fields[] = [task('A'), task('B')]): Fields {
 return makeBoard(tasks, runs, {parallel: true, slots: 2, ...extra})
}

function must<T>(value: T | null | undefined): T {
 if (value === null || value === undefined) assert.fail('expected a value')
 return value
}

function minutes(low: number, high: number) {
 return {lowMs: low * MIN, highMs: high * MIN}
}

function trap(): never {
 throw new Error('boom')
}

function throwing(key: string, base: object = {}): object {
 return Object.defineProperty(base, key, {enumerable: true, get: trap})
}

function deepFreeze<T>(value: T): T {
 if (typeof value === 'object' && value !== null) {
  for (const item of Object.values(value)) deepFreeze(item)
  Object.freeze(value)
 }
 return value
}

test('quantiles use the nearest rank on sorted values', () => {
 const values = [50, 15, 40, 20, 35]
 assert.equal(quantile(values, 0), 15)
 assert.equal(quantile(values, 25), 20)
 assert.equal(quantile(values, 50), 35)
 assert.equal(quantile(values, 75), 40)
 assert.equal(quantile(values, 90), 50)
 assert.equal(quantile(values, 100), 50)
 assert.deepEqual(values, [50, 15, 40, 20, 35], 'the input is not sorted in place')
 assert.equal(quantile([], 50), 0)
 assert.equal(quantile([3, Number.NaN, 1, 2], 50), 2)
 const thirty = Array.from({length: 30}, (_, index) => index + 1)
 assert.equal(quantile(thirty, 90), 27, '0.9 * 30 is not an exact float, the rank must still be 27')
 assert.equal(quantile(thirty, 25), 8)
})

test('stage history keeps finished, succeeded main runs with timings, newest first up to the limit', () => {
 const runs = [
  ...history(FAIR),
  {...doneRun(20, 99), id: 'failed', status: 'Failed'},
  {...doneRun(21, 99), id: 'live', live: true},
  {...doneRun(22, 99), id: 'child', parentRun: 'h0-Builder'},
  {...doneRun(23, 99), id: 'turn', conversationTurn: true},
  {...doneRun(24, 99), id: 'untimed', timings: undefined},
  {...doneRun(25, 99), id: 'unfinished', finished: undefined},
  ...history([30, 40, 50], 'Reviewer')
 ]
 const board = makeBoard([], runs)
 const all = stageHistory(board)
 assert.equal(all.Builder.samples, 10)
 assert.deepEqual(all.Builder.stats.active, {n: 10, p25: 13 * MIN, p50: 15 * MIN, p75: 18 * MIN, p90: 19 * MIN})
 assert.deepEqual(all.Builder.stats.queue, {n: 10, p25: 5 * MIN, p50: 5 * MIN, p75: 5 * MIN, p90: 5 * MIN})
 assert.deepEqual(all.Builder.stats.install, {n: 10, p25: 0, p50: 0, p75: 0, p90: 0})
 assert.deepEqual(all.Builder.total, {n: 10, p25: 29 * MIN, p50: 31 * MIN, p75: 34 * MIN, p90: 35 * MIN})
 assert.equal(all.Reviewer.samples, 3)
 assert.deepEqual(all.Reviewer.stats.active, {n: 3, p25: 30 * MIN, p50: 40 * MIN, p75: 50 * MIN, p90: 50 * MIN})
 assert.equal(all.Researcher.samples, 0)
 assert.deepEqual(all.Researcher.stats.review, {n: 0, p25: 0, p50: 0, p75: 0, p90: 0})
 const newest = stageHistory(board, 4)
 assert.equal(newest.Builder.samples, 4)
 assert.deepEqual(newest.Builder.stats.active, {n: 4, p25: 11 * MIN, p50: 12 * MIN, p75: 13 * MIN, p90: 14 * MIN})
 assert.deepEqual(stageHistory(makeBoard([], [...runs].reverse()), 4), newest, 'order comes from finish times, not board order')
 assert.equal(stageHistory(board, 0).Builder.samples, 0)
})

test('confidence thresholds', () => {
 const cases: [number, string][] = [
  [0, 'none'],
  [2, 'none'],
  [3, 'sparse'],
  [7, 'sparse'],
  [8, 'fair'],
  [19, 'fair'],
  [20, 'good'],
  [500, 'good'],
  [Number.NaN, 'none'],
  [-4, 'none']
 ]
 for (const [n, level] of cases) assert.equal(confidence(n), level, `n = ${n}`)
})

test('a live builder in each stage gets the rest of that stage plus the stages ahead', () => {
 const cases: [Stage, number, number, number, string][] = [
  ['active', 2 * MIN, 27 * MIN, 32 * MIN, 'Working'],
  ['install', 3 * MIN, 29 * MIN, 35 * MIN, 'Installing dependencies'],
  ['queue', 2 * MIN, 14 * MIN, 14 * MIN, 'Waiting for integration'],
  ['test', MIN, 10 * MIN, 10 * MIN, 'Testing the combined revision'],
  // Older runs took no pictures, so only the smallest bound of an open stage is added.
  ['pictures', 10_000, 7 * MIN, 8 * MIN, 'Taking pictures'],
  ['review', 2 * MIN, 5 * MIN, 5 * MIN, 'In independent review'],
  ['publish', 30_000, 30_000, MIN, 'Publishing']
 ]
 for (const [stage, ago, low, high, label] of cases) {
  const board = makeBoard([task('T', {status: 'Running'})], [liveRun('L', 'T', stage, ago), ...history(FAIR)])
  const outlook = must(runOutlook(board, 'L', NOW))
  assert.equal(outlook.stage, stage)
  assert.equal(outlook.task, 'T')
  assert.equal(outlook.role, 'Builder')
  assert.equal(outlook.stageElapsedMs, ago, stage)
  assert.equal(must(outlook.totals)[stage], ago, stage)
  assert.deepEqual(outlook.remaining, {lowMs: low, highMs: high}, stage)
  assert.equal(outlook.blocking, 'none')
  assert.equal(outlook.blockingLabel, label)
  assert.equal(outlook.confidence, 'fair')
  assert.equal(outlook.samples, 10)
  assert.deepEqual(taskOutlook(board, 'T', NOW), outlook, 'a task with a live run gets the run outlook')
 }
 const working = must(runOutlook(makeBoard([task('T', {status: 'Running'})], [liveRun('L', 'T', 'active', 2 * MIN), ...history(FAIR)]), 'L', NOW))
 assert.equal(working.next, 'Integration starts when the agent finishes')
 assert.deepEqual(formatOutlook(working), {estimate: 'Est. 27-32 min', detail: 'Working'})
 const researcher = {...liveRun('R', 'T', 'active', 10 * MIN), role: 'Researcher'}
 const research = must(runOutlook(makeBoard([task('T', {status: 'Running', profile: 'Researcher'})], [researcher, ...history(FAIR, 'Researcher')]), 'R', NOW))
 assert.deepEqual(research.remaining, minutes(3, 8), 'a researcher has no integration stages ahead')
 assert.equal(research.next, 'The report arrives when the agent finishes')
})

test('an overrun stage adds nothing to the low bound and is never shown as finished', () => {
 const board = makeBoard([task('T', {status: 'Running'})], [liveRun('L', 'T', 'review', 30 * MIN), ...history(FAIR)])
 const outlook = must(runOutlook(board, 'L', NOW))
 assert.deepEqual(outlook.remaining, minutes(1, 2))
 assert.deepEqual(formatOutlook(outlook), {estimate: 'Est. 1-2 min', detail: 'In independent review'})
 const last = must(runOutlook(makeBoard([task('T', {status: 'Running'})], [liveRun('L', 'T', 'publish', 10 * MIN), ...history(FAIR)]), 'L', NOW))
 const remaining = must(last.remaining)
 assert.equal(remaining.lowMs, 0)
 assert.ok(remaining.highMs >= MIN, 'the open stage keeps a positive high bound')
 assert.equal(formatOutlook(last).estimate, 'Est. under 1 min')
})

test('a run waiting at position 2 of 5 reports its place in the integration queue', () => {
 const wait = {reason: 'integration-queue', since: NOW - MIN, position: 2, of: 5}
 const board = makeBoard([task('T', {status: 'Running'})], [liveRun('L', 'T', 'queue', 2 * MIN, {wait}), ...history(FAIR)])
 const outlook = must(runOutlook(board, 'L', NOW))
 assert.equal(outlook.queuePosition, 2)
 assert.equal(outlook.queueOf, 5)
 assert.equal(outlook.blocking, 'integration-queue')
 assert.equal(outlook.blockingLabel, 'Waiting for integration')
 assert.equal(outlook.next, 'One run integrates before this one')
 assert.deepEqual(outlook.remaining, minutes(14, 14))
 assert.deepEqual(formatOutlook(outlook), {estimate: 'Est. 14 min', detail: 'Waiting for integration (2 of 5)'})
 assert.equal(nextAction({...outlook, queuePosition: 3}), 'Two runs integrate before this one')
 assert.equal(nextAction({...outlook, queuePosition: 1}), 'Integrates next')
 assert.equal(nextAction({...outlook, queuePosition: 12}), '11 runs integrate before this one')
 assert.equal(nextAction({...outlook, queuePosition: null}), 'Integrates when the queue reaches it')
 const slot = {reason: 'review-slot', since: NOW - MIN}
 const review = must(runOutlook(makeBoard([task('T', {status: 'Running'})], [liveRun('L', 'T', 'review', MIN, {wait: slot}), ...history(FAIR)]), 'L', NOW))
 assert.equal(review.blockingLabel, 'Waiting for a review slot')
 assert.equal(review.next, 'Independent review starts when a review slot is free')
 const asking = must(
  runOutlook(makeBoard([task('T', {status: 'Running'})], [liveRun('L', 'T', 'active', MIN, {status: 'Awaiting approval'}), ...history(FAIR)]), 'L', NOW)
 )
 assert.equal(asking.blocking, 'approval')
 assert.equal(asking.remaining, null)
 assert.equal(asking.next, 'Approve or decline the request in Project → Attention')
})

test('a paused queue, an exhausted budget and missing history give no estimate with the right label', () => {
 const base = boardOutlook(queueBoard(), NOW)
 assert.deepEqual(base, {
  running: 0,
  queued: 2,
  waitingToIntegrate: 0,
  blocked: 0,
  paused: false,
  held: false,
  remaining: minutes(29, 34),
  confidence: 'fair',
  label: 'Est. 29-34 min'
 })

 const paused = boardOutlook(queueBoard({paused: true}), NOW)
 assert.equal(paused.remaining, null)
 assert.equal(paused.label, 'Queue paused')
 assert.equal(paused.paused, true)
 assert.equal(paused.queued, 2)
 const pausedTask = must(taskOutlook(queueBoard({paused: true}), 'A', NOW))
 assert.equal(pausedTask.stage, 'planned')
 assert.equal(pausedTask.blocking, 'paused')
 assert.equal(pausedTask.remaining, null)
 assert.equal(pausedTask.next, 'Resume the queue to continue')
 assert.deepEqual(formatOutlook(pausedTask), {estimate: 'No estimate yet', detail: 'Paused (1 of 2)'})

 const spent = boardOutlook(queueBoard({budget: 1000, used: 1000}), NOW)
 assert.equal(spent.remaining, null)
 assert.equal(spent.label, 'Token limit reached')
 const spentTask = must(taskOutlook(queueBoard({budget: 1000, used: 1000}), 'B', NOW))
 assert.equal(spentTask.blocking, 'budget')
 assert.equal(spentTask.blockingLabel, 'Waiting for budget')
 assert.equal(spentTask.remaining, null)
 assert.equal(spentTask.next, 'Raise the token limit to continue')

 for (const runs of [[], history([11, 12])]) {
  const unknown = boardOutlook(queueBoard({}, runs), NOW)
  assert.equal(unknown.remaining, null)
  assert.equal(unknown.label, 'Not enough history yet')
  assert.equal(unknown.confidence, 'none')
  const fresh = must(taskOutlook(queueBoard({}, runs), 'A', NOW))
  assert.equal(fresh.remaining, null)
  assert.equal(fresh.confidence, 'none')
  assert.equal(formatOutlook(fresh).estimate, 'No estimate yet')
 }

 assert.deepEqual(boardOutlook(queueBoard({paused: false}), NOW), base, 'resuming the queue restores the estimate')
 assert.equal(boardOutlook(makeBoard([], history(FAIR)), NOW).label, 'Nothing queued')
})

test('a failure blocks its dependents and removes them from the makespan', () => {
 const failedRun = {
  id: 'F-run',
  task: 'F',
  role: 'Builder',
  status: 'Failed',
  live: false,
  finished: NOW - MIN,
  timings: {
   spans: [
    {stage: 'active', start: NOW - 13 * MIN, end: NOW - 3 * MIN, attempt: 1},
    {stage: 'queue', start: NOW - 3 * MIN, end: NOW - MIN, attempt: 1}
   ]
  }
 }
 const chain = (status: string) => [task('A'), task('F', {status}), task('B', {depends: ['F']}), task('C', {depends: ['B']})]
 const failed = makeBoard(chain('Failed'), [failedRun, ...history(FAIR)])
 const after = boardOutlook(failed, NOW)
 assert.equal(after.blocked, 3)
 assert.equal(after.queued, 1)
 assert.deepEqual(after.remaining, minutes(29, 34))

 const retried = boardOutlook(makeBoard(chain('Planned'), [failedRun, ...history(FAIR)]), NOW)
 assert.equal(retried.blocked, 0)
 assert.equal(retried.queued, 4)
 assert.deepEqual(retried.remaining, minutes(116, 136), 'the same board before the failure, or after a retry, counts the whole chain')

 const broken = must(taskOutlook(failed, 'F', NOW))
 assert.equal(broken.stage, 'blocked')
 assert.equal(broken.blocking, 'failed')
 assert.equal(broken.blockingLabel, 'Failed')
 assert.equal(broken.run, 'F-run')
 assert.equal(broken.remaining, null)
 assert.equal(broken.next, 'Inspect the run and retry the merge')
 assert.deepEqual(runOutlook(failed, 'F-run', NOW), broken)
 const early = {...failedRun, timings: {spans: [{stage: 'active', start: NOW - 13 * MIN, end: NOW - MIN, attempt: 1}]}}
 assert.equal(must(runOutlook(makeBoard(chain('Failed'), [early]), 'F-run', NOW)).next, 'Inspect the run and retry it')

 for (const id of ['B', 'C']) {
  const waiting = must(taskOutlook(failed, id, NOW))
  assert.equal(waiting.stage, 'blocked', id)
  assert.equal(waiting.blocking, 'prerequisite', id)
  assert.equal(waiting.remaining, null, id)
  assert.equal(waiting.next, 'Fix the blocked prerequisite first')
 }
 const free = must(taskOutlook(failed, 'A', NOW))
 assert.equal(free.stage, 'planned')
 assert.deepEqual(free.remaining, minutes(29, 34))

 const approvalRun = {id: 'G-run', task: 'G', role: 'Builder', status: 'Awaiting approval', live: false}
 const asking = makeBoard([task('G', {status: 'Awaiting approval'}), task('H', {depends: ['G']})], [approvalRun, ...history(FAIR)])
 const pending = must(taskOutlook(asking, 'G', NOW))
 assert.equal(pending.stage, 'blocked')
 assert.equal(pending.blocking, 'approval')
 assert.equal(pending.blockingLabel, 'Waiting for approval')
 assert.equal(pending.remaining, null)
 assert.equal(pending.next, 'Approve or decline the request in Project → Attention')
 assert.equal(must(taskOutlook(asking, 'H', NOW)).blocking, 'prerequisite')
 const stuck = boardOutlook(asking, NOW)
 assert.equal(stuck.blocked, 2)
 assert.equal(stuck.remaining, null)
 assert.equal(stuck.label, 'Blocked work needs attention')
})

test('more queued work, fewer slots and live runs change the estimate', () => {
 const base = must(boardOutlook(queueBoard(), NOW).remaining)
 const more = must(boardOutlook(queueBoard({}, history(FAIR), [task('A'), task('B'), task('C')]), NOW).remaining)
 const fewer = must(boardOutlook(queueBoard({slots: 1}), NOW).remaining)
 assert.deepEqual(more, minutes(58, 68))
 assert.deepEqual(fewer, minutes(58, 68))
 assert.ok(more.lowMs > base.lowMs && more.highMs > base.highMs)
 assert.ok(fewer.lowMs > base.lowMs && fewer.highMs > base.highMs)

 const busy = boardOutlook(
  queueBoard({}, [liveRun('L', 'X', 'review', 2 * MIN), ...history(FAIR)], [task('A'), task('B'), task('X', {status: 'Running'})]),
  NOW
 )
 assert.equal(busy.running, 0)
 assert.equal(busy.waitingToIntegrate, 1)
 assert.equal(busy.queued, 2)
 assert.deepEqual(busy.remaining, minutes(34, 39), 'the second task waits for the live run to free its slot')

 const ordered = queueBoard({slots: 1}, history(FAIR), [task('A'), task('B', {priority: 5})])
 const first = must(taskOutlook(ordered, 'B', NOW))
 const second = must(taskOutlook(ordered, 'A', NOW))
 assert.equal(first.queuePosition, 1)
 assert.equal(second.queuePosition, 2)
 assert.equal(second.queueOf, 2)
 assert.deepEqual(first.remaining, minutes(29, 34))
 assert.deepEqual(second.remaining, minutes(58, 68))
 assert.equal(first.next, 'Starts when the scheduler reaches it')
})

test('fewer samples from the same distribution give a wider, rough range', () => {
 const sample = [11, 13, 15, 17, 19]
 const small = boardOutlook(queueBoard({slots: 1}, history(sample), [task('A')]), NOW)
 const large = boardOutlook(queueBoard({slots: 1}, history([...sample, ...sample]), [task('A')]), NOW)
 assert.equal(small.confidence, 'sparse')
 assert.equal(large.confidence, 'fair')
 assert.deepEqual(small.remaining, {lowMs: 14.5 * MIN, highMs: 35 * MIN})
 assert.deepEqual(large.remaining, minutes(29, 33))
 const width = (range: {lowMs: number; highMs: number} | null) => must(range).highMs - must(range).lowMs
 assert.ok(width(small.remaining) > width(large.remaining))
 assert.equal(small.label, 'Est. 14-35 min (rough)')
 assert.equal(large.label, 'Est. 29-33 min')

 const live = must(runOutlook(makeBoard([task('T', {status: 'Running'})], [liveRun('L', 'T', 'queue', 2 * MIN), ...history(sample)]), 'L', NOW))
 assert.deepEqual(live.remaining, minutes(6, 14))
 assert.equal(formatOutlook(live).estimate, 'Est. 6-14 min (rough)')
})

test('a planned task reports blocking reasons in scheduler order', () => {
 const options = {paused: true, used: 10, depend: 'Planned', scope: 'src/a/b.ts', parallel: false, delivery: true, profile: 'Developer'}
 const blocking = (change: Partial<typeof options>) => {
  const o = {...options, ...change}
  const tasks = [task('T', {scope: 'src/a', depends: ['D'], profile: o.profile}), task('D', {status: o.depend}), task('X', {status: 'Running'})]
  const runs = [liveRun('L', 'X', 'queue', MIN, {scope: o.scope}), ...history(FAIR)]
  const extra: Fields = {paused: o.paused, budget: 10, used: o.used, parallel: o.parallel, slots: 2}
  if (o.delivery) extra.delivery = {schedule: {unlockFirst: true, backpressure: 1}}
  const outlook = must(taskOutlook(makeBoard(tasks, runs, extra), 'T', NOW))
  return [outlook.blocking, outlook.blockingLabel, outlook.next]
 }
 assert.deepEqual(blocking({}), ['paused', 'Paused', 'Resume the queue to continue'])
 assert.deepEqual(blocking({paused: false}), ['budget', 'Waiting for budget', 'Raise the token limit to continue'])
 assert.deepEqual(blocking({paused: false, used: 0}), ['prerequisite', 'Waiting for a prerequisite', 'Starts after its prerequisites succeed'])
 const ready = {paused: false, used: 0, depend: 'Succeeded'}
 assert.deepEqual(blocking(ready), ['scope-overlap', 'Waiting for overlapping work', 'Starts when overlapping work finishes'])
 assert.deepEqual(blocking({...ready, scope: 'docs'}), ['slots', 'Waiting for a free slot', 'Starts when an agent slot is free'])
 assert.deepEqual(blocking({...ready, scope: 'docs', parallel: true}), [
  'backpressure',
  'Holding while the queue is full',
  'Starts when the integration queue drains'
 ])
 assert.deepEqual(blocking({...ready, scope: 'docs', parallel: true, delivery: false}), ['none', 'Queued', 'Starts when the scheduler reaches it'])
 // The scheduler holds only builders while the integration queue is full, and checks overlaps only for builders.
 for (const profile of ['Reviewer', 'Researcher']) {
  assert.deepEqual(blocking({...ready, scope: 'docs', parallel: true, profile}), ['none', 'Queued', 'Starts when the scheduler reaches it'], profile)
  assert.deepEqual(blocking({...ready, parallel: true, profile}), ['none', 'Queued', 'Starts when the scheduler reaches it'], profile)
 }

 const unqueued = must(taskOutlook(makeBoard([task('T')], history(FAIR), {auto: []}), 'T', NOW))
 assert.equal(unqueued.queued, false)
 assert.equal(unqueued.blockingLabel, 'Not queued')
 assert.equal(unqueued.remaining, null)
 assert.equal(unqueued.next, 'Add it to the queue to start it')
})

test('verification nodes are queued like the scheduler queues them and take no agent time', () => {
 const gated = queueBoard({}, history(FAIR), [task('V', {kind: 'verification'}), task('B', {depends: ['V']})])
 assert.deepEqual(boardOutlook(gated, NOW), {
  running: 0,
  queued: 2,
  waitingToIntegrate: 0,
  blocked: 0,
  paused: false,
  held: false,
  remaining: minutes(29, 34),
  confidence: 'fair',
  label: 'Est. 29-34 min'
 })
 const check = must(taskOutlook(gated, 'V', NOW))
 assert.equal(check.stage, 'planned')
 assert.equal(check.role, null)
 assert.equal(check.queued, true)
 assert.equal(check.blocking, 'none')
 assert.equal(check.blockingLabel, 'Queued')
 assert.equal(check.queuePosition, 1)
 assert.equal(check.queueOf, 2)
 assert.deepEqual(check.remaining, minutes(0, 0))
 assert.equal(check.next, 'Starts when the scheduler reaches it')
 const after = must(taskOutlook(gated, 'B', NOW))
 assert.equal(after.stage, 'planned')
 assert.equal(after.blocking, 'prerequisite')
 assert.deepEqual(after.remaining, minutes(29, 34))

 // A verification node first in line waits until nothing runs and holds the queue behind it.
 const busy = queueBoard(
  {},
  [liveRun('L', 'X', 'active', 2 * MIN), ...history(FAIR)],
  [task('X', {status: 'Running'}), task('V', {kind: 'verification'}), task('A')]
 )
 const held = boardOutlook(busy, NOW)
 assert.equal(held.running, 1)
 assert.equal(held.queued, 2)
 assert.equal(held.blocked, 0)
 assert.deepEqual(held.remaining, minutes(56, 66))
 const waiting = must(taskOutlook(busy, 'V', NOW))
 assert.equal(waiting.blocking, 'slots')
 assert.deepEqual(waiting.remaining, minutes(27, 32))
 assert.deepEqual(must(taskOutlook(busy, 'A', NOW)).remaining, minutes(56, 66))

 // A live verification run counts as running work, not as work waiting to integrate.
 const checking = {id: 'VR', task: 'V0', role: 'Verification', status: 'Running', live: true, phase: 'Testing combined revision'}
 const live = boardOutlook(queueBoard({}, [checking, ...history(FAIR)], [task('V0', {kind: 'verification', status: 'Running'}), task('A')]), NOW)
 assert.equal(live.running, 1)
 assert.equal(live.waitingToIntegrate, 0)
 assert.equal(live.queued, 1)
 assert.deepEqual(live.remaining, minutes(29, 34))

 const alone = boardOutlook(queueBoard({}, history(FAIR), [task('V', {kind: 'verification'})]), NOW)
 assert.equal(alone.queued, 1)
 assert.equal(alone.remaining, null)
 assert.equal(alone.label, 'Not enough history yet')
})

test('profile scopes, default slots and retry delays follow the scheduler', () => {
 const overlapping = (team: Fields[], scope: string) => {
  const tasks = [task('T', {scope}), task('X', {status: 'Running'})]
  const runs = [liveRun('L', 'X', 'active', MIN, {scope: 'src/a/b.ts'}), ...history(FAIR)]
  return must(taskOutlook(makeBoard(tasks, runs, {parallel: true, slots: 2, team: {profiles: team}}), 'T', NOW)).blocking
 }
 const developer = (scope: string) => [{name: 'Developer', role: 'Builder', scope}]
 assert.equal(overlapping(developer('src/a'), ''), 'scope-overlap', 'a task without a scope uses its profile scope')
 assert.equal(overlapping(developer('src/a'), 'docs'), 'none', 'the task scope wins over the profile scope')
 assert.equal(overlapping(developer(''), ''), 'none')
 assert.equal(overlapping([], ''), 'none')

 const three = [task('A'), task('B'), task('C')]
 assert.deepEqual(boardOutlook(queueBoard({slots: undefined}, history(FAIR), three), NOW).remaining, minutes(29, 34), 'parallel without slots uses 4')
 assert.deepEqual(boardOutlook(queueBoard({slots: undefined, parallel: false}, history(FAIR), three), NOW).remaining, minutes(87, 102))

 const delayed = queueBoard({}, history(FAIR), [task('A', {status: 'Retrying', retryAt: NOW + 10 * MIN}), task('B')])
 const retry = must(taskOutlook(delayed, 'A', NOW))
 assert.equal(retry.blocking, 'retry-delay')
 assert.equal(retry.blockingLabel, 'Waiting to retry')
 assert.equal(retry.next, 'Retries automatically after a short delay')
 assert.deepEqual(retry.remaining, minutes(39, 44))
 assert.deepEqual(must(taskOutlook(delayed, 'B', NOW)).remaining, minutes(29, 34))
 assert.deepEqual(boardOutlook(delayed, NOW).remaining, minutes(39, 44))
 const later = NOW + 10 * MIN
 assert.equal(must(taskOutlook(delayed, 'A', later)).blocking, 'none')
 assert.deepEqual(boardOutlook(delayed, later).remaining, minutes(29, 34), 'once the delay passes the task can start at once')
})

test('malformed boards return safe unknown values and never throw', () => {
 const hostile = new Proxy({}, {get: trap, has: trap, ownKeys: trap, getOwnPropertyDescriptor: trap, getPrototypeOf: trap})
 const {proxy: revoked, revoke} = Proxy.revocable({}, {})
 revoke()
 const junk: unknown[] = [
  undefined,
  null,
  [],
  [1, 2],
  42,
  'board',
  {},
  {tasks: 'nope', runs: {}},
  throwing('tasks'),
  throwing('runs'),
  hostile,
  revoked,
  {tasks: [hostile, revoked, null], runs: [hostile, revoked, 7]}
 ]
 for (const [index, value] of junk.entries()) {
  const message = `junk value ${index}`
  const known = stageHistory(value)
  for (const role of ROLES) assert.equal(known[role].samples, 0, message)
  const board = boardOutlook(value, NOW)
  assert.equal(board.remaining, null, message)
  assert.equal(board.running + board.queued + board.blocked + board.waitingToIntegrate, 0, message)
  assert.equal(runOutlook(value, 'r', NOW), null, message)
  assert.equal(taskOutlook(value, 't', NOW), null, message)
  assert.equal(typeof nextAction(value), 'string', message)
  assert.deepEqual(formatOutlook(value), {estimate: 'No estimate yet', detail: 'Unknown'}, message)
 }

 const odd = {
  tasks: [null, throwing('status', {id: 'bad'}), {id: 'T', status: 'Planned', depends: 'x', priority: 'high'}],
  runs: [throwing('live', {id: 'boom'}), {id: 'r', live: true, phase: 'Implementing', timings: {spans: 'bad'}, wait: {reason: 'nope'}}]
 }
 const run = must(runOutlook(odd, 'r', NOW))
 assert.equal(run.stage, 'active')
 assert.equal(run.role, null)
 assert.equal(run.stageElapsedMs, null)
 assert.equal(run.totals, null)
 assert.equal(run.remaining, null)
 assert.equal(run.queuePosition, null)
 assert.equal(run.blocking, 'none')
 assert.equal(run.confidence, 'none')
 const planned = must(taskOutlook(odd, 'T', NOW))
 assert.equal(planned.stage, 'planned')
 assert.equal(planned.role, null)
 assert.equal(planned.remaining, null)
 assert.equal(boardOutlook(odd, NOW).label, 'Not enough history yet')

 // A 3.7 board: no timings, waits or delivery settings anywhere.
 const legacy = makeBoard(
  [task('T', {status: 'Running'})],
  [
   {id: 'L', task: 'T', role: 'Builder', status: 'Running', live: true, phase: 'Testing combined revision'},
   {id: 'old', task: 'done', role: 'Builder', status: 'Succeeded', live: false, finished: NOW - HOUR}
  ]
 )
 const old = must(runOutlook(legacy, 'L', NOW))
 assert.equal(old.stage, 'test')
 assert.equal(old.stageElapsedMs, null)
 assert.equal(old.totals, null)
 assert.equal(old.remaining, null)
 assert.equal(old.samples, 0)
 assert.equal(stageHistory(legacy).Builder.samples, 0)
 assert.equal(runOutlook(legacy, 'missing', NOW), null)
 assert.equal(taskOutlook(legacy, 'missing', NOW), null)
 assert.equal(must(runOutlook(queueBoard({}, [liveRun('L', 'A', 'active', MIN), ...history(FAIR)]), 'L', Number.NaN)).stageElapsedMs, null)
})

test('formatRange stays compact at every magnitude', () => {
 const cases: [number, number, string][] = [
  [0, 0, 'under 1 min'],
  [0, 59_999, 'under 1 min'],
  [30_000, 30_000, 'under 1 min'],
  [0, MIN, 'under 1 min'],
  [30_000, 5 * MIN, 'under 5 min'],
  [MIN, 2 * MIN, '1-2 min'],
  [5 * MIN, 10 * MIN, '5-10 min'],
  [5 * MIN + 1, 10 * MIN - 1, '5-10 min'],
  [10 * MIN, 5 * MIN, '5-10 min'],
  [5 * MIN, 5 * MIN, '5 min'],
  [90_000, 90_000, '2 min'],
  [45 * MIN, 70 * MIN, '45 min-1 h 10 min'],
  [59 * MIN, 61 * MIN, '59 min-1 h 5 min'],
  [60 * MIN, 60 * MIN, '1 h'],
  [70 * MIN, 100 * MIN, '1 h 10 min-1 h 40 min'],
  [2 * HOUR, 3 * HOUR, '2 h-3 h'],
  [26 * HOUR, 26 * HOUR, '26 h'],
  [Number.NaN, 5 * MIN, 'unknown'],
  [0, Number.POSITIVE_INFINITY, 'unknown']
 ]
 for (const [low, high, expected] of cases) assert.equal(formatRange(low, high), expected, `${low}-${high}`)
})

test('accuracy counts hits and measures the distance to the nearest bound', () => {
 assert.deepEqual(
  accuracy([
   {lowMs: 10, highMs: 20, actualMs: 15},
   {lowMs: 10, highMs: 20, actualMs: 10},
   {lowMs: 10, highMs: 20, actualMs: 4},
   {lowMs: 10, highMs: 20, actualMs: 26}
  ]),
  {total: 4, within: 2, share: 0.5, meanAbsErrorMs: 3}
 )
 assert.deepEqual(accuracy([{lowMs: 10, highMs: 20, actualMs: 20}]), {total: 1, within: 1, share: 1, meanAbsErrorMs: 0})
 assert.deepEqual(accuracy([{lowMs: 10, highMs: 20, actualMs: 2}]), {total: 1, within: 0, share: 0, meanAbsErrorMs: 8})
 assert.deepEqual(accuracy([{lowMs: 10, highMs: 20, actualMs: 32}]), {total: 1, within: 0, share: 0, meanAbsErrorMs: 12})
 assert.deepEqual(accuracy([]), {total: 0, within: 0, share: null, meanAbsErrorMs: null})
 assert.deepEqual(accuracy([{lowMs: Number.NaN, highMs: 20, actualMs: 5}]), {total: 0, within: 0, share: null, meanAbsErrorMs: null})
})

test('identical inputs give identical outputs and the board is never mutated', () => {
 const wait = {reason: 'integration-queue', since: NOW - MIN, position: 1, of: 1}
 const make = () =>
  queueBoard({}, [liveRun('L', 'X', 'queue', 2 * MIN, {wait}), ...history(FAIR)], [task('A'), task('B', {depends: ['A']}), task('X', {status: 'Running'})])
 const outputs = (board: unknown) => [boardOutlook(board, NOW), taskOutlook(board, 'B', NOW), runOutlook(board, 'L', NOW), stageHistory(board)]
 const board = make()
 const before = JSON.stringify(board)
 const first = outputs(board)
 assert.deepEqual(outputs(board), first)
 assert.deepEqual(outputs(make()), first)
 assert.deepEqual(outputs(structuredClone(board)), first)
 assert.equal(JSON.stringify(board), before)
 assert.deepEqual(outputs(deepFreeze(make())), first, 'a frozen board gives the same results')
 assert.ok(must(boardOutlook(board, NOW).remaining).lowMs > 0)
})
