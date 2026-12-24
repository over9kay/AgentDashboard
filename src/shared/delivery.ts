// Shared delivery vocabulary for Nexus 3.8: run stage timings, integration phases, wait reasons,
// effort routing records, install, batch and publication records and the per-project delivery settings.
// Pure data and functions only: no Node or browser APIs and no feature imports, so the engine and the UI bundle can import it.
// Readers never throw and return validated copies. A missing settings section means exact 3.7 behaviour.

import {EFFORTS} from './contract.ts'

type Entry = Record<string, unknown>

function isRecord(value: unknown): value is Entry {
 return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function oneOf<T extends string>(list: readonly T[], value: unknown): value is T {
 return list.some(item => item === value)
}

function nonNegative(value: unknown): value is number {
 return typeof value === 'number' && Number.isFinite(value) && value >= 0
}

function whole(value: unknown): value is number {
 return nonNegative(value) && Number.isInteger(value)
}

function isEffort(value: unknown): value is string {
 return typeof value === 'string' && EFFORTS.includes(value)
}

// Stage timings

export const STAGES = ['active', 'install', 'queue', 'test', 'pictures', 'review', 'publish'] as const
export type Stage = (typeof STAGES)[number]
export type StageSpan = {stage: Stage; start: number; end?: number; attempt: number}
export type RunTimings = {spans: StageSpan[]}
export const MAX_SPANS = 48

function spanMs(span: StageSpan, now: number) {
 return Math.max(0, (span.end ?? now) - span.start)
}

/** The open span (the newest span when it has no end), as a copy, or null. */
export function currentStage(timings: RunTimings): StageSpan | null {
 const last = timings.spans.at(-1)
 return last && last.end === undefined ? {...last} : null
}

/** Closes the open span at now. Returns the input unchanged when no span is open. */
export function closeStages(timings: RunTimings, now: number): RunTimings {
 const last = timings.spans.at(-1)
 if (!last || last.end !== undefined) return timings
 return {spans: [...timings.spans.slice(0, -1), {...last, end: Math.max(last.start, now)}]}
}

/** Closes the open span and opens one for stage. Keeps the newest MAX_SPANS spans and never mutates its argument. */
export function enterStage(timings: RunTimings, stage: Stage, now: number, attempt: number): RunTimings {
 const open = currentStage(timings)
 if (open && open.stage === stage && open.attempt === attempt) return timings
 const start = open ? Math.max(open.start, now) : now
 return {spans: [...closeStages(timings, start).spans, {stage, start, attempt}].slice(-MAX_SPANS)}
}

/** Milliseconds per stage, optionally for one attempt. An open span counts up to now. */
export function stageTotals(timings: RunTimings, now: number, attempt?: number): Record<Stage, number> {
 const totals: Record<Stage, number> = {active: 0, install: 0, queue: 0, test: 0, pictures: 0, review: 0, publish: 0}
 for (const span of timings.spans) if (attempt === undefined || span.attempt === attempt) totals[span.stage] += spanMs(span, now)
 return totals
}

/** Time that counts against a builder's runtime allowance: active and install spans of the attempt that started before its first queue span. */
export function runtimeMs(timings: RunTimings, now: number, attempt: number): number {
 const spans = timings.spans.filter(span => span.attempt === attempt)
 const queue = spans.find(span => span.stage === 'queue')
 let total = 0
 for (const span of spans) {
  if ((span.stage === 'active' || span.stage === 'install') && (!queue || span.start < queue.start)) total += spanMs(span, now)
 }
 return total
}

/** Milliseconds the attempt spent in queue spans. */
export function queueMs(timings: RunTimings, now: number, attempt: number): number {
 let total = 0
 for (const span of timings.spans) if (span.stage === 'queue' && span.attempt === attempt) total += spanMs(span, now)
 return total
}

function readSpan(value: unknown): StageSpan | null {
 if (!isRecord(value)) return null
 const {stage, start, end, attempt} = value
 if (!oneOf(STAGES, stage) || !nonNegative(start) || !nonNegative(attempt)) return null
 const span: StageSpan = {stage, start, attempt}
 if (end !== undefined) {
  if (!nonNegative(end) || end < start) return null
  span.end = end
 }
 return span
}

/** A validated copy of stored timings, or null. */
export function readTimings(value: unknown): RunTimings | null {
 try {
  if (!isRecord(value)) return null
  const list = value.spans
  if (!Array.isArray(list) || list.length > MAX_SPANS) return null
  const spans: StageSpan[] = []
  for (const item of list) {
   const span = readSpan(item)
   if (!span) return null
   spans.push(span)
  }
  return {spans}
 } catch {
  return null
 }
}

// Phases

export const PHASES = {
 queued: 'Waiting for integration',
 reviewSlot: 'Waiting for a review slot',
 staging: 'Preparing combined revision',
 batchTest: 'Testing combined batch',
 browserTests: 'Running browser tests',
 pictures: 'Taking pictures',
 batchReview: 'Reviewing combined batch',
 rebuilding: 'Rebuilding candidate on a new base',
 splitting: 'Splitting batch',
 publishing: 'Publishing verified merge',
 reconciling: 'Reconciling after restart'
} as const

const PHASE_GROUPS: readonly (readonly [Stage, readonly string[]])[] = [
 ['active', ['Starting', 'Creating worktree', 'Implementing', 'Planning', 'Inspecting']],
 [
  'install',
  [
   'Preparing worktree',
   'Installing npm dependencies',
   'Waiting for npm installer',
   'Waiting for a matching dependency install',
   'Retrying npm after a Windows file lock',
   'Resolving public npm dependencies',
   'Downloading missing npm packages',
   'Preparing Python dependencies',
   'Preparing test environment'
  ]
 ],
 ['queue', [PHASES.queued, PHASES.reviewSlot, PHASES.rebuilding, PHASES.splitting]],
 ['test', [PHASES.staging, 'Testing combined revision', PHASES.batchTest, PHASES.browserTests, 'Configured check passed']],
 ['pictures', [PHASES.pictures]],
 ['review', ['Independent review', PHASES.batchReview]],
 ['publish', [PHASES.publishing]]
]

const PHASE_STAGES = new Map<string, Stage>(PHASE_GROUPS.flatMap(([stage, labels]) => labels.map(label => [label, stage] as const)))

/** The stage a run phase label belongs to, or null for labels outside the delivery stages. */
export function stageOfPhase(label: unknown): Stage | null {
 if (typeof label !== 'string') return null
 const stage = PHASE_STAGES.get(label)
 if (stage) return stage
 if (label.startsWith('Running configured check')) return 'test'
 if (label.startsWith('Requesting independent review')) return 'review'
 return null
}

// Waiting

export const WAIT_REASONS = [
 'integration-queue',
 'review-slot',
 'installer',
 'backpressure',
 'scope-overlap',
 'prerequisite',
 'slots',
 'paused',
 'budget',
 'approval',
 'stale-base',
 'batch-split',
 'retry-delay'
] as const
export type RunWait = {reason: (typeof WAIT_REASONS)[number]; since: number; position?: number; of?: number}

export const WAIT_LABELS: Readonly<Record<(typeof WAIT_REASONS)[number], string>> = Object.freeze({
 'integration-queue': 'Waiting for integration',
 'review-slot': 'Waiting for a review slot',
 installer: 'Waiting for the installer',
 backpressure: 'Holding while the queue is full',
 'scope-overlap': 'Waiting for overlapping work',
 prerequisite: 'Waiting for a prerequisite',
 slots: 'Waiting for a free slot',
 paused: 'Paused',
 budget: 'Waiting for budget',
 approval: 'Waiting for approval',
 'stale-base': 'Base changed, rebuilding',
 'batch-split': 'Waiting for a batch split',
 'retry-delay': 'Waiting to retry'
})

/** A validated copy of a stored wait, or null. */
export function readWait(value: unknown): RunWait | null {
 try {
  if (!isRecord(value)) return null
  const {reason, since, position, of: total} = value
  if (!oneOf(WAIT_REASONS, reason) || !nonNegative(since)) return null
  const wait: RunWait = {reason, since}
  if (position !== undefined) {
   if (!whole(position)) return null
   wait.position = position
  }
  if (total !== undefined) {
   if (!whole(total)) return null
   wait.of = total
  }
  return wait
 } catch {
  return null
 }
}

// Routing

export const ROUTE_RULES = ['routine-review', 'implementation', 'qa', 'architecture', 'sensitive-review', 'batch-review'] as const
export const ROUTE_SOURCES = ['pin', 'task', 'adaptive', 'team'] as const
export const SENSITIVE_AREAS = ['permissions', 'sandbox', 'credentials', 'data-recovery', 'git-advancement', 'publication', 'configured'] as const
const MISMATCH_REASONS = ['not-offered', 'reported'] as const

/** How a run's effort was chosen. `sensitive` lists the matched sensitive areas; `mismatch` records an effort the peer could not honour. */
export type RouteRecord = {
 rule: (typeof ROUTE_RULES)[number]
 source: (typeof ROUTE_SOURCES)[number]
 effort: string
 floor?: string
 sensitive?: (typeof SENSITIVE_AREAS)[number][]
 mismatch?: {wanted: string; used: string; why: (typeof MISMATCH_REASONS)[number]}
}

/** A validated copy of a stored route, or null. Every field is checked against the route lists and EFFORTS. */
export function readRoute(value: unknown): RouteRecord | null {
 try {
  if (!isRecord(value)) return null
  const {rule, source, effort, floor, sensitive, mismatch} = value
  if (!oneOf(ROUTE_RULES, rule) || !oneOf(ROUTE_SOURCES, source) || !isEffort(effort)) return null
  const route: RouteRecord = {rule, source, effort}
  if (floor !== undefined) {
   if (!isEffort(floor)) return null
   route.floor = floor
  }
  if (sensitive !== undefined) {
   if (!Array.isArray(sensitive)) return null
   const areas: (typeof SENSITIVE_AREAS)[number][] = []
   for (const area of sensitive) {
    if (!oneOf(SENSITIVE_AREAS, area)) return null
    if (!areas.includes(area)) areas.push(area)
   }
   route.sensitive = areas
  }
  if (mismatch !== undefined) {
   if (!isRecord(mismatch)) return null
   const {wanted, used, why} = mismatch
   if (!isEffort(wanted) || !isEffort(used) || !oneOf(MISMATCH_REASONS, why)) return null
   route.mismatch = {wanted, used, why}
  }
  return route
 } catch {
  return null
 }
}

/** The index of an effort id in EFFORTS, or -1. */
export function effortRank(id: unknown): number {
 return typeof id === 'string' ? EFFORTS.indexOf(id) : -1
}

/** The higher-ranked of two effort ids. Ties keep a. */
export function maxEffort(a: string, b: string): string {
 return effortRank(b) > effortRank(a) ? b : a
}

// Records

const INSTALL_SOURCES = ['npm', 'store-hit', 'store-miss', 'kept', 'bypass'] as const

export type InstallMetric = {source: (typeof INSTALL_SOURCES)[number]; ms: number; waitedMs: number; retries: number; warmed: boolean}

/** A validated copy of a stored install metric, or null. */
export function readInstall(value: unknown): InstallMetric | null {
 try {
  if (!isRecord(value)) return null
  const {source, ms, waitedMs, retries, warmed} = value
  if (!oneOf(INSTALL_SOURCES, source) || !nonNegative(ms) || !nonNegative(waitedMs) || !whole(retries) || typeof warmed !== 'boolean') return null
  return {source, ms, waitedMs, retries, warmed}
 } catch {
  return null
 }
}

export type BatchRecord = {
 id: string
 base: string
 tip: string
 runs: string[]
 mode: 'each' | 'tip'
 status: 'validating' | 'advanced' | 'split' | 'rejected' | 'stale'
 created: number
 finished?: number
}

export type PublicationRecord = {
 tip: string
 base: string
 branch: string
 at: number
 push: 'pushed' | 'already' | 'skipped' | 'failed' | 'off'
 release: 'pushed' | 'already' | 'none' | 'skipped' | 'failed' | 'off'
}

/** A new list holding the newest max items after appending item. Never mutates list. */
export function appendBounded<T>(list: readonly T[] | null | undefined, item: T, max = 20): T[] {
 const limit = Number.isFinite(max) ? Math.max(0, Math.floor(max)) : 20
 if (limit === 0) return []
 return [...(list ?? []), item].slice(-limit)
}

// Settings, stored in the optional board field `delivery`

const TABLE_KEYS = ['routine-review', 'implementation', 'qa', 'architecture', 'sensitive-review'] as const
const SECTIONS = ['review', 'batch', 'schedule', 'timeouts', 'effort', 'recovery', 'cache'] as const
const MAX_PATHS = 40
const MAX_PATH_LENGTH = 200

type EffortTable = Record<(typeof TABLE_KEYS)[number], string>
type Frozen<T> = T extends readonly (infer U)[] ? readonly Frozen<U>[] : T extends object ? {readonly [K in keyof T]: Frozen<T[K]>} : T

export type DeliverySettings = {
 review?: {parallel: number}
 batch?: {enabled: boolean; max: number}
 schedule?: {unlockFirst: boolean; backpressure: number}
 timeouts?: {queueMinutes: number; reviewMinutes: number}
 effort?: {enabled: boolean; table: EffortTable; sensitivePaths: string[]}
 recovery?: {resumeInterrupted: boolean}
 cache?: {reuse: boolean}
}

function deepFreeze<T>(value: T): T {
 if (typeof value === 'object' && value !== null) {
  for (const item of Object.values(value)) deepFreeze(item)
  Object.freeze(value)
 }
 return value
}

/** Values the settings panel suggests when a section is first switched on. Frozen: copy before editing. */
export const DELIVERY_DEFAULTS: Frozen<Required<DeliverySettings>> = deepFreeze({
 review: {parallel: 3},
 batch: {enabled: true, max: 4},
 schedule: {unlockFirst: true, backpressure: 4},
 timeouts: {queueMinutes: 240, reviewMinutes: 30},
 effort: {
  enabled: true,
  table: {'routine-review': 'medium', implementation: 'high', qa: 'high', architecture: 'max', 'sensitive-review': 'max'},
  sensitivePaths: []
 },
 recovery: {resumeInterrupted: true},
 cache: {reuse: true}
})

class DeliveryError extends Error {}

function invalid(reason: string): never {
 throw new DeliveryError(reason)
}

function fields(value: unknown, name: string, keys: readonly string[]): Entry {
 if (!isRecord(value)) invalid(`${name} must be an object`)
 for (const key of Object.keys(value)) if (!keys.includes(key)) invalid(`unknown key ${name}.${key}`)
 return value
}

function integer(value: unknown, name: string, min: number, max: number): number {
 if (typeof value !== 'number' || !Number.isInteger(value) || value < min || value > max) invalid(`${name} must be a whole number from ${min} to ${max}`)
 return value
}

function flag(value: unknown, name: string): boolean {
 if (typeof value !== 'boolean') invalid(`${name} must be true or false`)
 return value
}

function effortId(value: unknown, name: string): string {
 if (!isEffort(value)) invalid(`${name} must be one of ${EFFORTS.join(', ')}`)
 return value
}

function safePath(value: unknown): value is string {
 if (typeof value !== 'string' || !value.trim() || value.length > MAX_PATH_LENGTH) return false
 if (/[*?:]/.test(value) || value.includes('..') || value.startsWith('/') || value.startsWith('\\')) return false
 for (let index = 0; index < value.length; index++) if (value.charCodeAt(index) < 32) return false
 return true
}

function readPaths(value: unknown): string[] {
 if (!Array.isArray(value)) invalid('effort.sensitivePaths must be a list')
 if (value.length > MAX_PATHS) invalid(`effort.sensitivePaths may hold at most ${MAX_PATHS} paths`)
 const paths: string[] = []
 for (const [index, path] of value.entries()) {
  if (!safePath(path)) invalid(`effort.sensitivePaths[${index}] must be a project-relative path of at most ${MAX_PATH_LENGTH} characters without *, ?, : or ..`)
  if (!paths.includes(path)) paths.push(path)
 }
 return paths
}

/** Strict settings parser. Never throws; returns a normalized deep copy or the first invalid field. */
export function parseDelivery(raw: unknown): {ok: true; settings: DeliverySettings} | {ok: false; reason: string} {
 try {
  if (!isRecord(raw)) return {ok: false, reason: 'delivery must be an object'}
  for (const key of Object.keys(raw)) if (!oneOf(SECTIONS, key)) return {ok: false, reason: `unknown key ${key}`}
  const settings: DeliverySettings = {}
  if (Object.hasOwn(raw, 'review')) {
   const review = fields(raw.review, 'review', ['parallel'])
   settings.review = {parallel: integer(review.parallel, 'review.parallel', 1, 4)}
  }
  if (Object.hasOwn(raw, 'batch')) {
   const batch = fields(raw.batch, 'batch', ['enabled', 'max'])
   settings.batch = {enabled: flag(batch.enabled, 'batch.enabled'), max: integer(batch.max, 'batch.max', 2, 8)}
  }
  if (Object.hasOwn(raw, 'schedule')) {
   const schedule = fields(raw.schedule, 'schedule', ['unlockFirst', 'backpressure'])
   settings.schedule = {
    unlockFirst: flag(schedule.unlockFirst, 'schedule.unlockFirst'),
    backpressure: integer(schedule.backpressure, 'schedule.backpressure', 0, 16)
   }
  }
  if (Object.hasOwn(raw, 'timeouts')) {
   const timeouts = fields(raw.timeouts, 'timeouts', ['queueMinutes', 'reviewMinutes'])
   settings.timeouts = {
    queueMinutes: integer(timeouts.queueMinutes, 'timeouts.queueMinutes', 1, 1440),
    reviewMinutes: integer(timeouts.reviewMinutes, 'timeouts.reviewMinutes', 1, 1440)
   }
  }
  if (Object.hasOwn(raw, 'effort')) {
   const effort = fields(raw.effort, 'effort', ['enabled', 'table', 'sensitivePaths'])
   const enabled = flag(effort.enabled, 'effort.enabled')
   const table = fields(effort.table, 'effort.table', TABLE_KEYS)
   const pick = (key: (typeof TABLE_KEYS)[number]) => effortId(table[key], `effort.table.${key}`)
   settings.effort = {
    enabled,
    table: {
     'routine-review': pick('routine-review'),
     implementation: pick('implementation'),
     qa: pick('qa'),
     architecture: pick('architecture'),
     'sensitive-review': pick('sensitive-review')
    },
    sensitivePaths: readPaths(effort.sensitivePaths)
   }
  }
  if (Object.hasOwn(raw, 'recovery')) {
   const recovery = fields(raw.recovery, 'recovery', ['resumeInterrupted'])
   settings.recovery = {resumeInterrupted: flag(recovery.resumeInterrupted, 'recovery.resumeInterrupted')}
  }
  if (Object.hasOwn(raw, 'cache')) {
   const cache = fields(raw.cache, 'cache', ['reuse'])
   settings.cache = {reuse: flag(cache.reuse, 'cache.reuse')}
  }
  return {ok: true, settings}
 } catch (error) {
  return {ok: false, reason: error instanceof DeliveryError ? error.message : 'delivery could not be read'}
 }
}

function sectionOf(raw: Entry, name: string): {value: unknown} | null {
 try {
  return Object.hasOwn(raw, name) ? {value: raw[name]} : null
 } catch {
  return null
 }
}

function deliveryOf(board: unknown): Entry | null {
 try {
  const raw = isRecord(board) ? board.delivery : undefined
  return isRecord(raw) ? raw : null
 } catch {
  return null
 }
}

/** Lenient board reader. Never throws; keeps each valid section of board.delivery and drops the rest. */
export function readDelivery(board: unknown): DeliverySettings {
 const raw = deliveryOf(board)
 if (!raw) return {}
 const settings: DeliverySettings = {}
 for (const name of SECTIONS) {
  const section = sectionOf(raw, name)
  if (!section) continue
  const parsed = parseDelivery({[name]: section.value})
  if (parsed.ok) Object.assign(settings, parsed.settings)
 }
 return settings
}
