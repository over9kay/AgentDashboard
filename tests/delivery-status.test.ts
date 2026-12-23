import test from 'node:test'
import assert from 'node:assert/strict'
import {deliveryStatus} from '../src/features/mission-map/delivery-status.ts'
import type {Part} from '../src/features/mission-map/delivery-status.ts'
import {stageHistory} from '../src/shared/estimate.ts'
import type {Stage} from '../src/shared/delivery.ts'

const MIN = 60_000
const HOUR = 60 * MIN
const NOW = 1_800_000_000_000
// Minutes in queue, test, review and publish for every builder sample.
const REST = [5, 4, 6, 1]
// Builder active minutes. Attempt totals are 29 min at p25 and 34 min at p75.
const FAIR = [11, 12, 13, 14, 15, 16, 17, 18, 19, 20]
const GOOD = [...FAIR, ...FAIR]
const SPARSE = [11, 13, 15, 17, 19]
const HOLD = {reason: 'backpressure', since: NOW - MIN}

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

function liveRun(id: string, stage: Stage, extra: Fields = {}): Fields {
 const timings = {spans: [{stage, start: NOW - MIN, attempt: 1}]}
 return {id, task: `task-${id}`, role: 'Builder', status: 'Running', live: true, attempt: 1, timings, ...extra}
}

function task(id: string, extra: Fields = {}): Fields {
 return {id, title: id, status: 'Planned', profile: 'Developer', priority: 0, parent: '', depends: [], ...extra}
}

function makeBoard(tasks: Fields[], runs: Fields[], extra: Fields = {}): Fields {
 return {name: 'demo', paused: false, budget: 0, used: 0, parallel: true, slots: 4, auto: tasks.map(item => item.id), tasks, runs, ...extra}
}

function partsOf(board: unknown): Part[] {
 return deliveryStatus(board, NOW)?.parts ?? []
}

function partOf(board: unknown, key: Part['key']): Part | undefined {
 return partsOf(board).find(part => part.key === key)
}

function keysOf(board: unknown): string[] {
 return partsOf(board).map(part => part.key)
}

function trap(): never {
 throw new Error('boom')
}

function throwing(key: string, base: object = {}): object {
 return Object.defineProperty(base, key, {enumerable: true, get: trap})
}

test('idle, missing and older boards have no status', () => {
 assert.equal(deliveryStatus(undefined, NOW), null)
 assert.equal(deliveryStatus(null, NOW), null)
 assert.equal(deliveryStatus(makeBoard([], []), NOW), null)
 assert.equal(deliveryStatus(makeBoard([], history(GOOD)), NOW), null, 'finished work alone is idle')
 assert.equal(deliveryStatus(makeBoard([], history(GOOD), {paused: true, hold: HOLD}), NOW), null, 'an idle board stays quiet while paused or held')
 assert.equal(deliveryStatus(makeBoard([task('A')], history(GOOD), {auto: []}), NOW), null, 'a planned task nobody queued is idle')

 const older = makeBoard(
  [task('A'), task('T', {status: 'Running'})],
  [
   {id: 'L', task: 'T', role: 'Builder', status: 'Running', live: true, phase: 'Independent review'},
   {id: 'old', task: 'done', role: 'Builder', status: 'Succeeded', live: false, finished: NOW - HOUR}
  ]
 )
 assert.equal(deliveryStatus(older, NOW), null, 'no run carries timings or a wait record')
 assert.equal(deliveryStatus({...older, paused: true}, NOW), null)
})

test('integration counts leave out empty steps', () => {
 const cases: [Fields[], string][] = [
  [[liveRun('a', 'queue'), liveRun('b', 'queue'), liveRun('c', 'review')], '2 waiting · 1 in review'],
  [[liveRun('a', 'test')], '1 testing'],
  [[liveRun('a', 'test'), liveRun('b', 'publish')], '1 testing · 1 publishing'],
  [[liveRun('a', 'review', {wait: {reason: 'review-slot', since: NOW - MIN}})], '1 waiting'],
  [[liveRun('a', 'active', {timings: undefined, wait: {reason: 'integration-queue', since: NOW - MIN, position: 1, of: 1}})], '1 waiting'],
  [[liveRun('a', 'queue'), liveRun('b', 'test'), liveRun('c', 'review'), liveRun('d', 'publish')], '1 waiting · 1 testing · 1 review · 1 publish']
 ]
 for (const [runs, expected] of cases) {
  const part = partOf(makeBoard([], runs), 'integration')
  assert.equal(part?.text, expected)
  assert.equal(part?.tone, 'muted')
 }
 const all = partOf(makeBoard([], cases[5][0]), 'integration')
 assert.equal(all?.title, 'Runs being integrated: 1 waiting, 1 testing, 1 in review, 1 publishing')

 const others = [
  liveRun('worker', 'active'),
  liveRun('child', 'review', {parentRun: 'worker'}),
  liveRun('turn', 'review', {conversationTurn: true}),
  liveRun('check', 'test', {role: 'Verification'}),
  liveRun('stopped', 'review', {live: false, status: 'Stopped'})
 ]
 assert.deepEqual(keysOf(makeBoard([], others)), ['estimate'], 'working, child, coordinator, verification and stopped runs do not integrate')
})

test('the estimate follows the history', () => {
 const good = partOf(makeBoard([task('A')], history(GOOD)), 'estimate')
 assert.deepEqual(good, {key: 'estimate', text: 'Est. 29-34 min left', title: 'Based on 20 finished runs', tone: 'green'})
 const sparse = partOf(makeBoard([task('A')], history(SPARSE)), 'estimate')
 assert.deepEqual(sparse, {key: 'estimate', text: 'Est. 14-35 min left (rough)', title: 'Based on 5 finished runs', tone: 'muted'})

 const working = partOf(makeBoard([], [liveRun('a', 'active')]), 'estimate')
 assert.deepEqual(working, {key: 'estimate', text: 'No estimate yet', title: 'History so far: 0 finished runs', tone: 'muted'})
 assert.equal(partOf(makeBoard([], [liveRun('a', 'review'), ...history([11])]), 'estimate')?.title, 'History so far: 1 finished run')
 assert.equal(deliveryStatus(makeBoard([task('A')], history([11, 12])), NOW), null, 'queued work without history shows nothing until it runs')
})

test('the title counts the finished runs the estimator accepts', () => {
 const runs = [
  ...history(FAIR),
  ...history([30, 40, 50], 'Reviewer'),
  {...doneRun(20, 99), id: 'failed', status: 'Failed'},
  {...doneRun(21, 99), id: 'child', parentRun: 'h0-Builder'},
  {...doneRun(22, 99), id: 'turn', conversationTurn: true},
  {...doneRun(23, 99), id: 'untimed', timings: undefined},
  {...doneRun(24, 99), id: 'unfinished', finished: undefined},
  doneRun(0, 11)
 ]
 const board = makeBoard([task('A')], runs)
 const known = stageHistory(board)
 assert.deepEqual([known.Builder.samples, known.Reviewer.samples, known.Researcher.samples], [10, 3, 0])
 assert.equal(partOf(board, 'estimate')?.title, 'Based on 10 finished runs', 'no reviewer work remains')

 const long = makeBoard([task('A')], history(Array.from({length: 205}, () => 15)))
 assert.equal(partOf(long, 'estimate')?.title, `Based on ${stageHistory(long).Builder.samples} finished runs`)
})

test('the title counts only roles with remaining work', () => {
 const past = [...history([30, 40, 50], 'Reviewer'), ...history(FAIR)]
 const both = 'Based on 13 finished runs (10 Builder, 3 Reviewer)'
 const builders = 'Based on 10 finished runs'
 const reviewers = 'Based on 3 finished runs'
 const review = task('R', {profile: 'Reviewer'})
 const critic = task('C', {profile: 'Critic'})
 const cases: [string, Fields, string][] = [
  ['both roles queued', makeBoard([task('A'), review], past), both],
  ['a live builder and a queued reviewer', makeBoard([review], [liveRun('a', 'active'), ...past]), both],
  ['only a reviewer queued', makeBoard([review], past), reviewers],
  ['a reviewer task nobody queued', makeBoard([task('A'), review], past, {auto: ['A']}), builders],
  ['a reviewer task behind failed work', makeBoard([task('A'), task('F', {status: 'Failed'}), {...review, depends: ['F']}], past), builders],
  ['a role from the team', makeBoard([critic], past, {team: {profiles: [{name: 'Critic', role: 'Reviewer'}]}}), reviewers],
  ['a role from the latest finished run', makeBoard([{...critic, id: 'done-0'}], past), reviewers]
 ]
 for (const [name, board, expected] of cases) assert.equal(partOf(board, 'estimate')?.title, expected, name)

 const sparse = makeBoard([], [liveRun('r', 'active', {role: 'Reviewer'}), ...history(SPARSE, 'Reviewer'), ...history(GOOD)])
 assert.deepEqual(partOf(sparse, 'estimate'), {key: 'estimate', text: 'Est. 5-18 min left (rough)', title: 'Based on 5 finished runs', tone: 'muted'})
 assert.equal(partOf(throwing('hold', makeBoard([task('A'), review], past)), 'estimate')?.title, both, 'an unreadable field does not matter')
})

test('hold and paused parts, with no estimate while paused', () => {
 const runs = [liveRun('a', 'review'), ...history(GOOD)]
 const held = makeBoard([task('A')], runs, {hold: HOLD})
 assert.deepEqual(keysOf(held), ['integration', 'estimate', 'hold'])
 assert.equal(partOf(held, 'hold')?.text, 'New starts slowed · integration is behind')
 assert.equal(partOf(held, 'hold')?.tone, 'gold')
 for (const hold of [undefined, null, true, 'full', [], {}, {reason: 'slots', since: NOW}]) {
  assert.deepEqual(keysOf(makeBoard([task('A')], runs, {hold})), ['integration', 'estimate'])
 }

 const paused = makeBoard([task('A')], runs, {paused: true})
 assert.deepEqual(keysOf(paused), ['integration', 'paused'])
 assert.equal(partOf(paused, 'paused')?.text, 'Queue paused')
 assert.equal(partOf(paused, 'paused')?.tone, 'gold')
 assert.deepEqual(keysOf(makeBoard([task('A')], history(GOOD), {paused: true})), ['paused'])
 assert.deepEqual(keysOf(makeBoard([], [liveRun('a', 'active')], {paused: true})), ['paused'], 'no missing estimate is reported while paused')
 assert.deepEqual(keysOf({...paused, hold: HOLD}), ['integration', 'paused', 'hold'])
})

test('the label joins the parts and nothing comes from titles, paths or output', () => {
 const secret = {title: 'SECRET', detail: 'SECRET', scope: 'SECRET', dir: 'SECRET', output: 'SECRET', phase: 'SECRET', error: 'SECRET'}
 const runs = [liveRun('a', 'queue', secret), liveRun('b', 'review', secret), ...history(GOOD)]
 for (const extra of [{}, {hold: HOLD}, {paused: true}, {paused: true, hold: HOLD}]) {
  const status = deliveryStatus(makeBoard([task('A', secret)], runs, extra), NOW)
  assert.ok(status)
  assert.ok(status.parts.length >= 2 && status.parts.length <= 4)
  assert.equal(status.label, status.parts.map(part => part.text).join('. '))
  assert.ok(!JSON.stringify(status).includes('SECRET'))
 }
})

test('no part is longer than 48 characters', () => {
 const short = (board: unknown, keys: string[]) => {
  const parts = partsOf(board)
  assert.deepEqual(
   parts.map(part => part.key),
   keys
  )
  for (const part of parts) assert.ok(part.text.length <= 48, `${part.text} has ${part.text.length} characters`)
 }
 const steps: Stage[] = ['queue', 'test', 'review', 'publish']
 const crowd = (count: number, stages: Stage[]) => stages.flatMap(stage => Array.from({length: count}, (_, index) => liveRun(`${stage}-${index}`, stage)))
 for (const count of [1, 9, 10, 99]) {
  short(makeBoard([], crowd(count, steps), {hold: HOLD}), ['integration', 'estimate', 'hold'])
  short(makeBoard([], crowd(count, steps), {paused: true, hold: HOLD}), ['integration', 'paused', 'hold'])
  for (const left of steps) {
   const three = steps.filter(stage => stage !== left)
   short(makeBoard([], crowd(count, three)), ['integration', 'estimate'])
  }
 }
 // Attempts of up to 99 hours, with sparse and with good history.
 for (let hours = 1; hours <= 99; hours += 1) {
  for (const length of [3, 20]) {
   const actives = Array.from({length}, (_, index) => hours * 60 - 16 - (index % 3) * 5)
   short(makeBoard([task('A')], history(actives)), ['estimate'])
  }
 }
})

test('malformed boards do not throw', () => {
 const hostile = new Proxy({}, {get: trap, has: trap, ownKeys: trap, getOwnPropertyDescriptor: trap, getPrototypeOf: trap})
 const {proxy: revoked, revoke} = Proxy.revocable({}, {})
 revoke()
 const junk: unknown[] = [
  [],
  42,
  'board',
  {},
  {tasks: 'nope', runs: {}},
  throwing('tasks'),
  throwing('runs'),
  hostile,
  revoked,
  {tasks: [hostile, revoked, null], runs: [hostile, revoked, 7, null]},
  {tasks: [{id: 'T', status: 'Planned'}], runs: [{id: 'r', live: true, task: 'T', timings: {spans: 'bad'}, wait: {reason: 'nope'}}]}
 ]
 for (const [index, value] of junk.entries()) assert.equal(deliveryStatus(value, NOW), null, `junk value ${index}`)

 const partly = makeBoard([task('A')], history(GOOD))
 const runs = [hostile, revoked, null, throwing('timings', {id: 'bad'}), ...history(GOOD)]
 assert.deepEqual(keysOf({...partly, runs}), ['estimate'], 'broken runs do not hide the rest')
 assert.deepEqual(keysOf(throwing('hold', makeBoard([task('A')], history(GOOD)))), ['estimate'])
 assert.deepEqual(keysOf({...partly, hold: revoked}), ['estimate'])
 assert.doesNotThrow(() => deliveryStatus(partly, Number.NaN))
})
