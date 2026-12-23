// Pure start scheduling decisions for Nexus 3.8: unlock counts, ready ordering and start backpressure.
// Side-effect free. A missing schedule setting means exact 3.7 behaviour.

import type {DeliverySettings, RunWait} from '../../src/shared/delivery.ts'

export type UnlockTask = {id: string; depends: string[]; status: string; archivedAt?: number; kind?: string}
export type ReadyTask = {id: string; priority: number}
type Schedule = Pick<NonNullable<DeliverySettings['schedule']>, 'unlockFirst'>
export type StartGate = {hold: false} | {hold: true; reason: Extract<RunWait['reason'], 'backpressure'>}

export const MAX_UNLOCK_TASKS = 2000

function open(task: UnlockTask) {
 return task.status !== 'Succeeded' && !task.archivedAt
}

/**
 * For each task that is neither Succeeded nor archived, the number of other such tasks that depend on it directly or transitively.
 * Only open tasks form the graph. Safe on cycles, self references and unknown ids, and reads at most MAX_UNLOCK_TASKS tasks.
 */
export function unlockCounts(tasks: readonly UnlockTask[]): Map<string, number> {
 const ids = new Set<string>()
 const live: UnlockTask[] = []
 for (const task of tasks.slice(0, MAX_UNLOCK_TASKS)) {
  if (!open(task) || ids.has(task.id)) continue
  ids.add(task.id)
  live.push(task)
 }
 const dependents = new Map<string, string[]>()
 for (const task of live) {
  for (const id of new Set(Array.isArray(task.depends) ? task.depends : [])) {
   if (id === task.id || !ids.has(id)) continue
   const list = dependents.get(id)
   if (list) list.push(task.id)
   else dependents.set(id, [task.id])
  }
 }
 const counts = new Map<string, number>()
 for (const task of live) {
  const seen = new Set<string>([task.id])
  // A breadth-first walk: the array iterator also visits entries pushed during the loop.
  const queue = [task.id]
  for (const id of queue) {
   for (const next of dependents.get(id) ?? []) {
    if (seen.has(next)) continue
    seen.add(next)
    queue.push(next)
   }
  }
  counts.set(task.id, seen.size - 1)
 }
 return counts
}

/**
 * A new array of ready tasks in start order. Without unlockFirst this is exactly the 3.7 priority sort.
 * With unlockFirst: priority descending, then unlock count descending, then original position. Explicit priority always wins.
 */
export function orderReady<T extends ReadyTask>(ready: readonly T[], tasks: readonly UnlockTask[], schedule?: Schedule): T[] {
 if (!schedule?.unlockFirst) return [...ready].sort((a, c) => c.priority - a.priority)
 const counts = unlockCounts(tasks)
 return ready
  .map((task, index) => ({task, index, unlocks: counts.get(task.id) ?? 0}))
  .sort((a, c) => c.task.priority - a.task.priority || c.unlocks - a.unlocks || a.index - c.index)
  .map(entry => entry.task)
}

/** Holds a Builder start while this project's runs waiting to integrate reach a positive backpressure threshold. Never holds other roles. */
export function startGate({role, waiting, backpressure}: {role: string; waiting: number; backpressure?: number}): StartGate {
 if (role === 'Builder' && typeof backpressure === 'number' && backpressure > 0 && waiting >= backpressure) return {hold: true, reason: 'backpressure'}
 return {hold: false}
}
