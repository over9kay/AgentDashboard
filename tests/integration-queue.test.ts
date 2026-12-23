import test from 'node:test'
import assert from 'node:assert/strict'
import {
 admits,
 cancel,
 enqueue,
 isManifest,
 onConflict,
 overlaps,
 planBatch,
 position,
 requeueFront,
 splitOnCheck,
 splitOnReject
} from '../engine/coordinator/integration-queue.ts'
import type {Entry, Staged} from '../engine/coordinator/integration-queue.ts'

const entry = (run: string, extra: Partial<Entry> = {}): Entry => ({
 run,
 task: 't-' + run,
 enqueued: 0,
 target: 'main',
 mode: 'verified',
 scope: '',
 depends: [],
 attempts: 0,
 ...extra
})
const staged = (run: string, files: string[]): Staged => ({run, task: 't-' + run, files})
const runs = (list: readonly {run: string}[]) => list.map(item => item.run)

function deepFreeze<T>(value: T): T {
 if (typeof value === 'object' && value !== null) {
  for (const item of Object.values(value)) deepFreeze(item)
  Object.freeze(value)
 }
 return value
}

/** Stages planned members one by one and keeps those admits accepts, as the train driver will. */
function stage(list: readonly Staged[]): string[] {
 const chosen: Staged[] = []
 for (const next of list) if (admits(chosen, next).ok) chosen.push(next)
 return runs(chosen)
}

test('planBatch keeps FIFO order and always includes the head', () => {
 let queue: Entry[] = []
 for (const run of ['a', 'b', 'c', 'd']) queue = enqueue(queue, entry(run))
 const plan = planBatch(queue, {size: 8})
 assert.deepEqual(runs(plan.members), ['a', 'b', 'c', 'd'])
 assert.equal(plan.deferred.length, 0)
 const limited = planBatch(queue, {size: 3})
 assert.deepEqual(runs(limited.members), ['a', 'b', 'c'])
 assert.deepEqual(limited.deferred, [{run: 'd', reason: 'size'}])
 const awkward = [entry('h', {mode: 'direct', target: 'other', scope: 'src'}), entry('x', {scope: 'src/a.ts'})]
 assert.deepEqual(runs(planBatch(awkward, {size: 4}).members), ['h'])
 assert.deepEqual(planBatch([], {size: 4}), {members: [], deferred: []})
})

test('a dependent pair is never grouped in either direction', () => {
 const later = planBatch([entry('a', {task: 'ta'}), entry('b', {task: 'tb', depends: ['ta']})], {size: 4})
 assert.deepEqual(runs(later.members), ['a'])
 assert.deepEqual(later.deferred, [{run: 'b', reason: 'dependent'}])
 const earlier = planBatch([entry('a', {task: 'ta', depends: ['tb']}), entry('b', {task: 'tb'})], {size: 4})
 assert.deepEqual(runs(earlier.members), ['a'])
 assert.deepEqual(earlier.deferred, [{run: 'b', reason: 'dependent'}])
 const transitive = planBatch([entry('a', {task: 'ta'}), entry('c', {task: 'tc', depends: ['tb', 'ta']})], {size: 4})
 assert.deepEqual(transitive.deferred, [{run: 'c', reason: 'dependent'}])
 const chosen = planBatch(
  [entry('a', {task: 'ta'}), entry('b', {task: 'tb'}), entry('c', {task: 'tc', depends: ['tb']}), entry('d', {task: 'td'}), entry('e', {task: 'te'})],
  {size: 8}
 )
 assert.deepEqual(runs(chosen.members), ['a', 'b', 'd', 'e'])
 assert.deepEqual(chosen.deferred, [{run: 'c', reason: 'dependent'}])
 const reverse = planBatch([entry('a', {task: 'ta'}), entry('b', {task: 'tb', depends: ['tz']}), entry('z', {task: 'tz'})], {size: 8})
 assert.deepEqual(runs(reverse.members), ['a', 'b'])
 assert.deepEqual(reverse.deferred, [{run: 'z', reason: 'dependent'}])
 const sameTask = planBatch([entry('a', {task: 'same'}), entry('b', {task: 'same'})], {size: 4})
 assert.deepEqual(sameTask.deferred, [{run: 'b', reason: 'dependent'}])
 // A dependent of a skipped entry never jumps ahead of it.
 const skipped = planBatch([entry('a', {task: 'ta'}), entry('x', {task: 'tx', target: 'dev'}), entry('y', {task: 'ty', depends: ['tx']})], {size: 8})
 assert.deepEqual(runs(skipped.members), ['a'])
 assert.deepEqual(skipped.deferred, [
  {run: 'x', reason: 'target'},
  {run: 'y', reason: 'dependent'}
 ])
})

test('overlaps compares case-insensitively with backslashes and folder prefixes', () => {
 assert.equal(overlaps(['src/App.tsx'], ['SRC\\app.TSX']), true)
 assert.equal(overlaps(['engine'], ['engine/coordinator/core.ts']), true)
 assert.equal(overlaps(['Engine\\Coordinator\\core.ts'], ['engine/']), true)
 assert.equal(overlaps(['./src/a.ts'], ['src//a.ts']), true)
 assert.equal(overlaps(['tests/*.test.ts'], ['tests/queue.test.ts']), true)
 assert.equal(overlaps(['docs/a.md', 'lib'], ['x.ts', 'LIB\\deep\\b.ts']), true)
 assert.equal(overlaps(['src/a'], ['src/ab']), false)
 assert.equal(overlaps(['src/a.ts'], ['src/a.tsx']), false)
 assert.equal(overlaps(['src/a'], ['lib/src/a']), false)
 assert.equal(overlaps([], ['src']), false)
 assert.equal(overlaps(['', '  '], ['src']), false)
})

test('a root path overlaps everything and a mid-name wildcard is cut back to its folder', () => {
 for (const root of ['.', './', '/', '*', ' . ', '\\', './*']) {
  assert.equal(overlaps([root], ['src/a.ts']), true, root)
  assert.equal(overlaps(['deep/nested/file.md'], [root]), true, root)
 }
 assert.equal(overlaps(['src/a*.ts'], ['src/b.ts']), true)
 assert.equal(overlaps(['SRC\\deep\\a?.ts'], ['src/deep/other/c.ts']), true)
 assert.equal(overlaps(['src/a*.ts'], ['lib/a.ts']), false)
 assert.equal(overlaps(['src/a*.ts'], ['srcx/a.ts']), false)
 const plan = planBatch([entry('a', {scope: 'lib'}), entry('b', {scope: '.'}), entry('c', {scope: 'src/a*.ts'}), entry('d', {scope: 'src/z.ts'})], {size: 8})
 assert.deepEqual(runs(plan.members), ['a', 'c'])
 assert.deepEqual(plan.deferred, [
  {run: 'b', reason: 'scope-overlap'},
  {run: 'd', reason: 'scope-overlap'}
 ])
})

test('overlapping declared scopes are kept apart in either order', () => {
 const pairs: [string, string][] = [
  ['src/App.tsx', 'SRC\\app.TSX'],
  ['engine', 'engine/coordinator/core.ts'],
  ['Engine\\Coordinator\\', 'tests/x.test.ts, engine/coordinator/core.ts'],
  ['docs/a.md, tests', 'TESTS\\Deep\\one.test.ts'],
  ['./src/a.ts', 'src/a.ts'],
  ['src/ui;tests', 'tests/a.ts'],
  ['src/ui;tests', 'src/ui/x.ts'],
  ['src/ui\ntests', 'src/ui/x.ts'],
  ['docs;\r\nengine', 'ENGINE\\core.ts'],
  ['lib, docs; src\nassets', 'Assets\\logo.svg']
 ]
 for (const [one, two] of pairs) {
  for (const [first, second] of [
   [one, two],
   [two, one]
  ]) {
   const plan = planBatch([entry('a', {scope: first}), entry('b', {scope: second})], {size: 4})
   assert.deepEqual(runs(plan.members), ['a'], first + ' | ' + second)
   assert.deepEqual(plan.deferred, [{run: 'b', reason: 'scope-overlap'}], first + ' | ' + second)
  }
 }
 const mixed = planBatch(
  [
   entry('a', {scope: 'src/a'}),
   entry('b', {scope: 'src/ab, src/a.ts'}),
   entry('c', {scope: 'SRC\\AB\\x.ts'}),
   entry('d', {scope: ''}),
   entry('e', {scope: ' , '}),
   entry('f', {scope: 'lib'})
  ],
  {size: 8}
 )
 assert.deepEqual(runs(mixed.members), ['a', 'b', 'd', 'e', 'f'])
 assert.deepEqual(mixed.deferred, [{run: 'c', reason: 'scope-overlap'}])
 const separated = planBatch([entry('a', {scope: 'src/ui;tests'}), entry('b', {scope: 'lib\ndocs'}), entry('c', {scope: ' ; \n '})], {size: 8})
 assert.deepEqual(runs(separated.members), ['a', 'b', 'c'])
})

/** Records whose runtime shape the declared types rule out, as any-typed board and run data could produce. */
const brokenEntry = (run: string, json: string): Entry => ({...entry(run), ...JSON.parse(json)})
const brokenStaged = (run: string, json: string): Staged => ({...staged(run, []), ...JSON.parse(json)})

test('malformed files, dependencies and scopes fail closed', () => {
 for (const json of ['{"files":null}', '{"files":"src/a.ts"}', '{"files":[1]}', '{"files":["src/a.ts",null]}']) {
  const broken = brokenStaged('x', json)
  assert.deepEqual(admits([], broken), {ok: true}, json)
  assert.deepEqual(admits([staged('a', ['lib/a.ts'])], broken), {ok: false, reason: 'file-overlap'}, json)
  assert.deepEqual(admits([broken], staged('b', ['docs/b.md'])), {ok: false, reason: 'file-overlap'}, json)
  assert.deepEqual(admits([staged('a', ['lib/a.ts']), broken], staged('b', ['docs/b.md'])), {ok: false, reason: 'file-overlap'}, json)
  assert.deepEqual(stage([broken, staged('b', ['docs/b.md']), staged('c', ['src/c.ts'])]), ['x'], json)
  assert.deepEqual(stage([staged('b', ['docs/b.md']), broken, staged('c', ['src/c.ts'])]), ['b', 'c'], json)
 }
 assert.equal(overlaps(JSON.parse('null'), ['src']), true)
 assert.equal(overlaps(['src'], JSON.parse('[2]')), true)
 for (const json of ['{"depends":null}', '{"depends":"t-a"}', '{"depends":[7]}', '{"task":null}']) {
  // Unknown dependencies relate the entry to everything, so nothing after it jumps ahead either.
  const later = planBatch([entry('a'), entry('x'), brokenEntry('b', json), entry('c')], {size: 8})
  assert.deepEqual(runs(later.members), ['a', 'x'], json)
  assert.deepEqual(
   later.deferred,
   [
    {run: 'b', reason: 'dependent'},
    {run: 'c', reason: 'dependent'}
   ],
   json
  )
  const head = planBatch([brokenEntry('a', json), entry('b'), entry('c')], {size: 8})
  assert.deepEqual(runs(head.members), ['a'], json)
  assert.deepEqual(
   head.deferred,
   [
    {run: 'b', reason: 'dependent'},
    {run: 'c', reason: 'dependent'}
   ],
   json
  )
 }
 for (const json of ['{"scope":null}', '{"scope":["src"]}', '{"scope":7}']) {
  const later = planBatch([entry('a'), brokenEntry('b', json), entry('c', {scope: 'lib'})], {size: 8})
  assert.deepEqual(runs(later.members), ['a', 'c'], json)
  assert.deepEqual(later.deferred, [{run: 'b', reason: 'scope-overlap'}], json)
  const head = planBatch([brokenEntry('a', json), entry('b'), entry('c', {scope: 'lib'})], {size: 8})
  assert.deepEqual(runs(head.members), ['a'], json)
  assert.deepEqual(
   head.deferred,
   [
    {run: 'b', reason: 'scope-overlap'},
    {run: 'c', reason: 'scope-overlap'}
   ],
   json
  )
 }
})

test('admits keeps overlapping real files apart, including case, backslash and folder prefix variants', () => {
 assert.deepEqual(admits([], staged('a', ['src/a.ts'])), {ok: true})
 assert.deepEqual(admits([staged('a', ['src/App.tsx'])], staged('b', ['SRC\\APP.tsx'])), {ok: false, reason: 'file-overlap'})
 assert.deepEqual(admits([staged('a', ['engine/coordinator'])], staged('b', ['engine\\Coordinator\\core.ts'])), {ok: false, reason: 'file-overlap'})
 assert.deepEqual(admits([staged('a', ['x.ts']), staged('b', ['lib/deep/y.ts'])], staged('c', ['z.ts', 'LIB/Deep'])), {ok: false, reason: 'file-overlap'})
 assert.deepEqual(admits([staged('a', ['src/a.ts']), staged('b', ['lib/b.ts'])], staged('c', ['src/ab.ts', 'src/a.tsx'])), {ok: true})
 assert.deepEqual(stage([staged('a', ['src/a.ts']), staged('b', ['Src\\A.ts']), staged('c', ['src/c.ts'])]), ['a', 'c'])
})

test('isManifest matches manifests, lockfiles and check configuration at any depth', () => {
 const names = [
  'package.json',
  'package-lock.json',
  'npm-shrinkwrap.json',
  '.npmrc',
  'yarn.lock',
  'pnpm-lock.yaml',
  'bun.lock',
  'bun.lockb',
  'requirements.txt',
  'requirements-dev.txt',
  'requirements-test.txt',
  'pyproject.toml',
  'go.mod',
  'go.sum',
  'Cargo.toml',
  'Cargo.lock',
  'tsconfig.json',
  'biome.json'
 ]
 for (const name of names) {
  assert.equal(isManifest(name), true, name)
  assert.equal(isManifest(name.toUpperCase()), true, name)
  assert.equal(isManifest('packages/web/' + name), true, name)
  assert.equal(isManifest('Packages\\Web\\' + name.toLowerCase()), true, name)
 }
 for (const path of ['package.json.bak', 'my-package.json', 'src/package.ts', 'package.json/readme.md', 'tsconfig.base.json', 'requirements.in', '']) {
  assert.equal(isManifest(path), false, path)
 }
})

test('a manifest change integrates alone whether it is first or later', () => {
 const manifest = staged('m', ['src/a.ts', 'packages\\ui\\PNPM-LOCK.yaml'])
 assert.deepEqual(admits([], manifest), {ok: true})
 assert.deepEqual(admits([manifest], staged('b', ['src/b.ts'])), {ok: false, reason: 'manifest'})
 assert.deepEqual(admits([staged('a', ['lib/x.ts'])], manifest), {ok: false, reason: 'manifest'})
 assert.deepEqual(admits([staged('a', ['lib/x.ts']), staged('c', ['tsconfig.json'])], staged('d', ['docs/d.md'])), {ok: false, reason: 'manifest'})
 assert.deepEqual(stage([manifest, staged('b', ['src/b.ts']), staged('c', ['src/c.ts'])]), ['m'])
 assert.deepEqual(stage([staged('b', ['src/b.ts']), manifest, staged('c', ['src/c.ts'])]), ['b', 'c'])
 assert.deepEqual(stage([staged('b', ['src/b.ts']), staged('c', ['src/c.ts']), manifest]), ['b', 'c'])
})

test('a different target or mode is deferred', () => {
 const plan = planBatch(
  [entry('a'), entry('b', {target: 'release'}), entry('c', {mode: 'direct'}), entry('d', {target: 'release', mode: 'direct'}), entry('e')],
  {size: 8}
 )
 assert.deepEqual(runs(plan.members), ['a', 'e'])
 assert.deepEqual(plan.deferred, [
  {run: 'b', reason: 'target'},
  {run: 'c', reason: 'mode'},
  {run: 'd', reason: 'target'}
 ])
 const direct = planBatch([entry('a', {mode: 'direct'}), entry('b'), entry('c')], {size: 8})
 assert.deepEqual(runs(direct.members), ['a'])
 assert.deepEqual(direct.deferred, [
  {run: 'b', reason: 'mode'},
  {run: 'c', reason: 'mode'}
 ])
})

test('size 1 returns only the head and repeated planning equals single-candidate order', () => {
 const original = [entry('a'), entry('b', {target: 'dev'}), entry('c'), entry('d', {mode: 'direct'}), entry('e', {task: 'te', depends: ['t-c']})]
 for (const size of [1, 1.5, 0, -3, Number.NaN]) {
  let queue: Entry[] = original
  const order: string[] = []
  for (let step = 0; queue.length > 0 && step < 20; step++) {
   const plan = planBatch(queue, {size})
   assert.equal(plan.members.length, 1, String(size))
   order.push(plan.members[0].run)
   queue = cancel(queue, plan.members[0].run)
  }
  assert.deepEqual(order, runs(original), String(size))
 }
 assert.deepEqual(planBatch([entry('a'), entry('b')], {size: 1}).deferred, [{run: 'b', reason: 'size'}])
})

test('cancel and position stay consistent after removals', () => {
 let queue: Entry[] = []
 for (const run of ['a', 'b', 'c', 'd']) queue = enqueue(queue, entry(run))
 queue = enqueue(queue, entry('b', {attempts: 3}))
 assert.deepEqual(runs(queue), ['a', 'b', 'c', 'd'])
 assert.equal(queue[1].attempts, 0)
 assert.deepEqual(
  ['a', 'b', 'c', 'd', 'x'].map(run => position(queue, run)),
  [1, 2, 3, 4, null]
 )
 queue = cancel(queue, 'b')
 assert.equal(queue.length, 3)
 assert.deepEqual(
  ['a', 'b', 'c', 'd'].map(run => position(queue, run)),
  [1, null, 2, 3]
 )
 queue = cancel(queue, 'missing')
 assert.deepEqual(runs(queue), ['a', 'c', 'd'])
 queue = cancel(queue, 'a')
 assert.deepEqual(
  ['a', 'c', 'd'].map(run => position(queue, run)),
  [null, 1, 2]
 )
 queue = enqueue(queue, entry('b'))
 assert.equal(position(queue, 'b'), 3)
 for (const run of ['c', 'd', 'b']) queue = cancel(queue, run)
 assert.equal(queue.length, 0)
 assert.equal(position(queue, 'c'), null)
})

test('requeueFront puts entries back at the head in the given order', () => {
 const queue = [entry('d'), entry('c'), entry('e')]
 const back = requeueFront(queue, [entry('b', {attempts: 1}), entry('c', {attempts: 2}), entry('b', {attempts: 9})])
 assert.deepEqual(runs(back), ['b', 'c', 'd', 'e'])
 assert.deepEqual(
  back.map(item => item.attempts),
  [1, 2, 0, 0]
 )
 assert.deepEqual(runs(requeueFront(queue, [])), ['d', 'c', 'e'])
 assert.deepEqual(runs(requeueFront([], [entry('y'), entry('x')])), ['y', 'x'])
})

test('splitOnCheck halves a group and names a single member as the culprit', () => {
 assert.deepEqual(splitOnCheck([{run: 'a'}]), {culprit: 'a'})
 assert.deepEqual(splitOnCheck([]), {first: [], rest: []})
 assert.deepEqual(splitOnCheck([{run: 'a'}, {run: 'b'}, {run: 'c'}]), {first: ['a', 'b'], rest: ['c']})
 for (let size = 2; size <= 8; size++) {
  const all = Array.from({length: size}, (_, index) => 'r' + index)
  const split = splitOnCheck(all.map(run => ({run})))
  assert.ok('first' in split)
  assert.equal(split.first.length, Math.ceil(size / 2))
  assert.ok(split.rest.length > 0)
  assert.deepEqual([...split.first, ...split.rest], all)
 }
})

test('a splitOnCheck simulation terminates for sizes 1 to 8 and isolates any single failing member while every other member lands', () => {
 for (let size = 1; size <= 8; size++) {
  const all = Array.from({length: size}, (_, index) => 'r' + index)
  for (const bad of all) {
   const landed: string[] = []
   const culprits: string[] = []
   const pending: string[][] = [all]
   let checks = 0
   while (pending.length > 0) {
    checks++
    assert.ok(checks <= 2 * size + 1, `size ${size} culprit ${bad} did not terminate`)
    const group = pending.shift() ?? []
    if (!group.includes(bad)) {
     landed.push(...group)
     continue
    }
    const split = splitOnCheck(group.map(run => ({run})))
    if ('culprit' in split) culprits.push(split.culprit)
    else pending.unshift(split.first, split.rest)
   }
   assert.deepEqual(culprits, [bad])
   assert.deepEqual(
    landed,
    all.filter(run => run !== bad)
   )
  }
 }
})

test('splitOnReject keeps runs before the first culprit and rebuilds the others', () => {
 const members = ['a', 'b', 'c', 'd', 'e'].map(run => ({run}))
 assert.deepEqual(splitOnReject(members, ['d', 'b']), {keep: ['a'], rejected: ['b', 'd'], rebuild: ['c', 'e']})
 assert.deepEqual(splitOnReject(members, ['a']), {keep: [], rejected: ['a'], rebuild: ['b', 'c', 'd', 'e']})
 assert.deepEqual(splitOnReject(members, ['e', 'zz']), {keep: ['a', 'b', 'c', 'd'], rejected: ['e'], rebuild: []})
 assert.deepEqual(splitOnReject(members, []), {keep: ['a', 'b', 'c', 'd', 'e'], rejected: [], rebuild: []})
 const all = runs(members)
 for (let mask = 0; mask < 1 << all.length; mask++) {
  const culprits = all.filter((_, index) => (mask >> index) & 1)
  const {keep, rejected, rebuild} = splitOnReject(members, culprits)
  assert.deepEqual(rejected, culprits)
  for (const run of rejected) {
   assert.equal(keep.includes(run), false)
   assert.equal(rebuild.includes(run), false)
  }
  assert.deepEqual([...keep, ...rejected, ...rebuild].sort(), all)
 }
})

test('onConflict rejects the head and defers a later member', () => {
 const members = [entry('a'), entry('b'), entry('c')]
 assert.deepEqual(onConflict(members, 'a'), {reject: true})
 assert.deepEqual(onConflict(members, 'b'), {defer: 'b'})
 assert.deepEqual(onConflict(members, 'c'), {defer: 'c'})
})

test('inputs are never mutated', () => {
 const queue = deepFreeze([
  entry('a', {task: 'ta', scope: 'src'}),
  entry('b', {task: 'tb', scope: 'src/b.ts'}),
  entry('c', {task: 'tc', depends: ['ta']}),
  entry('d', {target: 'dev'}),
  entry('e', {scope: 'lib'})
 ])
 const before = structuredClone(queue)
 const extra = deepFreeze(entry('f'))
 const front = deepFreeze([entry('c', {attempts: 1}), entry('x')])
 const chosen = deepFreeze([staged('a', ['src/a.ts']), staged('b', ['package.json'])])
 const next = deepFreeze(staged('c', ['SRC\\A.ts']))
 const culprits = deepFreeze(['b'])
 const paths = deepFreeze(['src\\A.ts'])
 const added = enqueue(queue, extra)
 assert.notEqual(enqueue(queue, queue[0]), queue)
 assert.notEqual(cancel(queue, 'missing'), queue)
 assert.notEqual(requeueFront(queue, []), queue)
 assert.equal(added.length, 6)
 position(queue, 'c')
 requeueFront(queue, front)
 overlaps(paths, paths)
 const plan = planBatch(queue, {size: 4})
 assert.notEqual(plan.members, queue)
 admits(chosen, next)
 splitOnCheck(queue)
 assert.deepEqual(splitOnReject(queue, culprits), {keep: ['a'], rejected: ['b'], rebuild: ['c', 'd', 'e']})
 onConflict(queue, 'a')
 assert.deepEqual(queue, before)
 assert.deepEqual(front, [entry('c', {attempts: 1}), entry('x')])
 assert.deepEqual(chosen, [staged('a', ['src/a.ts']), staged('b', ['package.json'])])
 assert.deepEqual(next, staged('c', ['SRC\\A.ts']))
 assert.deepEqual(culprits, ['b'])
 assert.deepEqual(paths, ['src\\A.ts'])
 assert.deepEqual(extra, entry('f'))
})
