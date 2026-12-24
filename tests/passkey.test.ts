import test from 'node:test'
import assert from 'node:assert/strict'
import {generateKeyPairSync} from 'node:crypto'
import {challengeIn, issueChallenge, takeChallenge, verifyAssertion, verifyRegistration, type ChallengeStore} from '../integrations/remote/passkey.ts'
import {remoteControlOf, remoteDefaults, type Device} from '../integrations/remote/remote-control.ts'
import {phone} from './phone.ts'

const NOW = 1_800_000_000_000
const register = (input: unknown, challenge = 'challenge') => verifyRegistration(input, challenge, NOW)
function paired(made = phone(), fields: Partial<Device> = {}): Device {
 const result = register(made.register('challenge'))
 assert(result.ok)
 return {...result.device, allowed: true, ...fields}
}
const refused = (result: {ok: boolean}, what: string) => assert.equal(result.ok, false, what)

test('a valid registration yields a device with allowed false and a six-digit code', () => {
 const made = phone('Pixel 9')
 const input = made.register('challenge')
 const result = register(input)
 assert(result.ok)
 const {code, ...device} = result.device
 assert.deepEqual(device, {id: made.id, label: 'Pixel 9', publicKey: input.publicKey, added: NOW, allowed: false, signCount: 0})
 assert.match(code, /^\d{6}$/)
})

// Both keys and their codes were calculated outside this program. The code of the second one starts with a zero.
for (const [publicKey, code] of [
 ['MFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAEw4gfINLK0sE4l0p67dIlDGUXt3PFMeI6oLcr7jxVzqh_BfF56CZa_1UHCaW-T5AamrCamEBmLZVVAQvaHHKfmA', '500723'],
 ['MFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAE0GatO2NSkOBetmgT7vf3cRtAl-8wBBdhwc1I81Fyy0DfUhSKtQEnpdCtIMapKuqMXEJOzOfvwSDVs2b4x_o7Cg', '032760']
]) {
 test('the code of a device follows from its key alone: ' + code, () => {
  const result = register(phone().register('challenge', {publicKey}))
  assert(result.ok)
  assert.equal(result.device.code, code)
 })
}

test('registration with a wrong origin, type or challenge is refused', () => {
 const {register: make} = phone()
 refused(register(make('challenge', {}, {origin: 'https://liquidbrain.games'})), 'origin')
 refused(register(make('challenge', {}, {origin: 'https://stats.liquidbrain.games.example.com'})), 'longer origin')
 refused(register(make('challenge', {}, {type: 'webauthn.get'})), 'type')
 refused(register(make('other')), 'challenge')
 refused(register(make('challenge', {}, {crossOrigin: true})), 'embedded in another site')
})

test('registration with a key of another kind or a damaged field is refused', () => {
 const {register: make} = phone()
 const spki = (key: {export(options: {type: 'spki'; format: 'der'}): Buffer}) => key.export({type: 'spki', format: 'der'}).toString('base64url')
 refused(register(make('challenge', {alg: -257})), 'algorithm')
 refused(register(make('challenge', {publicKey: spki(generateKeyPairSync('ec', {namedCurve: 'P-384'}).publicKey)})), 'curve')
 refused(register(make('challenge', {publicKey: spki(generateKeyPairSync('ed25519').publicKey)})), 'key type')
 for (const publicKey of ['', 'AAAA', 7, undefined, 'a'.repeat(3000)]) refused(register(make('challenge', {publicKey})), 'key ' + publicKey)
 for (const id of ['', 'with space', '../x', 7, undefined, 'a'.repeat(1025)]) refused(register(make('challenge', {id})), 'id ' + id)
 for (const clientDataJSON of ['', 'AAAA', 'bnVsbA', '!', undefined, {}]) refused(register(make('challenge', {clientDataJSON})), 'client data')
 for (const input of [undefined, null, 'x', [], {}]) refused(register(input), 'input')
})

test('whatever a phone calls itself, the stored settings stay readable', () => {
 for (const [label, shown] of [
  ['Pixel 9', 'Pixel 9'],
  [' a\n b\t', 'a b'],
  ['\u202egnp.exe\u0000', '\\u202egnp.exe\\u0000'],
  ['x'.repeat(200), 'x'.repeat(60)],
  ['  ', 'Paired device'],
  [undefined, 'Paired device'],
  [{}, 'Paired device']
 ]) {
  const result = register(phone().register('challenge', {label}))
  assert(result.ok)
  assert.equal(result.device.label, shown)
  const saved = {...remoteDefaults, approvals: true, devices: [result.device]}
  assert.deepEqual(remoteControlOf({remoteControl: structuredClone(saved)}), saved)
 }
})

test('a valid assertion passes and reports the new counter', () => {
 const made = phone()
 assert.deepEqual(verifyAssertion(made.confirm('challenge', {counter: 7}), paired(made, {signCount: 6}), 'challenge'), {ok: true, signCount: 7})
 // Keys that a password manager keeps for several devices always count 0.
 assert.deepEqual(verifyAssertion(made.confirm('challenge', {counter: 0}), paired(made), 'challenge'), {ok: true, signCount: 0})
 // A phone may say more about the key than Nexus reads.
 assert.equal(verifyAssertion(made.confirm('challenge', {flags: 0x1d}), paired(made), 'challenge').ok, true)
})

test('an assertion fails with UV unset, a wrong rpIdHash, a wrong challenge, an altered signature or a lower counter', () => {
 const made = phone()
 const device = paired(made, {signCount: 5})
 const good = made.confirm('challenge', {counter: 6})
 const check = (input: unknown, known = device) => verifyAssertion(input, known, 'challenge')
 assert.equal(check(good).ok, true)
 refused(check(made.confirm('challenge', {counter: 6, flags: 0x01})), 'no fingerprint')
 refused(check(made.confirm('challenge', {counter: 6, flags: 0x04})), 'nobody present')
 refused(check(made.confirm('challenge', {counter: 6, rpId: 'liquidbrain.games'})), 'another site')
 refused(check(made.confirm('other', {counter: 6})), 'challenge')
 refused(check(made.confirm('challenge', {counter: 4})), 'lower counter')
 refused(check(made.confirm('challenge', {counter: 0})), 'counter back at 0')
 refused(check(made.confirm('challenge', {counter: 6, client: {origin: 'https://example.com'}})), 'origin')
 refused(check(made.confirm('challenge', {counter: 6, client: {type: 'webauthn.create'}})), 'type')
 refused(check(made.confirm('challenge', {counter: 6, client: {crossOrigin: true}})), 'embedded in another site')
 const altered = Buffer.from(good.signature, 'base64url')
 altered[altered.length - 1] ^= 1
 refused(check({...good, signature: altered.toString('base64url')}), 'signature')
 refused(check({...good, authenticatorData: made.confirm('challenge', {counter: 9}).authenticatorData}), 'signed for other data')
 // The key of another phone, under the id of this one.
 refused(check({...phone().confirm('challenge', {counter: 6}), id: made.id}), 'another key')
 refused(check(good, paired(phone())), 'another device')
 refused(check(good, {...device, publicKey: 'AAAA'}), 'damaged key')
 for (const field of ['id', 'authenticatorData', 'clientDataJSON', 'signature'])
  for (const value of [undefined, '', 7, 'a'.repeat(3000)]) refused(check({...good, [field]: value}), field + ' ' + value)
 for (const input of [undefined, null, 'x', [], {}]) refused(check(input), 'input')
})

test('a challenge works once and not after 120 s', () => {
 const store: ChallengeStore = new Map()
 const first = issueChallenge(store, 'pair', NOW)
 assert.match(first, /^[\w-]{43}$/)
 assert.equal(takeChallenge(store, first, 'pair', NOW + 119_999), true)
 assert.equal(takeChallenge(store, first, 'pair', NOW + 119_999), false)
 const second = issueChallenge(store, 'pair', NOW)
 assert.notEqual(second, first)
 assert.equal(takeChallenge(store, second, 'pair', NOW + 120_000), false)
 assert.equal(takeChallenge(store, 'unknown', 'pair', NOW), false)
})

test('a challenge issued for one approval is refused for another', () => {
 const store: ChallengeStore = new Map()
 const challenge = issueChallenge(store, 'run|1|aa', NOW)
 assert.equal(takeChallenge(store, challenge, 'run|1|bb', NOW), false)
 assert.equal(takeChallenge(store, challenge, 'run|1|aa', NOW), false, 'the wrong use ended it')
})

test('open challenges cannot pile up', () => {
 const store: ChallengeStore = new Map()
 const issued = Array.from({length: 100}, () => issueChallenge(store, 'pair', NOW))
 assert(store.size <= 32)
 assert.equal(takeChallenge(store, issued[99], 'pair', NOW), true)
 issueChallenge(store, 'pair', NOW + 200_000)
 assert.equal(store.size, 1)
})

test('challengeIn reads the challenge an answer was signed for', () => {
 assert.equal(challengeIn(phone().confirm('abc')), 'abc')
 for (const input of [undefined, null, {}, {clientDataJSON: 7}, {clientDataJSON: 'AAAA'}, {clientDataJSON: 'bnVsbA'}]) assert.equal(challengeIn(input), '')
})
