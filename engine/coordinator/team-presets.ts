import {isDeepStrictEqual} from 'node:util'
import {line, number, profiles as defaultProfiles, requireThat} from './core.ts'

// Team presets are pure data. Default is a one-time snapshot of the original user setup,
// built-ins are derived from it deterministically and every board edits its own deep copy.
const ASTRA = 'gpt-6.3-astra',
 OPUS = 'claude-opus',
 FABLE = 'claude-fable'
const ROLES = ['Coordinator', 'Builder', 'Reviewer', 'Researcher']
const READ_ONLY = ['Reviewer', 'Researcher']
const REQUIRED = [
 ['Coordinator', 'Coordinator'],
 ['Developer', 'Builder'],
 ['Reviewer', 'Reviewer']
]
const MAX_PROFILES = 40,
 MAX_CUSTOM = 50,
 PROMPT = 10000
// server.mjs rejects request bodies over 128000 characters. The browser sends {...data,board,op}
// as JSON, so the complete wrapped request is measured. A stored preset must also fit an import
// request with any valid preset name (60 characters, at most 120 once JSON-escaped) and project
// name (80 characters without quotes or backslashes), which IMPORT_RESERVE covers.
// TeamPresets.tsx mirrors both constants and the measurement.
export const MAX_REQUEST = 128000,
 IMPORT_RESERVE = 200

type Pair = [model: string, effort: string]
type Scheme = {id: string; name: string; coordinator: Pair; worker: Pair; reviewer: Pair; mixed: boolean; focus: Record<string, string>}
const SCHEMES: Scheme[] = [
 {
  id: 'quick-fixes',
  name: 'Quick fixes',
  coordinator: [ASTRA, 'medium'],
  worker: [ASTRA, 'low'],
  reviewer: [ASTRA, 'medium'],
  mixed: false,
  focus: {
   Coordinator: 'Plan the smallest safe change. Prefer one or two steps, avoid refactors and stop once the reported problem is fixed.',
   Builder: 'Make the minimal targeted fix in the fewest files. Do not refactor or reformat unrelated code. Run the quickest relevant check.',
   Reviewer: 'Confirm the fix resolves the reported problem without side effects. Flag only concrete regressions.',
   Researcher: 'Locate the exact code path quickly and report the precise files and lines involved.'
  }
 },
 {
  id: 'feature-development',
  name: 'Feature development',
  coordinator: [ASTRA, 'ultra'],
  worker: [ASTRA, 'medium'],
  reviewer: [OPUS, 'high'],
  mixed: false,
  focus: {
   Coordinator: 'Break the feature into incremental, independently testable steps with clear interfaces, acceptance criteria and dependencies.',
   Builder: 'Implement the feature end to end following existing patterns. Add or update tests for new behavior and keep public interfaces stable.',
   Reviewer: 'Check the feature against its acceptance criteria, edge cases, error handling and test coverage. Report missing behavior.',
   Researcher: 'Identify the extension points, data flow and existing conventions the feature should follow.'
  }
 },
 {
  id: 'complex-engineering',
  name: 'Complex engineering',
  coordinator: [FABLE, 'max'],
  worker: [ASTRA, 'high'],
  reviewer: [FABLE, 'high'],
  mixed: false,
  focus: {
   Coordinator: 'Sequence prerequisite refactors before dependent work, isolate risky changes and define integration checkpoints and rollback points.',
   Builder: 'Preserve invariants and backward compatibility. Reason about concurrency, failure modes and data migrations. Verify with targeted tests.',
   Reviewer: 'Scrutinize correctness under concurrency, partial failure, migrations and boundary conditions. Require evidence for every invariant.',
   Researcher: 'Map module boundaries, invariants, hidden coupling and failure modes before changes are planned.'
  }
 },
 {
  id: 'ui-design',
  name: 'UI & design',
  coordinator: [OPUS, 'max'],
  worker: [OPUS, 'high'],
  reviewer: [ASTRA, 'high'],
  mixed: false,
  focus: {
   Coordinator: 'Plan around user flows and reusable components. Separate visual, interaction and accessibility work into reviewable steps.',
   Builder:
    'Build accessible, responsive interfaces that match the existing design system, spacing, typography and motion. Support keyboard and screen reader use.',
   Reviewer: 'Review layout across screen sizes, visual consistency, contrast, focus order, labels and loading, empty and error states.',
   Researcher: 'Inventory the existing components, styles, design tokens and interaction patterns to reuse.'
  }
 },
 {
  id: 'game-development',
  name: 'Game development',
  coordinator: [FABLE, 'max'],
  worker: [ASTRA, 'medium'],
  reviewer: [OPUS, 'high'],
  mixed: true,
  focus: {
   Coordinator: 'Plan in playable increments. Separate gameplay systems, content, rendering and input, and keep every step verifiable by automated checks.',
   Builder:
    'Keep game logic deterministic and frame-rate independent. Separate simulation from rendering and cover rules with automated tests. Never launch the game.',
   Reviewer: 'Check gameplay rules, state transitions, timing, input handling and performance hot paths using automated checks only. Never launch the game.',
   Researcher: 'Map the game loop, state management, asset pipeline and performance budgets.'
  }
 },
 {
  id: 'debugging',
  name: 'Debugging',
  coordinator: [ASTRA, 'ultra'],
  worker: [ASTRA, 'high'],
  reviewer: [FABLE, 'high'],
  mixed: false,
  focus: {
   Coordinator: 'Plan reproduce, isolate, fix and prevent steps. Require a failing check before any fix and confirm the root cause.',
   Builder: 'Reproduce the failure with a test first, fix the root cause rather than the symptom and keep the regression test.',
   Reviewer: 'Verify the root cause is addressed, the regression test fails without the fix and related code paths are not still broken.',
   Researcher: 'Trace the failure through logs, history and code paths. Report hypotheses ranked by evidence.'
  }
 },
 {
  id: 'research-planning',
  name: 'Research & planning',
  coordinator: [FABLE, 'max'],
  worker: [ASTRA, 'high'],
  reviewer: [ASTRA, 'ultra'],
  mixed: true,
  focus: {
   Coordinator: 'Gather evidence before committing to implementation. Produce options with trade-offs, decision records and a phased roadmap.',
   Builder: 'Build only small isolated prototypes or spikes that answer explicit questions, and document what they prove.',
   Reviewer: 'Challenge assumptions, verify cited evidence and identify gaps, risks and unanswered questions in the plan.',
   Researcher: 'Investigate thoroughly with concrete file references. Compare alternatives and quantify trade-offs.'
  }
 },
 {
  id: 'maximum-quality',
  name: 'Maximum quality',
  coordinator: [FABLE, 'max'],
  worker: [ASTRA, 'max'],
  reviewer: [FABLE, 'max'],
  mixed: true,
  focus: {
   Coordinator: 'Plan for correctness first: small verified steps, explicit acceptance criteria and independent review of every change.',
   Builder: 'Produce production-grade code with complete tests, clear naming, robust error handling and notes on non-obvious decisions.',
   Reviewer: 'Perform a rigorous line-by-line review for correctness, security, performance, maintainability and test completeness.',
   Researcher: 'Provide exhaustive, evidence-backed analysis including risks and edge cases.'
  }
 },
 {
  id: 'economy',
  name: 'Economy',
  coordinator: [ASTRA, 'medium'],
  worker: [ASTRA, 'low'],
  reviewer: [ASTRA, 'low'],
  mixed: false,
  focus: {
   Coordinator: 'Minimize steps and agent runs. Combine closely related small edits and skip optional work.',
   Builder: 'Make concise, focused edits. Reuse existing code, avoid exploratory work and run only the most relevant check.',
   Reviewer: 'Review efficiently and focus on correctness blockers. Skip stylistic remarks.',
   Researcher: 'Answer the specific question with minimal exploration.'
  }
 }
]
const BUILTIN_IDS = new Set(['default', ...SCHEMES.map(s => s.id)])

const text = (v: unknown) => (typeof v === 'string' ? v : '')
const isObject = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v)
function freeze(value: any) {
 if (value && typeof value === 'object') {
  for (const key of Object.keys(value)) freeze(value[key])
  Object.freeze(value)
 }
 return value
}
function snapshot(db: any) {
 const model = text(db.model) || ASTRA,
  effort = text(db.effort) || 'low'
 const list: unknown[] = Array.isArray(db.profiles) ? db.profiles : defaultProfiles()
 const lead = list.filter(isObject).find(p => p.name === 'Coordinator')
 const c = isObject(db.coordinator) ? db.coordinator : {}
 return {
  id: 'default',
  name: 'Default',
  builtin: true,
  model,
  effort,
  coordinator: {model: text(c.model) || text(lead?.model) || model, effort: text(c.effort) || text(lead?.effort) || effort, mixed: c.mixed === true},
  profiles: structuredClone(list)
 }
}
function specialize(prompt: any, s: Scheme, role: string) {
 const personal = text(prompt).trimEnd(),
  focus = s.focus[role]
 if (!focus) return personal
 const joined = (personal ? personal + '\n\n' : '') + s.name + ' focus: ' + focus
 return joined.length <= PROMPT ? joined : personal
}
function derive(base: any, s: Scheme) {
 const list = (Array.isArray(base.profiles) ? base.profiles : []).filter(isObject).map((p: Record<string, unknown>) => structuredClone(p))
 const defaults = defaultProfiles()
 for (const [name] of REQUIRED) if (!list.some((p: Record<string, unknown>) => p.name === name)) list.push(defaults.find(p => p.name === name))
 for (const p of list) {
  // Built-in schemes pin only the coordinator and Reviewer. Every other worker follows the
  // scheme default (or mixed routing), while personal prompts and restrictions stay intact.
  const [model, effort] = p.role === 'Coordinator' ? s.coordinator : p.name === 'Reviewer' ? s.reviewer : ['', '']
  Object.assign(p, {model, effort, prompt: specialize(p.prompt, s, p.role)})
 }
 return {
  id: s.id,
  name: s.name,
  builtin: true,
  model: s.worker[0],
  effort: s.worker[1],
  coordinator: {model: s.coordinator[0], effort: s.coordinator[1], mixed: s.mixed},
  profiles: list
 }
}

// Computes the repaired library without changing db. commit() stores it, so callers can
// validate a request against the library first and leave db untouched when it is rejected.
function library(db: any) {
 requireThat(isObject(db), 'Invalid settings')
 const saved: unknown[] = Array.isArray(db.presets) ? db.presets : []
 // Default is captured once. A persisted Default is never regenerated from later settings.
 const base = freeze(saved.find(p => isObject(p) && p.id === 'default') || snapshot(db))
 const builtins = SCHEMES.map(s => {
  const fresh = derive(base, s),
   old = saved.find(p => isObject(p) && p.id === s.id)
  return freeze(old && isDeepStrictEqual(old, fresh) ? old : fresh)
 })
 const ids = new Set<string>(),
  custom: any[] = []
 for (const p of saved) {
  if (!isObject(p) || typeof p.id !== 'string' || !p.id || BUILTIN_IDS.has(p.id) || ids.has(p.id)) continue
  ids.add(p.id)
  custom.push(p)
 }
 const list = [base, ...builtins, ...custom]
 const commit = () => {
  for (const p of custom) if (p.builtin !== false) p.builtin = false
  if (!(Array.isArray(db.presets) && db.presets.length === list.length && list.every((p, i) => db.presets[i] === p))) db.presets = list
  return db.presets as any[]
 }
 return {list, commit}
}
export function ensureTeams(db: any) {
 return library(db).commit()
}

function collect(value: any, into: Set<any>) {
 if (value && typeof value === 'object' && !into.has(value)) {
  into.add(value)
  for (const key of Object.keys(value)) collect(value[key], into)
 }
 return into
}
function shares(value: any, objects: Set<any>): boolean {
 if (!value || typeof value !== 'object') return false
 return objects.has(value) || Object.keys(value).some(key => shares(value[key], objects))
}
function usable(team: any) {
 return isObject(team) && Array.isArray(team.profiles) && isObject(team.coordinator)
}
// Returns the board's effective working team without storing it.
function working(presets: any[], b: any) {
 requireThat(isObject(b), 'Choose a project')
 if (!usable(b.team)) return structuredClone(presets[0])
 // Repair a working copy that aliases preset data so edits can never leak into a preset.
 return shares(b.team, collect(presets, new Set())) ? structuredClone(b.team) : b.team
}
export function teamFor(db: any, b: any) {
 const team = working(ensureTeams(db), b)
 if (b.team !== team) b.team = team
 return team
}

function route(choices: any[], model: any, effort: any, label: string) {
 requireThat(
  typeof model === 'string' && typeof effort === 'string' && choices.some(c => c.name === model && c.levels.includes(effort)),
  'Unsupported model or effort for ' + label
 )
 return [model, effort]
}
function scopePaths(scope: any) {
 return text(scope)
  .split(/[,;\n]/)
  .map(s => s.trim().replace(/\\/g, '/').replace(/^\.\//, '').replace(/\/+$/, ''))
  .filter(Boolean)
}
// Validates a team and returns a deep, whitelisted copy. Unknown fields such as credentials are dropped.
function sanitizeTeam(raw: any, choices: any[]) {
 requireThat(isObject(raw), 'Invalid team')
 const [model, effort] = route(choices, raw.model, raw.effort, 'the worker default')
 const c = raw.coordinator
 requireThat(isObject(c), 'Invalid coordinator settings')
 const [cm, ce] = route(choices, c.model, c.effort, 'the coordinator')
 requireThat(typeof c.mixed === 'boolean', 'Choose whether to use mixed worker models')
 requireThat(Array.isArray(raw.profiles) && raw.profiles.length > 0 && raw.profiles.length <= MAX_PROFILES, 'A team needs 1 to ' + MAX_PROFILES + ' profiles')
 const seen = new Set<string>()
 const entries: unknown[] = raw.profiles
 const list = entries.map(p => {
  if (!isObject(p)) throw new Error('Invalid profile')
  const name = line(p.name, 60),
   key = name.toLowerCase()
  requireThat(!seen.has(key), 'Duplicate profile ' + name)
  seen.add(key)
  if (typeof p.role !== 'string' || !ROLES.includes(p.role)) throw new Error('Invalid role for ' + name)
  requireThat((p.role === 'Coordinator') === (name === 'Coordinator'), 'Only the Coordinator profile can coordinate')
  const prompt = line(p.prompt, PROMPT)
  const scope = line(p.scope ?? '', 2000, true)
  requireThat(p.enforce == null || typeof p.enforce === 'boolean', 'Invalid scope enforcement for ' + name)
  const enforce = p.enforce === true
  if (enforce)
   requireThat(
    scope && !/[*?:]|\.\./.test(scope) && scope.split(/[,;\n]/).every(s => !/^[\\/]/.test(s.trim())),
    'Use explicit project-relative paths to restrict merges'
   )
  const minutes = number(p.minutes ?? 0, 0, 1440)
  let pm = p.model ?? '',
   pe = p.effort ?? ''
  if (p.role === 'Coordinator') {
   pm = cm
   pe = ce
  } else if (pm !== '' || pe !== '') route(choices, pm, pe, name)
  return {name, role: p.role, prompt, model: pm, effort: pe, scope, enforce, minutes}
 })
 for (const [name, role] of REQUIRED)
  requireThat(
   list.some(p => p.name === name && p.role === role),
   'The team needs a ' + name + ' profile with the ' + role + ' role'
  )
 return {model, effort, coordinator: {model: cm, effort: ce, mixed: c.mixed}, profiles: list}
}
// Lists profiles of the current team whose protection the proposed team would remove or weaken:
// enforced scopes that are dropped, stop enforcing or gain paths outside the old scope, required
// profiles that go missing, and read-only profiles that gain write access.
// TeamPresets.tsx mirrors this rule in restrictionLoss() so the UI asks for the same confirmation.
function weakened(before: any, after: any) {
 const names: string[] = []
 const key = (p: any) => text(p?.name).trim().toLowerCase()
 const next: Record<string, unknown>[] = (Array.isArray(after?.profiles) ? after.profiles : []).filter(isObject)
 for (const p of Array.isArray(before?.profiles) ? before.profiles : []) {
  if (!isObject(p)) continue
  const name = text(p.name).trim()
  const label = name || 'an unnamed profile'
  const q = next.find(a => key(a) === key(p))
  if (p.enforce === true) {
   const allowed = scopePaths(p.scope),
    paths = q ? scopePaths(q.scope) : []
   if (!q || q.enforce !== true || !paths.length || !paths.every(x => allowed.some(o => x === o || x.startsWith(o + '/')))) names.push(label)
  }
  if (REQUIRED.some(([n, r]) => n === name && r === p.role) && !next.some(a => text(a.name).trim() === name && a.role === p.role)) names.push(label)
  if (q && typeof p.role === 'string' && READ_ONLY.includes(p.role) && q.role === 'Builder') names.push(label)
 }
 return [...new Set(names)]
}
// C0 controls U+0000 to U+001F and DEL U+007F, checked per UTF-16 code unit.
const hasNameControl = (s: string) => s.split('').some(c => c.charCodeAt(0) < 0x20 || c.charCodeAt(0) === 0x7f)
function presetName(value: any) {
 const name = line(value, 60)
 requireThat(!hasNameControl(name), 'Remove control characters from the preset name')
 return name
}
// Length of the import request that would carry this sanitized team, plus the name and project reserve.
export function presetSize(body: any) {
 return JSON.stringify({action: 'import', team: {name: '', ...body}, board: '', op: 'preset'}).length + IMPORT_RESERVE
}
function fits(body: any) {
 const size = presetSize(body)
 requireThat(
  size <= MAX_REQUEST,
  'This team is too large to export and import again (' +
   size +
   ' of ' +
   MAX_REQUEST +
   ' characters including the request). Shorten instructions or remove profiles.'
 )
}
// Measures the complete request exactly as the browser serializes it for server.mjs.
function requestSize(d: any, b: any) {
 try {
  return JSON.stringify({...d, board: typeof d.board === 'string' ? d.board : text(b?.name), op: typeof d.op === 'string' ? d.op : 'preset'}).length
 } catch {
  throw new Error('Invalid team request')
 }
}

// The caller's model list is untrusted. presetAction() checks every entry against exactly this shape before use.
type Choice = {name: string; levels: unknown[]}
const isChoice = (c: unknown): c is Choice => isObject(c) && typeof c.name === 'string' && Array.isArray(c.levels)

const ACTIONS = ['apply', 'reset', 'save', 'rename', 'delete', 'import']
export function presetAction(db: any, b: any, d: any, choices: unknown) {
 requireThat(isObject(d), 'Invalid team request')
 requireThat(ACTIONS.includes(d.action), 'Unsupported team action')
 requireThat(d.confirm == null || typeof d.confirm === 'boolean', 'Confirm with true or false')
 const size = requestSize(d, b)
 requireThat(size <= MAX_REQUEST, 'This team request is too large (' + size + ' of ' + MAX_REQUEST + ' characters). Shorten instructions or remove profiles.')
 if (!Array.isArray(choices) || !choices.every(isChoice)) throw new Error('Model choices are unavailable')
 // Nothing is stored until a branch has validated completely and calls commit().
 const {list: presets, commit} = library(db)
 const current = working(presets, b)
 // Only identity metadata is returned for library changes. The library itself reaches the UI through state.
 const meta = (p: any) => ({preset: {id: p.id, name: p.name, builtin: false}})
 const find = (id: any) => {
  requireThat(typeof id === 'string' && id, 'Choose a team preset')
  const p = presets.find(a => a.id === id)
  requireThat(p, 'Unknown team preset')
  return p
 }
 const custom = (id: any) => {
  const p = find(id)
  requireThat(!BUILTIN_IDS.has(p.id), 'Built-in team presets cannot be changed')
  return p
 }
 const unique = (name: string, except?: any) =>
  requireThat(!presets.some(p => p !== except && text(p.name).trim().toLowerCase() === name.toLowerCase()), 'A team preset named ' + name + ' already exists')
 const capacity = () => requireThat(presets.filter(p => !BUILTIN_IDS.has(p.id)).length < MAX_CUSTOM, 'Delete a custom team preset first')
 // Random ids never reuse a library id or an id that any working team still references, so a
 // deleted preset can never be accidentally restored as the source of an old working copy.
 const freshId = () => {
  const taken = new Set<string>(presets.map(p => p.id))
  for (const board of [b, ...(Array.isArray(db.boards) ? db.boards : [])])
   if (isObject(board?.team) && typeof board.team.id === 'string') taken.add(board.team.id)
  for (let i = 0; i < 16; i++) {
   const id = 'custom-' + globalThis.crypto.randomUUID()
   if (!taken.has(id)) return id
  }
  throw new Error('Could not create a unique team preset id. Try again.')
 }
 // Replacing the working team must not silently drop or loosen a protection. Only a strict
 // boolean true, sent after the UI's specific restriction acknowledgement, confirms it.
 const protect = (next: any) => {
  const names = weakened(current, next)
  requireThat(
   !names.length || d.confirm === true,
   'This change would weaken protections for ' + names.join(', ') + '. Confirm the restriction change to continue.'
  )
 }
 // Every branch validates completely before its first mutation.
 switch (d.action) {
  case 'apply': {
   const p = find(d.presetId)
   protect(sanitizeTeam(p, choices))
   commit()
   b.team = structuredClone(p)
   return {team: b.team}
  }
  case 'reset': {
   // Reset skips the model check so the original setup can always be restored exactly.
   protect(presets[0])
   commit()
   b.team = structuredClone(presets[0])
   return {team: b.team}
  }
  case 'save': {
   const target = d.presetId == null || d.presetId === '' ? null : custom(d.presetId)
   const name = d.name == null && target ? target.name : presetName(d.name)
   unique(name, target)
   if (!target) capacity()
   const body = sanitizeTeam(current, choices)
   fits(body)
   const preset = {id: target ? target.id : freshId(), name, builtin: false, ...body}
   const list = commit()
   if (target) list[list.indexOf(target)] = preset
   else list.push(preset)
   if (b.team !== current) b.team = current
   Object.assign(current, {id: preset.id, name, builtin: false})
   return meta(preset)
  }
  case 'rename': {
   const target = custom(d.presetId)
   const name = presetName(d.name)
   unique(name, target)
   commit()
   target.name = name
   // Only this project's working copy follows the new name. Its settings and other projects stay as they are.
   if (current.id === target.id) {
    if (b.team !== current) b.team = current
    current.name = name
   }
   return meta(target)
  }
  case 'delete': {
   // Working copies keep their settings and their old id. freshId() never hands that id out again,
   // and the UI shows such a team as unlinked until it is saved.
   const target = custom(d.presetId)
   const list = commit()
   list.splice(list.indexOf(target), 1)
   return {deleted: target.id}
  }
  case 'import': {
   // Imports and duplicates only add a new custom library entry. Supplied ids, built-in flags and
   // unknown fields such as credentials or provider settings are ignored. Activation needs a
   // separate preview and apply.
   const raw = d.team
   requireThat(isObject(raw), 'Choose a team to import')
   const name = presetName(raw.name)
   const body = sanitizeTeam(raw, choices)
   fits(body)
   unique(name)
   capacity()
   const preset = {id: freshId(), name, builtin: false, ...body}
   commit().push(preset)
   return meta(preset)
  }
  default:
   throw new Error('Unsupported team action')
 }
}
