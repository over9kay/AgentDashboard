// Pure logic for the bottom Activity drawer (ActivityDrawer.tsx). No DOM, no React, no network.
// Everything here reads the board leniently, never mutates it, and builds rows from an explicit
// allow-list of fields (titles, profiles, statuses, counts) so no local file path reaches Studio Remote.
// The 3.8 delivery fields are optional: only their validated ids and numbers are read, and missing data adds nothing.

import {attemptEntry, discarded, workerOf} from '../../shared/contest.ts'
import {STAGES, currentStage, readRoute, readTimings, readWait} from '../../shared/delivery.ts'
import {describeRoute} from '../../shared/effort-route.ts'
import {boardOutlook, formatOutlook, runOutlook} from '../../shared/estimate.ts'
import type {OutlookStage} from '../../shared/estimate.ts'
import {modelEvidence} from '../../shared/model-choice.ts'

export const BAR_HEIGHT = 36
export const MAX_FRACTION = 0.7
export const MOBILE_FRACTION = 0.6
export const MOBILE_BREAKPOINT = 640
export const ROW_CAP = 300
export const DEFAULT_HEIGHT = 280
export const KEY_STEP = 16
export const KEY_STEP_LARGE = 64
export const ALL = 'All'

// Same MIME type and payload the Mission Map already accepts. Map.tsx declares
// `const profileType = 'application/x-orbit-profile'`, and its task card (Step) accepts the drop on
// an executable task when `e.dataTransfer.types.includes(profileType)`, reading
// `e.dataTransfer.getData(profileType)` as the profile name. The former role shelf set it with
// `effectAllowed='copy'` and `setData(profileType, profile.name)`; the Agents tab does the same.
export const PROFILE_DRAG_TYPE = 'application/x-orbit-profile'

export type Tab = 'runs' | 'trace' | 'agents'
export const TABS: Tab[] = ['runs', 'trace', 'agents']
export const TAB_LABELS: Record<Tab, string> = {runs: 'Agent runs', trace: 'Execution trace', agents: 'Agents'}

const records = (value: any): any[] | null => (Array.isArray(value) ? value.filter(x => x && typeof x === 'object') : null)
const str = (value: any) => (typeof value === 'string' ? value : '')
const num = (value: any) => (typeof value === 'number' && Number.isFinite(value) ? value : null)

// ---------------------------------------------------------------------------------------------
// Path safety

const URL_LIKE = /^[a-z][a-z0-9+.-]*:\/\//i
/** True for tokens that look like a local file path (absolute, home, relative or UNC). */
export function pathLike(token: string) {
 const t = String(token)
  .replace(/^[\s('"`<[{]+|[\s)'"`>\]},.;:!?]+$/g, '')
  .replace(/(?::\d+)+$/, '')
 if (!t || !/[A-Za-z~.\\]/.test(t)) return false
 if (/^file:/i.test(t)) return true
 if (URL_LIKE.test(t)) return false
 if (/^[A-Za-z]:[\\/]/.test(t)) return true // C:\Users\…  D:/work/…
 if (/^\\\\/.test(t)) return true // \\server\share
 if (/^~[\\/]/.test(t)) return true // ~/project
 if (/^\.{1,2}[\\/]/.test(t)) return true // ./src  ..\docs
 if (/[\w.-]\\[\w.-]/.test(t)) return true // src\app.ts
 if (/^\/[^/\s]+\/[^\s]*/.test(t)) return true // /home/user/…
 if (/^[\w.@-]+(?:\/[\w.@-]+){2,}$/.test(t)) return true // a/b/c
 if (/^[\w.@-]+\/[\w@-][\w.@-]*\.[A-Za-z0-9]{1,8}$/.test(t)) return true // src/app.ts
 return false
}
/** True when any whitespace-separated token of the text looks like a local path. */
export const hasPathLike = (text: string) => String(text).split(/\s+/).some(pathLike)
/** Replaces path-like tokens with an ellipsis and bounds the length. */
export function scrub(value: any, max = 400) {
 const text = str(value)
  .replace(/\S+/g, token => (pathLike(token) ? '…' : token))
  .replace(/\s+/g, ' ')
  .trim()
 return text.length > max ? text.slice(0, max - 1) + '…' : text
}

// ---------------------------------------------------------------------------------------------
// Summary

// What needs the owner, for Attention and every count of it: runs with pending approvals, plus the newest unresolved
// Needs review / Blocked / Failed / Interrupted / Awaiting approval / Stopped run per task and role.
// The attempts of a step that is tried with several models are one entry. Once one of them is picked, it is the work at
// the step, also when an attempt nobody picked is the newer run.
const ATTENTION = ['Needs review', 'Blocked', 'Failed', 'Interrupted', 'Awaiting approval', 'Stopped']
const pendingApprovals = (r: any) => (Array.isArray(r.approvals) ? r.approvals.length : 0) || num(r.approvalCount) || 0
export function attentionRuns(board: any): any[] {
 const runs = records(board?.runs) || []
 const tasks = records(board?.tasks) || []
 return runs.filter((r, i) => {
  if (pendingApprovals(r)) return true
  const attempt = attemptEntry({tasks, runs}, r)
  if (attempt !== undefined) return attempt
  if (r.dismissed || !ATTENTION.includes(r.status)) return false
  if (r.parentRun) return false
  if (r.task && !tasks.some(t => t.id === r.task && t.status !== 'Succeeded')) return false
  return !runs.slice(0, i).some(n => r.task === n.task && n.role === r.role && !discarded(tasks, n))
 })
}

export type Summary = {
 known: boolean
 active: number | null
 attention: number | null
 approvals: number | null
 failures: number | null
 blocked: number | null
 slotsUsed: number | null
 slotsTotal: number | null
 /** Live runs waiting to integrate. Null when live runs carry no delivery records. */
 waiting: number | null
 /** The shared board estimate, or '' while there is none. */
 estimate: string
}
/** True when a run carries at least one valid 3.8 timing or wait record. */
const tracked = (r: any) => !!readTimings(r.timings)?.spans.length || !!readWait(r.wait)
/**
 * Counts exactly as the board reports them (ActiveRuns.tsx:65-73):
 * active = live runs, slots used = live runs that are not review children or conversation turns,
 * slots total = board.slots. Anything the board does not report stays null (rendered as an em dash).
 */
export function summarize(board: any, now = Date.now()): Summary {
 const runs = records(board?.runs)
 if (!board || typeof board !== 'object' || !runs)
  return {
   known: false,
   active: null,
   attention: null,
   approvals: null,
   failures: null,
   blocked: null,
   slotsUsed: null,
   slotsTotal: null,
   waiting: null,
   estimate: ''
  }
 const live = runs.filter(r => r.live)
 const issues = attentionRuns(board)
 const total = num(board.slots)
 const outlook = boardOutlook(board, now)
 // Each run is counted once, by the engine's own rule (control.ts limit, ActiveRuns.tsx): a reviewer
 // child (parentRun) shares its builder's slot and a conversation turn takes none. A standalone
 // reviewer run occupies one slot like any other worker.
 return {
  known: true,
  active: live.length,
  attention: issues.length,
  approvals: issues.filter(r => pendingApprovals(r) > 0).length,
  failures: issues.filter(r => !pendingApprovals(r) && ['Failed', 'Interrupted'].includes(r.status)).length,
  blocked: issues.filter(r => !pendingApprovals(r) && r.status === 'Blocked').length,
  slotsUsed: live.filter(r => !r.parentRun && !r.conversationTurn).length,
  slotsTotal: total != null && total >= 0 ? total : null,
  // The same count Studio Remote reports as waitingToIntegrate: live runs whose wait record names the integration queue.
  waiting: live.length && !live.some(tracked) ? null : live.filter(r => readWait(r.wait)?.reason === 'integration-queue').length,
  // Without a range the shared label only says why there is no estimate, which the bar leaves out.
  estimate: outlook.remaining ? scrub(outlook.label, 60) : ''
 }
}
export const formatCount = (value: number | null | undefined) => (value == null || !Number.isFinite(value) ? '—' : String(value))
export const slotsLabel = (s: Summary) => (s.slotsUsed == null && s.slotsTotal == null ? '—' : formatCount(s.slotsUsed) + ' / ' + formatCount(s.slotsTotal))

const plural = (n: number, one: string, many: string) => n + ' ' + (n === 1 ? one : many)
/** Only the non-zero attention reasons, e.g. "1 approval · 2 failed". Empty when none are known. */
export function attentionDetail(s: Summary) {
 if (!s.known) return ''
 return [s.approvals ? plural(s.approvals, 'approval', 'approvals') : '', s.failures ? s.failures + ' failed' : '', s.blocked ? s.blocked + ' blocked' : '']
  .filter(Boolean)
  .join(' · ')
}
export type BarSegment = {
 key: 'active' | 'attention' | 'slots' | 'queue' | 'estimate'
 value: string
 label: string
 detail: string
 spoken: string
 title: string
}
/**
 * Segments of the collapsed one-line bar. Zero counts are left out instead of shown as "0".
 * Counts the board does not report are left out too, except worker slots, which show an em dash
 * when they are genuinely unknown. A known board with nothing running yields no segments.
 * The queue and estimate segments exist only when the board carries 3.8 delivery data.
 */
export function barSegments(s: Summary): BarSegment[] {
 const out: BarSegment[] = []
 if (s.active)
  out.push({key: 'active', value: String(s.active), label: 'active', detail: '', spoken: plural(s.active, 'active run', 'active runs'), title: 'Active runs'})
 if (s.attention) {
  const detail = attentionDetail(s)
  out.push({
   key: 'attention',
   value: String(s.attention),
   label: s.attention === 1 ? 'needs attention' : 'need attention',
   detail,
   spoken: s.attention + (s.attention === 1 ? ' needs attention' : ' need attention') + (detail ? ' (' + detail + ')' : ''),
   title: detail || 'Needs attention'
  })
 }
 if (s.slotsUsed == null)
  out.push({key: 'slots', value: '—', label: 'slots', detail: '', spoken: 'worker slots not reported', title: 'Worker slots used / total'})
 else if (s.slotsUsed > 0)
  out.push({key: 'slots', value: slotsLabel(s), label: 'slots', detail: '', spoken: slotsLabel(s) + ' worker slots used', title: 'Worker slots used / total'})
 if (s.waiting) {
  const label = 'waiting to integrate'
  out.push({key: 'queue', value: String(s.waiting), label, detail: '', spoken: s.waiting + ' ' + label, title: 'Runs waiting to integrate'})
 }
 if (s.estimate) out.push({key: 'estimate', value: s.estimate, label: '', detail: '', spoken: s.estimate, title: 'Estimated time for running and queued work'})
 return out
}
/** Accessible name of the collapsed bar, built from the same segments that are shown. */
export function barLabel(s: Summary, loading: boolean) {
 if (loading) return 'Activity · loading'
 const parts = barSegments(s)
 return 'Activity · ' + (parts.length ? parts.map(p => p.spoken).join(' · ') : 'no active runs')
}

/** Same format as ActiveRuns.tsx:8 `elapsed`. */
export function elapsedLabel(start: any, end: any, now: number) {
 const from = num(start)
 if (!from) return '—'
 const to = num(end) ?? now
 const seconds = Math.max(0, Math.floor((to - from) / 1000))
 const hours = Math.floor(seconds / 3600)
 const minutes = Math.floor(seconds / 60) % 60
 return (hours ? hours + 'h ' : '') + minutes + 'm ' + (seconds % 60) + 's'
}

export type Tone = 'green' | 'gold' | 'red' | 'muted'
export function statusTone(status: string, live: boolean): Tone {
 if (['Failed', 'Blocked', 'Interrupted', 'Declined'].includes(status)) return 'red'
 if (['Permission requested', 'Stopping', 'Needs review', 'Awaiting approval', 'Stopped', 'Retrying'].includes(status)) return 'gold'
 if (live || status === 'Succeeded') return 'green'
 return 'muted'
}

// ---------------------------------------------------------------------------------------------
// Rows

type Searchable = {key: string; group: string; search: string}
/** Where a run is and what happens next, in shared wording. Unknown parts are '' (or null for the start of the open stage). */
export type RowOutlook = {stage: string; stageStart: number | null; queue: string; blocking: string; estimate: string; next: string}
/** How the run's effort was chosen. mismatch marks a wanted effort that was not the one used. */
export type RowRoute = {label: string; detail: string; mismatch: boolean}
export type RunRow = Searchable & {
 kind: 'run'
 id: string
 taskId: string
 title: string
 profile: string
 role: string
 model: string
 /** What the provider reported about the requested model, or null when it adds nothing to the model name. */
 evidence: {kind: string; text: string} | null
 effort: string
 phase: string
 status: string
 live: boolean
 start: number | null
 end: number | null
 failure: {kind: string; summary: string} | null
 outlook: RowOutlook | null
 route: RowRoute | null
}
export type TraceRow = Searchable & {
 kind: 'trace'
 seq: number | null
 time: number | null
 type: string
 title: string
 msg: string
 taskId: string
}
/** Routing the former role shelf showed in its tooltip: the profile's own override, else the team default. */
export type AgentRoute = {model: string; effort: string; source: 'override' | 'team' | 'mixed'}
export type AgentRow = Searchable & {
 kind: 'agent'
 name: string
 role: string
 load: number
 assigned: number
 currentTaskId: string
 currentTitle: string
 route: AgentRoute
}
export type TaskChoice = {id: string; title: string}

const words = (...parts: (string | undefined)[]) => parts.filter(Boolean).join(' ').toLowerCase()
/**
 * Stable row keys: each row's own identity (run id, event seq, profile name), never its position, so
 * new runs, new events and paging do not remount existing rows. A repeated identity gets a count.
 */
function keyer() {
 const seen = new Map<string, number>()
 return (identity: string) => {
  const count = seen.get(identity) ?? 0
  seen.set(identity, count + 1)
  return count ? identity + '#' + count : identity
 }
}
const taskIds = (board: any) => new Set((records(board?.tasks) || []).map(t => str(t.id)).filter(Boolean))
const taskTitle = (board: any, id: string) => (records(board?.tasks) || []).find(t => t.id === id)?.title
// Review.tsx:13 `titleOf`.
const runTitle = (board: any, r: any) => scrub(taskTitle(board, r.task) || (r.role === 'Coordinator' ? 'Project plan' : r.profile || r.role), 200)

// estimate.ts labels a run that nothing blocks with its stage. Asking it for each stage keeps one shared table of stage names.
const stageLabel = (run: object) => runOutlook({runs: [{...run, id: 'stage'}]}, 'stage', 0)?.blockingLabel ?? ''
const STAGE_LABELS = new Map<OutlookStage, string>([
 ...STAGES.map(stage => [stage, stageLabel({live: true, timings: {spans: [{stage, start: 0, attempt: 1}]}})] as const),
 ['blocked', stageLabel({live: false})] as const
])
function rowOutlook(board: any, r: any, now: number): RowOutlook | null {
 const out = tracked(r) ? runOutlook(board, r.id, now) : null
 if (!out) return null
 const timings = r.live ? readTimings(r.timings) : null
 return {
  stage: scrub(STAGE_LABELS.get(out.stage), 60),
  stageStart: timings ? (currentStage(timings)?.start ?? null) : null,
  queue: out.queuePosition != null && out.queueOf != null ? scrub(out.queuePosition + ' of ' + out.queueOf, 40) : '',
  blocking: out.blocking === 'none' ? '' : scrub(out.blockingLabel, 60),
  estimate: out.remaining ? scrub(formatOutlook(out).estimate, 60) : '',
  next: scrub(out.next, 120)
 }
}
function rowRoute(r: any): RowRoute | null {
 const route = readRoute(r.route)
 if (!route) return null
 const {label, detail} = describeRoute(route)
 return {label: scrub(label, 80), detail: scrub(detail, 300), mismatch: !!route.mismatch}
}
/** The known parts of an outlook as one line: stage and its elapsed time, queue position, blocking reason, estimate, next action. */
export function outlookText(outlook: RowOutlook, now: number) {
 const stage = outlook.stage && outlook.stageStart ? outlook.stage + ' ' + elapsedLabel(outlook.stageStart, null, now) : outlook.stage
 // The queue stage and the integration-queue wait share one label, which is said once.
 const blocking = outlook.blocking === outlook.stage ? '' : outlook.blocking
 return [stage, outlook.queue, blocking, outlook.estimate, outlook.next].filter(Boolean).join(' · ')
}

/** Live runs first, then recent runs in board order (newest first). */
export function buildRunRows(board: any, now = Date.now()): RunRow[] {
 const runs = records(board?.runs) || []
 const ids = taskIds(board)
 const issues = attentionRuns(board)
 const flagged = new Set(issues)
 // Live runs and each task's newest attention run show an outlook and a route. Runs are stored newest first.
 const newest = new Map<string, any>()
 for (const r of issues) if (str(r.task) && !newest.has(r.task)) newest.set(r.task, r)
 const key = keyer()
 const rows = runs.map((r, index): RunRow => {
  const live = !!r.live
  const pending = pendingApprovals(r)
  // Same status wording as ActiveRuns.tsx:28-30.
  const status = scrub(live && r.stop ? 'Stopping' : pending ? 'Permission requested' : r.status, 60) || 'Unknown'
  const phase = scrub(r.phase, 80)
  const f = r.failure && typeof r.failure === 'object' ? r.failure : null
  const failure = f && (str(f.kind) || str(f.summary)) ? {kind: scrub(f.kind, 40) || 'Failure', summary: scrub(f.summary, 400)} : null
  const profile = scrub(workerOf(r), 80)
  const role = scrub(r.role, 40)
  const model = scrub(r.model, 80),
   effort = scrub(r.effort, 24)
  const reported = modelEvidence(r)
  const evidence = reported.text ? {kind: reported.kind, text: scrub(reported.text)} : null
  const title = runTitle(board, r)
  const group = live ? 'Live' : flagged.has(r) || failure ? 'Needs attention' : 'Recent'
  const current = live || newest.get(r.task) === r
  const outlook = current ? rowOutlook(board, r, now) : null
  const route = current ? rowRoute(r) : null
  const own = scrub(r.id, 80)
  const id = own || 'run-' + index
  return {
   kind: 'run',
   // A run without an id is identified by its start time, task and profile instead of its position.
   key: key('run:' + (own || '~' + (num(r.time) ?? '') + ':' + scrub(r.task, 80) + ':' + profile)),
   id,
   taskId: ids.has(str(r.task)) ? str(r.task) : '',
   title,
   profile,
   role,
   model,
   evidence,
   effort,
   phase: phase !== status ? phase : '',
   status,
   live,
   start: num(r.time),
   end: live ? null : num(r.finished),
   failure,
   outlook,
   route,
   group,
   search: words(
    title,
    profile,
    role,
    model,
    evidence?.text,
    effort,
    status,
    phase,
    failure?.kind,
    failure?.summary,
    outlook?.stage,
    outlook?.blocking,
    route?.label
   )
  }
 })
 return rows
  .map((row, i) => [row, i] as const)
  .sort((a, b) => Number(b[0].live) - Number(a[0].live) || a[1] - b[1])
  .map(([row]) => row)
}

const typeLabel = (type: string) => (type ? type.charAt(0).toUpperCase() + type.slice(1) : 'Info')
/** Board events newest first, with the same feed window as main.tsx:548 (feedSince, known tasks). */
export function buildTraceRows(board: any): TraceRow[] {
 const events = records(board?.events) || []
 const ids = taskIds(board)
 const runTask = new Map((records(board?.runs) || []).map(r => [str(r.id), str(r.task)]))
 const since = num(board?.feedSince) || 0
 const key = keyer()
 return events
  .map((ev, index) => ({ev, index}))
  .filter(({ev}) => (num(ev.time) ?? 0) >= since && (!ev.task || ids.has(str(ev.task))))
  .sort((a, b) => (num(b.ev.time) ?? 0) - (num(a.ev.time) ?? 0) || (num(b.ev.seq) ?? 0) - (num(a.ev.seq) ?? 0) || a.index - b.index)
  .map(({ev}): TraceRow => {
   const task = str(ev.task) || runTask.get(str(ev.run)) || ''
   const type = scrub(ev.type, 24).toLowerCase()
   const title = scrub(ev.title, 160)
   const msg = scrub(ev.msg, 400)
   const seq = num(ev.seq)
   const time = num(ev.time)
   return {
    kind: 'trace',
    // An event without a seq is identified by its own time, type, title and message instead of its position.
    key: key('ev:' + (seq ?? '~' + (time ?? '') + ':' + type + ':' + title + ':' + msg)),
    seq,
    time,
    type,
    title,
    msg,
    taskId: ids.has(task) ? task : '',
    group: typeLabel(type),
    search: words(title, msg, type)
   }
  })
}

/** Worker profiles exactly as the map shelf lists them (main.tsx:36): every role except Coordinator. */
export function boardProfiles(board: any): any[] | null {
 const team = board?.team && typeof board.team === 'object' ? board.team : null
 const list = records(team?.profiles) ?? records(board?.profiles)
 return list ? list.filter(p => p.role !== 'Coordinator' && str(p.name).trim()) : null
}

export function buildAgentRows(board: any): AgentRow[] {
 const profiles = boardProfiles(board) || []
 const runs = records(board?.runs) || []
 const tasks = records(board?.tasks) || []
 const team = board?.team && typeof board.team === 'object' ? board.team : null
 const mixed = !!team?.coordinator && typeof team.coordinator === 'object' && team.coordinator.mixed === true
 const key = keyer()
 return profiles.map((p): AgentRow => {
  const name = str(p.name).trim()
  const live = runs.filter(r => r.live && (r.profile || r.role) === name)
  const current = live.find(r => tasks.some(t => t.id === r.task))
  const assigned = tasks.filter(t => executable(t) && !t.archivedAt && t.status !== 'Succeeded' && t.profile === name).length
  const role = scrub(p.role, 40)
  const label = scrub(name, 80)
  const group = live.length ? 'Busy' : 'Idle'
  // Same choice as the former shelf: `profile.model ? override : team default (or Mixed)`.
  const route: AgentRoute = str(p.model)
   ? {model: scrub(p.model, 80), effort: scrub(p.effort, 24), source: 'override'}
   : {model: scrub(team?.model, 80), effort: scrub(team?.effort, 24), source: mixed ? 'mixed' : 'team'}
  return {
   kind: 'agent',
   key: key('agent:' + label),
   name: label,
   role,
   load: live.length,
   assigned,
   currentTaskId: current ? str(current.task) : '',
   currentTitle: current ? scrub(taskTitle(board, current.task), 200) : '',
   route,
   group,
   search: words(label, role, group)
  }
 })
}

export type QuickAction = {mode: 'new' | 'assign'; taskId: string; taskTitle: string; label: string}
/**
 * What a click or Enter/Space on a role in the Agents tab does, with the former shelf's rule:
 * no executable task on the board starts a new task for the role; otherwise the role is assigned
 * to the selected executable task, or the Assign agent dialog asks for the task ('' id).
 */
export function quickAction(board: any, selected: string | null | undefined, name: string): QuickAction {
 const tasks = records(board?.tasks) || []
 if (!tasks.some(executable)) return {mode: 'new', taskId: '', taskTitle: '', label: 'New task for ' + name}
 const chosen = selected ? tasks.find(t => t.id === selected && executable(t)) : null
 if (!chosen) return {mode: 'assign', taskId: '', taskTitle: '', label: 'Assign ' + name + ' to a task'}
 const taskTitle = scrub(chosen.title, 200) || 'Untitled task'
 return {mode: 'assign', taskId: str(chosen.id), taskTitle, label: 'Assign ' + name + ' to ' + taskTitle}
}

// mapGraph.ts:15 `executable`: plain tasks are the only nodes an agent profile can be dropped on.
export const executable = (t: any) => !!t && (!t.kind || t.kind === 'task')
/** Tasks the map would accept a profile drop on, minus archived tasks and tasks with a live run. */
export function eligibleTasks(board: any): TaskChoice[] {
 const runs = records(board?.runs) || []
 return (records(board?.tasks) || [])
  .filter(t => executable(t) && !t.archivedAt && str(t.id) && !runs.some(r => r.live && r.task === t.id))
  .map(t => ({id: str(t.id), title: scrub(t.title, 200) || 'Untitled task'}))
}

// ---------------------------------------------------------------------------------------------
// Search, status filter and windowing

export function statusOptions(rows: {group: string}[], current = ALL): string[] {
 const groups = [...new Set(rows.map(r => r.group))]
 if (current && current !== ALL && !groups.includes(current)) groups.push(current)
 return [ALL, ...groups]
}
export function filterRows<T extends Searchable>(rows: T[], query: string, status: string) {
 const terms = String(query || '')
  .toLowerCase()
  .split(/\s+/)
  .filter(Boolean)
 const shown = rows.filter(r => (!status || status === ALL || r.group === status) && terms.every(t => r.search.includes(t)))
 return {rows: shown, hidden: rows.length - shown.length}
}
/** At most `cap` rows are rendered. `start` moves in whole pages toward older rows. */
export function windowRows<T>(rows: T[], start: number, cap = ROW_CAP) {
 const last = rows.length ? Math.floor((rows.length - 1) / cap) * cap : 0
 const from = Math.max(0, Math.min(last, Math.floor((Number(start) || 0) / cap) * cap))
 const visible = rows.slice(from, from + cap)
 return {rows: visible, start: from, newer: from, older: Math.max(0, rows.length - from - visible.length)}
}

// ---------------------------------------------------------------------------------------------
// Height

export function maxHeight(parent: number) {
 return Number.isFinite(parent) && parent > 0 ? Math.max(BAR_HEIGHT, Math.floor(parent * MAX_FRACTION)) : null
}
/** Clamped between the bar height and 70% of the positioned parent (when it is known). */
export function clampHeight(height: number, parent: number) {
 const value = Number.isFinite(height) ? height : DEFAULT_HEIGHT
 const max = maxHeight(parent)
 return Math.round(Math.max(BAR_HEIGHT, max == null ? value : Math.min(value, max)))
}
/** Keyboard resizing for the top-edge separator. Returns null for keys it does not handle. */
export function keyHeight(key: string, height: number, parent: number, large = false): number | null {
 const step = large ? KEY_STEP_LARGE : KEY_STEP
 const current = clampHeight(height, parent)
 switch (key) {
  case 'ArrowUp':
  case 'ArrowRight':
   return clampHeight(current + step, parent)
  case 'ArrowDown':
  case 'ArrowLeft':
   return clampHeight(current - step, parent)
  case 'PageUp':
   return clampHeight(current + KEY_STEP_LARGE, parent)
  case 'PageDown':
   return clampHeight(current - KEY_STEP_LARGE, parent)
  case 'Home':
   return BAR_HEIGHT
  case 'End':
   return maxHeight(parent) ?? current
  default:
   return null
 }
}

// ---------------------------------------------------------------------------------------------
// Persistence (per storageKey, with an in-memory fallback when storage is denied)

export type DrawerState = {open: boolean; height: number; tab: Tab; filters: Record<Tab, string>}
export type StorageLike = {getItem(key: string): string | null; setItem(key: string, value: string): void}
export const defaultState = (): DrawerState => ({open: false, height: DEFAULT_HEIGHT, tab: 'runs', filters: {runs: ALL, trace: ALL, agents: ALL}})

export function normalizeState(raw: any): DrawerState {
 const base = defaultState()
 if (!raw || typeof raw !== 'object') return base
 const filters = {...base.filters}
 if (raw.filters && typeof raw.filters === 'object')
  for (const tab of TABS) if (typeof raw.filters[tab] === 'string' && raw.filters[tab].length <= 60) filters[tab] = raw.filters[tab]
 return {
  open: raw.open === true,
  height: Number.isFinite(raw.height) ? Math.max(BAR_HEIGHT, Math.round(raw.height)) : base.height,
  tab: TABS.includes(raw.tab) ? raw.tab : base.tab,
  filters
 }
}

const memory = new Map<string, string>()
/** Browser storage when available. Access itself can throw when third-party storage is blocked. */
export function safeStorage(): StorageLike | null {
 try {
  return (globalThis as any).localStorage ?? null
 } catch {
  return null
 }
}
export function loadState(storage: StorageLike | null | undefined, key: string): DrawerState {
 let raw: string | null = null
 try {
  raw = storage ? storage.getItem(key) : null
 } catch {
  raw = null
 }
 if (raw == null) raw = memory.get(key) ?? null
 try {
  return normalizeState(raw ? JSON.parse(raw) : null)
 } catch {
  return defaultState()
 }
}
/** Returns true when the state reached the given storage; it is always kept in memory. */
export function saveState(storage: StorageLike | null | undefined, key: string, state: DrawerState): boolean {
 const text = JSON.stringify(normalizeState(state))
 memory.set(key, text)
 if (!storage) return false
 try {
  storage.setItem(key, text)
  return true
 } catch {
  return false
 }
}
