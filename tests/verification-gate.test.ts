import test from 'node:test'
import assert from 'node:assert/strict'
import {execFileSync} from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import {setTimeout as delay} from 'node:timers/promises'
import {assertTestResults} from '../engine/verification/verification.ts'
import {controller} from '../engine/coordinator/control.ts'
import {registeredProject} from '../engine/workspace/projects.ts'
import {migrate, models} from '../engine/coordinator/core.ts'
import {remoteRequest} from '../integrations/remote/remote-bridge.mjs'
import type {Run} from '../engine/workspace/graph.ts'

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
