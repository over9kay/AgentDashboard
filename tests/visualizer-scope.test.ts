import assert from 'node:assert/strict'
import test from 'node:test'
import {SCOPE_LIMIT, isThread, resolveScope, reveal, statusGroup} from '../src/features/visualizers/visualizer-scope.ts'

const task = (id: string, extra: any = {}) => ({id, title: 'Task ' + id, status: 'Planned', profile: 'Developer', depends: [], parent: '', ...extra})
const board = (tasks: any[], name = 'Alpha') => ({name, tasks, runs: [], events: []})
const all = {mode: 'all', ids: []}

test('follow-all includes every current task and check, recomputed on each call', () => {
 const b = board([
  task('a', {status: 'Running'}),
  task('b'),
  task('v', {kind: 'verification'}),
  task('c', {kind: 'check'}),
  task('g', {kind: 'group'}),
  task('n', {kind: 'note'}),
  task('m', {kind: 'milestone'})
 ])
 const first = resolveScope(b, all)
 assert.deepEqual(first.ids, ['a', 'b', 'v', 'c'])
 assert.equal(first.total, 4)
 assert.equal(first.hidden, 0)
 b.tasks.push(task('new', {status: 'Running'}))
 const second = resolveScope(b, all)
 assert.deepEqual(second.ids, ['a', 'b', 'v', 'c', 'new'], 'a new thread appears without changing the node')
 assert.equal(second.total, 5)
 assert.deepEqual(all, {mode: 'all', ids: []}, 'the node is not modified')
})

test('archived items are excluded and not counted as hidden', () => {
 const b = board([
  task('a'),
  task('old', {archivedAt: 1, status: 'Succeeded'}),
  task('gone', {archived: true}),
  task('v', {kind: 'verification', archivedAt: 5})
 ])
 const r = resolveScope(b, all)
 assert.deepEqual(r.ids, ['a'])
 assert.equal(r.total, 1)
 assert.equal(r.hidden, 0)
 assert.deepEqual(r.hiddenIds, [])
})

test('node and map filters count hidden items, and Reveal clears only the node filter', () => {
 const b = board([
  task('a', {status: 'Running'}),
  task('b', {status: 'Planned'}),
  task('c', {status: 'Failed'}),
  task('v', {kind: 'verification', status: 'Running'}),
  task('d', {status: 'Succeeded'})
 ])
 const node = {mode: 'all', ids: [], status: 'Running'}
 const own = resolveScope(b, node)
 assert.deepEqual(own.ids, ['a', 'v'])
 assert.equal(own.total, 5)
 assert.equal(own.hidden, 3)
 assert.deepEqual(own.hiddenIds, ['b', 'c', 'd'])

 const visible = ['a', 'b', 'v', 'other-board-id']
 const both = resolveScope(b, node, visible)
 assert.deepEqual(both.ids, ['a', 'v'])
 assert.equal(both.hidden, 3)

 const revealed = reveal(node)
 assert.equal('status' in revealed, false)
 assert.equal(revealed.mode, 'all')
 assert.equal(node.status, 'Running', 'reveal returns a new node')
 const after = resolveScope(b, revealed, visible)
 assert.deepEqual(after.ids, ['a', 'b', 'v'], 'map-filtered items stay hidden after Reveal')
 assert.equal(after.hidden, 2)
 assert.deepEqual(after.hiddenIds, ['c', 'd'])

 const predicate = resolveScope(b, revealed, (t: any) => t.status !== 'Succeeded')
 assert.deepEqual(predicate.hiddenIds, ['d'])
 assert.equal(predicate.ids.length + predicate.hidden, predicate.total)
})

test('unknown node filters are ignored and statuses group like the map', () => {
 const b = board([task('a', {status: 'Running'}), task('b', {status: 'Blocked'})])
 assert.deepEqual(resolveScope(b, {mode: 'all', status: 'Nope'}).ids, ['a', 'b'])
 assert.equal(statusGroup({status: 'Blocked'}), 'Attention')
 assert.deepEqual(resolveScope(b, {mode: 'all', status: 'Attention'}).ids, ['b'])
 assert.equal(isThread({id: 'x', kind: 'decision'}), false)
 assert.equal(isThread(null), false)
})

test('fixed scopes keep exactly their saved ids minus removed ones', () => {
 const b = board([task('a'), task('b', {status: 'Running'}), task('c'), task('n', {kind: 'note'})])
 const node = {ids: ['c', 'missing', 'a', 'n', 'a']}
 const r = resolveScope(b, node, ['b'])
 assert.deepEqual(r.ids, ['c', 'a', 'n'], 'saved order kept, filters ignored, removed and duplicate ids dropped')
 assert.equal(r.total, 3)
 assert.equal(r.hidden, 0)
 b.tasks.push(task('later'))
 assert.deepEqual(resolveScope(b, node).ids, ['c', 'a', 'n'], 'new tasks never join a fixed scope')
 b.tasks.splice(0, 1)
 assert.deepEqual(resolveScope(b, node).ids, ['c', 'n'])
 assert.deepEqual(node.ids, ['c', 'missing', 'a', 'n', 'a'], 'saved ids are not modified')
 assert.deepEqual(resolveScope(b, {ids: []}).ids, [])
})

test('a second board never contributes ids', () => {
 const alpha = board([task('a'), task('shared')], 'Alpha')
 const beta = board([task('b1', {status: 'Running'}), task('b2'), task('shared', {status: 'Running'})], 'Beta')
 const r = resolveScope(alpha, all)
 assert.deepEqual(r.ids, ['a', 'shared'])
 const filtered = resolveScope(
  alpha,
  {mode: 'all', ids: ['b1']},
  beta.tasks.map(t => t.id)
 )
 assert.deepEqual(filtered.ids, ['shared'])
 assert.deepEqual(filtered.hiddenIds, ['a'])
 assert.deepEqual(resolveScope(alpha, {ids: ['b1', 'b2', 'a']}).ids, ['a'])
})

test('results are bounded and stable', () => {
 const tasks = Array.from({length: SCOPE_LIMIT + 60}, (_, i) => task('t' + i, {status: i % 2 ? 'Running' : 'Planned'}))
 const b = board(tasks)
 const r = resolveScope(b, all)
 assert.equal(r.ids.length, SCOPE_LIMIT)
 assert.equal(r.total, SCOPE_LIMIT + 60)
 assert.deepEqual(
  r.ids,
  tasks.slice(0, SCOPE_LIMIT).map(t => t.id)
 )
 assert.deepEqual(resolveScope(b, all), r)
 const f = resolveScope(b, {mode: 'all', status: 'Running'})
 assert.equal(f.hidden, (SCOPE_LIMIT + 60) / 2)
 assert(f.hiddenIds.length <= SCOPE_LIMIT)
 const dupes = resolveScope(board([task('x'), task('x'), {title: 'no id'}, null]), all)
 assert.deepEqual(dupes.ids, ['x'])
 assert.equal(dupes.total, 1)
 assert.deepEqual(resolveScope(null, all), {ids: [], total: 0, hidden: 0, hiddenIds: []})
})
