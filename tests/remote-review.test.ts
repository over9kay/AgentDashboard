import test, {type TestContext} from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import {remoteRequest} from '../integrations/remote/remote-bridge.mjs'
import {board, fixture, until, windows} from './wiring.ts'

// The owner's website asks through the bridge, the controller answers, and Git is real. Only the workers are simulated.
async function website(t: TestContext) {
 const made = fixture(t)
 const {b, c, db, build, send} = made
 b.mode = 'manual'
 b.ownerProject = {name: b.name, root: b.root}
 const store = {db, payload: () => '{}', log() {}, flush() {}}
 const web = (op: string, fields: object = {}): Promise<any> => remoteRequest(store, c, {op, board, ...fields})
 const allow = (settings: object = {}) => send('remoteControl', {review: true, approvals: false, confirm: 'signin', waitMinutes: 30, ...settings})
 await allow()
 // Lets a worker write these files besides its own, and finishes it when asked. The change then waits for the owner.
 async function start(files: Record<string, string> = {}) {
  const {run, job} = await build('change')
  for (const [name, text] of Object.entries(files)) {
   fs.mkdirSync(path.dirname(path.join(run.dir, name)), {recursive: true})
   fs.writeFileSync(path.join(run.dir, name), text)
  }
  const finish = async () => {
   job.finish('Worked in ' + run.dir + '\nDONE')
   await until(() => !run.live, 'the change to wait')
   assert.equal(run.status, 'Awaiting approval', run.result)
  }
  return {run, finish}
 }
 async function change(files?: Record<string, string>) {
  const {run, finish} = await start(files)
  await finish()
  return run
 }
 return {...made, web, allow, start, change}
}

// One project for all of them, because every new one starts many Git processes.
test('the owner reads changes on the website', windows, async t => {
 const {b, c, web, allow, start, change, send} = await website(t)
 const {run, finish} = await start({'src/größe.txt': 'neu\n'})

 await t.test('work in progress can be read but does not count as read', async () => {
  const {ok, data} = await web('evidence', {id: run.id, diff: true})
  assert.equal(ok, true)
  assert.match(data.patch, /\+change\n/)
  assert.equal(run.remoteSeen, undefined)
 })
 await finish()

 await t.test('a change that was replaced while it was read does not count as read', async () => {
  const reading = web('evidence', {id: run.id, diff: true})
  const {candidate} = run
  run.candidate = 'f'.repeat(40)
  assert.match((await reading).data.patch, /\+change\n/)
  run.candidate = candidate
  assert.equal(run.remoteSeen, undefined)
 })

 await t.test('evidence is refused while review is off, by the bridge and by the controller', async () => {
  await allow({review: false, approvals: true})
  // A project that waits for the owner cannot run from the website, and it says so as before.
  assert.deepEqual(await web('evidence', {id: run.id, diff: true}), {error: 'verification'})
  b.mode = 'verified'
  b.check = 'npm test'
  assert.deepEqual(await web('evidence', {id: run.id, diff: true}), {error: 'invalid'})
  b.mode = 'manual'
  b.check = ''
  await assert.rejects(c.handle({op: 'evidence', board, id: run.id, diff: true}, true), /website/)
  // This PC reads its own record as before.
  const local = await send('evidence', {id: run.id, diff: true})
  assert.equal(local.run, run)
  assert.equal(run.remoteSeen, undefined)
  await allow()
 })

 await t.test('a request needs a known run and says whether it wants the text', async () => {
  for (const fields of [{}, {id: 'missing', diff: true}, {id: run.id}, {id: run.id, diff: 'yes'}, {id: [run.id], diff: true}])
   assert.deepEqual(await web('evidence', fields), {error: 'invalid'}, JSON.stringify(fields))
  assert.deepEqual(await web('evidence', {board: 'Other', id: run.id, diff: true}), {error: 'project'})
 })

 await t.test('text that Git could not provide is reported as missing, without its message', async () => {
  const {root} = b
  // This PC falls back to the message, and it names folders.
  b.root = b.ownerProject.root = path.join(root, 'missing')
  run.diffText = 'an older diff'
  const {data} = await web('evidence', {id: run.id, diff: true})
  b.root = b.ownerProject.root = root
  assert.deepEqual([data.patch, data.truncated, data.hidden], ['', true, []])
  assert.equal(run.remoteSeen, undefined)
 })

 await t.test('remoteSeen is set only after a complete patch, and the record itself stays on the PC', async () => {
  const facts = await web('evidence', {id: run.id, diff: false})
  assert.deepEqual([facts.ok, facts.data.patch, facts.data.truncated, facts.data.hidden], [true, '', false, []])
  assert.equal(run.remoteSeen, undefined, 'the facts alone show no change')
  const {data} = await web('evidence', {id: run.id, diff: true})
  assert.deepEqual([data.truncated, data.hidden], [false, []])
  assert.match(data.patch, /^diff --git a\/.+\n(?:.*\n)*\+change\n/)
  assert.match(data.patch, /\+neu\n/)
  assert.equal(data.run.candidate, run.candidate)
  assert.deepEqual(data.run.files, [run.id + '.txt', 'src/größe.txt'])
  assert.equal(run.remoteSeen, run.candidate)
  assert.match(run.result, /worktrees/)
  assert.doesNotMatch(JSON.stringify([facts, data]), /worktrees|orbit-wiring|prompt|branch/)
 })

 await t.test('a change with a private file never counts as read', async () => {
  const secret = await change({'config/.env': 'PASSWORD=hunter2\n'})
  const {data} = await web('evidence', {id: secret.id, diff: true})
  assert.deepEqual([data.truncated, data.hidden], [false, ['config/.env']])
  assert.match(data.patch, /\+change\n/)
  assert.doesNotMatch(JSON.stringify(data), /hunter2/)
  assert.equal(secret.remoteSeen, undefined)
 })
})
