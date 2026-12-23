import assert from 'node:assert/strict'
import {existsSync, readdirSync, writeFileSync} from 'node:fs'
import {lstat, mkdir, mkdtemp, readdir, readFile, rm, stat, symlink, unlink, utimes, writeFile} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import path from 'node:path'
import test, {type TestContext} from 'node:test'
import {type InstallFacts, installKey, openStore} from '../engine/verification/dependency-store.ts'

const FILES: Record<string, string | Buffer> = {
 '.package-lock.json': '{"lockfileVersion":3}\n',
 'a/index.js': 'module.exports = 1\n',
 'a/package.json': '{"name":"a","version":"1.0.0"}\n',
 'b/c/data.bin': Buffer.from([0, 1, 2, 254, 255]),
 'b/empty.txt': ''
}

const base: InstallFacts = {
 lock: '{"lockfileVersion":3}',
 manifest: '{}',
 npmrc: '',
 node: 'v26.0.0',
 npm: '11.0.0',
 platform: 'win32',
 arch: 'x64',
 policy: 'npm.cmd ci --offline'
}
const keyOf = (policy: string) => installKey({...base, policy})

async function setup(t: TestContext) {
 const dir = await mkdtemp(path.join(tmpdir(), 'orbit-store-test-'))
 t.after(() => rm(dir, {recursive: true, force: true, maxRetries: 3}))
 const root = path.join(dir, 'store')
 const store = await openStore(root)
 let count = 0
 const worktree = async () => {
  const tree = path.join(dir, 'worktree-' + count++)
  await mkdir(tree)
  return path.join(tree, 'node_modules')
 }
 return {dir, root, store, worktree}
}

// A fake install that writes a small tree, including an empty directory.
function installer(dest: string, calls: {count: number}, files: Record<string, string | Buffer> = FILES) {
 return async () => {
  calls.count++
  for (const [rel, data] of Object.entries(files)) {
   await mkdir(path.dirname(path.join(dest, rel)), {recursive: true})
   await writeFile(path.join(dest, rel), data)
  }
  await mkdir(path.join(dest, 'empty', 'nested'), {recursive: true})
  return 'installed'
 }
}

// Every entry below dir: directories as 'dir', files as base64, and a failure for anything else.
async function contents(dir: string) {
 const found: Record<string, string> = {}
 const visit = async (rel: string) => {
  for (const entry of await readdir(path.join(dir, rel), {withFileTypes: true})) {
   const child = rel ? rel + '/' + entry.name : entry.name
   const full = path.join(dir, child)
   const info = await lstat(full)
   assert.ok(!info.isSymbolicLink(), child + ' is a link')
   if (info.isDirectory()) {
    found[child] = 'dir'
    await visit(child)
   } else {
    assert.ok(info.isFile(), child + ' is not a regular file')
    assert.equal((await stat(full)).nlink, 1, child + ' is hard linked')
    found[child] = (await readFile(full)).toString('base64')
   }
  }
 }
 await visit('')
 return found
}

const expected = () => {
 const found: Record<string, string> = {a: 'dir', b: 'dir', 'b/c': 'dir', empty: 'dir', 'empty/nested': 'dir'}
 for (const [rel, data] of Object.entries(FILES)) found[rel] = (typeof data === 'string' ? Buffer.from(data) : data).toString('base64')
 return found
}

const names = async (root: string) => (await readdir(root)).sort()
const never = async () => {
 throw Error('install must not run')
}
const quiet = () => {}
const tick = () => new Promise(resolve => setImmediate(resolve))

// A tree large enough that a copy spans many turns of the event loop. 'zzz.txt' sorts last, so it is copied last.
function many(count = 300) {
 const files: Record<string, string | Buffer> = {'large.bin': Buffer.alloc(4 * 1024 * 1024, 7), 'zzz.txt': 'last\n'}
 for (let i = 0; i < count; i++) files['package-' + i + '/index.js'] = 'module.exports = ' + i + '\n'
 return files
}

// Tracks whether a promise has settled, so a polling loop can never outlive the call it watches.
function settled(pending: Promise<unknown>) {
 const state = {done: false}
 pending.then(
  () => {
   state.done = true
  },
  () => {
   state.done = true
  }
 )
 return state
}

test('installKey is a SHA-256 hex digest that changes with every fact', () => {
 const key = installKey(base)
 assert.match(key, /^[0-9a-f]{64}$/)
 assert.equal(installKey({...base}), key)
 const keys = new Set([key])
 const changes: Partial<InstallFacts>[] = [
  {lock: '{"lockfileVersion":2}'},
  {manifest: '{"name":"x"}'},
  {npmrc: 'registry=https://registry.npmjs.org/'},
  {node: 'v26.0.1'},
  {npm: '11.0.1'},
  {platform: 'linux'},
  {arch: 'arm64'},
  {policy: 'npm.cmd ci --offline --ignore-scripts'}
 ]
 for (const change of changes) keys.add(installKey({...base, ...change}))
 assert.equal(keys.size, changes.length + 1)
 // Moving text between fields is still a different set of facts.
 assert.notEqual(installKey({...base, lock: 'ab', manifest: ''}), installKey({...base, lock: 'a', manifest: 'b'}))
})

test('a miss installs once and stores the tree, a hit copies it byte for byte', async t => {
 const {root, store, worktree} = await setup(t)
 const key = keyOf('hit')
 const calls = {count: 0}
 const first = await worktree()
 assert.deepEqual(await store.materialize(key, first, AbortSignal.timeout(10000), installer(first, calls), quiet), {source: 'store-miss', output: 'installed'})
 assert.deepEqual(await names(root), [key])
 const manifest = JSON.parse(await readFile(path.join(root, key, 'manifest.json'), 'utf8'))
 assert.equal(manifest.key, key)
 assert.equal(manifest.files.length, Object.keys(FILES).length)
 const second = await worktree()
 const hit = await store.materialize(key, second, AbortSignal.timeout(10000), never, quiet)
 assert.equal(hit.source, 'store-hit')
 assert.equal(calls.count, 1)
 assert.deepEqual(await contents(second), expected())
 assert.deepEqual(await contents(second), await contents(first))
})

test('editing a copy never changes the store or a later copy', async t => {
 const {root, store, worktree} = await setup(t)
 const key = keyOf('edit')
 const calls = {count: 0}
 const first = await worktree()
 await store.materialize(key, first, AbortSignal.timeout(10000), installer(first, calls), quiet)
 const second = await worktree()
 await store.materialize(key, second, AbortSignal.timeout(10000), never, quiet)
 await writeFile(path.join(second, 'a', 'index.js'), 'module.exports = 2\n')
 await writeFile(path.join(second, 'added.js'), 'extra\n')
 await rm(path.join(second, 'b'), {recursive: true})
 assert.equal(await readFile(path.join(root, key, 'tree', 'a', 'index.js'), 'utf8'), 'module.exports = 1\n')
 const third = await worktree()
 assert.equal((await store.materialize(key, third, AbortSignal.timeout(10000), never, quiet)).source, 'store-hit')
 assert.deepEqual(await contents(third), expected())
 assert.equal(calls.count, 1)
})

test('two concurrent calls with one key run one install', async t => {
 const {store, worktree} = await setup(t)
 const key = keyOf('concurrent')
 const calls = {count: 0}
 const gate = Promise.withResolvers<void>()
 const [a, b] = [await worktree(), await worktree()]
 const install = installer(a, calls)
 const labels: string[] = []
 const first = store.materialize(
  key,
  a,
  AbortSignal.timeout(10000),
  async () => {
   await gate.promise
   return install()
  },
  quiet
 )
 const second = store.materialize(key, b, AbortSignal.timeout(10000), installer(b, calls), label => labels.push(label))
 assert.deepEqual(labels, ['Waiting for a matching dependency install'])
 gate.resolve()
 assert.equal((await first).source, 'store-miss')
 assert.equal((await second).source, 'store-hit')
 assert.equal(calls.count, 1)
 assert.deepEqual(await contents(b), expected())
})

test('a waiter runs its own install when nothing was stored', async t => {
 const {dir, root, store, worktree} = await setup(t)
 const key = keyOf('fallback')
 const calls = {count: 0}
 const [a, b] = [await worktree(), await worktree()]
 const outside = path.join(dir, 'outside')
 await mkdir(outside)
 const linked = path.join(a, 'linked')
 t.after(() => unlink(linked).catch(() => {}))
 const gate = Promise.withResolvers<void>()
 const first = store.materialize(
  key,
  a,
  AbortSignal.timeout(10000),
  async () => {
   await gate.promise
   await installer(a, calls)()
   await symlink(outside, linked, 'junction')
   return 'linked'
  },
  quiet
 )
 const second = store.materialize(key, b, AbortSignal.timeout(10000), installer(b, calls), quiet)
 gate.resolve()
 assert.deepEqual(await first, {source: 'bypass', output: 'linked'})
 assert.deepEqual(await second, {source: 'store-miss', output: 'installed'})
 assert.equal(calls.count, 2)
 assert.deepEqual(await names(root), [key])
})

test('a tree with a symbolic link or junction is bypassed and nothing is stored', async t => {
 const {dir, root, store, worktree} = await setup(t)
 const key = keyOf('link')
 const calls = {count: 0}
 const dest = await worktree()
 const outside = path.join(dir, 'outside')
 await mkdir(outside)
 await writeFile(path.join(outside, 'secret.txt'), 'outside\n')
 const linked = path.join(dest, 'a', 'linked')
 t.after(() => unlink(linked).catch(() => {}))
 const result = await store.materialize(
  key,
  dest,
  AbortSignal.timeout(10000),
  async () => {
   await installer(dest, calls)()
   await symlink(outside, linked, 'junction')
   return 'installed'
  },
  quiet
 )
 assert.deepEqual(result, {source: 'bypass', output: 'installed'})
 assert.deepEqual(await names(root), [])
 assert.equal(await readFile(path.join(outside, 'secret.txt'), 'utf8'), 'outside\n')
})

test('abort while waiting rejects with the reason and leaves no destination or temporary folder', async t => {
 const {root, store, worktree} = await setup(t)
 const key = keyOf('abort-wait')
 const calls = {count: 0}
 const [a, b] = [await worktree(), await worktree()]
 const gate = Promise.withResolvers<void>()
 const install = installer(a, calls)
 const first = store.materialize(
  key,
  a,
  AbortSignal.timeout(10000),
  async () => {
   await gate.promise
   return install()
  },
  quiet
 )
 const controller = new AbortController()
 const reason = Error('stop waiting')
 const waiting = Promise.withResolvers<void>()
 const second = store.materialize(key, b, controller.signal, installer(b, calls), label => {
  if (label.startsWith('Waiting')) waiting.resolve()
 })
 await waiting.promise
 controller.abort(reason)
 await assert.rejects(second, error => error === reason)
 assert.equal(existsSync(b), false)
 gate.resolve()
 assert.equal((await first).source, 'store-miss')
 assert.equal(calls.count, 1)
 assert.deepEqual(await names(root), [key])
})

test('abort during a copy removes the partial destination and keeps the entry', async t => {
 const {root, store, worktree} = await setup(t)
 const key = keyOf('abort-copy')
 const files: Record<string, string | Buffer> = {'large.bin': Buffer.alloc(4 * 1024 * 1024, 7)}
 for (let i = 0; i < 200; i++) files['package-' + i + '/index.js'] = 'module.exports = ' + i + '\n'
 const calls = {count: 0}
 const first = await worktree()
 await store.materialize(key, first, AbortSignal.timeout(20000), installer(first, calls, files), quiet)
 const dest = await worktree()
 const controller = new AbortController()
 const reason = Error('stop copying')
 const copying = store.materialize(key, dest, controller.signal, never, quiet)
 // The destination appears when the copy starts. Directories are created one by one after it.
 while (!existsSync(dest)) await new Promise(resolve => setImmediate(resolve))
 controller.abort(reason)
 await assert.rejects(copying, error => error === reason)
 assert.equal(existsSync(dest), false)
 assert.deepEqual(await names(root), [key])
 const again = await worktree()
 assert.equal((await store.materialize(key, again, AbortSignal.timeout(20000), never, quiet)).source, 'store-hit')
 assert.equal(calls.count, 1)
})

test('abort during an install removes the destination it created and its temporary folder', async t => {
 const {root, store, worktree} = await setup(t)
 const key = keyOf('abort-install')
 const dest = await worktree()
 const controller = new AbortController()
 const reason = Error('stop installing')
 const calls = {count: 0}
 const install = installer(dest, calls)
 await assert.rejects(
  store.materialize(
   key,
   dest,
   controller.signal,
   async () => {
    await install()
    controller.abort(reason)
    throw reason
   },
   quiet
  ),
  error => error === reason
 )
 assert.equal(existsSync(dest), false)
 assert.deepEqual(await names(root), [])
})

test('abort during the snapshot copy removes the new install and its temporary folder', async t => {
 const {root, store, worktree} = await setup(t)
 const key = keyOf('abort-snapshot')
 const files = many()
 const calls = {count: 0}
 const dest = await worktree()
 const controller = new AbortController()
 const reason = Error('stop storing')
 const storing = store.materialize(key, dest, controller.signal, installer(dest, calls, files), quiet)
 const state = settled(storing)
 // install() has resolved once the snapshot's temporary folder appears; the copy into it follows.
 while (!state.done && !readdirSync(root).some(name => name.startsWith(key + '.tmp-'))) await tick()
 assert.equal(state.done, false, 'the snapshot finished before it could be cancelled')
 assert.equal(calls.count, 1)
 controller.abort(reason)
 await assert.rejects(storing, error => error === reason)
 assert.equal(existsSync(dest), false)
 assert.deepEqual(await names(root), [])
 // Nothing was stored, so the next call installs again.
 const again = await worktree()
 assert.equal((await store.materialize(key, again, AbortSignal.timeout(20000), installer(again, calls, files), quiet)).source, 'store-miss')
 assert.equal(calls.count, 2)
 assert.deepEqual(await names(root), [key])
})

test('a destination problem during a copy keeps the stored entry and runs the normal install', async t => {
 const {root, store, worktree} = await setup(t)
 const key = keyOf('blocked')
 const files = many()
 const calls = {count: 0}
 const first = await worktree()
 await store.materialize(key, first, AbortSignal.timeout(20000), installer(first, calls, files), quiet)
 const dest = await worktree()
 const copying = store.materialize(key, dest, AbortSignal.timeout(20000), installer(dest, calls, files), quiet)
 const state = settled(copying)
 // Directories are created one by one before any file is copied, and zzz.txt is copied last.
 while (!state.done && !existsSync(dest)) await tick()
 assert.equal(state.done, false)
 // The copy cannot create a file that already exists: a failure on the writing side, as with a full disk.
 writeFileSync(path.join(dest, 'zzz.txt'), 'in the way')
 assert.deepEqual(await copying, {source: 'bypass', output: 'installed'})
 assert.equal(calls.count, 2)
 assert.equal(await readFile(path.join(dest, 'zzz.txt'), 'utf8'), 'last\n')
 // The good entry was neither set aside nor replaced.
 assert.deepEqual(await names(root), [key])
 const again = await worktree()
 assert.equal((await store.materialize(key, again, AbortSignal.timeout(20000), never, quiet)).source, 'store-hit')
 assert.deepEqual(await contents(again), await contents(first))
})

test('a store folder removed or replaced after opening never fails an install', async t => {
 const {dir, root, store, worktree} = await setup(t)
 const key = keyOf('gone')
 const calls = {count: 0}
 await rm(root, {recursive: true})
 const first = await worktree()
 assert.deepEqual(await store.materialize(key, first, AbortSignal.timeout(10000), installer(first, calls), quiet), {source: 'store-miss', output: 'installed'})
 const second = await worktree()
 assert.equal((await store.materialize(key, second, AbortSignal.timeout(10000), never, quiet)).source, 'store-hit')
 // A junction in its place is never followed: the install runs as usual and nothing is written through it.
 const elsewhere = path.join(dir, 'elsewhere')
 await mkdir(elsewhere)
 await rm(root, {recursive: true})
 await symlink(elsewhere, root, 'junction')
 t.after(() => unlink(root).catch(() => {}))
 const third = await worktree()
 assert.deepEqual(await store.materialize(key, third, AbortSignal.timeout(10000), installer(third, calls), quiet), {source: 'bypass', output: 'installed'})
 assert.deepEqual(await contents(third), expected())
 assert.deepEqual(await readdir(elsewhere), [])
 assert.equal(calls.count, 2)
 await assert.rejects(store.prune(), /Unsafe dependency store directory/)
})

test('three concurrent calls with one key never install at the same time', async t => {
 const {dir, root, store, worktree} = await setup(t)
 const key = keyOf('three')
 const calls = {count: 0}
 const [a, b, c] = [await worktree(), await worktree(), await worktree()]
 const outside = path.join(dir, 'outside')
 await mkdir(outside)
 const linked = path.join(a, 'linked')
 t.after(() => unlink(linked).catch(() => {}))
 const gate = Promise.withResolvers<void>()
 // The first install stores nothing. The two waiters are released together; one installs, the other copies its result.
 const first = store.materialize(
  key,
  a,
  AbortSignal.timeout(10000),
  async () => {
   await gate.promise
   await installer(a, calls)()
   await symlink(outside, linked, 'junction')
   return 'linked'
  },
  quiet
 )
 const second = store.materialize(key, b, AbortSignal.timeout(10000), installer(b, calls), quiet)
 const third = store.materialize(key, c, AbortSignal.timeout(10000), installer(c, calls), quiet)
 gate.resolve()
 assert.equal((await first).source, 'bypass')
 assert.deepEqual([(await second).source, (await third).source].sort(), ['store-hit', 'store-miss'])
 assert.equal(calls.count, 2)
 assert.deepEqual(await contents(b), expected())
 assert.deepEqual(await contents(c), expected())
 assert.deepEqual(await names(root), [key])
})

test('copying a large tree emits no listener warning', async t => {
 const warnings: string[] = []
 const listen = (warning: Error) => warnings.push(warning.name)
 process.on('warning', listen)
 t.after(() => process.off('warning', listen))
 const {store, worktree} = await setup(t)
 const key = keyOf('warning')
 const files = many(64)
 const calls = {count: 0}
 const first = await worktree()
 assert.equal((await store.materialize(key, first, AbortSignal.timeout(20000), installer(first, calls, files), quiet)).source, 'store-miss')
 const second = await worktree()
 assert.equal((await store.materialize(key, second, AbortSignal.timeout(20000), never, quiet)).source, 'store-hit')
 await tick()
 assert.deepEqual(
  warnings.filter(name => name === 'MaxListenersExceededWarning'),
  []
 )
})

test('a destination that existed before the call is never removed', async t => {
 const {root, store, worktree} = await setup(t)
 const key = keyOf('existing')
 const dest = await worktree()
 await mkdir(dest)
 await writeFile(path.join(dest, 'keep.txt'), 'keep\n')
 const controller = new AbortController()
 const reason = Error('stop')
 await assert.rejects(
  store.materialize(
   key,
   dest,
   controller.signal,
   async () => {
    controller.abort(reason)
    throw reason
   },
   quiet
  ),
  error => error === reason
 )
 assert.equal(await readFile(path.join(dest, 'keep.txt'), 'utf8'), 'keep\n')
 assert.deepEqual(await store.materialize(key, dest, AbortSignal.timeout(10000), async () => 'plain', quiet), {source: 'bypass', output: 'plain'})
 assert.deepEqual(await names(root), [])
})

test('a corrupted, truncated, missing or unexpected stored file is set aside and rebuilt', async t => {
 const damage: Record<string, (entry: string) => Promise<void>> = {
  corrupted: entry => writeFile(path.join(entry, 'tree', 'a', 'index.js'), 'module.exports = 9\n'),
  truncated: entry => writeFile(path.join(entry, 'tree', 'a', 'package.json'), '{"name":"a"'),
  'missing file': entry => rm(path.join(entry, 'tree', 'b', 'c', 'data.bin')),
  'missing manifest': entry => rm(path.join(entry, 'manifest.json')),
  'unreadable manifest': entry => writeFile(path.join(entry, 'manifest.json'), '{"key":'),
  'extra file': entry => writeFile(path.join(entry, 'tree', 'a', 'extra.js'), ''),
  'extra directory': entry => mkdir(path.join(entry, 'tree', 'extra')),
  'unreadable entry': async entry => {
   await rm(entry, {recursive: true})
   await writeFile(entry, 'not a folder')
  }
 }
 for (const [name, apply] of Object.entries(damage)) {
  const {root, store, worktree} = await setup(t)
  const key = keyOf(name)
  const calls = {count: 0}
  const first = await worktree()
  await store.materialize(key, first, AbortSignal.timeout(10000), installer(first, calls), quiet)
  await apply(path.join(root, key))
  const second = await worktree()
  const rebuilt = await store.materialize(key, second, AbortSignal.timeout(10000), installer(second, calls), quiet)
  assert.equal(rebuilt.source, 'store-miss', name)
  assert.equal(calls.count, 2, name)
  assert.deepEqual(await contents(second), expected(), name)
  const listed = await names(root)
  assert.equal(listed.length, 2, name)
  assert.ok(listed.includes(key), name)
  assert.ok(
   listed.some(entry => entry.startsWith(key + '.bad-')),
   name
  )
  const third = await worktree()
  assert.equal((await store.materialize(key, third, AbortSignal.timeout(10000), never, quiet)).source, 'store-hit', name)
  assert.deepEqual(await contents(third), expected(), name)
 }
})

test('a leftover temporary folder from a crashed writer is ignored and pruned', async t => {
 const {root, store, worktree} = await setup(t)
 const key = keyOf('crash')
 const crashed = path.join(root, key + '.tmp-crashed')
 const recent = path.join(root, key + '.tmp-recent')
 const bad = path.join(root, key + '.bad-' + (Date.now() - 3 * 60 * 60 * 1000))
 for (const folder of [crashed, recent, bad]) {
  await mkdir(path.join(folder, 'tree', 'a'), {recursive: true})
  await writeFile(path.join(folder, 'tree', 'a', 'index.js'), 'partial')
 }
 const old = new Date(Date.now() - 2 * 60 * 60 * 1000)
 await utimes(crashed, old, old)
 const calls = {count: 0}
 const dest = await worktree()
 assert.equal((await store.materialize(key, dest, AbortSignal.timeout(10000), installer(dest, calls), quiet)).source, 'store-miss')
 assert.deepEqual(await contents(dest), expected())
 await store.prune()
 assert.deepEqual(await names(root), [key, path.basename(recent)].sort())
 const again = await worktree()
 assert.equal((await store.materialize(key, again, AbortSignal.timeout(10000), never, quiet)).source, 'store-hit')
})

test('prune keeps the most recently used entries', async t => {
 const {root, store, worktree} = await setup(t)
 const keys = ['one', 'two', 'three'].map(keyOf)
 const calls = {count: 0}
 for (const [i, key] of keys.entries()) {
  const dest = await worktree()
  await store.materialize(key, dest, AbortSignal.timeout(10000), installer(dest, calls), quiet)
  const time = new Date(Date.now() - (3 - i) * 60 * 60 * 1000)
  await utimes(path.join(root, key, 'manifest.json'), time, time)
 }
 await store.prune()
 assert.deepEqual(await names(root), [...keys].sort())
 // Using the oldest entry makes it the most recent one.
 const dest = await worktree()
 assert.equal((await store.materialize(keys[0], dest, AbortSignal.timeout(10000), never, quiet)).source, 'store-hit')
 await store.prune(2)
 assert.deepEqual(await names(root), [keys[0], keys[2]].sort())
 await store.prune(0)
 assert.deepEqual(await names(root), [])
 assert.equal(calls.count, 3)
})

test('the store folder cannot be a symbolic link or junction', async t => {
 const {dir} = await setup(t)
 const real = path.join(dir, 'real')
 const linked = path.join(dir, 'linked')
 await mkdir(real)
 await symlink(real, linked, 'junction')
 t.after(() => unlink(linked).catch(() => {}))
 await assert.rejects(openStore(linked), /Unsafe dependency store directory/)
 assert.deepEqual(await readdir(real), [])
})
