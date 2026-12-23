import test from 'node:test'
import assert from 'node:assert/strict'
import {execFileSync} from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import {tmpdir} from 'node:os'
import {setTimeout as delay} from 'node:timers/promises'
import {controller} from '../engine/coordinator/control.ts'
import {migrate, models} from '../engine/coordinator/core.ts'
import {registeredProject} from '../engine/workspace/projects.ts'
import {remoteRequest} from '../integrations/remote/remote-bridge.mjs'
import {assertSuite, assertTestResults} from '../engine/verification/verification.ts'
import {prepareDependencies} from '../engine/verification/dependencies.ts'

test('coordinator advice uses only structural facts and an approved runner, with an explicit launch step', {skip: process.platform !== 'win32'}, async t => {
 const parent = fs.realpathSync(tmpdir())
 const root = fs.mkdtempSync(path.join(parent, 'orbit-advice-'))
 const git = (...args: string[]) =>
  execFileSync(
   'git.exe',
   [
    '-c',
    'commit.gpgSign=false',
    '-c',
    'core.hooksPath=' + path.join(root, 'no-hooks'),
    '-c',
    'user.name=Fixture',
    '-c',
    'user.email=fixture@example.invalid',
    ...args
   ],
   {cwd: root, windowsHide: true, stdio: 'pipe'}
  )
   .toString()
   .trim()
 const commit = (file: string, text: string) => {
  fs.writeFileSync(path.join(root, file), text)
  git('add', file)
  git('commit', '-qm', 'Fixture')
 }
 const db = migrate({boards: [registeredProject('Original', parent)]}, root)
 db.coordinator.effort = 'medium'
 const store = {db, choices: models(), flush() {}, log() {}, payload: () => JSON.stringify({resources: {history: []}})}
 const calls: any[] = []
 let reply = '{"suite":"node","focus":"behavior","command":"unsafe"}'
 const engine = controller(store, (opts: any) => {
  calls.push(opts)
  return {result: Promise.resolve({backend: 'cli', tokens: 10, text: reply})}
 })
 t.after(() => {
  engine.shutdown()
  assert.equal(fs.realpathSync(root), root)
  assert.equal(path.dirname(root), parent)
  assert.match(path.basename(root), /^orbit-advice-[a-zA-Z0-9]{6}$/)
  fs.rmSync(root, {recursive: true, maxRetries: 5})
 })
 git('init', '-q', '-b', 'main')
 commit('secret-module.cjs', 'module.exports=x=>x+5 // forbidden-data')
 const before = git('rev-parse', 'HEAD')
 const board = 'Example'
 const request = (data: any) => remoteRequest(store, engine, {op: 'verification', board, ...data})
 const idle = async () => {
  for (let i = 0; i < 500 && (engine.verifications.size || engine.active.size); i++) await delay(30)
  assert.equal(engine.verifications.size + engine.active.size, 0)
 }
 await engine.handle({op: 'project', board: 'Original', root, name: board})
 await idle()
 const b: any = db.boards[1]
 assert.equal(calls.length, 1)
 const first = calls[0]
 assert.equal(first.write, false)
 assert.equal(first.coordinator, true)
 assert.equal(first.effort, 'medium')
 assert.notEqual(first.cwd, root)
 assert(!fs.existsSync(first.cwd))
 assert.doesNotMatch(first.prompt, /secret-module|forbidden-data/)
 assert.match(first.prompt, /"javascript":1/)
 assert.equal(b.mode, 'manual')
 assert.equal(b.tasks.length, 0)
 assert.equal(b.verification.status, 'none')
 assert.equal((await request({action: 'assist', command: 'unsafe'})).error, 'invalid')
 assert.equal((await request({action: 'assist', id: 'coordinator-node'})).error, 'invalid')
 reply = '{"suite":"node","focus":"behavior"}'
 assert((await request({action: 'assist'})).ok)
 await idle()
 assert.equal(calls.length, 2)
 assert.equal(b.verification.selected, 'coordinator-node')
 assert.equal(b.check, 'node --test orbit.verify.test.cjs')
 assert.equal(b.mode, 'verified')
 assert.equal(b.tasks.length, 1)
 assert.equal(b.tasks[0].status, 'Planned')
 assert.equal(b.tasks[0].verificationSetup, 'orbit.verify.test.cjs')
 assert.equal(b.verification.taskId, b.tasks[0].id)
 const {dashboard} = await request({op: 'dashboard'})
 assert(dashboard)
 assert(dashboard.boards[1].verification)
 assert.equal(dashboard.boards[1].verification.taskId, b.tasks[0].id)
 assert.equal(git('rev-parse', 'HEAD'), before)
 await assert.rejects(assertSuite(b, root), /No passing tests/)
 assert.throws(() => assertTestResults(b, '# pass 0'), /No passing tests/)
 commit(
  'orbit.verify.test.cjs',
  "const test=require('node:test')\nconst assert=require('node:assert/strict')\ntest('add',()=>assert.equal(require('./secret-module.cjs')(1),6))\n"
 )
 await assertSuite(b, root)
 await request({action: 'scan'})
 await idle()
 assert.equal(calls.length, 2)
 assert.equal(b.tasks.length, 1)
 assert.equal(b.verification.selected, 'coordinator-node')
 assert.equal(git('status', '--porcelain'), '')
})

test('custom setup commands are preserved and cancellation precedes all installers', async () => {
 const b = {setup: 'local command'}
 const controller = new AbortController()
 let calls = 0
 const runner = async (_dir: string, command: string) => {
  calls++
  assert.equal(command, b.setup)
  return 'complete'
 }
 const setup = () => prepareDependencies(b, 'unused', controller.signal, () => {}, runner)
 assert.equal((await setup()).output, 'complete')
 controller.abort()
 await assert.rejects(setup(), /aborted/i)
 assert.equal(calls, 1)
})
