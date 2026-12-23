import assert from 'node:assert/strict'
import {execFileSync} from 'node:child_process'
import {mkdtemp, rm, writeFile, mkdir, symlink, unlink, access, readFile, readdir} from 'node:fs/promises'
import path from 'node:path'
import {tmpdir} from 'node:os'
import test, {type TestContext} from 'node:test'
import {setTimeout as delay} from 'node:timers/promises'
import {prepareDependencies} from '../engine/verification/dependencies.ts'
import {type DependencyStore, openStore} from '../engine/verification/dependency-store.ts'
import {ci} from '../engine/verification/verification-detect.ts'
import {type InstallMetric, readInstall} from '../src/shared/delivery.ts'

const windows = {skip: process.platform !== 'win32', timeout: 20000}
async function fixture(t: TestContext) {
 const dir = await mkdtemp(path.join(tmpdir(), 'orbit-npm-recovery-'))
 t.after(() => rm(dir, {recursive: true, force: true, maxRetries: 3}))
 const git = (...args: string[]) =>
  execFileSync(
   'git',
   ['-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', '-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=disabled', ...args],
   {cwd: dir, windowsHide: true}
  )
 git('init', '-q')
 await writeFile(path.join(dir, 'package.json'), '{}')
 await writeFile(path.join(dir, 'package-lock.json'), '{"lockfileVersion":3,"packages":{"":{}}}')
 git('add', '--', 'package.json', 'package-lock.json')
 git('commit', '-qm', 'Fixture')
 const modules = path.join(dir, 'node_modules')
 const controller = new AbortController()
 const events: string[] = []
 const run = (runner: () => Promise<string>, progress: (label: string) => void = label => events.push(label), setup: string = ci) =>
  prepareDependencies({setup}, dir, controller.signal, progress, async (root, command, signal) => {
   assert.equal(root, dir)
   assert.equal(command, setup)
   assert.equal(signal, controller.signal)
   return runner()
  })
 const fail = (code = 'EPERM', dest = modules) =>
  Object.assign(Error('Configured check failed'), {
   output: ['npm error code ' + code, 'npm error syscall mkdir', 'npm error path ' + dest, 'npm error errno -4048'].join('\r\n')
  })
 return {run, dir, events, fail, modules, controller, git}
}

test('Windows npm setup retries a transient worktree permission error without worker intervention', windows, async t => {
 const {run, events, fail, modules} = await fixture(t)
 let calls = 0
 const result = await run(async () => {
  if (++calls === 1) throw fail()
  await mkdir(modules)
  return 'installed'
 })
 assert.equal(result.output, 'installed')
 assert.equal(calls, 2)
 assert.deepEqual(events, ['Installing npm dependencies', 'Retrying npm after a Windows file lock', 'Installing npm dependencies'])
 await access(path.join(modules, '.gitignore'))
})

test('Windows install retries are bounded, scoped to node_modules and limited to the built-in command', windows, async t => {
 const {dir, modules, run, fail} = await fixture(t)
 for (const [code, dest, setup, expected] of [
  ['EACCES', path.join(modules, 'package', 'bin'), ci, 3],
  ['EPERM', path.join(dir, 'node_modules-backup'), ci, 1],
  ['EBUSY', path.resolve(modules, '..', '..', 'outside'), ci, 1],
  ['EPERM', modules, 'custom setup', 1],
  ['EINVAL', modules, ci, 1]
 ] as const) {
  let calls = 0
  const error = fail(code, dest)
  await assert.rejects(
   run(
    async () => {
     calls++
     throw error
    },
    undefined,
    setup
   ),
   e => e === error
  )
  assert.equal(calls, expected)
 }
})

test('a replaced dependency directory cannot redirect a Windows retry', windows, async t => {
 const {dir, modules, run, fail} = await fixture(t)
 const other = path.join(dir, 'other')
 await mkdir(other)
 let calls = 0
 try {
  await assert.rejects(
   run(async () => {
    calls++
    await symlink(other, modules, 'junction')
    throw fail()
   }),
   /Unsafe dependency directory/
  )
  assert.equal(calls, 1)
  await assert.rejects(access(path.join(other, '.gitignore')))
 } finally {
  await unlink(modules).catch(() => {})
 }
})

test('cancellation during the Windows retry delay prevents a new attempt', windows, async t => {
 const {run, controller, fail} = await fixture(t)
 let calls = 0
 await assert.rejects(
  run(
   async () => {
    calls++
    throw fail('EBUSY')
   },
   message => {
    if (message.startsWith('Retrying')) controller.abort()
   }
  ),
  /aborted/i
 )
 assert.equal(calls, 1)
})

test('Windows installs queue across worktrees and skip a cancelled waiter even if the first install fails', windows, async t => {
 const [a, b, c] = await Promise.all([fixture(t), fixture(t), fixture(t)])
 const started = Promise.withResolvers<void>(),
  release = Promise.withResolvers<void>(),
  waiting = Promise.withResolvers<void>()
 const order: string[] = []
 const first = a.run(async () => {
  order.push('first')
  started.resolve()
  await release.promise
  throw Error('installation failed')
 })
 await started.promise
 try {
  const skipped = b.run(
   async () => {
    order.push('skipped')
    return ''
   },
   label => {
    if (label === 'Waiting for npm installer') waiting.resolve()
   }
  )
  await waiting.promise
  const lastWaiting = Promise.withResolvers<void>()
  const last = c.run(
   async () => {
    order.push('last')
    return 'ready'
   },
   label => {
    if (label === 'Waiting for npm installer') lastWaiting.resolve()
   }
  )
  await lastWaiting.promise
  b.controller.abort()
  await assert.rejects(skipped, /aborted/i)
  assert.deepEqual(order, ['first'])
  release.resolve()
  await assert.rejects(first, /installation failed/)
  assert.equal((await last).output, 'ready')
  assert.deepEqual(order, ['first', 'last'])
 } finally {
  release.resolve()
 }
})

async function temporaryStore(t: TestContext) {
 const dir = await mkdtemp(path.join(tmpdir(), 'orbit-npm-store-'))
 t.after(() => rm(dir, {recursive: true, force: true, maxRetries: 3}))
 return openStore(path.join(dir, 'store'))
}

// Wraps a store and counts materialize calls. Without a real store every call fails the test.
function spyStore(real?: DependencyStore) {
 const count = {used: 0}
 const store: DependencyStore = {
  materialize: async (...args) => {
   count.used++
   if (!real) throw Error('the store must not be used')
   return real.materialize(...args)
  },
  prune: async () => {}
 }
 return {count, store}
}

const stampOf = (modules: string) =>
 readFile(path.join(modules, '.orbit-deps.json'), 'utf8').then(
  text => String(JSON.parse(text).key),
  () => ''
 )

// A fake install that writes one package into node_modules.
const installInto = (modules: string, calls: {count: number}) => async () => {
 calls.count++
 await mkdir(path.join(modules, 'left-pad'), {recursive: true})
 await writeFile(path.join(modules, 'left-pad', 'index.js'), 'module.exports = ' + calls.count + '\n')
 return 'installed'
}

test('without options the runner receives exactly the same calls as before', windows, async t => {
 for (const [forBuilder, existing] of [
  [false, false],
  [true, false],
  [false, true],
  [true, true]
 ] as const) {
  const {dir, modules, controller, fail} = await fixture(t)
  if (existing) await mkdir(modules)
  const calls: string[][] = []
  let failures = 1
  const result = await prepareDependencies(
   {setup: ci},
   dir,
   controller.signal,
   () => {},
   async (root, command, signal) => {
    assert.equal(signal, controller.signal)
    calls.push([root, command])
    if (failures-- > 0) throw fail()
    await mkdir(modules, {recursive: true})
    return 'installed'
   },
   forBuilder
  )
  assert.equal(result.output, 'installed')
  assert.deepEqual(calls, [
   [dir, ci],
   [dir, ci]
  ])
  assert.deepEqual(await readdir(modules), ['.gitignore'])
 }
 const {dir, controller} = await fixture(t)
 let called = false
 await prepareDependencies(
  {},
  dir,
  controller.signal,
  () => {},
  async () => {
   called = true
   return ''
  }
 )
 assert.equal(called, false)
})

test('with onMetric a retry after a Windows file lock is counted', windows, async t => {
 const {dir, modules, controller, fail} = await fixture(t)
 const metrics: InstallMetric[] = []
 let calls = 0
 const result = await prepareDependencies(
  {setup: ci},
  dir,
  controller.signal,
  () => {},
  async () => {
   if (++calls === 1) throw fail()
   await mkdir(modules)
   return 'installed'
  },
  false,
  {onMetric: metric => metrics.push(metric)}
 )
 assert.equal(result.output, 'installed')
 assert.equal(calls, 2)
 assert.equal(metrics.length, 1)
 const [metric] = metrics
 assert.deepEqual(readInstall(metric), metric)
 assert.equal(metric.source, 'npm')
 assert.equal(metric.retries, 1)
 assert.equal(metric.warmed, false)
 assert.ok(metric.ms >= metric.waitedMs)
 // Without a store nothing but the 3.7 marker is written.
 assert.deepEqual(await readdir(modules), ['.gitignore'])
})

test('with a store the second prepare of an identical fixture does not call the runner', windows, async t => {
 const [a, b] = await Promise.all([fixture(t), fixture(t)])
 const store = await temporaryStore(t)
 const metrics: InstallMetric[] = []
 const options = {store, onMetric: (metric: InstallMetric) => metrics.push(metric)}
 let calls = 0
 const first = await prepareDependencies(
  {setup: ci},
  a.dir,
  a.controller.signal,
  () => {},
  async () => {
   calls++
   await mkdir(path.join(a.modules, 'left-pad'), {recursive: true})
   await writeFile(path.join(a.modules, 'left-pad', 'index.js'), 'module.exports = 1\n')
   return 'installed'
  },
  false,
  options
 )
 assert.equal(first.output, 'installed')
 await prepareDependencies(
  {setup: ci},
  b.dir,
  b.controller.signal,
  () => {},
  async () => {
   throw Error('the runner must not run on a store hit')
  },
  false,
  options
 )
 assert.equal(calls, 1)
 assert.deepEqual(
  metrics.map(metric => metric.source),
  ['store-miss', 'store-hit']
 )
 assert.equal(await readFile(path.join(b.modules, 'left-pad', 'index.js'), 'utf8'), 'module.exports = 1\n')
 await access(path.join(b.modules, '.gitignore'))
 const stamp = JSON.parse(await readFile(path.join(b.modules, '.orbit-deps.json'), 'utf8'))
 assert.match(stamp.key, /^[0-9a-f]{64}$/)
 assert.deepEqual(JSON.parse(await readFile(path.join(a.modules, '.orbit-deps.json'), 'utf8')), stamp)
})

test('a builder resume with a matching stamp reports kept', windows, async t => {
 const {dir, modules, controller} = await fixture(t)
 const store = await temporaryStore(t)
 const metrics: InstallMetric[] = []
 let calls = 0
 const prepare = () =>
  prepareDependencies(
   {setup: ci},
   dir,
   controller.signal,
   () => {},
   async () => {
    calls++
    await mkdir(modules, {recursive: true})
    await writeFile(path.join(modules, 'marker.js'), String(calls))
    return 'installed'
   },
   true,
   {store, onMetric: metric => metrics.push(metric)}
  )
 await prepare()
 await prepare()
 assert.equal(calls, 1)
 assert.deepEqual(
  metrics.map(metric => metric.source),
  ['store-miss', 'kept']
 )
 // A different stamp is a different install: the builder installs again in its own directory.
 await writeFile(path.join(modules, '.orbit-deps.json'), JSON.stringify({key: '0'.repeat(64)}))
 await prepare()
 assert.equal(calls, 2)
 assert.equal(await readFile(path.join(modules, 'marker.js'), 'utf8'), '2')
 await prepare()
 assert.equal(calls, 2)
 assert.deepEqual(
  metrics.map(metric => metric.source),
  ['store-miss', 'kept', 'npm', 'kept']
 )
})

test('with a store, custom setup commands, unlocked projects and Python never use the store', windows, async t => {
 const {count, store} = spyStore()
 const metrics: InstallMetric[] = []
 const options = {store, onMetric: (metric: InstallMetric) => metrics.push(metric)}
 {
  const {dir, modules, controller} = await fixture(t)
  const commands: string[] = []
  const result = await prepareDependencies(
   {setup: 'custom setup'},
   dir,
   controller.signal,
   () => {},
   async (_, command) => {
    commands.push(command)
    await mkdir(modules)
    return 'custom'
   },
   true,
   options
  )
  assert.equal(result.output, 'custom')
  assert.deepEqual(commands, ['custom setup'])
  assert.equal(await stampOf(modules), '')
 }
 {
  const {dir, modules, controller, git} = await fixture(t)
  git('rm', '-q', '--', 'package-lock.json')
  git('commit', '-qm', 'Unlocked')
  const commands: string[] = []
  const result = await prepareDependencies(
   {setup: ci},
   dir,
   controller.signal,
   () => {},
   async (_, command) => {
    commands.push(command)
    await mkdir(modules)
    return 'installed'
   },
   true,
   options
  )
  assert.equal(result.output, 'installed')
  assert.deepEqual(commands, [ci])
  assert.equal(await stampOf(modules), '')
 }
 {
  const {dir, modules, controller} = await fixture(t)
  let called = false
  // Stop as soon as the Python path is chosen; it must not touch the store either way.
  await assert.rejects(
   prepareDependencies(
    {verification: {selected: 'python-pytest'}},
    dir,
    controller.signal,
    label => {
     if (label === 'Preparing Python dependencies') controller.abort()
    },
    async () => {
     called = true
     return ''
    },
    false,
    options
   ),
   /aborted/i
  )
  assert.equal(called, false)
  assert.equal(await stampOf(modules), '')
 }
 assert.equal(count.used, 0)
 // The custom command is not a built-in npm install. The unlocked built-in install is measured without the store.
 assert.deepEqual(
  metrics.map(metric => metric.source),
  ['npm']
 )
})

test('a candidate or test worktree never keeps an existing install and never uses the store over it', windows, async t => {
 const {dir, modules, controller} = await fixture(t)
 const {count, store} = spyStore(await temporaryStore(t))
 const metrics: InstallMetric[] = []
 const calls = {count: 0}
 const prepare = () =>
  prepareDependencies({setup: ci}, dir, controller.signal, () => {}, installInto(modules, calls), false, {store, onMetric: metric => metrics.push(metric)})
 await prepare()
 const stamp = await stampOf(modules)
 assert.match(stamp, /^[0-9a-f]{64}$/)
 assert.equal(count.used, 1)
 // Same worktree, existing node_modules and a matching stamp: still a full install in place, without the store.
 await prepare()
 assert.equal(calls.count, 2)
 assert.equal(count.used, 1)
 assert.equal(await readFile(path.join(modules, 'left-pad', 'index.js'), 'utf8'), 'module.exports = 2\n')
 assert.deepEqual(
  metrics.map(metric => metric.source),
  ['store-miss', 'npm']
 )
})

test('a linked .npmrc or lockfile, or a lockfile with local packages, turns the store off', windows, async t => {
 const target = await mkdtemp(path.join(tmpdir(), 'orbit-npm-link-target-'))
 t.after(() => rm(target, {recursive: true, force: true, maxRetries: 3}))
 const cases: Record<string, (dir: string) => Promise<void>> = {
  'linked .npmrc': async dir => {
   await symlink(target, path.join(dir, '.npmrc'), 'junction')
   t.after(() => unlink(path.join(dir, '.npmrc')).catch(() => {}))
  },
  'linked lockfile': async dir => {
   await rm(path.join(dir, 'package-lock.json'))
   await symlink(target, path.join(dir, 'package-lock.json'), 'junction')
   t.after(() => unlink(path.join(dir, 'package-lock.json')).catch(() => {}))
  },
  'local package': dir =>
   writeFile(
    path.join(dir, 'package-lock.json'),
    JSON.stringify({lockfileVersion: 3, packages: {'': {}, 'node_modules/local': {resolved: '../local', link: true}, '../local': {}}})
   ),
  'packed file: package': dir =>
   writeFile(path.join(dir, 'package-lock.json'), JSON.stringify({lockfileVersion: 3, packages: {'': {}, 'node_modules/local': {resolved: 'file:../local'}}}))
 }
 for (const [name, apply] of Object.entries(cases)) {
  const {dir, modules, controller} = await fixture(t)
  await apply(dir)
  const {count, store} = spyStore()
  const metrics: InstallMetric[] = []
  const calls = {count: 0}
  const result = await prepareDependencies({setup: ci}, dir, controller.signal, () => {}, installInto(modules, calls), false, {
   store,
   onMetric: metric => metrics.push(metric)
  })
  assert.equal(result.output, 'installed', name)
  assert.equal(calls.count, 1, name)
  assert.equal(count.used, 0, name)
  assert.equal(await stampOf(modules), '', name)
  assert.deepEqual(
   metrics.map(metric => metric.source),
   ['npm'],
   name
  )
 }
})

test('npm-shrinkwrap.json takes precedence over package-lock.json in the install key', windows, async t => {
 const [a, b, c] = await Promise.all([fixture(t), fixture(t), fixture(t)])
 const shrinkwrap = JSON.stringify({lockfileVersion: 3, packages: {'': {name: 'shrinkwrap'}}})
 await writeFile(path.join(b.dir, 'npm-shrinkwrap.json'), shrinkwrap)
 await writeFile(path.join(c.dir, 'npm-shrinkwrap.json'), shrinkwrap)
 // c's package-lock.json differs from b's, but npm ci ignores it next to a shrinkwrap.
 await writeFile(path.join(c.dir, 'package-lock.json'), JSON.stringify({lockfileVersion: 3, packages: {'': {name: 'other'}}}))
 const store = await temporaryStore(t)
 const metrics: InstallMetric[] = []
 const calls = {count: 0}
 for (const {dir, modules, controller} of [a, b, c])
  await prepareDependencies({setup: ci}, dir, controller.signal, () => {}, installInto(modules, calls), false, {
   store,
   onMetric: metric => metrics.push(metric)
  })
 assert.equal(calls.count, 2)
 assert.deepEqual(
  metrics.map(metric => metric.source),
  ['store-miss', 'store-miss', 'store-hit']
 )
 const [keyA, keyB, keyC] = await Promise.all([stampOf(a.modules), stampOf(b.modules), stampOf(c.modules)])
 assert.match(keyA, /^[0-9a-f]{64}$/)
 assert.notEqual(keyA, keyB)
 assert.equal(keyB, keyC)
})

test('install metrics report a warmed cache and time spent in the installer queue', windows, async t => {
 {
  const {dir, modules, controller, events} = await fixture(t)
  const metrics: InstallMetric[] = []
  let calls = 0
  await prepareDependencies(
   {setup: ci},
   dir,
   controller.signal,
   label => events.push(label),
   async () => {
    if (++calls === 1) throw Object.assign(Error('Configured check failed'), {output: 'npm error code ENOTCACHED'})
    await mkdir(modules)
    return 'installed'
   },
   false,
   {onMetric: metric => metrics.push(metric)}
  )
  assert.equal(calls, 2)
  assert.ok(events.includes('Downloading missing npm packages'))
  assert.equal(metrics.length, 1)
  assert.equal(metrics[0].warmed, true)
  assert.equal(metrics[0].retries, 0)
 }
 const [a, b] = await Promise.all([fixture(t), fixture(t)])
 const early: InstallMetric[] = [],
  late: InstallMetric[] = []
 const started = Promise.withResolvers<void>(),
  release = Promise.withResolvers<void>(),
  waiting = Promise.withResolvers<void>()
 const first = prepareDependencies(
  {setup: ci},
  a.dir,
  a.controller.signal,
  () => {},
  async () => {
   started.resolve()
   await release.promise
   await mkdir(a.modules)
   return 'first'
  },
  false,
  {onMetric: metric => early.push(metric)}
 )
 await started.promise
 try {
  const second = prepareDependencies(
   {setup: ci},
   b.dir,
   b.controller.signal,
   label => {
    if (label === 'Waiting for npm installer') waiting.resolve()
   },
   async () => {
    await mkdir(b.modules)
    return 'second'
   },
   false,
   {onMetric: metric => late.push(metric)}
  )
  await waiting.promise
  await delay(40)
  release.resolve()
  await first
  await second
 } finally {
  release.resolve()
 }
 assert.equal(early.length, 1)
 assert.equal(late.length, 1)
 assert.equal(early[0].warmed, false)
 assert.ok(late[0].waitedMs >= 25, String(late[0].waitedMs))
 assert.ok(early[0].waitedMs < late[0].waitedMs)
 assert.ok(late[0].ms >= late[0].waitedMs)
})
