import test, {type TestContext} from 'node:test'
import assert from 'node:assert/strict'
import {controller} from '../engine/coordinator/control.ts'
import {migrate, project} from '../engine/coordinator/core.ts'
import type {RuntimeOptions, RuntimeResult} from '../engine/providers/runtime.ts'
import {remoteRequest} from '../integrations/remote/remote-bridge.mjs'
import {MAX_DEVICES} from '../integrations/remote/remote-control.ts'
import {phone} from './phone.ts'

// A worker asks for a permission and the owner answers on the website, through the bridge and the controller. Only the
// worker and the phone are simulated.
async function asking(t: TestContext, settings: object = {}) {
 const root = process.cwd()
 const db: any = migrate({boards: [{...project('fixture', root), ownerProject: {name: 'fixture', root}}]}, root)
 const b = db.boards[0]
 const logs: string[] = []
 const answers: [string, boolean][] = []
 let emit: RuntimeOptions['onEvent'] = () => {}
 const launch = (options: RuntimeOptions) => {
  emit = options.onEvent
  const task = Promise.withResolvers<RuntimeResult>()
  return {
   result: task.promise,
   stop: () => task.reject(Error('Stopped')),
   steer: async () => {},
   async approve(id: string, allow: boolean) {
    answers.push([id, allow])
    emit({type: 'resolved', text: 'closed', data: {id}})
   }
  }
 }
 const saved = {flushes: 0}
 const engine = {
  db,
  log: (_b: unknown, title: string, text: string) => logs.push(title + ' · ' + text),
  flush: () => saved.flushes++,
  choices: [{name: db.model, levels: ['low', 'medium', 'high', 'xhigh', 'max', 'ultra']}]
 }
 const c = controller(engine, launch)
 t.after(() => c.shutdown())
 const pc = (op: string, fields: object = {}) => c.handle({op, board: b.name, ...fields}) as Promise<any>
 const resources = {total: 1, history: [{at: 1, cpu: null, gpu: null, ram: 1}]}
 const store = {db, payload: () => JSON.stringify({resources}), log() {}, flush() {}}
 const web = (op: string, fields: object = {}): Promise<any> => remoteRequest(store, c, {op, board: b.name, ...fields})
 const allow = (changes: object = {}) => pc('remoteControl', {review: false, approvals: true, confirm: 'passkey', waitMinutes: 30, ...settings, ...changes})
 await allow()
 const {id: task} = await pc('add', {title: 'ask', profile: 'Researcher'})
 const {id} = await pc('deploy', {id: task, profile: 'Researcher'})
 const run = b.runs.find((r: any) => r.id === id)
 // Ids of requests repeat, because every worker process starts counting again.
 const ask = (text = 'Allow a one-time sandbox exception for this command?\nnpm install', data: object = {}) =>
  emit({type: 'approval', text, data: {id: '1', expiresAt: Date.now() + 60_000, ...data}})
 // The website names the request it shows by its id and its end.
 const shown = () => ({id, key: '1', expiresAt: run.approvals?.at(-1)?.expiresAt ?? 0})
 const permit = (fields: object) => web('permit', {...shown(), ...fields})
 const permitStart = (fields: object = {}) => web('permitStart', {...shown(), ...fields})
 const start = async () => (await permitStart()).data.challenge as string
 const pair = async (made = phone()) => {
  const {data} = await web('pairStart')
  return web('pairFinish', {registration: made.register(data.challenge)})
 }
 const paired = async (label?: string) => {
  const made = phone(label)
  await pair(made)
  await pc('device', {id: made.id, action: 'allow'})
  return made
 }
 return {b, c, db, run, logs, answers, saved, pc, web, allow, ask, permit, permitStart, start, pair, paired}
}

test('a phone pairs with a code and waits until the owner allows it on This PC', async t => {
 const {db, web, pc, pair, ask, permitStart, saved, logs} = await asking(t)
 const {ok, data} = await web('pairStart')
 assert.equal(ok, true)
 assert.deepEqual(Object.keys(data), ['challenge', 'rpId', 'userId'])
 assert.equal(data.rpId, 'stats.liquidbrain.games')
 assert.match(data.userId, /^[\w-]{22}$/)
 const made = phone('Pixel 9')
 const before = saved.flushes
 const {data: paired} = await web('pairFinish', {registration: made.register(data.challenge)})
 const [device] = db.remoteControl.devices
 assert.deepEqual(paired, {code: device.code})
 assert.deepEqual([device.id, device.label, device.allowed], [made.id, 'Pixel 9', false])
 assert(saved.flushes > before, 'the phone is still known after a restart')
 // The same registration again, and one whose challenge this PC never gave out.
 assert.deepEqual(await web('pairFinish', {registration: made.register(data.challenge)}), {error: 'pairingFailed'})
 assert.deepEqual(await web('pairFinish', {registration: phone().register('made-up')}), {error: 'pairingFailed'})
 ask()
 assert.deepEqual(await permitStart(), {error: 'notPaired'})
 await pc('device', {id: made.id, action: 'allow'})
 assert.equal(db.remoteControl.devices[0].allowed, true)
 assert.deepEqual((await permitStart()).data.devices, [made.id])
 await pair()
 assert.deepEqual((await permitStart()).data.devices, [made.id], 'a waiting phone is not offered')
 assert(logs.some(line => /Pixel 9.*wait/.test(line)) && logs.some(line => /Pixel 9.*allowed/.test(line)), logs.join('\n'))
})

test("with confirm 'passkey' an allow needs the fingerprint of an allowed phone", async t => {
 const {db, answers, ask, permit, start, paired} = await asking(t)
 const made = await paired()
 ask()
 for (const assertion of [undefined, {}, made.confirm('made-up'), made.confirm(await start(), {flags: 0x01})]) {
  assert.deepEqual(await permit({allow: true, assertion}), {error: 'notConfirmed'})
 }
 const challenge = await start()
 assert.deepEqual(await permit({allow: true, assertion: made.confirm(challenge, {counter: 9})}), {ok: true})
 assert.deepEqual(answers, [['1', true]])
 assert.equal(db.remoteControl.devices[0].signCount, 9)
 // The same signature cannot answer the next request, even one with the same text.
 ask()
 assert.deepEqual(await permit({allow: true, assertion: made.confirm(challenge, {counter: 10})}), {error: 'notConfirmed'})
 assert.equal(answers.length, 1)
})

test('a fingerprint for one request never answers another one with the same id', async t => {
 const {pc, run, answers, ask, permit, start, paired} = await asking(t)
 const made = await paired()
 ask('Allow a one-time sandbox exception for this command?\nnpm test')
 const challenge = await start()
 await pc('permit', {id: run.id, key: '1', allow: false})
 ask('Allow a one-time sandbox exception for this command?\nnpm publish')
 assert.deepEqual(await permit({allow: true, assertion: made.confirm(challenge)}), {error: 'notConfirmed'})
 assert.deepEqual(answers, [['1', false]])
})

test('an answer never reaches a newer request that took the number of the one the owner was reading', async t => {
 const {pc, run, answers, ask, permit, permitStart, paired, allow} = await asking(t)
 await paired()
 const read = Date.now() + 60_000
 ask('Allow a one-time sandbox exception for this command?\nnpm test', {expiresAt: read})
 // The request ends, the worker starts again and asks for something else, while the phone still shows the old text.
 await pc('permit', {id: run.id, key: '1', allow: false})
 ask('Allow a one-time sandbox exception for this command?\nnpm publish', {expiresAt: read + 5000})
 assert.deepEqual(await permitStart({expiresAt: read}), {error: 'requestExpired'})
 await allow({confirm: 'signin'})
 for (const answer of [true, false]) assert.deepEqual(await permit({expiresAt: read, allow: answer}), {error: 'requestExpired'})
 assert.deepEqual(answers, [['1', false]])
 assert.deepEqual(await permit({allow: true}), {ok: true})
 // A request without an end is named with 0, as the website receives it.
 ask('Allow a one-time sandbox exception for this command?\nnpm test', {expiresAt: undefined})
 assert.deepEqual([await permit({expiresAt: 1, allow: true}), await permit({allow: true})], [{error: 'requestExpired'}, {ok: true}])
})

test("with confirm 'signin' an allow without an assertion passes and a sent assertion is not read", async t => {
 const {answers, ask, permit, logs} = await asking(t, {confirm: 'signin'})
 for (const assertion of [undefined, {id: 7}, 'x', phone().confirm('made-up')]) {
  ask()
  assert.deepEqual(await permit({allow: true, assertion}), {ok: true})
 }
 assert.equal(answers.length, 4)
 assert.equal(logs.filter(line => line === 'Operator · One-time approval from the website, sign-in only').length, 4)
})

for (const confirm of ['passkey', 'signin']) {
 test('permit deny passes without an assertion under ' + confirm, async t => {
  const {run, answers, ask, permit, logs} = await asking(t, {confirm})
  ask()
  assert.deepEqual(await permit({allow: false}), {ok: true})
  assert.deepEqual(answers, [['1', false]])
  assert.equal(run.approvalDenied, true)
  assert(logs.includes('Operator · Permission denied from the website'))
 })
}

test('a device that is not allowed cannot confirm, nor one the owner removed', async t => {
 const {db, pc, ask, permit, start, pair, paired} = await asking(t)
 const [allowed, waiting] = [await paired(), phone()]
 await pair(waiting)
 ask()
 assert.deepEqual(await permit({allow: true, assertion: waiting.confirm(await start())}), {error: 'notConfirmed'})
 const challenge = await start()
 await pc('device', {id: allowed.id, action: 'remove'})
 assert.deepEqual(
  db.remoteControl.devices.map((d: any) => d.id),
  [waiting.id]
 )
 assert.deepEqual(await permit({allow: true, assertion: allowed.confirm(challenge)}), {error: 'notConfirmed'})
})

test('device allow is refused from Remote, and pairing from This PC', async t => {
 const {b, c, db, pc, web, pair} = await asking(t)
 const made = phone()
 await pair(made)
 for (const action of ['allow', 'remove']) {
  assert.ok((await web('device', {id: made.id, action})).error)
  await assert.rejects(c.handle({op: 'device', board: b.name, id: made.id, action}, true), /This PC/)
 }
 for (const fields of [{id: 'unknown', action: 'allow'}, {id: made.id, action: 'rename'}, {id: made.id}]) await assert.rejects(pc('device', fields), /Unknown/)
 assert.equal(db.remoteControl.devices[0].allowed, false)
 for (const op of ['pairStart', 'pairFinish', 'permitStart']) await assert.rejects(pc(op, {id: b.runs[0].id, key: '1'}), /website/)
})

test('the history line names the device or the website', async t => {
 const {run, pc, ask, permit, start, paired, logs} = await asking(t)
 const made = await paired('Pixel 9')
 ask()
 // What a request says about itself is never used.
 await permit({allow: true, assertion: made.confirm(await start()), via: 'the PC'})
 ask()
 await permit({allow: false, via: 'the PC'})
 ask()
 await pc('permit', {id: run.id, key: '1', allow: true, via: 'Mallory'})
 assert.deepEqual(
  logs.filter(line => /approval|Permission/.test(line) && line.startsWith('Operator')),
  ['Operator · One-time approval from Pixel 9', 'Operator · Permission denied from the website', 'Operator · One-time approval']
 )
})

test('a request that holds a secret, a private file or too much text can only be denied from the website', async t => {
 const {answers, ask, permit, permitStart} = await asking(t, {confirm: 'signin'})
 const requests: [string, object][] = [
  ['Allow a one-time sandbox exception for this command?\ncurl -H "Authorization: Bearer ' + 'a1B2'.repeat(12) + '"', {}],
  ['Allow a one-time sandbox exception for this patch?\n[]', {files: ['config/.env']}],
  ['x'.repeat(8001), {}]
 ]
 for (const [text, data] of requests) {
  ask(text, data)
  assert.deepEqual(await permit({allow: true}), {error: 'answerAtPc'}, text.slice(0, 80))
  assert.deepEqual(await permitStart(), {error: 'answerAtPc'})
  assert.deepEqual(await permit({allow: false}), {ok: true})
 }
 assert.deepEqual(
  answers.map(([, allow]) => allow),
  [false, false, false]
 )
})

test('while answers from the website are off, nothing is answered or paired there', async t => {
 const {b, c, run, answers, web, allow, ask} = await asking(t)
 ask()
 await allow({review: true, approvals: false})
 const [{expiresAt}] = run.approvals
 const answer = {id: run.id, key: '1', expiresAt, allow: false}
 const requests = [{op: 'pairStart'}, {op: 'pairFinish', registration: {}}, {op: 'permitStart', ...answer}, {op: 'permit', ...answer}]
 for (const {op, ...fields} of requests) {
  assert.deepEqual(await web(op, fields), {error: 'verification'}, op)
  await assert.rejects(c.handle({op, board: b.name, ...fields}, true), /switched off/, op)
 }
 assert.deepEqual(answers, [])
})

test('an answer needs a known run, a request that is still open and a clear yes or no', async t => {
 const {run, answers, ask, permit, permitStart} = await asking(t, {confirm: 'signin'})
 const ends = [undefined, null, '1', -1, 1.5]
 const wrong = [{id: 'missing'}, {id: [run.id]}, {key: ''}, {key: '1 2'}, {key: 1}, ...ends.map(expiresAt => ({expiresAt}))]
 for (const fields of wrong) assert.deepEqual(await permitStart(fields), {error: 'invalid'}, JSON.stringify(fields))
 for (const fields of [...wrong, {allow: 'true'}, {allow: undefined}])
  assert.deepEqual(await permit({allow: true, ...fields}), {error: 'invalid'}, JSON.stringify(fields))
 assert.deepEqual(await permit({allow: true}), {error: 'requestExpired'})
 assert.deepEqual(await permitStart(), {error: 'requestExpired'})
 ask()
 assert.deepEqual(await permit({allow: true, key: '2'}), {error: 'requestExpired'})
 assert.deepEqual([await permit({allow: true}), await permit({allow: true})], [{ok: true}, {error: 'requestExpired'}])
 assert.equal(answers.length, 1)
})

test('the list of phones ends at eight and never holds two with the same code', async t => {
 const {db, web, pair} = await asking(t)
 const made = phone()
 const {code} = (await pair(made)).data
 const {data} = await web('pairStart')
 const twin = phone()
 // Two phones that show the same number could not be told apart on This PC.
 const taken = {...db.remoteControl.devices[0], id: 'other'}
 db.remoteControl.devices = [taken]
 assert.equal(taken.code, code)
 assert.deepEqual(await web('pairFinish', {registration: {...made.register(data.challenge), id: twin.id}}), {error: 'pairingFailed'})
 while (db.remoteControl.devices.length < MAX_DEVICES) assert.equal((await pair()).ok, true)
 assert.deepEqual(await pair(), {error: 'tooManyDevices'})
 assert.equal(db.remoteControl.devices.length, MAX_DEVICES)
})

test('the website learns which phones may confirm and which still wait', async t => {
 const {web, pair, paired} = await asking(t)
 const [allowed, waiting] = [await paired(), phone()]
 await pair(waiting)
 const {dashboard} = await web('dashboard')
 assert.deepEqual(dashboard.remoteControl, {review: false, approvals: true, confirm: 'passkey', paired: [allowed.id], waiting: [waiting.id]})
})
