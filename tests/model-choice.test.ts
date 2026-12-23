import test from 'node:test'
import assert from 'node:assert/strict'
import {choiceNote, lastResolved, modelEvidence, modelGroups, remoteRefusal} from '../src/shared/model-choice.ts'

const efforts = ['low', 'medium', 'high', 'xhigh', 'max']
const choice = (name: string) => ({name, levels: [...efforts]})
const provider = (model: unknown, reported: unknown) => ({model, actual: {model: reported, effort: 'high', modelSource: 'provider', effortSource: 'requested'}})
const requestedOnly = (model: string) => ({model, actual: {model, effort: 'high', modelSource: 'requested', effortSource: 'requested'}})
const follows = 'Follows Claude Code: runs on the version Claude Code maps this name to.'
const exact = 'Exact version: the run fails if Claude Code reports another version.'
function throwing(...keys: string[]) {
 const value = {}
 for (const key of keys) {
  Object.defineProperty(value, key, {
   enumerable: true,
   get() {
    throw Error('hostile')
   }
  })
 }
 return value
}
function revoked(target: object) {
 const {proxy, revoke} = Proxy.revocable(target, {})
 revoke()
 return proxy
}

test('modelGroups separates Codex, family and exact version ids and keeps the engine order in each group', () => {
 const models = [
  'gpt-6.3-astra',
  'claude-sonnet',
  'claude-opus',
  'claude-fable',
  'claude-sonnet-5-6',
  'claude-opus-5-6',
  'gpt-6.3-sol',
  'claude-opus-5',
  'claude-fable-5-2',
  'claude-opus-5-7',
  'claude-opus-5-6-20261201'
 ].map(choice)
 assert.deepEqual(modelGroups(models), [
  {key: 'other', label: '', items: ['gpt-6.3-astra', 'gpt-6.3-sol'].map(choice)},
  {key: 'family', label: 'Claude · follows Claude Code', items: ['claude-sonnet', 'claude-opus', 'claude-fable'].map(choice)},
  {
   key: 'version',
   label: 'Claude · exact version',
   items: ['claude-sonnet-5-6', 'claude-opus-5-6', 'claude-opus-5', 'claude-fable-5-2', 'claude-opus-5-7', 'claude-opus-5-6-20261201'].map(choice)
  }
 ])
 // The group order is fixed, whatever order the engine uses.
 assert.deepEqual(
  modelGroups(['claude-opus-5-6', 'claude-opus', 'gpt-6.3-astra'].map(choice)).map(group => group.key),
  ['other', 'family', 'version']
 )
})

test('modelGroups leaves out the version group when the engine offers no version ids', () => {
 const models = ['gpt-6.3-astra', 'gpt-6.3-luna', 'claude-sonnet', 'claude-opus', 'claude-fable'].map(choice)
 assert.deepEqual(modelGroups(models), [
  {key: 'other', label: '', items: models.slice(0, 2)},
  {key: 'family', label: 'Claude · follows Claude Code', items: models.slice(2)}
 ])
 assert.deepEqual(
  modelGroups([choice('claude-opus-5-6')]).map(group => group.key),
  ['version']
 )
})

test('modelGroups skips unreadable entries and never throws', () => {
 for (const junk of [null, undefined, '', 'claude-opus', 5, {}, {0: choice('claude-opus'), length: 1}, [], revoked([])]) assert.deepEqual(modelGroups(junk), [])
 const mixed: unknown[] = [
  null,
  undefined,
  'claude-opus',
  5,
  [],
  {},
  {name: 'claude-opus'},
  {name: 'claude-opus', levels: []},
  {name: 'claude-opus', levels: 'high'},
  {name: 'claude-opus', levels: [null, 5, '']},
  {name: '', levels: efforts},
  {name: 5, levels: efforts},
  {name: ['claude-opus'], levels: efforts},
  {levels: efforts},
  throwing('name', 'levels'),
  revoked({}),
  {name: 'claude-fable', levels: ['low', null, 'max']},
  choice('gpt-6.3-astra')
 ]
 const expected = [
  {key: 'other', label: '', items: [choice('gpt-6.3-astra')]},
  {key: 'family', label: 'Claude · follows Claude Code', items: [{name: 'claude-fable', levels: ['low', 'max']}]}
 ]
 assert.deepEqual(modelGroups(mixed), expected)
 // An index that throws hides only its own entry.
 Object.defineProperty(mixed, 0, {
  get() {
   throw Error('hostile')
  }
 })
 assert.deepEqual(modelGroups(mixed), expected)
})

test('lastResolved finds the newest version the provider reported for that family', () => {
 const runs = [
  requestedOnly('claude-opus'),
  {model: 'claude-opus'},
  {model: 'claude-opus', actual: {model: 'claude-opus-5-9', modelSource: 'requested'}},
  {model: 'claude-opus', actual: {model: 'claude-opus-5-9'}},
  provider('claude-sonnet', 'claude-sonnet-5-6'),
  provider('claude-opus-5-5', 'claude-opus-5-5'),
  provider('claude-opus', 'claude-sonnet-5-6'),
  provider('claude-opus', 'claude-opus'),
  provider('claude-opus', 'claude-opus-05'),
  provider('claude-opus', 'claude-opus-5-6\n'),
  provider('claude-opus', 'C:\\private\\claude-opus-5-6'),
  provider('claude-opus', ['claude-opus-5-6']),
  null,
  'claude-opus',
  throwing('model', 'actual'),
  {model: 'claude-opus', actual: throwing('model', 'modelSource')},
  provider('claude-opus', 'claude-opus-5-6-20261201'),
  provider('claude-opus', 'claude-opus-5-5')
 ]
 assert.equal(lastResolved(runs, 'claude-opus'), 'claude-opus-5-6-20261201')
 assert.equal(lastResolved(runs, 'claude-sonnet'), 'claude-sonnet-5-6')
 assert.equal(lastResolved(runs, 'claude-fable'), '')
 for (const id of ['claude-opus-5-5', 'gpt-6.3-astra', 'opus', '']) assert.equal(lastResolved(runs, id), '')
 for (const junk of [null, undefined, 'claude-opus', 5, {}, [], revoked([])]) assert.equal(lastResolved(junk, 'claude-opus'), '')
})

test('choiceNote explains families and exact versions and says nothing about other models', () => {
 const runs = [provider('gpt-6.3-astra', 'gpt-6.3-astra'), provider('claude-opus', 'claude-opus-5-6'), provider('claude-fable', 'claude-fable-5-2-20261101')]
 assert.equal(choiceNote('claude-opus', runs), follows + ' Last ran as Claude Opus 5.6 in this project.')
 assert.equal(choiceNote('claude-fable', runs), follows + ' Last ran as Claude Fable 5.2 (20261101) in this project.')
 assert.equal(choiceNote('claude-sonnet', runs), follows)
 assert.equal(choiceNote('claude-opus', undefined), follows)
 assert.equal(choiceNote('claude-opus', [provider('claude-opus', '/private/claude-opus-5-6')]), follows)
 assert.equal(choiceNote('claude-opus-5-6', runs), exact)
 assert.equal(choiceNote('claude-opus-5-6-20261201', []), exact)
 for (const id of ['gpt-6.3-astra', '', 'opus', 'claude-haiku-4-5', 'claude-opus-05']) assert.equal(choiceNote(id, runs), '')
})

test('remoteRefusal explains a refused exact Claude version for both model actions', () => {
 const notice = "This site's Remote mode accepts Claude families only. Choose an exact version in This PC mode."
 for (const op of ['coordinator', 'workerModel']) {
  for (const id of ['claude-opus-5-6', 'claude-sonnet-5-6', 'claude-fable-5', 'claude-opus-5-6-20261201']) assert.equal(remoteRefusal(op, id, 400), notice)
 }
})

test('remoteRefusal leaves every other answer to its own message', () => {
 for (const op of ['coordinator', 'workerModel']) {
  for (const id of ['claude-sonnet', 'claude-opus', 'claude-fable', 'gpt-6.3-astra', '', undefined, null, 5]) assert.equal(remoteRefusal(op, id, 400), '')
  for (const status of [403, 409, 503, 200, 0, undefined, '400']) assert.equal(remoteRefusal(op, 'claude-opus-5-6', status), '')
 }
 for (const op of ['settings', 'chat', 'add', 'queue', '']) assert.equal(remoteRefusal(op, 'claude-opus-5-6', 400), '')
})

test('modelEvidence names every kind of match between the requested and the reported model', () => {
 const cases: [unknown, ReturnType<typeof modelEvidence>][] = [
  [{}, {requested: '', reported: '', kind: 'none', text: ''}],
  [provider('', 'claude-opus-5-6'), {requested: '', reported: 'claude-opus-5-6', kind: 'none', text: ''}],
  [{model: 'claude-opus'}, {requested: 'claude-opus', reported: '', kind: 'requested', text: ''}],
  [requestedOnly('claude-opus-5-6'), {requested: 'claude-opus-5-6', reported: '', kind: 'requested', text: ''}],
  [
   provider('claude-opus-5-6', 'claude-opus-5-6'),
   {requested: 'claude-opus-5-6', reported: 'claude-opus-5-6', kind: 'exact', text: 'Exact version confirmed'}
  ],
  [
   provider('claude-opus-5-6-20261201', 'claude-opus-5-6-20261201'),
   {requested: 'claude-opus-5-6-20261201', reported: 'claude-opus-5-6-20261201', kind: 'exact', text: 'Exact version confirmed'}
  ],
  [
   provider('claude-opus-5-6', 'claude-opus-5-6-20261201'),
   {requested: 'claude-opus-5-6', reported: 'claude-opus-5-6-20261201', kind: 'snapshot', text: 'Exact version confirmed · snapshot 20261201'}
  ],
  [
   provider('claude-opus', 'claude-opus-5-6'),
   {requested: 'claude-opus', reported: 'claude-opus-5-6', kind: 'family', text: 'Followed Claude Code · ran as Claude Opus 5.6'}
  ],
  [provider('gpt-6.3-astra', 'gpt-6.3-astra'), {requested: 'gpt-6.3-astra', reported: 'gpt-6.3-astra', kind: 'reported', text: ''}],
  // A version mismatch, also between a longer and a shorter version.
  [
   provider('claude-opus-5-6', 'claude-opus-5-5'),
   {
    requested: 'claude-opus-5-6',
    reported: 'claude-opus-5-5',
    kind: 'mismatch',
    text: 'Requested Claude Opus 5.6 · provider reported Claude Opus 5.5'
   }
  ],
  [
   provider('claude-opus-5', 'claude-opus-5-6'),
   {requested: 'claude-opus-5', reported: 'claude-opus-5-6', kind: 'mismatch', text: 'Requested Claude Opus 5 · provider reported Claude Opus 5.6'}
  ],
  // A family mismatch.
  [
   provider('claude-opus', 'claude-sonnet-5-6'),
   {requested: 'claude-opus', reported: 'claude-sonnet-5-6', kind: 'mismatch', text: 'Requested Claude Opus · provider reported Claude Sonnet 5.6'}
  ],
  [
   provider('gpt-6.3-astra', 'gpt-6.3-sol'),
   {requested: 'gpt-6.3-astra', reported: 'gpt-6.3-sol', kind: 'mismatch', text: 'Requested gpt-6.3-astra · provider reported gpt-6.3-sol'}
  ]
 ]
 for (const [run, expected] of cases) assert.deepEqual(modelEvidence(run), expected)
})

test('modelEvidence never echoes path-like, oversized or non-string values', () => {
 const longest = 'm'.repeat(128)
 assert.equal(modelEvidence(provider(longest, longest)).kind, 'reported')
 const unsafe = ['C:\\private\\model', '/private/model', '../model', 'model name', 'model\n', '<b>model</b>', 'm'.repeat(129), 5, null, {}, ['gpt-6.3-astra']]
 for (const value of unsafe) {
  assert.deepEqual(modelEvidence(provider(value, value)), {requested: '', reported: '', kind: 'none', text: ''})
  assert.deepEqual(modelEvidence(provider('claude-opus', value)), {requested: 'claude-opus', reported: '', kind: 'requested', text: ''})
 }
})

test('modelEvidence treats junk and throwing getters as missing fields', () => {
 const none = {requested: '', reported: '', kind: 'none', text: ''}
 for (const junk of [null, undefined, 'claude-opus', 5, [], throwing('model', 'actual'), revoked({})]) assert.deepEqual(modelEvidence(junk), none)
 const requested = {requested: 'claude-opus', reported: '', kind: 'requested', text: ''}
 const unreadable = [
  Object.assign(throwing('actual'), {model: 'claude-opus'}),
  {model: 'claude-opus', actual: throwing('modelSource')},
  {model: 'claude-opus', actual: Object.assign(throwing('model'), {modelSource: 'provider'})},
  {model: 'claude-opus', actual: revoked({})},
  {model: 'claude-opus', actual: 'provider'}
 ]
 for (const run of unreadable) assert.deepEqual(modelEvidence(run), requested)
})
