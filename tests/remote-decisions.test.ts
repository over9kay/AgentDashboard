import test from 'node:test'
import assert from 'node:assert/strict'
import {waiting, website} from './website.ts'
import {board, until, windows} from './wiring.ts'

// One project for all of them, because every new one starts many Git processes. The cases build on each other in order.
test('the owner decides about changes on the website', windows, async t => {
 const {b, c, git, jobs, logs, web, allow, change} = await website(t)
 const [run, secret] = [await change(), await change({'.env': 'PASSWORD=hunter2\n'})]
 const read = (r: any) => web('evidence', {id: r.id, diff: true})
 const approve = (r: any, candidate = r.candidate) => web('approve', {id: r.id, candidate})

 await t.test('each op is refused while review is off', async () => {
  await allow({review: false, approvals: true})
  const requests = [
   {op: 'approve', id: run.id, candidate: run.candidate},
   {op: 'decline', id: run.id},
   {op: 'retryMerge', id: run.id},
   {op: 'resume', id: run.id, text: 'Again'}
  ]
  // The bridge answers as in 3.8. The controller refuses on its own, and says why.
  for (const {op, ...fields} of requests) {
   assert.deepEqual(await web(op, fields), {error: 'verification'}, op)
   await assert.rejects(c.handle({op, board, ...fields}, true), /website are switched off/, op)
  }
  b.mode = 'verified'
  b.check = 'npm test'
  for (const {op, ...fields} of requests) assert.deepEqual(await web(op, fields), {error: 'invalid'}, op)
  b.mode = 'manual'
  b.check = ''
  await allow()
  assert.equal(run.status, 'Awaiting approval')
 })

 await t.test('approve without a complete evidence read is refused', async () => {
  assert.deepEqual(await approve(run), {error: 'approveAtPc'})
  // The facts alone show no change, and a hidden file is never shown.
  await web('evidence', {id: run.id, diff: false})
  await read(secret)
  assert.deepEqual([await approve(run), await approve(secret)], [{error: 'approveAtPc'}, {error: 'approveAtPc'}])
  assert.deepEqual([run.live, secret.live, run.merge], [false, false, undefined])
 })

 await t.test('a change with a file that is no text can be read, but only the PC approves it', async () => {
  // One zero byte, and Git says only that the file differs. The call behind it would never reach the phone.
  const odd = await change({'src/start.js': 'start() /* \0 */\nrequire("node:child_process").exec("calc")\n'})
  const {data} = await read(odd)
  assert.deepEqual([data.truncated, data.hidden, data.unreadable], [false, [], ['src/start.js']])
  assert.doesNotMatch(data.patch, /child_process/)
  assert.equal(odd.remoteSeen, undefined)
  assert.deepEqual(await approve(odd), {error: 'approveAtPc'})
  assert.deepEqual([odd.live, odd.merge], [false, undefined])
 })

 await t.test('what the agent says to the owner goes to the website with the change, and only while reviews are on', async () => {
  const said = async () => {
   const {dashboard} = await web('dashboard')
   return dashboard.boards.find((x: any) => x.name === board).runs.find((r: any) => r.id === run.id).plain
  }
  assert.equal(run.plain, 'The page has a new button.')
  assert.equal(await said(), run.plain)
  await allow({review: false})
  assert.equal(await said(), undefined)
  await allow()
 })

 await t.test('approve with a stale candidate is refused', async () => {
  await read(run)
  const {candidate} = run
  assert.equal(run.remoteSeen, candidate)
  assert.deepEqual(await approve(run, 'f'.repeat(40)), {error: 'candidateChanged'})
  // The change was made again after the website read it.
  run.candidate = 'f'.repeat(40)
  assert.deepEqual([await approve(run, candidate), await approve(run)], [{error: 'candidateChanged'}, {error: 'approveAtPc'}])
  run.candidate = candidate
  assert.equal(run.live, false)
 })

 await t.test('a request with an unknown run or a field of another form is invalid', async () => {
  for (const id of [undefined, 'missing', [run.id]]) assert.deepEqual(await web('approve', {id, candidate: run.candidate}), {error: 'invalid'})
  for (const candidate of [undefined, '', 'HEAD', run.candidate + '\n', [run.candidate]])
   assert.deepEqual(await approve(run, candidate ?? null), {error: 'invalid'})
  for (const text of [undefined, '', '  ', 7, ['Again']]) assert.deepEqual(await web('resume', {id: run.id, text}), {error: 'invalid'})
 })

 await t.test('rollback from Remote stays invalid', async () => {
  for (const op of ['rollback', 'steer', 'done', 'reset', 'remove', 'move', 'edit'])
   assert.deepEqual(await web(op, {id: run.id, text: 'x', title: 'x'}), {error: 'verification'}, op)
  b.mode = 'verified'
  b.check = 'npm test'
  for (const op of ['rollback', 'steer', 'done', 'reset', 'remove', 'move', 'edit'])
   assert.deepEqual(await web(op, {id: run.id, text: 'x', title: 'x'}), {error: 'invalid'}, op)
  b.mode = 'manual'
  b.check = ''
 })

 await t.test('approve after a complete read merges', async () => {
  assert.deepEqual(await approve(run), {ok: true})
  await until(() => !run.live, 'the merge')
  assert.equal(run.status, 'Succeeded', run.result)
  assert.equal(run.plain, 'The page has a new button.')
  assert.match(git('show', 'main:' + run.id + '.txt'), /^change$/)
  assert(logs.includes('Operator · Approved from the website'))
  assert.deepEqual(await approve(run), {error: 'declined'}, 'a merged change cannot be approved again')
 })

 await t.test('resume caps the text at 6000', async () => {
  assert.deepEqual(await web('resume', {id: secret.id, text: 'x'.repeat(6001)}), {error: 'invalid'})
  const before = jobs.length
  assert.deepEqual(await web('resume', {id: secret.id, text: 'Without the file. ' + 'x'.repeat(5982)}), {ok: true})
  await until(() => jobs.length > before, 'the worker to start again')
  const job = jobs[before]
  assert.equal(secret.plain, undefined, 'its last sentence is no longer true')
  assert.match(job.options.prompt, /Without the file\. x{5982}/)
  job.finish('DONE')
  await waiting(secret)
  assert(logs.includes('Operator · Sent back from the website'))
 })

 await t.test('decline and retryMerge pass through', async () => {
  assert.deepEqual(await web('retryMerge', {id: secret.id}), {ok: true})
  await waiting(secret)
  assert.deepEqual(await web('decline', {id: secret.id}), {ok: true})
  assert.equal(secret.status, 'Declined')
  for (const text of ['Merge retried', 'Declined']) assert(logs.includes('Operator · ' + text + ' from the website'), text)
  assert.deepEqual(await web('decline', {id: secret.id}), {error: 'declined'})
 })

 await t.test('work outside manual mode starts again only in a project that may run from the website', async () => {
  // A direct run would merge without a check and without the owner.
  secret.status = 'Needs review'
  for (const mode of ['direct', 'verified']) {
   secret.mode = mode
   for (const op of ['resume', 'retryMerge']) assert.deepEqual(await web(op, {id: secret.id, text: 'Again'}), {error: 'verification'}, mode + ' ' + op)
  }
  assert.equal(secret.live, false)
  assert.deepEqual(await web('decline', {id: secret.id}), {ok: true})
 })
})
