import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
 CONTRACT_VERSION,
 LEGACY_CONTRACT,
 MODELS,
 EFFORTS,
 FEATURES,
 describeLocal,
 validateDescriptor,
 compatible,
 peerStatus,
 supports,
 featuresAt,
 compatibilityStatus,
 describeEngine,
 CODEX_MODEL
} from '../src/shared/contract.ts'
import {mixedModels, models} from '../engine/coordinator/core.ts'
import {claudeModels} from '../engine/providers/claude.ts'
import {ensureTeams} from '../engine/coordinator/team-presets.ts'
import {handshake, remoteRequest} from '../integrations/remote/remote-bridge.mjs'

const local = describeLocal()
const older = {...local, contract: CONTRACT_VERSION - 1, features: featuresAt(CONTRACT_VERSION - 1)}

// Runs core.ts models() against a temporary Codex models cache instead of the real home folder.
function withCodexCache(entries: unknown, run: () => void) {
 const home = fs.mkdtempSync(path.join(os.tmpdir(), 'nexus-contract-'))
 const saved = {HOME: process.env.HOME, USERPROFILE: process.env.USERPROFILE}
 try {
  if (entries !== undefined) {
   fs.mkdirSync(path.join(home, '.codex'))
   fs.writeFileSync(path.join(home, '.codex', 'models_cache.json'), JSON.stringify({models: entries}))
  }
  process.env.HOME = home
  process.env.USERPROFILE = home
  assert.equal(os.homedir(), home, 'the test cache replaces the real home folder')
  run()
 } finally {
  for (const [key, value] of Object.entries(saved)) {
   if (value === undefined) delete process.env[key]
   else process.env[key] = value
  }
  fs.rmSync(home, {recursive: true, force: true})
 }
}

test('canonical models and efforts equal the lists the existing code accepts', () => {
 assert.deepEqual([...MODELS], mixedModels)
 for (const m of claudeModels()) {
  assert.ok(MODELS.includes(m.name), m.name)
  for (const level of m.levels) assert.ok(EFFORTS.includes(level), level)
 }
 // core.ts models() keeps exactly the canonical efforts, in cache order, and exactly the Codex slugs CODEX_MODEL describes.
 const slugs = ['gpt-6.3-astra', 'gpt-6.4-sol', 'gpt-7-luna', 'gpt-6.3-terra', 'gpt-6.3-astra-x', 'gpt-x-sol', 'gpt-6-nova', 'claude-opus', 'gpt-6.3-astra ']
 const entries = [
  ...slugs.map(slug => ({slug, supported_reasoning_levels: ['minimal', ...EFFORTS, 'none', 'turbo'].map(effort => ({effort}))})),
  {slug: 'gpt-6.5-sol', supported_reasoning_levels: [{effort: 'turbo'}]}
 ]
 withCodexCache(entries, () => {
  const choices = models()
  const codex = choices.filter(c => !c.name.startsWith('claude-'))
  assert.deepEqual(
   codex.map(c => c.name),
   slugs.filter(s => CODEX_MODEL.test(s))
  )
  for (const c of codex) assert.deepEqual(c.levels, [...EFFORTS], c.name)
  assert.deepEqual(choices.slice(codex.length), claudeModels())
 })
 // Without a cache the built-in Codex default offers exactly the canonical efforts.
 withCodexCache(undefined, () => {
  assert.deepEqual(models(), [{name: 'gpt-6.3-astra', levels: [...EFFORTS]}, ...claudeModels()])
 })
 // client.tsx labels exactly these effort levels. It is a browser module that node --test cannot import,
 // so its effortLabels object is read from source independent of whitespace, quote style and trailing commas.
 const client = fs.readFileSync(new URL('../src/app/client.tsx', import.meta.url), 'utf8')
 const labels = /\beffortLabels\b[^=]*=\s*\{([^}]*)\}/.exec(client)?.[1]
 assert.ok(labels, 'client.tsx defines effortLabels')
 const keys = [...labels.matchAll(/(?:^|,)\s*(['"]?)(\w+)\1\s*:/g)].map(m => m[2])
 assert.deepEqual(keys, [...EFFORTS])
 // The default and every built-in team preset route only canonical pairs.
 const builtin = ensureTeams({}).filter(p => p.builtin === true)
 assert.ok(builtin.length > 1)
 const pairs: [string, string][] = []
 for (const p of builtin) {
  pairs.push([p.model, p.effort], [p.coordinator.model, p.coordinator.effort])
  for (const profile of p.profiles) if (profile.model || profile.effort) pairs.push([profile.model, profile.effort])
 }
 for (const [model, effort] of pairs) {
  assert.ok(MODELS.includes(model), model)
  assert.ok(EFFORTS.includes(effort), effort)
 }
 for (const m of ['gpt-6.3-astra', 'claude-opus', 'claude-fable'])
  assert.ok(
   pairs.some(([model]) => model === m),
   m
  )
})

test('the local descriptor is valid, versioned and free of paths or identity data', () => {
 assert.ok(Number.isSafeInteger(CONTRACT_VERSION) && CONTRACT_VERSION > LEGACY_CONTRACT)
 assert.deepEqual(Object.keys(local), ['contract', 'app', 'models', 'efforts', 'features'])
 assert.equal(local.contract, CONTRACT_VERSION)
 assert.deepEqual(local.features, [...FEATURES])
 assert.deepEqual(validateDescriptor(local), {ok: true, descriptor: local})
 for (const value of [local.app, ...local.models, ...local.efforts, ...local.features]) assert.match(value, /^[\w.-]+$/)
 assert.doesNotMatch(JSON.stringify(local), /[\\/]|Users|AIProjects|@/)
 // Every call returns an independent copy.
 describeLocal().models.push('changed')
 assert.deepEqual(describeLocal().models, [...MODELS])
})

const cases: [string, unknown, string, string[]][] = [
 ['equal contract', local, 'match', []],
 ['older peer within one version', older, 'degraded', featuresAt(CONTRACT_VERSION).filter(f => !older.features.includes(f))],
 ['legacy peer without descriptor', undefined, 'degraded', featuresAt(CONTRACT_VERSION).filter(f => !featuresAt(LEGACY_CONTRACT).includes(f))],
 ['legacy peer sending null', null, 'degraded', featuresAt(CONTRACT_VERSION).filter(f => !featuresAt(LEGACY_CONTRACT).includes(f))],
 ['newer peer', {...local, contract: CONTRACT_VERSION + 1}, 'incompatible', []],
 ['much newer peer', {...local, contract: CONTRACT_VERSION + 5}, 'incompatible', []],
 ['different application', {...local, app: 'other-app'}, 'incompatible', []],
 ['malformed descriptor', {...local, contract: '1'}, 'incompatible', []],
 ['oversized descriptor', {...local, models: Array.from({length: 65}, (_, i) => 'm' + i)}, 'incompatible', []]
]
for (const [name, remote, level, missing] of cases) {
 test('compatibility: ' + name, () => {
  const result = compatible(local, remote)
  assert.equal(result.level, level)
  assert.equal(result.ok, level !== 'incompatible')
  if (level !== 'incompatible') assert.deepEqual(result.missingFeatures, missing)
  assert.ok(Array.isArray(result.reasons))
  if (level !== 'match') assert.ok(result.reasons.length > 0)
 })
}

test('an older peer is degraded with named missing features', () => {
 // A contract version may start without features of its own, so one more name stands in for the next feature to land.
 const current = {...local, features: [...local.features, 'nextFeature']}
 const result = compatible(current, older)
 assert.equal(result.level, 'degraded')
 // Exactly the features the current contract version introduced, whatever that version is.
 const added = current.features.filter(f => !featuresAt(CONTRACT_VERSION - 1).includes(f))
 assert.ok(added.length > 0)
 assert.deepEqual(result.missingFeatures, added)
 for (const f of added)
  assert.ok(
   result.reasons.some(r => r.includes(f)),
   f
  )
 const status = peerStatus(undefined)
 assert.deepEqual([status.level, status.legacy, status.peerContract], ['degraded', true, LEGACY_CONTRACT])
 assert.equal(supports(status, 'tasks'), true)
 assert.equal(supports(status, 'capabilityContract'), false)
 assert.equal(supports(compatible(local, {...local, contract: 99}), 'state'), false)
})

test('a peer two versions older is incompatible', () => {
 const local2 = {...local, contract: CONTRACT_VERSION + 1}
 const result = compatible(local2, {...local, contract: CONTRACT_VERSION - 1})
 assert.equal(result.level, 'incompatible')
 assert.match(result.reasons[0], /more than one version older/)
})

test('a peer without a descriptor stays degraded with legacy features after future version bumps', () => {
 for (const bump of [1, 2, 5]) {
  const future = {...local, contract: CONTRACT_VERSION + bump, features: [...local.features, 'futureFeature' + bump]}
  for (const remote of [undefined, null]) {
   const result = compatible(future, remote)
   assert.deepEqual([result.ok, result.level], [true, 'degraded'], String(bump))
   assert.deepEqual(
    result.missingFeatures,
    future.features.filter(f => !featuresAt(LEGACY_CONTRACT).includes(f))
   )
   for (const f of featuresAt(LEGACY_CONTRACT)) assert.equal(supports(result, f), true, f)
   assert.equal(supports(result, 'futureFeature' + bump), false)
  }
  // An explicit descriptor that old is still incompatible.
  assert.equal(compatible(future, {...local, contract: LEGACY_CONTRACT, features: featuresAt(LEGACY_CONTRACT)}).level, 'incompatible')
 }
})

test('unknown models and efforts are reported and never substituted', () => {
 const remote = {...local, models: [...local.models, 'gpt-9-mystery'], efforts: [...local.efforts, 'turbo']}
 const parsed = validateDescriptor(remote)
 assert.equal(parsed.ok, true)
 // Validation keeps the unknown id verbatim instead of replacing it.
 assert.deepEqual(parsed.ok && parsed.descriptor.models, remote.models)
 const result = compatible(local, remote)
 assert.equal(result.level, 'match')
 assert.ok(result.reasons.some(r => r.includes('gpt-9-mystery') && /never replaced/.test(r)))
 assert.ok(result.reasons.some(r => r.includes('turbo')))
 assert.deepEqual(Object.keys(result).sort(), ['level', 'missingFeatures', 'ok', 'reasons'])
 for (const m of MODELS) assert.ok(!result.reasons.some(r => r.includes(m)), 'no canonical model is offered instead: ' + m)
})

const hostile = new Proxy(
 {},
 {
  ownKeys() {
   throw Error('trap')
  }
 }
)
const throwing = {...local}
Object.defineProperty(throwing, 'models', {
 enumerable: true,
 get() {
  throw Error('getter')
 }
})
const invalid: [string, unknown][] = [
 ['null', null],
 ['string', 'descriptor'],
 ['number', 1],
 ['array', [local]],
 ['class instance', new Date()],
 ['missing field', {contract: 1, app: 'nexus', models: [], efforts: []}],
 ['extra field', {...local, root: 'C:\\AIProjects\\Kugelbrause'}],
 ['fractional contract', {...local, contract: 1.5}],
 ['negative contract', {...local, contract: -1}],
 ['path as app', {...local, app: 'C:\\Users\\owner'}],
 ['path as model', {...local, models: ['../secret']}],
 ['account as effort', {...local, efforts: ['owner@example.com']}],
 ['path as feature', {...local, features: ['a/b']}],
 ['duplicate model', {...local, models: ['claude-opus', 'claude-opus']}],
 ['non-text model', {...local, models: [1]}],
 ['oversized list', {...local, features: Array.from({length: 65}, (_, i) => 'f' + i)}],
 ['oversized entry', {...local, models: ['m' + 'x'.repeat(64)]}],
 ['too many fields', Object.fromEntries(Array.from({length: 100}, (_, i) => ['k' + i, i]))],
 [
  'oversized total',
  {...local, models: Array.from({length: 64}, (_, i) => 'm'.repeat(60) + i), efforts: Array.from({length: 64}, (_, i) => 'e'.repeat(60) + i)}
 ],
 ['proxy trap', hostile],
 ['throwing getter', throwing]
]
for (const [name, value] of invalid) {
 test('validateDescriptor rejects ' + name + ' without throwing', () => {
  const result = validateDescriptor(value)
  assert.equal(result.ok, false)
  assert.equal(typeof (result as any).reason, 'string')
  assert.equal(compatible(local, value).level, value === null ? 'degraded' : 'incompatible')
 })
}

// compatibilityStatus: the browser bundle's view of the engine descriptor in its payload.
const STATUS_KEYS = ['action', 'bundleVersion', 'detail', 'engineVersion', 'level', 'missingFeatures', 'title', 'unknownEfforts', 'unknownModels']
const ahead = {...local, contract: CONTRACT_VERSION + 2}
const statusCases: [string, unknown, unknown, string, number | null, string[]][] = [
 ['match', local, local, 'match', CONTRACT_VERSION, []],
 ['degraded older engine', local, older, 'degraded', CONTRACT_VERSION - 1, local.features.filter(f => !older.features.includes(f))],
 [
  'degraded engine without a feature',
  local,
  {...local, features: local.features.filter(f => f !== 'publishing')},
  'degraded',
  CONTRACT_VERSION,
  ['publishing']
 ],
 ['legacy undefined', local, undefined, 'legacy', null, []],
 ['legacy null', local, null, 'legacy', null, []],
 ['malformed', local, {...local, contract: '1'}, 'legacy', null, []],
 ['malformed with a path field', local, {...local, root: 'C:\\AIProjects\\Kugelbrause'}, 'legacy', null, []],
 ['oversized', local, {...local, models: Array.from({length: 65}, (_, i) => 'm' + i)}, 'legacy', null, []],
 ['hostile object', local, hostile, 'legacy', null, []],
 ['engine newer than the bundle', local, {...local, contract: CONTRACT_VERSION + 1}, 'incompatible', CONTRACT_VERSION + 1, []],
 ['engine older than the bundle', ahead, local, 'incompatible', CONTRACT_VERSION, []]
]
for (const [name, bundle, engine, level, engineVersion, missing] of statusCases) {
 test('compatibilityStatus: ' + name, () => {
  const status = compatibilityStatus(bundle, engine)
  assert.deepEqual(Object.keys(status).sort(), STATUS_KEYS)
  assert.equal(status.level, level)
  assert.equal(status.engineVersion, engineVersion)
  assert.equal(status.bundleVersion, (bundle as any).contract)
  assert.deepEqual(status.missingFeatures, missing)
  assert.ok(status.title.length > 0 && status.detail.length > 0)
  assert.equal(status.action === null, level !== 'incompatible')
  for (const f of missing) assert.ok(status.detail.includes(f), f)
 })
}

test('compatibilityStatus wording: match is neutral, legacy is informative, incompatible names a concrete action', () => {
 const match = compatibilityStatus(local, local)
 assert.equal(match.title, 'Dashboard and engine are compatible')
 assert.doesNotMatch(match.detail, /\n/)
 for (const value of [undefined, null]) {
  const legacy = compatibilityStatus(local, value)
  assert.match(legacy.detail, /does not report its version/)
  assert.doesNotMatch(legacy.title + legacy.detail, /relay|warning|error|incompatible|invalid|fail/i)
 }
 const unreadable = compatibilityStatus(local, {...local, contract: '1'})
 assert.match(unreadable.detail, /could not be read/)
 assert.doesNotMatch(unreadable.title + unreadable.detail, /relay|warning|incompatible|C:|AIProjects/i)
 const newer = compatibilityStatus(local, {...local, contract: CONTRACT_VERSION + 1})
 assert.match(newer.title, /dashboard is older/)
 assert.equal(newer.action, 'Reload this page to get the current dashboard.')
 const outdated = compatibilityStatus(ahead, local)
 assert.match(outdated.title, /engine is older/)
 assert.equal(outdated.action, 'Update the engine on This PC.')
 const other = compatibilityStatus(local, {...local, app: 'other-app'})
 assert.deepEqual([other.level, other.action], ['incompatible', 'Update the engine on This PC.'])
 // An unusable bundle argument falls back to this build's descriptor instead of throwing.
 assert.equal(compatibilityStatus(undefined, local).level, 'match')
 assert.equal(compatibilityStatus(hostile, throwing).level, 'legacy')
})

test('compatibilityStatus lists unknown models and efforts verbatim and never substitutes them', () => {
 const engine = {...local, models: [...local.models, 'gpt-9-mystery', 'claude-fable-x', 'claude-fablex-5'], efforts: [...local.efforts, 'turbo']}
 const status = compatibilityStatus(local, engine)
 assert.equal(status.level, 'match')
 assert.deepEqual(status.unknownModels, ['gpt-9-mystery', 'claude-fable-x', 'claude-fablex-5'])
 assert.deepEqual(status.unknownEfforts, ['turbo'])
 for (const m of MODELS) assert.ok(!status.unknownModels.includes(m), m)
 // The engine's own list is untouched: nothing is dropped, hidden or replaced.
 assert.deepEqual(engine.models, [...local.models, 'gpt-9-mystery', 'claude-fable-x', 'claude-fablex-5'])
})

test('every model id the existing code accepts, including the Fable ids, matches with no unknowns', () => {
 // CODEX_MODEL mirrors the slug filter in core.ts models(); the first test checks that through a real call.
 const ids = [
  ...new Set([
   ...MODELS,
   ...mixedModels,
   ...claudeModels().map(m => m.name),
   'claude-fable-5-2',
   'claude-fable-20261101',
   'claude-opus-5-5',
   'claude-sonnet-5-5',
   'gpt-6.3-astra',
   'gpt-6.4-sol',
   'gpt-7-luna',
   'gpt-6.3-terra'
  ])
 ]
 const status = compatibilityStatus(local, {...local, models: ids})
 assert.deepEqual([status.level, status.unknownModels, status.unknownEfforts, status.missingFeatures], ['match', [], [], []])
 const engine = describeEngine([{name: 'gpt-6.3-astra', levels: [...EFFORTS]}, ...claudeModels()])
 assert.deepEqual(engine.models, mixedModels)
 assert.deepEqual(engine.efforts, [...EFFORTS])
 assert.deepEqual(compatibilityStatus(describeLocal(), engine).level, 'match')
 assert.deepEqual(compatibilityStatus(describeLocal(), engine).unknownModels, [])
})

test('compatibilityStatus output stays bounded', () => {
 const engine = {
  ...local,
  models: Array.from({length: 64}, (_, i) => 'unknown-model-' + 'x'.repeat(30) + i),
  efforts: Array.from({length: 40}, (_, i) => 'e' + i),
  features: []
 }
 assert.equal(validateDescriptor(engine).ok, true)
 const status = compatibilityStatus(local, engine)
 assert.equal(status.level, 'degraded')
 assert.equal(status.unknownModels.length, 16)
 assert.equal(status.unknownEfforts.length, 16)
 assert.ok(status.missingFeatures.length <= 16)
 assert.ok(status.detail.length <= 480)
 assert.ok(JSON.stringify(status).length < 4096)
})

// Contract 2 added the 3.8 delivery features. Contract 3 is Nexus 3.9: each of its releases appends the names of the
// features it ships and the number stays 3 for all of them. A contract 2 peer is a 3.8 build, a contract 1 peer a 3.7 build.
const deliveryFeatures = ['deliverySettings', 'stageTiming', 'parallelReview', 'batchIntegration', 'adaptiveEffort', 'dependencyReuse', 'boundedResume']
const contract1 = {...local, contract: 1, features: featuresAt(1)}
const contract2 = {...local, contract: 2, features: featuresAt(2)}

test('the contract version is 3 and contract 2 still names exactly the delivery features', () => {
 assert.equal(CONTRACT_VERSION, 3)
 assert.deepEqual(featuresAt(2), [...featuresAt(1), ...deliveryFeatures])
 for (const f of deliveryFeatures) assert.equal(featuresAt(1).includes(f), false, f)
 assert.deepEqual(featuresAt(3).slice(0, featuresAt(2).length), featuresAt(2))
 assert.equal(new Set(featuresAt(3)).size, featuresAt(3).length)
})

test('a contract-2 peer stays compatible and reports every 3.9 key as unsupported', () => {
 const keys = featuresAt(3).filter(f => !featuresAt(2).includes(f))
 const status = peerStatus(contract2)
 assert.deepEqual([status.ok, status.level, status.legacy, status.peerContract], [true, 'degraded', false, 2])
 assert.deepEqual(status.missingFeatures, keys)
 for (const f of [...featuresAt(2), 'localSync', 'tasks', 'chat', 'publishing']) assert.equal(supports(status, f), true, f)
 for (const f of keys) assert.equal(supports(status, f), false, f)
})

test('the chat style is announced from contract 3 on', () => {
 assert.equal(featuresAt(3).includes('chatStyle'), true)
 assert.equal(featuresAt(2).includes('chatStyle'), false)
})

test('scheduled jobs are announced from contract 3 on', () => {
 assert.equal(featuresAt(3).includes('jobs'), true)
 assert.equal(featuresAt(2).includes('jobs'), false)
})

test('trying several models is announced from contract 3 on', () => {
 assert.equal(featuresAt(3).includes('contest'), true)
 assert.equal(featuresAt(2).includes('contest'), false)
})

test('an engine without a version report is offered only what every engine has', () => {
 const local = describeLocal()
 for (const report of [undefined, 'unreadable']) {
  const status = compatibilityStatus(local, report)
  assert.equal(status.level, 'legacy')
  assert.equal(supports(status, 'chat'), true)
  for (const f of ['chatStyle', 'jobs', 'deliverySettings']) assert.equal(supports(status, f), false, f)
 }
 const current = compatibilityStatus(local, local)
 assert.equal(supports(current, 'jobs'), true)
 assert.equal(supports(current, 'chatStyle'), true)
})

test('a contract 1 peer is two versions behind and supports nothing any more', () => {
 const status = peerStatus(contract1)
 assert.deepEqual([status.ok, status.level, status.legacy, status.peerContract], [false, 'incompatible', false, 1])
 assert.match(status.reasons[0], /more than one version older/)
 for (const f of featuresAt(1)) assert.equal(supports(status, f), false, f)
})

test('a contract 2 bundle reports itself as older than this engine and advises a reload', () => {
 const status = compatibilityStatus(contract2, describeEngine([{name: 'gpt-6.3-astra', levels: [...EFFORTS]}, ...claudeModels()]))
 assert.deepEqual([status.level, status.bundleVersion, status.engineVersion], ['incompatible', 2, 3])
 assert.equal(status.title, 'This dashboard is older than the engine')
 assert.equal(status.action, 'Reload this page to get the current dashboard.')
})

// The website's relay opens its connection with a bare hello, so this PC rates it as a legacy peer and supports()
// refuses it every feature above the legacy contract. An operation mapped to a newer name would never work on the
// live site. Newer names are checked by the dashboard against the engine's own descriptor instead.
test('no remote operation requires a feature that the live relay does not report', async () => {
 const source = (file: string) => fs.readFileSync(new URL(file, import.meta.url), 'utf8')
 const relay = handshake({op: 'hello'}).status
 assert.deepEqual([relay.legacy, relay.level], [true, 'degraded'])
 // The feature table of the Remote bridge is private, so its entries are read from source independent of whitespace and quote style.
 const table = /\bopFeatures\s*=\s*new Map\(\s*Object\.entries\(\s*\{([^}]*)\}/.exec(source('../integrations/remote/remote-bridge.mjs'))?.[1]
 assert.ok(table, 'remote-bridge.mjs defines opFeatures')
 const operations = [...table.matchAll(/(\w+)\s*:\s*(['"])(\w+)\2/g)].map(m => ({op: m[1], feature: m[3]}))
 for (const op of ['add', 'deploy', 'queue', 'pause', 'resumeQueue', 'stop', 'chat', 'verification', 'publishing', 'importGitHub'])
  assert.ok(
   operations.some(entry => entry.op === op),
   op
  )
 // A store without a workspace answers the contract check first. Whatever happens after it is no contract refusal.
 const refused = async (op: string, peer: typeof relay) => (await remoteRequest({}, undefined, {op}, peer).catch(() => null))?.error === 'unsupported'
 for (const {op, feature} of operations) {
  assert.ok(featuresAt(LEGACY_CONTRACT).includes(feature), op + ' needs ' + feature + ', which the live relay does not report')
  assert.equal(await refused(op, relay), false, op)
  assert.equal(await refused(op, peerStatus(contract2)), false, op)
  assert.equal(await refused(op, peerStatus({...local, contract: CONTRACT_VERSION + 1})), true, op)
 }
 // Local sync takes its write mode from this one check, so a pair installed by a 3.8 build keeps fast-forwarding.
 const checks = [...source('../sync.ts').matchAll(/\bsupports\(\s*\w+\s*,\s*(['"])(\w+)\1/g)].map(m => m[2])
 assert.deepEqual(checks, ['localSync'])
 assert.equal(supports(peerStatus(contract2), 'localSync'), true)
})

test('a control of a 3.9 release shows only when the engine itself reports its feature', () => {
 const offers = (engine: unknown) => supports(compatibilityStatus(local, engine), 'remoteReview')
 assert.equal(offers(local), true)
 // Two engines of different 3.9 releases share contract 3 and differ only in their lists.
 assert.equal(offers({...local, features: local.features.filter(f => f !== 'remoteReview')}), false)
 for (const unread of [contract2, undefined, null, 'x', {}, {features: ['remoteReview']}, hostile]) assert.equal(offers(unread), false)
})

test('describeEngine keeps the offered ids in order and leaves out anything that is not an id', () => {
 const choices = [
  {name: 'gpt-6.4-sol', levels: ['low', 'high']},
  {name: 'claude-opus', levels: ['low', 'max']},
  {name: 'C:\\Users\\owner', levels: ['low']},
  {name: 'Owner@example.com', levels: ['../secret']},
  null,
  'text',
  {levels: ['ultra']}
 ]
 const d = describeEngine(choices)
 assert.deepEqual(validateDescriptor(d), {ok: true, descriptor: d})
 assert.deepEqual(Object.keys(d), ['contract', 'app', 'models', 'efforts', 'features'])
 assert.deepEqual([d.contract, d.app, d.features], [CONTRACT_VERSION, 'nexus', [...FEATURES]])
 assert.deepEqual(d.models, ['gpt-6.4-sol', 'claude-opus'])
 assert.deepEqual(d.efforts, ['low', 'high', 'max', 'ultra'])
 assert.doesNotMatch(JSON.stringify(d), /[\\/@]|Users|owner|secret/)
 for (const bad of [undefined, null, 'x', {}, hostile, [throwing]]) assert.equal(validateDescriptor(describeEngine(bad)).ok, true)
 const huge = describeEngine(Array.from({length: 100}, (_, i) => ({name: 'm'.repeat(60) + i, levels: ['low']})))
 assert.equal(validateDescriptor(huge).ok, true)
})
