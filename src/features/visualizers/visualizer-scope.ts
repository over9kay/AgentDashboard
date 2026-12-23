// Pure scope resolution for Mission Map visualizer nodes. Reads one board and
// never writes to it. Follow-all nodes are recomputed from the board on every
// call, so new threads appear without user action.

export const SCOPE_LIMIT = 200
export const STATUS_FILTERS = ['Running', 'Planned', 'Succeeded', 'Attention'] as const
export type StatusFilter = (typeof STATUS_FILTERS)[number]

export type ScopeNode = {mode?: string; ids?: unknown; status?: unknown}
// The map's active filter: a predicate over tasks or the ids the map shows.
export type ScopeFilter = ((task: any) => boolean) | Iterable<string> | null | undefined
export type ResolvedScope = {ids: string[]; total: number; hidden: number; hiddenIds: string[]}

const THREAD_KINDS = new Set(['task', 'verification', 'check'])

export const isStatusFilter = (value: unknown): value is StatusFilter => typeof value === 'string' && (STATUS_FILTERS as readonly string[]).includes(value)

export function statusGroup(task: any): StatusFilter {
 const status = typeof task?.status === 'string' ? task.status : ''
 return status === 'Running' || status === 'Planned' || status === 'Succeeded' ? status : 'Attention'
}

// Tasks and verification/check items are threads. Groups, notes, milestones
// and decisions are context only.
export function isThread(task: any): boolean {
 if (!task || typeof task !== 'object' || typeof task.id !== 'string' || !task.id) return false
 return !task.kind || THREAD_KINDS.has(task.kind)
}
export const isArchived = (task: any) => !!task?.archivedAt || task?.archived === true

export const followsAll = (node: ScopeNode | null | undefined) => node?.mode === 'all'

// The input for a node's Reveal action: the same node without its own filter.
// The map's filter is not part of the node and is left alone.
export function reveal<T extends ScopeNode>(node: T): T {
 const rest = {...node}
 delete rest.status
 return rest
}

function mapFilter(filter: ScopeFilter): ((task: any) => boolean) | null {
 if (typeof filter === 'function') return filter
 if (!filter || typeof filter === 'string' || typeof (filter as any)[Symbol.iterator] !== 'function') return null
 const shown = new Set<string>()
 for (const id of filter as Iterable<string>) if (typeof id === 'string') shown.add(id)
 return task => shown.has(task.id)
}

export function resolveScope(board: any, node: ScopeNode | null | undefined, filter?: ScopeFilter): ResolvedScope {
 const tasks: any[] = Array.isArray(board?.tasks) ? board.tasks : []
 const out: ResolvedScope = {ids: [], total: 0, hidden: 0, hiddenIds: []}
 if (node && followsAll(node)) {
  const own = isStatusFilter(node.status) ? node.status : null
  const shown = mapFilter(filter)
  const seen = new Set<string>()
  for (const task of tasks) {
   if (!isThread(task) || isArchived(task) || seen.has(task.id)) continue
   seen.add(task.id)
   out.total++
   let visible = !own || statusGroup(task) === own
   if (visible && shown) {
    try {
     visible = !!shown(task)
    } catch {
     visible = true
    }
   }
   if (visible) {
    if (out.ids.length < SCOPE_LIMIT) out.ids.push(task.id)
   } else {
    out.hidden++
    if (out.hiddenIds.length < SCOPE_LIMIT) out.hiddenIds.push(task.id)
   }
  }
  return out
 }
 // Fixed scopes keep exactly their saved ids, in saved order, minus ids that
 // no longer exist on this board.
 const saved = Array.isArray(node?.ids) ? node.ids : []
 const present = new Set<string>()
 for (const task of tasks) if (task && typeof task.id === 'string') present.add(task.id)
 for (const id of saved) {
  if (typeof id !== 'string' || !present.has(id) || out.ids.includes(id)) continue
  out.ids.push(id)
  if (out.ids.length >= SCOPE_LIMIT) break
 }
 out.total = out.ids.length
 return out
}
