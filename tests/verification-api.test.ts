import assert from 'node:assert/strict'
import {execFileSync} from 'node:child_process'
import fs from 'node:fs'
import {tmpdir} from 'node:os'
import path from 'node:path'
import test, {type TestContext} from 'node:test'
import {setTimeout} from 'node:timers/promises'
import {controller} from '../engine/coordinator/control.ts'
import {migrate, project} from '../engine/coordinator/core.ts'
import {remoteRequest} from '../integrations/remote/remote-bridge.mjs'
import type {Recipe} from '../engine/verification/verification-detect.ts'

const suite = "import test from 'node:test'\nimport assert from 'node:assert/strict'\ntest('fixture',()=>assert.equal(1,1))\n"
const config = (b: any) => ({mode: b.mode, check: b.check, setup: b.setup})
// Board and suite option projections, typed by the fields these assertions read.
type DashboardBoard = {name: string}
type SuiteOption = Pick<Recipe, 'id' | 'label' | 'reason'>

function fixture(t: TestContext, withSuite = true) {
 const parent = fs.realpathSync(tmpdir())
 const root = fs.mkdtempSync(path.join(parent, 'orbit-api-'))
 const git = (...args: string[]) =>
  execFileSync(
   'git',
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
 let launches = 0
 let engine: ReturnType<typeof controller>
 async function idle() {
  const until = Date.now() + 15000
  while (engine.verifications.size) {
   assert(Date.now() < until, 'Verification did not settle')
   await setTimeout(25)
  }
 }
 t.after(async () => {
  if (engine) {
   try {
    await idle()
   } finally {
    engine.shutdown()
   }
  }
  assert.equal(fs.realpathSync(root), root)
  assert.equal(path.dirname(root), parent)
  assert.match(path.basename(root), /^orbit-api-[a-zA-Z0-9]+$/)
  fs.rmSync(root, {recursive: true, maxRetries: 5})
  assert.equal(launches, 0)
 })
 git('init', '--initial-branch=main')
 function commit(contents: string) {
  fs.writeFileSync(path.join(root, 'sample.test.mjs'), contents)
  git('add', '--force', '--', 'sample.test.mjs')
  git('commit', '-m', 'Update synthetic fixture')
 }
 commit(withSuite ? suite : '// No cases yet')
 const board = 'Example'
 const db = migrate({boards: [project(board, root), project('Hidden', root)]}, root)
 const b: any = db.boards[0]
 b.ownerProject = {name: board, root}
 b.memory = 'private-memory'
 const store = {db, choices: [{name: db.model, levels: [db.effort]}], flush() {}, log() {}, payload: () => JSON.stringify({resources: {history: []}})}
 engine = controller(store, () => {
  launches++
  throw Error('Unexpected agent launch')
 })
 const request = (fields: object) => ({op: 'verification', board, ...fields})
 const local = async (fields: object) => engine.handle(request(fields))
 const remote = async (fields: object) => remoteRequest(store, engine, request(fields))
 async function snapshot() {
  const {dashboard} = await remote({op: 'dashboard'})
  assert(dashboard)
  assert.deepEqual(
   dashboard.boards.map((item: DashboardBoard) => item.name),
   [board]
  )
  assert.doesNotMatch(JSON.stringify(dashboard), /orbit-api-|private-|node --test|python -B -m unittest/)
  return dashboard.boards[0]
 }
 return {b, store, request, commit, idle, local, remote, snapshot}
}

test('manual project scan finds committed Node cases and enables verification without running them', async t => {
 const {b, local, idle, snapshot} = fixture(t)
 assert.equal(b.mode, 'manual')
 const result = await local({action: 'scan'})
 assert(result && typeof result === 'object')
 await idle()
 assert.deepEqual(config(b), {mode: 'verified', check: 'node --test', setup: ''})
 assert.equal(b.verification.status, 'configured')
 assert.equal(b.verification.selected, 'node-test')
 const {verification} = await snapshot()
 assert(verification)
 assert.equal(verification.status, 'configured')
 assert.equal(verification.selected, 'node-test')
 const option = verification.options.find((item: SuiteOption) => item.id === 'node-test')
 assert(option)
 assert.deepEqual(Object.keys(option).sort(), ['id', 'label', 'reason'])
})

test('verified custom checks, manual overrides and direct mode survive owner scans', async t => {
 const {b, remote, idle, snapshot} = fixture(t)
 for (const settings of [
  {mode: 'verified', check: 'private-check', setup: 'private-setup'},
  {mode: 'manual', check: 'private-check', setup: ''},
  {mode: 'manual', check: '', setup: 'private-setup'},
  {mode: 'direct', check: '', setup: ''}
 ]) {
  Object.assign(b, settings)
  delete b.verification
  assert.deepEqual(await remote({action: 'scan'}), {ok: true})
  await idle()
  assert.deepEqual(config(b), settings)
  const view = await snapshot()
  assert(view.verification)
  assert(view.verification.options.some((item: SuiteOption) => item.id === 'node-test'))
 }
})

test('owner can select a detected suite but cannot bootstrap over it', async t => {
 const {b, remote, idle} = fixture(t)
 b.mode = 'verified'
 b.check = 'private-original'
 assert.deepEqual(await remote({action: 'scan'}), {ok: true})
 await idle()
 for (const id of ['bootstrap-node', 'bootstrap-python', 'other-suite']) {
  assert((await remote({action: 'select', id})).error)
  await idle()
  assert.equal(b.check, 'private-original')
 }
 assert.deepEqual(await remote({action: 'select', id: 'node-test'}), {ok: true})
 await idle()
 assert.equal(b.check, 'node --test')
 assert.equal(b.verification.selected, 'node-test')
})

test('old detection cannot activate a suite removed in a later commit', async t => {
 const {b, commit, remote, idle} = fixture(t)
 b.mode = 'verified'
 b.check = 'private-new'
 assert.deepEqual(await remote({action: 'scan'}), {ok: true})
 await idle()
 assert(b.verification.options.some((item: SuiteOption) => item.id === 'node-test'))
 commit('// No cases remain')
 assert.deepEqual(await remote({action: 'select', id: 'node-test'}), {ok: true})
 await idle()
 assert.equal(b.verification.status, 'stale')
 assert.equal(b.check, 'private-new')
})

for (const [id, check] of [
 ['bootstrap-node', 'node --test'],
 ['bootstrap-python', 'python -B -m unittest discover']
]) {
 test('blank project requires explicit selection of ' + id, async t => {
  const {b, remote, idle, snapshot} = fixture(t, false)
  assert.deepEqual(await remote({action: 'scan'}), {ok: true})
  await idle()
  assert.equal(b.verification.status, 'none')
  assert.equal(b.mode, 'manual')
  assert.equal(b.check, '')
  assert((await remote({action: 'test'})).error)
  await idle()
  assert.equal(b.check, '')
  assert.deepEqual(await remote({action: 'select', id}), {ok: true})
  await idle()
  assert.equal(b.mode, 'verified')
  assert.equal(b.check, check)
  const view = await snapshot()
  assert(view.verification)
  assert.equal(view.verification.selected, id)
 })
}

test('PC bridge rejects unpaired boards, unexpected fields and malformed verification operations before dispatch', async t => {
 const {store, request, b} = fixture(t, false)
 let calls = 0
 const engine = {
  async handle() {
   calls++
  }
 }
 for (const mode of ['manual', 'verified']) {
  Object.assign(b, {mode, check: mode === 'manual' ? '' : 'private-check'})
  for (const input of [
   {board: 'Hidden', action: 'scan'},
   {},
   {action: 'raw'},
   {action: 'test', id: 'node-test'},
   {action: 'scan', id: ''},
   {action: 'select'},
   ...[null, 1, [], false, '', '../suite', 'node --test', 'A', '-x', 'a'.repeat(65)].map(id => ({action: 'select', id})),
   ...['command', 'setup', 'check', 'root', 'mode', 'allow', 'profile', 'script'].flatMap(key =>
    [{action: 'scan'}, {action: 'test'}, {action: 'select', id: 'node-test'}].map(step => ({...step, [key]: 'private-command'}))
   )
  ]) {
   const reply = await remoteRequest(store, engine, request(input))
   assert(reply.error, JSON.stringify(input))
  }
  assert.equal(calls, 0)
 }
})
