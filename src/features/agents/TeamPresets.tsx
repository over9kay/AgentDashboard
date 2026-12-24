import {useEffect, useId, useRef, useState, type ChangeEvent, type FormEvent, type ReactNode} from 'react'
import {AlertCircle, CheckCircle2, Copy, Download, Layers, Lock, PencilLine, RotateCcw, Save, Trash2, Upload, X} from 'lucide-react'
import {useOrbit, claude, modelName, effortName, disclosure, scopeList, scopeKey, teamSignature, teamPresetId} from '../../app/client'
import {studio} from '../../../integrations/remote/studio'
import {Fold} from '../../components/Fold'
import './team-presets.css'

// Local copies of the owner-side preset contract. Unknown or future fields are ignored.
type Choice = {name: string; levels: string[]}
type Coordinator = {model: string; effort: string; mixed: boolean}
type Profile = {name: string; role: string; prompt: string; model: string; effort: string; scope: string; minutes: number; enforce: boolean}
type Team = {model: string; effort: string; coordinator: Coordinator; profiles: Profile[]}
type Preset = Team & {id: string; name: string; builtin: boolean}
type Change = {key: string; area: string; label: string; before: string; after: string; long?: boolean; sensitive?: string}
type Pending =
 | {kind: 'apply' | 'reset' | 'update' | 'rename' | 'delete'; preset: Preset}
 | {kind: 'saveAs'}
 | {kind: 'review'}
 | {kind: 'import'; team: Team; name: string; origin: string}

const DEFAULT_ID = 'default'
const FORMAT = 'orbit-team-preset'
const ROLES = ['Coordinator', 'Builder', 'Reviewer', 'Researcher']
const READ_ONLY = ['Reviewer', 'Researcher']
const EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max', 'ultra']
// Mirrors team-presets.ts. server.mjs rejects request bodies over 128000 characters, measured on the
// complete {...data,board,op} wrapper that send() serializes. IMPORT_RESERVE covers any valid preset
// name and project name, so a preset that fits can be imported again into any project.
const MAX_REQUEST = 128000
const IMPORT_RESERVE = 200
// Generous pre-parse guards for pretty-printed files. The exact limit is checked after parsing.
const MAX_SOURCE = MAX_REQUEST * 2
const MAX_FILE_BYTES = MAX_REQUEST * 4
const MAX_PROFILES = 40
const limitText = MAX_REQUEST.toLocaleString()
const roleLabels: Record<string, string> = {
 Coordinator: 'Coordinator',
 Builder: 'Worker · writes',
 Researcher: 'Worker · read-only',
 Reviewer: 'Reviewer · read-only'
}
const roleOrder: Record<string, number> = {Coordinator: 0, Builder: 1, Researcher: 2, Reviewer: 3}
// Control characters U+0000–U+001F and U+007F, checked per UTF-16 code unit like the former regular
// expressions. Multiline text may also contain tab (U+0009), line feed (U+000A) and carriage return (U+000D).
const controlCheck = (allowed: number[]) => ({
 test: (value: string) => {
  for (let i = 0; i < value.length; i++) {
   const code = value.charCodeAt(i)
   if ((code <= 0x1f || code === 0x7f) && !allowed.includes(code)) return true
  }
  return false
 }
})
const controls = controlCheck([])
const multilineControls = controlCheck([0x09, 0x0a, 0x0d])
// Known token formats, plus a labelled assignment only when the value looks like a real key:
// 12 or more key characters that include both letters and digits. Ordinary prose such as
// "never print the password: ask the user" is not treated as a credential.
const secretPattern =
 /sk-(?:ant-)?[A-Za-z0-9_-]{16,}|gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|AKIA[0-9A-Z]{16}|xox[abprs]-[A-Za-z0-9-]{10,}|AIza[0-9A-Za-z_-]{35}|-----BEGIN [A-Z ]*PRIVATE KEY-----|\b(?:password|passwd|secret|api[_-]?key|access[_-]?token|auth[_-]?token|client[_-]?secret)\s*[:=]\s*['"]?(?=[A-Za-z0-9_\-+\/=]*[0-9])(?=[A-Za-z0-9_\-+\/=]*[A-Za-z])[A-Za-z0-9_\-+\/=]{12,}/i
// Profiles the engine requires in every team. Names are case sensitive.
const PROTECTED = [
 {name: 'Coordinator', role: 'Coordinator'},
 {name: 'Developer', role: 'Builder'},
 {name: 'Reviewer', role: 'Reviewer'}
]

const text = (value: any) => (typeof value === 'string' ? value : '')
// The message of a caught value, read the way `e?.message` reads it, without assuming an Error.
const messageOf = (e: unknown) => (((typeof e === 'object' && e !== null) || typeof e === 'function') && 'message' in e ? e.message : undefined)
// False once the component has unmounted, so results of async work that arrive later are dropped.
function useAlive() {
 const alive = useRef(true)
 useEffect(() => {
  alive.current = true
  return () => {
   alive.current = false
  }
 }, [])
 return alive
}
// scopeList and scopeKey come from client.tsx and match the engine's scopePaths(). Paths stay case
// sensitive. The mission map and team summary use the same functions, so every status agrees.
const covered = (paths: string[], allowed: string[]) => paths.length > 0 && paths.every(x => allowed.some(o => x === o || x.startsWith(o + '/')))
// True when the new scope is empty or has a path outside the old scope.
const scopeBroadens = (before: string, after: string) => !covered(scopeList(after), scopeList(before))
// Mirrors weakened() in team-presets.ts: the profiles whose protection the proposed team removes or
// loosens. The engine rejects apply and reset for these unless the request carries confirm:true.
function restrictionLoss(from: Team, to: Team) {
 const names: string[] = []
 const key = (p: Profile) => p.name.trim().toLowerCase()
 for (const p of from.profiles) {
  const name = p.name.trim(),
   label = name || 'an unnamed profile'
  const q = to.profiles.find(a => key(a) === key(p))
  if (p.enforce && (!q || !q.enforce || !covered(scopeList(q.scope), scopeList(p.scope)))) names.push(label)
  if (PROTECTED.some(r => r.name === name && r.role === p.role) && !to.profiles.some(a => a.name.trim() === name && a.role === p.role)) names.push(label)
  if (q && READ_ONLY.includes(p.role) && q.role === 'Builder') names.push(label)
 }
 return Array.from(new Set(names))
}
// Length of the import request for this team, measured like presetSize() in team-presets.ts.
function presetSize(t: Team) {
 const c = t.coordinator
 const profiles = t.profiles.map(p => {
  const lead = p.role === 'Coordinator',
   model = lead ? c.model : p.model
  return {
   name: p.name.trim(),
   role: p.role,
   prompt: p.prompt.trim(),
   model,
   effort: lead ? c.effort : model ? p.effort : '',
   scope: p.scope.trim(),
   enforce: p.enforce,
   minutes: p.minutes
  }
 })
 const body = {model: t.model, effort: t.effort, coordinator: {model: c.model, effort: c.effort, mixed: c.mixed}, profiles}
 return JSON.stringify({action: 'import', team: {name: '', ...body}, board: '', op: 'preset'}).length + IMPORT_RESERVE
}
function sizeError(t: Team) {
 const size = presetSize(t)
 return size > MAX_REQUEST
  ? 'This team is too large to export and import again: ' +
     size.toLocaleString() +
     ' of ' +
     limitText +
     ' characters including the request. Shorten instructions or remove profiles.'
  : ''
}
const route = (model: string, effort: string, fallback = 'Not set') => (model ? modelName(model) + ' · ' + effortName(model, effort) : fallback)
const minutesLabel = (minutes: number) => (minutes ? minutes + ' min' : 'Project default')
const plural = (count: number, word: string) => count + ' ' + word + (count === 1 ? '' : 's')

// Lenient readers for data from the engine. They never throw on missing fields.
function readProfile(raw: any): Profile {
 const model = text(raw?.model)
 const minutes = Number(raw?.minutes)
 return {
  name: text(raw?.name),
  role: text(raw?.role),
  prompt: text(raw?.prompt),
  model,
  effort: model ? text(raw?.effort) : '',
  scope: text(raw?.scope),
  minutes: Number.isFinite(minutes) ? minutes : 0,
  enforce: raw?.enforce === true
 }
}
// A record with the team fields always reads as a team. Anything else, including engine data typed
// `any`, may not be one.
function readTeam(raw: {model: unknown; effort: unknown; coordinator: unknown; profiles: unknown}): Team
function readTeam(raw: unknown): Team | null
function readTeam(raw: any): Team | null {
 if (!raw || typeof raw !== 'object') return null
 const model = text(raw.model),
  effort = text(raw.effort)
 const c = raw.coordinator && typeof raw.coordinator === 'object' ? raw.coordinator : {}
 return {
  model,
  effort,
  coordinator: {model: text(c.model), effort: text(c.effort), mixed: c.mixed === true},
  profiles: Array.isArray(raw.profiles) ? raw.profiles.filter((p: any) => p && typeof p === 'object').map(readProfile) : []
 }
}
function readPreset(raw: any): Preset | null {
 if (!raw || typeof raw !== 'object' || typeof raw.id !== 'string' || !raw.id) return null
 const team = readTeam(raw)
 return team && {...team, id: raw.id, name: text(raw.name).trim() || raw.id, builtin: raw.builtin === true || raw.id === DEFAULT_ID}
}
function plainTeam(t: Team): Team {
 return {
  model: t.model,
  effort: t.effort,
  coordinator: {model: t.coordinator.model, effort: t.coordinator.effort, mixed: t.coordinator.mixed},
  profiles: t.profiles.map(p => ({
   name: p.name,
   role: p.role,
   prompt: p.prompt,
   model: p.model,
   effort: p.model ? p.effort : '',
   scope: p.scope,
   minutes: p.minutes,
   enforce: p.enforce
  }))
 }
}
// The coordinator profile mirrors the coordinator routing, so only the routing is compared. Shared with
// the mission map and team summary through client.tsx.
const canonical = (t: Team) => teamSignature(t)
function diffTeams(from: Team, to: Team): Change[] {
 const out: Change[] = []
 const add = (change: Change) => {
  if (change.before !== change.after) out.push(change)
 }
 add({key: 'workers', area: 'Workers', label: 'Default worker model', before: route(from.model, from.effort), after: route(to.model, to.effort)})
 add({
  key: 'coordinator',
  area: 'Coordinator',
  label: 'Model and effort',
  before: route(from.coordinator.model, from.coordinator.effort),
  after: route(to.coordinator.model, to.coordinator.effort)
 })
 add({
  key: 'mixed',
  area: 'Coordinator',
  label: 'Mixed routing',
  before: from.coordinator.mixed ? 'On' : 'Off',
  after: to.coordinator.mixed ? 'On' : 'Off',
  sensitive:
   to.coordinator.mixed && !from.coordinator.mixed ? 'The coordinator can choose other models, including Claude, for workers without an override.' : undefined
 })
 const key = (p: Profile) => p.name.trim().toLowerCase()
 const before = new Map(from.profiles.map(p => [key(p), p])),
  after = new Map(to.profiles.map(p => [key(p), p]))
 for (const p of from.profiles)
  if (!after.has(key(p)))
   out.push({
    key: 'removed:' + key(p),
    area: p.name,
    label: 'Profile removed',
    before: roleLabels[p.role] || p.role,
    after: 'Removed',
    sensitive: 'Planned tasks assigned to ' + p.name + ' cannot start until they are reassigned.'
   })
 for (const p of to.profiles) {
  const old = before.get(key(p)),
   id = key(p)
  if (!old) {
   out.push({
    key: 'added:' + id,
    area: p.name,
    label: 'Profile added',
    before: '—',
    after: (roleLabels[p.role] || p.role) + ' · ' + (p.role === 'Coordinator' ? 'Coordinator routing' : route(p.model, p.effort, 'Team default')),
    sensitive: p.role === 'Builder' ? p.name + ' can write in its isolated worktree.' : undefined
   })
   continue
  }
  if (old.role !== p.role)
   out.push({
    key: 'role:' + id,
    area: p.name,
    label: 'Role',
    before: roleLabels[old.role] || old.role || 'None',
    after: roleLabels[p.role] || p.role || 'None',
    sensitive:
     p.role === 'Builder' ? p.name + ' gains write access in its isolated worktree.' : 'The permissions and responsibilities of ' + p.name + ' change.'
   })
  if (p.role !== 'Coordinator')
   add({
    key: 'model:' + id,
    area: p.name,
    label: 'Model override',
    before: route(old.model, old.effort, 'Team default'),
    after: route(p.model, p.effort, 'Team default')
   })
  add({key: 'prompt:' + id, area: p.name, label: 'Instructions', before: old.prompt.trim(), after: p.prompt.trim(), long: true})
  if (scopeKey(old.scope) !== scopeKey(p.scope))
   out.push({
    key: 'scope:' + id,
    area: p.name,
    label: 'File scope',
    before: old.scope.trim() || 'None',
    after: p.scope.trim() || 'None',
    sensitive:
     old.enforce && p.enforce
      ? scopeBroadens(old.scope, p.scope)
       ? 'The enforced scope of ' + p.name + ' becomes broader. Merges in more paths will be allowed.'
       : 'The enforced scope of ' + p.name + ' changes. Check that the new paths are intended.'
      : undefined
   })
  add({
   key: 'enforce:' + id,
   area: p.name,
   label: 'Scope restriction',
   before: old.enforce ? 'Enforced' : 'Not enforced',
   after: p.enforce ? 'Enforced' : 'Not enforced',
   sensitive: old.enforce && !p.enforce ? 'Merges outside the scope of ' + p.name + ' will no longer be blocked.' : undefined
  })
  add({key: 'minutes:' + id, area: p.name, label: 'Runtime limit', before: minutesLabel(old.minutes), after: minutesLabel(p.minutes)})
 }
 for (const req of PROTECTED) {
  const has = (t: Team) => t.profiles.some(p => p.name === req.name && p.role === req.role)
  if (!has(to))
   out.push({
    key: 'protected:' + req.name,
    area: req.name,
    label: 'Required profile',
    before: has(from) ? roleLabels[req.role] : 'Missing',
    after: 'Missing',
    sensitive: 'Nexus requires a ' + req.name + ' profile with the ' + roleLabels[req.role] + ' role. Work that depends on it cannot run.'
   })
 }
 return out
}
function claudeRoutes(t: Team) {
 const routes = new Set<string>()
 if (claude(t.model)) routes.add('default worker model')
 if (claude(t.coordinator.model)) routes.add('coordinator')
 if (t.coordinator.mixed) routes.add('Mixed routing')
 for (const p of t.profiles) if (p.role !== 'Coordinator' && claude(p.model)) routes.add(p.name)
 return routes
}
function newClaudeRoutes(from: Team, to: Team) {
 const previous = claudeRoutes(from)
 return [...claudeRoutes(to)].filter(name => !previous.has(name))
}

// Strict whitelist for imports, exports and duplicates. Only team fields survive.
function sanitizeTeam(raw: any, choices: Choice[]): {team: Team | null; errors: string[]} {
 const errors: string[] = []
 const fail = (message: string) => {
  if (errors.length < 12 && !errors.includes(message)) errors.push(message)
 }
 if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {team: null, errors: ['The team must be a JSON object.']}
 function str(value: any, label: string, max: number, optional = false, multiline = false) {
  if (value == null && optional) return ''
  if (typeof value !== 'string') {
   fail(label + ' must be text.')
   return ''
  }
  const s = value.trim()
  if (!s && !optional) fail(label + ' is required.')
  if (s.length > max) fail(label + ' must be ' + max.toLocaleString() + ' characters or fewer.')
  if ((multiline ? multilineControls : controls).test(s)) fail(label + ' contains unsupported control characters.')
  if (secretPattern.test(s)) fail(label + ' appears to contain a credential. Remove it and try again.')
  return s
 }
 function routing(model: any, effort: any, label: string, optional: boolean) {
  const m = str(model, label + ' model', 80, optional)
  if (!m) return {model: '', effort: ''}
  const e = str(effort, label + ' effort', 20)
  if (choices.length) {
   const choice = choices.find(c => c.name === m)
   if (!choice) fail(label + ' uses a model that is unavailable on this PC: ' + m + '.')
   else if (!choice.levels.includes(e)) fail(label + ' effort “' + e + '” is not supported by ' + modelName(m) + '.')
  } else {
   if (!/^[A-Za-z0-9][\w.:-]{0,79}$/.test(m)) fail(label + ' model name is invalid.')
   if (!EFFORTS.includes(e)) fail(label + ' effort is invalid.')
  }
  return {model: m, effort: e}
 }
 function flag(value: any, label: string) {
  if (value == null) return false
  if (typeof value !== 'boolean') {
   fail(label + ' must be true or false.')
   return false
  }
  return value
 }
 const workers = routing(raw.model, raw.effort, 'Default worker', false)
 const c = raw.coordinator
 if (!c || typeof c !== 'object' || Array.isArray(c)) fail('Coordinator settings are required.')
 const coordinator = {...routing(c?.model, c?.effort, 'Coordinator', false), mixed: flag(c?.mixed, 'Mixed routing')}
 const profiles: Profile[] = []
 if (!Array.isArray(raw.profiles) || !raw.profiles.length) fail('Add at least one agent profile.')
 else if (raw.profiles.length > MAX_PROFILES) fail('Use ' + MAX_PROFILES + ' profiles or fewer.')
 else {
  const names = new Set<string>()
  for (const [index, p] of raw.profiles.entries()) {
   if (!p || typeof p !== 'object' || Array.isArray(p)) {
    fail('Profile ' + (index + 1) + ' must be an object.')
    continue
   }
   const name = str(p.name, 'Profile ' + (index + 1) + ' name', 60)
   const label = name || 'Profile ' + (index + 1)
   if (name && names.has(name.toLowerCase())) fail('Profile names must be unique: ' + name + '.')
   names.add(name.toLowerCase())
   const role = typeof p.role === 'string' && ROLES.includes(p.role) ? p.role : ''
   if (!role) fail(label + ' needs a role: Coordinator, Builder, Reviewer or Researcher.')
   const prompt = str(p.prompt, label + ' instructions', 10000, false, true)
   const pinned = role === 'Coordinator' ? {model: '', effort: ''} : routing(p.model, p.effort, label, true)
   const scope = str(p.scope, label + ' file scope', 2000, true, true)
   const enforce = flag(p.enforce, label + ' scope restriction')
   // Same rule as the engine: an enforced scope needs explicit project-relative paths.
   if (enforce && (!scope || /[*?:]|\.\./.test(scope) || scope.split(/[,;\n]/).some(part => /^[\\/]/.test(part.trim()))))
    fail(label + ' needs explicit project-relative paths to restrict merges, without wildcards, drive letters, “..” or leading slashes.')
   let minutes = 0
   if (p.minutes != null) {
    if (Number.isSafeInteger(p.minutes) && p.minutes >= 0 && p.minutes <= 1440) minutes = p.minutes
    else fail(label + ' runtime must be a whole number from 0 to 1440.')
   }
   profiles.push({name, role, prompt, ...pinned, scope, minutes, enforce})
  }
  // Mirror the engine: exactly one Coordinator, Developer and Reviewer with fixed roles.
  for (const req of PROTECTED) {
   const found = profiles.filter(p => p.name === req.name)
   if (found.length !== 1) fail('Include exactly one profile named “' + req.name + '” (case sensitive).')
   else if (found[0].role !== req.role) fail(req.name + ' must use the ' + req.role + ' role.')
  }
  for (const p of profiles)
   if (p.role === 'Coordinator' && p.name !== 'Coordinator')
    fail((p.name || 'A profile') + ' cannot use the Coordinator role. Only the profile named “Coordinator” coordinates.')
 }
 return errors.length ? {team: null, errors} : {team: {...workers, coordinator, profiles}, errors}
}
function parseImport(source: string, choices: Choice[]) {
 if (source.length > MAX_SOURCE)
  return {team: null, errors: ['The preset is too large. Team presets must fit Nexus’s ' + limitText + '-character request limit.'], name: ''}
 let raw: any
 try {
  raw = JSON.parse(source)
 } catch {
  return {team: null, errors: ['The file is not valid JSON.'], name: ''}
 }
 if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {team: null, errors: ['The file must contain one team preset object.'], name: ''}
 if (raw.format != null && raw.format !== FORMAT)
  return {team: null, errors: ['Unsupported file format. Export the preset from Nexus and try again.'], name: ''}
 if (raw.format === FORMAT && raw.version !== 1) return {team: null, errors: ['This preset was exported by an unsupported Nexus version.'], name: ''}
 const body = raw.format === FORMAT ? raw.team : raw
 const label = typeof raw.name === 'string' ? raw.name : typeof body?.name === 'string' ? body.name : ''
 const name = controls.test(label) || secretPattern.test(label) ? '' : label.trim().slice(0, 60)
 const result = sanitizeTeam(body, choices)
 const tooLarge = result.team ? sizeError(result.team) : ''
 if (tooLarge) return {team: null, errors: [tooLarge], name}
 return {...result, name}
}
function nameError(name: string, presets: Preset[], except = '') {
 const value = name.trim()
 if (!value) return 'Enter a preset name.'
 if (value.length > 60) return 'Use 60 characters or fewer.'
 if (controls.test(value)) return 'Remove control characters from the name.'
 if (presets.some(p => p.id !== except && p.name.trim().toLowerCase() === value.toLowerCase())) return 'A preset with this name already exists.'
 return ''
}
function uniqueName(base: string, presets: Preset[]) {
 const stem = (base.trim() || 'Custom team').slice(0, 60).trimEnd()
 const taken = (name: string) => presets.some(p => p.name.trim().toLowerCase() === name.toLowerCase())
 // Suffixes never push the name past the 60-character limit.
 const withSuffix = (suffix: string) => stem.slice(0, 60 - suffix.length).trimEnd() + suffix
 if (!taken(stem)) return stem
 for (let i = 2; i < 100; i++) {
  const name = withSuffix(' (' + i + ')')
  if (!taken(name)) return name
 }
 return withSuffix(' ' + Date.now().toString(36))
}

function facts(t: Team) {
 const workers = t.profiles.filter(p => p.role !== 'Coordinator')
 return [
  'Coordinator ' + route(t.coordinator.model, t.coordinator.effort),
  'Workers ' + route(t.model, t.effort),
  'Mixed ' + (t.coordinator.mixed ? 'on' : 'off'),
  plural(workers.filter(p => p.role !== 'Reviewer').length, 'worker') + ' · ' + plural(workers.filter(p => p.role === 'Reviewer').length, 'reviewer'),
  plural(workers.filter(p => p.model).length, 'override'),
  plural(t.profiles.filter(p => p.enforce).length, 'restricted scope')
 ]
}
function Facts({team}: {team: Team}) {
 return (
  <ul className="tp-facts">
   {facts(team).map(item => (
    <li key={item}>{item}</li>
   ))}
  </ul>
 )
}

function TeamTable({team, caption}: {team: Team; caption: string}) {
 const lead = team.profiles.find(p => p.role === 'Coordinator')
 const rows = [
  {
   name: lead?.name || 'Coordinator',
   role: 'Coordinator',
   model: team.coordinator.model,
   effort: team.coordinator.effort,
   source: 'Coordinator',
   scope: lead?.scope || '',
   enforce: !!lead?.enforce,
   minutes: lead?.minutes || 0,
   prompt: lead?.prompt || ''
  },
  ...team.profiles
   .filter(p => p.role !== 'Coordinator')
   .sort((a, b) => (roleOrder[a.role] ?? 9) - (roleOrder[b.role] ?? 9))
   .map(p => ({
    name: p.name,
    role: p.role,
    model: p.model || team.model,
    effort: p.model ? p.effort : team.effort,
    source: p.model ? 'Override' : team.coordinator.mixed ? 'Team default or Mixed' : 'Team default',
    scope: p.scope,
    enforce: p.enforce,
    minutes: p.minutes,
    prompt: p.prompt
   }))
 ]
 return (
  <div className="tp-table-wrap" role="region" aria-label={caption} tabIndex={0}>
   <table className="tp-table">
    <caption className="tp-sr">{caption}</caption>
    <thead>
     <tr>
      {['Agent', 'Role', 'Model', 'Effort', 'Scope', 'Restriction', 'Runtime', 'Instructions'].map(h => (
       <th key={h} scope="col">
        {h}
       </th>
      ))}
     </tr>
    </thead>
    <tbody>
     {rows.map(r => (
      <tr key={r.role + ':' + r.name}>
       <th scope="row" data-label="Agent">
        {r.name}
       </th>
       <td data-label="Role">{roleLabels[r.role] || r.role}</td>
       <td data-label="Model">
        <div>
         {r.model ? modelName(r.model) : 'Not set'}
         <small>{r.source}</small>
        </div>
       </td>
       <td data-label="Effort">{effortName(r.model, r.effort)}</td>
       <td data-label="Scope">{r.scope.trim() ? <code>{r.scope.trim()}</code> : <span className="muted">None</span>}</td>
       <td data-label="Restriction">{r.enforce ? <span className="gold">Enforced</span> : <span className="muted">Not enforced</span>}</td>
       <td data-label="Runtime">{minutesLabel(r.minutes)}</td>
       <td data-label="Instructions">
        {r.prompt.trim() ? (
         <details>
          <summary>View</summary>
          <pre>{r.prompt.trim()}</pre>
         </details>
        ) : (
         <span className="muted">None</span>
        )}
       </td>
      </tr>
     ))}
    </tbody>
   </table>
  </div>
 )
}

function ChangeList({changes, empty}: {changes: Change[]; empty: string}) {
 if (!changes.length) return <p className="tp-note">{empty}</p>
 const review = changes.filter(c => c.sensitive).length
 // Change keys name the setting and profile. A team with duplicate profile names repeats a key, so a
 // repeat gets its occurrence count instead of the list position.
 const seen = new Map<string, number>()
 const keyed = changes.map(c => {
  const count = seen.get(c.key) ?? 0
  seen.set(c.key, count + 1)
  return {c, key: count ? c.key + '#' + count : c.key}
 })
 return (
  <div className="stack tp-gap">
   <p className="tp-note" role="note">
    {plural(changes.length, 'change')}
    {review ? ' · ' + review + ' to review' : ''}
   </p>
   <ul className="tp-changes" aria-label="Changes">
    {keyed.map(({c, key}) => (
     <li key={key} data-sensitive={c.sensitive ? 'true' : undefined}>
      <div className="tp-change-head">
       <b>{c.area}</b>
       <span>{c.label}</span>
       {c.sensitive && (
        <span className="tp-badge" data-tone="modified">
         Review
        </span>
       )}
      </div>
      {c.long ? (
       <details>
        <summary>Compare instructions</summary>
        <div className="tp-compare">
         <div>
          <small>Before</small>
          <pre>{c.before || 'None'}</pre>
         </div>
         <div>
          <small>After</small>
          <pre>{c.after || 'None'}</pre>
         </div>
        </div>
       </details>
      ) : (
       <p className="tp-delta">
        <span className="tp-before">
         <span className="tp-sr">Before: </span>
         {c.before}
        </span>
        <span aria-hidden="true">→</span>
        <span className="tp-after">
         <span className="tp-sr">After: </span>
         {c.after}
        </span>
       </p>
      )}
      {c.sensitive && <small className="gold">{c.sensitive}</small>}
     </li>
    ))}
   </ul>
  </div>
 )
}

function Dialog({title, close, busy, children}: {title: string; close: () => void; busy: boolean; children: ReactNode}) {
 const ref = useRef<HTMLDialogElement>(null)
 const titleId = useId()
 useEffect(() => {
  const dialog = ref.current
  if (dialog && !dialog.open) dialog.showModal()
  dialog?.querySelector<HTMLElement>('[data-autofocus]')?.focus()
  return () => dialog?.close()
 }, [])
 return (
  <dialog
   ref={ref}
   className="orbit-modal tp-dialog"
   aria-labelledby={titleId}
   aria-busy={busy}
   onCancel={e => {
    e.preventDefault()
    if (!busy) close()
   }}>
   <div className="row modal-bar">
    <h2 id={titleId} className="space">
     {title}
    </h2>
    <button type="button" className="ghost icon" aria-label="Close" title="Close" disabled={busy} onClick={close}>
     <X />
    </button>
   </div>
   {children}
  </dialog>
 )
}

type Run = (payload: Record<string, any>, done: string, failure: string) => Promise<boolean>
function PresetDialog({
 pending,
 team,
 source,
 modified,
 presets,
 project,
 busy,
 close,
 run
}: {
 pending: Pending
 team: Team
 source: Preset | null
 modified: boolean
 presets: Preset[]
 project: string
 busy: boolean
 close: () => void
 run: Run
}) {
 const nameId = useId(),
  hintId = useId()
 const alive = useAlive()
 // Acknowledgements belong to the exact content they were given for. If the working team, the
 // preset or the list of confirmations changes, the basis changes and every box is cleared.
 const [acks, setAcks] = useState<{basis: string; keys: Record<string, boolean>}>({basis: '', keys: {}})
 const [name, setName] = useState(() =>
  pending.kind === 'rename'
   ? pending.preset.name
   : pending.kind === 'import'
     ? pending.name
     : pending.kind === 'saveAs'
       ? uniqueName(source ? source.name + ' variant' : 'Custom team', presets)
       : ''
 )
 const [touched, setTouched] = useState(false)
 const naming = pending.kind === 'saveAs' || pending.kind === 'rename' || pending.kind === 'import'
 const nameIssue = naming ? nameError(name, presets, pending.kind === 'rename' ? pending.preset.id : '') : ''
 const required: {key: string; label: string}[] = []
 let title = '',
  body: ReactNode = null,
  action = '',
  payload: Record<string, any> | null = null,
  done = '',
  failure = '',
  danger = false,
  blocked = ''
 let subject: Team | null = null

 if (pending.kind === 'apply' || pending.kind === 'reset') {
  const target = pending.preset
  subject = target
  const changes = diffTeams(team, target)
  const routes = newClaudeRoutes(team, target)
  const lost = restrictionLoss(team, target)
  const lostKeys = new Set(lost.map(n => n.toLowerCase()))
  // Highlighted changes that the restriction acknowledgement does not already cover.
  const sensitive = changes.filter(c => c.sensitive && c.key !== 'mixed' && !lostKeys.has(c.area.trim().toLowerCase()))
  const same = source?.id === target.id && !modified
  title = pending.kind === 'reset' ? 'Reset to ' + target.name : 'Apply ' + target.name
  action = pending.kind === 'reset' ? 'Reset team' : 'Apply preset'
  payload = pending.kind === 'reset' ? {action: 'reset'} : {action: 'apply', presetId: target.id}
  done = target.name + ' applied to ' + project
  failure = 'Could not apply ' + target.name + '. The working team was not confirmed as changed.'
  if (same) blocked = 'This preset is already active without changes.'
  // Each check has its own acknowledgement: Claude consent, weakened protections, other highlighted
  // changes and unsaved edits. Only the restriction acknowledgement sends confirm:true.
  if (routes.length) required.push({key: 'claude', label: disclosure + ' Allow Claude for ' + routes.join(', ') + ' in ' + project + '.'})
  if (lost.length)
   required.push({
    key: 'restrict',
    label:
     'Remove or loosen protections for ' +
     lost.join(', ') +
     ' in ' +
     project +
     '. Enforced scopes, read-only access or required profiles will no longer block what they blocked before.'
   })
  if (sensitive.length)
   required.push({
    key: 'sensitive',
    label:
     'I reviewed and accept the ' +
     plural(sensitive.length, (lost.length ? 'other ' : '') + 'highlighted change') +
     ' to roles, profiles or scopes for ' +
     project +
     '.'
   })
  if (modified) required.push({key: 'discard', label: 'Replace the unsaved changes in the working team for ' + project + '.'})
  // Submit stays disabled until every acknowledgement is checked, so the strict boolean is never
  // sent without the specific restriction acknowledgement.
  if (lost.length) payload = {...payload, confirm: true}
  body = (
   <>
    <p className="tp-note">
     Replaces the working team for <b>{project}</b> only. Other projects keep their own teams. Running agents keep their current settings and changes apply to
     new work.
    </p>
    <ChangeList changes={changes} empty={'The working team already matches ' + target.name + '.'} />
    <details className="tp-more">
     <summary>Resulting team</summary>
     <Facts team={target} />
     <TeamTable team={target} caption={'Resulting team for ' + project} />
    </details>
   </>
  )
 } else if (pending.kind === 'update') {
  const target = pending.preset
  subject = target
  title = 'Update ' + target.name
  action = 'Update preset'
  danger = true
  payload = {action: 'save', presetId: target.id, name: target.name}
  done = target.name + ' updated from the working team'
  failure = 'Could not update ' + target.name + '. The saved preset was not changed.'
  if (target.builtin) blocked = 'Built-in presets are protected. Save the working team as a new preset instead.'
  else blocked = sizeError(team)
  required.push({key: 'overwrite', label: 'Overwrite ' + target.name + ' in the library. Projects that already applied it keep their current teams.'})
  body = (
   <>
    <p className="tp-note">
     Saves the current working team of <b>{project}</b> over this custom preset.
    </p>
    <ChangeList changes={diffTeams(target, team)} empty="The preset already matches the working team." />
   </>
  )
 } else if (pending.kind === 'saveAs') {
  title = 'Save working team as a preset'
  action = 'Save preset'
  payload = {action: 'save', name: name.trim()}
  done = 'Saved ' + name.trim() + ' to the preset library'
  failure = 'Could not save the preset. Check the name and try again.'
  blocked = sizeError(team)
  body = (
   <>
    <p className="tp-note">
     Only settings already saved to the working team of <b>{project}</b> are included. Unsaved edits in the profile editor are not part of the new preset and
     stay in the editor until you save or discard them.
    </p>
    <details className="tp-more">
     <summary>Team to save</summary>
     <Facts team={team} />
     <TeamTable team={team} caption="Working team to save" />
    </details>
   </>
  )
 } else if (pending.kind === 'rename') {
  const target = pending.preset
  title = 'Rename ' + target.name
  action = 'Rename'
  payload = {action: 'rename', presetId: target.id, name: name.trim()}
  done = 'Renamed ' + target.name + ' to ' + name.trim()
  failure = 'Could not rename ' + target.name + '.'
  if (target.builtin) blocked = 'Built-in presets are protected.'
  else if (name.trim() === target.name) blocked = 'Enter a different name.'
  body = (
   <p className="tp-note">
    Renames the library preset{source?.id === target.id ? ' and the working team of ' + project : ''}. Settings, overrides and other projects’ working teams
    stay as they are.
   </p>
  )
 } else if (pending.kind === 'delete') {
  const target = pending.preset
  title = 'Delete ' + target.name + '?'
  action = 'Delete preset'
  danger = true
  payload = {action: 'delete', presetId: target.id}
  done = 'Deleted ' + target.name
  failure = 'Could not delete ' + target.name + '. The preset was kept.'
  if (target.builtin) blocked = 'Built-in presets are protected.'
  body = (
   <p className="tp-note">
    This permanently removes the preset from the library. Projects that applied it keep their current working teams and settings
    {source?.id === target.id ? ', including ' + project + ', which becomes an unsaved custom team' : ''}. Deleted presets cannot be restored, but you can save
    a working team as a new preset.
   </p>
  )
 } else if (pending.kind === 'import') {
  const imported = pending.team
  subject = imported
  const lost = restrictionLoss(team, imported)
  title = 'Add imported preset'
  action = 'Add to library'
  // A new custom library entry with a fresh id. Nothing is applied, so no confirmation is sent.
  payload = {action: 'import', team: {name: name.trim(), ...plainTeam(imported)}}
  done = 'Added ' + name.trim() + ' to the preset library'
  failure = 'Could not add the imported preset. The library was not changed.'
  blocked = sizeError(imported)
  body = (
   <>
    <p className="tp-note">
     Source · {pending.origin}. Only team settings were read. Credentials, identifiers, provider settings and other data are discarded. Adding it does not
     change any project or enable any model provider. Preview and apply it separately to use it.
    </p>
    {lost.length > 0 && (
     <p className="tp-note gold">
      Applying this preset to {project} later would loosen protections for {lost.join(', ')}. You will be asked to confirm that separately.
     </p>
    )}
    <details className="tp-more" open>
     <summary>Imported team</summary>
     <Facts team={imported} />
     <TeamTable team={imported} caption="Imported team" />
    </details>
    <details className="tp-more">
     <summary>Differences from the working team</summary>
     <ChangeList changes={diffTeams(team, imported)} empty="Matches the working team." />
    </details>
   </>
  )
 } else {
  title = 'Changes since ' + (source?.name || 'the last preset')
  body = source ? (
   <ChangeList changes={diffTeams(source, team)} empty="No changes." />
  ) : (
   <p className="tp-note">This working team is not linked to a saved preset. Save it to keep it in the library.</p>
  )
 }

 const basis = JSON.stringify([
  pending.kind,
  'preset' in pending ? pending.preset.id : '',
  canonical(team),
  subject ? canonical(subject) : '',
  modified,
  source?.id || '',
  required.map(r => r.key + ':' + r.label)
 ])
 const checked = (key: string) => acks.basis === basis && acks.keys[key] === true
 const acknowledge = (key: string, value: boolean) => setAcks(old => ({basis, keys: {...(old.basis === basis ? old.keys : {}), [key]: value}}))
 const ready = !!payload && !blocked && !nameIssue && required.every(r => checked(r.key))
 async function submit(e: FormEvent) {
  e.preventDefault()
  setTouched(true)
  // `ready` already requires a payload; checking it again lets TypeScript see that.
  if (!ready || busy || !payload) return
  const ok = await run(payload, done, failure)
  // A dialog that closed while the request ran must not close whatever is open now.
  if (ok && alive.current) close()
 }
 const showName = naming && (touched || name !== '') && nameIssue
 return (
  <Dialog title={title} close={close} busy={busy}>
   <form className="stack" onSubmit={submit} noValidate>
    {naming && (
     <div className="stack tp-gap">
      <label htmlFor={nameId}>Preset name</label>
      <input
       id={nameId}
       value={name}
       maxLength={80}
       autoComplete="off"
       spellCheck={false}
       required
       data-autofocus
       aria-invalid={showName ? true : undefined}
       aria-describedby={hintId}
       onChange={e => setName(e.target.value)}
       onBlur={() => setTouched(true)}
      />
      <small id={hintId} className={showName ? 'red' : ''} role={showName ? 'alert' : undefined}>
       {showName || 'Up to 60 characters. Names must be unique.'}
      </small>
     </div>
    )}
    {body}
    {required.length > 0 && (
     <fieldset className="tp-acks">
      <legend>Confirm before continuing</legend>
      {required.map(r => (
       <label key={r.key} className="row tp-ack">
        <input type="checkbox" checked={checked(r.key)} disabled={busy} onChange={e => acknowledge(r.key, e.target.checked)} />
        <span>{r.label}</span>
       </label>
      ))}
     </fieldset>
    )}
    {blocked && (
     <p className="tp-note gold" role="status">
      {blocked}
     </p>
    )}
    <div className="row end tp-dialog-actions">
     <button type="button" disabled={busy} onClick={close}>
      {payload ? 'Cancel' : 'Close'}
     </button>
     {payload && (
      <button type="submit" className={danger ? 'danger tp-strong' : 'primary'} disabled={!ready || busy}>
       {busy ? 'Working…' : action}
      </button>
     )}
    </div>
   </form>
  </Dialog>
 )
}

function download(name: string, team: Team) {
 const {team: clean, errors} = sanitizeTeam(plainTeam(team), [])
 if (!clean) return errors
 // Exports must be importable again within the server's wrapped request limit.
 const tooLarge = sizeError(clean)
 if (tooLarge) return [tooLarge]
 const data = {format: FORMAT, version: 1, name: name.trim().slice(0, 60), exported: new Date().toISOString(), team: clean}
 const content = JSON.stringify(data, null, 2) + '\n'
 if (content.length > MAX_SOURCE) return ['The export file would be too large to import again. Shorten instructions or remove profiles.']
 const file =
  (name
   .trim()
   .toLowerCase()
   .replace(/[^a-z0-9]+/g, '-')
   .replace(/^-+|-+$/g, '')
   .slice(0, 48) || 'team') + '.orbit-team.json'
 const url = URL.createObjectURL(new Blob([content], {type: 'application/json'}))
 const link = document.createElement('a')
 link.href = url
 link.download = file
 link.rel = 'noopener'
 document.body.append(link)
 link.click()
 link.remove()
 setTimeout(() => URL.revokeObjectURL(url), 1500)
 return []
}

export default function TeamPresets() {
 const {db, b, send, online, notify} = useOrbit()
 const headingId = useId(),
  fileId = useId(),
  pasteId = useId()
 const [pending, setPending] = useState<Pending | null>(null)
 const [busy, setBusy] = useState('')
 const [error, setError] = useState('')
 const [details, setDetails] = useState<string[]>([])
 const [status, setStatus] = useState('')
 const [paste, setPaste] = useState('')
 const fileRef = useRef<HTMLInputElement>(null)
 const alive = useAlive()
 // Counts file selections, so only the latest selected file opens an import.
 const reads = useRef(0)
 const project = text(b?.name) || 'this project'
 // A different project starts without the previous project's dialog and messages. Adjusted while
 // rendering, so nothing from the previous project is drawn for the new one.
 const [shownFor, setShownFor] = useState<unknown>(b?.name)
 if (!Object.is(shownFor, b?.name)) {
  setShownFor(b?.name)
  setPending(null)
  setError('')
  setDetails([])
  setStatus('')
 }

 const local = !studio
 const available = Array.isArray(db?.presets)
 const presets: Preset[] = available ? db.presets.map(readPreset).filter((p: Preset | null): p is Preset => !!p) : []
 const choices: Choice[] = (Array.isArray(db?.models) ? db.models : []).filter(
  (m: any) => m && typeof m.name === 'string' && Array.isArray(m.levels) && m.levels.length
 )
 const working = readTeam(b?.team)
 const team: Team =
  working || readTeam({model: db?.model, effort: db?.effort, coordinator: db?.coordinator || {model: db?.model, effort: db?.effort}, profiles: db?.profiles})
 if (!working && team && !team.coordinator.model) team.coordinator = {...team.coordinator, model: team.model, effort: team.effort}
 const activeId = working ? teamPresetId(b.team) : ''
 const source = presets.find(p => p.id === activeId) || null
 const modified = !source || canonical(source) !== canonical(team)
 const changes = source && modified ? diffTeams(source, team) : []
 const fallback = presets.find(p => p.id === DEFAULT_ID) || null
 const remoteName = text(b?.team?.name) || text(b?.preset)
 // Library actions need the updated engine. Actions on the working team also need b.team.
 const libraryDisabled = !local || !online || !available || !!busy
 const disabled = libraryDisabled || !working
 const activeName = source?.name || (working ? remoteName || 'Custom team' : 'Global settings')
 // The working team still names a preset that is no longer in the library, for example after deletion.
 const orphan = available && !!working && !!activeId && !source
 // Dialogs always show the current library version of their preset and close if it disappears.
 const presetIds = presets.map(p => p.id).join('\n')
 const livePending: Pending | null =
  pending && 'preset' in pending ? {...pending, preset: presets.find(p => p.id === pending.preset.id) || pending.preset} : pending
 useEffect(() => {
  if (pending && 'preset' in pending && available && !presetIds.split('\n').includes(pending.preset.id)) setPending(null)
 }, [pending, presetIds, available])

 // Results of a request or file read can arrive after the panel closed. They are dropped then.
 function fail(message: string, list: string[] = []) {
  if (!alive.current) return
  setStatus('')
  setError(message)
  setDetails(list)
 }
 const run: Run = async (payload, done, failure) => {
  if (busy || libraryDisabled) return false
  if (['apply', 'reset', 'save'].includes(String(payload.action)) && !working) {
   fail(failure + ' This project has no working team yet.')
   return false
  }
  // send() wraps the payload as {...payload,board,op}. Measure that exact request against server.mjs's cap.
  const size = JSON.stringify({...payload, board: b?.name, op: 'preset'}).length
  if (size > MAX_REQUEST) {
   fail(failure + ' The request is too large: ' + size.toLocaleString() + ' of ' + limitText + ' characters. Shorten instructions or remove profiles.')
   return false
  }
  setBusy(String(payload.action))
  setError('')
  setDetails([])
  setStatus('')
  try {
   const result = await send('preset', payload)
   if (!result) {
    fail(failure + ' See the notification for details.')
    return false
   }
   if (result.error) {
    fail(failure + ' ' + String(result.error))
    return false
   }
   if (alive.current) setStatus(done)
   notify(done)
   return true
  } catch (e) {
   fail(failure + ' ' + (messageOf(e) || ''))
   return false
  } finally {
   if (alive.current) setBusy('')
  }
 }
 function open(next: Pending) {
  setError('')
  setDetails([])
  setPending(next)
 }
 function startImport(source: string, origin: string) {
  const result = parseImport(source, choices)
  if (!result.team) return fail('Import rejected. Fix the following and try again.', result.errors)
  open({kind: 'import', team: result.team, name: uniqueName(result.name || 'Imported team', presets), origin})
 }
 async function readFile(e: ChangeEvent<HTMLInputElement>) {
  const file = e.target.files?.[0]
  e.target.value = ''
  if (!file) return
  reads.current += 1
  const own = reads.current
  if (file.size > MAX_FILE_BYTES)
   return fail('Import rejected. The file is too large. Team presets must fit Nexus’s ' + limitText + '-character request limit.')
  let content = ''
  try {
   content = await file.text()
  } catch {
   if (reads.current === own) fail('Could not read ' + file.name + '.')
   return
  }
  if (reads.current === own && alive.current) startImport(content, file.name)
 }
 function duplicate(preset: Preset) {
  const {team: clean, errors} = sanitizeTeam(plainTeam(preset), choices)
  if (!clean) return fail('Could not duplicate ' + preset.name + '.', errors)
  open({kind: 'import', team: clean, name: uniqueName(preset.name + ' copy', presets), origin: 'Duplicate of ' + preset.name})
 }
 function exportTeam(name: string, value: Team) {
  const errors = download(name, value)
  if (errors.length) return fail('Export blocked. Fix the following in Role settings first.', errors)
  setError('')
  setDetails([])
  setStatus('Exported ' + name + ' without credentials or project data')
 }

 const badge = !available ? (
  <span className="tp-badge">Unavailable</span>
 ) : modified ? (
  <span className="tp-badge" data-tone="modified">
   <AlertCircle aria-hidden="true" />
   {source ? 'Modified' : 'Unsaved'}
  </span>
 ) : (
  <span className="tp-badge" data-tone="active">
   <CheckCircle2 aria-hidden="true" />
   Saved
  </span>
 )
 const header = (
  <div className="row spread tp-head">
   <div className="stack tp-gap">
    <h2 id={headingId} className="row">
     <Layers aria-hidden="true" />
     Team presets
    </h2>
    <small>Coordinator, worker and reviewer models, efforts, Mixed routing, roles, prompts, overrides, restrictions and scopes for {project}.</small>
   </div>
  </div>
 )

 if (!local)
  return (
   <section className="team-presets stack" aria-labelledby={headingId}>
    {header}
    <div className="tp-current stack tp-gap" role="status">
     <div className="row tp-wrap">
      <b>Active · {available ? activeName : remoteName || 'Unknown'}</b>
      {available && working && badge}
     </div>
     <p className="tp-note tp-icon">
      <Lock aria-hidden="true" />
      Remote access shows the active preset only. Open Nexus on This PC to preview, apply, save, import or export team presets.
     </p>
    </div>
   </section>
  )

 return (
  <section className="team-presets stack" aria-labelledby={headingId} aria-busy={!!busy}>
   {header}
   {!available && (
    <p className="tp-note gold" role="status">
     Team presets need the updated Nexus engine on this PC. You can still export the current global team.
    </p>
   )}
   {available && !working && (
    <p className="tp-note gold" role="status">
     This project has no working team yet. Restart Nexus on this PC to finish the update.
    </p>
   )}
   {!online && (
    <p className="tp-note gold" role="status">
     Waiting for Nexus to reconnect…
    </p>
   )}

   <div className="tp-current stack" aria-label="Working team">
    <div className="row spread tp-wrap">
     <div className="stack tp-gap">
      <span className="tp-eyebrow">Working team · {project}</span>
      <div className="row tp-wrap">
       <b className="tp-name">{activeName}</b>
       {badge}
      </div>
     </div>
     {source && modified && (
      <button type="button" onClick={() => open({kind: 'review'})}>
       Review {plural(changes.length, 'change')}
      </button>
     )}
    </div>
    {team && <Facts team={team} />}
    <small>
     {orphan
      ? 'The preset this team came from is no longer in the library. Its settings are unchanged. Save it as a new preset to keep them.'
      : !source && working
        ? 'Not linked to a saved preset. Save it to keep these settings.'
        : source && modified
          ? 'Edits made in Role settings are not saved to ' + source.name + ' yet.'
          : 'Edit model overrides, prompts and scopes in Role settings below. Changes apply to new work.'}
     {b?.runs?.some((r: any) => r.live) ? ' Running agents keep their current settings.' : ''}
    </small>
    <div className="tp-actions">
     {source && !source.builtin && modified && (
      <button type="button" className="primary" disabled={disabled} onClick={() => open({kind: 'update', preset: source})}>
       <Save />
       Update {source.name}
      </button>
     )}
     <button type="button" className={source && !source.builtin && modified ? '' : 'primary'} disabled={disabled} onClick={() => open({kind: 'saveAs'})}>
      <Save />
      Save as new preset
     </button>
     <button
      type="button"
      disabled={disabled || !fallback || (source?.id === DEFAULT_ID && !modified)}
      onClick={() => fallback && open({kind: 'reset', preset: fallback})}>
      <RotateCcw />
      Reset to Default
     </button>
     <button type="button" disabled={!team || !!busy} onClick={() => exportTeam(activeName + (modified && source ? ' (modified)' : ''), team)}>
      <Download />
      Export
     </button>
    </div>
    {source?.builtin && modified && <small>Built-in presets are protected. Save as a new preset to keep these changes.</small>}
   </div>

   {available && (
    <Fold pref="profiles.library" title="Team library" count={presets.length} hint="Ready-made and saved teams to apply, copy, export or import">
     <ul className="tp-list" aria-label="Preset library">
      {presets.map(p => {
       const active = source?.id === p.id
       return (
        <li key={p.id} className="tp-item" data-active={active ? 'true' : undefined}>
         <div className="stack tp-gap">
          <div className="row tp-wrap">
           <b className="tp-name">{p.name}</b>
           {p.builtin ? (
            <span className="tp-badge">
             <Lock aria-hidden="true" />
             Built-in
            </span>
           ) : (
            <span className="tp-badge">Custom</span>
           )}
           {active && (
            <span className="tp-badge" data-tone="active">
             Active{modified ? ' · modified' : ''}
            </span>
           )}
          </div>
          <Facts team={p} />
         </div>
         <div className="tp-actions" role="group" aria-label={'Actions for ' + p.name}>
          <button type="button" className={active && !modified ? '' : 'primary'} disabled={disabled} onClick={() => open({kind: 'apply', preset: p})}>
           {active && !modified ? 'Preview' : 'Preview & apply'}
          </button>
          <button type="button" disabled={libraryDisabled} onClick={() => duplicate(p)} aria-label={'Duplicate ' + p.name}>
           <Copy />
           Duplicate
          </button>
          <button type="button" disabled={!!busy} onClick={() => exportTeam(p.name, p)} aria-label={'Export ' + p.name}>
           <Download />
           Export
          </button>
          {!p.builtin && (
           <>
            <button type="button" disabled={libraryDisabled} onClick={() => open({kind: 'rename', preset: p})} aria-label={'Rename ' + p.name}>
             <PencilLine />
             Rename
            </button>
            <button
             type="button"
             className="danger"
             disabled={libraryDisabled}
             onClick={() => open({kind: 'delete', preset: p})}
             aria-label={'Delete ' + p.name}>
             <Trash2 />
             Delete
            </button>
           </>
          )}
         </div>
        </li>
       )
      })}
      {!presets.length && (
       <li className="tp-item">
        <span className="muted">No presets yet.</span>
       </li>
      )}
     </ul>
     <div className="tp-import stack tp-gap">
      <h3>Import</h3>
      <small>
       Only team settings are read: models, efforts, Mixed routing, roles, prompts, overrides, restrictions, scopes and runtimes. Credentials, project paths and
       other data are discarded. Teams need exactly one Coordinator, Developer and Reviewer profile. Imports are added as new custom presets and are not
       applied.
      </small>
      <div className="tp-actions">
       <input ref={fileRef} id={fileId} className="tp-sr" type="file" accept=".json,application/json" tabIndex={-1} aria-hidden="true" onChange={readFile} />
       <button type="button" disabled={libraryDisabled} onClick={() => fileRef.current?.click()}>
        <Upload />
        Import JSON file
       </button>
      </div>
      <details>
       <summary>Paste JSON instead</summary>
       <div className="stack tp-gap">
        <label htmlFor={pasteId}>Preset JSON</label>
        <textarea
         id={pasteId}
         rows={6}
         spellCheck={false}
         value={paste}
         maxLength={MAX_SOURCE}
         disabled={libraryDisabled}
         onChange={e => setPaste(e.target.value)}
        />
        <div className="row end">
         <button type="button" disabled={libraryDisabled || !paste.trim()} onClick={() => startImport(paste, 'Pasted JSON')}>
          Check import
         </button>
        </div>
       </div>
      </details>
     </div>
    </Fold>
   )}

   <div aria-live="polite" className="tp-live">
    {status && (
     <p className="tp-note tp-icon green">
      <CheckCircle2 aria-hidden="true" />
      {status}
     </p>
    )}
   </div>
   {error && (
    <div className="tp-error" role="alert">
     <p>
      <AlertCircle aria-hidden="true" />
      {error}
     </p>
     {details.length > 0 && (
      <ul>
       {details.map(item => (
        <li key={item}>{item}</li>
       ))}
      </ul>
     )}
    </div>
   )}

   {livePending && team && (
    <PresetDialog
     key={livePending.kind + ('preset' in livePending ? ':' + livePending.preset.id : '')}
     pending={livePending}
     team={team}
     source={source}
     modified={modified}
     presets={presets}
     project={project}
     busy={!!busy}
     close={() => setPending(null)}
     run={run}
    />
   )}
  </section>
 )
}
