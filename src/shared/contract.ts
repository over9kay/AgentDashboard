// Shared capability contract for This PC, Remote peers and local sync hooks.
// Pure data and functions only: no Node or browser APIs, so servers and the UI bundle can import it.
// A descriptor names versions, model ids, effort levels and features. It never carries paths,
// project names, account data or secrets, and validation rejects anything that could hold them.

export const CONTRACT_VERSION = 3
// Peers that predate capability descriptors send none. Policy: such a peer is always a degraded
// legacy peer that supports exactly the contract 0 features, whatever CONTRACT_VERSION becomes.
// The one-version window applies only to peers that send a descriptor.
export const LEGACY_CONTRACT = 0
export const APP = 'nexus'

// Canonical routing ids. MODELS equals core.ts mixedModels (the fixed Codex default plus the
// Claude families in claude.ts). EFFORTS equals the levels core.ts models() accepts and client.tsx labels.
export const MODELS: readonly string[] = Object.freeze(['gpt-6.3-astra', 'claude-sonnet', 'claude-opus', 'claude-fable'])
export const EFFORTS: readonly string[] = Object.freeze(['low', 'medium', 'high', 'xhigh', 'max', 'ultra'])

// Features introduced by each contract version. Index = version.
const FEATURE_HISTORY: readonly (readonly string[])[] = Object.freeze([
 // 0: everything a legacy peer already supports.
 Object.freeze([
  'state',
  'dashboard',
  'tasks',
  'chat',
  'modelRouting',
  'verification',
  'publishing',
  'workspace',
  'importGitHub',
  'nexusMcp',
  'desktopProof',
  'localSync'
 ]),
 // 1: capability descriptors and version checks.
 Object.freeze(['capabilityContract']),
 // 2: the 3.8 delivery features. No existing operation requires one of them.
 Object.freeze(['deliverySettings', 'stageTiming', 'parallelReview', 'batchIntegration', 'adaptiveEffort', 'dependencyReuse', 'boundedResume']),
 // 3: Nexus 3.9. Its five releases share this number. The task that ships a feature appends the feature's name, so a
 // dashboard and an engine from different 3.9 releases can tell what is missing. The dashboard checks these names in
 // the engine's descriptor before it shows a control. No remote operation may require one: see opFeatures in remote-bridge.mjs.
 Object.freeze(['remoteReview', 'remoteApprovals', 'jobs'])
])
export function featuresAt(version: number): string[] {
 return FEATURE_HISTORY.slice(0, Math.max(0, version) + 1).flat()
}
export const FEATURES: readonly string[] = Object.freeze(featuresAt(CONTRACT_VERSION))

export type Descriptor = {contract: number; app: string; models: string[]; efforts: string[]; features: string[]}
export type Level = 'match' | 'degraded' | 'incompatible'
export type Compatibility = {ok: boolean; level: Level; reasons: string[]; missingFeatures: string[]}
export type PeerStatus = Compatibility & {legacy: boolean; peerContract: number | null}
export type Validation = {ok: true; descriptor: Descriptor} | {ok: false; reason: string}

export function describeLocal(): Descriptor {
 return {contract: CONTRACT_VERSION, app: APP, models: [...MODELS], efforts: [...EFFORTS], features: [...FEATURES]}
}

const KEYS = ['contract', 'app', 'models', 'efforts', 'features']
const MAX_CHARS = 4096,
 MAX_ITEMS = 64,
 MAX_TEXT = 64,
 MAX_CONTRACT = 1000000
// Lower-case ids and camelCase feature names leave no room for separators, drive letters or spaces.
const ID = /^[a-z0-9][a-z0-9.-]*$/
const FEATURE = /^[a-zA-Z][a-zA-Z0-9]*$/
const APP_ID = /^[a-z][a-z0-9-]{0,31}$/

function fail(reason: string): Validation {
 return {ok: false, reason}
}
function list(value: unknown, pattern: RegExp): string[] | string {
 if (!Array.isArray(value)) return 'is not a list'
 if (value.length > MAX_ITEMS) return 'is too large'
 const out: string[] = []
 for (let i = 0; i < value.length; i++) {
  const item = value[i]
  if (typeof item !== 'string') return 'contains a non-text entry'
  if (item.length > MAX_TEXT) return 'contains an oversized entry'
  if (!pattern.test(item)) return 'contains an invalid entry'
  if (out.includes(item)) return 'contains a duplicate entry'
  out.push(item)
 }
 return out
}

// Returns a normalized copy or a reason. Never throws, even for hostile objects.
export function validateDescriptor(value: unknown): Validation {
 try {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return fail('Descriptor is not an object')
  const proto = Object.getPrototypeOf(value)
  if (proto !== Object.prototype && proto !== null) return fail('Descriptor is not a plain object')
  const keys = Object.keys(value)
  if (keys.length > KEYS.length * 4) return fail('Descriptor is too large')
  if (keys.length !== KEYS.length || !KEYS.every(k => keys.includes(k))) return fail('Descriptor has missing or unexpected fields')
  const v = value as Record<string, unknown>
  const contract = v.contract
  if (typeof contract !== 'number' || !Number.isSafeInteger(contract) || contract < 0 || contract > MAX_CONTRACT) return fail('Contract version is invalid')
  if (typeof v.app !== 'string' || !APP_ID.test(v.app)) return fail('Application id is invalid')
  const models = list(v.models, ID),
   efforts = list(v.efforts, ID),
   features = list(v.features, FEATURE)
  if (typeof models === 'string') return fail('Model list ' + models)
  if (typeof efforts === 'string') return fail('Effort list ' + efforts)
  if (typeof features === 'string') return fail('Feature list ' + features)
  const descriptor = {contract, app: v.app, models, efforts, features}
  if (JSON.stringify(descriptor).length > MAX_CHARS) return fail('Descriptor is too large')
  return {ok: true, descriptor}
 } catch {
  return fail('Descriptor is unreadable')
 }
}

// Compares this side with a peer. A missing peer descriptor (undefined or null) is a legacy peer,
// which is degraded at every contract version. Unknown models and efforts are reported by name and
// never mapped to another model.
export function compatible(local: unknown, remote: unknown): Compatibility {
 const incompatible = (reasons: string[], missingFeatures: string[] = []): Compatibility => ({ok: false, level: 'incompatible', reasons, missingFeatures})
 const mine = validateDescriptor(local)
 if (mine.ok === false) return incompatible(['This side has an invalid capability descriptor: ' + mine.reason + '.'])
 const l = mine.descriptor
 const reasons: string[] = []
 if (remote === undefined || remote === null) {
  const legacy = featuresAt(LEGACY_CONTRACT)
  const missingFeatures = l.features.filter(f => !legacy.includes(f))
  reasons.push('The peer sent no capability descriptor and is treated as a legacy peer.')
  if (missingFeatures.length) reasons.push('The peer does not support: ' + missingFeatures.join(', ') + '.')
  return {ok: true, level: 'degraded', reasons, missingFeatures}
 }
 const theirs = validateDescriptor(remote)
 if (theirs.ok === false) return incompatible(['The peer sent an invalid capability descriptor: ' + theirs.reason + '.'])
 const r = theirs.descriptor
 if (r.app !== l.app) return incompatible(['The peer is ' + r.app + ', not ' + l.app + '.'])
 for (const m of r.models) if (!l.models.includes(m)) reasons.push('Unknown model ' + m + ' is not supported here and is never replaced by another model.')
 for (const e of r.efforts) if (!l.efforts.includes(e)) reasons.push('Unknown effort ' + e + ' is not supported here and is never replaced by another effort.')
 const missingFeatures = l.features.filter(f => !r.features.includes(f))
 if (missingFeatures.length) reasons.push('The peer does not support: ' + missingFeatures.join(', ') + '.')
 if (r.contract === l.contract) return {ok: true, level: 'match', reasons, missingFeatures}
 if (r.contract === l.contract - 1) {
  reasons.unshift('The peer uses contract ' + r.contract + '; this side uses ' + l.contract + '.')
  return {ok: true, level: 'degraded', reasons, missingFeatures}
 }
 reasons.unshift(
  r.contract > l.contract
   ? 'The peer uses newer contract ' + r.contract + '; this side supports only ' + l.contract + '.'
   : 'The peer uses contract ' + r.contract + ', more than one version older than ' + l.contract + '.'
 )
 return incompatible(reasons, missingFeatures)
}

// Small status object for the UI, evaluated against this build's descriptor.
export function peerStatus(remote: unknown): PeerStatus {
 const legacy = remote === undefined || remote === null
 const parsed = legacy ? undefined : validateDescriptor(remote)
 const peerContract = legacy ? LEGACY_CONTRACT : parsed?.ok === true ? parsed.descriptor.contract : null
 return {...compatible(describeLocal(), remote), legacy, peerContract}
}

// Whether a peer can take part in a feature. An incompatible peer supports none. An engine whose version the dashboard
// could not read lists nothing as missing, so it counts for the features of contract 0 alone.
export function supports(status: Pick<Compatibility | CompatibilityStatus, 'level' | 'missingFeatures'>, feature: string) {
 if (status.level === 'legacy') return featuresAt(LEGACY_CONTRACT).includes(feature)
 return status.level !== 'incompatible' && !status.missingFeatures.includes(feature)
}

// Whether the engine itself reports a feature. The dashboard shows a control of a newer release only then. A missing or
// unreadable report offers none, so an older engine never receives a request it does not know.
export function engineOffers(engine: unknown, feature: string): boolean {
 const parsed = validateDescriptor(engine)
 return parsed.ok && parsed.descriptor.features.includes(feature)
}

// The engine's own descriptor, built from the model choices it actually offers at runtime
// ({name,levels}[] as core.ts models() returns them, or the redacted list Remote receives).
// Entries that cannot appear in a descriptor are left out, never renamed. Output is always valid.
export function describeEngine(choices: unknown): Descriptor {
 const models: string[] = [],
  efforts: string[] = []
 const add = (out: string[], value: unknown) => {
  if (typeof value === 'string' && value.length <= MAX_TEXT && ID.test(value) && !out.includes(value) && out.length < MAX_ITEMS) out.push(value)
 }
 try {
  for (const choice of Array.isArray(choices) ? choices.slice(0, MAX_ITEMS) : []) {
   if (!choice || typeof choice !== 'object') continue
   add(models, choice.name)
   if (Array.isArray(choice.levels)) for (const level of choice.levels.slice(0, MAX_ITEMS)) add(efforts, level)
  }
 } catch {
  /* A hostile entry ends the list; what was read so far stays. */
 }
 const descriptor = {contract: CONTRACT_VERSION, app: APP, models, efforts, features: [...FEATURES]}
 while (JSON.stringify(descriptor).length > MAX_CHARS && models.length) models.pop()
 return descriptor
}

// Model ids this bundle can name besides its canonical list: Codex slugs core.ts models() accepts
// from the Codex cache, and numeric snapshots of a known Claude family (claude.ts reportedModel).
// Only used to report unknown ids. Nothing is routed, hidden, disabled or replaced by it.
export const CODEX_MODEL = /^gpt-[\d.]+-(astra|sol|luna|terra)$/
function knownModel(id: string, models: string[]) {
 return (
  models.includes(id) ||
  CODEX_MODEL.test(id) ||
  models.some(m => m.startsWith('claude-') && id.startsWith(m + '-') && /^[0-9]+(?:-[0-9]+)*$/.test(id.slice(m.length + 1)))
 )
}

export type StatusLevel = 'match' | 'degraded' | 'legacy' | 'incompatible'
export type CompatibilityStatus = {
 level: StatusLevel
 bundleVersion: number
 engineVersion: number | null
 title: string
 detail: string
 action: string | null
 missingFeatures: string[]
 unknownModels: string[]
 unknownEfforts: string[]
}
const MAX_LISTED = 16,
 MAX_DETAIL = 480
const named = (items: string[]) => items.slice(0, MAX_LISTED).join(', ') + (items.length > MAX_LISTED ? ' and ' + (items.length - MAX_LISTED) + ' more' : '')

// The browser's view of the engine. bundle is the running bundle's descriptor (describeLocal());
// engine is the untrusted value from the payload. A missing or unreadable report is 'legacy' and
// leaves everything usable. Never throws; lists hold at most 16 entries and detail 480 characters.
export function compatibilityStatus(bundle: unknown, engine: unknown): CompatibilityStatus {
 const own = validateDescriptor(bundle)
 const mine = own.ok === true ? own.descriptor : describeLocal()
 const result = (level: StatusLevel, title: string, detail: string, extra: Partial<CompatibilityStatus> = {}): CompatibilityStatus => ({
  level,
  bundleVersion: mine.contract,
  engineVersion: null,
  title,
  detail: detail.slice(0, MAX_DETAIL),
  action: null,
  missingFeatures: [],
  unknownModels: [],
  unknownEfforts: [],
  ...extra
 })
 const unread = () => result('legacy', 'Engine version not reported', "The engine's version report could not be read. Everything works as before.")
 try {
  if (engine === undefined || engine === null)
   return result('legacy', 'Engine version not reported', 'The engine on This PC does not report its version. Everything works as before.')
  const parsed = validateDescriptor(engine)
  if (parsed.ok === false) return unread()
  const theirs = parsed.descriptor
  const check = compatible(mine, theirs)
  const extra = {
   engineVersion: theirs.contract,
   missingFeatures: check.missingFeatures.slice(0, MAX_LISTED),
   unknownModels: theirs.models.filter(m => !knownModel(m, mine.models)).slice(0, MAX_LISTED),
   unknownEfforts: theirs.efforts.filter(e => !mine.efforts.includes(e)).slice(0, MAX_LISTED)
  }
  if (check.level === 'incompatible') {
   if (theirs.app !== mine.app)
    return result('incompatible', 'Engine not recognized', 'The engine on This PC reports itself as ' + theirs.app + ', not ' + mine.app + '.', {
     ...extra,
     action: 'Update the engine on This PC.'
    })
   const newer = theirs.contract > mine.contract
   return newer
    ? result(
       'incompatible',
       'This dashboard is older than the engine',
       'The engine on This PC uses contract ' + theirs.contract + '; this dashboard supports only contract ' + mine.contract + '.',
       {...extra, action: 'Reload this page to get the current dashboard.'}
      )
    : result(
       'incompatible',
       'The engine is older than this dashboard',
       'The engine on This PC uses contract ' + theirs.contract + '; this dashboard needs contract ' + Math.max(0, mine.contract - 1) + ' or later.',
       {...extra, action: 'Update the engine on This PC.'}
      )
  }
  if (check.level === 'degraded' || check.missingFeatures.length) {
   const version =
    theirs.contract === mine.contract ? '' : 'The engine on This PC uses contract ' + theirs.contract + '; this dashboard uses ' + mine.contract + '. '
   const missing = check.missingFeatures.length ? 'Not available: ' + named(check.missingFeatures) + '.' : 'Everything else works as before.'
   return result('degraded', 'Some features are not available', version + missing, extra)
  }
  return result('match', 'Dashboard and engine are compatible', 'Both use contract ' + mine.contract + '.', extra)
 } catch {
  return unread()
 }
}
