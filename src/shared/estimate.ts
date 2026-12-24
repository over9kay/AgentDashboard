// Live estimates and run outlook for Nexus 3.8, shared by the browser, the Remote bundle and the benchmark.
// Pure and deterministic: every function takes now as an argument, reads boards as unknown data, never throws and never mutates.
// It reads only ids, statuses, numbers, profile names and the enumerated delivery fields, plus task, profile and run scopes for the
// overlap check alone, so it also works on Remote boards and returns unknown values (null, 'none') where data is missing.
// Known simplifications: the queue order is priority, then board order (schedule.unlockFirst is not modelled), and the simulation
// ignores scope overlaps between queued tasks.

import {STAGES, WAIT_LABELS, currentStage, readDelivery, readTimings, readWait, stageOfPhase, stageTotals} from './delivery.ts'
import type {RunTimings, RunWait, Stage} from './delivery.ts'

export const ROLES = ['Builder', 'Reviewer', 'Researcher'] as const
export type Role = (typeof ROLES)[number]
export type Quantiles = {n: number; p25: number; p50: number; p75: number; p90: number}
/** One role's history: the sample count, quantiles per stage and quantiles of the whole attempt. */
export type RoleHistory = {samples: number; stats: Record<Stage, Quantiles>; total: Quantiles}
export type History = Record<Role, RoleHistory>
export type Confidence = 'none' | 'sparse' | 'fair' | 'good'
export type WaitReason = RunWait['reason']
export type Range = {lowMs: number; highMs: number}
export type OutlookStage = Stage | 'planned' | 'blocked' | 'done'
export type Blocking = WaitReason | 'failed' | 'none'
export type Outlook = {
 task: string | null
 run: string | null
 role: Role | null
 stage: OutlookStage
 stageElapsedMs: number | null
 totals: Record<Stage, number> | null
 queuePosition: number | null
 queueOf: number | null
 queued: boolean
 blocking: Blocking
 blockingLabel: string
 remaining: Range | null
 confidence: Confidence
 samples: number
 next: string
}
export type BoardOutlook = {
 running: number
 queued: number
 waitingToIntegrate: number
 blocked: number
 paused: boolean
 held: boolean
 remaining: Range | null
 confidence: Confidence
 label: string
}
export type AccuracySample = {lowMs: number; highMs: number; actualMs: number}
export type Accuracy = {total: number; within: number; share: number | null; meanAbsErrorMs: number | null}

const MINUTE = 60_000
// An open stage is never shown as finished: its high bound is at least this long.
const OPEN_FLOOR_MS = MINUTE
const DEFAULT_LIMIT = 200
// A parallel project without a saved slot count is limited by the default engine slot count.
const DEFAULT_SLOTS = 4
const MAX_ITEMS = 5000
const MAX_TEXT = 200
const MAX_SCOPE = 4000
const INTEGRATION: readonly Stage[] = ['queue', 'test', 'pictures', 'review', 'publish']
const ATTENTION: readonly string[] = ['Failed', 'Blocked', 'Needs review', 'Interrupted', 'Stopped', 'Awaiting approval']
const SETTLED: readonly string[] = ['Succeeded', 'Planned', 'Retrying']
const QUEUED: readonly string[] = ['Planned', 'Retrying']
// The roles of the default profiles, for boards that do not carry their team.
const DEFAULT_ROLES: ReadonlyMap<string, Role> = new Map<string, Role>([
 ['Developer', 'Builder'],
 ['Frontend', 'Builder'],
 ['Integrator', 'Builder'],
 ['Performance Engineer', 'Builder'],
 ['Architect', 'Researcher'],
 ['Researcher', 'Researcher'],
 ['Reviewer', 'Reviewer'],
 ['QA Engineer', 'Reviewer']
])
const RANK: Readonly<Record<Confidence, number>> = {none: 0, sparse: 1, fair: 2, good: 3}
const STAGE_LABELS: Readonly<Record<OutlookStage, string>> = {
 active: 'Working',
 install: 'Installing dependencies',
 queue: 'Waiting for integration',
 test: 'Testing the combined revision',
 pictures: 'Taking pictures',
 review: 'In independent review',
 publish: 'Publishing',
 planned: 'Queued',
 blocked: 'Needs attention',
 done: 'Done'
}
const WAIT_NEXT: ReadonlyMap<string, string> = new Map([
 ['paused', 'Resume the queue to continue'],
 ['budget', 'Raise the token limit to continue'],
 ['approval', 'Approve or decline the request in Project → Attention'],
 ['prerequisite', 'Starts after its prerequisites succeed'],
 ['scope-overlap', 'Starts when overlapping work finishes'],
 ['slots', 'Starts when an agent slot is free'],
 ['backpressure', 'Starts when the integration queue drains'],
 ['review-slot', 'Independent review starts when a review slot is free'],
 ['installer', 'Continues when the installer is free'],
 ['stale-base', 'Rebuilds on the new base, then integrates'],
 ['batch-split', 'Continues after the batch is split'],
 ['retry-delay', 'Retries automatically after a short delay']
])
const STAGE_NEXT: ReadonlyMap<string, string> = new Map([
 ['install', 'Work continues after dependencies install'],
 ['queue', 'Integrates when the queue reaches it'],
 ['test', 'Independent review follows a passing check'],
 ['pictures', 'Independent review follows the pictures'],
 ['review', 'Publishes after an approving review'],
 ['publish', 'Lands when publishing finishes']
])
const WORDS = ['One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine']
const UNKNOWN_NEXT = 'No next step is known yet'

// Reading

type Entry = Record<string, unknown>

function isRecord(value: unknown): value is Entry {
 return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function field(value: unknown, key: string): unknown {
 try {
  return isRecord(value) ? value[key] : undefined
 } catch {
  return undefined
 }
}

function text(value: unknown): string | null {
 return typeof value === 'string' && value.length > 0 && value.length <= MAX_TEXT ? value : null
}

function finite(value: unknown): number | null {
 return typeof value === 'number' && Number.isFinite(value) ? value : null
}

function list(value: unknown, max = MAX_ITEMS): unknown[] {
 try {
  return Array.isArray(value) ? value.slice(0, max) : []
 } catch {
  return []
 }
}

function roleOf(value: unknown): Role | null {
 return ROLES.find(role => role === value) ?? null
}

function safely<T>(fallback: () => T, work: () => T): T {
 try {
  return work()
 } catch {
  return fallback()
 }
}

type TaskView = {
 id: string
 status: string
 priority: number
 depends: string[]
 profile: string
 kind: string
 archived: boolean
 scope: string
 retryAt: number
}
type RunView = {
 id: string
 task: string | null
 role: Role | null
 check: boolean
 status: string
 live: boolean
 main: boolean
 finished: number | null
 scope: string
 phase: Stage | null
 timings: RunTimings | null
 wait: RunWait | null
}
type View = {
 tasks: TaskView[]
 runs: RunView[]
 paused: boolean
 exhausted: boolean
 slots: number
 auto: Set<string> | null
 backpressure: number
 profiles: Map<string, Role>
 profileScopes: Map<string, string>
}
type Context = {view: View; history: History; now: number}

function scopeText(value: unknown): string {
 return typeof value === 'string' ? value.slice(0, MAX_SCOPE) : ''
}

function readTask(value: unknown): TaskView | null {
 try {
  const id = text(field(value, 'id'))
  if (!id) return null
  return {
   id,
   status: text(field(value, 'status')) ?? '',
   priority: finite(field(value, 'priority')) ?? 0,
   depends: list(field(value, 'depends')).filter((item): item is string => typeof item === 'string'),
   profile: text(field(value, 'profile')) ?? '',
   kind: text(field(value, 'kind')) ?? '',
   archived: Boolean(field(value, 'archivedAt')),
   scope: scopeText(field(value, 'scope')),
   retryAt: finite(field(value, 'retryAt')) ?? 0
  }
 } catch {
  return null
 }
}

function readRun(value: unknown): RunView | null {
 try {
  const id = text(field(value, 'id'))
  if (!id) return null
  return {
   id,
   task: text(field(value, 'task')),
   role: roleOf(field(value, 'role')),
   // Verification nodes run the project's checks in a run with this role.
   check: field(value, 'role') === 'Verification',
   status: text(field(value, 'status')) ?? '',
   live: field(value, 'live') === true,
   main: !field(value, 'parentRun') && field(value, 'conversationTurn') !== true,
   finished: finite(field(value, 'finished')),
   scope: scopeText(field(value, 'scope')),
   phase: stageOfPhase(field(value, 'phase')),
   timings: readTimings(field(value, 'timings')),
   wait: readWait(field(value, 'wait'))
  }
 } catch {
  return null
 }
}

function readView(board: unknown): View | null {
 try {
  if (!isRecord(board)) return null
  const tasks: TaskView[] = []
  const taskIds = new Set<string>()
  for (const item of list(field(board, 'tasks'))) {
   const task = readTask(item)
   if (!task || taskIds.has(task.id)) continue
   taskIds.add(task.id)
   tasks.push(task)
  }
  const runs: RunView[] = []
  const runIds = new Set<string>()
  for (const item of list(field(board, 'runs'))) {
   const run = readRun(item)
   if (!run || runIds.has(run.id)) continue
   runIds.add(run.id)
   runs.push(run)
  }
  const profiles = new Map<string, Role>()
  const profileScopes = new Map<string, string>()
  for (const item of list(field(field(board, 'team'), 'profiles'))) {
   const name = text(field(item, 'name'))
   if (!name) continue
   const role = roleOf(field(item, 'role'))
   if (role && !profiles.has(name)) profiles.set(name, role)
   if (!profileScopes.has(name)) profileScopes.set(name, scopeText(field(item, 'scope')))
  }
  const budget = finite(field(board, 'budget')) ?? 0
  const used = finite(field(board, 'used')) ?? 0
  const slots = finite(field(board, 'slots'))
  const auto = field(board, 'auto')
  return {
   tasks,
   runs,
   paused: field(board, 'paused') === true,
   exhausted: budget > 0 && used >= budget,
   // The scheduler runs one worker at a time unless the project runs in parallel.
   slots: field(board, 'parallel') !== true ? 1 : slots === null ? DEFAULT_SLOTS : Math.min(64, Math.max(1, Math.floor(slots))),
   auto: Array.isArray(auto) ? new Set(list(auto).filter((id): id is string => typeof id === 'string')) : null,
   backpressure: readDelivery(board).schedule?.backpressure ?? 0,
   profiles,
   profileScopes
  }
 } catch {
  return null
 }
}

function latestRun(view: View, taskId: string): RunView | null {
 // Runs are stored newest first.
 return view.runs.find(run => run.main && run.task === taskId) ?? null
}

function taskRole(view: View, task: TaskView): Role | null {
 // Verification nodes run the project's checks, not an agent.
 if (task.kind === 'verification') return null
 return view.profiles.get(task.profile) ?? latestRun(view, task.id)?.role ?? DEFAULT_ROLES.get(task.profile) ?? null
}

function stageOf(run: RunView): Stage {
 const open = run.timings ? currentStage(run.timings) : null
 return open?.stage ?? run.phase ?? 'active'
}

// History

/** Nearest-rank quantile of the finite values for percent 0 to 100. 0 for an empty list. */
export function quantile(values: readonly number[], percent: number): number {
 try {
  const sorted = values.filter(value => Number.isFinite(value)).sort((a, b) => a - b)
  if (!sorted.length) return 0
  const share = Number.isFinite(percent) ? Math.min(100, Math.max(0, percent)) : 50
  // Integer arithmetic keeps the rank exact: 0.9 * 30 is 27.000000000000004, but 90 * 30 / 100 is 27.
  const rank = Math.min(sorted.length, Math.max(1, Math.ceil((share * sorted.length) / 100)))
  return sorted[rank - 1]
 } catch {
  return 0
 }
}

function quantiles(values: number[]): Quantiles {
 return {n: values.length, p25: quantile(values, 25), p50: quantile(values, 50), p75: quantile(values, 75), p90: quantile(values, 90)}
}

function perStage<T>(make: (stage: Stage) => T): Record<Stage, T> {
 return {
  active: make('active'),
  install: make('install'),
  queue: make('queue'),
  test: make('test'),
  pictures: make('pictures'),
  review: make('review'),
  publish: make('publish')
 }
}

function sumStages(totals: Record<Stage, number>): number {
 return STAGES.reduce((sum, stage) => sum + totals[stage], 0)
}

type Sample = {role: Role; finished: number; index: number; totals: Record<Stage, number>}

function roleHistory(samples: readonly Sample[], role: Role, limit: number): RoleHistory {
 const mine = samples.filter(sample => sample.role === role).slice(0, limit)
 return {
  samples: mine.length,
  stats: perStage(stage => quantiles(mine.map(sample => sample.totals[stage]))),
  total: quantiles(mine.map(sample => sumStages(sample.totals)))
 }
}

// Samples are the stage totals of the final attempt of finished, succeeded main runs.
function historyOf(runs: readonly RunView[], limit: number): History {
 const samples: Sample[] = []
 for (const [index, run] of runs.entries()) {
  const last = run.timings?.spans.at(-1)
  if (run.live || !run.main || run.status !== 'Succeeded' || run.finished === null || !run.role || !run.timings || !last) continue
  samples.push({role: run.role, finished: run.finished, index, totals: stageTotals(run.timings, run.finished, last.attempt)})
 }
 samples.sort((a, b) => b.finished - a.finished || a.index - b.index)
 return {
  Builder: roleHistory(samples, 'Builder', limit),
  Reviewer: roleHistory(samples, 'Reviewer', limit),
  Researcher: roleHistory(samples, 'Researcher', limit)
 }
}

function cleanLimit(limit: unknown): number {
 return typeof limit === 'number' && Number.isFinite(limit) && limit >= 0 ? Math.floor(limit) : DEFAULT_LIMIT
}

/** Per-role stage quantiles from finished, succeeded runs with timings, newest first, at most limit samples per role. */
export function stageHistory(board: unknown, limit = DEFAULT_LIMIT): History {
 return safely<History>(
  () => historyOf([], DEFAULT_LIMIT),
  () => historyOf(readView(board)?.runs ?? [], cleanLimit(limit))
 )
}

/** 'none' below 3 samples, 'sparse' for 3 to 7, 'fair' for 8 to 19, 'good' from 20. */
export function confidence(n: number): Confidence {
 if (typeof n !== 'number' || !(n >= 3)) return 'none'
 if (n < 8) return 'sparse'
 if (n < 20) return 'fair'
 return 'good'
}

function weaker(a: Confidence, b: Confidence): Confidence {
 return RANK[b] < RANK[a] ? b : a
}

// Sparse history widens the range to half of p25 and to p90.
function lowOf(q: Quantiles, level: Confidence): number {
 return level === 'sparse' ? q.p25 / 2 : q.p25
}

function highOf(q: Quantiles, level: Confidence): number {
 return level === 'sparse' ? q.p90 : q.p75
}

function context(view: View, now: number): Context {
 return {view, history: historyOf(view.runs, DEFAULT_LIMIT), now}
}

// Outlook of one run or task

function stagesAhead(role: Role, stage: Stage): Stage[] {
 // Installing happens early in an attempt, so the rest of the work follows it.
 const work: Stage[] = stage === 'install' ? ['active'] : []
 if (role !== 'Builder') return work
 if (stage === 'active' || stage === 'install') return [...work, ...INTEGRATION]
 return INTEGRATION.slice(INTEGRATION.indexOf(stage) + 1)
}

function remainingOf(role: Role, stage: Stage, totals: Record<Stage, number> | null, known: RoleHistory, level: Confidence): Range {
 const spent = (name: Stage) => totals?.[name] ?? 0
 const current = known.stats[stage]
 const used = spent(stage)
 // A stage that ran longer than its p90 adds nothing to the low bound but is never shown as finished.
 let low = used > current.p90 ? 0 : Math.max(0, lowOf(current, level) - used)
 let high = Math.max(OPEN_FLOOR_MS, highOf(current, level) - used)
 for (const next of stagesAhead(role, stage)) {
  low += Math.max(0, lowOf(known.stats[next], level) - spent(next))
  high += Math.max(0, highOf(known.stats[next], level) - spent(next))
 }
 return {lowMs: Math.round(low), highMs: Math.round(high)}
}

function labelOf(blocking: Blocking, stage: OutlookStage, status: string): string {
 if (blocking === 'failed') return ATTENTION.includes(status) ? status : STAGE_LABELS.blocked
 if (blocking === 'none') return STAGE_LABELS[stage]
 return WAIT_LABELS[blocking]
}

function build(fields: Omit<Outlook, 'next'>): Outlook {
 return {...fields, next: nextAction(fields)}
}

function liveOutlook(ctx: Context, run: RunView, task: TaskView | null): Outlook {
 const role = run.role ?? (task ? taskRole(ctx.view, task) : null)
 const known = role ? ctx.history[role] : null
 const samples = known?.samples ?? 0
 const level = confidence(samples)
 const now = finite(ctx.now)
 const open = run.timings ? currentStage(run.timings) : null
 const last = run.timings?.spans.at(-1)
 const stage = stageOf(run)
 const totals = run.timings && last && now !== null ? stageTotals(run.timings, now, last.attempt) : null
 const reason = run.wait?.reason ?? 'none'
 const blocking: Blocking = run.status === 'Awaiting approval' ? 'approval' : reason
 const halted = blocking === 'approval' || blocking === 'paused' || blocking === 'budget'
 return build({
  task: run.task,
  run: run.id,
  role,
  stage,
  stageElapsedMs: open && now !== null ? Math.max(0, now - open.start) : null,
  totals,
  queuePosition: run.wait?.position ?? null,
  queueOf: run.wait?.of ?? null,
  queued: true,
  blocking,
  blockingLabel: labelOf(blocking, stage, run.status),
  remaining: role && known && level !== 'none' && !halted ? remainingOf(role, stage, totals, known, level) : null,
  confidence: level,
  samples
 })
}

function settledOutlook(ctx: Context, run: RunView, task: TaskView | null): Outlook {
 const role = run.role ?? (task ? taskRole(ctx.view, task) : null)
 const samples = role ? ctx.history[role].samples : 0
 const last = run.timings?.spans.at(-1)
 const at = run.finished ?? finite(ctx.now)
 const done = run.status === 'Succeeded'
 const blocking: Blocking = done ? 'none' : run.status === 'Awaiting approval' ? 'approval' : 'failed'
 const stage: OutlookStage = done ? 'done' : 'blocked'
 return build({
  task: run.task,
  run: run.id,
  role,
  stage,
  stageElapsedMs: null,
  totals: run.timings && last && at !== null ? stageTotals(run.timings, at, last.attempt) : null,
  queuePosition: null,
  queueOf: null,
  queued: false,
  blocking,
  blockingLabel: labelOf(blocking, stage, run.status),
  remaining: null,
  confidence: confidence(samples),
  samples
 })
}

// Board analysis

type Analysis = {
 byId: Map<string, TaskView>
 live: Map<string, RunView>
 workers: RunView[]
 waiting: number
 attention: Map<string, string>
 blocked: Set<string>
 queue: TaskView[]
 included: TaskView[]
}

// The scheduler starts plain tasks and verification nodes.
function eligible(task: TaskView): boolean {
 return !task.archived && (task.kind === '' || task.kind === 'task' || task.kind === 'verification')
}

function analyse(view: View): Analysis {
 const byId = new Map(view.tasks.map(task => [task.id, task] as const))
 // Live main runs hold the project's agent slots, as in the scheduler.
 const workers = view.runs.filter(run => run.live && run.main)
 const live = new Map<string, RunView>()
 for (const run of workers) if (run.task !== null && !live.has(run.task)) live.set(run.task, run)
 // A verification run tests the project but never waits to integrate.
 const waiting = workers.filter(run => run.task !== null && !run.check && INTEGRATION.includes(stageOf(run))).length
 const tasks = view.tasks.filter(eligible)
 const attention = new Map<string, string>()
 for (const task of tasks) {
  if (live.has(task.id) || SETTLED.includes(task.status)) continue
  const run = latestRun(view, task.id)
  const status = run && !run.live && ATTENTION.includes(run.status) ? run.status : ATTENTION.includes(task.status) ? task.status : null
  if (status !== null) attention.set(task.id, status)
 }
 const blocked = new Set(attention.keys())
 let grew = true
 while (grew) {
  grew = false
  for (const task of tasks) {
   if (blocked.has(task.id) || live.has(task.id) || task.status === 'Succeeded') continue
   if (!task.depends.some(id => blocked.has(id))) continue
   blocked.add(task.id)
   grew = true
  }
 }
 // Scheduler order: priority, then board order (the sort is stable).
 const queue = tasks
  .filter(task => QUEUED.includes(task.status) && !live.has(task.id) && !blocked.has(task.id) && (view.auto === null || view.auto.has(task.id)))
  .sort((a, b) => b.priority - a.priority)
 // Queued tasks that can start once queued or live work finishes. The rest wait on work nobody queued.
 const startable = new Set<string>()
 grew = true
 while (grew) {
  grew = false
  for (const task of queue) {
   if (startable.has(task.id)) continue
   if (!task.depends.every(id => byId.get(id)?.status === 'Succeeded' || live.has(id) || startable.has(id))) continue
   startable.add(task.id)
   grew = true
  }
 }
 return {byId, live, workers, waiting, attention, blocked, queue, included: queue.filter(task => startable.has(task.id))}
}

function scopeParts(scope: string): string[] {
 return scope
  .toLowerCase()
  .split(/[,\n;]/)
  .map(part => part.trim().replaceAll('\\', '/').replace(/^\.\//, '').split('*')[0].replace(/\/$/, ''))
  .filter(Boolean)
}

// The scheduler's scope overlap rule.
function scopeOverlap(a: string, b: string): boolean {
 const left = scopeParts(a)
 const right = scopeParts(b)
 return left.some(x => right.some(y => x === y || x.startsWith(`${y}/`) || y.startsWith(`${x}/`)))
}

// How long a task still waits out its retry delay. 0 without a known now.
function delayOf(now: unknown, task: TaskView): number {
 const at = finite(now)
 return at === null ? 0 : Math.max(0, task.retryAt - at)
}

function plannedBlocking(ctx: Context, a: Analysis, task: TaskView, role: Role | null): Blocking {
 const view = ctx.view
 if (view.paused) return 'paused'
 if (view.exhausted) return 'budget'
 if (delayOf(ctx.now, task) > 0) return 'retry-delay'
 if (task.depends.some(id => a.byId.get(id)?.status !== 'Succeeded')) return 'prerequisite'
 // The scheduler compares the task's scope or, without one, its profile's scope.
 const scope = task.scope || (view.profileScopes.get(task.profile) ?? '')
 const overlap =
  role === 'Builder' &&
  view.runs.some(run => run.role === 'Builder' && run.task !== task.id && (run.live || run.status === 'Awaiting approval') && scopeOverlap(scope, run.scope))
 if (overlap) return 'scope-overlap'
 if (a.workers.length >= view.slots) return 'slots'
 // A verification node starts only when nothing on the board is running.
 if (task.kind === 'verification' && view.runs.some(run => run.live)) return 'slots'
 // Only builders are held while the integration queue is full.
 if (role === 'Builder' && view.backpressure > 0 && a.waiting >= view.backpressure) return 'backpressure'
 return 'none'
}

// Simulation

type LiveEnd = {task: string | null; lowMs: number; highMs: number}
type Sim = {finish: Map<string, number>; makespan: number}
type PlanReason = 'ok' | 'idle' | 'history' | 'approval' | 'paused' | 'budget'
type Plan = {level: Confidence; reason: PlanReason; low: Sim | null; high: Sim | null}

function halt(blocking: Blocking): PlanReason {
 return blocking === 'approval' || blocking === 'paused' || blocking === 'budget' ? blocking : 'history'
}

function taskOf(a: Analysis, id: string | null): TaskView | null {
 return id === null ? null : (a.byId.get(id) ?? null)
}

// List scheduling as the scheduler does it: whenever a slot is free, the first queued task in scheduler order whose prerequisites finished
// and whose retry delay passed starts. A verification node first in line waits until nothing runs and holds the queue until then.
function schedule(
 view: View,
 a: Analysis,
 ends: readonly LiveEnd[],
 durations: ReadonlyMap<string, Range>,
 releases: ReadonlyMap<string, number>,
 side: keyof Range
): Sim {
 const finish = new Map<string, number>()
 const running: number[] = []
 for (const end of ends) {
  running.push(end[side])
  if (end.task !== null) finish.set(end.task, Math.max(finish.get(end.task) ?? 0, end[side]))
 }
 const ready = (task: TaskView, time: number) =>
  (releases.get(task.id) ?? 0) <= time &&
  task.depends.every(id => a.byId.get(id)?.status === 'Succeeded' || (finish.get(id) ?? Number.POSITIVE_INFINITY) <= time)
 const pending = [...a.included]
 let time = 0
 while (pending.length) {
  const busy = running.filter(end => end > time).length
  const index = busy < view.slots ? pending.findIndex(task => ready(task, time)) : -1
  if (index >= 0 && !(pending[index].kind === 'verification' && busy > 0)) {
   const [task] = pending.splice(index, 1)
   const end = time + (durations.get(task.id)?.[side] ?? 0)
   running.push(end)
   finish.set(task.id, end)
   continue
  }
  const events = [...running, ...pending.map(task => releases.get(task.id) ?? 0)]
  const next = events.reduce((soonest, end) => (end > time && end < soonest ? end : soonest), Number.POSITIVE_INFINITY)
  if (!Number.isFinite(next)) break
  time = next
 }
 return {finish, makespan: running.reduce((latest, end) => Math.max(latest, end), 0)}
}

// Each queued task takes its role's attempt duration: p25 for the low bound and p75 for the high bound (half p25 and p90 when sparse).
function plan(ctx: Context, a: Analysis): Plan {
 const ends: LiveEnd[] = []
 const durations = new Map<string, Range>()
 let level: Confidence = 'good'
 let involved = false
 let reason: PlanReason = 'ok'
 for (const run of a.workers) {
  const out = liveOutlook(ctx, run, taskOf(a, run.task))
  if (!out.role) {
   // Coordinator turns and checks hold a slot only briefly.
   ends.push({task: run.task, lowMs: 0, highMs: 0})
   continue
  }
  involved = true
  level = weaker(level, out.confidence)
  if (out.remaining) ends.push({task: run.task, lowMs: out.remaining.lowMs, highMs: out.remaining.highMs})
  else if (reason === 'ok') reason = out.confidence === 'none' ? 'history' : halt(out.blocking)
 }
 const releases = new Map<string, number>()
 for (const task of a.included) {
  const delay = delayOf(ctx.now, task)
  if (delay > 0) releases.set(task.id, delay)
  if (task.kind === 'verification') {
   // Verification nodes run the project's checks briefly, like coordinator turns.
   durations.set(task.id, {lowMs: 0, highMs: 0})
   continue
  }
  const role = taskRole(ctx.view, task)
  const known = role ? ctx.history[role] : null
  const own = confidence(known?.samples ?? 0)
  involved = true
  level = weaker(level, own)
  if (known && own !== 'none') durations.set(task.id, {lowMs: lowOf(known.total, own), highMs: highOf(known.total, own)})
  else if (reason === 'ok') reason = 'history'
 }
 // Queued verification nodes alone give nothing to measure.
 if (!involved) return {level: 'none', reason: a.included.length ? 'history' : 'idle', low: null, high: null}
 if (reason !== 'ok') return {level, reason, low: null, high: null}
 return {
  level,
  reason,
  low: schedule(ctx.view, a, ends, durations, releases, 'lowMs'),
  high: schedule(ctx.view, a, ends, durations, releases, 'highMs')
 }
}

function taskOutlookIn(ctx: Context, a: Analysis, task: TaskView): Outlook {
 const live = a.live.get(task.id)
 if (live) return liveOutlook(ctx, live, task)
 const role = taskRole(ctx.view, task)
 const samples = role ? ctx.history[role].samples : 0
 const latest = latestRun(ctx.view, task.id)
 const base = {task: task.id, run: latest?.id ?? null, role, stageElapsedMs: null, totals: null, samples}
 const unplaced = {queuePosition: null, queueOf: null, queued: false, remaining: null, confidence: confidence(samples)}
 if (task.status === 'Succeeded') return build({...base, ...unplaced, stage: 'done', blocking: 'none', blockingLabel: STAGE_LABELS.done})
 const status = a.attention.get(task.id)
 // The run that needs attention describes the task, including how far it got.
 if (status !== undefined && latest && !latest.live && latest.status === status) return settledOutlook(ctx, latest, task)
 if (status !== undefined) {
  const blocking = status === 'Awaiting approval' ? 'approval' : 'failed'
  return build({...base, ...unplaced, stage: 'blocked', blocking, blockingLabel: labelOf(blocking, 'blocked', status)})
 }
 if (a.blocked.has(task.id)) return build({...base, ...unplaced, stage: 'blocked', blocking: 'prerequisite', blockingLabel: WAIT_LABELS.prerequisite})
 const index = a.included.indexOf(task)
 const queued = a.queue.includes(task)
 const blocking = plannedBlocking(ctx, a, task, role)
 let remaining: Range | null = null
 let level = confidence(samples)
 if (index >= 0 && blocking !== 'paused' && blocking !== 'budget') {
  const outlook = plan(ctx, a)
  const low = outlook.low?.finish.get(task.id)
  const high = outlook.high?.finish.get(task.id)
  if (low !== undefined && high !== undefined) {
   remaining = {lowMs: Math.round(low), highMs: Math.round(Math.max(low, high))}
   level = outlook.level
  }
 }
 return build({
  ...base,
  stage: 'planned',
  queuePosition: index >= 0 ? index + 1 : null,
  queueOf: index >= 0 ? a.included.length : null,
  queued,
  blocking,
  blockingLabel: queued ? labelOf(blocking, 'planned', task.status) : 'Not queued',
  remaining,
  confidence: level
 })
}

/** Outlook of one run: live runs from their open span and wait record, finished runs as done or blocked. Null when the run is unknown. */
export function runOutlook(board: unknown, runId: unknown, now: number): Outlook | null {
 return safely<Outlook | null>(
  () => null,
  () => {
   const view = readView(board)
   const run = view?.runs.find(item => item.id === runId)
   if (!view || !run) return null
   const ctx = context(view, now)
   const task = view.tasks.find(item => item.id === run.task) ?? null
   return run.live ? liveOutlook(ctx, run, task) : settledOutlook(ctx, run, task)
  }
 )
}

/** Outlook of one task. A task with a live run gets that run's outlook. Null for unknown or archived tasks. */
export function taskOutlook(board: unknown, taskId: unknown, now: number): Outlook | null {
 return safely<Outlook | null>(
  () => null,
  () => {
   const view = readView(board)
   const task = view?.tasks.find(item => item.id === taskId)
   if (!view || !task || task.archived) return null
   return taskOutlookIn(context(view, now), analyse(view), task)
  }
 )
}

function emptyBoard(): BoardOutlook {
 return {running: 0, queued: 0, waitingToIntegrate: 0, blocked: 0, paused: false, held: false, remaining: null, confidence: 'none', label: 'No estimate yet'}
}

function planLabel(reason: PlanReason, blocked: number): string {
 if (reason === 'idle') return blocked > 0 ? 'Blocked work needs attention' : 'Nothing queued'
 if (reason === 'approval' || reason === 'paused' || reason === 'budget') return WAIT_LABELS[reason]
 return 'Not enough history yet'
}

/** Counts and the remaining makespan of the board. Depends only on the board and now, so every payload recalculates it. */
export function boardOutlook(board: unknown, now: number): BoardOutlook {
 return safely<BoardOutlook>(emptyBoard, () => {
  const view = readView(board)
  if (!view) return emptyBoard()
  const a = analyse(view)
  const result = plan(context(view, now), a)
  const blocked = a.blocked.size + a.queue.length - a.included.length
  const counts = {
   running: a.workers.filter(run => run.task !== null && (run.check || !INTEGRATION.includes(stageOf(run)))).length,
   queued: a.included.length,
   waitingToIntegrate: a.waiting,
   blocked,
   paused: view.paused,
   held: view.backpressure > 0 && a.waiting >= view.backpressure,
   confidence: result.level
  }
  if (view.paused) return {...counts, remaining: null, label: 'Queue paused'}
  if (view.exhausted) return {...counts, remaining: null, label: 'Token limit reached'}
  if (!result.low || !result.high) return {...counts, remaining: null, label: planLabel(result.reason, blocked)}
  const remaining = {lowMs: Math.round(result.low.makespan), highMs: Math.round(Math.max(result.low.makespan, result.high.makespan))}
  return {...counts, remaining, label: estimateText(remaining, result.level === 'sparse')}
 })
}

// Wording

function ahead(position: number | null): string {
 if (position === null) return 'Integrates when the queue reaches it'
 // Positions count from 1, so position 1 integrates next.
 const before = Math.max(0, Math.floor(position) - 1)
 if (before === 0) return 'Integrates next'
 if (before === 1) return 'One run integrates before this one'
 return `${before <= WORDS.length ? WORDS[before - 1] : String(before)} runs integrate before this one`
}

function merged(totals: unknown): boolean {
 return INTEGRATION.some(stage => (finite(field(totals, stage)) ?? 0) > 0)
}

/** One short sentence from a fixed table that says what happens next. */
export function nextAction(outlook: unknown): string {
 try {
  const stage = field(outlook, 'stage')
  const blocking = field(outlook, 'blocking')
  if (stage === 'done') return 'Nothing left to do'
  if (blocking === 'failed') return merged(field(outlook, 'totals')) ? 'Inspect the run and retry the merge' : 'Inspect the run and retry it'
  if (stage === 'blocked' && blocking === 'prerequisite') return 'Fix the blocked prerequisite first'
  if (blocking === 'integration-queue') return ahead(finite(field(outlook, 'queuePosition')))
  const waiting = typeof blocking === 'string' ? WAIT_NEXT.get(blocking) : undefined
  if (waiting) return waiting
  if (stage === 'planned') return field(outlook, 'queued') === false ? 'Add it to the queue to start it' : 'Starts when the scheduler reaches it'
  if (stage === 'blocked') return 'Inspect the run before it continues'
  if (stage === 'active')
   return field(outlook, 'role') === 'Builder' ? 'Integration starts when the agent finishes' : 'The report arrives when the agent finishes'
  return (typeof stage === 'string' ? STAGE_NEXT.get(stage) : undefined) ?? UNKNOWN_NEXT
 } catch {
  return UNKNOWN_NEXT
 }
}

function minutesOf(ms: number, round: 'floor' | 'ceil' | 'round'): number {
 const minutes = ms / MINUTE
 // Past an hour, five-minute steps keep the text short.
 const step = minutes >= 60 ? 5 : 1
 return Math[round](minutes / step) * step
}

function duration(minutes: number): string {
 if (minutes < 60) return `${minutes} min`
 const hours = Math.floor(minutes / 60)
 const rest = minutes % 60
 return rest ? `${hours} h ${rest} min` : `${hours} h`
}

/** A compact range such as 'under 1 min', '5-10 min' or '1 h 10 min-1 h 40 min'. Equal bounds collapse to one value. */
export function formatRange(lowMs: number, highMs: number): string {
 const a = finite(lowMs)
 const b = finite(highMs)
 if (a === null || b === null) return 'unknown'
 const low = Math.max(0, Math.min(a, b))
 const high = Math.max(0, a, b)
 if (high < MINUTE) return 'under 1 min'
 if (low === high) return duration(minutesOf(low, 'round'))
 const from = minutesOf(low, 'floor')
 const to = minutesOf(high, 'ceil')
 if (from < 1) return `under ${duration(to)}`
 if (from === to) return duration(from)
 if (to < 60) return `${from}-${to} min`
 return `${duration(from)}-${duration(to)}`
}

function estimateText(range: Range, rough: boolean): string {
 return `Est. ${formatRange(range.lowMs, range.highMs)}${rough ? ' (rough)' : ''}`
}

/** The estimate line ('Est. 5-10 min', '(rough)' for sparse history, 'No estimate yet' without a range) and a detail line. */
export function formatOutlook(outlook: unknown): {estimate: string; detail: string} {
 try {
  const remaining = field(outlook, 'remaining')
  const low = finite(field(remaining, 'lowMs'))
  const high = finite(field(remaining, 'highMs'))
  const range = low !== null && high !== null ? {lowMs: low, highMs: high} : null
  const done = field(outlook, 'stage') === 'done'
  const estimate = done ? 'Done' : range ? estimateText(range, field(outlook, 'confidence') === 'sparse') : 'No estimate yet'
  const label = text(field(outlook, 'blockingLabel')) ?? 'Unknown'
  const position = finite(field(outlook, 'queuePosition'))
  const of = finite(field(outlook, 'queueOf'))
  return {estimate, detail: position !== null && of !== null ? `${label} (${position} of ${of})` : label}
 } catch {
  return {estimate: 'No estimate yet', detail: 'Unknown'}
 }
}

/** How often actual durations fell inside the estimated range. The error is the distance to the nearest bound, 0 inside. */
export function accuracy(samples: readonly AccuracySample[]): Accuracy {
 let total = 0
 let within = 0
 let error = 0
 for (const item of list(samples, 1_000_000)) {
  const low = finite(field(item, 'lowMs'))
  const high = finite(field(item, 'highMs'))
  const actual = finite(field(item, 'actualMs'))
  if (low === null || high === null || actual === null) continue
  const from = Math.min(low, high)
  const to = Math.max(low, high)
  total += 1
  if (actual < from) error += from - actual
  else if (actual > to) error += actual - to
  else within += 1
 }
 return {total, within, share: total ? within / total : null, meanAbsErrorMs: total ? error / total : null}
}
