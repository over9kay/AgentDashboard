// Claude routing ids shared by the engine and the browser. Pure data and functions only: no imports.
// A family id (claude-opus) lets Claude Code pick the family's current model. A version id
// (claude-opus-5-6) requests exactly that version and accepts only it or its dated snapshot.

export const CLAUDE_FAMILIES: readonly string[] = Object.freeze(['claude-sonnet', 'claude-opus', 'claude-fable'])
// The built-in exact versions, in the order they are offered.
export const CLAUDE_VERSIONS: readonly string[] = Object.freeze([
 'claude-sonnet-5-6',
 'claude-sonnet-5-5',
 'claude-opus-5-6',
 'claude-opus-5-5',
 'claude-opus-5',
 'claude-fable-5-2',
 'claude-fable-5-1',
 'claude-fable-5'
])
// Most additional versions a local list can offer.
export const MAX_LOCAL_VERSIONS = 16

const MAX_ID = 64
const LABELS: Record<string, string> = {'claude-sonnet': 'Claude Sonnet', 'claude-opus': 'Claude Opus', 'claude-fable': 'Claude Fable'}
// One family followed by 1 to 4 decimal segments of at most 8 digits without a leading zero.
const VERSION = /^(claude-sonnet|claude-opus|claude-fable)((?:-(?:0|[1-9][0-9]{0,7})){1,4})$/
const DATE = /^[0-9]{8}$/

export type ClaudeId = {family: string; kind: 'family' | 'version'; version: string[]; date: string}

export function isClaudeFamily(id: unknown): id is string {
 return typeof id === 'string' && CLAUDE_FAMILIES.includes(id)
}
export function isClaudeVersion(id: unknown): id is string {
 return typeof id === 'string' && id.length <= MAX_ID && VERSION.test(id)
}
// A last segment of exactly 8 digits is the snapshot date and is not part of the version.
export function parseClaude(id: unknown): ClaudeId | null {
 if (isClaudeFamily(id)) return {family: id, kind: 'family', version: [], date: ''}
 if (!isClaudeVersion(id)) return null
 const match = VERSION.exec(id)
 if (!match) return null
 const segments = match[2].slice(1).split('-')
 const last = segments[segments.length - 1]
 const date = DATE.test(last) ? last : ''
 return {family: match[1], kind: 'version', version: date ? segments.slice(0, -1) : segments, date}
}
// The exact-version rule: the identical id, or for an undated request that id followed by one snapshot date.
// Strings are compared as they are, so 5-6 never matches 5-06 or 5-60.
export function sameVersion(requested: string, reported: unknown): boolean {
 const parsed = parseClaude(requested)
 if (!parsed || parsed.kind !== 'version' || typeof reported !== 'string') return false
 if (reported === requested) return true
 const prefix = requested + '-'
 return !parsed.date && reported.startsWith(prefix) && DATE.test(reported.slice(prefix.length))
}
export function claudeLabel(id: unknown): string {
 const parsed = parseClaude(id)
 if (!parsed) return ''
 const name = LABELS[parsed.family] + (parsed.version.length ? ' ' + parsed.version.join('.') : '')
 return parsed.date ? name + ' (' + parsed.date + ')' : name
}
// Reads an untrusted list of version ids. Never throws: anything unreadable gives an empty list.
export function readVersionList(value: unknown): string[] {
 try {
  if (!Array.isArray(value)) return []
  const out: string[] = []
  const length = value.length
  for (let i = 0; i < length && out.length < MAX_LOCAL_VERSIONS; i++) {
   const item: unknown = value[i]
   if (isClaudeVersion(item) && !out.includes(item)) out.push(item)
  }
  return out
 } catch {
  return []
 }
}
// The built-in versions followed by the valid local ones that are not built in.
export function claudeVersionIds(local?: unknown): string[] {
 return [...CLAUDE_VERSIONS, ...readVersionList(local).filter(id => !CLAUDE_VERSIONS.includes(id))]
}
