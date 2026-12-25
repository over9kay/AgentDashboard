import test from 'node:test'
import assert from 'node:assert/strict'
import {execFileSync} from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import {setTimeout as delay} from 'node:timers/promises'
import {board, fixture, until, windows} from './wiring.ts'
import {assertTestResults} from '../engine/verification/verification.ts'
import {controller} from '../engine/coordinator/control.ts'
import {registeredProject} from '../engine/workspace/projects.ts'
import {migrate, models} from '../engine/coordinator/core.ts'
import {remoteRequest} from '../integrations/remote/remote-bridge.mjs'
import type {Run} from '../engine/workspace/graph.ts'
import type {CheckOptions} from '../engine/git/git2.ts'
import {PHASES} from '../src/shared/delivery.ts'

test('empty suites cannot satisfy a detected verification gate', () => {
 for (const [selected, empty, passed] of [
  ['node-test', '# pass 0', '# pass 1'],
  ['bootstrap-node', 'No matching results', 'ℹ pass 1'],
  ['bootstrap-python', 'Ran 0 tests in 0s\nOK', 'Ran 1 test in 0s\nOK'],
  ['python-unittest', 'Ran 1 test in 0s\nOK (skipped=1)', 'Ran 2 tests in 0s\nOK (skipped=1)'],
  ['python-pytest', 'no tests ran', '3 passed in 1.0s'],
  ['go-test', '? demo [no test files]', 'ok  demo 0.3s'],
  ['cargo-test', 'test result: ok. 0 passed', 'test result: ok. 1 passed'],
  ['npm-test', 'Tests: 0 passed', 'Tests: 1 passed'],
  ['npm-check-test', 'Type checking passed.', 'ℹ pass 120'],
  ['npm-verify-orbit', 'No matching results', '  # pass 3'.trim()]
 ]) {
  const b = {verification: {selected}}
  assert.throws(() => assertTestResults(b, empty), /No passing tests/, selected)
  assert.doesNotThrow(() => assertTestResults(b, passed), selected)
 }
})

// Exercise the real sandbox and Git merge path. Only the builder and reviewer
// are simulated. No live model or external project is involved.
test('new checkout automatically blocks failing, removed and rejected tests, then advances only the approved revision', {
 skip: process.platform !== 'win32',
 timeout: 240000
}, async t => {
 const parent = fs.realpathSync(process.env.LOCALAPPDATA || os.tmpdir())
 const base = fs.mkdtempSync(path.join(parent, 'orbit-suite-'))
 const old = process.env.ORBIT_WORKTREES
 process.env.ORBIT_WORKTREES = path.join(base, 'worktrees')
 const root = path.join(base, 'sample')
 fs.mkdirSync(root)
 const git = (...args: string[]) => execFileSync('git.exe', args, {cwd: root, windowsHide: true, stdio: 'pipe', encoding: 'utf8'}).trim()
 const write = (dir: string, file: string, value: string) => fs.writeFileSync(path.join(dir, file), value + '\n')
 git('init', '-q', '-b', 'main')
 git('config', 'user.name', 'ORBIT fixture')
 git('config', 'user.email', 'fixture@example.invalid')
 git('config', 'commit.gpgSign', 'false')
 git('config', 'core.hooksPath', path.join(base, 'no-hooks'))
 write(root, 'subject.txt', 'start')
 write(
  root,
  'sample.test.cjs',
  "const test=require('node:test')\nconst assert=require('node:assert/strict')\ntest('valid',()=>assert.notEqual(require('node:fs').readFileSync('subject.txt','utf8').trim(),'bad'))"
 )
 git('add', '.')
 git('commit', '-qm', 'Initial fixture')
 const initial = git('rev-parse', 'HEAD')
 const db = migrate({boards: [registeredProject('Source', base)]}, base)
 let edit = 'bad',
  reviews = 0
 const store = {db, choices: models(), log() {}, flush() {}, payload: () => JSON.stringify({resources: {history: []}})}
 const engine = controller(store, (opts: any) => {
  if (opts.write) {
   if (edit === 'removed') write(opts.cwd, 'sample.test.cjs', '// no real cases')
   else write(opts.cwd, 'subject.txt', edit)
  } else reviews++
  return {result: Promise.resolve({backend: 'cli', tokens: 1, text: opts.write ? 'DONE' : edit === 'declined' ? 'CHANGES_REQUESTED' : 'APPROVE'})}
 })
 t.after(() => {
  engine.shutdown()
  if (old === undefined) delete process.env.ORBIT_WORKTREES
  else process.env.ORBIT_WORKTREES = old
  assert.equal(fs.realpathSync(base), base)
  assert.equal(path.dirname(base), parent)
  assert.match(path.basename(base), /^orbit-suite-[\w-]{6}$/)
  fs.rmSync(base, {recursive: true, maxRetries: 5})
 })
 const board = 'Fixture'
 await engine.handle({op: 'project', board: 'Source', name: board, root})
 const b: any = db.boards[1]
 b.retries = 0
 const post = (op: string, data = {}) => remoteRequest(store, engine, {op, board, ...data})
 const idle = async () => {
  const end = Date.now() + 90000
  while (engine.active.size || engine.verifications.size || b.auto.length) {
   assert(Date.now() < end, 'Timed out waiting for verification')
   await delay(50)
  }
 }
 await idle()
 assert.equal(b.mode, 'verified')
 assert.equal(b.verification.selected, 'node-test')
 assert.equal((await post('verification', {action: 'test'})).ok, true)
 await idle()
 assert.equal(b.verification.status, 'passed', b.verification.message)
 assert.equal(git('rev-parse', 'HEAD'), initial)
 for (edit of ['bad', 'removed', 'declined', 'accepted']) {
  const {id} = await post('add', {title: edit, profile: 'Developer'})
  assert.equal((await post('deploy', {id, profile: 'Developer'})).ok, true)
  await idle()
  const run = b.runs.find((r: Run) => r.task === id && r.role === 'Builder')
  if (edit === 'accepted') {
   assert.equal(run.status, 'Succeeded', run.result)
   assert.equal(run.checkStatus, 'passed')
   assert.equal(run.reviewStatus, 'passed')
   assert.equal(git('rev-parse', 'HEAD'), run.merge)
   assert.notEqual(run.merge, initial)
  } else {
   assert.equal(run.status, 'Needs review', run.result)
   assert.equal(git('rev-parse', 'HEAD'), initial)
   if (edit === 'declined') assert.equal(run.reviewStatus, 'failed')
   else {
    assert.equal(run.checkStatus, 'failed')
    assert.equal(reviews, 0)
   }
  }
  assert.equal(git('status', '--porcelain'), '')
 }
 assert.equal(reviews, 2)
})

const suite = {id: 'npm-script', label: 'Script test:e2e', command: 'npm.cmd run test:e2e'}
const failure = (output: string) => Object.assign(Error('Configured check failed (1)\n' + output), {output})
// Both merge paths: one candidate at a time, and the train of projects that review in parallel.
for (const [path_, settings] of [
 ['one at a time', {}],
 ['with parallel reviews', {review: {parallel: 2}}]
] satisfies [string, object][])
 test('browser tests decide about a merge once they are on, merging ' + path_, windows, async t => {
  const calls: {command: string; options?: CheckOptions}[] = []
  let answers: Record<string, () => string> = {}
  let hangs = false
  const {b, c, jobs, send, build, merged, names} = fixture(t, {
   runner: async (cwd, command, signal, _minutes, options) => {
    // As the real runner does: a stop that came before this call sends no event any more.
    signal?.throwIfAborted()
    calls.push({command, options})
    if (options?.temp) {
     assert.ok(b.runs.some((r: any) => r.live && r.phase === PHASES.browserTests))
     // The browser keeps its profile here. No repository contains the folder, and it goes with the run.
     assert.equal(path.dirname(options.temp), path.dirname(cwd))
     assert.deepEqual(fs.readdirSync(options.temp), [])
     fs.writeFileSync(path.join(options.temp, 'profile.txt'), 'x')
    }
    if (hangs && options?.temp) await new Promise((_resolve, reject) => signal?.addEventListener('abort', () => reject(signal.reason)))
    return (answers[command] ?? (() => 'fine'))()
   }
  })
  Object.assign(b, {mode: 'verified', check: 'npm.cmd test', autoRepair: false})
  await send('delivery', {settings})
  // Runs one builder up to the end of its merge. Its reviewer approves as soon as it is asked.
  async function change(title: string, state: string | undefined, next: typeof answers = {}, files: Record<string, string> = {}) {
   if (state) b.browser = {...suite, state}
   answers = next
   calls.length = 0
   const {run, job} = await build(title)
   for (const [name, text] of Object.entries(files)) fs.writeFileSync(path.join(job.options.cwd, name), text)
   job.finish('DONE')
   const review = () => jobs.find(j => !j.options.write && b.runs.find((r: any) => r.dir === j.options.cwd)?.parentRun === run.id)
   await until(() => review() || !run.live, 'the review of ' + title)
   review()?.finish('Checked\nAPPROVE')
   await until(() => !run.live, title + ' to end')
   return {run, reviewed: !!review(), commands: calls.map(call => call.command)}
  }
  const both = [b.check, suite.command]

  // Without an answer nothing runs. The change that brings the tests in raises the question once it has landed.
  const added = await change('added', undefined, {}, {'package.json': JSON.stringify({scripts: {'test:e2e': 'node e2e.mjs'}})})
  assert.equal(added.run.status, 'Succeeded', added.run.result)
  assert.deepEqual([added.commands, added.run.browserStatus], [[b.check], 'skipped'])
  await until(() => !c.busy, 'the look at the project')
  assert.deepEqual(b.browser, {...suite, state: 'suggested'})

  const passed = await change('passed', 'on', {[suite.command]: () => '3 passed'})
  assert.equal(passed.run.status, 'Succeeded', passed.run.result)
  assert.deepEqual(passed.commands, both)
  assert.deepEqual([passed.run.checkStatus, passed.run.browserStatus], ['passed', 'passed'])
  assert.equal(passed.run.checkOutput, 'fine\n[browser tests]\n3 passed')
  assert.deepEqual(calls[0].options, {offline: true})
  assert.deepEqual(calls[1].options?.env, {CI: '1'})
  assert.equal(calls[1].options?.offline, true)
  assert.equal(fs.existsSync(calls[1].options?.temp ?? ''), false)

  const failed = await change('failed', 'on', {
   [suite.command]: () => {
    throw failure('the menu is gone')
   }
  })
  assert.deepEqual([failed.run.status, failed.reviewed], ['Needs review', false])
  assert.deepEqual(failed.commands, both)
  assert.deepEqual([failed.run.checkStatus, failed.run.browserStatus], ['failed', 'failed'])
  assert.match(failed.run.result, /Browser tests failed \(1\)\nthe menu is gone$/)
  assert.equal(failed.run.checkOutput, 'fine\n[browser tests]\nthe menu is gone')
  assert.equal(failed.run.failure.kind, 'verification')

  const broken = await change('broken', 'on', {
   [b.check]: () => {
    throw failure('a unit test failed')
   }
  })
  assert.deepEqual([broken.run.status, broken.run.checkStatus, broken.run.checkOutput], ['Needs review', 'failed', 'a unit test failed'])
  assert.deepEqual(broken.commands, [b.check])
  assert.equal('browserStatus' in broken.run, false)

  const off = await change('off', 'off')
  assert.equal(off.run.status, 'Succeeded', off.run.result)
  assert.deepEqual(off.commands, [b.check])
  assert.equal(off.run.browserStatus, 'skipped')
  assert.equal(off.run.checkOutput, 'fine')

  // Tests that a stop cut short have neither passed nor failed.
  hangs = true
  b.browser = {...suite, state: 'on'}
  const {run: stopped, job} = await build('stopped')
  job.finish('DONE')
  await until(() => stopped.phase === PHASES.browserTests, 'the browser tests to run')
  await send('stop', {id: stopped.id})
  await until(() => !stopped.live, 'the stopped run to end')
  assert.equal(stopped.status, 'Stopped')
  assert.equal('browserStatus' in stopped, false)
  assert.deepEqual(merged(), names(added.run, passed.run, off.run))
 })

test('the owner is asked once about browser tests, and only while Nexus could run them', windows, async t => {
 const f = fixture(t)
 const commit = (files: Record<string, object | string>) => {
  for (const [name, value] of Object.entries(files)) fs.writeFileSync(path.join(f.b.root, name), typeof value === 'string' ? value : JSON.stringify(value))
  f.git('add', '-A')
  f.git('commit', '-qm', 'Change')
 }
 const scripts = {'test:e2e': 'node e2e.mjs'}
 commit({'package.json': {scripts}})
 // A project that merges without checks is not asked. Afterwards Nexus looks at every start.
 assert.equal('browser' in f.b, false)
 const {b, c} = await f.crash(saved => Object.assign(saved, {mode: 'verified', check: 'npm.cmd test'}))
 assert.deepEqual(b.browser, {...suite, state: 'suggested'})
 const send = (op: string, fields: object) => c.handle({board, op, ...fields})
 async function save(fields: object = {}) {
  const limits = {slots: 1, globalSlots: 1, minutes: 45, stall: 12, retries: 0, budget: 0}
  await send('config', {backend: 'auto', mode: 'verified', check: 'npm.cmd test', setup: '', ...limits, ...fields})
  await until(() => !c.busy, 'the look at the project')
 }
 // Nexus installs packages only with npm, so without a setup command these tests would miss theirs.
 commit({'package.json': {scripts, devDependencies: {playwright: '1.66.1'}}, 'pnpm-lock.yaml': ''})
 await save()
 assert.equal('browser' in b, false)
 await assert.rejects(send('browser', {state: 'off'}), {message: 'Nexus found no browser tests it can run in this project.'})
 await save({setup: 'pnpm.cmd install --offline'})
 assert.deepEqual(b.browser, {...suite, state: 'suggested'})

 await send('browser', {state: 'on'})
 assert.deepEqual(b.browser, {...suite, state: 'on'})
 // An answer stays, whatever the project offers later.
 commit({'package.json': {scripts: {smoke: 'node smoke.mjs'}}})
 await save()
 assert.deepEqual(b.browser, {...suite, state: 'on'})
 await send('browser', {state: 'off'})
 await save()
 assert.deepEqual(b.browser, {...suite, state: 'off'})
 // Switching on takes the tests of the current commit.
 await send('browser', {state: 'on'})
 assert.deepEqual(b.browser, {id: 'npm-script', label: 'Script smoke', command: 'npm.cmd run smoke', state: 'on'})
 commit({'package.json': {}})
 await send('browser', {state: 'off'})
 await assert.rejects(send('browser', {state: 'on'}), {message: 'Nexus found no browser tests it can run in this project.'})
 assert.equal(b.browser.state, 'off')
})

test('testing the current commit includes the browser tests that are on', windows, async t => {
 const commands: string[] = []
 const online: string[] = []
 let fails = ''
 const {b, c, send} = fixture(t, {
  runner: async (_cwd, command, _signal, _minutes, options) => {
   commands.push(command)
   if (!options?.offline) online.push(command)
   if (command === fails) throw failure('broken')
   return 'fine'
  }
 })
 Object.assign(b, {mode: 'verified', check: 'npm.cmd test', browser: {...suite, state: 'on'}})
 async function now() {
  commands.length = 0
  await send('verification', {action: 'test'})
  await until(() => !c.verifications.size, 'the test')
  return [b.verification.status, commands]
 }
 assert.deepEqual(await now(), ['passed', [b.check, suite.command]])
 fails = suite.command
 assert.deepEqual(await now(), ['failed', [b.check, suite.command]])
 assert.equal(
  b.verification.message,
  'The browser tests failed on the current version. No change can merge until they pass. Assign a repair task or switch them off.'
 )
 b.browser.state = 'off'
 assert.deepEqual(await now(), ['passed', [b.check]])
 assert.deepEqual(online, [])
})
