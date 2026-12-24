import test from 'node:test'
import assert from 'node:assert/strict'
import {verifyRegistration} from '../integrations/remote/passkey.ts'
import {decode, deviceLabel, deviceState, encode, keyProblem, parseKey, pairingCode, spaced} from '../src/features/settings/device-key.ts'
import {phone} from './phone.ts'

test('Devices shows not paired, waiting and paired from the stored id and remoteControl.paired', () => {
 const key = {id: 'mine', code: '012345'}
 const lists = {paired: ['other', 'mine'], waiting: ['third']}
 assert.equal(deviceState(null, lists), 'none')
 assert.equal(deviceState(key, undefined), 'none')
 assert.equal(deviceState(key, lists), 'paired')
 assert.equal(deviceState(key, {paired: ['other'], waiting: ['mine']}), 'waiting')
 // The owner removed it on the PC, so its key is of no use any more.
 assert.equal(deviceState(key, {paired: ['other'], waiting: []}), 'none')
 // Right after pairing the lists are a moment old.
 assert.equal(deviceState(key, {paired: [], waiting: []}, 'mine'), 'waiting')
 assert.equal(deviceState(key, {paired: ['mine'], waiting: []}, 'mine'), 'paired')
 assert.equal(deviceState(key, {paired: [], waiting: []}, 'earlier'), 'none')
})

test('the phone works out the same six digits as the PC', async () => {
 for (let i = 0; i < 20; i++) {
  const made = phone()
  const registration = made.register('challenge')
  const result = verifyRegistration(registration, 'challenge', 1)
  assert.ok(result.ok)
  assert.equal(await pairingCode(decode(registration.publicKey)), result.device.code)
 }
 assert.equal(spaced('012345'), '012 345')
})

test('bytes travel as base64url and come back unchanged', () => {
 for (const length of [0, 1, 2, 3, 32, 255]) {
  const bytes = Uint8Array.from({length}, (_, i) => 255 - i)
  assert.equal(encode(bytes), Buffer.from(bytes).toString('base64url'))
  assert.deepEqual(decode(encode(bytes)), bytes)
  assert.deepEqual(decode(encode(bytes.buffer)), bytes)
 }
})

test('a damaged record of the key counts as no key', () => {
 assert.deepEqual(parseKey('{"id":"abc_-9","code":"001234","more":1}'), {id: 'abc_-9', code: '001234'})
 for (const text of [
  null,
  '',
  'x',
  'null',
  '[]',
  '7',
  '{"id":"abc"}',
  '{"id":"","code":"001234"}',
  '{"id":"a b","code":"001234"}',
  '{"id":"abc","code":"12345"}'
 ])
  assert.equal(parseKey(text), null, String(text))
})

test('a phone is named by its model, or at least by its kind', () => {
 const android = 'Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/144.0.0.0 Mobile Safari/537.36'
 assert.equal(deviceLabel('Pixel 9', android), 'Pixel 9')
 assert.equal(deviceLabel('', android), 'Android phone')
 assert.equal(deviceLabel(undefined, android), 'Android phone')
 assert.equal(deviceLabel(undefined, 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X)'), 'iPhone')
 assert.equal(deviceLabel(undefined, 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)'), 'Windows PC')
 assert.equal(deviceLabel(undefined, 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)'), 'Mac')
 assert.equal(deviceLabel(undefined, ''), 'This device')
 // The PC accepts sixty characters on one line.
 assert.equal(deviceLabel('x'.repeat(90), android), 'x'.repeat(60))
 assert.equal(deviceLabel(' Pixel\n9 ', android), 'Pixel 9')
})

test('a phone that could not confirm says what happened and what to do next', () => {
 const failed = (name: string) => new DOMException('The operation is not allowed at this time.', name)
 assert.match(keyProblem(failed('NotAllowedError')), /cancelled or took too long/)
 assert.match(keyProblem(failed('InvalidStateError')), /already has a key.*Remove it.*PC/)
 for (const name of ['NotSupportedError', 'SecurityError', 'ConstraintError', 'UnknownError']) assert.match(keyProblem(failed(name)), /screen lock/, name)
 // What the browser says about itself never reaches the owner.
 assert.doesNotMatch(keyProblem(failed('NotAllowedError')) + keyProblem(new TypeError('undefined is not a function')), /operation|undefined/)
})
