import test from 'node:test'
import assert from 'node:assert/strict'
import {
 CLAUDE_FAMILIES,
 CLAUDE_VERSIONS,
 MAX_LOCAL_VERSIONS,
 claudeLabel,
 claudeVersionIds,
 isClaudeFamily,
 isClaudeVersion,
 parseClaude,
 readVersionList,
 sameVersion
} from '../src/shared/claude-models.ts'

const builtIn = [
 'claude-sonnet-5-6',
 'claude-sonnet-5-5',
 'claude-opus-5-6',
 'claude-opus-5-5',
 'claude-opus-5',
 'claude-fable-5-2',
 'claude-fable-5-1',
 'claude-fable-5'
]

test('the family and version lists are frozen and in order', () => {
 assert.deepEqual([...CLAUDE_FAMILIES], ['claude-sonnet', 'claude-opus', 'claude-fable'])
 assert.deepEqual([...CLAUDE_VERSIONS], builtIn)
 assert.ok(Object.isFrozen(CLAUDE_FAMILIES))
 assert.ok(Object.isFrozen(CLAUDE_VERSIONS))
 assert.equal(MAX_LOCAL_VERSIONS, 16)
 for (const id of CLAUDE_FAMILIES) {
  assert.ok(isClaudeFamily(id))
  assert.ok(!isClaudeVersion(id))
 }
 for (const id of ['opus', 'claude-haiku', 'Claude-opus', 'claude-opus ', 'claude-opus-5', null, 5, ['claude-opus']]) assert.ok(!isClaudeFamily(id))
})

test('version ids accept exactly one family and 1 to 4 plain decimal segments', () => {
 const accepted = [
  ...builtIn,
  'claude-opus-5-6-1-20261201',
  'claude-opus-5-6-20261201',
  'claude-fable-20261101',
  'claude-opus-0',
  'claude-sonnet-0-10',
  'claude-opus-12345678-1-2-3',
  'claude-opus-5-7'
 ]
 for (const id of accepted) assert.ok(isClaudeVersion(id), id)
 const long = 'claude-opus-5-6' + '-1'.repeat(25)
 assert.equal(long.length, 65)
 const rejected: unknown[] = [
  'claude-opus-5-6-1-2-3',
  'claude-opus-1-2-3-4-5',
  'claude-opus-05',
  'claude-opus-5-06',
  'claude-opus-00',
  'claude-opus-123456789',
  long,
  'CLAUDE-OPUS-5-6',
  'Claude-opus-5-6',
  'claude-opus-5-6a',
  'claude-opus-5.6',
  'claude-opus-5-6 ',
  ' claude-opus-5-6',
  'claude-opus 5-6',
  'claude-opus-5-6\n',
  'claude-opus-5-6\r\n',
  'claude-opus--5',
  'claude-opus-5-',
  'claude-opus-5--6',
  'claude-opus-',
  'claude-opus-5-6-evil',
  'claude-opus-5-6[1m]',
  'claude-haiku-4-5',
  'claude-opusx-5',
  'claude-opus5-6',
  'xclaude-opus-5-6',
  'opus',
  'fable',
  'claude-opus',
  '',
  null,
  undefined,
  5,
  56,
  ['claude-opus-5-6'],
  {},
  {toString: () => 'claude-opus-5-6'}
 ]
 for (const id of rejected) assert.ok(!isClaudeVersion(id), JSON.stringify(id))
})

test('parseClaude splits family, version and snapshot date', () => {
 assert.deepEqual(parseClaude('claude-opus'), {family: 'claude-opus', kind: 'family', version: [], date: ''})
 assert.deepEqual(parseClaude('claude-opus-5-6'), {family: 'claude-opus', kind: 'version', version: ['5', '6'], date: ''})
 assert.deepEqual(parseClaude('claude-opus-5'), {family: 'claude-opus', kind: 'version', version: ['5'], date: ''})
 assert.deepEqual(parseClaude('claude-opus-5-6-20261201'), {family: 'claude-opus', kind: 'version', version: ['5', '6'], date: '20261201'})
 assert.deepEqual(parseClaude('claude-fable-20261101'), {family: 'claude-fable', kind: 'version', version: [], date: '20261101'})
 assert.deepEqual(parseClaude('claude-sonnet-5-1234567'), {family: 'claude-sonnet', kind: 'version', version: ['5', '1234567'], date: ''})
 for (const id of ['opus', 'claude-haiku-4-5', 'claude-opus-5.6', 'claude-opus-5-6 ', null, 5, ['claude-opus']]) assert.equal(parseClaude(id), null)
})

test('sameVersion accepts only the identical version or its dated snapshot', () => {
 assert.ok(sameVersion('claude-opus-5-6', 'claude-opus-5-6'))
 assert.ok(sameVersion('claude-opus-5-6', 'claude-opus-5-6-20261201'))
 assert.ok(sameVersion('claude-opus-5', 'claude-opus-5-20260115'))
 assert.ok(sameVersion('claude-opus-5-6-20261201', 'claude-opus-5-6-20261201'))
 assert.ok(sameVersion('claude-fable-20261101', 'claude-fable-20261101'))
 const refused: [string, unknown][] = [
  ['claude-opus-5-6', 'claude-opus-5-5'],
  ['claude-opus-5', 'claude-opus-5-6'],
  ['claude-opus-5', 'claude-opus-5-5'],
  ['claude-opus-5-6', 'claude-opus-5-6-1'],
  ['claude-opus-5-6', 'claude-opus-5-60'],
  ['claude-opus-5-6', 'claude-opus-5-06'],
  ['claude-opus-5-6', 'claude-opus-5-6-2026120'],
  ['claude-opus-5-6', 'claude-opus-5-6-202612011'],
  ['claude-opus-5-6', 'claude-opus-5-6-20261201-20261202'],
  ['claude-opus-5-6', 'claude-opus-5-6-2026120a'],
  ['claude-opus-5-6', 'claude-opus-5-6-20261201\n'],
  ['claude-opus-5-6', 'claude-opus-5-6 '],
  ['claude-opus-5-6', 'claude-opus'],
  ['claude-opus-5-6', 'opus'],
  ['claude-opus-5-6', 'claude-sonnet-5-6'],
  ['claude-opus-5-6', 'CLAUDE-OPUS-5-6'],
  ['claude-opus-5-6', null],
  ['claude-opus-5-6', undefined],
  ['claude-opus-5-6', 56],
  ['claude-opus-5-6', ['claude-opus-5-6']],
  ['claude-opus', 'claude-opus'],
  ['claude-opus', 'claude-opus-5-6'],
  ['claude-opus', 'claude-opus-20261201'],
  ['claude-opus-5-6-20261201', 'claude-opus-5-6-20261201-20261202'],
  ['claude-opus-5-6-20261201', 'claude-opus-5-6'],
  ['claude-opus-5.6', 'claude-opus-5.6'],
  ['opus', 'opus'],
  ['', '']
 ]
 for (const [requested, reported] of refused) assert.ok(!sameVersion(requested, reported), requested + ' / ' + JSON.stringify(reported))
})

test('claudeLabel names families, versions and snapshots and nothing else', () => {
 assert.equal(claudeLabel('claude-opus'), 'Claude Opus')
 assert.equal(claudeLabel('claude-sonnet'), 'Claude Sonnet')
 assert.equal(claudeLabel('claude-fable'), 'Claude Fable')
 assert.equal(claudeLabel('claude-opus-5-6'), 'Claude Opus 5.6')
 assert.equal(claudeLabel('claude-opus-5'), 'Claude Opus 5')
 assert.equal(claudeLabel('claude-fable-5-2'), 'Claude Fable 5.2')
 assert.equal(claudeLabel('claude-opus-5-6-20261201'), 'Claude Opus 5.6 (20261201)')
 assert.equal(claudeLabel('claude-fable-20261101'), 'Claude Fable (20261101)')
 for (const id of ['opus', 'claude-haiku-4-5', 'claude-opus-5.6', 'claude-opus-5-6\n', '', null, 5, {}, ['claude-opus']]) assert.equal(claudeLabel(id), '')
})

test('readVersionList keeps valid unique ids in order up to the cap and never throws', () => {
 for (const junk of [null, undefined, 'claude-opus-5-7', 5, {}, {0: 'claude-opus-5-7', length: 1}, new Set(['claude-opus-5-7'])]) {
  assert.deepEqual(readVersionList(junk), [])
 }
 assert.deepEqual(readVersionList(['claude-opus-5-7', 'opus', 'claude-opus-5-7', null, 'claude-opus-5-7 ', {}, 'claude-sonnet-6', 'claude-opus-5-6']), [
  'claude-opus-5-7',
  'claude-sonnet-6',
  'claude-opus-5-6'
 ])
 const many = Array.from({length: 24}, (_, i) => 'claude-opus-6-' + i)
 assert.deepEqual(readVersionList(many), many.slice(0, MAX_LOCAL_VERSIONS))
 const getter = ['claude-opus-5-7', 'claude-opus-5-8']
 Object.defineProperty(getter, 1, {
  get() {
   throw Error('hostile')
  }
 })
 assert.deepEqual(readVersionList(getter), [])
 const proxy = new Proxy(['claude-opus-5-7'], {
  get() {
   throw Error('hostile')
  }
 })
 assert.deepEqual(readVersionList(proxy), [])
 const revocable = Proxy.revocable(['claude-opus-5-7'], {})
 revocable.revoke()
 assert.deepEqual(readVersionList(revocable.proxy), [])
})

test('claudeVersionIds appends only new valid local ids after the built-in list', () => {
 assert.deepEqual(claudeVersionIds(), builtIn)
 assert.deepEqual(claudeVersionIds([]), builtIn)
 assert.deepEqual(claudeVersionIds('claude-opus-5-7'), builtIn)
 assert.deepEqual(claudeVersionIds(['claude-opus-5-6', 'claude-opus-5-7', 'claude-opus-5.8', 'claude-opus-5-7', 'claude-haiku-4-5']), [
  ...builtIn,
  'claude-opus-5-7'
 ])
 const list = claudeVersionIds(['claude-opus-5-7'])
 list.push('changed')
 assert.deepEqual([...CLAUDE_VERSIONS], builtIn)
})
