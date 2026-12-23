import assert from 'node:assert/strict'
import {execFileSync} from 'node:child_process'
import {mkdtemp, rm, writeFile, mkdir, symlink, unlink, access, readFile, readdir} from 'node:fs/promises'
import path from 'node:path'
import {tmpdir} from 'node:os'
import test, {type TestContext} from 'node:test'
import {prepareDependencies} from '../engine/verification/dependencies.ts'
import {openStore} from '../engine/verification/dependency-store.ts'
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
 return {run, dir, events, fail, modules, controller}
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
 await prepareDependencies({}, dir, controller.signal, () => {}, async () => {
  called = true
  return ''
 })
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
 assert.deepEqual(metrics.map(metric => metric.source), ['store-miss', 'store-hit'])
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
 assert.deepEqual(metrics.map(metric => metric.source), ['store-miss', 'kept'])
 // A different stamp is a different install: the builder installs again in its own directory.
 await writeFile(path.join(modules, '.orbit-deps.json'), JSON.stringify({key: '0'.repeat(64)}))
 await prepare()
 assert.equal(calls, 2)
 assert.equal(await readFile(path.join(modules, 'marker.js'), 'utf8'), '2')
 await prepare()
 assert.equal(calls, 2)
 assert.deepEqual(metrics.map(metric => metric.source), ['store-miss', 'kept', 'npm', 'kept'])
})
