import {execFileSync} from 'node:child_process'
import {createHash} from 'node:crypto'
import {existsSync} from 'node:fs'
import {join, resolve} from 'node:path'
import WebSocket from 'ws'
import {parseGitHub} from '../github/import-github.ts'
import {displayName} from '../../engine/workspace/projects.ts'
import {activeBoard} from '../../engine/workspace/graph.ts'
import {validWorkspaceAction} from '../../src/shared/orbit-actions.js'
import {validAction} from '../../engine/verification/verification.ts'
import {teamFor} from '../../engine/coordinator/team-presets.ts'
import {nexusRpc} from './nexus-mcp.ts'
import {refusalCode, remoteApprovals, remoteControlOf} from './remote-control.ts'
import {commitId, isPictureId} from './remote-evidence.ts'
import {chatStyleOf, isChatStyle} from '../../src/shared/chat-style.ts'
import {describeLocal, describeEngine, peerStatus, supports} from '../../src/shared/contract.ts'
import {needs} from '../../src/shared/needs.ts'
import {foldAttempts} from '../../engine/coordinator/contest.ts'
import {redactSummary, redactText} from '../../engine/coordinator/failure-class.ts'
import {parseJob} from '../../engine/coordinator/schedule.ts'
import {PHASES, readInstall, readRoute, readTimings, readWait} from '../../src/shared/delivery.ts'
/** @import {Message, Pin, Point, Run, Task} from '../../engine/workspace/graph.ts' */
/** @import {InstallMetric, RouteRecord, RunTimings, RunWait, StageSpan} from '../../src/shared/delivery.ts' */
/** @import {GuidanceReceipt} from '../../engine/coordinator/guidance.ts' */
/** @import {Job, JobInput} from '../../engine/coordinator/schedule.ts' */
/** @import {ChangeSize, Contest, ShownContest} from '../../src/shared/contest.ts' */
/** @import {Need, NeedBoard, NeedMessage} from '../../src/shared/needs.ts' */
/** @import {WaitingMessage} from '../../engine/coordinator/outbox.ts' */
/** @import {Plan, Release} from '../cloudflare/cloud-types.ts' */
/** @import {PeerStatus} from '../../src/shared/contract.ts' */
/** @import {RemoteApproval, RemoteControl} from './remote-control.ts' */

// Saved records, typed by the fields Remote reads. Remote clients receive only the projections below.
/** @typedef {Task & {model?: string, effort?: string, attempts?: number, retryAt?: number, contest?: Contest}} SavedTask */
/**
 * @typedef {object} SavedRunFields
 * @property {string} [parentRun]
 * @property {string} [profile]
 * @property {boolean} [conversationTurn]
 * @property {string} [phase]
 * @property {number} [time]
 * @property {number} [last]
 * @property {number} [tokens]
 * @property {number} [attempt]
 * @property {string} [model]
 * @property {string} [effort]
 * @property {string} [mode]
 * @property {string} [plain]
 * @property {string} [checkStatus]
 * @property {string} [reviewStatus]
 * @property {boolean} [dismissed]
 * @property {{kind?: string, [detail: string]: unknown}} [failure]
 * @property {unknown} [actual]
 * @property {unknown} [timings]
 * @property {unknown} [wait]
 * @property {unknown} [route]
 * @property {unknown} [install]
 * @property {string} [browserStatus]
 * @property {string} [contest]
 * @property {boolean} [comparison]
 * @property {ChangeSize} [size]
 */
/** @typedef {Run & SavedRunFields} SavedRun */
/** @typedef {Message & {planIds?: string[], receipts?: GuidanceReceipt[], job?: string, offer?: NeedMessage['offer']}} SavedMessage */
/** @typedef {{type: string, msg: string, title?: string, run?: string, task?: string, seq?: number, time?: number}} SavedEvent */
/**
 * @typedef {object} SavedBoard
 * @property {string} name
 * @property {string} root
 * @property {{name: string, root: string}} [ownerProject]
 * @property {string} [mode]
 * @property {string} [check]
 * @property {string} [setup]
 * @property {boolean} [paused]
 * @property {number} [slots]
 * @property {number} [feedSince]
 * @property {number} [used]
 * @property {number} [budget]
 * @property {boolean} [parallel]
 * @property {SavedTask[]} tasks
 * @property {SavedRun[]} runs
 * @property {SavedMessage[]} chat
 * @property {WaitingMessage[]} [waiting]
 * @property {string[]} auto
 * @property {SavedEvent[]} events
 * @property {Job[]} [jobs]
 * @property {string} [cloudAlert]
 * @property {string} [pausedBy]
 * @property {{state: string}} [browser]
 * @property {Release[]} [releases]
 * @property {{enabled?: boolean, url?: string, branch?: string, deploy?: boolean}} [publishing]
 * @property {string} [publishStatus]
 * @property {Record<string, Point>} [layout]
 * @property {Pin[]} [pins]
 * @property {number} [autoArchiveDays]
 * @property {string} [sessionId]
 * @property {{status?: string, selected?: string, message?: string, taskId?: string, options: {id: string, label: string, reason: string}[]}} [verification]
 * @property {{state: string, checked?: number, head?: string, peerHead?: string}} [localSync]
 */
/**
 * activeBoard's result: the saved board with only active work, plus its archive counts.
 * @typedef {Omit<SavedBoard, 'root' | 'events' | 'verification'> & {archiveCount?: number, conversationCount?: number}} ActiveBoard
 */
/**
 * The effective team. Remote reads only its label and routing.
 * @typedef {object} Team
 * @property {string} [name]
 * @property {string} [model]
 * @property {string} [effort]
 * @property {{model?: string, effort?: string, mixed?: boolean}} [coordinator]
 * @property {{name: string, role: string, model?: string, effort?: string}[]} profiles
 */
/** @typedef {{at?: number, cpu?: number | null, gpu?: number | null, ram?: number}} ResourceSample */
/** @typedef {ResourceSample & {total?: number, history: ResourceSample[]}} PayloadResources */
/** @typedef {{issue(binding?: string): string, consume(token: unknown, binding?: string): boolean}} Tickets */
/**
 * @typedef {object} RemoteStore
 * @property {{boards: SavedBoard[], imports?: {id: string, name: string, status: string, error: string}[], slots?: number, chatStyle?: unknown, remoteControl?: unknown}} db
 * @property {() => PayloadResources} resources
 * @property {boolean} [maintenance]
 * @property {{challenges: Tickets, grants: Tickets}} [desktop]
 * @property {{name: string, levels: string[]}[]} [choices]
 * @property {{remote(): unknown}} [backups]
 * @property {(plan: Pick<Plan, 'worker' | 'repo' | 'tag' | 'domain' | 'autoRollback' | 'private'>) => Promise<boolean>} [registerMonitor]
 * @property {() => PeerStatus | null} [remoteContract]
 */
/**
 * A store without a workspace: only its maintenance switch and desktop proof tickets.
 * @typedef {Pick<RemoteStore, 'maintenance' | 'desktop'>} DesktopStore
 */
/**
 * @template R
 * @typedef {{handle(request: object, remote?: boolean): Promise<R>}} RemoteEngine
 */

// What a Remote client receives.
/**
 * @typedef {object} DashboardTask
 * @property {string} id
 * @property {string} kind
 * @property {string} due
 * @property {number} created
 * @property {string} title
 * @property {string} detail
 * @property {string} criteria
 * @property {string} scope
 * @property {string} status
 * @property {string} profile
 * @property {string} model
 * @property {string} effort
 * @property {number} priority
 * @property {number} attempts
 * @property {string} parent
 * @property {string[]} depends
 * @property {number} retryAt
 * @property {ShownContest} [contest]
 */
/**
 * @typedef {object} DashboardRun
 * @property {boolean} live
 * @property {string} parentRun
 * @property {string} [id]
 * @property {string} [task]
 * @property {string} [profile]
 * @property {string} [role]
 * @property {boolean} [conversationTurn]
 * @property {string} [status]
 * @property {string} [phase]
 * @property {boolean} [main]
 * @property {number} [time]
 * @property {number} [last]
 * @property {number} [finished]
 * @property {number} [tokens]
 * @property {number} [attempt]
 * @property {string} [model]
 * @property {string} [effort]
 * @property {string} [mode]
 * @property {string} [merge]
 * @property {string} [checkStatus]
 * @property {string} [reviewStatus]
 * @property {boolean} [dismissed]
 * @property {number} [approvalCount]
 * @property {RemoteApproval[]} [approvals]
 * @property {string} [candidate]
 * @property {string} [plain]
 * @property {ReturnType<typeof remoteFailure>} [failure]
 * @property {ReturnType<typeof remoteActual>} [actual]
 * @property {RunTimings} [timings]
 * @property {RunWait} [wait]
 * @property {RouteRecord} [route]
 * @property {InstallMetric} [install]
 * @property {string} [contest]
 * @property {string} [browserStatus]
 * @property {ChangeSize} [size]
 * @property {true} [comparison]
 */
/** @typedef {Pick<DashboardRun, 'timings' | 'wait' | 'route' | 'install'>} DashboardDelivery */
/** @typedef {Pick<DashboardRun, 'contest' | 'browserStatus' | 'size' | 'comparison'>} DashboardAttempt */
/** @typedef {{seq: number, time: number, run: string | undefined, task: string | undefined, type: string, title: string, msg: string | undefined}} DashboardEvent */
/**
 * @typedef {object} DashboardMessage
 * @property {'You' | 'Coordinator'} who
 * @property {string} text
 * @property {number} [time]
 * @property {string} [run]
 * @property {string} [job]
 * @property {true} [offer] The message asks for a yes or no. What it offers stays on this PC.
 * @property {string[]} [planIds]
 * @property {{run: string, task: string, profile: string, reason: string, status: GuidanceReceipt['status']}[]} [receipts]
 */
/**
 * Every board carries the summary fields. Only the selected board adds the optional detail.
 * @typedef {object} DashboardBoard
 * @property {string} name
 * @property {boolean} canRun
 * @property {string} root
 * @property {string} memory
 * @property {never[]} memoryLog
 * @property {string} mode
 * @property {boolean} paused
 * @property {number} slots
 * @property {number} feedSince
 * @property {number} used
 * @property {number} budget
 * @property {boolean} parallel
 * @property {number} needed How many open points the project has.
 * @property {Need[]} [needs]
 * @property {DashboardTask[]} tasks
 * @property {DashboardEvent[]} events
 * @property {DashboardMessage[]} chat
 * @property {WaitingMessage[]} [waiting] What the owner wrote while the coordinator was still thinking.
 * @property {string[]} auto
 * @property {DashboardRun[]} runs
 * @property {Job[]} [jobs]
 * @property {string} [cloudAlert]
 * @property {Pick<Release, 'id' | 'at' | 'sha' | 'status' | 'branch'>[]} [releases]
 * @property {{enabled: true, url: string, branch: string, deploy: boolean}} [publishing]
 * @property {string} [publishStatus]
 * @property {Record<string, Point>} [layout]
 * @property {Pin[]} [pins]
 * @property {number} [autoArchiveDays]
 * @property {number} [archiveCount]
 * @property {number} [conversationCount]
 * @property {string} [sessionId]
 * @property {{status: string, taskId: string, selected: string, message: string, options: {id: string, label: string, reason: string}[]}} [verification]
 * @property {boolean} [hasCustomCheck]
 * @property {{state: string, checked: number, head: string, peerHead: string, message: string | undefined}} [localSync]
 * @property {number} [waitingToIntegrate]
 */
/** @typedef {ReturnType<typeof dashboard>} Dashboard */
/**
 * @typedef {object} RemoteState
 * @property {string[]} boards
 * @property {string} board
 * @property {string[]} profiles
 * @property {string} [mode]
 * @property {boolean} [paused]
 * @property {string} team
 * @property {string} model
 * @property {string} effort
 * @property {{total?: number, history: ResourceSample[]}} resources
 * @property {{id: string, title: string, detail: string, status: string, profile: string, depends: string[]}[]} tasks
 * @property {{id: string, task?: string, profile?: string, status?: string, live: boolean, phase: string}[]} runs
 * @property {{who?: string, text: string}[]} chat
 */
/**
 * @template R
 * @typedef {object} RemoteReply
 * @property {string} [error]
 * @property {string} [grant]
 * @property {object | null} [rpc]
 * @property {Dashboard} [dashboard]
 * @property {RemoteState} [state]
 * @property {true} [ok]
 * @property {Awaited<R>} [data]
 * @property {string} [id]
 */
/**
 * The only fields an operation may forward to the controller. Each one is checked before it is set.
 * @typedef {object} EngineRequest
 * @property {unknown} op
 * @property {string} board
 * @property {unknown} [action]
 * @property {unknown} [id]
 * @property {unknown} [url]
 * @property {string} [name]
 * @property {boolean} [mixed]
 * @property {string} [profile]
 * @property {unknown} [model]
 * @property {unknown} [effort]
 * @property {string} [text]
 * @property {boolean} [auto]
 * @property {number} [seen]
 * @property {string} [detail]
 * @property {string} [scope]
 * @property {string} [criteria]
 * @property {string} [parent]
 * @property {string[]} [depends]
 * @property {number} [priority]
 * @property {string} [title]
 * @property {boolean} [parallel]
 * @property {boolean} [diff]
 * @property {string} [file]
 * @property {unknown} [candidate]
 * @property {string} [attempt]
 * @property {object} [registration]
 * @property {string} [key]
 * @property {boolean} [allow]
 * @property {object} [assertion]
 * @property {JobInput} [job]
 * @property {boolean} [active]
 */
const endpoint = 'wss://stats.liquidbrain.games/orbit/device'
const projects = new Map([
 ['Kugelbrause', 'C:\\AIProjects\\Kugelbrause'],
 ['AgentDashboard', 'C:\\AIProjects\\AgentDashboard']
])
// Remote input is unknown until a guard narrows it to an object or to one of the listed strings.
/**
 * @param {unknown} value
 * @returns {value is Record<string, unknown>}
 */
const isRecord = value => !!value && typeof value === 'object'
/**
 * @template {string} T
 * @param {readonly T[]} list
 * @param {unknown} value
 * @returns {value is T}
 */
const listed = (list, value) => list.some(item => item === value)
/**
 * @param {unknown} s
 * @param {number} n
 */
const clip = (s, n) => String(s ?? '').slice(0, n)
/**
 * @param {unknown} s
 * @param {number} n
 * @returns {s is string}
 */
const field = (s, n) => typeof s === 'string' && !!s.trim() && s.length <= n
/** @param {Pick<SavedBoard, 'name' | 'root' | 'ownerProject'>} b */
const paired = b => {
 const binding = b.ownerProject
 const expected = binding ? binding.name === b.name && binding.root : projects.get(b.name)
 return !!expected && resolve(b.root).toLowerCase() === resolve(expected).toLowerCase()
}
/** @param {Pick<SavedBoard, 'mode' | 'check'>} b */
const canRun = b => b.mode === 'verified' && !!b.check?.trim()
// Remote clients see only the active team label and the effective routing metadata they need.
// The preset library, prompts, scopes, enforcement and timeouts stay on This PC.
/** @param {Team} team */
const teamLabel = team => clean(team?.name, 60).trim() || 'Custom team'

/** @param {unknown} value */
const num = value => (typeof value === 'number' && Number.isFinite(value) ? value : 0)
/** @param {unknown} value */
const shortHash = value => (typeof value === 'string' && /^[a-f0-9]{7,64}$/i.test(value) ? value.slice(0, 12) : '')
/** @param {unknown} value */
const identifier = value => (typeof value === 'string' && /^[\w.-]{1,80}$/.test(value) ? value : '')
const MARK = '[path]'
const absolutePath = /(?:file:\/\/\/|\b[a-z]:[\\/]|\\\\|(?<![\w/:])(?:~|\.\.?)?\/)[^\r\n"<>]*/gi
const relativePath = /(?<![\w./\\-])(?:\.\.?\\|[\w.-]+[\\/])[\w.\\/-]+/g
/**
 * @param {unknown} value
 * @param {number} [n]
 */
const clean = (value, n = 100) => (typeof value === 'string' ? value.slice(0, n).replace(absolutePath, MARK).replace(relativePath, MARK) : '')
/**
 * Gives a text that was edited on Remote its hidden file names back: each mark takes the next name of the saved text.
 * Returns nothing when a mark was added, removed or typed by the owner, because a name could end up in the wrong place.
 * @param {unknown} text
 * @param {string} saved
 */
function unmask(text, saved) {
 const shown = clean(saved, saved.length)
 if (text === shown) return saved
 if (typeof text !== 'string') return
 const parts = text.split(MARK)
 if (parts.length === 1) return text
 const paths = saved.match(absolutePath) ?? []
 const names = saved.split(absolutePath).flatMap((part, i) => [...(part.match(relativePath) ?? []), ...paths.slice(i, i + 1)])
 if (names.length !== parts.length - 1 || shown.split(MARK).length !== parts.length) return
 return parts.map((part, i) => part + (names[i] ?? '')).join('')
}
/**
 * @param {Job} job
 * @returns {Job}
 */
const remoteJob = job => ({
 id: identifier(job.id),
 name: clean(job.name),
 prompt: clean(job.prompt, 6000),
 schedule: job.schedule,
 active: job.active,
 start: job.start,
 created: num(job.created),
 ...(job.next === undefined ? {} : {next: num(job.next)}),
 ...(job.tasks ? {tasks: job.tasks.slice(0, 24).map(identifier).filter(Boolean)} : {}),
 history: job.history.map(({at, status, reason}) => ({at: num(at), status, ...(reason ? {reason: clean(reason, 200)} : {})}))
})
// The models that work on one step. activeBoard has put the state of each attempt next to its id.
/**
 * @param {unknown} contest
 * @returns {{contest?: ShownContest}}
 */
function remoteContest(contest) {
 if (!isRecord(contest) || !Array.isArray(contest.models)) return {}
 const {models, attempts, recommendation} = contest
 return {
  contest: {
   models: models.slice(0, 3).map(({model, effort}) => ({model: clean(model), effort: clean(effort)})),
   ...(Array.isArray(attempts) ? {attempts: attempts.slice(0, 3).map(({id, status}) => ({id: identifier(id), status: clean(status, 40)}))} : {}),
   ...(isRecord(recommendation) && typeof recommendation.reasons === 'string'
    ? {recommendation: {attempt: identifier(recommendation.attempt), reasons: clean(redactText(recommendation.reasons), 1200)}}
    : {})
  }
 }
}
/**
 * What the owner compares when several models tried a step.
 * @param {SavedRun} r
 * @returns {DashboardAttempt}
 */
const remoteAttempt = ({contest, browserStatus, size, comparison}) => ({
 ...(contest ? {contest: identifier(contest), ...(browserStatus ? {browserStatus: identifier(browserStatus)} : {}), ...(size ? {size} : {})} : {}),
 ...(comparison ? {comparison: true} : {})
})
const REQUEST_AT_PC = 'This is about a permission request. You can read it on your PC.'
/**
 * The open points of a project. Their keys can hold a commit id or a message, so Remote gets a fingerprint of each.
 * What the owner has not opened to the website is only counted: no commit without `review`, no request without `approvals`.
 * @param {NeedBoard} b
 * @param {Pick<RemoteControl, 'review' | 'approvals'>} open
 * @returns {Need[]}
 */
const remoteNeeds = (b, {review, approvals}) =>
 needs(b, Date.now())
  .slice(0, 100)
  .map(need => {
   const base = {key: createHash('sha256').update(need.key).digest('hex').slice(0, 24), about: need.about.slice(0, 250).map(identifier).filter(Boolean)}
   if (need.kind === 'paused') return {...base, kind: need.kind, waiting: num(need.waiting)}
   if (need.kind === 'elsewhere') return {...base, kind: need.kind, what: need.what, text: clean(need.text, 250)}
   if (need.kind === 'question') {
    const {title, items, note} = need.card
    const card = {title: clean(title, 1000), items: items.slice(0, 60).map(item => clean(item, 360)), note: clean(note, 2000)}
    return {...base, kind: need.kind, time: num(need.time), card, asked: clean(need.asked, 12000)}
   }
   const about = {...base, task: identifier(need.task), title: clean(need.title, 360)}
   if (need.kind === 'attempts') return {...about, kind: need.kind}
   const run = identifier(need.run)
   if (need.kind === 'permission')
    return {...about, kind: need.kind, run, request: approvals ? identifier(need.request) : '', expiresAt: approvals ? num(need.expiresAt) : 0}
   if (need.kind === 'stuck') return {...about, kind: need.kind, run, why: clean(need.why, 200)}
   const undoes = need.undoes ? {undoes: clean(need.undoes, 360)} : {}
   return {...about, kind: need.kind, run, candidate: review ? commitId(need.candidate) : '', ...undoes}
  })
// A run's failure reaches Remote as its kind and a redacted summary only: no recovery list, attempts or times.
const failureKinds = new Set(['stall', 'provider', 'permission', 'verification', 'interrupted', 'unknown'])
/** @param {unknown} f */
function remoteFailure(f) {
 if (!isRecord(f)) return
 return {
  kind: typeof f.kind === 'string' && failureKinds.has(f.kind) ? f.kind : 'unknown',
  summary: clean(redactSummary(typeof f.summary === 'string' ? f.summary : ''), 240)
 }
}
// The recorded model and effort, and whether the provider reported them or they are the resolved request.
/** @param {unknown} a */
function remoteActual(a) {
 if (!isRecord(a)) return
 /** @param {unknown} s */
 const source = s => (s === 'provider' ? 'provider' : 'requested')
 return {model: identifier(a.model), effort: identifier(a.effort), modelSource: source(a.modelSource), effortSource: source(a.effortSource)}
}
// Delivery records reach Remote as validated numbers and enumerated ids only, each object rebuilt field by field
// from its reader's copy. A number outside the safe integer range drops its whole record, as any invalid field does.
/** @param {number[]} list */
const safeNumbers = list => list.every(n => n <= Number.MAX_SAFE_INTEGER)
/**
 * @param {unknown} value
 * @returns {RunTimings | undefined}
 */
function remoteTimings(value) {
 const timings = readTimings(value)
 if (!timings) return
 /** @type {StageSpan[]} */
 const spans = []
 for (const {stage, start, end, attempt} of timings.spans.slice(-48)) {
  if (!safeNumbers([start, attempt, end ?? 0])) return
  spans.push(end === undefined ? {stage, start, attempt} : {stage, start, end, attempt})
 }
 return {spans}
}
/**
 * @param {unknown} value
 * @returns {RunWait | undefined}
 */
function remoteWait(value) {
 const wait = readWait(value)
 if (!wait || !safeNumbers([wait.since, wait.position ?? 0, wait.of ?? 0])) return
 /** @type {RunWait} */
 const out = {reason: wait.reason, since: wait.since}
 if (wait.position !== undefined) out.position = wait.position
 if (wait.of !== undefined) out.of = wait.of
 return out
}
/**
 * @param {unknown} value
 * @returns {RouteRecord | undefined}
 */
function remoteRoute(value) {
 const route = readRoute(value)
 if (!route) return
 /** @type {RouteRecord} */
 const out = {rule: route.rule, source: route.source, effort: route.effort}
 if (route.floor !== undefined) out.floor = route.floor
 if (route.sensitive) out.sensitive = [...route.sensitive]
 if (route.mismatch) out.mismatch = {wanted: route.mismatch.wanted, used: route.mismatch.used, why: route.mismatch.why}
 return out
}
/**
 * @param {unknown} value
 * @returns {InstallMetric | undefined}
 */
function remoteInstall(value) {
 const install = readInstall(value)
 if (!install) return
 const {source, ms, waitedMs, retries, warmed} = install
 if (!safeNumbers([ms, waitedMs, retries])) return
 return {source, ms, waitedMs, retries, warmed}
}
/**
 * The delivery fields of one run, each present only when its record is valid.
 * @param {SavedRun} r
 * @returns {DashboardDelivery}
 */
function remoteDelivery(r) {
 /** @type {DashboardDelivery} */
 const out = {}
 const timings = remoteTimings(r.timings),
  wait = remoteWait(r.wait),
  route = remoteRoute(r.route),
  install = remoteInstall(r.install)
 if (timings) out.timings = timings
 if (wait) out.wait = wait
 if (route) out.route = route
 if (install) out.install = install
 return out
}
const phases = new Set([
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
 // The 3.8 delivery phases. None of them carries a commit id.
 ...Object.values(PHASES)
])
const eventLabels = new Map(
 Object.entries({
  state: 'Run updated',
  phase: 'Phase changed',
  queue: 'Queue updated',
  task: 'Task updated',
  merge: 'Integration updated',
  file: 'Working files updated',
  guidance: 'Guidance received',
  plan: 'Plan updated',
  message: 'Agent replied',
  approval: 'Permission requested',
  resolved: 'Permission resolved',
  error: 'Agent reported an error',
  command: 'Command activity'
 })
)
// The event stream contains raw agent output. Only interpret known lifecycle markers.
/**
 * @param {Pick<SavedBoard, 'events'>} b
 * @param {ReadonlyMap<string | undefined, DashboardRun>} runs
 * @param {ReadonlyMap<string | undefined, DashboardTask>} tasks
 * @returns {DashboardEvent[]}
 */
function trace(b, runs, tasks) {
 return b.events
  .filter(e => eventLabels.has(e.type))
  .slice(0, 80)
  .map(e => {
   const run = runs.get(e.run),
    task = tasks.get(e.task || run?.task)
   let msg = eventLabels.get(e.type)
   if (e.type === 'phase' && phases.has(e.msg)) msg = e.msg
   if (e.type === 'state' || e.type === 'task' || e.type === 'queue') {
    const marker = /^(Started|Succeeded|Failed|Blocked|Stopped|Needs review|Awaiting approval|Retry scheduled|pause|resumeQueue|queue|add|edit)(?: · |$)/.exec(
     e.msg
    )?.[1]
    if (marker) msg = {pause: 'Queue paused', resumeQueue: 'Queue resumed', queue: 'Tasks queued', add: 'Task added', edit: 'Task edited'}[marker] || marker
   }
   if (e.title === 'Local Git sync') msg = /^Both local branches are at [a-f0-9]{10}\.$/.test(e.msg) ? e.msg : 'Local sync status updated'
   if (e.title === 'Coordinator' && /^All \d+ assigned steps completed\.$/.test(e.msg)) msg = e.msg
   if (e.type === 'merge') msg = /^(Merged [a-f0-9]{10}|No changes|Awaiting approval)(?: · |$)/.exec(e.msg)?.[1] || msg
   const label = listed(['Git', 'Local Git sync', 'Operator', 'Coordinator', 'Scheduler', 'Budget'], e.title) ? e.title : run?.profile || 'Nexus'
   return {
    seq: num(e.seq),
    time: num(e.time),
    run: run?.id,
    task: task?.id,
    type: e.type,
    title: label,
    msg: task ? msg + ' · ' + task.title.slice(0, 100) : msg
   }
  })
}
/**
 * @param {RemoteStore} store
 * @param {SavedBoard[]} allowed
 * @param {SavedBoard} selected
 */
function dashboard(store, allowed, selected) {
 const {db} = store
 const s = store.resources()
 /** @param {ResourceSample} p */
 const sample = p => ({at: num(p.at), cpu: Number.isFinite(p.cpu) ? p.cpu : null, gpu: Number.isFinite(p.gpu) ? p.gpu : null, ram: num(p.ram)})
 /** @type {Team} */
 const team = teamFor(db, selected)
 const model = clean(team.model),
  effort = clean(team.effort)
 // What the owner opened to the website on this PC. While both switches are off, nothing below mentions it.
 const {review, approvals, confirm, devices} = remoteControlOf(db)
 /** @param {boolean} allowed */
 const phones = allowed => devices.filter(d => d.allowed === allowed).map(d => d.id)
 const profiles = team.profiles.slice(0, 64).map(p => ({name: clean(p.name), role: identifier(p.role), model: clean(p.model), effort: clean(p.effort)}))
 const boards = allowed.map(saved => {
  /** @type {DashboardBoard} */
  const board = {
   name: saved.name,
   canRun: canRun(saved),
   root: '',
   memory: '',
   memoryLog: [],
   mode: identifier(saved.mode),
   paused: !!saved.paused,
   slots: num(saved.slots),
   feedSince: num(saved.feedSince),
   used: num(saved.used),
   budget: num(saved.budget),
   parallel: !!saved.parallel,
   needed: 0,
   tasks: [],
   events: [],
   chat: [],
   auto: [],
   runs: saved.runs
    .filter(r => r.live && !r.conversationTurn)
    .slice(0, 64)
    .map(r => ({live: true, parentRun: identifier(r.parentRun)}))
  }
  if (saved !== selected) {
   board.needed = needs(foldAttempts(saved), Date.now()).length
   return board
  }
  /** @type {ActiveBoard} */
  const b = activeBoard(saved)
  board.needs = remoteNeeds(b, {review, approvals})
  board.needed = board.needs.length
  if (b.cloudAlert) board.cloudAlert = clean(b.cloudAlert, 250)
  if (b.releases) board.releases = b.releases.slice(0, 20).map(({id, at, sha, status, branch}) => ({id, at, sha, status, branch}))
  if (b.publishing?.enabled) {
   const {url, branch, deploy} = b.publishing
   board.publishing = {enabled: true, url: clip(url, 170), branch: clip(branch, 120), deploy: deploy === true}
   board.publishStatus = clean(b.publishStatus, 220)
  }
  board.layout = b.layout
  board.pins = b.pins?.slice(0, 80)
  board.autoArchiveDays = num(b.autoArchiveDays)
  board.archiveCount = b.archiveCount
  board.conversationCount = b.conversationCount
  board.sessionId = identifier(b.sessionId)
  if (saved.verification) {
   const {status, selected: choice, options, message} = saved.verification
   board.verification = {
    status: identifier(status),
    taskId: identifier(saved.verification.taskId),
    selected: identifier(choice),
    message: clean(message, 360),
    options: options.slice(0, 24).map(o => ({id: identifier(o.id), label: clean(o.label), reason: clean(o.reason, 200)}))
   }
  }
  board.hasCustomCheck = !!(b.check || b.setup) && !saved.verification?.selected
  // Keep the newest tasks and messages within a shared per-section text budget.
  let remaining = 240000
  /**
   * @param {unknown} text
   * @param {number} max
   */
  function bounded(text, max) {
   const result = clean(text, Math.min(max, remaining))
   remaining = Math.max(0, remaining - result.length)
   return result
  }
  board.tasks = b.tasks
   .slice(-250)
   .reverse()
   .map(t => ({
    id: identifier(t.id),
    kind: identifier(t.kind) || 'task',
    due: identifier(t.due),
    created: num(t.created),
    title: clean(t.title, 360),
    detail: bounded(t.detail, 12000),
    criteria: bounded(t.criteria, 4000),
    scope: '',
    status: clean(t.status, 40),
    profile: clean(t.profile),
    model: clean(t.model),
    effort: clean(t.effort),
    priority: num(t.priority),
    attempts: num(t.attempts),
    parent: identifier(t.parent),
    depends: t.depends.slice(0, 64).map(identifier).filter(Boolean),
    retryAt: num(t.retryAt),
    ...remoteContest(t.contest)
   }))
   .reverse()
  board.auto = b.auto.slice(0, 250).map(identifier).filter(Boolean)
  if (b.jobs) board.jobs = b.jobs.map(remoteJob)
  board.runs = b.runs
   .filter((r, i) => i < 100 || r.live)
   .slice(0, 164)
   .map(r => ({
    id: identifier(r.id),
    task: identifier(r.task),
    parentRun: identifier(r.parentRun),
    profile: clean(r.profile),
    role: identifier(r.role),
    conversationTurn: !!r.conversationTurn,
    status: clean(r.status, 40),
    live: !!r.live,
    phase: typeof r.phase === 'string' && phases.has(r.phase) ? r.phase : clean(r.status, 40),
    main: !!r.main,
    time: num(r.time),
    last: num(r.last),
    finished: num(r.finished),
    tokens: num(r.tokens),
    attempt: num(r.attempt),
    model: clean(r.model),
    effort: clean(r.effort),
    mode: identifier(r.mode),
    merge: shortHash(r.merge),
    checkStatus: identifier(r.checkStatus),
    reviewStatus: identifier(r.reviewStatus),
    dismissed: !!r.dismissed,
    approvalCount: Array.isArray(r.approvals) ? r.approvals.length : 0,
    approvals: approvals ? remoteApprovals(r.approvals) : [],
    ...(review ? {candidate: commitId(r.candidate), ...(r.plain ? {plain: clean(r.plain, 300)} : {})} : {}),
    ...(r.failure ? {failure: remoteFailure(r.failure)} : {}),
    ...(r.actual ? {actual: remoteActual(r.actual)} : {}),
    ...remoteDelivery(r),
    ...remoteAttempt(r)
   }))
  const waiting = b.runs.filter(r => r.live && remoteWait(r.wait)?.reason === 'integration-queue').length
  if (waiting > 0) board.waitingToIntegrate = waiting
  board.events = trace(saved, new Map(board.runs.map(r => [r.id, r])), new Map(board.tasks.map(t => [t.id, t])))
  remaining = 120000
  for (const m of b.chat.slice(-60).reverse()) {
   if (!remaining) break
   /** @type {DashboardMessage} */
   const entry = {
    who: m.who === 'You' ? 'You' : 'Coordinator',
    text: m.request && !(approvals && m.request === 'whole') ? REQUEST_AT_PC : bounded(m.text, 12000)
   }
   if (m.time) entry.time = num(m.time)
   if (m.run) entry.run = identifier(m.run)
   if (m.job) entry.job = clean(m.job)
   if (m.offer) entry.offer = true
   if (Array.isArray(m.planIds)) entry.planIds = m.planIds.slice(0, 24).map(identifier).filter(Boolean)
   if (Array.isArray(m.receipts))
    entry.receipts = m.receipts.slice(0, 16).map(r => ({
     run: identifier(r.run),
     task: identifier(r.task),
     profile: clean(r.profile, 80),
     reason: bounded(r.reason, 160),
     status: ['sent', 'queued', 'unsupported'].includes(r.status) ? r.status : 'failed'
    }))
   board.chat.unshift(entry)
  }
  if (b.waiting?.length) {
   remaining = 24000
   board.waiting = b.waiting.map(m => ({id: identifier(m.id), text: bounded(m.text, 12000), time: num(m.time), ...(m.held === true && {held: true})}))
  }
  const sync = b.localSync
  if (sync) {
   const state = ['synced', 'checking'].includes(sync.state) ? sync.state : 'blocked'
   board.localSync = {
    state,
    checked: num(sync.checked),
    head: shortHash(sync.head),
    peerHead: shortHash(sync.peerHead),
    message: {synced: 'Local branches are synced.', checking: 'Checking local branches.', blocked: 'Review local Git sync on the host.'}[state]
   }
  }
  return board
 })
 const models = (store.choices || [{name: model, levels: [effort]}])
  .slice(0, 64)
  .map(m => ({name: identifier(m.name), levels: m.levels.slice(0, 12).map(identifier).filter(Boolean)}))
  .filter(m => m.name && m.levels.length)
 const coordinator = {
  model: identifier(team.coordinator?.model) || model,
  effort: identifier(team.coordinator?.effort) || effort,
  mixed: team.coordinator?.mixed === true
 }
 const imports = (db.imports || []).slice(0, 8).map(job => ({
  id: identifier(job.id),
  name: clip(job.name, 80),
  status: identifier(job.status),
  error: clean(job.error, 360)
 }))
 return {
  board: selected.name,
  boards,
  team: teamLabel(team),
  profiles,
  model,
  effort,
  models,
  coordinator,
  imports,
  slots: num(db.slots),
  backups: store.backups?.remote(),
  resources: {...sample(s), total: num(s.total), history: s.history.slice(-31).map(sample)},
  chatStyle: chatStyleOf(db.chatStyle),
  // A phone finds its own id in one of the two lists. In neither, the owner has removed it.
  ...(review || approvals ? {remoteControl: {review, approvals, confirm, paired: phones(true), waiting: phones(false)}} : {}),
  // The engine's descriptor, built only from the redacted model list above, so the Remote bundle can
  // check compatibility without the relay hello. Versions, model ids, efforts and feature names only.
  engineContract: describeEngine(models)
 }
}

// Each remote operation needs one contract feature from the handshaken peer. The website's relay says hello without
// capabilities and counts as a legacy peer, so map a new operation to a feature every legacy peer has, such as chat,
// tasks or workspace. An operation mapped to a newer name would be refused on the live site.
/** @type {ReadonlyMap<unknown, string>} */
const opFeatures = new Map(
 Object.entries({
  add: 'tasks',
  deploy: 'tasks',
  queue: 'tasks',
  pause: 'tasks',
  resumeQueue: 'tasks',
  stop: 'tasks',
  chat: 'chat',
  chatStyle: 'chat',
  job: 'chat',
  coordinator: 'modelRouting',
  workerModel: 'modelRouting',
  verification: 'verification',
  publishing: 'publishing',
  cloud: 'workspace',
  graph: 'workspace',
  files: 'workspace',
  evidence: 'workspace',
  picture: 'workspace',
  choose: 'workspace',
  approve: 'workspace',
  decline: 'workspace',
  retryMerge: 'workspace',
  resume: 'workspace',
  pairStart: 'workspace',
  pairFinish: 'workspace',
  permitStart: 'workspace',
  permit: 'workspace',
  roadmap: 'workspace',
  archive: 'workspace',
  importGitHub: 'importGitHub',
  nexusMcp: 'nexusMcp',
  desktop: 'desktopProof'
 })
)
// Read access never depends on the peer's contract. Cloud detect/history/logs/inspect and publishing
// inspect only read (inspect configures nothing). Cloud advice starts a Coordinator model run and
// cloud health persists the project's cloud alert, so both are operations. Verification actions all
// change its state.
/** @type {ReadonlyMap<unknown, readonly unknown[]>} */
const readActions = new Map([
 ['archive', ['list', 'detail']],
 ['roadmap', ['page', 'tasks', 'commit']],
 ['files', ['view', 'search']],
 ['graph', ['templates']],
 ['cloud', ['history', 'logs', 'detect', 'inspect']],
 ['publishing', ['inspect']]
])
/** @param {Record<string, unknown>} msg */
const reads = msg => msg.op === 'state' || msg.op === 'dashboard' || !!readActions.get(msg.op)?.includes(msg.action)
// Requests without a handshake keep their existing behavior. Otherwise refuse only what the peer cannot support.
/**
 * @param {PeerStatus | undefined} peer
 * @param {unknown} msg
 */
function unsupported(peer, msg) {
 if (!peer || !isRecord(msg) || reads(msg)) return false
 if (peer.level === 'incompatible') return true
 const feature = opFeatures.get(msg.op)
 return !!feature && !supports(peer, feature)
}
// The relay opens a connection with hello. Capabilities hold only versions, model ids, efforts and
// feature names. A peer that sends none is a legacy, degraded peer rather than an error.
/** @param {PeerStatus} status */
const helloReply = status => ({
 ok: true,
 capabilities: describeLocal(),
 compatibility: {level: status.level, legacy: status.legacy, missingFeatures: [...status.missingFeatures]}
})
/** @param {{op?: unknown, capabilities?: unknown} | null} [request] */
export function handshake(request) {
 const status = peerStatus(request?.capabilities)
 return {status, reply: helloReply(status)}
}
// The most restrictive of two statuses on one connection. A later hello may tighten a status but never
// lift a refusal: an incompatible peer stays incompatible and a missing feature stays missing.
const rank = {match: 0, degraded: 1, incompatible: 2}
/**
 * @param {PeerStatus | undefined} prev
 * @param {PeerStatus} next
 * @returns {PeerStatus}
 */
function stricter(prev, next) {
 if (!prev || (next.level === 'incompatible' && prev.level !== 'incompatible')) return next
 if (prev.level === 'incompatible') return prev
 const missingFeatures = [...new Set([...next.missingFeatures, ...prev.missingFeatures])]
 const level = rank[prev.level] > rank[next.level] ? prev.level : next.level
 if (level === next.level && missingFeatures.length === next.missingFeatures.length) return next
 if (level === prev.level && missingFeatures.length === prev.missingFeatures.length) return prev
 return {...next, level, reasons: [...new Set([...prev.reasons, ...next.reasons])], missingFeatures}
}

// One relay connection. Its handshake status starts empty, so requests before hello keep their
// existing behavior. contract() is the small UI status of the peer, or null before its handshake.
// Every later hello keeps the most restrictive status seen on this connection, so a peer evaluated as
// incompatible stays restricted until the connection closes. A new connection starts a new session.
/**
 * @template R
 * @param {RemoteStore} store
 * @param {RemoteEngine<R>} engine
 */
export function remoteSession(store, engine) {
 /** @type {PeerStatus | undefined} */
 let peer
 return {
  /** @param {unknown} request */
  async handle(request) {
   if (!isRecord(request) || request.op !== 'hello') return remoteRequest(store, engine, request, peer)
   peer = stricter(peer, handshake(request).status)
   return helloReply(peer)
  },
  contract: () => (peer ? structuredClone(peer) : null)
 }
}

// Runs what the owner opened with a switch on This PC. The controller checks the switch and every rule again.
/**
 * @param {unknown} engine
 * @param {EngineRequest} request
 * @returns {Promise<RemoteReply<unknown>>}
 */
async function opened(engine, request) {
 try {
  if (!isEngine(engine)) return {error: 'declined'}
  return {ok: true, data: await engine.handle(request, true)}
 } catch (e) {
  return {error: refusalCode(e) ?? 'declined'}
 }
}
// Never pass on more of an object than these fields. What is in them is checked where it is used.
/**
 * @param {unknown} value
 * @param {readonly string[]} names
 */
const picked = (value, names) => (isRecord(value) ? Object.fromEntries(names.map(name => [name, value[name]])) : undefined)
/**
 * Pairing a phone and answering a permission request, opened by the second switch.
 * @param {unknown} engine
 * @param {SavedBoard} b
 * @param {Record<string, unknown>} msg
 * @returns {Promise<RemoteReply<unknown>>}
 */
async function answerRequest(engine, b, {op, id, key, expiresAt, allow, assertion, registration}) {
 /** @type {EngineRequest} */
 const request = {op, board: b.name}
 if (op === 'pairFinish') request.registration = picked(registration, ['id', 'publicKey', 'alg', 'clientDataJSON', 'label'])
 if (listed(['pairStart', 'pairFinish'], op)) return opened(engine, request)
 if (!b.runs.some(r => r.id === id) || typeof key !== 'string' || !/^[\w-]{1,80}$/.test(key)) return {error: 'invalid'}
 // Every worker process counts its requests from the start again. The end says which one the owner was reading.
 if (!Number.isSafeInteger(expiresAt) || Number(expiresAt) < 0) return {error: 'invalid'}
 Object.assign(request, {id, key, expiresAt})
 if (op === 'permitStart') return opened(engine, request)
 if (typeof allow !== 'boolean') return {error: 'invalid'}
 const {error} = await opened(engine, {...request, allow, assertion: picked(assertion, ['id', 'authenticatorData', 'clientDataJSON', 'signature'])})
 return error ? {error} : {ok: true}
}
/**
 * Reading and deciding about a change, opened by the first switch.
 * @param {unknown} engine
 * @param {SavedBoard} b
 * @param {Record<string, unknown>} msg
 * @returns {Promise<RemoteReply<unknown>>}
 */
async function reviewRequest(engine, b, {op, id, diff, file, candidate, text, attempt}) {
 const run = b.runs.find(r => r.id === id)
 // The attempts of several models are picked, or all declined, at the step they work on.
 const attempts = b.tasks.find(t => t.id === id)?.contest?.attempts
 if (!(op === 'choose' ? attempts : run || (op === 'decline' && attempts))) return {error: 'invalid'}
 /** @type {EngineRequest} */
 const request = {op, board: b.name, id}
 if (op === 'evidence') {
  if (typeof diff !== 'boolean') return {error: 'invalid'}
  request.diff = diff
 } else if (op === 'picture') {
  if (!isPictureId(file)) return {error: 'invalid'}
  request.file = file
 } else if (op === 'approve' || op === 'choose') {
  if (!commitId(candidate)) return {error: 'invalid'}
  request.candidate = candidate
 } else if (op === 'resume') {
  if (!field(text, 6000)) return {error: 'invalid'}
  request.text = text
 }
 if (op === 'choose') {
  if (typeof attempt !== 'string' || !attempts?.includes(attempt)) return {error: 'invalid'}
  request.attempt = attempt
 }
 // Work in manual mode always waits for the owner again. Any other starts only where the website may start work.
 const mode = op === 'choose' ? b.mode : run?.mode
 if (listed(['retryMerge', 'resume', 'choose'], op) && mode !== 'manual' && !canRun(b)) return {error: 'verification'}
 const answer = await opened(engine, request)
 return listed(['evidence', 'picture'], op) || answer.error ? answer : {ok: true}
}

// Optional task texts an add may set, each checked before it is forwarded.
/** @type {readonly ('detail' | 'scope' | 'criteria')[]} */
const taskTexts = ['detail', 'scope', 'criteria']
// The controller is any object or function with a handle method. A request forwarded without one is
// declined, as the failed call was.
/**
 * @param {unknown} engine
 * @returns {engine is RemoteEngine<unknown>}
 */
const isEngine = engine => (typeof engine === 'function' || isRecord(engine)) && 'handle' in engine && typeof engine.handle === 'function'
// Exclude settings, logs, project memory and patches. Task/chat text remains private owner data. The exceptions are the
// text of a change and of a permission request, each only while the owner's own switch on This PC is on.
// peer is the handshake status of the connection, when there is one.
/**
 * @template R
 * @overload
 * @param {RemoteStore} store
 * @param {RemoteEngine<R>} engine
 * @param {unknown} msg
 * @param {PeerStatus} [peer]
 * @returns {Promise<RemoteReply<R>>}
 */
/**
 * A store without a workspace can answer only the maintenance, peer contract and desktop proof checks.
 * Any other request rejects, as it needs the workspace.
 * @overload
 * @param {DesktopStore} store
 * @param {unknown} engine
 * @param {unknown} msg
 * @param {PeerStatus} [peer]
 * @returns {Promise<{error: 'declined' | 'unsupported', grant?: undefined} | {grant: string, error?: undefined}>}
 */
/**
 * Accepts the parameters of both signatures. Only requests past the desktop proof check read the
 * workspace or call the engine.
 * @param {RemoteStore | DesktopStore} store
 * @param {unknown} engine
 * @param {unknown} msg
 * @param {PeerStatus} [peer]
 * @returns {Promise<RemoteReply<unknown>>}
 */
export async function remoteRequest(store, engine, msg, peer) {
 if (store.maintenance) return {error: 'declined'}
 if (unsupported(peer, msg)) return {error: 'unsupported'}
 if (isRecord(msg) && msg.op === 'desktop') {
  if (typeof msg.challenge !== 'string' || !store.desktop?.challenges.consume(msg.challenge)) return {error: 'declined'}
  return {grant: store.desktop.grants.issue(msg.challenge)}
 }
 // Every later request reads the workspace. A store without one rejects here, as reading its boards did.
 if (!('db' in store)) throw new TypeError('This store has no workspace')
 const {db} = store
 const allowed = db.boards.filter(b => paired(b) && db.boards.filter(a => a.name.toLowerCase() === b.name.toLowerCase()).length === 1)
 if (!isRecord(msg)) return {error: 'invalid'}
 const {op, board, id, profile} = msg
 if (op === 'nexusMcp') {
  if (!listed(['chatgpt', 'claude'], msg.client) || !Object.hasOwn(msg, 'rpc')) return {error: 'invalid'}
  try {
   return {rpc: await nexusRpc(store, engine, msg.client, msg.rpc, allowed, typeof msg.connectionId === 'string' ? msg.connectionId : undefined)}
  } catch {
   return {error: 'invalid'}
  }
 }
 // One choice for every project, so the request names none.
 if (op === 'chatStyle') {
  if (!isChatStyle(msg.style) || Object.keys(msg).length !== 2) return {error: 'invalid'}
  try {
   if (!isEngine(engine)) return {error: 'declined'}
   await engine.handle({op, style: msg.style})
   return {ok: true}
  } catch {
   return {error: 'declined'}
  }
 }
 const b = (op === 'state' || op === 'dashboard') && !board ? allowed[0] : allowed.find(a => a.name === board)
 if (!b) return {error: 'project'}
 if (op === 'dashboard') return {dashboard: dashboard(store, allowed, b)}
 // Team presets are managed only on This PC. Never forward any part of such a request.
 if (op === 'preset') return {error: 'invalid'}
 /** @type {Team} */
 const team = teamFor(db, b)
 const profiles = team.profiles.filter(p => p.role !== 'Coordinator').map(p => p.name)
 if (op === 'state') {
  const {total, history} = store.resources()
  const steps = foldAttempts(b)
  return {
   state: {
    boards: allowed.map(a => a.name),
    board: b.name,
    profiles,
    mode: b.mode,
    paused: b.paused,
    team: teamLabel(team),
    model: clean(team.model),
    effort: clean(team.effort),
    resources: {total, history: history.map(({at, cpu, gpu, ram}) => ({at, cpu, gpu, ram}))},
    tasks: steps.tasks
     .filter(t => !t.archivedAt)
     .map(t => ({id: t.id, title: clip(t.title, 240), detail: clip(t.detail, 320), status: t.status, profile: t.profile, depends: t.depends})),
    runs: steps.runs
     .filter((r, i) => r.live || i < 24)
     .map(r => ({id: r.id, task: r.task, profile: r.profile, status: r.status, live: !!r.live, phase: clip(r.phase, 140)})),
    chat: b.chat.slice(-12).map(m => ({who: m.who, text: clip(m.text, 2400)}))
   }
  }
 }
 if (op === 'publishing') {
  const action = {op, board}
  /** @param {Record<string, unknown>} input */
  const valid = input => {
   if (Object.keys(input).some(k => !['op', 'board', 'action', 'deploy', 'url', 'branch'].includes(k))) return
   if (listed(['inspect', 'off'], input.action) && Object.keys(input).length === 3) return {...action, action: input.action}
   if (
    input.action === 'enable' &&
    typeof input.deploy === 'boolean' &&
    typeof input.url === 'string' &&
    input.url.length <= 170 &&
    typeof input.branch === 'string' &&
    input.branch.length <= 120
   )
    return {...action, action: 'enable', url: input.url, branch: input.branch, deploy: input.deploy}
   return
  }
  const request = valid(msg)
  if (!request) return {error: 'invalid'}
  try {
   if (!isEngine(engine)) return {error: 'declined'}
   return {ok: true, data: await engine.handle(request, true)}
  } catch {
   return {error: 'declined'}
  }
 }
 if (listed(['cloud', 'graph', 'files', 'roadmap', 'archive'], op)) {
  if (!validWorkspaceAction(msg)) return {error: 'invalid'}
  if (op === 'graph' && msg.action === 'verify' && !canRun(b)) return {error: 'verification'}
  try {
   if (!isEngine(engine)) return {error: 'declined'}
   const data = await engine.handle(msg, true)
   return {ok: true, data}
  } catch {
   return {error: 'declined'}
  }
 }
 /** @type {EngineRequest} */
 const request = {op, board: b.name}
 /**
  * @param {unknown} value
  * @returns {value is string}
  */
 const knownTask = value => typeof value === 'string' && b.tasks.some(t => !t.archivedAt && t.kind !== 'attempt' && t.id === value)
 const {review, approvals} = remoteControlOf(db)
 if (review && listed(['evidence', 'picture', 'approve', 'decline', 'retryMerge', 'resume', 'choose'], op)) return reviewRequest(engine, b, msg)
 if (approvals && listed(['pairStart', 'pairFinish', 'permitStart', 'permit'], op)) return answerRequest(engine, b, msg)
 // Do not pass incoming objects to the controller. An operation must opt in here.
 // Switching a job off or removing it starts nothing, so that works like a pause.
 const calms = op === 'job' && (msg.action === 'remove' || (msg.action === 'toggle' && msg.active === false))
 if (!calms && !listed(['pause', 'stop', 'add', 'importGitHub', 'verification'], op) && !canRun(b)) return {error: 'verification'}
 switch (op) {
  case 'verification':
   if (!validAction(msg)) return {error: 'invalid'}
   request.action = msg.action
   if (msg.action === 'select') request.id = id
   break
  case 'importGitHub': {
   try {
    parseGitHub(msg.url)
    request.url = msg.url
    request.name = displayName(msg.name === undefined ? '' : msg.name)
   } catch {
    return {error: 'invalid'}
   }
   break
  }
  case 'coordinator':
  case 'workerModel': {
   const {model, effort, mixed} = msg
   const reset = op === 'workerModel' && listed(profiles, profile) && model === '' && effort === ''
   if (!reset && !store.choices?.some(m => m.name === model && listed(m.levels, effort))) return {error: 'invalid'}
   if (op === 'coordinator') {
    if (typeof mixed !== 'boolean') return {error: 'invalid'}
    request.mixed = mixed
   } else {
    if (profile !== '' && !listed(profiles, profile)) return {error: 'invalid'}
    request.profile = profile
   }
   request.model = model
   request.effort = effort
   break
  }
  case 'chat':
   if (!field(msg.text, 6000)) return {error: 'invalid'}
   request.text = msg.text
   request.auto = msg.auto === true
   if (typeof msg.seen === 'number') request.seen = msg.seen
   break
  case 'job': {
   const {action, active} = msg
   const saved = b.jobs?.find(job => job.id === id)
   if (!listed(['save', 'remove', 'toggle', 'run'], action) || !(saved || (action === 'save' && id === undefined))) return {error: 'invalid'}
   request.action = action
   if (saved) request.id = saved.id
   if (action === 'toggle') {
    if (typeof active !== 'boolean') return {error: 'invalid'}
    request.active = active
   }
   if (action === 'save') {
    const {job} = msg
    const parsed = parseJob(saved && isRecord(job) ? {...job, name: unmask(job.name, saved.name), prompt: unmask(job.prompt, saved.prompt)} : job)
    if (!parsed.ok) return {error: 'invalid'}
    request.job = parsed.job
   }
   break
  }
  case 'add':
   if (!field(msg.title, 240) || !listed(profiles, profile)) return {error: 'invalid'}
   for (const k of taskTexts) {
    if (msg[k] === undefined) continue
    if (typeof msg[k] !== 'string' || msg[k].length > 12000) return {error: 'invalid'}
    request[k] = msg[k]
   }
   if (msg.parent !== undefined) {
    if (msg.parent !== '' && !knownTask(msg.parent)) return {error: 'invalid'}
    request.parent = msg.parent
   }
   if (msg.depends !== undefined) {
    if (!Array.isArray(msg.depends) || msg.depends.length > 250 || !msg.depends.every(knownTask)) return {error: 'invalid'}
    request.depends = [...new Set(msg.depends)]
   }
   if (msg.priority !== undefined) {
    if (typeof msg.priority !== 'number' && !field(msg.priority, 5)) return {error: 'invalid'}
    const n = Number(msg.priority)
    if (!Number.isInteger(n) || n < -10 || n > 100) return {error: 'invalid'}
    request.priority = n
   }
   request.title = msg.title
   request.profile = profile
   break
  case 'deploy':
   if (!listed(profiles, profile) || !knownTask(id)) return {error: 'invalid'}
   if (msg.text !== undefined) {
    if (typeof msg.text !== 'string' || msg.text.length > 12000) return {error: 'invalid'}
    request.text = msg.text
   }
   request.id = id
   request.profile = profile
   break
  case 'queue':
   request.parallel = msg.parallel !== false
   break
  case 'pause':
  case 'resumeQueue':
   break
  case 'stop':
   // A step that several models try is stopped with all its attempts.
   if (!b.runs.some(r => r.id === id && r.live) && !b.tasks.some(t => t.id === id && t.contest?.attempts)) return {error: 'invalid'}
   request.id = id
   break
  default:
   return {error: 'invalid'}
 }
 try {
  if (!isEngine(engine)) return {error: 'declined'}
  // The chat acts on the owner's words, so it has to know that they come from the website.
  const result = op === 'chat' ? await engine.handle(request, true) : await engine.handle(request)
  if ((op === 'add' || op === 'importGitHub') && isRecord(result) && typeof result.id === 'string' && identifier(result.id)) return {ok: true, id: result.id}
  return {ok: true}
 } catch (e) {
  if (op === 'importGitHub' && isRecord(e) && typeof e.message === 'string') {
   if (e.message === 'This GitHub repository is already in Nexus') return {error: 'alreadyImported'}
   if (e.message?.startsWith('Project name already')) return {error: 'nameTaken'}
   if (e.message?.startsWith('Two imports')) return {error: 'importBusy'}
  }
  return {error: 'declined'}
 }
}

function deviceCredential() {
 if (process.platform !== 'win32' || !process.env.LOCALAPPDATA || !existsSync(join(process.env.LOCALAPPDATA, 'ORBIT', 'stats-device.dpapi'))) return
 const command = [
  "$ErrorActionPreference='Stop'",
  'Add-Type -AssemblyName System.Security',
  "$bytes=[IO.File]::ReadAllBytes((Join-Path $env:LOCALAPPDATA 'ORBIT\\stats-device.dpapi'))",
  '[Console]::Write([Convert]::ToBase64String([Security.Cryptography.ProtectedData]::Unprotect($bytes,$null,[Security.Cryptography.DataProtectionScope]::CurrentUser)))'
 ].join(';')
 const systemRoot = process.env.SystemRoot
 // A missing SystemRoot fails here, as path.join would, and startRemote reports pairing as unavailable.
 if (systemRoot === undefined) throw new TypeError('SystemRoot is not set')
 const key = execFileSync(join(systemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'), ['-NoProfile', '-NonInteractive', '-Command', command], {
  windowsHide: true,
  encoding: 'utf8',
  timeout: 6000,
  stdio: ['ignore', 'pipe', 'ignore']
 })
 if (/^[A-Za-z0-9+/]{43}=$/.test(key)) return key
}

/**
 * @param {RemoteStore} store
 * @param {RemoteEngine<unknown>} engine
 */
export function startRemote(store, engine) {
 /** @type {string | undefined} */
 let key
 try {
  key = deviceCredential()
 } catch {
  console.warn('Nexus remote pairing is unavailable for this account.')
 }
 if (!key) return
 // Only the paired production server installs this hook. The registration
 // payload comes from the confirmed setup, never directly from a browser.
 store.registerMonitor = async ({worker, repo, tag, domain, autoRollback, private: restricted}) => {
  const res = await fetch('https://stats.liquidbrain.games/orbit/device-monitor', {
   method: 'POST',
   redirect: 'error',
   signal: AbortSignal.timeout(16000),
   headers: {Authorization: 'Bearer ' + key, 'Content-Type': 'application/json'},
   body: JSON.stringify({worker, repo, tag, domain, autoRollback, private: restricted})
  })
  return res.ok && (await res.json()).ok === true
 }
 /** @type {WebSocket} */
 let socket
 /** @type {ReturnType<typeof setTimeout> | undefined} */
 let timer
 /** @type {ReturnType<typeof setInterval> | undefined} */
 let pulse
 /** @type {ReturnType<typeof remoteSession> | undefined} */
 let session
 let stopped = false,
  delay = 1500,
  lastPong = 0,
  connected = false
 // Like registerMonitor, this hook lets This PC read the current relay's contract status.
 const contract = () => session?.contract() ?? null
 store.remoteContract = contract
 function connect() {
  const current = remoteSession(store, engine)
  session = current
  const ws = new WebSocket(endpoint, {
   headers: {Authorization: 'Bearer ' + key},
   followRedirects: false,
   perMessageDeflate: false,
   handshakeTimeout: 10000,
   maxPayload: 48000
  })
  socket = ws
  const seen = new Set()
  ws.on('error', () => {})
  ws.on('open', () => {
   lastPong = Date.now()
   pulse = setInterval(() => {
    if (Date.now() - lastPong > 65000) return ws.terminate()
    if (ws.readyState === WebSocket.OPEN) ws.ping()
   }, 25000)
  })
  ws.on('pong', () => {
   lastPong = Date.now()
  })
  ws.on('message', async (raw, binary) => {
   if (binary || stopped) return
   try {
    /** @type {{id?: unknown, request?: unknown}} */
    const {id, request} = JSON.parse(raw.toString())
    if (typeof id !== 'string' || id.length !== 36 || seen.has(id)) return
    if (seen.size > 512) seen.delete(seen.values().next().value)
    seen.add(id)
    if (isRecord(request) && request.op === 'ready') {
     connected = true
     delay = 1500
     return
    }
    const result = await current.handle(request)
    if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({id, result}))
   } catch {
    /* Drop malformed requests without exposing local error details. */
   }
  })
  ws.on('close', () => {
   clearInterval(pulse)
   connected = false
   if (session === current) session = undefined
   if (!stopped) {
    timer = setTimeout(connect, delay)
    delay = Math.min(60000, delay * 2)
   }
  })
 }
 connect()
 // contract() is the UI status of the current peer, or null before its handshake.
 return {
  online: () => connected && Date.now() - lastPong < 65000,
  contract,
  stop() {
   stopped = true
   clearTimeout(timer)
   clearInterval(pulse)
   socket.terminate()
  }
 }
}
