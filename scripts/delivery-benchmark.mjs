// Deterministic delivery benchmark for Nexus 3.8. It compares the single-candidate procedure of 3.7 with the 3.8 integration train.
//
//  node scripts/delivery-benchmark.mjs               print the report and write .state-benchmark/delivery.json
//  node scripts/delivery-benchmark.mjs --out <file>  write the report to another file
//
// Everything runs on a virtual clock: no provider, network, Git, child process or real waiting. Every duration comes from the fixed
// table below, so two runs give identical results. The numbers compare two procedures on the same invented workload. They are not a
// measurement of real builds.
//
// The real modules make every decision (train, start order, backpressure, limits, install keys, reconciliation, timings, estimates).
// As in the engine, a live run keeps its slot from the start of its build until its integration ends. With four slots the
// backpressure threshold of 4 is therefore evaluated on every start but only reached when no slot is free either.
//
// Importing this module has no side effects. The CLI runs only when executed directly.
import fs from 'node:fs'
import path from 'node:path'
import {setImmediate as turn} from 'node:timers/promises'
import {fileURLToPath} from 'node:url'
import {classifyFailure, OWNER_STOPS, resumePlan} from '../engine/coordinator/failure-class.ts'
import {isManifest, overlaps} from '../engine/coordinator/integration-queue.ts'
import {integrationTrain} from '../engine/coordinator/integration-train.ts'
import {reconcileRun} from '../engine/coordinator/reconcile.ts'
import {limitDecision} from '../engine/coordinator/run-limits.ts'
import {orderReady, startGate} from '../engine/coordinator/start-policy.ts'
import {installKey} from '../engine/verification/dependency-store.ts'
import {closeStages, DELIVERY_DEFAULTS, effortRank, enterStage, maxEffort, stageOfPhase, stageTotals} from '../src/shared/delivery.ts'
import {accuracy, confidence, quantile, stageHistory, taskOutlook} from '../src/shared/estimate.ts'

/** @typedef {import('../engine/coordinator/integration-train.ts').Advance} Advance */
/** @typedef {import('../engine/coordinator/integration-train.ts').Approval} Approval */
/** @typedef {import('../engine/coordinator/integration-train.ts').StageResult} StageResult */
/** @typedef {import('../engine/coordinator/integration-train.ts').TrainEvent} TrainEvent */
/** @typedef {import('../src/shared/delivery.ts').DeliverySettings} DeliverySettings */
/** @typedef {import('../src/shared/delivery.ts').RunTimings} RunTimings */
/** @typedef {import('../src/shared/delivery.ts').RunWait} RunWait */
/** @typedef {import('../src/shared/delivery.ts').Stage} Stage */
/** @typedef {import('../src/shared/estimate.ts').Accuracy} Accuracy */

/**
 * One change of the workload. rejections is how often its review is rejected, cancelAfterMs when it is cancelled while it waits (0 for never).
 * @typedef {{id: string, buildMs: number, scope: string, files: string[], depends: string[], floor: string, rejections: number, cancelAfterMs: number}} Change
 */
/** @typedef {{id: string, parent: string, files: string[], run: string, task: string, lock: string}} Commit */
/** @typedef {{id: string, status: string, priority: number, depends: string[], profile: string, scope: string, kind: string}} BoardTask */
/**
 * A durable run record. base is the target commit its worktree starts from, submitted its last place in the submission order.
 * @typedef {{
 *  id: string, task: string, role: string, status: string, live: boolean, time: number, last: number, finished: number | null, attempt: number,
 *  scope: string, phase: string, timings: RunTimings, wait: RunWait | undefined, base: string, lock: string, commit: string, merge: string, stop: string,
 *  installed: boolean, building: boolean, rejected: number, repairs: number, submitted: number
 * }} Run
 */
/** @typedef {'single' | 'delivery'} PathName */
/**
 * @typedef {{
 *  name: PathName, parallel: number, batch: {enabled: boolean, max: number}, cache: boolean,
 *  schedule?: {unlockFirst: boolean, backpressure: number}, timeouts?: {queueMinutes: number, reviewMinutes: number}
 * }} PathConfig
 */
/** @typedef {{unverifiedAdvances: number, duplicateReleases: number}} Invariants */
/**
 * @typedef {{
 *  wallMs: number, queueWaitMedianMs: number, queueWaitP95Ms: number, reviewOverlap: {maxConcurrent: number, overlappedMs: number},
 *  installs: {total: number, hits: number, misses: number}, retries: number, throughputPerHour: number, merged: number, rejected: number,
 *  cancelled: number, estimate: Accuracy
 * }} PathReport
 */
/**
 * What happened on one path, by task id and virtual time. branch lists the tasks on the final simulated branch, oldest first.
 * @typedef {Invariants & {
 *  submissions: string[], merges: string[], branch: string[], cancelled: string[], rejected: string[],
 *  advances: (Advance & {at: number})[], published: {tip: string, at: number}[],
 *  reconciled: {task: string, state: string, action: string, fresh: boolean}[], outsideAt: number | null, restartedAt: number | null
 * }} Trace
 */
/**
 * parallel and batch replace the train options of the 3.8 path. observe receives the trace of each path before the final checks read it.
 * @typedef {{parallel?: number, batch?: {enabled: boolean, max: number}, observe?: (path: PathName, trace: Trace) => void}} BenchmarkOptions
 */
/** @typedef {{task: string, afterMs: number}} Trigger */
/** @typedef {{tasks: number, slots: number, delaysMs: Record<string, number>, outsideCommit: Trigger, restart: Trigger}} Workload */
/** @typedef {{workload: Workload, single: PathReport, delivery: PathReport, comparison: {wallTimeRatio: number}, invariants: Invariants}} Report */
/** @typedef {{at: number, owner: number, fire: () => void}} Timer */
/** @typedef {{dispatch: () => void, monitor: () => void, recover: (runs: Run[]) => void}} Engine */

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const SECOND = 1000
const HOUR = 3600 * SECOND
const SLOTS = 4
// Repairs after a rejection, and automatic resumes after a restart.
const REPAIRS = 1
const RESUMES = 3
const LIMITS = Object.freeze({runtimeMinutes: 60, stallMinutes: 12})
// Timers of the world outlive the engine. Each engine owns its timers under its own positive number.
const WORLD = 0

const DELAYS = Object.freeze({
 stage: 5 * SECOND,
 install: 90 * SECOND,
 copy: 10 * SECOND,
 test: 120 * SECOND,
 review: 240 * SECOND,
 publish: 10 * SECOND,
 repair: 180 * SECOND,
 restart: 30 * SECOND
})

// Someone else lands a commit shortly after the first check with this task started.
const OUTSIDE = Object.freeze({task: 'search', afterMs: 30 * SECOND})
// The engine stops shortly after the first review of this task started.
const RESTART = Object.freeze({task: 'client', afterMs: 60 * SECOND})

/**
 * @param {string} id
 * @param {number} seconds
 * @param {Partial<Change>} [extra]
 * @returns {Change}
 */
const change = (id, seconds, extra = {}) => ({
 id,
 buildMs: seconds * SECOND,
 scope: 'src/' + id,
 files: ['src/' + id + '/index.ts'],
 depends: [],
 floor: '',
 rejections: 0,
 cancelAfterMs: 0,
 ...extra
})

/** @type {readonly Change[]} */
const WORKLOAD = Object.freeze([
 change('panel', 300),
 change('search', 360),
 // Cancelled while it waits for integration.
 change('abandoned', 330, {cancelAfterMs: 20 * SECOND}),
 change('export', 480),
 // The shared prerequisite and the three tasks that depend on it.
 change('contract', 360, {floor: 'high'}),
 change('api', 300, {depends: ['contract']}),
 change('client', 360, {depends: ['contract']}),
 change('docs', 240, {depends: ['contract']}),
 // Changes the install key and integrates alone.
 change('dependencies', 300, {scope: 'package.json, package-lock.json', files: ['package.json', 'package-lock.json']}),
 // Both change the same file outside their declared scopes.
 change('theme', 300, {files: ['src/theme/index.ts', 'src/shared/format.ts']}),
 change('locale', 320, {files: ['src/locale/index.ts', 'src/shared/format.ts']}),
 // Rejected once and approved after one repair.
 change('sessions', 420, {rejections: 1}),
 // Rejected until its repairs are used up.
 change('rewrite', 300, {rejections: REPAIRS + 1}),
 change('shortcuts', 360),
 change('metrics', 300)
])
const CHANGES = new Map(WORKLOAD.map(item => [item.id, item]))

/**
 * @template V
 * @param {Map<string, V>} map
 * @param {string} id
 * @returns {V}
 */
function known(map, id) {
 const value = map.get(id)
 if (value === undefined) throw Error('Unknown simulated record ' + id)
 return value
}

/** A clock that only moves when advance() resolves its earliest timer. Timers are ordered by time and then by insertion. */
function virtualClock() {
 /** @type {Timer[]} */
 let timers = []
 let now = 0
 return {
  now: () => now,
  /**
   * @param {number} ms
   * @param {number} owner
   * @param {AbortSignal} [signal]
   * @returns {Promise<void>}
   */
  sleep(ms, owner, signal) {
   return new Promise((resolve, reject) => {
    const abort = () => {
     timers = timers.filter(other => other !== timer)
     reject(Error('The simulated work was stopped'))
    }
    /** @type {Timer} */
    const timer = {
     at: now + ms,
     owner,
     fire: () => {
      signal?.removeEventListener('abort', abort)
      resolve()
     }
    }
    if (signal?.aborted) {
     abort()
     return
    }
    signal?.addEventListener('abort', abort, {once: true})
    const later = timers.findIndex(other => other.at > timer.at)
    timers.splice(later < 0 ? timers.length : later, 0, timer)
   })
  },
  /** Moves to the earliest timer and resolves it. False when no timer is left. */
  advance() {
   const next = timers.shift()
   if (!next) return false
   now = next.at
   next.fire()
   return true
  },
  /**
   * Forgets every timer of owner. Work that waits on one never continues, like the work of a process that ended.
   * @param {number} owner
   */
  drop(owner) {
   timers = timers.filter(timer => timer.owner !== owner)
  }
 }
}

/**
 * Runs the whole workload on one path.
 * @param {PathConfig} config
 * @returns {Promise<{report: PathReport, trace: Trace}>}
 */
async function simulate(config) {
 const clock = virtualClock()
 /** @type {Trace} */
 const trace = {
  submissions: [],
  merges: [],
  branch: [],
  cancelled: [],
  rejected: [],
  advances: [],
  published: [],
  reconciled: [],
  outsideAt: null,
  restartedAt: null,
  unverifiedAdvances: 0,
  duplicateReleases: 0
 }
 // Errors outside a train port are defects of the simulation and end it.
 /** @type {unknown[]} */
 const failures = []
 /** @param {Promise<void>} work */
 const watch = work => {
  work.catch(error => {
   failures.push(error)
  })
 }

 // The repository. It survives a restart.

 let serial = 0
 const nextId = () => {
  serial += 1
  return serial.toString(16).padStart(40, '0')
 }
 /** @type {Map<string, Commit>} */
 const commits = new Map()
 /**
  * @param {string} parent
  * @param {string[]} files
  * @param {Run | null} run
  */
 const commitOn = (parent, files, run) => {
  const id = nextId()
  // A changed manifest or lockfile gives the tree a new lock and therefore a new install key. A rebuilt candidate keeps the same lock.
  const lock = parent === '' ? 'lock-base' : files.some(isManifest) ? 'lock-' + (run?.task ?? id) : known(commits, parent).lock
  commits.set(id, {id, parent, files: [...files], run: run?.id ?? '', task: run?.task ?? '', lock})
  return id
 }
 const git = {head: commitOn('', [], null)}
 /**
  * The commits from tip back to the first one, newest first.
  * @param {string} tip
  */
 const history = tip => {
  /** @type {Commit[]} */
  const list = []
  for (let id = tip; id !== ''; id = known(commits, id).parent) list.push(known(commits, id))
  return list
 }
 /**
  * The commits after base up to tip, or null when tip is not built on base.
  * @param {string} base
  * @param {string} tip
  */
 const between = (base, tip) => {
  const list = history(tip)
  const end = list.findIndex(commit => commit.id === base)
  return end < 0 ? null : list.slice(0, end)
 }

 // The ledger. It records evidence itself and never asks the train or its evidence module.

 // The target head at the start of each passed check, by tip.
 /** @type {Map<string, string>} */
 const checked = new Map()
 /** @type {(Approval & {scope: 'member' | 'batch', target: string, base: string})[]} */
 const approvals = []
 /**
  * True when tip was checked and approved for exactly this base by reviewers that are not members.
  * @param {string} base
  * @param {string} tip
  */
 const verified = (base, tip) => {
  const members = between(base, tip)
  if (members === null || members.length === 0 || members.some(member => member.run === '')) return false
  const runs = members.map(member => member.run)
  /**
   * @param {'member' | 'batch'} scope
   * @param {string} target
   * @param {string} from
   * @param {string} floor
   */
  const approved = (scope, target, from, floor) =>
   approvals.some(
    item =>
     item.scope === scope &&
     item.target === target &&
     item.base === from &&
     item.reviewerRole === 'Reviewer' &&
     !item.reviewerMain &&
     !runs.includes(item.reviewer) &&
     effortRank(item.effort) >= effortRank(floor)
   )
  if (!members.every(member => approved('member', member.id, member.parent, known(CHANGES, member.task).floor))) return false
  if (!config.batch.enabled) return members.every(member => checked.has(member.id))
  const highest = members.reduce((floor, member) => maxEffort(floor, known(CHANGES, member.task).floor), '')
  return checked.get(tip) === base && (members.length === 1 || approved('batch', tip, base, highest))
 }
 /** @param {string} tip */
 const release = tip => {
  if (trace.published.some(item => item.tip === tip)) trace.duplicateReleases += 1
  trace.published.push({tip, at: clock.now()})
 }

 // The board. It survives a restart and has the shape the estimates read.

 /** @type {DeliverySettings} */
 const delivery = {}
 if (config.schedule) Object.assign(delivery, {review: {parallel: config.parallel}, batch: config.batch, schedule: config.schedule})
 const board = {
  tasks: WORKLOAD.map(
   /** @returns {BoardTask} */
   item => ({id: item.id, status: 'Planned', priority: 2, depends: item.depends, profile: 'Developer', scope: item.scope, kind: 'task'})
  ),
  // Newest first.
  /** @type {Run[]} */
  runs: [],
  parallel: true,
  slots: SLOTS,
  delivery
 }
 const tasks = new Map(board.tasks.map(task => [task.id, task]))
 const liveRuns = () => board.runs.filter(run => run.live)
 /** @type {{run: Run, at: number, lowMs: number, highMs: number}[]} */
 const estimates = []
 // Records what the shown estimate promises now, once there is enough history for one.
 /** @param {Run} run */
 const estimate = run => {
  if (confidence(stageHistory(board).Builder.samples) === 'none') return
  const remaining = taskOutlook(board, run.task, clock.now())?.remaining
  if (remaining) estimates.push({run, at: clock.now(), lowMs: remaining.lowMs, highMs: remaining.highMs})
 }
 /**
  * @param {Run} run
  * @param {Stage} stage
  */
 const mark = (run, stage) => {
  run.timings = enterStage(run.timings, stage, clock.now(), run.attempt)
  run.last = clock.now()
 }
 /**
  * Ends the live attempt of run and gives its task the matching status.
  * @param {Run} run
  * @param {string} status
  * @param {string} taskStatus
  */
 const finish = (run, status, taskStatus) => {
  run.timings = closeStages(run.timings, clock.now())
  Object.assign(run, {status, live: false, building: false, finished: clock.now(), wait: undefined})
  known(tasks, run.task).status = taskStatus
 }

 // Measurements

 const installs = {hits: 0, misses: 0}
 const reviews = {open: 0, since: 0, most: 0, overlapped: 0}
 /** @param {number} difference */
 const countReviews = difference => {
  if (reviews.open >= 2) reviews.overlapped += clock.now() - reviews.since
  reviews.open += difference
  reviews.since = clock.now()
  reviews.most = Math.max(reviews.most, reviews.open)
 }

 // Dependency trees in the simulated store. Finished entries survive a restart.
 /** @type {Set<string>} */
 const stored = new Set()
 const fired = {outside: false, restart: false}
 let engines = 0
 let submitted = 0
 let reviewers = 0

 async function landOutside() {
  await clock.sleep(OUTSIDE.afterMs, WORLD)
  git.head = commitOn(git.head, ['notes/outside.md'], null)
  trace.outsideAt = clock.now()
 }

 async function restart() {
  await clock.sleep(RESTART.afterMs, WORLD)
  clock.drop(engines)
  countReviews(-reviews.open)
  trace.restartedAt = clock.now()
  const interrupted = liveRuns()
  for (const run of interrupted) {
   run.timings = closeStages(run.timings, clock.now())
   Object.assign(run, {status: 'Interrupted', live: false, finished: clock.now(), wait: undefined})
  }
  await clock.sleep(DELAYS.restart, WORLD)
  engine = boot()
  engine.recover(interrupted)
  engine.dispatch()
 }

 /**
  * One engine process: the scheduler, the workers and one train. Everything in here is lost at a restart.
  * @returns {Engine}
  */
 function boot() {
  engines += 1
  const owner = engines
  /** @type {Map<string, AbortController>} */
  const controllers = new Map()
  // Installs in progress by key.
  /** @type {Map<string, Promise<void>>} */
  const building = new Map()
  /** @type {Promise<void>} */
  let tail = Promise.resolve()

  /**
   * @template T
   * @param {() => Promise<T>} work
   * @returns {Promise<T>}
   */
  function lock(work) {
   const next = tail.then(() => work())
   tail = next.then(
    () => undefined,
    () => undefined
   )
   return next
  }

  /**
   * Without the cache every tree is installed in full. With it one install per key runs and every later tree is a copy.
   * @param {string} lockfile
   * @param {AbortSignal} signal
   * @returns {Promise<void>}
   */
  async function install(lockfile, signal) {
   if (!config.cache) {
    installs.misses += 1
    await clock.sleep(DELAYS.install, owner, signal)
    return
   }
   const key = installKey({lock: lockfile, manifest: 'manifest', npmrc: '', node: '26', npm: '11', platform: 'win32', arch: 'x64', policy: 'locked'})
   let pending = building.get(key)
   while (pending) {
    await pending
    signal.throwIfAborted()
    pending = building.get(key)
   }
   if (stored.has(key)) {
    installs.hits += 1
    await clock.sleep(DELAYS.copy, owner, signal)
    return
   }
   installs.misses += 1
   /** @type {PromiseWithResolvers<void>} */
   const done = Promise.withResolvers()
   building.set(key, done.promise)
   try {
    await clock.sleep(DELAYS.install, owner, signal)
    stored.add(key)
   } finally {
    building.delete(key)
    done.resolve()
   }
  }

  /**
   * A change conflicts when a commit after the base of its worktree touched one of its files.
   * @param {Run} run
   * @param {string | null} onto
   * @returns {Promise<StageResult>}
   */
  async function stage(run, onto) {
   const parent = onto ?? git.head
   await clock.sleep(DELAYS.stage, owner)
   const {files} = known(CHANGES, run.task)
   const newer = between(run.base, parent)
   if (newer === null || newer.some(commit => overlaps(commit.files, files))) return {status: 'conflict'}
   return {status: 'staged', candidate: commitOn(parent, files, run), base: parent, files: [...files], commit: run.commit}
  }

  /**
   * @param {string} tip
   * @param {Run[]} runs
   * @param {AbortSignal} signal
   * @returns {Promise<void>}
   */
  async function check(tip, runs, signal) {
   const base = git.head
   if (!fired.outside && runs.some(run => run.task === OUTSIDE.task)) {
    fired.outside = true
    watch(landOutside())
   }
   await install(known(commits, tip).lock, signal)
   await clock.sleep(DELAYS.test, owner, signal)
   checked.set(tip, base)
  }

  /**
   * @param {{scope: 'member' | 'batch', target: string, base: string, runs: Run[], floor: string}} request
   * @param {AbortSignal} signal
   * @returns {Promise<Approval>}
   */
  async function review({scope, target, base, runs, floor}, signal) {
   reviewers += 1
   const reviewer = 'review-' + reviewers
   if (!fired.restart && scope === 'member' && runs.some(run => run.task === RESTART.task)) {
    fired.restart = true
    watch(restart())
   }
   let open = true
   const close = () => {
    if (open) countReviews(-1)
    open = false
   }
   countReviews(1)
   // An aborted review frees its place at once, before anything else can start in the same step.
   signal.addEventListener('abort', close, {once: true})
   try {
    await clock.sleep(DELAYS.review, owner, signal)
   } finally {
    signal.removeEventListener('abort', close)
    close()
   }
   if (scope === 'member') {
    for (const run of runs) {
     if (run.rejected >= known(CHANGES, run.task).rejections) continue
     run.rejected += 1
     throw Error('Changes requested')
    }
   }
   /** @type {Approval} */
   const approval = {reviewer, reviewerRole: 'Reviewer', reviewerMain: false, effort: floor || 'medium'}
   approvals.push({...approval, scope, target, base})
   return approval
  }

  /** @param {Advance} target */
  function advance(target) {
   if (git.head !== target.base) throw Object.assign(Error('The target branch moved'), {code: 'BASE_MOVED'})
   if (!verified(target.base, target.tip)) trace.unverifiedAdvances += 1
   git.head = target.tip
   trace.advances.push({...target, at: clock.now()})
  }

  /**
   * @param {Run} run
   * @param {string} merge
   */
  function recordMerge(run, merge) {
   run.merge = merge
   finish(run, 'Succeeded', 'Succeeded')
   trace.merges.push(run.task)
  }

  /**
   * @param {Run} run
   * @param {TrainEvent} event
   */
  function report(run, event) {
   // Events after the merge was recorded describe the publication, not the run.
   if (!run.live) return
   if (event.kind === 'wait') {
    run.wait = event.wait ?? undefined
    if (event.wait) mark(run, 'queue')
   } else if (event.kind === 'phase') {
    run.phase = event.label
    const next = stageOfPhase(event.label)
    if (next) mark(run, next)
   }
  }

  /** @type {import('../engine/coordinator/integration-train.ts').Train<Run>} */
  const train = integrationTrain(
   {
    facts: run => {
     const {scope, depends} = known(CHANGES, run.task)
     return {run: run.id, task: run.task, target: 'main', mode: 'verified', scope, depends}
    },
    floor: run => known(CHANGES, run.task).floor,
    lock,
    head: () => ({branch: 'main', head: git.head, clean: true}),
    stage,
    check,
    review,
    unchanged: () => undefined,
    advance,
    settle: (run, merge) => {
     recordMerge(run, merge.merge)
     dispatch()
    },
    publish: async target => {
     await clock.sleep(DELAYS.publish, owner)
     release(target.tip)
    },
    report,
    now: () => clock.now()
   },
   () => ({parallel: config.parallel, batch: config.batch})
  )

  /** @param {Run} run */
  function occupy(run) {
   controllers.set(run.id, new AbortController())
   const now = clock.now()
   Object.assign(run, {status: 'Running', live: true, time: now, last: now, finished: null, stop: '', phase: 'Implementing', attempt: run.attempt + 1})
   mark(run, 'active')
   known(tasks, run.task).status = 'Running'
  }

  /**
   * @param {Run} run
   * @param {string} reason
   */
  function stop(run, reason) {
   run.stop = reason
   known(controllers, run.id).abort()
  }

  /** @param {Run} run */
  function stopped(run) {
   finish(run, 'Stopped', 'Stopped')
   if (OWNER_STOPS.includes(run.stop)) trace.cancelled.push(run.task)
   else trace.rejected.push(run.task)
   dispatch()
  }

  /** @param {BoardTask} task */
  function start(task) {
   let run = board.runs.find(item => item.task === task.id)
   if (run === undefined) {
    run = {
     id: 'run-' + task.id,
     task: task.id,
     role: 'Builder',
     status: 'Planned',
     live: false,
     time: 0,
     last: 0,
     finished: null,
     attempt: 0,
     scope: task.scope,
     phase: '',
     timings: {spans: []},
     wait: undefined,
     base: '',
     lock: '',
     commit: '',
     merge: '',
     stop: '',
     installed: false,
     building: false,
     rejected: 0,
     repairs: 0,
     submitted: 0
    }
    board.runs.unshift(run)
   }
   // A repair starts by bringing the kept worktree up to date with the target branch.
   run.base = git.head
   run.lock = known(commits, git.head).lock
   occupy(run)
   estimate(run)
   watch(build(run))
  }

  /**
   * @param {Run} run
   * @returns {Promise<void>}
   */
  async function build(run) {
   const {signal} = known(controllers, run.id)
   run.building = true
   try {
    if (!run.installed) {
     mark(run, 'install')
     await install(run.lock, signal)
     run.installed = true
     mark(run, 'active')
    }
    await clock.sleep(run.repairs > 0 ? DELAYS.repair : known(CHANGES, run.task).buildMs, owner, signal)
   } catch (error) {
    if (!signal.aborted) throw error
    stopped(run)
    return
   }
   run.building = false
   run.commit = nextId()
   estimate(run)
   await integrate(run)
  }

  /**
   * @param {Run} run
   * @returns {Promise<void>}
   */
  async function cancelWhileWaiting(run) {
   await clock.sleep(known(CHANGES, run.task).cancelAfterMs, owner)
   if (run.live && train.position(run) !== null) stop(run, OWNER_STOPS[0])
  }

  /**
   * @param {Run} run
   * @returns {Promise<void>}
   */
  async function integrate(run) {
   submitted += 1
   run.submitted = submitted
   trace.submissions.push(run.task)
   if (known(CHANGES, run.task).cancelAfterMs > 0) watch(cancelWhileWaiting(run))
   const outcome = await train.submit(run, known(controllers, run.id).signal)
   // The settle port recorded the merge while the train still held the lock.
   if (outcome.status === 'merged') return
   if (outcome.status === 'cancelled') {
    stopped(run)
    return
   }
   if (outcome.status === 'unchanged') throw Error('A simulated change was reported as unchanged')
   if (run.repairs < REPAIRS) {
    run.repairs += 1
    finish(run, 'Failed', 'Retrying')
   } else {
    finish(run, 'Failed', 'Failed')
    trace.rejected.push(run.task)
   }
   dispatch()
  }

  function dispatch() {
   while (liveRuns().length < SLOTS) {
    const ready = board.tasks.filter(
     task => (task.status === 'Planned' || task.status === 'Retrying') && task.depends.every(id => known(tasks, id).status === 'Succeeded')
    )
    const next = orderReady(ready, board.tasks, config.schedule).at(0)
    if (!next) return
    const waiting = liveRuns().filter(run => !run.building).length
    // Every finished run dispatches again, so a held start is never forgotten.
    if (startGate({role: 'Builder', waiting, backpressure: config.schedule?.backpressure}).hold) return
    start(next)
   }
  }

  function monitor() {
   for (const run of liveRuns()) {
    const reason = limitDecision({
     now: clock.now(),
     startedAt: run.time,
     lastEventAt: run.last,
     hasAgent: run.building,
     attempt: run.attempt,
     timings: run.timings,
     runtimeMinutes: LIMITS.runtimeMinutes,
     stallMinutes: LIMITS.stallMinutes,
     reviewChild: false,
     timeouts: config.timeouts
    })
    if (reason !== null && run.stop === '') stop(run, reason)
   }
  }

  /**
   * Compares every interrupted run with the repository. Waiting runs come back in their earlier order and with no earlier evidence.
   * @param {Run[]} runs
   */
  function recover(runs) {
   for (const run of [...runs].sort((a, b) => a.submitted - b.submitted)) {
    const landed = trace.advances.find(item => between(item.base, item.tip)?.some(commit => commit.run === run.id))
    const found = reconcileRun(run, {
     head: git.head,
     clean: !run.building,
     merged: landed?.tip ?? null,
     worktree: run.building ? 'dirty' : 'present',
     branchExists: true,
     publishing: true,
     published: trace.published.map(item => item.tip)
    })
    const failure = classifyFailure({status: run.status, now: clock.now(), stallMs: 0, attempts: run.attempt})
    const plan = resumePlan({
     enabled: true,
     state: found.state,
     failure,
     stop: run.stop,
     attempts: run.attempt,
     retries: RESUMES,
     limit: RESUMES,
     conflicts: false
    })
    trace.reconciled.push({task: run.task, state: found.state, action: plan.action, fresh: found.fresh})
    if (landed && found.actions.includes('record-merge')) recordMerge(run, landed.tip)
    if (landed && found.actions.includes('publish-once')) release(landed.tip)
    if (landed) continue
    if (!plan.automatic) {
     finish(run, 'Failed', 'Failed')
     trace.rejected.push(run.task)
     continue
    }
    occupy(run)
    watch(plan.action === 'resume' ? build(run) : integrate(run))
   }
  }

  return {dispatch, monitor, recover}
 }

 /** @type {Engine} */
 let engine = boot()
 engine.dispatch()
 let more = true
 while (more) {
  engine.monitor()
  // One turn of the event loop settles every promise callback that can run at this virtual time.
  await turn()
  if (failures.length > 0) throw failures[0]
  more = clock.advance()
 }

 const open = board.tasks.filter(task => !['Succeeded', 'Failed', 'Stopped'].includes(task.status))
 if (open.length > 0) throw Error('The simulation of the ' + config.name + ' path ended with open tasks: ' + open.map(task => task.id).join(', '))
 trace.branch = history(git.head)
  .reverse()
  .flatMap(commit => (commit.task === '' ? [] : [commit.task]))
 const wallMs = clock.now()
 const waits = board.runs.filter(run => run.submitted > 0).map(run => stageTotals(run.timings, wallMs).queue)
 // Only work that landed has a duration to compare an estimate with.
 const samples = estimates.flatMap(({run, at, lowMs, highMs}) =>
  run.status === 'Succeeded' && run.finished !== null ? [{lowMs, highMs, actualMs: run.finished - at}] : []
 )
 return {
  trace,
  report: {
   wallMs,
   queueWaitMedianMs: quantile(waits, 50),
   queueWaitP95Ms: quantile(waits, 95),
   reviewOverlap: {maxConcurrent: reviews.most, overlappedMs: reviews.overlapped},
   installs: {total: installs.hits + installs.misses, ...installs},
   // Every attempt after the first: repairs after a rejection and resumes after the restart.
   retries: board.runs.reduce((sum, run) => sum + run.attempt - 1, 0),
   throughputPerHour: Math.round((trace.merges.length / (wallMs / HOUR)) * 1000) / 1000,
   merged: trace.merges.length,
   rejected: trace.rejected.length,
   cancelled: trace.cancelled.length,
   estimate: accuracy(samples)
  }
 }
}

/**
 * Fails the benchmark when a path broke a safety rule, whatever its speed was.
 * @param {PathName} name
 * @param {Trace} trace
 */
function audit(name, trace) {
 const where = ' on the ' + name + ' path'
 if (trace.unverifiedAdvances !== 0) throw Error(trace.unverifiedAdvances + ' unverified advances' + where)
 if (trace.duplicateReleases !== 0) throw Error(trace.duplicateReleases + ' duplicate releases' + where)
 const branch = new Set(trace.branch)
 for (const task of [...trace.cancelled, ...trace.rejected]) if (branch.has(task)) throw Error('The cancelled or rejected change ' + task + ' landed' + where)
 for (const task of trace.merges) if (!branch.has(task)) throw Error('The merged change ' + task + ' is missing from the branch' + where)
}

/**
 * Runs the workload on both paths and compares them. Rejects when a safety rule was broken.
 * @param {BenchmarkOptions} [options]
 * @returns {Promise<Report>}
 */
export async function runBenchmark(options = {}) {
 const single = await simulate({name: 'single', parallel: 1, batch: {enabled: false, max: 1}, cache: false})
 options.observe?.('single', single.trace)
 audit('single', single.trace)
 const delivery = await simulate({
  name: 'delivery',
  parallel: options.parallel ?? 3,
  batch: options.batch ?? {enabled: true, max: 4},
  cache: true,
  schedule: {unlockFirst: true, backpressure: 4},
  timeouts: {...DELIVERY_DEFAULTS.timeouts}
 })
 options.observe?.('delivery', delivery.trace)
 audit('delivery', delivery.trace)
 return {
  workload: {tasks: WORKLOAD.length, slots: SLOTS, delaysMs: {...DELAYS}, outsideCommit: {...OUTSIDE}, restart: {...RESTART}},
  single: single.report,
  delivery: delivery.report,
  comparison: {wallTimeRatio: Math.round((delivery.report.wallMs / single.report.wallMs) * 1000) / 1000},
  invariants: {
   unverifiedAdvances: single.trace.unverifiedAdvances + delivery.trace.unverifiedAdvances,
   duplicateReleases: single.trace.duplicateReleases + delivery.trace.duplicateReleases
  }
 }
}

/**
 * The real location of file. Links are resolved in the part of the path that exists.
 * @param {string} file
 */
function realLocation(file) {
 let existing = path.resolve(file)
 /** @type {string[]} */
 const rest = []
 while (!fs.existsSync(existing) && path.dirname(existing) !== existing) {
  rest.unshift(path.basename(existing))
  existing = path.dirname(existing)
 }
 return path.join(fs.existsSync(existing) ? fs.realpathSync.native(existing) : existing, ...rest)
}

/**
 * True outside root and below a folder of root whose name starts with '.state', which Git ignores.
 * @param {string} root
 * @param {string} file
 */
function untracked(root, file) {
 const relative = path.relative(root, file)
 if (relative === '..' || relative.startsWith('..' + path.sep) || path.isAbsolute(relative)) return true
 return relative
  .split(path.sep)
  .slice(0, -1)
  .some(folder => folder.startsWith('.state'))
}

/**
 * CLI. Resolves with the exit code instead of exiting so output can flush.
 * @param {string[]} [argv]
 * @returns {Promise<number>}
 */
export async function main(argv = process.argv.slice(2)) {
 if (argv.length !== 0 && (argv.length !== 2 || argv[0] !== '--out' || argv[1] === '')) {
  console.error('delivery-benchmark: usage: node scripts/delivery-benchmark.mjs [--out <file>]')
  return 2
 }
 const file = argv.length === 0 ? path.join(ROOT, '.state-benchmark', 'delivery.json') : path.resolve(argv[1])
 try {
  if (!untracked(ROOT, file) || !untracked(realLocation(ROOT), realLocation(file))) {
   console.error("delivery-benchmark: refused to write inside the repository outside a folder whose name starts with '.state': " + file)
   return 2
  }
  const text = JSON.stringify(await runBenchmark(), null, 1)
  console.log(text)
  fs.mkdirSync(path.dirname(file), {recursive: true})
  fs.writeFileSync(file, text + '\n')
  return 0
 } catch (error) {
  console.error('delivery-benchmark: ' + (error instanceof Error ? error.message : String(error)))
  return 1
 }
}

const direct = () => {
 if (typeof import.meta.main === 'boolean') return import.meta.main
 if (!process.argv[1]) return false
 const self = path.resolve(fileURLToPath(import.meta.url))
 const entry = path.resolve(process.argv[1])
 return process.platform === 'win32' ? self.toLowerCase() === entry.toLowerCase() : self === entry
}
if (direct()) process.exitCode = await main()
