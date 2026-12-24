import type {XYPosition} from '@xyflow/react'

export type Layout = Record<string, XYPosition>
export type Relation = 'depends' | 'parent'
export type Link = {source: string; target: string; relation: Relation}
export const hub = 'coordinator'
export const shortcuts = ['chat', 'create', 'agents']
export const sizes = {
 hub: {width: 248, height: 300},
 step: {width: 258, height: 154},
 action: {width: 280, height: 84}
}

export const descriptive = (t: any) => t?.kind === 'note' || t?.kind === 'group'
export const executable = (t: any) => !t.kind || t.kind === 'task'

export function linkProblem({source, target, relation}: Link, lookup: Map<string, any>): string {
 const a = lookup.get(source),
  b = lookup.get(target)
 if (source === target) return 'A node cannot connect to itself.'
 if (!a || !b) return 'Drag from the coordinator to empty space to add a node.'
 if (relation === 'depends') {
  if (descriptive(a) || descriptive(b)) return 'Notes and groups use the lower subtask port.'
  if (b.depends?.includes(source)) return 'This dependency already exists.'
 } else if (b.parent) return b.parent === source ? 'This link already exists.' : 'Disconnect the current parent first.'

 // Parent links and execution order are independent graphs.
 const queue = [source],
  seen = new Set<string>()
 while (queue.length) {
  const id = queue.pop()!
  if (id === target) return relation === 'parent' ? 'This would create a circular hierarchy.' : 'This would create a circular dependency.'
  if (seen.has(id)) continue
  seen.add(id)
  const t = lookup.get(id)
  if (relation === 'parent') {
   if (t?.parent) queue.push(t.parent)
  } else queue.push(...(t?.depends || []))
 }
 return ''
}

export function descendants(ids: string[], tasks: any[]) {
 const children = new Map<string, string[]>()
 for (const t of tasks)
  if (t.parent) {
   const siblings = children.get(t.parent)
   if (siblings) siblings.push(t.id)
   else children.set(t.parent, [t.id])
  }
 const all = new Set(ids)
 for (const id of all) for (const child of children.get(id) || []) all.add(child)
 return all
}

export function offset(p: XYPosition, x: number, y: number) {
 return {x: p.x + x, y: p.y + y}
}

// Preserve intentional placements. Fit new cards around existing cards and the larger orb.
const sizeOf = (id: string) => (id === hub ? sizes.hub : shortcuts.includes(id) ? sizes.action : sizes.step)
export function freePosition(at: XYPosition, positions: Layout, moving = '') {
 const card = sizeOf(moving)
 const nearby = Object.entries(positions)
  .flatMap(([id, p]) => {
   const box = sizeOf(id)
   if (p.x + box.width + 22 <= at.x || at.x + card.width + 22 <= p.x) return []
   return [{min: p.y - card.height - 24, max: p.y + box.height + 24}]
  })
  .sort((a, b) => a.min - b.min)
 let down = at.y,
  up = at.y
 for (const {min, max} of nearby) if (down > min && down < max) down = max
 for (const {min, max} of nearby.reverse()) if (up > min && up < max) up = min
 return {x: at.x, y: down - at.y <= at.y - up ? down : up}
}

// Older saved positions used 124px cards. Keep intentional overlaps and
// horizontal placement. Settle only collisions introduced by the activity
// strip, then work back up from the fixed coordinator if a stack reached it.
// Replace entries on the local copy. Never mutate the saved points.
function settleCards(placed: Layout) {
 const legacyHeight = 124
 const gap = 6
 const rows = Object.entries(placed)
  .filter(([id]) => !shortcuts.includes(id))
  .sort(([, a], [, b]) => a.y - b.y)
 const stacked = ([id, a]: [string, XYPosition], [lower, b]: [string, XYPosition]) =>
  id !== hub && b.y - a.y >= legacyHeight && a.x + sizes.step.width > b.x && b.x + sizeOf(lower).width > a.x
 for (let i = 1; i < rows.length; i++) {
  const [id, p] = rows[i]
  if (id === hub) continue
  let y = p.y
  for (let j = 0; j < i; j++) {
   const bottom = placed[rows[j][0]].y + sizes.step.height
   if (y < bottom && stacked(rows[j], rows[i])) y = bottom + gap
  }
  if (y !== p.y) placed[id] = {x: p.x, y}
 }
 const anchor = rows.findIndex(([id]) => id === hub)
 for (let i = anchor - 1; i >= 0; i--) {
  const [id, p] = rows[i]
  let y = placed[id].y
  for (let j = i + 1; j <= anchor; j++) {
   const limit = placed[rows[j][0]].y - sizes.step.height
   if (y > limit && stacked(rows[i], rows[j])) y = limit - gap
  }
  if (y !== placed[id].y) placed[id] = {x: p.x, y}
 }
}

// Automatic layout input. ELK keeps the model order inside each layer
// (forceNodeModelOrder), so this order decides how edges cross. Nodes are
// ranked by their longest incoming chain (dependencies and parents), then each
// rank is sorted by the mean position of its already placed predecessors, so
// siblings stay together under their parent. Ties fall back to the original
// board order. Every step is deterministic and independent of link order.
// Saved manual positions never pass through here; placeNodes applies them first.
type Arc = {source: string; target: string}
export function layoutOrder(ids: string[], links: Arc[]): string[] {
 const index = new Map<string, number>()
 for (const id of ids) if (!index.has(id)) index.set(id, index.size)
 const unique = [...index.keys()]
 const preds = new Map<string, string[]>(unique.map(id => [id, []]))
 const succs = new Map<string, string[]>(unique.map(id => [id, []]))
 for (const {source, target} of links) {
  if (source === target || !index.has(source) || !index.has(target)) continue
  preds.get(target)!.push(source)
  succs.get(source)!.push(target)
 }
 // Longest-path ranks (Kahn). The value of a rank does not depend on queue order.
 const waiting = new Map(unique.map(id => [id, preds.get(id)!.length]))
 const rank = new Map<string, number>()
 const queue = unique.filter(id => !waiting.get(id))
 const done = new Set(queue)
 for (const id of queue) rank.set(id, 0)
 for (let i = 0; i < queue.length; i++) {
  const id = queue[i],
   next = rank.get(id)! + 1
  for (const s of succs.get(id)!) {
   if (next > (rank.get(s) ?? 0)) rank.set(s, next)
   const left = waiting.get(s)! - 1
   waiting.set(s, left)
   if (!left) {
    queue.push(s)
    done.add(s)
   }
  }
 }
 // Cycles should not exist; if they do, rank the remaining nodes in board order.
 for (const id of unique)
  if (!done.has(id)) {
   let r = 0
   for (const p of preds.get(id)!) if (rank.has(p)) r = Math.max(r, rank.get(p)! + 1)
   rank.set(id, r)
   done.add(id)
  }
 const layers: string[][] = []
 for (const id of unique) {
  const r = rank.get(id)!
  layers[r] ??= []
  layers[r].push(id)
 }
 const at = new Map<string, number>()
 const order: string[] = []
 for (const layer of layers) {
  if (!layer) continue
  const keys = new Map(
   layer.map(id => {
    const placed = preds
     .get(id)!
     .filter(p => at.has(p))
     .map(p => at.get(p)!)
    const mean = placed.length ? placed.reduce((sum, p) => sum + p, 0) / placed.length : Infinity
    return [id, {mean, first: placed.length ? Math.min(...placed) : Infinity, index: index.get(id)!}]
   })
  )
  const sorted = [...layer].sort((a, b) => {
   const x = keys.get(a)!,
    y = keys.get(b)!
   return x.mean !== y.mean ? (x.mean < y.mean ? -1 : 1) : x.first !== y.first ? (x.first < y.first ? -1 : 1) : x.index - y.index
  })
  for (const id of sorted) {
   at.set(id, order.length)
   order.push(id)
  }
 }
 return order
}

/** Node ids and edges in layout order. Edges follow their source, then their target. */
export function layoutInput<E extends Arc>(ids: string[], edges: E[]): {ids: string[]; edges: E[]} {
 const order = layoutOrder(ids, edges)
 const at = new Map(order.map((id, i) => [id, i]))
 const of = (id: string) => at.get(id) ?? order.length
 const sorted = edges
  .map((edge, i) => ({edge, i}))
  .sort((a, b) => of(a.edge.source) - of(b.edge.source) || of(a.edge.target) - of(b.edge.target) || a.i - b.i)
  .map(({edge}) => edge)
 return {ids: order, edges: sorted}
}

// Fit-to-view padding. The Activity drawer overlays the bottom of the map
// when expanded, so its covered height joins the bottom padding. Collapsed,
// the drawer sits below the map and the padding equals the previous default.
// A narrow map leaves more than 4% at the sides: far out, the globe is drawn up to 16 px beyond its place (hubScale).
export function fitPadding(covered = 0, height = 0, width = 0) {
 const limit = Math.max(0, height * 0.6)
 const extra = Number.isFinite(covered) && covered > 0 ? Math.round(Math.min(covered, limit)) : 0
 const side = width > 0 && width * 0.04 < 26 ? '26px' : '4%'
 return {top: 55, bottom: 55 + extra, left: side, right: side} as const
}

// A plain record or array. As a guard it keeps `any` as `any` and narrows anything else to an object.
const plain = <V>(value: V): value is V & object =>
 !!value && typeof value === 'object' && (Array.isArray(value) || Object.getPrototypeOf(value) === Object.prototype)
const keyOf = (item: any) => {
 const k = plain(item) && !Array.isArray(item) ? (item.id ?? item.seq) : undefined
 return typeof k === 'string' || typeof k === 'number' ? k : undefined
}
function keyed(list: any[]) {
 const map = new Map<string | number, any>()
 for (const item of list) {
  const k = keyOf(item)
  if (k === undefined || map.has(k)) return null
  map.set(k, item)
 }
 return map
}

/**
 * Structural sharing for JSON board snapshots: returns `prev` (or its parts)
 * wherever `next` has the same content, so unchanged tasks, runs and events
 * keep their identity across board updates. Arrays of records with unique
 * `id` (or `seq`) match by that key, otherwise by position. Never mutates
 * either argument. Content of the result always equals `next`.
 */
export function share<T>(prev: any, next: T, depth = 0): T {
 if (Object.is(prev, next)) return prev
 if (depth > 8 || !plain(prev) || !plain(next) || Array.isArray(prev) !== Array.isArray(next)) return next
 if (Array.isArray(next)) {
  const old = prev as any[]
  const byKey = old.length && next.length ? keyed(old) : null
  const fresh = byKey && keyed(next) ? byKey : null
  let same = old.length === next.length,
   reused = false
  const out = next.map((item, i) => {
   const k = fresh ? keyOf(item) : undefined
   const before = fresh ? (k === undefined ? undefined : fresh.get(k)) : old[i]
   const value = before === undefined ? item : share(before, item, depth + 1)
   if (value !== old[i]) same = false
   if (value !== item) reused = true
   return value
  })
  return (same ? prev : reused ? out : next) as T
 }
 const keys = Object.keys(next)
 if (keys.includes('__proto__')) return next
 let same = keys.length === Object.keys(prev).length,
  reused = false
 const out: any = {}
 for (const key of keys) {
  const value = Object.hasOwn(prev, key) ? share(prev[key], (next as any)[key], depth + 1) : (next as any)[key]
  if (!Object.hasOwn(prev, key) || value !== prev[key]) same = false
  if (value !== (next as any)[key]) reused = true
  out[key] = value
 }
 return (same ? prev : reused ? out : next) as T
}

/** Equal records: same own keys with Object.is values, comparing nested plain values `depth` levels deep. */
export function sameRecord(a: any, b: any, depth = 1): boolean {
 if (Object.is(a, b)) return true
 if (depth <= 0 || !plain(a) || !plain(b) || Array.isArray(a) !== Array.isArray(b)) return false
 const keys = Object.keys(a)
 if (keys.length !== Object.keys(b).length) return false
 for (const key of keys) if (!Object.hasOwn(b, key) || !sameRecord(a[key], b[key], depth - 1)) return false
 return true
}

export function placeNodes(nodes: {id: string; position: XYPosition}[], saved: Layout, automatic: Layout): Layout {
 const placed: Layout = {}
 for (const node of nodes) if (saved[node.id]) placed[node.id] = saved[node.id]
 const restoring = Object.keys(saved).length > 0
 if (restoring) settleCards(placed)
 for (const node of nodes) {
  const id = node.id,
   base = automatic[id] || node.position
  if (!placed[id]) placed[id] = restoring ? freePosition(base, placed, id) : base
 }
 return placed
}
