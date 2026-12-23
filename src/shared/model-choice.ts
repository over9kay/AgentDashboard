// How the model selects group and explain the engine's choices, and what a run's record says about the model that ran.
// Labels and grouping only: the engine validates every choice. Pure: no React and no DOM. Input is read leniently and nothing throws.
import {claudeLabel, isClaudeFamily, parseClaude, sameVersion} from './claude-models.ts'

export type ModelGroup = {key: 'other' | 'family' | 'version'; label: string; items: {name: string; levels: string[]}[]}
export type ModelEvidence = {
 requested: string
 reported: string
 kind: 'exact' | 'snapshot' | 'family' | 'reported' | 'mismatch' | 'requested' | 'none'
 text: string
}

const MODEL_ID = /^[\w.:-]{1,128}$/
const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null

// One field of an untrusted record. A getter that throws counts as a missing field.
function read(value: unknown, key: string | number): unknown {
 try {
  return isRecord(value) ? value[key] : undefined
 } catch {
  return undefined
 }
}
// A copy of an untrusted list. Entries that cannot be read become undefined.
function entries(value: unknown): unknown[] {
 try {
  return Array.isArray(value) ? Array.from({length: value.length}, (_, i) => read(value, i)) : []
 } catch {
  return []
 }
}
const modelId = (value: unknown) => (typeof value === 'string' && MODEL_ID.test(value) ? value : '')
const label = (id: string) => claudeLabel(id) || id
// The model id the provider itself reported. A record that only repeats the request does not count.
function providerModel(run: unknown): string {
 const actual = read(run, 'actual')
 return read(actual, 'modelSource') === 'provider' ? modelId(read(actual, 'model')) : ''
}

// The engine's list in three groups, each in the engine's order. Empty groups are left out.
export function modelGroups(models: unknown): ModelGroup[] {
 const other: ModelGroup = {key: 'other', label: '', items: []}
 const family: ModelGroup = {key: 'family', label: 'Claude · follows Claude Code', items: []}
 const version: ModelGroup = {key: 'version', label: 'Claude · exact version', items: []}
 for (const entry of entries(models)) {
  const name = read(entry, 'name')
  const levels = entries(read(entry, 'levels')).filter((level): level is string => typeof level === 'string' && level !== '')
  if (typeof name !== 'string' || !name || !levels.length) continue
  const kind = parseClaude(name)?.kind
  const group = kind === 'family' ? family : kind === 'version' ? version : other
  group.items.push({name, levels})
 }
 return [other, family, version].filter(group => group.items.length)
}

// The version a family id last ran as. The board lists the newest run first.
export function lastResolved(runs: unknown, family: string): string {
 if (!isClaudeFamily(family)) return ''
 for (const run of entries(runs)) {
  if (read(run, 'model') !== family) continue
  const reported = providerModel(run)
  const parsed = parseClaude(reported)
  if (parsed?.kind === 'version' && parsed.family === family) return reported
 }
 return ''
}

export function choiceNote(model: string, runs: unknown): string {
 const parsed = parseClaude(model)
 if (!parsed) return ''
 if (parsed.kind === 'version') return 'Exact version: the run fails if Claude Code reports another version.'
 const last = claudeLabel(lastResolved(runs, parsed.family))
 return 'Follows Claude Code: runs on the version Claude Code maps this name to.' + (last ? ' Last ran as ' + last + ' in this project.' : '')
}

// The notice for an exact Claude version the hosting site's Remote allow-list refused with HTTP 400.
// Empty for every other answer, which keeps its own message.
export function remoteRefusal(op: string, model: unknown, status: unknown): string {
 if (status !== 400 || (op !== 'coordinator' && op !== 'workerModel') || parseClaude(model)?.kind !== 'version') return ''
 return "This site's Remote mode accepts Claude families only. Choose an exact version in This PC mode."
}

// Compares the model a run asked for with the one its provider reported.
export function modelEvidence(run: unknown): ModelEvidence {
 const requested = modelId(read(run, 'model'))
 const reported = providerModel(run)
 if (!requested) return {requested, reported, kind: 'none', text: ''}
 if (!reported) return {requested, reported, kind: 'requested', text: ''}
 const wanted = parseClaude(requested)
 const got = parseClaude(reported)
 if (wanted?.kind === 'version' && sameVersion(requested, reported)) {
  if (requested === reported) return {requested, reported, kind: 'exact', text: 'Exact version confirmed'}
  return {requested, reported, kind: 'snapshot', text: 'Exact version confirmed · snapshot ' + (got?.date || '')}
 }
 if (wanted?.kind === 'family' && got?.kind === 'version' && got.family === wanted.family) {
  return {requested, reported, kind: 'family', text: 'Followed Claude Code · ran as ' + label(reported)}
 }
 if (requested === reported && !requested.startsWith('claude-')) return {requested, reported, kind: 'reported', text: ''}
 return {requested, reported, kind: 'mismatch', text: 'Requested ' + label(requested) + ' · provider reported ' + label(reported)}
}
