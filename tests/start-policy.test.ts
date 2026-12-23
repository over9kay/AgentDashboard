import test from 'node:test'
import assert from 'node:assert/strict'
import {MAX_UNLOCK_TASKS, orderReady, startGate, unlockCounts} from '../engine/coordinator/start-policy.ts'
import type {ReadyTask, UnlockTask} from '../engine/coordinator/start-policy.ts'

const task = (id: string, depends: string[] = [], extra: Partial<UnlockTask> = {}): UnlockTask => ({id, depends, status: 'Planned', ...extra})
const ready = (id: string, priority: number): ReadyTask => ({id, priority})
const ids = (list: readonly ReadyTask[]) => list.map(item => item.id)

test('unlockCounts counts direct and transitive dependents on a diamond', () => {
 const tasks = [task('a'), task('b', ['a']), task('c', ['a']), task('d', ['b', 'c'])]
 assert.deepEqual(
  unlockCounts(tasks),
  new Map([
   ['a', 3],
   ['b', 1],
   ['c', 1],
   ['d', 0]
  ])
 )
})

test('unlockCounts follows a chain', () => {
 const tasks = [task('d', ['c']), task('c', ['b']), task('b', ['a']), task('a')]
 assert.deepEqual(
  unlockCounts(tasks),
  new Map([
   ['d', 0],
   ['c', 1],
   ['b', 2],
   ['a', 3]
  ])
 )
})

test('unlockCounts is safe on cycles and self references', () => {
 const tasks = [task('x', ['y']), task('y', ['x']), task('z', ['x']), task('s', ['s', 's'])]
 assert.deepEqual(
  unlockCounts(tasks),
  new Map([
   ['x', 2],
   ['y', 2],
   ['z', 0],
   ['s', 0]
  ])
 )
})

test('unlockCounts ignores unknown dependencies', () => {
 const counts = unlockCounts([task('u', ['missing']), task('v', ['u', 'gone'])])
 assert.deepEqual(
  counts,
  new Map([
   ['u', 1],
   ['v', 0]
  ])
 )
})

test('unlockCounts leaves out succeeded and archived tasks', () => {
 const tasks = [
  task('done', [], {status: 'Succeeded'}),
  task('old', [], {status: 'Failed', archivedAt: 5}),
  task('p', ['done']),
  task('q', ['old']),
  task('r', ['p']),
  task('o'),
  task('finished', ['o'], {status: 'Succeeded'}),
  task('shelved', ['o'], {archivedAt: 9})
 ]
 assert.deepEqual(
  unlockCounts(tasks),
  new Map([
   ['p', 1],
   ['q', 0],
   ['r', 0],
   ['o', 0]
  ])
 )
})

test('unlockCounts reads at most MAX_UNLOCK_TASKS tasks', () => {
 const tasks = [task('root')]
 for (let index = 1; index <= MAX_UNLOCK_TASKS; index++) tasks.push(task('t' + index, ['root']))
 const counts = unlockCounts(tasks)
 assert.equal(MAX_UNLOCK_TASKS, 2000)
 assert.equal(counts.size, MAX_UNLOCK_TASKS)
 assert.equal(counts.get('root'), MAX_UNLOCK_TASKS - 1)
 assert.equal(counts.has('t' + MAX_UNLOCK_TASKS), false)
})

test('orderReady without unlockFirst is exactly the 3.7 priority sort', () => {
 const list = Object.freeze([ready('a', 1), ready('b', 3), ready('c', 1), ready('shared', 1), ready('d', 3), ready('e', 1)])
 const tasks = [task('a'), task('b'), task('c'), task('shared'), task('x', ['shared']), task('y', ['shared']), task('d'), task('e')]
 const legacy = [...list].sort((a, c) => c.priority - a.priority)
 assert.deepEqual(orderReady(list, tasks), legacy)
 assert.deepEqual(orderReady(list, tasks, undefined), legacy)
 assert.deepEqual(orderReady(list, tasks, {unlockFirst: false}), legacy)
 assert.deepEqual(ids(orderReady(list, tasks)), ['b', 'd', 'a', 'c', 'shared', 'e'])
 assert.notEqual(orderReady(list, tasks), list)
 assert.deepEqual(ids(list), ['a', 'b', 'c', 'shared', 'd', 'e'])
})

test('orderReady with unlockFirst puts a shared prerequisite ahead of a leaf of equal priority', () => {
 const tasks = [task('leaf'), task('shared'), task('x', ['shared']), task('y', ['shared'])]
 assert.deepEqual(ids(orderReady([ready('leaf', 2), ready('shared', 2)], tasks, {unlockFirst: true})), ['shared', 'leaf'])
 assert.deepEqual(ids(orderReady([ready('leaf', 2), ready('shared', 2)], tasks)), ['leaf', 'shared'])
})

test('orderReady with unlockFirst keeps explicit priority first and original position last', () => {
 const tasks = [task('leaf'), task('shared'), task('x', ['shared']), task('y', ['shared']), task('m'), task('n')]
 assert.deepEqual(ids(orderReady([ready('shared', 2), ready('leaf', 5)], tasks, {unlockFirst: true})), ['leaf', 'shared'])
 const list = [ready('n', 1), ready('unknown', 1), ready('m', 1), ready('shared', 1), ready('top', 9)]
 assert.deepEqual(ids(orderReady(list, tasks, {unlockFirst: true})), ['top', 'shared', 'n', 'unknown', 'm'])
 assert.deepEqual(ids(list), ['n', 'unknown', 'm', 'shared', 'top'])
})

test('startGate holds only builders once waiting reaches a positive threshold', () => {
 for (const role of ['Builder', 'Reviewer', 'Researcher', 'Coordinator', '']) {
  assert.deepEqual(startGate({role, waiting: 9}), {hold: false}, role)
  assert.deepEqual(startGate({role, waiting: 9, backpressure: undefined}), {hold: false}, role)
  assert.deepEqual(startGate({role, waiting: 9, backpressure: 0}), {hold: false}, role)
  assert.deepEqual(startGate({role, waiting: 0, backpressure: -1}), {hold: false}, role)
  assert.deepEqual(startGate({role, waiting: 3, backpressure: 4}), {hold: false}, role)
  const reached = role === 'Builder' ? {hold: true, reason: 'backpressure'} : {hold: false}
  assert.deepEqual(startGate({role, waiting: 4, backpressure: 4}), reached, role)
  assert.deepEqual(startGate({role, waiting: 5, backpressure: 4}), reached, role)
 }
})
