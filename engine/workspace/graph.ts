import {randomUUID} from 'node:crypto'
import {editTask, makeTask, requireThat, validateGraph, blockedBy, teamOf} from '../coordinator/core.ts'
import {foldAttempts} from '../coordinator/contest.ts'
import {validWorkspaceAction} from '../../src/shared/orbit-actions.js'
import {runnable} from '../../src/shared/task-line.ts'

export {runnable}

// Saved workspace records, typed by the fields the workspace modules read. A board also
// keeps every other saved field, which projections and the saved document pass through.
export type Task = {
 id: string
 title: string
 status: string
 profile: string
 priority: number
 parent: string
 depends: string[]
 kind?: string
 detail?: string
 scope?: string
 criteria?: string
 due?: string
 created?: number
 completedAt?: number
 archivedAt?: number
 restoredAt?: number
 sessionId?: string
 verificationSetup?: string
}
export type Run = {
 id: string
 role?: string
 task?: string
 sessionId?: string
 live?: boolean
 status?: string
 main?: boolean
 finished?: number | null
 approvals?: unknown[]
 merge?: string
 commit?: string
 candidate?: string
 files?: string
 workingFiles?: string[]
 diffText?: string
 prompt?: string
 report?: string
 result?: string
 action?: string
 message?: string
 checkOutput?: string
 setupLog?: string
}
export type Message = {
 who?: string
 text?: string
 time?: number
 run?: string
 job?: string // The name of the scheduled job that sent it.
 request?: 'whole' | 'hidden' // It tells what is in a permission request. The website may show that only for a whole one.
}
export type Session = {
 id: string
 chat: Message[]
 title?: string
 model?: string
 coordinatorThread?: string | null
 archivedAt?: number
}
export type Pin = {kind: string; id: string}
export type Point = {x: number; y: number}
export type Template = {id: string; name: string; nodes: Task[]}
export type Board = {
 name: string
 tasks: Task[]
 runs: Run[]
 chat: Message[]
 auto: string[]
 events: Record<string, unknown>[]
 sessions?: Session[]
 sessionId?: string
 coordinatorThread?: string | null
 feedSince?: number
 layout?: Record<string, Point>
 pins?: Pin[]
 templates?: Template[]
 autoArchiveDays?: number
 supervised?: string[]
 verification?: {taskId?: string; status?: string}
 [key: string]: unknown
}
type Team = {profiles: {name: string; role: string}[]}
type Link = {source: string; target: string; relation: string}
type TemplateSummary = {id: string; name: string; count: number; custom: boolean; titles: string[]}
type GraphResult = {id?: string; ids?: string[]; pinned?: boolean; items?: TemplateSummary[]}
type GraphStore = {flush(): void; log(b: Board, title: string, msg: string, r: Run | undefined, type: string, task?: string): void}
// requireThat throws unless ok is truthy. This signature lets the checker narrow after each call.
const check: (ok: unknown, message?: string) => asserts ok = requireThat

const mapControls = new Set(['coordinator', 'chat', 'create', 'agents'])

// Payloads contain only active work. Archive queries page through the full
// local records, including completed prerequisites and coordinator sessions.
export function activeBoard(board: Board) {
 // Run snapshots and coordinator thread bindings are internal execution records.
 const {sessions, templates, fileHistory, snapshots, threadTeams, ...b} = foldAttempts(board)
 const hidden = new Set<string | undefined>(b.tasks.filter(t => t.archivedAt).map(t => t.id))
 const live = new Set(b.tasks.filter(t => !t.archivedAt).map(t => t.id))
 b.tasks = b.tasks
  .filter(t => live.has(t.id))
  .map(t => ({...t, depends: t.depends.filter(id => !hidden.has(id)), parent: hidden.has(t.parent) ? '' : t.parent}))
 b.runs = b.runs.filter(r => r.live || (!hidden.has(r.task) && !(r.role === 'Coordinator' && sessions?.length && r.sessionId !== b.sessionId)))
 b.layout = Object.fromEntries(Object.entries(b.layout || {}).filter(([id]) => mapControls.has(id) || live.has(id)))
 b.pins = (b.pins || []).filter(p => p.kind !== 'task' || live.has(p.id))
 b.archiveCount = hidden.size
 b.conversationCount = sessions?.length || 0
 return b
}

const passive = (t: Task) => ['group', 'note'].includes(t.kind ?? '')
const builtins: [id: string, name: string, titles: string[]][] = [
 ['feature', 'New feature', ['Plan the feature', 'Implement the feature', 'Verify the combined change', 'Release decision']],
 ['bug', 'Bug fix', ['Reproduce the problem', 'Fix the defect and add regression coverage', 'Verify the fix']],
 ['optimize', 'Optimization', ['Measure the baseline', 'Improve the bottleneck', 'Verify behavior and performance']],
 ['release', 'Release review', ['Review the release scope', 'Run release checks', 'Approve the release', 'Release milestone']]
]
const library: Template[] = builtins.map(([id, name, titles]) => ({
 id,
 name,
 nodes: titles.map((title, i) => ({
  ...makeTask(title),
  id: String(i),
  depends: i ? [String(i - 1)] : [],
  kind: /^Verify|^Run release/.test(title) ? 'verification' : /decision|^Approve/.test(title) ? 'decision' : title.endsWith('milestone') ? 'milestone' : 'task',
  profile: i === 0 ? 'Researcher' : 'Developer',
  detail: i === 0 ? 'Inspect the project and document findings for the next step. Do not edit files.' : ''
 }))
}))

export function checkRelations(tasks: Task[]) {
 validateGraph(tasks)
 const index = new Map(tasks.map(t => [t.id, t]))
 for (const t of tasks.filter(t => !t.archivedAt && t.kind !== 'attempt')) {
  check(!passive(t) || !t.depends.length, 'Groups and notes cannot run after tasks')
  for (const id of t.depends) {
   const dep = index.get(id)
   check(dep && !passive(dep) && (!dep.archivedAt || dep.status === 'Succeeded'), 'Choose an available prerequisite')
  }
 }
}
const fields = (t: Task) => ({
 title: t.title,
 detail: t.detail || '',
 kind: t.kind || 'task',
 profile: t.profile,
 priority: t.priority,
 scope: t.scope || '',
 criteria: t.criteria || ''
})
function copyNodes(nodes: Task[]) {
 const ids = new Map(nodes.map(t => [t.id, randomUUID()]))
 return nodes.map(t => ({
  ...makeTask(t.title),
  ...fields(t),
  id: ids.get(t.id) || '',
  parent: ids.get(t.parent) || '',
  depends: t.depends.filter((id: string) => ids.has(id)).map((id: string) => ids.get(id) || '')
 }))
}
export function graphAction(db: any, b: Board, d: any, store: GraphStore, remote = false): GraphResult {
 check(validWorkspaceAction(d), 'Invalid graph request')
 const {action: a, id} = d
 const templates = [...library, ...(b.templates || [])]
 if (a === 'templates')
  return {
   items: templates.map(({id, name, nodes}) => ({
    id,
    name,
    count: nodes.length,
    custom: !library.some(t => t.id === id),
    titles: nodes.map(n => n.title.slice(0, 120))
   }))
  }
 const tasks = b.tasks.map(t => ({...t, depends: [...t.depends]}))
 // Graph generation validates profiles against this project's effective team.
 const team: Team = teamOf(db, b)
 const graph = {tasks, team},
  map = new Map<string, Task>(tasks.filter(t => !t.archivedAt && t.kind !== 'attempt').map(t => [t.id, t]))
 const get = (id: string) => {
  const t = map.get(id)
  check(t, 'Node unavailable')
  return t
 }
 const free = (t: Task) => {
  check(
   !b.auto.includes(t.id) &&
    !b.runs.some(r => r.task === t.id && (r.live || r.status === 'Awaiting approval')) &&
    !['Running', 'Retrying', 'Awaiting approval'].includes(t.status),
   'Wait for this step to finish'
  )
  return t
 }
 const layout = {...b.layout}
 const ids: string[] = d.ids || []
 let result: GraphResult = {},
  title = '',
  changed: Task | undefined
 const update = (t: Task) => {
  changed = t
  title = t.title
 }
 function changeLink(d: Link, add: boolean) {
  const source = get(d.source),
   target = free(get(d.target))
  if (d.relation === 'parent') {
   check(!add || !target.parent, 'Disconnect the existing parent first')
   check(add || target.parent === source.id, 'This link changed')
   target.parent = add ? source.id : ''
  } else {
   check(target.status !== 'Succeeded' || !add, 'Reopen a completed task before changing prerequisites')
   check(target.depends.includes(source.id) !== add, 'This link changed')
   target.depends = add ? [...target.depends, source.id] : target.depends.filter(i => i !== source.id)
  }
  update(target)
 }
 switch (a) {
  case 'layout': {
   // validWorkspaceAction accepted d.layout as token ids mapped to finite {x, y} points.
   const positions: Record<string, Point> = d.layout
   b.layout = Object.fromEntries(Object.entries(positions).filter(([id]) => mapControls.has(id) || map.has(id)))
   store.flush()
   return {}
  }
  case 'connect':
  case 'disconnect':
   changeLink(d, a === 'connect')
   break
  case 'pin': {
   if (d.kind === 'task') get(id)
   const pins = b.pins || [],
    next = pins.filter(p => p.kind !== d.kind || p.id !== id)
   if (next.length === pins.length) {
    check(next.length < 80, 'Remove a bookmark first')
    next.unshift({kind: d.kind, id})
   }
   b.pins = next
   store.flush()
   return {pinned: next.length > pins.length}
  }
  case 'group': {
   const group = {...makeTask('New group'), kind: 'group'}
   const members = ids.map(get)
   const chosen = new Set(ids)
   for (const t of members) if (!chosen.has(t.parent)) free(t).parent = group.id
   tasks.push(group)
   if (d.position) layout[group.id] = d.position
   update(group)
   break
  }
  case 'duplicate':
  case 'applyTemplate': {
   const src = a === 'duplicate' ? ids.map(get) : templates.find(t => t.id === id)?.nodes
   check(src?.length && src.every(t => team.profiles.some(p => p.name === t.profile && p.role !== 'Coordinator')), 'Check the template and its worker profiles')
   const created = copyNodes(src)
   created.forEach((t, i) => {
    const point = d.positions?.[src[i].id]
    if (point) layout[t.id] = point
    if (a === 'duplicate') t.title = (t.title + ' · Copy').slice(0, 240)
   })
   tasks.push(...created)
   update(created[0])
   result.ids = created.map(t => t.id)
   break
  }
  case 'saveTemplate': {
   check((b.templates?.length || 0) < 24 && ids.length <= 40, 'Use at most 24 templates and 40 nodes per template')
   const template = {id: randomUUID(), name: d.name.trim(), nodes: copyNodes(ids.map(get))}
   b.templates = [...(b.templates || []), template]
   store.flush()
   return {id: template.id}
  }
  case 'removeTemplate': {
   b.templates = (b.templates || []).filter(t => t.id !== id)
   store.flush()
   return {}
  }
  case 'complete':
  case 'reopen': {
   const t = free(get(id))
   check(!passive(t) && t.kind !== 'verification', 'Use the verification runner for test nodes')
   check(!remote || ['decision', 'milestone'].includes(t.kind ?? ''), 'Task completion requires the PC')
   if (a === 'complete') {
    check(!blockedBy(db, b, t), 'Finish prerequisites first')
    t.status = 'Succeeded'
    t.completedAt = Date.now()
   } else {
    check(!tasks.some(other => other.depends.includes(id) && ['Running', 'Succeeded'].includes(other.status)), 'Reopen dependent tasks first')
    t.status = 'Planned'
    t.completedAt = undefined
   }
   update(t)
   break
  }
  case 'save': {
   const current = id ? free(get(id)) : undefined
   if (current?.status === 'Succeeded')
    check(!tasks.some(other => other.depends.includes(id) && ['Running', 'Succeeded'].includes(other.status)), 'Reopen dependent tasks first')
   check(!id || (!d.insert && !d.before && !d.position), 'Create a new node to insert it')
   check(!current || d.kind === (current.kind || 'task'), 'Node type cannot change')
   const data = {...d}
   if (current && remote) {
    // Studio receives redacted fields. Missing fields preserve their originals.
    for (const key of ['scope', 'detail', 'criteria', 'title'] as const) if (!Object.hasOwn(d, key)) data[key] = current[key]
   }
   if (d.parent) get(d.parent)
   for (const dep of d.depends || []) get(dep)
   const t: Task = editTask(db, graph, data, current)
   t.kind = d.kind
   t.due = d.due || ''
   t.completedAt = undefined
   if (!current) t.sessionId = b.sessionId
   if (d.position) layout[t.id] = d.position
   map.set(t.id, t)
   if (d.before) changeLink({source: t.id, target: d.before, relation: 'depends'}, true)
   if (d.insert) {
    const edge = d.insert
    changeLink(edge, false)
    if (edge.relation === 'parent') t.parent = edge.source
    else t.depends = Array.from(new Set([...t.depends, edge.source]))
    changeLink({...edge, source: t.id}, true)
   }
   update(t)
   break
  }
  default:
   throw Error('Unknown graph operation')
 }
 checkRelations(tasks)
 // Keep identities of running tasks and never publish a half-updated graph.
 const existing = new Map(b.tasks.map(t => [t.id, t]))
 b.tasks = tasks.map(t => Object.assign(existing.get(t.id) || {}, t))
 b.layout = layout
 if (changed) result.id = changed.id
 store.log(b, 'Operator', a + ' · ' + title, undefined, 'task', result.id)
 return result
}
