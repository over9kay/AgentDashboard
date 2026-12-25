// How a step follows its attempts, with a simulated controller and without Git. contest-wiring.test.ts goes the whole way.
import assert from 'node:assert/strict'
import test from 'node:test'
import {setTimeout as delay} from 'node:timers/promises'
import {attemptRunner} from '../engine/coordinator/attempts.ts'
import {editTask, migrate, project} from '../engine/coordinator/core.ts'
import {REFUSALS} from '../integrations/remote/remote-control.ts'
import type {ControlBoard, ControlRun, ControlTask} from '../engine/coordinator/control.ts'

const models = [
 {model: 'gpt-6.3-astra', effort: 'low'},
 {model: 'claude-opus', effort: 'high'},
 {model: 'claude-fable', effort: 'high'}
]
const ready = 'Awaiting approval'

// A step that several models try, with one attempt per status. An attempt that still waits has no run yet.
function fixture(...statuses: string[]) {
 const db = migrate({boards: [project('Test', 'in-memory')]}, 'in-memory')
 const b: ControlBoard = db.boards[0]
 const step: ControlTask = editTask(db, b, {title: 'Fix the login', profile: 'Developer'})
 step.contest = {models: models.slice(0, statuses.length)}
 const state = {held: false, full: false, reviewer: true}
 const stopped: string[] = [],
  discarded: string[] = [],
  merged: string[] = [],
  told: string[] = [],
  prompts: string[] = []
 // Ends a run that was told to stop. In Nexus that takes a moment.
 const ending = {of: (r: ControlRun) => void Object.assign(r, {live: false, status: 'Stopped'})}
 function add(id: string, task: string, fields: Partial<ControlRun>) {
  const r = {id, task, role: 'Builder', profile: 'Developer', mode: 'manual', live: false, main: false, ...fields} as ControlRun
  b.runs.unshift(r)
  return r
 }
 const runner = attemptRunner({
  held: () => state.held,
  full: () => state.full,
  stop(r, reason) {
   stopped.push(r.id)
   r.stop = reason
   ending.of(r)
  },
  finish: (_b, r, status) => void Object.assign(r, {live: false, status}),
  review(_b, t) {
   if (!state.reviewer) throw Error('Choose a valid profile')
   return add('review', t.id, {role: 'Reviewer', comparison: true, live: true, status: 'Running'})
  },
  // It never answers, so a comparison lasts until a test ends it.
  ask(_b, _r, _cwd, prompt) {
   prompts.push(prompt)
   return new Promise(() => {})
  },
  integrate: (_b, r) => void merged.push(r.id),
  discard: (_b, runs) => void discarded.push(...runs.map(r => r.id)),
  log: (_b, _title, text) => void told.push(text)
 })
 const attempts = runner.begin(b, step, 'Developer', '')
 const runs = attempts.map((a, i) => {
  a.status = statuses[i]
  if (a.status === 'Planned') return undefined
  b.auto = b.auto.filter(id => id !== a.id)
  const change = a.status === ready ? {candidate: 'c' + (i + 1), pending: 'c' + (i + 1)} : {}
  // The change of a run whose folder is gone reads as empty, without Git.
  return add('r' + (i + 1), a.id, {main: true, live: a.status === 'Running', status: a.status, cleaned: true, ...change})
 })
 function run(n: number) {
  const r = runs[n - 1]
  assert.ok(r, 'run ' + n)
  return r
 }
 const settle = () => runner.settle(b)
 const choose = (n: number, candidate: unknown = 'c' + n, remote = false) => runner.choose(b, step, attempts[n - 1].id, candidate, remote)
 const reviews = () => b.runs.filter(r => r.comparison).length
 return {b, step, attempts, run, add, runner, state, stopped, discarded, merged, told, prompts, ending, settle, choose, reviews}
}

test('a step takes the outcome of its attempts and tells it once', () => {
 for (const [statuses, status, text] of [
  [[ready, 'Failed'], ready, 'The attempts are ready. Choose one of them.'],
  [['Needs review', 'Blocked'], 'Failed', 'No attempt passed its checks.'],
  [['Stopped', 'Failed'], 'Stopped', 'The attempts were stopped.'],
  [['Failed', 'Interrupted'], 'Interrupted', 'The attempts were interrupted.'],
  [['Succeeded', 'Succeeded'], 'Succeeded', 'No attempt found anything to change.']
 ] as const) {
  const f = fixture(...statuses)
  f.settle()
  // A step that needs nothing more is done at once, and then nothing is left of its attempts.
  assert.deepEqual([f.step.status, !!f.step.completedAt, !f.step.contest?.attempts], [status, ...Array(2).fill(status === 'Succeeded')])
  f.settle()
  assert.deepEqual(f.told, ['Fix the login · ' + text])
 }
 const f = fixture('Running', ready)
 f.settle()
 assert.deepEqual([f.step.status, f.told], ['Running', []])
})

test('the last attempt that can be merged is recommended without a reviewer', () => {
 const f = fixture('Failed', ready)
 f.settle()
 const {recommendation, compared} = f.step.contest ?? {}
 assert.deepEqual([recommendation?.attempt, compared, f.reviews()], [f.attempts[1].id, true, 0])
})

test('a step that the owner reset, finished or archived gives up its attempts', () => {
 for (const change of [{status: 'Planned'}, {status: 'Succeeded'}, {archivedAt: 1}]) {
  const f = fixture('Failed', 'Stopped')
  f.settle()
  Object.assign(f.step, change)
  f.settle()
  assert.deepEqual([f.b.tasks, f.step.contest, f.discarded], [[f.step], {models: models.slice(0, 2)}, ['r2', 'r1']], JSON.stringify(change))
  assert.equal(f.step.status, change.status ?? 'Stopped')
 }
})

test('an attempt that still waits is in the queue, once', () => {
 const f = fixture('Running', 'Planned', 'Planned')
 const waiting = [f.attempts[1].id, f.attempts[2].id]
 for (const auto of [[], [waiting[0]], waiting]) {
  f.b.auto = [...auto]
  f.settle()
  assert.deepEqual(f.b.auto, waiting)
 }
})

test('one comparison starts as soon as there is room for it', async () => {
 const f = fixture(ready, ready)
 f.state.full = true
 f.settle()
 assert.deepEqual([f.step.status, f.reviews()], ['Running', 0])
 f.state.full = false
 f.settle()
 f.settle()
 // Pausing the project lets it finish.
 f.state.held = true
 f.settle()
 assert.deepEqual([f.step.status, f.reviews()], ['Running', 1])
 await delay(1)
 assert.match(f.prompts[0], /Attempt 1 · configured check: none is set up for this project/)
})

test('a project without a reviewer leaves the choice to the owner', () => {
 const f = fixture(ready, ready)
 f.state.reviewer = false
 for (let i = 0; i < 3; i++) f.settle()
 assert.deepEqual(f.told, ['The attempts could not be compared. Choose a valid profile', 'Fix the login · The attempts are ready. Choose one of them.'])
 assert.equal(f.step.status, ready)
})

test('a step that starts again gives up the earlier attempts, and each new one gets the worker and the words of the start', () => {
 const f = fixture('Failed', 'Stopped')
 f.settle()
 const again = f.runner.begin(f.b, f.step, 'Writer', 'Keep the colours')
 assert.deepEqual(
  again.map(a => [a.id, a.profile, a.focus]),
  ['-2-a1', '-2-a2'].map(end => [f.step.id + end, 'Writer', 'Keep the colours'])
 )
 assert.deepEqual(
  [f.b.tasks, f.discarded],
  [
   [f.step, ...again],
   ['r2', 'r1']
  ]
 )
})

test('stopping a step ends what works or waits', () => {
 const f = fixture(ready, 'Running', 'Planned')
 f.ending.of = () => {}
 f.runner.stop(f.b, f.step)
 assert.deepEqual([f.stopped, f.b.auto], [['r2'], []])
 // A worker that is told to stop still works until it has ended.
 assert.deepEqual(
  f.attempts.map(a => a.status),
  [ready, 'Running', 'Stopped']
 )
})

test('after a stop nothing new starts for the step, not even a comparison', () => {
 const f = fixture(ready, ready, 'Running')
 f.runner.stop(f.b, f.step)
 f.attempts[2].status = 'Stopped'
 f.settle()
 assert.deepEqual([f.step.status, f.reviews()], [ready, 0])
 assert.throws(() => f.runner.stop(f.b, f.step), /No active run/)
})

test('stopping a step also ends the comparison', () => {
 const f = fixture(ready, ready)
 f.settle()
 f.runner.stop(f.b, f.step)
 f.settle()
 assert.deepEqual([f.stopped, f.step.status, f.reviews()], [['review'], ready, 1])
})

test('all attempts can be turned down as soon as none works and one is ready', () => {
 for (const busy of ['Running', 'Planned']) {
  const f = fixture(ready, busy)
  assert.throws(() => f.runner.decline(f.b, f.step), /still working/)
 }
 const none = fixture('Failed', 'Stopped')
 assert.throws(() => none.runner.decline(none.b, none.step), /No attempt waits/)
 const f = fixture(ready, ready)
 f.settle()
 f.runner.decline(f.b, f.step)
 assert.deepEqual([f.step.status, f.b.tasks, f.stopped, f.discarded], ['Stopped', [f.step], ['review'], ['r2', 'r1']])
})

test('a pick is refused while anything speaks against it, and then nothing changes', async () => {
 type Fixture = ReturnType<typeof fixture>
 const cases: [string, (f: Fixture) => void, remote?: boolean][] = [
  // The run no longer waits with exactly this change.
  [REFUSALS.candidateChanged, f => Object.assign(f.run(1), {pending: 'c0'})],
  [REFUSALS.candidateChanged, f => Object.assign(f.run(1), {status: 'Needs review'})],
  [REFUSALS.approveAtPc, () => {}, true],
  [REFUSALS.approveAtPc, f => Object.assign(f.run(1), {remoteSeen: 'c0'}), true],
  ['Restore a verification command first', f => Object.assign(f.b, {mode: 'verified'})],
  ['Another worker still reads this step. Choose when it is done.', f => f.add('reader', f.step.id, {role: 'Researcher', live: true})],
  ['All agent slots are busy. Choose again when one is free.', f => Object.assign(f.state, {full: true})]
 ]
 for (const [message, change, remote] of cases) {
  const f = fixture(ready, 'Failed')
  f.settle()
  change(f)
  const before = structuredClone(f.b)
  await assert.rejects(f.choose(1, 'c1', remote), {message})
  assert.deepEqual([f.b, f.merged, f.discarded], [before, [], []], message)
 }
 const f = fixture(ready, 'Failed')
 f.settle()
 f.run(1).remoteSeen = 'c1'
 await f.choose(1, 'c1', true)
 assert.deepEqual(f.merged, ['r1'])
})

test('a pick waits until the comparison has ended and looks at the attempt again', async () => {
 for (const changed of [false, true]) {
  const f = fixture(ready, ready)
  f.settle()
  f.ending.of = r => {
   setTimeout(() => {
    r.live = false
    if (changed) f.run(1).candidate = 'c9'
   }, 5)
  }
  const pick = f.choose(1)
  assert.deepEqual([f.stopped, f.merged], [['review'], []])
  if (changed) await assert.rejects(pick, {message: REFUSALS.candidateChanged})
  else await pick
  assert.deepEqual([f.merged, f.stopped], [changed ? [] : ['r1'], ['review']])
 }
})

test('a pick goes on the way the project merges its work', async () => {
 for (const mode of ['direct', 'verified', 'manual'] as const) {
  const f = fixture(ready, 'Failed')
  Object.assign(f.b, {mode, check: 'npm test'})
  f.settle()
  await f.choose(1)
  // Only a manual merge still needs the change that the owner has seen.
  assert.deepEqual([f.run(1).mode, f.run(1).pending, f.run(1).task], [mode, mode === 'manual' ? 'c1' : undefined, f.step.id])
 }
})
