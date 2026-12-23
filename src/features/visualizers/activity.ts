// Pure, deterministic transformations behind the Activity visualizer.
// Everything is derived from recorded board tasks, runs and events. Missing, malformed or
// redacted values stay unknown. Nothing here invents timings, line counts or communication.

import {PHASES} from '../../shared/delivery.ts'

export type RoleGroup = 'build' | 'research' | 'review' | 'coord' | 'other'
export type LinkType = 'dependency' | 'parent' | 'review' | 'inspection' | 'shared'
export type SegmentKind = 'start' | 'work' | 'wait' | 'review' | 'test' | 'phase' | 'unrecorded'
export type Measure = 'measured' | 'partial' | 'unknown' | 'events' | 'aggregate'

export const LIMITS = {
 tasks: 400,
 runs: 240,
 events: 400,
 filesPerRun: 200,
 nodes: 36,
 links: 120,
 rows: 24,
 tiles: 48,
 contributors: 12,
 sharedNodesPerPath: 8,
 sharedPaths: 6
}
export type Limits = typeof LIMITS

export const GROUPS: {id: RoleGroup; label: string}[] = [
 {id: 'build', label: 'Builders'},
 {id: 'research', label: 'Researchers'},
 {id: 'review', label: 'Reviewers'},
 {id: 'coord', label: 'Coordination'},
 {id: 'other', label: 'Other'}
]
export const LINK_TYPES: Record<LinkType, {label: string; legend: string}> = {
 dependency: {label: 'Dependency', legend: 'Prerequisite recorded on the task'},
 parent: {label: 'Parent', legend: 'Parent step recorded on the task'},
 review: {label: 'Reviewer handoff', legend: 'Independent review of a builder run'},
 inspection: {label: 'Worktree inspection', legend: 'Read-only run inside a builder worktree'},
 shared: {label: 'Shared files', legend: 'Same relative path changed in separate worktrees'}
}
const TYPE_RANK: Record<LinkType, number> = {review: 0, inspection: 1, dependency: 2, shared: 3, parent: 4}

export interface Thread {
 id: string
 title: string
 status: string
 kind: string
 thread: boolean
 depends: string[]
 parent: string
 profile: string
 archived: boolean
 retryAt: number | null
 retryRun: string
}
export interface FileEntry {
 path: string
 added: number | null
 removed: number | null
 source: 'fileStats' | 'workingFiles' | 'files'
}
export interface Run {
 id: string
 task: string
 role: string
 group: RoleGroup
 profile: string
 status: string
 phase: string
 live: boolean
 main: boolean
 parentRun: string
 reading: string
 start: number | null
 end: number | null
 last: number | null
 tokens: number | null
 approvals: number
 inconsistent: boolean
 files: FileEntry[]
 hiddenFiles: number
 order: number
}
export interface ActivityEvent {
 seq: number | null
 time: number | null
 type: string
 msg: string
 run: string
 task: string
 order: number
}
// Events indexed per run always have a recorded time.
export interface TimedEvent extends ActivityEvent {
 time: number
}
export interface Model {
 remote: boolean
 tasks: Thread[]
 taskById: Map<string, Thread>
 taskIndex: Map<string, number>
 runs: Run[]
 runById: Map<string, Run>
 events: ActivityEvent[]
 eventsByRun: Map<string, TimedEvent[]>
 hiddenPaths: number
 skipped: number
 truncated: {tasks: number; runs: number; events: number}
 hasOpen: boolean
}

const text = (value: any, max = 240) => (typeof value === 'string' ? value.slice(0, max) : '')
const ident = (value: any) => (typeof value === 'string' && value.length > 0 && value.length <= 200 ? value : '')
export const stamp = (value: any): number | null => (typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : null)
const amount = (value: any): number | null => (typeof value === 'number' && Number.isFinite(value) && value >= 0 ? Math.round(value) : null)
const record = (value: any) => !!value && typeof value === 'object' && !Array.isArray(value)
const maxOf = (a: number | null, b: number | null) => (a == null ? b : b == null ? a : Math.max(a, b))
const minOf = (a: number | null, b: number | null) => (a == null ? b : b == null ? a : Math.min(a, b))
const plural = (n: number, word: string, many = word + 's') => n + ' ' + (n === 1 ? word : many)
const hasTime = (e: ActivityEvent): e is TimedEvent => e.time != null

export function roleGroup(role: any): RoleGroup {
 const r = typeof role === 'string' ? role.toLowerCase() : ''
 if (r === 'builder') return 'build'
 if (r === 'researcher') return 'research'
 if (r === 'reviewer') return 'review'
 if (r === 'coordinator' || r === 'verification') return 'coord'
 return 'other'
}

// Phase labels come from engine logs. Remove anything that looks like a local path.
const PATHLIKE = /(?:file:\/\/\/?|\b[a-z]:[\\/]|\\\\|(?<![\w/:.])~?\/(?=[\w.~-]))[^\s"<>]*/gi
export function scrub(value: any, max = 120) {
 return typeof value === 'string' ? value.replace(PATHLIKE, '[path]').replace(/\s+/g, ' ').trim().slice(0, max) : ''
}

// True when the text holds a C0 control character, U+0000 to U+001F.
function hasControl(value: string) {
 for (let i = 0; i < value.length; i++) if (value.charCodeAt(i) <= 0x1f) return true
 return false
}

// Returns a project-relative path, or null for absolute, escaping, malformed or redacted paths.
export function relativePath(value: any): string | null {
 if (typeof value !== 'string') return null
 let p = value.trim()
 const arrow = p.lastIndexOf(' -> ')
 if (arrow >= 0) p = p.slice(arrow + 4).trim()
 if (p.length >= 2 && p.startsWith('"') && p.endsWith('"')) p = p.slice(1, -1)
 p = p.replaceAll('\\', '/')
 if (!p || p.length > 400 || hasControl(p)) return null
 if (p.startsWith('/') || p.startsWith('~') || /^[a-z][a-z0-9+.-]*:/i.test(p)) return null
 while (p.startsWith('./')) p = p.slice(2)
 p = p.replace(/\/+$/, '')
 if (!p || /^\[.*\]$/.test(p)) return null
 if (p.split('/').some(s => !s || s === '.' || s === '..')) return null
 return p
}

const listOf = (value: any): any[] => (Array.isArray(value) ? value : typeof value === 'string' ? value.split(/\r?\n/) : [])
function extractFiles(r: any, live: boolean, limits: Limits) {
 const out = new Map<string, FileEntry>()
 let hidden = 0
 const add = (raw: any, added: number | null, removed: number | null, source: FileEntry['source']) => {
  const path = relativePath(raw)
  if (!path) {
   if (typeof raw === 'string' && raw.trim()) hidden++
   return
  }
  const prev = out.get(path)
  if (prev) {
   prev.added = prev.added == null || added == null ? null : prev.added + added
   prev.removed = prev.removed == null || removed == null ? null : prev.removed + removed
  } else if (out.size < limits.filesPerRun) out.set(path, {path, added, removed, source})
 }
 const stats = Array.isArray(r.fileStats) ? r.fileStats.filter(record) : []
 if (stats.length) for (const e of stats) add(e.path, amount(e.added), amount(e.removed), 'fileStats')
 else {
  const working = listOf(r.workingFiles),
   committed = listOf(r.files)
  const useWorking = (live && working.length > 0) || !committed.length
  for (const f of useWorking ? working : committed) add(f, null, null, useWorking ? 'workingFiles' : 'files')
 }
 return {files: [...out.values()], hidden}
}

export function normalizeBoard(board: any, remote = false, limits: Limits = LIMITS): Model {
 const b = record(board) ? board : {}
 let skipped = 0,
  hiddenPaths = 0
 const rawTasks = Array.isArray(b.tasks) ? b.tasks : []
 const tasks: Thread[] = [],
  taskById = new Map<string, Thread>(),
  taskIndex = new Map<string, number>()
 // Boards store tasks oldest first. Keep the newest tasks when the board exceeds the limit.
 for (const t of limits.tasks > 0 ? rawTasks.slice(-limits.tasks) : []) {
  const id = record(t) ? ident(t.id) : ''
  if (!id || taskById.has(id)) {
   skipped++
   continue
  }
  const kind = text(t.kind, 40) || 'task'
  const task: Thread = {
   id,
   title: text(t.title, 240).trim() || 'Untitled task',
   status: text(t.status, 40) || 'Unknown',
   kind,
   thread: kind === 'task' || kind === 'verification',
   depends: (Array.isArray(t.depends) ? t.depends : []).map(ident).filter(Boolean).slice(0, 64),
   parent: ident(t.parent),
   profile: text(t.profile, 80),
   archived: !!t.archivedAt,
   retryAt: stamp(t.retryAt),
   retryRun: ident(t.retryRun)
  }
  taskIndex.set(id, tasks.length)
  tasks.push(task)
  taskById.set(id, task)
 }
 const rawRuns = Array.isArray(b.runs) ? b.runs : []
 const runs: Run[] = [],
  runById = new Map<string, Run>()
 for (const r of rawRuns.slice(0, limits.runs)) {
  const id = record(r) ? ident(r.id) : ''
  if (!id || runById.has(id)) {
   skipped++
   continue
  }
  const live = r.live === true,
   start = stamp(r.time)
  let end = live ? null : stamp(r.finished),
   inconsistent = false
  if (end != null && start != null && end < start) {
   end = null
   inconsistent = true
  }
  const files = remote ? {files: [], hidden: 0} : extractFiles(r, live, limits)
  hiddenPaths += files.hidden
  const approvals = Array.isArray(r.approvals) && r.approvals.length ? r.approvals.length : amount(r.approvalCount) || 0
  const run: Run = {
   id,
   task: ident(r.task),
   role: text(r.role, 40),
   group: roleGroup(r.role),
   profile: text(r.profile, 80) || text(r.role, 40) || 'Agent',
   status: text(r.status, 40) || (live ? 'Running' : 'Unknown'),
   phase: scrub(r.phase, 80),
   live,
   main: r.main === true,
   parentRun: ident(r.parentRun),
   reading: ident(r.reading),
   start,
   end,
   last: stamp(r.last),
   tokens: amount(r.tokens),
   approvals,
   inconsistent,
   files: files.files,
   hiddenFiles: files.hidden,
   order: runs.length
  }
  runs.push(run)
  runById.set(id, run)
 }
 const rawEvents = Array.isArray(b.events) ? b.events : []
 const events: ActivityEvent[] = []
 for (const e of rawEvents.slice(0, limits.events)) {
  if (!record(e)) {
   skipped++
   continue
  }
  events.push({
   seq: typeof e.seq === 'number' && Number.isFinite(e.seq) ? e.seq : null,
   time: stamp(e.time),
   type: text(e.type, 24),
   msg: text(e.msg, 400),
   run: ident(e.run),
   task: ident(e.task),
   order: events.length
  })
 }
 // Board events are newest first. Sort ascending by time, then sequence, then original order.
 events.sort((a, c) => (a.time ?? Infinity) - (c.time ?? Infinity) || (a.seq != null && c.seq != null ? a.seq - c.seq : c.order - a.order))
 const eventsByRun = new Map<string, TimedEvent[]>()
 for (const e of events)
  if (e.run && hasTime(e) && runById.has(e.run)) {
   const list = eventsByRun.get(e.run) || []
   list.push(e)
   eventsByRun.set(e.run, list)
  }
 const hasOpen = runs.some(r => r.live || r.status === 'Awaiting approval') || tasks.some(t => t.status === 'Retrying' && !!t.retryRun)
 return {
  remote,
  tasks,
  taskById,
  taskIndex,
  runs,
  runById,
  events,
  eventsByRun,
  hiddenPaths,
  skipped,
  hasOpen,
  truncated: {
   tasks: Math.max(0, rawTasks.length - limits.tasks),
   runs: Math.max(0, rawRuns.length - limits.runs),
   events: Math.max(0, rawEvents.length - limits.events)
  }
 }
}

// ---------------------------------------------------------------- Scope

export interface Scope {
 all: boolean
 requested: string[]
 focus: Set<string>
 context: Set<string>
 missing: string[]
}

export function resolveScope(model: Model, scope: any): Scope {
 const requested = [
  ...new Set(
   (Array.isArray(scope) ? scope : [])
    .filter(s => typeof s === 'string')
    .map(s => s.trim())
    .filter(Boolean)
  )
 ].slice(0, 200) as string[]
 const out: Scope = {all: !requested.length, requested, focus: new Set(), context: new Set(), missing: []}
 if (out.all) return out
 for (const id of requested) {
  if (model.taskById.has(id) || model.runs.some(r => r.task === id)) out.focus.add(id)
  else {
   const r = model.runById.get(id)
   if (r?.task) out.focus.add(r.task)
   else out.missing.push(id)
  }
 }
 const add = (id: string) => {
  const t = id && !out.focus.has(id) ? model.taskById.get(id) : undefined
  if (t?.thread && !t.archived) out.context.add(id)
 }
 for (const t of model.tasks) {
  if (out.focus.has(t.id)) {
   t.depends.forEach(add)
   add(t.parent)
  } else if (t.depends.some(d => out.focus.has(d)) || out.focus.has(t.parent)) add(t.id)
 }
 if (!model.remote) {
  const paths = new Set<string>()
  for (const r of model.runs) if (out.focus.has(r.task)) for (const f of r.files) paths.add(f.path)
  if (paths.size) for (const r of model.runs) if (r.task && !out.focus.has(r.task) && r.files.some(f => paths.has(f.path))) add(r.task)
 }
 return out
}
export const isFocus = (scope: Scope, task: string) => scope.all || scope.focus.has(task)
export function runVisible(model: Model, scope: Scope, r: Run) {
 if (!r.task) return scope.all
 const t = model.taskById.get(r.task)
 if (scope.all) return !t?.archived
 return scope.focus.has(r.task) || (scope.context.has(r.task) && !t?.archived)
}

// ---------------------------------------------------------------- Thread flow

export interface FlowNode {
 key: string
 task: string
 group: RoleGroup
 label: string
 roles: string[]
 profiles: string[]
 runs: string[]
 live: boolean
 status: string
 start: number | null
 last: number | null
 noRuns: boolean
 focus: boolean
 approvals: number
}
export interface FlowLink {
 key: string
 type: LinkType
 source: string
 target: string
 label: string
 live: boolean
 count: number
 paths: string[]
 pathCount: number
 focus: boolean
 runs: string[]
 start: number | null
 end: number | null
}
export interface Flow {
 nodes: FlowNode[]
 links: FlowLink[]
 omittedNodes: number
 omittedLinks: number
}

function nodeLabel(model: Model, r: Run) {
 if (!r.task) return r.role === 'Coordinator' ? 'Project planning' : 'Project activity'
 return model.taskById.get(r.task)?.title || 'Task not on this board'
}

export function buildFlow(model: Model, scope: Scope, limits: Limits = LIMITS): Flow {
 const nodes = new Map<string, FlowNode>(),
  runNode = new Map<string, string>()
 const runs = model.runs.filter(r => runVisible(model, scope, r))
 for (const r of runs) {
  const key = (r.task || 'project') + '|' + r.group
  let n = nodes.get(key)
  if (!n) {
   n = {
    key,
    task: r.task,
    group: r.group,
    label: nodeLabel(model, r),
    roles: [],
    profiles: [],
    runs: [],
    live: false,
    status: r.status,
    start: null,
    last: null,
    noRuns: false,
    focus: r.task ? isFocus(scope, r.task) : scope.all,
    approvals: 0
   }
   nodes.set(key, n)
  }
  n.runs.push(r.id)
  if (r.role && !n.roles.includes(r.role)) n.roles.push(r.role)
  if (!n.profiles.includes(r.profile)) n.profiles.push(r.profile)
  if (r.live && !n.live) n.status = r.phase || r.status
  n.live ||= r.live
  n.approvals += r.approvals
  n.start = minOf(n.start, r.start)
  n.last = maxOf(n.last, maxOf(r.end, maxOf(r.last, r.start)))
  runNode.set(r.id, key)
 }
 const withNode = new Set([...nodes.values()].map(n => n.task))
 for (const t of model.tasks) {
  if (!t.thread || withNode.has(t.id) || (t.archived && !scope.focus.has(t.id))) continue
  if (!scope.all && !scope.focus.has(t.id) && !scope.context.has(t.id)) continue
  nodes.set(t.id + '|other', {
   key: t.id + '|other',
   task: t.id,
   group: 'other',
   label: t.title,
   roles: [],
   profiles: t.profile ? [t.profile] : [],
   runs: [],
   live: false,
   status: t.status,
   start: null,
   last: null,
   noRuns: true,
   focus: isFocus(scope, t.id),
   approvals: 0
  })
 }
 const primary = new Map<string, string>()
 for (const r of runs) {
  const own = runNode.get(r.id)
  if (own && r.task && r.main && !primary.has(r.task)) primary.set(r.task, own)
 }
 for (const n of nodes.values()) if (n.task && !primary.has(n.task) && n.group === 'build') primary.set(n.task, n.key)
 for (const n of nodes.values()) if (n.task && !primary.has(n.task)) primary.set(n.task, n.key)

 const links = new Map<string, FlowLink>()
 const connect = (type: LinkType, source: string | undefined, target: string | undefined, label: string, run?: Run) => {
  if (!source || !target || source === target) return undefined
  const key = type + ':' + source + '>' + target
  let l = links.get(key)
  if (!l) {
   l = {key, type, source, target, label, live: false, count: 0, paths: [], pathCount: 0, focus: true, runs: [], start: null, end: null}
   links.set(key, l)
  }
  l.count++
  if (run) {
   l.runs.push(run.id)
   l.live ||= run.live
   l.start = minOf(l.start, run.start)
   l.end = maxOf(l.end, run.live ? null : run.end)
  }
  return l
 }
 for (const t of model.tasks) {
  const own = primary.get(t.id)
  if (!own) continue
  for (const d of t.depends) connect('dependency', primary.get(d), own, LINK_TYPES.dependency.label)
  if (t.parent) connect('parent', primary.get(t.parent), own, LINK_TYPES.parent.label)
 }
 for (const r of runs) {
  if (r.parentRun) connect('review', runNode.get(r.parentRun), runNode.get(r.id), r.role === 'Reviewer' ? LINK_TYPES.review.label : 'Child run handoff', r)
  if (r.reading) connect('inspection', runNode.get(r.reading), runNode.get(r.id), LINK_TYPES.inspection.label, r)
 }
 if (!model.remote) {
  const byPath = new Map<string, Map<string, boolean>>()
  for (const r of runs) {
   const key = runNode.get(r.id)
   if (!key) continue
   for (const f of r.files) {
    const touch = byPath.get(f.path) || new Map<string, boolean>()
    touch.set(key, touch.get(key) || (r.live && f.source === 'workingFiles'))
    byPath.set(f.path, touch)
   }
  }
  const paths = [...byPath.keys()].sort()
  for (const path of paths) {
   const touch = byPath.get(path)
   if (!touch) continue
   const keys = [...touch.keys()].sort().slice(0, limits.sharedNodesPerPath)
   for (let i = 0; i < keys.length; i++)
    for (let j = i + 1; j < keys.length; j++) {
     const a = nodes.get(keys[i]),
      c = nodes.get(keys[j])
     if (!a || !c || a.task === c.task) continue
     const l = connect('shared', a.key, c.key, LINK_TYPES.shared.label)
     if (!l) continue
     l.count = 1
     l.pathCount++
     if (l.paths.length < limits.sharedPaths) l.paths.push(path)
     l.live ||= touch.get(a.key) === true && touch.get(c.key) === true
    }
  }
 }
 if (!scope.all) {
  for (const l of [...links.values()]) {
   l.focus = nodes.get(l.source)?.focus === true || nodes.get(l.target)?.focus === true
   if (!l.focus) links.delete(l.key)
  }
  const linked = new Set<string>()
  for (const l of links.values()) {
   linked.add(l.source)
   linked.add(l.target)
  }
  for (const n of [...nodes.values()]) if (!n.focus && !linked.has(n.key)) nodes.delete(n.key)
 }
 let list = [...nodes.values()],
  omittedNodes = 0
 if (list.length > limits.nodes) {
  const degree = new Map<string, number>()
  for (const l of links.values()) for (const k of [l.source, l.target]) degree.set(k, (degree.get(k) || 0) + 1)
  list.sort(
   (a, c) => +c.focus - +a.focus || +c.live - +a.live || +degree.has(c.key) - +degree.has(a.key) || (c.last ?? 0) - (a.last ?? 0) || a.key.localeCompare(c.key)
  )
  omittedNodes = list.length - limits.nodes
  list = list.slice(0, limits.nodes)
 }
 const kept = new Set(list.map(n => n.key))
 let linkList = [...links.values()].filter(l => kept.has(l.source) && kept.has(l.target))
 let omittedLinks = links.size - linkList.length
 if (linkList.length > limits.links) {
  linkList.sort((a, c) => +c.live - +a.live || TYPE_RANK[a.type] - TYPE_RANK[c.type] || c.pathCount - a.pathCount || a.key.localeCompare(c.key))
  omittedLinks += linkList.length - limits.links
  linkList = linkList.slice(0, limits.links)
 }
 const groupRank = (g: RoleGroup) => GROUPS.findIndex(x => x.id === g)
 const taskRank = (n: FlowNode) => (n.task ? (model.taskIndex.get(n.task) ?? 1e6) : 2e6)
 list.sort((a, c) => groupRank(a.group) - groupRank(c.group) || taskRank(a) - taskRank(c) || a.key.localeCompare(c.key))
 linkList.sort((a, c) => a.key.localeCompare(c.key))
 return {nodes: list, links: linkList, omittedNodes, omittedLinks}
}

export interface Arc {
 a0: number
 a1: number
}
export interface GroupArc extends Arc {
 id: RoleGroup
 label: string
 count: number
}
// Angles are radians, clockwise from the top. Groups follow GROUPS order. Each node has an equal share.
export function chordLayout(nodes: FlowNode[], gap = 0.08) {
 const present = GROUPS.filter(g => nodes.some(n => n.group === g.id))
 const segments = new Map<string, Arc>(),
  groups: GroupArc[] = []
 if (!nodes.length) return {segments, groups}
 const unit = (Math.PI * 2 - gap * present.length) / nodes.length
 const pad = Math.min(unit * 0.14, 0.025)
 let a = -Math.PI / 2 + gap / 2
 for (const g of present) {
  const start = a,
   members = nodes.filter(n => n.group === g.id)
  for (const n of members) {
   segments.set(n.key, {a0: a + pad, a1: a + unit - pad})
   a += unit
  }
  groups.push({id: g.id, label: g.label, a0: start, a1: a, count: members.length})
  a += gap
 }
 return {segments, groups}
}
// Spreads strand endpoints across each segment, ordered by the angle of the opposite end.
export function strandAnchors(links: FlowLink[], segments: Map<string, Arc>) {
 const mid = (k: string) => {
  const s = segments.get(k)
  return s ? (s.a0 + s.a1) / 2 : 0
 }
 const ends = new Map<string, {link: string; side: 's' | 't'; rel: number}[]>()
 for (const l of links) {
  if (!segments.has(l.source) || !segments.has(l.target)) continue
  for (const [own, other, side] of [
   [l.source, l.target, 's'],
   [l.target, l.source, 't']
  ] as const) {
   const list = ends.get(own) || []
   list.push({link: l.key, side, rel: (((mid(other) - mid(own)) % (Math.PI * 2)) + Math.PI * 4) % (Math.PI * 2)})
   ends.set(own, list)
  }
 }
 const out = new Map<string, {s: number; t: number}>()
 for (const [key, list] of ends) {
  const seg = segments.get(key)
  if (!seg) continue
  list.sort((a, c) => c.rel - a.rel || a.link.localeCompare(c.link))
  list.forEach((e, i) => {
   const angle = seg.a0 + ((i + 1) / (list.length + 1)) * (seg.a1 - seg.a0)
   const v = out.get(e.link) || {s: 0, t: 0}
   v[e.side] = angle
   out.set(e.link, v)
  })
 }
 return out
}

// ---------------------------------------------------------------- Run timeline

export interface Segment {
 key: string
 kind: SegmentKind
 label: string
 start: number
 end: number | null
 current: boolean
}
export interface Row {
 key: string
 run: Run
 title: string
 depth: number
 start: number | null
 end: number | null
 activeEnd: number | null
 endState: 'finished' | 'live' | 'waiting' | 'unknown' | 'untimed'
 segments: Segment[]
 waiting: string
 handoff: string
 overlaps: number
 focus: boolean
 notes: string[]
}
export interface Handoff {
 key: string
 from: string
 to: string
 time: number
 type: 'review' | 'inspection'
}
export interface Timeline {
 rows: Row[]
 t0: number
 t1: number
 omitted: number
 untimed: number
 handoffs: Handoff[]
 open: boolean
}
// Rows with a recorded start, and those whose active interval also has a known end.
type TimedRow = Row & {start: number}
type ClosedRow = TimedRow & {activeEnd: number}
const isTimed = (r: Row): r is TimedRow => r.start != null
const isClosed = (r: TimedRow): r is ClosedRow => r.activeEnd != null

const TERMINAL = /^(Succeeded|Failed|Blocked|Stopped|Needs review|Awaiting approval|Interrupted|Declined)(?: · |$)/
export function phaseKind(label: string): SegmentKind {
 if (label === REMOTE_WITHHELD) return 'phase'
 // Waits come first, so 'Waiting for a review slot' is a wait rather than a review.
 if (/^(Waiting|Awaiting|Rebuilding candidate|Splitting batch)|Retrying npm|Waiting for npm/i.test(label)) return 'wait'
 if (/review/i.test(label)) return 'review'
 if (/Testing|check|Verification/i.test(label)) return 'test'
 if (/^Start/i.test(label)) return 'start'
 return 'work'
}
// Studio Remote forwards only these lifecycle phase names. Every other phase becomes "Phase changed".
// Events tied to a task carry " · <task title>" after the label, which must never be classified.
export const REMOTE_PHASES = new Set<string>([
 'Starting',
 'Creating worktree',
 'Installing npm dependencies',
 'Waiting for npm installer',
 'Retrying npm after a Windows file lock',
 'Resolving public npm dependencies',
 'Downloading missing npm packages',
 'Preparing Python dependencies',
 'Preparing worktree',
 'Implementing',
 'Planning',
 'Inspecting',
 'Waiting for integration',
 'Preparing combined revision',
 'Preparing test environment',
 'Testing combined revision',
 'Independent review',
 'Configured check passed',
 'Awaiting approval',
 // The 3.8 delivery phases, as Studio Remote forwards them.
 ...Object.values(PHASES)
])
export const REMOTE_WITHHELD = 'Phase changed (details on This PC)'
export function remotePhase(msg: any) {
 const head = typeof msg === 'string' ? msg.split(' · ')[0].trim() : ''
 return REMOTE_PHASES.has(head) ? head : REMOTE_WITHHELD
}
function phaseLabel(e: ActivityEvent, remote: boolean) {
 if (remote) return remotePhase(e.msg)
 const label = scrub(e.msg, 80)
 return label || 'Phase not recorded'
}

export function buildTimeline(model: Model, scope: Scope, now: number, limits: Limits = LIMITS): Timeline {
 const all: Row[] = []
 for (const r of model.runs) {
  if (!runVisible(model, scope, r)) continue
  const evs = model.eventsByRun.get(r.id) || []
  const notes: string[] = []
  let start = r.start
  if (start == null) {
   const st = evs.findLast(e => e.type === 'state' && /^Started(?: · |$)/.test(e.msg))
   if (st) {
    start = st.time
    notes.push('Start time taken from the activity log')
   }
  }
  const task = model.taskById.get(r.task)
  const row: Row = {
   key: r.id,
   run: r,
   title: r.task ? task?.title || 'Task not on this board' : r.role === 'Coordinator' ? 'Project planning' : 'Project activity',
   depth: 0,
   start,
   end: null,
   activeEnd: null,
   endState: 'untimed',
   segments: [],
   waiting: '',
   handoff: '',
   overlaps: 0,
   focus: r.task ? isFocus(scope, r.task) : scope.all,
   notes
  }
  if (r.inconsistent) notes.push('Recorded finish precedes start. End treated as unknown')
  if (start == null) {
   notes.push('Start time not recorded')
   all.push(row)
   continue
  }
  let end: number | null = null
  if (r.live) {
   end = Math.max(start, now)
   row.endState = 'live'
  } else if (r.end != null) {
   end = r.end
   row.endState = 'finished'
  } else {
   const fin = evs.findLast(e => e.type === 'state' && TERMINAL.test(e.msg) && e.time >= start)
   if (fin) {
    end = fin.time
    row.endState = 'finished'
    notes.push('End time taken from the activity log')
   } else {
    row.endState = 'unknown'
    notes.push('End time not recorded')
   }
  }
  const phases = evs.filter(e => e.type === 'phase' && e.time >= start && (end == null || e.time <= end))
  if (phases.length) {
   if (phases[0].time > start) row.segments.push({key: r.id + ':start', kind: 'start', label: 'Started', start, end: phases[0].time, current: false})
   phases.forEach((p, i) => {
    const next = phases[i + 1]
    if (next && next.time === p.time) return
    const label = phaseLabel(p, model.remote)
    row.segments.push({
     key: r.id + ':' + (p.seq ?? p.order) + ':' + i,
     kind: phaseKind(label),
     label,
     start: p.time,
     end: next ? next.time : end,
     current: !next && r.live
    })
   })
  } else if (end != null) {
   row.segments.push({key: r.id + ':unrecorded', kind: 'unrecorded', label: 'Phases not in the recent activity log', start, end, current: r.live})
  }
  if (!r.live && row.endState === 'finished' && end != null && now > end) {
   const retry = task && task.status === 'Retrying' && task.retryRun === r.id
   const label = r.status === 'Awaiting approval' ? 'Awaiting approval' : retry ? 'Waiting to retry' : ''
   if (label) {
    row.segments.push({key: r.id + ':wait', kind: 'wait', label, start: end, end: now, current: true})
    row.endState = 'waiting'
    row.waiting = label
    if (retry && task.retryAt) notes.push('Retry scheduled')
   }
  }
  if (r.live) {
   const last = row.segments[row.segments.length - 1]
   row.waiting = r.approvals ? 'Permission requested' : last?.kind === 'wait' ? last.label : ''
  }
  row.activeEnd = end
  row.end = end == null ? null : row.endState === 'waiting' ? now : end
  all.push(row)
 }
 const byKey = new Map(all.map(r => [r.key, r]))
 for (const row of all) {
  const parent = row.run.parentRun || row.run.reading
  row.handoff = parent && parent !== row.key && byKey.has(parent) ? parent : ''
 }
 // Malformed records could form a handoff cycle. Break each cycle once, deterministically, at the first member reached.
 for (const row of all) {
  const seen = new Set([row.key])
  let p = row.handoff
  while (p && !seen.has(p)) {
   seen.add(p)
   p = byKey.get(p)?.handoff ?? ''
  }
  if (p === row.key) row.handoff = ''
 }
 const timed = all.filter(isTimed),
  untimed = all.length - timed.length
 // Overlap counts only use active run intervals with a known end. Touching boundaries do not overlap.
 const closed = timed.filter(isClosed)
 for (const a of closed) a.overlaps = closed.filter(c => c !== a && a.start < c.activeEnd && c.start < a.activeEnd).length
 // Timed runs nest under their timed parent at any depth. A run whose parent has no start keeps its own place.
 const kids = new Map<string, TimedRow[]>()
 for (const r of timed) {
  if (r.handoff && byKey.get(r.handoff)?.start != null) {
   const list = kids.get(r.handoff) || []
   list.push(r)
   kids.set(r.handoff, list)
  } else r.handoff = ''
 }
 for (const list of kids.values()) list.sort((a, c) => a.start - c.start || a.key.localeCompare(c.key))
 const family = (top: TimedRow) => {
  const out: TimedRow[] = [],
   stack: [TimedRow, number][] = [[top, 0]]
  while (stack.length) {
   const next = stack.pop()
   if (!next) break
   const [r, d] = next
   r.depth = d
   out.push(r)
   const list = kids.get(r.key) || []
   for (let i = list.length - 1; i >= 0; i--) stack.push([list[i], d + 1])
  }
  return out
 }
 const tops = timed.filter(r => !r.handoff).sort((a, c) => c.start - a.start || a.key.localeCompare(c.key))
 const chosen: TimedRow[][] = []
 let room = limits.rows
 for (const top of tops) {
  if (room <= 0) break
  const rows = family(top)
  if (room < rows.length && chosen.length) break
  // Depth-first order keeps every parent above its children, so a partial family never orphans a row.
  chosen.push(rows.slice(0, room))
  room -= Math.min(room, rows.length)
 }
 chosen.sort((a, c) => a[0].start - c[0].start || a[0].key.localeCompare(c[0].key))
 const ordered: Row[] = chosen.flat()
 const shownUntimed = all.filter(r => r.start == null).slice(0, Math.max(0, room))
 ordered.push(...shownUntimed)
 const omitted = all.length - ordered.length
 let t0 = Infinity,
  t1 = -Infinity
 for (const r of ordered)
  if (r.start != null) {
   t0 = Math.min(t0, r.start)
   t1 = Math.max(t1, r.start, r.end ?? r.start)
   for (const s of r.segments) t1 = Math.max(t1, s.end ?? s.start)
  }
 if (!Number.isFinite(t0)) {
  t0 = now
  t1 = now
 }
 if (t1 - t0 < 10000) t1 = t0 + 10000
 const handoffs: Handoff[] = ordered
  .filter((r): r is TimedRow => r.depth > 0 && isTimed(r))
  .map(r => ({key: r.handoff + '>' + r.key, from: r.handoff, to: r.key, time: r.start, type: r.run.reading === r.handoff ? 'inspection' : 'review'}))
 return {rows: ordered, t0, t1, omitted, untimed, handoffs, open: ordered.some(r => r.endState === 'live' || r.endState === 'waiting')}
}

export function formatDuration(ms: number | null) {
 if (ms == null || !Number.isFinite(ms) || ms < 0) return '—'
 const s = Math.floor(ms / 1000)
 if (s < 60) return s + 's'
 const m = Math.floor(s / 60)
 if (m < 60) return s % 60 ? m + 'm ' + (s % 60) + 's' : m + 'm'
 const h = Math.floor(m / 60)
 if (h < 24) return m % 60 ? h + 'h ' + (m % 60) + 'm' : h + 'h'
 const d = Math.floor(h / 24)
 return h % 24 ? d + 'd ' + (h % 24) + 'h' : d + 'd'
}
const STEPS = [1, 2, 5, 10, 15, 30, 60, 120, 300, 600, 900, 1800, 3600, 7200, 10800, 21600, 43200, 86400, 172800, 604800].map(s => s * 1000)
export function timeTicks(t0: number, t1: number, maxTicks = 6) {
 const span = Math.max(0, t1 - t0),
  count = Math.max(1, Math.floor(maxTicks))
 const step = STEPS.find(s => span / s <= count) || Math.ceil(span / count / STEPS[STEPS.length - 1]) * STEPS[STEPS.length - 1]
 const out: {t: number; label: string}[] = []
 for (let k = 0; k * step <= span && out.length <= count; k++) out.push({t: t0 + k * step, label: k ? '+' + formatDuration(k * step) : '0'})
 return out
}

// ---------------------------------------------------------------- File activity

export interface Contributor {
 run: string
 task: string
 title: string
 profile: string
 group: RoleGroup
 added: number | null
 removed: number | null
 source: string
 live: boolean
 time: number | null
}
export interface FileTile {
 key: string
 path: string
 label: string
 dir: string
 added: number | null
 removed: number | null
 measure: Measure
 weight: number
 contributors: Contributor[]
 contributorCount: number
 unmeasured: number
 group: RoleGroup
 shared: boolean
 worktrees: number
 events: number
}
export interface Files {
 tiles: FileTile[]
 omitted: number
 hidden: number
 remote: boolean
 neutral: number
 capped: boolean
}

// Contributors with a recorded added or removed line count.
type WithAdded = Contributor & {added: number}
type WithRemoved = Contributor & {removed: number}

const median = (values: number[]) => {
 if (!values.length) return 0
 const s = [...values].sort((a, c) => a - c),
  m = Math.floor(s.length / 2)
 return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2
}
function dominant(groups: RoleGroup[]): RoleGroup {
 let best: RoleGroup = 'other',
  most = 0
 for (const g of GROUPS) {
  const n = groups.filter(x => x === g.id).length
  if (n > most) {
   best = g.id
   most = n
  }
 }
 return best
}
function split(path: string) {
 const i = path.lastIndexOf('/')
 return {label: i >= 0 ? path.slice(i + 1) : path, dir: i >= 0 ? path.slice(0, i) : ''}
}

export function buildFiles(model: Model, scope: Scope, limits: Limits = LIMITS): Files {
 if (model.remote) return remoteFiles(model, scope, limits)
 const byPath = new Map<string, {contributors: Contributor[]; worktrees: Set<string>}>()
 let hidden = 0
 for (const r of model.runs) {
  if (!runVisible(model, scope, r)) continue
  // Only runs that can contribute tiles in this scope count toward the hidden-path note.
  if (scope.all || scope.focus.has(r.task)) hidden += r.hiddenFiles
  for (const f of r.files) {
   const entry = byPath.get(f.path) || {contributors: [], worktrees: new Set<string>()}
   entry.contributors.push({
    run: r.id,
    task: r.task,
    title: model.taskById.get(r.task)?.title || (r.task ? 'Task not on this board' : 'Project activity'),
    profile: r.profile,
    group: r.group,
    added: f.added,
    removed: f.removed,
    source: f.source,
    live: r.live,
    time: maxOf(r.end, maxOf(r.last, r.start))
   })
   entry.worktrees.add(r.reading || r.parentRun || r.id)
   byPath.set(f.path, entry)
  }
 }
 const measuredWeights: number[] = []
 for (const {contributors} of byPath.values())
  for (const c of contributors) if (c.added != null && c.removed != null && c.added + c.removed > 0) measuredWeights.push(c.added + c.removed)
 const neutral = Math.max(1, median(measuredWeights))
 let tiles: FileTile[] = []
 for (const [path, {contributors, worktrees}] of byPath) {
  if (!scope.all && !contributors.some(c => scope.focus.has(c.task))) continue
  const both = contributors.filter(c => c.added != null && c.removed != null)
  const anyA = contributors.filter((c): c is WithAdded => c.added != null),
   anyR = contributors.filter((c): c is WithRemoved => c.removed != null)
  const measure: Measure = both.length === contributors.length ? 'measured' : anyA.length || anyR.length ? 'partial' : 'unknown'
  let weight = 0
  for (const c of contributors) weight += c.added != null && c.removed != null ? c.added + c.removed : neutral
  const sorted = [...contributors].sort((a, c) => (c.time ?? 0) - (a.time ?? 0) || a.run.localeCompare(c.run))
  tiles.push({
   key: path,
   path,
   ...split(path),
   added: anyA.length ? anyA.reduce((n, c) => n + c.added, 0) : null,
   removed: anyR.length ? anyR.reduce((n, c) => n + c.removed, 0) : null,
   measure,
   weight: Math.max(weight, neutral * 0.15),
   contributors: sorted.slice(0, limits.contributors),
   contributorCount: contributors.length,
   unmeasured: contributors.length - both.length,
   group: dominant(contributors.map(c => c.group)),
   shared: worktrees.size > 1,
   worktrees: worktrees.size,
   events: 0
  })
 }
 tiles.sort((a, c) => c.weight - a.weight || +c.shared - +a.shared || a.path.localeCompare(c.path))
 let omitted = 0,
  capped = false
 if (tiles.length > limits.tiles) {
  const kept = tiles.slice(0, limits.tiles - 1),
   rest = tiles.slice(limits.tiles - 1)
  omitted = rest.length
  const keptWeight = kept.reduce((n, t) => n + t.weight, 0),
   restWeight = rest.reduce((n, t) => n + t.weight, 0)
  capped = restWeight > keptWeight * 0.25
  const groups = rest.map(t => t.group)
  kept.push({
   key: '__more__',
   path: '',
   label: '+' + plural(rest.length, 'more file'),
   dir: '',
   added: null,
   removed: null,
   measure: 'aggregate',
   weight: capped ? keptWeight * 0.25 : restWeight,
   contributors: [],
   contributorCount: new Set(rest.flatMap(t => t.contributors.map(c => c.run))).size,
   unmeasured: 0,
   group: dominant(groups),
   shared: rest.some(t => t.shared),
   worktrees: 0,
   events: 0
  })
  tiles = kept
 }
 return {tiles, omitted, hidden, remote: false, neutral, capped}
}

// Studio Remote carries no file data. Show only per-run counts of sanitized "Working files updated" events.
function remoteFiles(model: Model, scope: Scope, limits: Limits): Files {
 const counts = new Map<string, number>()
 for (const e of model.events) if (e.type === 'file' && e.run && model.runById.has(e.run)) counts.set(e.run, (counts.get(e.run) || 0) + 1)
 let tiles: FileTile[] = []
 for (const [id, n] of counts) {
  const r = model.runById.get(id)
  if (!r || !runVisible(model, scope, r) || (!scope.all && !scope.focus.has(r.task))) continue
  const title = model.taskById.get(r.task)?.title || (r.task ? 'Task not on this board' : 'Project activity')
  tiles.push({
   key: 'run:' + id,
   path: '',
   label: r.profile,
   dir: title,
   added: null,
   removed: null,
   measure: 'events',
   weight: n,
   contributors: [
    {
     run: id,
     task: r.task,
     title,
     profile: r.profile,
     group: r.group,
     added: null,
     removed: null,
     source: 'events',
     live: r.live,
     time: maxOf(r.end, maxOf(r.last, r.start))
    }
   ],
   contributorCount: 1,
   unmeasured: 1,
   group: r.group,
   shared: false,
   worktrees: 1,
   events: n
  })
 }
 tiles.sort((a, c) => c.weight - a.weight || a.key.localeCompare(c.key))
 const omitted = Math.max(0, tiles.length - limits.tiles)
 tiles = tiles.slice(0, limits.tiles)
 return {tiles, omitted, hidden: 0, remote: true, neutral: 1, capped: false}
}

export interface Rect {
 x: number
 y: number
 w: number
 h: number
}
// Squarified treemap. Items keep their order; rectangles exactly tile the area in proportion to weight.
export function squarify<T extends {weight: number}>(items: T[], rect: Rect): (T & {rect: Rect})[] {
 const usable = items.filter(i => Number.isFinite(i.weight) && i.weight > 0)
 const total = usable.reduce((n, i) => n + i.weight, 0)
 if (!usable.length || total <= 0 || rect.w <= 0 || rect.h <= 0) return []
 const scale = (rect.w * rect.h) / total
 const order = usable.map((item, i) => ({item, area: item.weight * scale, i})).sort((a, c) => c.area - a.area || a.i - c.i)
 const out: (T & {rect: Rect})[] = []
 let {x, y, w, h} = rect,
  row: typeof order = []
 const worst = (list: typeof order, side: number) => {
  const s = list.reduce((n, e) => n + e.area, 0),
   max = Math.max(...list.map(e => e.area)),
   min = Math.min(...list.map(e => e.area))
  return Math.max((side * side * max) / (s * s), (s * s) / (side * side * min))
 }
 const place = (list: typeof order, last: boolean) => {
  const s = list.reduce((n, e) => n + e.area, 0)
  if (w >= h) {
   const cw = last ? w : Math.min(w, s / h)
   let cy = y
   list.forEach((e, k) => {
    const eh = k === list.length - 1 ? y + h - cy : e.area / cw
    out.push({...e.item, rect: {x, y: cy, w: cw, h: eh}})
    cy += eh
   })
   x += cw
   w -= cw
  } else {
   const rh = last ? h : Math.min(h, s / w)
   let cx = x
   list.forEach((e, k) => {
    const ew = k === list.length - 1 ? x + w - cx : e.area / rh
    out.push({...e.item, rect: {x: cx, y, w: ew, h: rh}})
    cx += ew
   })
   y += rh
   h -= rh
  }
 }
 let k = 0
 while (k < order.length) {
  const side = Math.min(w, h)
  const next = [...row, order[k]]
  if (!row.length || worst(next, side) <= worst(row, side)) {
   row = next
   k++
  } else {
   place(row, false)
   row = []
  }
 }
 if (row.length) place(row, true)
 return out
}

// ---------------------------------------------------------------- Inspection text

export interface Inspection {
 title: string
 kind: string
 what: string
 who: string
 start: number | null
 end: number | null
 live: boolean
}

const countLabel = (n: number | null) => (n == null ? '?' : String(n))
export function changeLabel(added: number | null, removed: number | null, measure: Measure) {
 if (measure === 'unknown') return 'Line counts unknown'
 if (measure === 'events' || measure === 'aggregate') return ''
 const counts = '+' + countLabel(added) + ' −' + countLabel(removed)
 return measure === 'partial' ? counts + ' (some counts unknown)' : added === 0 && removed === 0 ? counts + ' (no line changes)' : counts
}

export function describeNode(_model: Model, flow: Flow, n: FlowNode): Inspection {
 const types = new Map<string, number>()
 for (const l of flow.links) if (l.source === n.key || l.target === n.key) types.set(LINK_TYPES[l.type].label, (types.get(LINK_TYPES[l.type].label) || 0) + 1)
 const rel = [...types].map(([k, v]) => v + ' ' + k.toLowerCase()).join(', ')
 const group = GROUPS.find(g => g.id === n.group)?.label || 'Other'
 const what = n.noRuns
  ? 'No agent runs recorded · Task ' + n.status.toLowerCase()
  : plural(n.runs.length, 'run') + ' · ' + n.status + (n.approvals ? ' · ' + plural(n.approvals, 'permission request') : '')
 return {
  title: n.label,
  kind: n.noRuns ? 'Thread without runs' : group.replace(/s$/, '') + ' thread',
  what: what + (rel ? ' · ' + rel : ' · No observed relationships'),
  who: n.noRuns
   ? n.profiles.length
    ? 'Assigned to ' + n.profiles[0] + ' · not started by an agent'
    : 'No agent assigned'
   : n.profiles.join(', ') + (n.roles.length ? ' (' + n.roles.join(', ') + ')' : ''),
  start: n.start,
  end: n.live ? null : n.last,
  live: n.live
 }
}
export function describeLink(flow: Flow, l: FlowLink, remote: boolean): Inspection {
 const s = flow.nodes.find(n => n.key === l.source),
  t = flow.nodes.find(n => n.key === l.target)
 const a = '“' + (s?.label || 'Unknown') + '”',
  b = '“' + (t?.label || 'Unknown') + '”'
 const what = {
  dependency: b + ' waits for ' + a + ' (prerequisite recorded on the task)',
  parent: a + ' is the parent step of ' + b,
  review: a + ' handed its candidate to ' + b + ' for review' + (l.count > 1 ? ' · ' + plural(l.count, 'handoff') : ''),
  inspection: b + ' inspected the worktree of ' + a + ' read-only',
  shared: plural(l.pathCount, 'shared path') + (remote ? '' : ': ' + l.paths.join(', ') + (l.pathCount > l.paths.length ? ' …' : '')) + ' · ' + a + ' and ' + b
 }[l.type]
 const who = [s, t]
  .filter((n): n is FlowNode => !!n)
  .map(n => n.profiles.join(', ') || 'No agent')
  .join(' → ')
 return {title: l.label, kind: 'Relationship', what: what + (l.live ? ' · live now' : ''), who, start: l.start, end: l.live ? null : l.end, live: l.live}
}
export function describeRow(row: Row, rows: Row[]): Inspection {
 const r = row.run,
  parent = rows.find(x => x.key === row.handoff)
 const phases = row.segments
  .filter(s => s.kind !== 'unrecorded')
  .slice(-4)
  .map(s => s.label + ' ' + (s.end == null ? '(end unknown)' : formatDuration(s.end - s.start) + (s.current ? ' so far' : '')))
  .join(' · ')
 const span = row.start != null && row.end != null ? formatDuration(row.end - row.start) : row.start == null ? 'timing unavailable' : 'duration unknown'
 const what = [
  r.status + (row.waiting ? ' · ' + row.waiting : ''),
  span,
  phases,
  row.overlaps ? 'Overlapped ' + plural(row.overlaps, 'other run') : '',
  ...row.notes
 ]
  .filter(Boolean)
  .join(' · ')
 const who = r.profile + (r.role && r.role !== r.profile ? ' (' + r.role + ')' : '') + (parent ? ' · handoff from ' + parent.run.profile : '')
 return {
  title: r.profile + ' · ' + row.title,
  kind: 'Run',
  what,
  who,
  start: row.start,
  end: row.endState === 'live' || row.endState === 'waiting' ? null : row.end,
  live: row.endState === 'live'
 }
}
export function describeTile(tile: FileTile, remote: boolean): Inspection {
 if (tile.measure === 'aggregate')
  return {
   title: tile.label,
   kind: 'Grouped files',
   what: 'Smaller files grouped to keep the chart readable · ' + plural(tile.contributorCount, 'contributing run'),
   who: tile.shared ? 'Includes shared paths' : '',
   start: null,
   end: null,
   live: false
  }
 const people = tile.contributors.map(
  c =>
   c.profile +
   ' · ' +
   c.title +
   (remote
    ? ''
    : ' (' +
      (c.added != null && c.removed != null
       ? '+' + c.added + ' −' + c.removed
       : c.added == null && c.removed == null
         ? 'counts unknown'
         : '+' + countLabel(c.added) + ' −' + countLabel(c.removed)) +
      ')')
 )
 const more = tile.contributorCount - tile.contributors.length
 let start: number | null = null,
  end: number | null = null
 for (const c of tile.contributors) {
  start = minOf(start, c.time)
  end = maxOf(end, c.time)
 }
 if (remote)
  return {
   title: tile.label + ' · ' + tile.dir,
   kind: 'Anonymized activity',
   what: plural(tile.events, 'working-file update') + ' recorded · File names and line counts are available on This PC',
   who: people.join(', '),
   start: null,
   end,
   live: tile.contributors.some(c => c.live)
  }
 return {
  title: tile.path,
  kind: tile.shared ? 'Shared file' : 'File',
  what: [
   changeLabel(tile.added, tile.removed, tile.measure),
   tile.shared ? 'Changed in ' + tile.worktrees + ' worktrees' : '',
   tile.unmeasured && tile.measure !== 'unknown' ? plural(tile.unmeasured, 'contributor') + ' without counts' : ''
  ]
   .filter(Boolean)
   .join(' · '),
  who: people.join(', ') + (more > 0 ? ' and ' + more + ' more' : ''),
  start,
  end,
  live: tile.contributors.some(c => c.live)
 }
}
