// Adaptive effort routing and change sensitivity for Nexus 3.8, shared by the engine and the settings panel.
// Pure data and functions only: no Node or browser APIs and no feature imports. Unused until the engine wiring lands.
// The model is never changed here. An effort can only be raised: a floor may raise any choice, nothing lowers an
// explicit choice, and a floor or explicit choice the model cannot meet blocks the run instead of downgrading it.
// Only models that already belong to one of the project's own teams are ever reviewer candidates.

import {DELIVERY_DEFAULTS, SENSITIVE_AREAS, effortRank, maxEffort, readRoute} from './delivery.ts'
import type {RouteRecord} from './delivery.ts'

export type RouteRule = RouteRecord['rule']
export type RouteSource = RouteRecord['source']
export type SensitiveArea = NonNullable<RouteRecord['sensitive']>[number]
export type Mismatch = NonNullable<RouteRecord['mismatch']>
export type TableRule = Exclude<RouteRule, 'batch-review'>
export type EffortTable = Readonly<Record<TableRule, string>>

/** The adaptive table the settings panel suggests: the same frozen values as DELIVERY_DEFAULTS.effort.table. */
export const DEFAULT_TABLE: EffortTable = DELIVERY_DEFAULTS.effort.table

// Sensitivity

type AreaRule = {
 area: SensitiveArea
 words: readonly string[]
 stems: readonly string[]
 folders: readonly string[]
 files: readonly string[]
 /** Extra whole words for task text only, such as related forms the path words do not cover. */
 texts: readonly string[]
}

// In SENSITIVE_AREAS order. words and stems match inside any path segment; in text they match whole words only.
// texts deliberately widen text matching to closely related words ('approving', 'deployment', 'authentication'),
// because missing a sensitive task lowers its effort while a false match only raises it.
const AREA_RULES: readonly AreaRule[] = [
 {area: 'permissions', words: ['permission', 'approval', 'policy'], stems: [], folders: [], files: [], texts: ['approve']},
 {area: 'sandbox', words: ['sandbox'], stems: [], folders: ['providers'], files: [], texts: []},
 {
  area: 'credentials',
  words: ['credential', 'secret', 'token', 'oauth', 'auth', 'pair', '.env', 'dpapi'],
  stems: [],
  folders: [],
  files: [],
  texts: ['authenticate', 'authentication', 'authorize', 'authorization']
 },
 {
  area: 'data-recovery',
  words: ['backup', 'restore', 'recover', 'sqlite'],
  stems: ['migrat'],
  folders: [],
  files: ['store.ts'],
  texts: ['recovery', 'restoration']
 },
 {area: 'git-advancement', words: ['git2', 'merge', 'worktree'], stems: ['integrat'], folders: ['git'], files: ['control.ts'], texts: []},
 {area: 'publication', words: ['publish', 'deploy', 'release', 'wrangler'], stems: [], folders: [], files: [], texts: ['deployment', 'publication']}
]

// The inflected forms of one whole word. A final 'e' is dropped before -ed and -ing ('merged', 'releasing', 'approving'),
// a consonant before a final 'y' takes -ies ('policies', 'recoveries'), and other words take -s, -es, -ed or -ing
// ('tokens', 'sandboxes', 'deployed', 'publishing').
function forms(word: string): string {
 const escaped = word.replaceAll('.', '\\.')
 if (word.endsWith('e')) return `${escaped.slice(0, -1)}(?:e|es|ed|ing)`
 if (/[^aeiou]y$/.test(word)) return `${escaped.slice(0, -1)}(?:y|ies)`
 return `${escaped}(?:s|es|ed|ing)?`
}

// A stem completes to any word ('migration', 'integrate'). Letters or digits on either side do not count,
// so 'author', 'repair', 'emerging' and 'policyholder' never match.
function textPattern(rule: AreaRule): RegExp {
 const words = [...rule.words, ...rule.texts].map(forms)
 const stems = rule.stems.map(stem => `${stem}[a-z]*`)
 return new RegExp(`(?<![a-z0-9])(?:${[...words, ...stems].join('|')})(?![a-z0-9])`, 'i')
}

const TEXT_RULES = AREA_RULES.map(rule => ({area: rule.area, pattern: textPattern(rule)}))

/** Lower case, '/' separators, no empty or '.' segments and no leading or trailing slash. */
function normalise(path: unknown): string {
 if (typeof path !== 'string') return ''
 return path
  .trim()
  .replaceAll('\\', '/')
  .toLowerCase()
  .split('/')
  .filter(part => part !== '' && part !== '.')
  .join('/')
}

// The last segment is a file name when it has a dot. Without one it may be a declared folder, such as the scope 'engine/git'.
function pathMatches(rule: AreaRule, path: string): boolean {
 const parts = path.split('/')
 const name = parts.at(-1) ?? ''
 const folders = name.includes('.') ? parts.slice(0, -1) : parts
 const words = [...rule.words, ...rule.stems]
 if (parts.some(part => words.some(word => part.includes(word)))) return true
 if (folders.some(part => rule.folders.includes(part))) return true
 return rule.files.includes(name)
}

function within(path: string, entry: string): boolean {
 return entry !== '' && (path === entry || path.startsWith(`${entry}/`))
}

export type SensitivityInput = {paths: readonly string[]; text?: string; flagged?: boolean; configured?: readonly string[]}

/**
 * The sensitive areas a change touches, in SENSITIVE_AREAS order without duplicates.
 * paths are project-relative changed files or declared scope entries, text is the task title and instructions,
 * flagged is an explicit task flag and configured is the project's sensitivePaths list.
 */
export function sensitiveAreas(input: SensitivityInput): SensitiveArea[] {
 const found = new Set<SensitiveArea>()
 const configured = (input.configured ?? []).map(normalise).filter(entry => entry !== '')
 for (const path of input.paths.map(normalise)) {
  if (path === '') continue
  for (const rule of AREA_RULES) if (pathMatches(rule, path)) found.add(rule.area)
  if (configured.some(entry => within(path, entry))) found.add('configured')
 }
 if (typeof input.text === 'string' && input.text !== '') {
  for (const rule of TEXT_RULES) if (rule.pattern.test(input.text)) found.add(rule.area)
 }
 if (input.flagged === true && found.size === 0) found.add('configured')
 return SENSITIVE_AREAS.filter(area => found.has(area))
}

// Rules

export type RuleInput = {role: string; profile: string; review: boolean; batch: boolean; sensitive: boolean}

/** The ROUTE_RULES id for a run. A non-review run of a Reviewer-role profile is that profile working on its own task. */
export function ruleFor({role, profile, review, batch, sensitive}: RuleInput): RouteRule {
 if (review) return batch ? 'batch-review' : sensitive ? 'sensitive-review' : 'routine-review'
 if (profile === 'Architect' || role === 'Coordinator') return 'architecture'
 if (role === 'Reviewer') return 'qa'
 return 'implementation'
}

// Routing

export type Route = {model: string; effort: string}
export type SourcedRoute = Route & {source: RouteSource}
export type RouteInput = {
 enabled: boolean
 rule: RouteRule
 table: EffortTable
 explicit?: Route & {source: 'pin' | 'task'}
 team: Route
 floor?: string
 /** The efforts the chosen model offers. */
 levels: readonly string[]
 /** Matched areas to keep on the record for describeRoute. */
 sensitive?: readonly SensitiveArea[]
}
export type RouteResult = {model: string; effort: string; record: RouteRecord; blocked?: string}

// A batch review takes the sensitive-review value when a floor applies and the routine-review value otherwise.
function tableEffort(table: EffortTable, rule: RouteRule, floored: boolean): string {
 if (rule === 'batch-review') return floored ? table['sensitive-review'] : table['routine-review']
 return table[rule]
}

function notOffered(wanted: string): string {
 const name = effortRank(wanted) >= 0 ? `${wanted} effort` : 'the requested effort'
 return `This run needs ${name}, but the chosen model does not offer it or any higher level.`
}

/**
 * The model and effort for a run and how they were chosen. The model is the explicit or team model and never changes.
 * With enabled false and no floor the result is exactly the 3.7 route: the explicit or team values, no mismatch, no block.
 */
export function routeEffort(input: RouteInput): RouteResult {
 const {enabled, rule, table, explicit, team, levels} = input
 const model = explicit ? explicit.model : team.model
 const source: RouteSource = explicit ? explicit.source : enabled ? 'adaptive' : 'team'
 const floor = input.floor === undefined || input.floor === '' ? undefined : input.floor
 const chosen = explicit ? explicit.effort : enabled ? tableEffort(table, rule, floor !== undefined) : team.effort
 const record: RouteRecord = {rule, source, effort: chosen}
 const areas = SENSITIVE_AREAS.filter(area => input.sensitive?.includes(area) === true)
 if (areas.length) record.sensitive = areas
 if (!enabled && floor === undefined) return {model, effort: chosen, record}
 if (floor !== undefined && effortRank(floor) < 0) {
  return {model, effort: chosen, record, blocked: 'This run has an effort requirement that is not a known effort level, so it cannot be routed.'}
 }
 if (floor !== undefined) record.floor = floor
 const wanted = floor === undefined ? chosen : maxEffort(chosen, floor)
 const use = (effort: string): RouteResult => {
  record.effort = effort
  return {model, effort, record}
 }
 if (levels.includes(wanted)) return use(wanted)
 const offered = levels.filter(level => effortRank(level) >= 0).toSorted((a, b) => effortRank(a) - effortRank(b))
 const above = offered.find(level => effortRank(level) > effortRank(wanted))
 if (above !== undefined) return use(above)
 // Nothing at or above the wanted effort. A floor or an explicit choice must still be met; a table value may fall back.
 const required = Math.max(floor === undefined ? -1 : effortRank(floor), explicit ? effortRank(explicit.effort) : -1)
 const highest = offered.at(-1)
 if (required >= 0 && (highest === undefined || effortRank(highest) < required)) {
  record.effort = wanted
  return {model, effort: wanted, record, blocked: notOffered(wanted)}
 }
 // A model that offers no known level at all is left to the engine's own offered-choice check.
 if (highest === undefined) return use(wanted)
 record.mismatch = {wanted, used: highest, why: 'not-offered'}
 return use(highest)
}

// Reviewers

export type ReviewerCandidate = SourcedRoute & {team: 'pinned' | 'current'}

/** The pinned team's Reviewer route, then the current team's Reviewer route when it differs. */
export function reviewerCandidates({pinned, current}: {pinned?: SourcedRoute | null; current?: SourcedRoute | null}): ReviewerCandidate[] {
 const candidates: ReviewerCandidate[] = []
 if (pinned) candidates.push({model: pinned.model, effort: pinned.effort, source: pinned.source, team: 'pinned'})
 if (current && !(pinned && pinned.model === current.model && pinned.effort === current.effort)) {
  candidates.push({model: current.model, effort: current.effort, source: current.source, team: 'current'})
 }
 return candidates
}

/** The first candidate whose model offers a level at or above the floor, as a copy, or null. An unknown floor matches nothing. */
export function chooseReviewer(
 candidates: readonly ReviewerCandidate[],
 floor: string | undefined,
 levelsOf: (model: string) => readonly string[]
): ReviewerCandidate | null {
 const need = floor === undefined || floor === '' ? 0 : effortRank(floor)
 if (need < 0) return null
 const found = candidates.find(candidate => levelsOf(candidate.model).some(level => effortRank(level) >= need))
 return found ? {...found} : null
}

/** A mismatch when a provider reported a known effort other than the requested one, else null. Unknown values are never recorded. */
export function reportedMismatch(requested: string, actual: unknown): Mismatch | null {
 if (typeof actual !== 'string' || actual === requested || effortRank(actual) < 0 || effortRank(requested) < 0) return null
 return {wanted: requested, used: actual, why: 'reported'}
}

// Description

const EFFORT_LABELS = new Map([
 ['low', 'Low'],
 ['medium', 'Medium'],
 ['high', 'High'],
 ['xhigh', 'Extra high'],
 ['max', 'Max'],
 ['ultra', 'Ultra']
])

const RULE_LABELS: Readonly<Record<RouteRule, string>> = {
 'routine-review': 'routine review',
 implementation: 'implementation',
 qa: 'QA',
 architecture: 'architecture',
 'sensitive-review': 'sensitive review',
 'batch-review': 'batch review'
}

const SOURCE_LABELS: Readonly<Record<RouteSource, string>> = {pin: 'pinned', task: 'task', adaptive: 'adaptive', team: 'team'}

const AREA_LABELS: Readonly<Record<SensitiveArea, string>> = {
 permissions: 'permissions',
 sandbox: 'sandbox',
 credentials: 'credentials',
 'data-recovery': 'data recovery',
 'git-advancement': 'Git advancement',
 publication: 'publication',
 configured: 'configured sensitive paths'
}

const SOURCE_DETAILS: Readonly<Record<Exclude<RouteSource, 'adaptive'>, string>> = {
 pin: 'Pinned model and effort',
 task: 'Model and effort set on the task',
 team: 'Team default'
}

function effortLabel(id: string): string {
 return EFFORT_LABELS.get(id) ?? 'Unknown effort'
}

function reason(route: RouteRecord): string {
 const areas = (route.sensitive ?? []).map(area => AREA_LABELS[area]).join(', ')
 if (route.floor !== undefined) {
  const floor = effortLabel(route.floor)
  return areas ? `${floor} required for a sensitive change: ${areas}` : `${floor} required for this run`
 }
 if (areas) return `Sensitive change: ${areas}`
 if (route.source === 'adaptive') return `Adaptive table value for ${RULE_LABELS[route.rule]}`
 return SOURCE_DETAILS[route.source]
}

function mismatchNote(mismatch: Mismatch): string {
 const wanted = effortLabel(mismatch.wanted)
 const used = effortLabel(mismatch.used)
 if (mismatch.why === 'reported') return `${wanted} requested, but the provider reported ${used}`
 return `${wanted} wanted, but the model does not offer it, so ${used} was used`
}

/**
 * A label and a detail sentence for a route record or a stored value. Built only from the enumerated fields after readRoute
 * validates them, so free text never appears; an unreadable value gives a fixed description.
 */
export function describeRoute(record: unknown): {label: string; detail: string} {
 const route = readRoute(record)
 if (!route) return {label: 'Unknown route', detail: 'The stored route could not be read.'}
 const label = [effortLabel(route.effort), RULE_LABELS[route.rule], SOURCE_LABELS[route.source]].join(' · ')
 const detail = route.mismatch ? `${reason(route)}. ${mismatchNote(route.mismatch)}` : reason(route)
 return {label, detail}
}
