// Pure integration queue decisions for Nexus 3.8: waiting order, batch planning, admission after staging and splitting a failed group.
// Side-effect free and unused until the train driver wires it in. Every function returns new values and never mutates its inputs.
// Every doubtful case resolves towards integrating less work together, never more.

/** A run waiting to integrate. depends holds the task ids its task depends on directly or transitively; attempts counts rebuilds after a moved base. */
export type Entry = {run: string; task: string; enqueued: number; target: string; mode: string; scope: string; depends: string[]; attempts: number}
/** A staged member with the files it really changed. */
export type Staged = {run: string; task: string; files: string[]}
export type DeferReason = 'dependent' | 'scope-overlap' | 'target' | 'mode' | 'size'
export type Plan = {members: Entry[]; deferred: {run: string; reason: DeferReason}[]}
export type Admission = {ok: true} | {ok: false; reason: 'file-overlap' | 'manifest'}
export type CheckSplit = {culprit: string} | {first: string[]; rest: string[]}
export type RejectSplit = {keep: string[]; rejected: string[]; rebuild: string[]}
export type ConflictAction = {reject: true} | {defer: string}
type Member = Pick<Entry, 'run'>

const MANIFESTS = new Set(
 [
  'package.json',
  'package-lock.json',
  'npm-shrinkwrap.json',
  '.npmrc',
  'yarn.lock',
  'pnpm-lock.yaml',
  'bun.lock',
  'bun.lockb',
  'requirements.txt',
  'requirements-dev.txt',
  'requirements-test.txt',
  'pyproject.toml',
  'go.mod',
  'go.sum',
  'Cargo.toml',
  'Cargo.lock',
  'tsconfig.json',
  'biome.json'
 ].map(name => name.toLowerCase())
)

/** Appends entry unless its run is already queued. */
export function enqueue(queue: readonly Entry[], entry: Entry): Entry[] {
 return queue.some(item => item.run === entry.run) ? [...queue] : [...queue, entry]
}

/** Removes run from the queue at once. */
export function cancel(queue: readonly Entry[], run: string): Entry[] {
 return queue.filter(item => item.run !== run)
}

/** The one-based place of run among waiting entries, or null when it is not waiting. */
export function position(queue: readonly Entry[], run: string): number | null {
 const index = queue.findIndex(item => item.run === run)
 return index < 0 ? null : index + 1
}

/** Puts entries back at the head in the given order, replacing any waiting entry for the same run. Repeated runs in entries keep their first place. */
export function requeueFront(queue: readonly Entry[], entries: readonly Entry[]): Entry[] {
 const runs = new Set<string>()
 const front: Entry[] = []
 for (const entry of entries) {
  if (runs.has(entry.run)) continue
  runs.add(entry.run)
  front.push(entry)
 }
 return [...front, ...queue.filter(item => !runs.has(item.run))]
}

/** True for a dependency manifest, lockfile or check configuration at any depth, by case-insensitive base name. */
export function isManifest(path: string): boolean {
 if (typeof path !== 'string') return false
 const parts = path.replace(/\\/g, '/').replace(/\/+$/, '').split('/')
 return MANIFESTS.has(parts[parts.length - 1].trim().toLowerCase())
}

/**
 * A lower-case path with '/' separators and no leading './', leading '/' or trailing '/'.
 * A wildcard cuts the path back to the folder before it, so 'tests/*.ts' covers 'tests'. The empty result is the repository root and overlaps everything.
 */
function normalise(path: string): string {
 let value = path.trim().replace(/\\/g, '/').toLowerCase()
 const wild = value.search(/[*?]/)
 if (wild >= 0) value = value.slice(0, value.lastIndexOf('/', wild) + 1)
 value = value
  .replace(/\/{2,}/g, '/')
  .replace(/^(?:\.?\/)+/, '')
  .replace(/\/+$/, '')
 return value === '.' ? '' : value
}

/**
 * The normalised non-blank paths of list, or null when list is not an array of strings.
 * The records may come from any-typed board and run data, so a malformed list is unknown work and callers treat it as overlapping everything.
 */
function paths(list: unknown): string[] | null {
 if (!Array.isArray(list)) return null
 const out: string[] = []
 for (const path of list) {
  if (typeof path !== 'string') return null
  if (path.trim() !== '') out.push(normalise(path))
 }
 return out
}

function covers(one: string, two: string) {
 return one === '' || two === '' || one === two || two.startsWith(one + '/') || one.startsWith(two + '/')
}

/**
 * True when any path of a equals, or is a folder prefix of, a path in b or the other way round. Case-insensitive, with backslashes read as '/'.
 * A list that is not an array of strings overlaps everything.
 */
export function overlaps(a: readonly string[], b: readonly string[]): boolean {
 const left = paths(a)
 const right = paths(b)
 if (left === null || right === null) return true
 return left.some(one => right.some(two => covers(one, two)))
}

/** The declared scope paths, split on commas, semicolons and newlines like every other scope parser, or null when scope is not a string. */
function scopeOf(entry: Entry): string[] | null {
 const scope: unknown = entry.scope
 return typeof scope === 'string' ? scope.split(/[,;\n]/).filter(path => path.trim() !== '') : null
}

/** The task ids entry depends on, or null when depends is not an array of strings. */
function dependsOf(entry: Entry): string[] | null {
 const list: unknown = entry.depends
 return Array.isArray(list) && list.every(id => typeof id === 'string') ? list : null
}

/** Two entries are related when they are runs of the same task or either task depends on the other. Malformed tasks or dependencies count as related. */
function related(one: Entry, two: Entry) {
 const mine = dependsOf(one)
 const theirs = dependsOf(two)
 if (mine === null || theirs === null || typeof one.task !== 'string' || typeof two.task !== 'string') return true
 return one.task === two.task || mine.includes(two.task) || theirs.includes(one.task)
}

function refuse(head: Entry, members: readonly Entry[], skipped: readonly Entry[], entry: Entry, limit: number): DeferReason | null {
 if (entry.target !== head.target) return 'target'
 if (entry.mode !== 'verified' || head.mode !== 'verified') return 'mode'
 // A skipped entry ahead counts too, so a dependent pair never changes its relative order.
 if (members.some(other => related(other, entry)) || skipped.some(other => related(other, entry))) return 'dependent'
 const scope = scopeOf(entry)
 for (const other of members) {
  const theirs = scopeOf(other)
  // A scope that is not a string is unknown and overlaps every member.
  if (scope === null || theirs === null) return 'scope-overlap'
  if (scope.length > 0 && theirs.length > 0 && overlaps(scope, theirs)) return 'scope-overlap'
 }
 if (members.length >= limit) return 'size'
 return null
}

/**
 * The next group in queue order. The head is always the first member, so nothing starves.
 * A later entry joins only with the head's target, mode 'verified' for both, no dependency on or from a chosen or skipped earlier task,
 * no overlap between declared scopes and room below size. A size below 1 or not a number counts as 1.
 */
export function planBatch(queue: readonly Entry[], {size}: {size: number}): Plan {
 if (queue.length === 0) return {members: [], deferred: []}
 const limit = size >= 1 ? Math.floor(size) : 1
 const [head, ...later] = queue
 const members = [head]
 const skipped: Entry[] = []
 const deferred: Plan['deferred'] = []
 for (const entry of later) {
  const reason = refuse(head, members, skipped, entry, limit)
  if (reason === null) members.push(entry)
  else {
   skipped.push(entry)
   deferred.push({run: entry.run, reason})
  }
 }
 return {members, deferred}
}

/**
 * The check after staging: next joins the chosen members only when its real files overlap none of theirs and no manifest is involved, so a manifest change always integrates alone.
 * When chosen is not empty, files that are not an array of strings on either side are unknown and refused as a file overlap.
 */
export function admits(chosen: readonly Staged[], next: Staged): Admission {
 if (chosen.length === 0) return {ok: true}
 const taken: string[] = []
 for (const member of chosen) {
  const files = paths(member.files)
  if (files === null) return {ok: false, reason: 'file-overlap'}
  taken.push(...files)
 }
 const mine = paths(next.files)
 if (mine === null || mine.some(one => taken.some(two => covers(one, two)))) return {ok: false, reason: 'file-overlap'}
 if (next.files.some(isManifest) || chosen.some(member => member.files.some(isManifest))) return {ok: false, reason: 'manifest'}
 return {ok: true}
}

/** After a failed combined check: one member is the culprit, more are retried as two smaller groups, first then rest. No members gives two empty groups. */
export function splitOnCheck(members: readonly Member[]): CheckSplit {
 const runs = members.map(member => member.run)
 if (runs.length === 1) return {culprit: runs[0]}
 const half = Math.ceil(runs.length / 2)
 return {first: runs.slice(0, half), rest: runs.slice(half)}
}

/** keep stays chained on the same commits, rejected lists the culprits in member order and rebuild is every other run after the first culprit. */
export function splitOnReject(members: readonly Member[], culprits: readonly string[]): RejectSplit {
 const runs = members.map(member => member.run)
 const bad = new Set(culprits)
 const index = runs.findIndex(run => bad.has(run))
 if (index < 0) return {keep: runs, rejected: [], rebuild: []}
 return {keep: runs.slice(0, index), rejected: runs.filter(run => bad.has(run)), rebuild: runs.slice(index).filter(run => !bad.has(run))}
}

/** The head conflicts with the real branch tip and is rejected as in 3.7. A later member only conflicts with work ahead of it and is retried after that work lands. */
export function onConflict(members: readonly Member[], run: string): ConflictAction {
 return members.length > 0 && members[0].run === run ? {reject: true} : {defer: run}
}
