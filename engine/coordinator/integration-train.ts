// Integration train driver for Nexus 3.8. It turns the pure queue rules (integration-queue.ts) and the evidence gate (evidence.ts)
// into one serialized integration procedure per repository. Every side effect is an injected port: no Git, file system, timers or clock here.
// The branch only advances to a tip that advanceDecision approved inside the same lock() callback, and each tip is published at most once.
// Unused until the Integrator wires it in; the benchmark drives the same code with simulated ports.

import {effortRank, PHASES} from '../../src/shared/delivery.ts'
import type {RunWait} from '../../src/shared/delivery.ts'
import {advanceDecision, chainOk, furthest, rebased, requirements, satisfied, shrink} from './evidence.ts'
import type {Evidence, Member, Requirement, ReviewEvidence} from './evidence.ts'
import {admits, enqueue, onConflict, planBatch, requeueFront, splitOnCheck, splitOnReject, cancel as unqueue, position as placeOf} from './integration-queue.ts'
import type {Entry, Staged} from './integration-queue.ts'

type Maybe<T> = T | Promise<T>

/** What the train needs to know about a run. A missing scope means no declared scope and missing depends means none, as in 3.7. */
export type RunFacts = {run: string; task: string; target: string; mode: string; scope?: string; depends?: string[]}
export type HeadState = {branch: string; head: string; clean: boolean}
/**
 * candidate is the merge commit, base its first parent. commit, when given, is the builder's own commit.
 * unchanged means the target branch already contains the change, covered that only the unlanded candidate ahead does.
 */
export type StageResult =
 {status: 'staged'; candidate: string; base: string; files: string[]; commit?: string} | {status: 'unchanged'} | {status: 'covered'} | {status: 'conflict'}
export type Approval = {reviewer: string; reviewerRole: string; reviewerMain: boolean; effort: string}
export type ReviewRequest<R> = {scope: 'member' | 'batch'; target: string; base: string; runs: R[]; floor: string}
export type Advance = {branch: string; base: string; tip: string}
/** One landed member: merge and parent are its own candidate, base and tip the advance that carried it. */
export type Merge = {branch: string; base: string; tip: string; merge: string; parent: string; files: string[]}
export type TrainEvent =
 {kind: 'phase'; label: string} | {kind: 'wait'; wait: RunWait | null} | {kind: 'check' | 'review'; status: 'running' | 'passed' | 'failed'}
export type Outcome =
 | {status: 'merged'; merge: Merge}
 | {status: 'unchanged'}
 | {status: 'rejected'; kind: 'check' | 'review' | 'conflict' | 'stale'; message: string}
 | {status: 'cancelled'}
/** parallel is 1 to 4; rebuilds (default 3) caps how often one run is rebuilt after the base moved. */
export type TrainOptions = {parallel: number; batch: {enabled: boolean; max: number}; rebuilds?: number}
export type TrainPorts<R> = {
 facts(run: R): RunFacts
 floor(run: R, files: string[]): Maybe<string>
 lock<T>(work: () => Promise<T>): Promise<T>
 head(): Maybe<HeadState>
 stage(run: R, onto: string | null): Maybe<StageResult>
 check(tip: string, runs: R[], signal: AbortSignal): Promise<unknown>
 review(request: ReviewRequest<R>, signal: AbortSignal): Promise<Approval>
 unchanged(run: R): Maybe<unknown>
 advance(target: Advance): Maybe<unknown>
 settle(run: R, merge: Merge): Maybe<unknown>
 publish(target: Advance): Maybe<unknown>
 report(run: R, event: TrainEvent): unknown
 /** Optional clock for the since field of wait records. Without it since is 0. */
 now?(): number
}
/** size() counts every run that is queued or in flight. */
export type Train<R> = {
 submit(run: R, signal?: AbortSignal): Promise<Outcome>
 cancel(run: R): void
 position(run: R): number | null
 size(): number
 idle(): Promise<void>
}

type Status = 'idle' | 'running' | 'passed' | 'failed'
type Failure = 'check' | 'review' | 'conflict' | 'stale'
type Reason = {kind: Failure | 'cancelled'; message: string}
type Config = {parallel: number; size: number; mode: 'each' | 'tip'; rebuilds: number}
type Item<R> = {
 run: R
 id: string
 entry: Entry
 since: number
 promise: Promise<Outcome>
 resolve: (outcome: Outcome) => void
 detach: () => void
 cancelled: boolean
 done: boolean
 slot: Slot<R> | null
}
// One staged member. Its controller covers its own check and member review.
type Slot<R> = {item: Item<R>; member: Member; controller: AbortController; check: Status; review: Status; message: string; held: boolean}
// The tip check and batch review of mode 'tip', renewed whenever the members change.
type Tip = {controller: AbortController; check: Status; review: Status; message: string}
type Result<R> = {controller: AbortController; slot: Slot<R> | null; requirement: Requirement; ok: boolean; value: unknown; message: string}
type Round<R> = {
 mode: 'each' | 'tip'
 parallel: number
 rebuilds: number
 members: Item<R>[]
 slots: Slot<R>[]
 returned: Item<R>[]
 evidence: Evidence
 tip: Tip
 inbox: Result<R>[]
 fresh: boolean
 dirty: boolean
 waiter: (() => void) | null
}
type Step =
 | {kind: 'wait' | 'advanced' | 'rebuild'}
 | {kind: 'reject'; culprits: string[]}
 | {kind: 'changed'; run: string; message: string}
 | {kind: 'failed'; runs: string[]; message: string}

const MEMBER_CHECK = 'Running configured check'
const TIP_CHECK = 'Testing combined revision'
const MEMBER_REVIEW = 'Independent review'

function messageOf(error: unknown): string {
 if (error instanceof Error && error.message !== '') return error.message
 try {
  return String(error)
 } catch {
  return 'unknown error'
 }
}

function baseMoved(error: unknown): boolean {
 return typeof error === 'object' && error !== null && 'code' in error && error.code === 'BASE_MOVED'
}

function bounded(value: unknown, min: number, max: number, fallback: number): number {
 return typeof value === 'number' && Number.isInteger(value) ? Math.min(max, Math.max(min, value)) : fallback
}

function readOptions(read: () => TrainOptions): TrainOptions | null {
 try {
  return read()
 } catch {
  return null
 }
}

/** Unreadable options fall back to one member at a time without batching, which is the 3.7 procedure. */
function configure(read: () => TrainOptions): Config {
 const raw = readOptions(read)
 const parallel = bounded(raw?.parallel, 1, 4, 1)
 const batching = raw?.batch?.enabled === true
 const size = batching ? bounded(raw?.batch?.max, 1, 8, 1) : parallel
 return {parallel, size, mode: batching ? 'tip' : 'each', rebuilds: bounded(raw?.rebuilds, 0, Number.MAX_SAFE_INTEGER, 3)}
}

function readApproval(value: unknown): Approval | null {
 if (typeof value !== 'object' || value === null) return null
 if (!('reviewer' in value) || !('reviewerRole' in value) || !('reviewerMain' in value) || !('effort' in value)) return null
 const {reviewer, reviewerRole, reviewerMain, effort} = value
 if (typeof reviewer !== 'string' || typeof reviewerRole !== 'string' || typeof reviewerMain !== 'boolean' || typeof effort !== 'string') return null
 return {reviewer, reviewerRole, reviewerMain, effort}
}

function reasons(runs: readonly string[], kind: Reason['kind'], message: string): Map<string, Reason> {
 return new Map(runs.map((run): [string, Reason] => [run, {kind, message}]))
}

function freshTip(): Tip {
 return {controller: new AbortController(), check: 'idle', review: 'idle', message: ''}
}

function renewTip<R>(round: Round<R>) {
 round.tip.controller.abort()
 round.tip = freshTip()
}

function wake<R>(round: Round<R>) {
 round.dirty = true
 const waiter = round.waiter
 round.waiter = null
 if (waiter) waiter()
}

function sleep<R>(round: Round<R>): Promise<void> {
 if (round.dirty) return Promise.resolve()
 return new Promise<void>(resolve => {
  round.waiter = resolve
 })
}

function reviewing<R>(round: Round<R>): number {
 return round.slots.filter(slot => slot.review === 'running').length + (round.tip.review === 'running' ? 1 : 0)
}

function busy<R>(round: Round<R>): number {
 return reviewing(round) + round.slots.filter(slot => slot.check === 'running').length + (round.tip.check === 'running' ? 1 : 0)
}

function stop<R>(round: Round<R>) {
 round.tip.controller.abort()
 for (const slot of round.slots) slot.controller.abort()
}

export function integrationTrain<R>(ports: TrainPorts<R>, options: () => TrainOptions): Train<R> {
 const items = new Map<string, Item<R>>()
 // Every tip this train advanced to. publish runs once per entry.
 const ledger = new Set<string>()
 let queue: Entry[] = []
 // Groups from a split tip check that must form the next rounds exactly.
 let forced: string[][] = []
 let sequence = 0
 let running = false
 let current: Round<R> | null = null
 let idlers: (() => void)[] = []

 function now(): number {
  try {
   const value = ports.now ? ports.now() : 0
   return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : 0
  } catch {
   return 0
  }
 }

 function tell(item: Item<R>, event: TrainEvent) {
  try {
   ports.report(item.run, event)
  } catch {
   // A failing reporter never changes the integration.
  }
 }

 function tellAll(slots: readonly Slot<R>[], event: TrainEvent) {
  for (const slot of slots) tell(slot.item, event)
 }

 function idOf(run: R): string | null {
  try {
   const id = ports.facts(run).run
   return typeof id === 'string' && id !== '' ? id : null
  } catch {
   return null
  }
 }

 function settleIdle() {
  if (running || queue.length > 0) return
  const waiting = idlers
  idlers = []
  for (const resolve of waiting) resolve()
 }

 function finish(item: Item<R>, outcome: Outcome) {
  if (item.done) return
  item.done = true
  item.slot = null
  items.delete(item.id)
  queue = unqueue(queue, item.id)
  item.detach()
  item.resolve(outcome)
 }

 function reject(item: Item<R>, kind: Failure, message: string) {
  finish(item, {status: 'rejected', kind, message})
 }

 function reportWaits() {
  for (const [index, entry] of queue.entries()) {
   const item = items.get(entry.run)
   if (item) tell(item, {kind: 'wait', wait: {reason: 'integration-queue', since: item.since, position: index + 1, of: queue.length}})
  }
 }

 /** Puts a member back at the front of the queue, behind this round and in round order with the other members put back. */
 function putBack(round: Round<R>, item: Item<R>) {
  if (item.done) return
  item.slot = null
  item.since = now()
  const order = (one: Item<R>) => round.members.indexOf(one)
  round.returned = [...round.returned.filter(other => other !== item && !other.done), item].sort((one, two) => order(one) - order(two))
  queue = requeueFront(
   queue,
   round.returned.map(other => other.entry)
  )
  reportWaits()
 }

 function drop(item: Item<R>) {
  if (item.done) return
  if (placeOf(queue, item.id) !== null) {
   tell(item, {kind: 'wait', wait: null})
   finish(item, {status: 'cancelled'})
   reportWaits()
   settleIdle()
   return
  }
  // In the current round: stop its own work now; the round removes it like a rejected member.
  item.cancelled = true
  if (item.slot) item.slot.controller.abort()
  if (current) wake(current)
 }

 function submit(run: R, signal?: AbortSignal): Promise<Outcome> {
  let facts: RunFacts
  try {
   facts = ports.facts(run)
  } catch (error) {
   return Promise.resolve<Outcome>({status: 'rejected', kind: 'conflict', message: `The run could not be read: ${messageOf(error)}`})
  }
  const id = typeof facts === 'object' && facts !== null ? facts.run : undefined
  if (typeof id !== 'string' || id === '') return Promise.resolve<Outcome>({status: 'rejected', kind: 'conflict', message: 'The run has no id'})
  const known = items.get(id)
  if (known) return known.promise
  if (signal?.aborted) return Promise.resolve<Outcome>({status: 'cancelled'})
  const {promise, resolve} = Promise.withResolvers<Outcome>()
  sequence += 1
  const entry: Entry = {
   run: id,
   task: facts.task,
   enqueued: sequence,
   target: facts.target,
   mode: facts.mode,
   scope: facts.scope ?? '',
   depends: facts.depends ?? [],
   attempts: 0
  }
  const item: Item<R> = {run, id, entry, since: now(), promise, resolve, detach: () => undefined, cancelled: false, done: false, slot: null}
  if (signal) {
   const abort = () => drop(item)
   signal.addEventListener('abort', abort, {once: true})
   item.detach = () => signal.removeEventListener('abort', abort)
  }
  items.set(id, item)
  queue = enqueue(queue, entry)
  tell(item, {kind: 'wait', wait: {reason: 'integration-queue', since: item.since, position: queue.length, of: queue.length}})
  pump()
  return promise
 }

 function cancel(run: R) {
  const id = idOf(run)
  const item = id === null ? undefined : items.get(id)
  if (item) drop(item)
 }

 function idle(): Promise<void> {
  if (!running && queue.length === 0) return Promise.resolve()
  return new Promise<void>(resolve => {
   idlers.push(resolve)
  })
 }

 function pump() {
  if (running || queue.length === 0) return
  running = true
  void cycle()
 }

 async function cycle() {
  // Yield once so runs submitted in the same turn can share the first round.
  await Promise.resolve()
  try {
   while (queue.length > 0) await runRound()
  } catch (error) {
   // A defect in the driver never advances anything and never strands a run.
   for (const item of [...items.values()]) reject(item, 'stale', `Integration stopped: ${messageOf(error)}`)
  } finally {
   running = false
   current = null
   settleIdle()
  }
 }

 async function runRound() {
  const config = configure(options)
  const members = plan(config)
  reportWaits()
  const round: Round<R> = {
   mode: config.mode,
   parallel: config.parallel,
   rebuilds: config.rebuilds,
   members,
   slots: [],
   returned: [],
   evidence: {branch: '', base: '', mode: config.mode, members: [], checks: [], reviews: []},
   tip: freshTip(),
   inbox: [],
   fresh: false,
   dirty: false,
   waiter: null
  }
  current = round
  try {
   if (members.length > 0 && (await stageRound(round))) await drive(round)
  } finally {
   stop(round)
   current = null
  }
 }

 /** Step 1: the next group, a pending split group first, and out of the queue. */
 function plan(config: Config): Item<R>[] {
  let entries: Entry[] = []
  while (entries.length === 0 && forced.length > 0) {
   const [group, ...others] = forced
   forced = others
   entries = queue.filter(entry => group.includes(entry.run))
   if (entries.length > config.size) {
    forced = [entries.slice(config.size).map(entry => entry.run), ...forced]
    entries = entries.slice(0, config.size)
   }
  }
  if (entries.length === 0) entries = planBatch(queue, {size: config.size}).members
  const runs = new Set(entries.map(entry => entry.run))
  queue = queue.filter(entry => !runs.has(entry.run))
  return entries.flatMap(entry => {
   const item = items.get(entry.run)
   return item ? [item] : []
  })
 }

 /** Resolves a member cancelled before it reached the validation loop. */
 function gone(item: Item<R>): boolean {
  if (item.cancelled) finish(item, {status: 'cancelled'})
  return item.done
 }

 /** Step 2: stage the members in one lock() and build the evidence on the head read there. */
 async function stageRound(round: Round<R>): Promise<boolean> {
  for (const item of round.members) {
   tell(item, {kind: 'wait', wait: null})
   tell(item, {kind: 'phase', label: PHASES.staging})
  }
  let head: HeadState
  try {
   head = await ports.lock(() => stageInLock(round))
  } catch (error) {
   round.slots = []
   for (const item of round.members) if (placeOf(queue, item.id) === null) reject(item, 'conflict', `Staging failed: ${messageOf(error)}`)
   return false
  }
  if (round.slots.length === 0) return false
  round.evidence = {branch: head.branch, base: head.head, mode: round.mode, members: round.slots.map(slot => slot.member), checks: [], reviews: []}
  if (chainOk(round.evidence)) return true
  for (const slot of round.slots) reject(slot.item, 'conflict', 'The staged candidates do not form a valid chain on the target branch')
  round.slots = []
  return false
 }

 async function stageInLock(round: Round<R>): Promise<HeadState> {
  const head = await ports.head()
  if (typeof head !== 'object' || head === null || typeof head.head !== 'string' || typeof head.branch !== 'string') {
   throw new Error('The target branch state could not be read')
  }
  const chosen: Staged[] = []
  let onto: string | null = null
  for (const [index, item] of round.members.entries()) {
   if (gone(item)) continue
   const lineup = [...round.slots.map(slot => slot.item), ...round.members.slice(index).filter(other => !other.done && !other.cancelled)]
   let result: StageResult
   try {
    result = await ports.stage(item.run, onto)
   } catch (error) {
    reject(item, 'conflict', `Staging failed: ${messageOf(error)}`)
    continue
   }
   if (gone(item)) continue
   if (typeof result !== 'object' || result === null) {
    reject(item, 'conflict', 'Staging returned no result')
    continue
   }
   if (result.status === 'unchanged') {
    finish(item, {status: 'unchanged'})
    continue
   }
   if (result.status === 'conflict') {
    // The head conflicts with the real target; a later member only with work ahead of it and is retried after this round.
    if (
     'reject' in
     onConflict(
      lineup.map(other => ({run: other.id})),
      item.id
     )
    )
     reject(item, 'conflict', 'The change conflicts with the target branch')
    else putBack(round, item)
    continue
   }
   if (result.status === 'covered' && onto !== null) {
    // The candidate ahead may still be rejected, so the member is staged again after this round. Without one ahead the result is invalid.
    putBack(round, item)
    continue
   }
   if (result.status !== 'staged') {
    reject(item, 'conflict', 'Staging returned an unknown result')
    continue
   }
   const expected = onto ?? head.head
   const {candidate, base, files} = result
   if (typeof candidate !== 'string' || base !== expected) {
    reject(item, 'conflict', 'Staging returned a candidate that is not built on the expected base')
    continue
   }
   // A member that is not admitted goes back to the queue and its candidate is not used.
   if (!admits(chosen, {run: item.id, task: item.entry.task, files}).ok) {
    putBack(round, item)
    continue
   }
   let floor: string
   try {
    floor = await ports.floor(item.run, files)
   } catch (error) {
    reject(item, 'review', `The review floor could not be read: ${messageOf(error)}`)
    continue
   }
   if (floor !== '' && effortRank(floor) < 0) {
    reject(item, 'review', `Unknown review floor: ${String(floor)}`)
    continue
   }
   if (gone(item)) continue
   const member: Member = {
    run: item.id,
    task: item.entry.task,
    commit: typeof result.commit === 'string' ? result.commit : candidate,
    merge: candidate,
    parent: expected,
    files: Array.isArray(files) ? [...files] : [],
    floor
   }
   const slot: Slot<R> = {item, member, controller: new AbortController(), check: 'idle', review: 'idle', message: '', held: false}
   item.slot = slot
   round.slots.push(slot)
   chosen.push({run: item.id, task: item.entry.task, files})
   onto = candidate
  }
  return head
 }

 /** Steps 3 to 6: validate, handle failures and advance until every member has left the round. */
 async function drive(round: Round<R>) {
  while (round.slots.length > 0) {
   round.dirty = false
   absorb(round)
   if (prune(round)) continue
   if (round.fresh) {
    round.fresh = false
    await attempt(round)
    continue
   }
   launch(round)
   if (busy(round) === 0) {
    // Nothing runs and nothing can start, yet the evidence does not allow an advance: fail closed.
    for (const slot of round.slots) reject(slot.item, 'review', 'Validation ended without the evidence needed to advance')
    round.slots = []
    return
   }
   await sleep(round)
  }
 }

 function absorb(round: Round<R>) {
  const inbox = round.inbox
  round.inbox = []
  for (const result of inbox) {
   // Work of members that left the round, or of a tip that changed, never counts.
   if (result.controller.signal.aborted) continue
   if (result.requirement.kind === 'check') recordCheck(round, result)
   else recordReview(round, result)
  }
 }

 function recordCheck(round: Round<R>, result: Result<R>) {
  const status = result.ok ? 'passed' : 'failed'
  const {target, base} = result.requirement
  round.evidence = {...round.evidence, checks: [...round.evidence.checks, {target, base, status}]}
  const message = result.ok ? '' : `The configured check failed: ${result.message}`
  if (result.slot) {
   result.slot.check = status
   result.slot.message = message
   tell(result.slot.item, {kind: 'check', status})
  } else {
   round.tip.check = status
   round.tip.message = message
   tellAll(round.slots, {kind: 'check', status})
  }
  if (result.ok) round.fresh = true
 }

 function recordReview(round: Round<R>, result: Result<R>) {
  const {requirement} = result
  const approval = result.ok ? readApproval(result.value) : null
  const scope = requirement.scope === 'batch' ? 'batch' : 'member'
  const {target, base} = requirement
  const review: ReviewEvidence = approval
   ? {scope, target, base, ...approval, verdict: 'approved'}
   : {scope, target, base, reviewer: '', reviewerRole: '', reviewerMain: false, verdict: 'rejected', effort: ''}
  round.evidence = {...round.evidence, reviews: [...round.evidence.reviews, review]}
  // An approval that is not independent or below the floor never satisfies the requirement, so it ends like a rejection.
  const counts = approval !== null && satisfied(requirement, round.evidence)
  let message = ''
  if (approval && !counts) message = 'The approval does not count: it must come from an independent Reviewer at or above the review floor'
  else if (!approval && result.ok) message = 'The review returned no approval'
  else if (!approval) message = `The review rejected the change: ${result.message}`
  const status = counts ? 'passed' : 'failed'
  if (result.slot) {
   result.slot.review = status
   result.slot.message = message
   tell(result.slot.item, {kind: 'review', status})
  } else {
   round.tip.review = status
   round.tip.message = message
   tellAll(round.slots, {kind: 'review', status})
  }
  if (counts) round.fresh = true
 }

 /** Step 4 and cancellation. True when the members of the round changed. */
 function prune(round: Round<R>): boolean {
  const found = new Map<string, Reason>()
  for (const slot of round.slots) {
   if (slot.item.cancelled) found.set(slot.item.id, {kind: 'cancelled', message: ''})
   else if (slot.check === 'failed') found.set(slot.item.id, {kind: 'check', message: slot.message})
   else if (slot.review === 'failed') found.set(slot.item.id, {kind: 'review', message: slot.message})
  }
  if (found.size === 0 && round.tip.check === 'failed') {
   split(round)
   return true
  }
  if (round.tip.review === 'failed') {
   // A rejected batch review blames every member.
   for (const slot of round.slots) if (!found.has(slot.item.id)) found.set(slot.item.id, {kind: 'review', message: round.tip.message})
  }
  if (found.size === 0) return false
  dismiss(round, found)
  return true
 }

 /** splitOnReject: earlier members stay with only the evidence they still need, culprits resolve, later members are staged again. */
 function dismiss(round: Round<R>, found: Map<string, Reason>) {
  const parts = splitOnReject(
   round.slots.map(slot => ({run: slot.item.id})),
   [...found.keys()]
  )
  const keep = parts.keep.length
  const leaving = round.slots.slice(keep)
  round.slots = round.slots.slice(0, keep)
  round.evidence = shrink(round.evidence, keep)
  if (round.mode === 'tip') renewTip(round)
  for (const slot of leaving) {
   slot.controller.abort()
   const reason = found.get(slot.item.id)
   if (!reason) {
    tell(slot.item, {kind: 'phase', label: PHASES.rebuilding})
    putBack(round, slot.item)
   } else if (reason.kind === 'cancelled') {
    finish(slot.item, {status: 'cancelled'})
   } else {
    reject(slot.item, reason.kind, reason.message)
   }
  }
  round.fresh = keep > 0
 }

 /** splitOnCheck after a failed tip check: one member is rejected, more become two rounds, first half then the rest. */
 function split(round: Round<R>) {
  const slots = round.slots
  const message = round.tip.message
  round.slots = []
  round.evidence = shrink(round.evidence, 0)
  renewTip(round)
  const halves = splitOnCheck(slots.map(slot => ({run: slot.item.id})))
  for (const slot of slots) slot.controller.abort()
  if ('culprit' in halves) {
   for (const slot of slots) reject(slot.item, 'check', message)
   return
  }
  forced = [halves.first, halves.rest, ...forced]
  for (const slot of slots) {
   tell(slot.item, {kind: 'phase', label: PHASES.splitting})
   putBack(round, slot.item)
  }
 }

 /** Step 3: start what may run. A review never starts before the check of its tree passed. */
 function launch(round: Round<R>) {
  if (round.mode === 'tip') {
   if (round.tip.check === 'idle') startTipCheck(round)
   if (round.tip.check !== 'passed') return
  } else {
   for (const slot of round.slots) if (slot.check === 'idle') startCheck(round, slot)
  }
  for (const slot of round.slots) {
   if (slot.review !== 'idle' || (round.mode === 'each' && slot.check !== 'passed')) continue
   if (reviewing(round) < round.parallel) startReview(round, slot)
   else if (!slot.held) {
    slot.held = true
    tell(slot.item, {kind: 'wait', wait: {reason: 'review-slot', since: now()}})
   }
  }
  if (round.mode === 'tip' && round.slots.length > 1 && round.tip.review === 'idle' && reviewing(round) < round.parallel) startBatch(round)
 }

 function watch(round: Round<R>, controller: AbortController, slot: Slot<R> | null, requirement: Requirement, task: () => Promise<unknown>) {
  const deliver = (ok: boolean, value: unknown, message: string) => {
   round.inbox.push({controller, slot, requirement, ok, value, message})
   wake(round)
  }
  let started: Promise<unknown>
  try {
   started = Promise.resolve(task())
  } catch (error) {
   started = Promise.reject(error)
  }
  void started.then(
   value => deliver(true, value, ''),
   error => deliver(false, undefined, messageOf(error))
  )
 }

 function startCheck(round: Round<R>, slot: Slot<R>) {
  slot.check = 'running'
  const {merge, parent} = slot.member
  const controller = slot.controller
  tell(slot.item, {kind: 'phase', label: MEMBER_CHECK})
  tell(slot.item, {kind: 'check', status: 'running'})
  watch(round, controller, slot, {kind: 'check', target: merge, base: parent}, () => ports.check(merge, [slot.item.run], controller.signal))
 }

 function startTipCheck(round: Round<R>) {
  const tip = round.tip
  tip.check = 'running'
  const members = round.evidence.members
  const target = members[members.length - 1].merge
  const base = round.evidence.base
  const runs = round.slots.map(slot => slot.item.run)
  tellAll(round.slots, {kind: 'phase', label: runs.length > 1 ? PHASES.batchTest : TIP_CHECK})
  tellAll(round.slots, {kind: 'check', status: 'running'})
  watch(round, tip.controller, null, {kind: 'check', target, base}, () => ports.check(target, runs, tip.controller.signal))
 }

 function startReview(round: Round<R>, slot: Slot<R>) {
  slot.review = 'running'
  const {merge, parent, floor} = slot.member
  const controller = slot.controller
  if (slot.held) {
   slot.held = false
   tell(slot.item, {kind: 'wait', wait: null})
  }
  tell(slot.item, {kind: 'phase', label: MEMBER_REVIEW})
  tell(slot.item, {kind: 'review', status: 'running'})
  const requirement: Requirement = {kind: 'review', scope: 'member', target: merge, base: parent, floor}
  watch(round, controller, slot, requirement, () =>
   ports.review({scope: 'member', target: merge, base: parent, runs: [slot.item.run], floor}, controller.signal)
  )
 }

 function startBatch(round: Round<R>) {
  const tip = round.tip
  const batch = requirements(round.evidence, round.evidence.members.length - 1).find(requirement => requirement.scope === 'batch')
  if (!batch) return
  tip.review = 'running'
  const runs = round.slots.map(slot => slot.item.run)
  const floor = batch.floor ?? ''
  tellAll(round.slots, {kind: 'phase', label: PHASES.batchReview})
  tellAll(round.slots, {kind: 'review', status: 'running'})
  watch(round, tip.controller, null, batch, () => ports.review({scope: 'batch', target: batch.target, base: batch.base, runs, floor}, tip.controller.signal))
 }

 /** Step 5 around lock(), with steps 6 and 7 for what it found. */
 async function attempt(round: Round<R>) {
  let step: Step
  try {
   step = await ports.lock(() => advanceInLock(round))
  } catch (error) {
   step = {kind: 'failed', runs: round.slots.map(slot => slot.item.id), message: `Advancing failed: ${messageOf(error)}`}
  }
  if (step.kind === 'rebuild') rebuild(round)
  else if (step.kind === 'reject') dismiss(round, reasons(step.culprits, 'review', 'The evidence rejected the change'))
  else if (step.kind === 'changed') dismiss(round, reasons([step.run], 'stale', step.message))
  else if (step.kind === 'failed') dismiss(round, reasons(step.runs, 'stale', step.message))
 }

 async function advanceInLock(round: Round<R>): Promise<Step> {
  const observed = await ports.head()
  const evidence = round.evidence
  if (round.slots.length === 0) return {kind: 'wait'}
  // A moved base, a changed branch or a dirty target invalidates everything, whatever passed.
  const first = advanceDecision(evidence, observed, 0)
  if (first.action === 'rebuild') return {kind: 'rebuild'}
  if (first.action === 'reject') return {kind: 'reject', culprits: first.culprits}
  const upTo = furthest(evidence, observed)
  if (upTo < 0) return {kind: 'wait'}
  const decision = advanceDecision(evidence, observed, upTo)
  if (decision.action !== 'advance') return {kind: 'wait'}
  const prefix = round.slots.slice(0, upTo + 1)
  if (prefix.some((slot, index) => slot.item.id !== decision.runs[index])) return {kind: 'reject', culprits: round.slots.map(slot => slot.item.id)}
  for (const slot of prefix) {
   if (slot.item.cancelled) return {kind: 'wait'}
   try {
    await ports.unchanged(slot.item.run)
   } catch (error) {
    return {kind: 'changed', run: slot.item.id, message: `The builder's work changed after staging: ${messageOf(error)}`}
   }
  }
  if (prefix.some(slot => slot.item.cancelled)) return {kind: 'wait'}
  const target: Advance = {branch: evidence.branch, base: evidence.base, tip: decision.to}
  try {
   await ports.advance(target)
  } catch (error) {
   if (baseMoved(error)) return {kind: 'rebuild'}
   return {kind: 'failed', runs: prefix.map(slot => slot.item.id), message: `Advancing the target branch failed: ${messageOf(error)}`}
  }
  // The target now points at the tip. Nothing below undoes or repeats this advance.
  round.slots = round.slots.slice(prefix.length)
  round.evidence = {...evidence, base: decision.to, members: evidence.members.slice(prefix.length)}
  for (const slot of prefix) {
   const merge: Merge = {...target, merge: slot.member.merge, parent: slot.member.parent, files: [...slot.member.files]}
   try {
    await ports.settle(slot.item.run, merge)
   } catch (error) {
    tell(slot.item, {kind: 'phase', label: `Recording the merge failed: ${messageOf(error)}`})
   }
   finish(slot.item, {status: 'merged', merge})
  }
  if (!ledger.has(target.tip)) {
   ledger.add(target.tip)
   tellAll(prefix, {kind: 'phase', label: PHASES.publishing})
   try {
    await ports.publish(target)
   } catch (error) {
    tellAll(prefix, {kind: 'phase', label: `Publishing failed: ${messageOf(error)}`})
   }
  }
  return {kind: 'advanced'}
 }

 /** Step 6: no evidence survives a moved base. Members within the rebuild limit are staged again as new commits. */
 function rebuild(round: Round<R>) {
  round.evidence = rebased(round.evidence)
  renewTip(round)
  const slots = round.slots
  round.slots = []
  for (const slot of slots) {
   slot.controller.abort()
   const item = slot.item
   if (gone(item)) continue
   const attempts = item.entry.attempts + 1
   if (attempts > round.rebuilds) {
    reject(item, 'stale', `The target branch moved during integration more often than the rebuild limit of ${round.rebuilds} allows`)
    continue
   }
   item.entry = {...item.entry, attempts}
   tell(item, {kind: 'phase', label: PHASES.rebuilding})
   putBack(round, item)
  }
 }

 return {
  submit,
  cancel,
  position: run => {
   const id = idOf(run)
   return id === null ? null : placeOf(queue, id)
  },
  size: () => items.size,
  idle
 }
}
