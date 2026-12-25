import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import {pictureDir} from '../engine/verification/picture-store.ts'
import {website} from './website.ts'
import {board, windows} from './wiring.ts'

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

 await t.test('switching reviews off also keeps back a change that is being read at that moment', async () => {
  const reading = web('evidence', {id: run.id, diff: true})
  await allow({review: false})
  assert.deepEqual(await reading, {error: 'declined'})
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

 await t.test('a picture comes only from the list of its own run', async () => {
  const picture = (file: unknown, id: unknown = run.id) => web('picture', {id, file})
  const folder = pictureDir(path.dirname(b.root), run.id)
  fs.mkdirSync(folder, {recursive: true})
  for (const name of ['after-0.jpg', 'before-7.jpg']) fs.writeFileSync(path.join(folder, name), name)
  run.pictures = [{page: '/', width: 390, scheme: 'light', before: 'before-0.jpg', after: 'after-0.jpg', changed: true}]
  assert.deepEqual(await picture('after-0.jpg'), {ok: true, data: {type: 'image/jpeg', data: Buffer.from('after-0.jpg').toString('base64')}})
  // The first is not kept any more. The second belongs to an older list.
  for (const name of ['before-0.jpg', 'before-7.jpg']) assert.deepEqual(await picture(name), {ok: true, data: {type: 'image/jpeg', data: null}}, name)
  for (const name of [undefined, '../after-0.jpg', 'after-0.png', 'after-100.jpg', ['after-0.jpg']])
   assert.deepEqual(await picture(name), {error: 'invalid'}, String(name))
  assert.deepEqual(await picture('after-0.jpg', 'missing'), {error: 'invalid'})
  await assert.rejects(c.handle({op: 'picture', board, id: run.id, file: '../after-0.jpg'}, true), /picture/)
  await allow({review: false, approvals: true})
  await assert.rejects(c.handle({op: 'picture', board, id: run.id, file: 'after-0.jpg'}, true), /website/)
  assert.equal((await picture('after-0.jpg')).ok, undefined)
  await allow()
 })

 await t.test('the report says when its pictures show more than this one change', async () => {
  const together = async () => (await web('evidence', {id: run.id, diff: false})).data.run.together
  assert.equal(await together(), undefined)
  const batch = {id: 'batch-1', base: '', tip: '', runs: [run.id, 'b', 'c'], mode: 'tip', status: 'advanced', created: 1}
  b.batches = [batch]
  run.batch = batch.id
  assert.equal(await together(), 3)
  // Here every change was tested alone, one after the other.
  batch.mode = 'each'
  assert.equal(await together(), undefined)
  delete run.batch
  delete b.batches
 })
})
