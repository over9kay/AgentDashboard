// Pure planning-status derivation for the coordinator status widget.
// No React, no DOM, no project imports. Every field is read from a value the
// board really carries (owner payload from store.ts:21 or the Studio Remote
// projection from remote-bridge.mjs:108-116). Nothing is estimated: a value
// that is not on the board is returned as null.

export type PlanningPhase = 'starting' | 'reading' | 'tool' | 'waiting-for-plan' | 'proposing' | 'unknown'
export type PlanningStatus = {
 runId: string
 model: string | null
 effort: string | null
 startedAt: number | null
 elapsedMs: number | null
 phase: PlanningPhase
 activity: string | null
 toolCount: number | null
}
export type AgentCounts = {preparing: number; working: number}

// Hard bounds on work per board update, independent of payload size.
// The host keeps at most 300 events (store.ts:56) and sends 100 (store.ts:21).
export const MAX_EVENTS = 400
export const MAX_RUNS = 400
export const MAX_ACTIVITY = 24

// finish() writes one of these to r.status and clears r.live (control.ts:133).
// 'Stopped' is the cancel outcome (control.ts:472); 'Interrupted' is the
// restart outcome also treated as terminal in node-activity.ts:135.
const TERMINAL = new Set(['Succeeded', 'Failed', 'Stopped', 'Interrupted', 'Blocked', 'Needs review'])

// Claude Code reports each tool call as an 'info' event "Claude Code · <name>"
// (claude.ts:146), and only tools from its fixed list can be reported
// (claude.ts:86-87, rejected otherwise at claude.ts:145). Anything else is ignored.
const CLAUDE_TOOL = /^Claude Code · (Read|Glob|Grep|Edit|Write)$/
const READ_TOOLS = new Set(['Read', 'Glob', 'Grep'])

const text = (value: unknown) => (typeof value === 'string' && value ? value : null)
const stamp = (value: unknown) => (typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : null)
const object = (value: unknown): value is Record<string, any> => !!value && typeof value === 'object' && !Array.isArray(value)

/**
 * The live planning run, or null. A planning run is created by start() with
 * conversationTurn set for Coordinator plans (control.ts:479,501). Deployment
 * and verification advice runs also use the Coordinator role (control.ts:59,221)
 * but are not planning turns, so they are excluded. occupy() sets live=true and
 * status 'Running' (control.ts:119); finish() sets live=false, finished and a
 * terminal status (control.ts:133). Remote keeps role, conversationTurn, live,
 * status and finished (remote-bridge.mjs:109-111).
 */
export function planningRun(board: any): any {
 const runs = Array.isArray(board?.runs) ? board.runs : null
 if (!runs) return null
 for (let i = 0, n = Math.min(runs.length, MAX_RUNS); i < n; i++) {
  const r = runs[i]
  if (!object(r)) continue
  if (r.live !== true || r.role !== 'Coordinator' || r.conversationTurn !== true) continue
  if (r.deploymentAdvice || r.verificationAdvice) continue
  if (stamp(r.finished)) continue
  if (typeof r.status === 'string' && TERMINAL.has(r.status)) continue
  return r
 }
 return null
}

type Signal = {phase: PlanningPhase; activity: string | null; tool: boolean}

/**
 * Classify one event of the planning run. Only the event type and fixed,
 * anchored message shapes are inspected; the message itself is never returned.
 * Event records are {time,title,msg,task,run,type,seq} (store.ts:52).
 */
function signalOf(e: Record<string, any>): Signal | null {
 const type = e.type
 // A command line is raw agent input (runtime.ts:208). Only its kind is shown.
 // Studio Remote forwards it as 'Command activity' (remote-bridge.mjs:42).
 if (type === 'command') return {phase: 'tool', activity: 'Command', tool: true}
 // A completed file change lists paths (runtime.ts:216). Only its kind is shown.
 if (type === 'file') return {phase: 'tool', activity: 'File change', tool: true}
 // An agent plan update (runtime.ts:218,235; control.ts:178).
 if (type === 'plan') return {phase: 'proposing', activity: null, tool: false}
 if (type === 'info' && typeof e.msg === 'string') {
  const name = CLAUDE_TOOL.exec(e.msg)?.[1]
  if (name) return {phase: READ_TOOLS.has(name) ? 'reading' : 'tool', activity: name, tool: true}
  // Web search events carry the query after the prefix (runtime.ts:220). Drop it.
  if (e.msg.startsWith('Search ')) return {phase: 'tool', activity: 'Web search', tool: true}
 }
 return null
}

/**
 * Coordinator planning status at `now`, or null when no planning run is active.
 * Tolerates undefined, malformed and Remote-redacted boards without throwing.
 */
export function planningStatus(board: any, now: number): PlanningStatus | null {
 let r: any
 try {
  r = planningRun(board)
 } catch {
  return null
 }
 if (!r) return null
 // record() copies the routed coordinator model and effort (control.ts:245-249);
 // Remote keeps them as recorded text (remote-bridge.mjs:112).
 const model = text(r.model),
  effort = text(r.effort)
 // occupy() stamps the start in r.time (control.ts:119); Remote keeps it (remote-bridge.mjs:111).
 const startedAt = stamp(r.time)
 const clock = typeof now === 'number' && Number.isFinite(now) ? now : null
 const elapsedMs = startedAt !== null && clock !== null ? Math.max(0, clock - startedAt) : null
 const runId = typeof r.id === 'string' ? r.id : ''
 // Events are newest first (store.ts:56). Only the newest MAX_EVENTS are read.
 const events = Array.isArray(board?.events) ? board.events : null
 let latest: Signal | null = null,
  toolCount: number | null = null
 if (events && runId) {
  toolCount = 0
  for (let i = 0, n = Math.min(events.length, MAX_EVENTS); i < n; i++) {
   const e = events[i]
   if (!object(e) || e.run !== runId) continue
   const s = signalOf(e)
   if (!s) continue
   if (!latest) latest = s
   if (s.tool) toolCount++
  }
 }
 // occupy() sets 'Starting' (control.ts:120) and ask() switches a Coordinator
 // to 'Planning' when the model turn begins (control.ts:193). Remote keeps both
 // names (remote-bridge.mjs:36,110).
 const runPhase = typeof r.phase === 'string' ? r.phase : ''
 let phase: PlanningPhase = 'unknown',
  activity: string | null = null
 if (runPhase === 'Starting') phase = 'starting'
 else if (latest) {
  phase = latest.phase
  activity = latest.activity
 }
 // The model turn is running and has reported no tool or plan event yet.
 else if (runPhase === 'Planning') phase = 'waiting-for-plan'
 return {
  runId,
  model,
  effort,
  startedAt,
  elapsedMs,
  phase,
  activity: activity ? activity.slice(0, MAX_ACTIVITY) : null,
  // Remote boards without an event list, or runs without an id, cannot be counted.
  toolCount
 }
}

// Worktree setup phases set on Builder runs (control.ts:400,409).
const PREPARING = new Set(['Creating worktree', 'Preparing worktree'])
// Model turn phases for workers (control.ts:193).
const WORKING = new Set(['Implementing', 'Inspecting'])

/**
 * Live worker runs preparing a worktree versus working on their assignment.
 * Coordinator turns are excluded. Returns null when live workers exist but the
 * board does not carry their phase, as on Remote boards other than the
 * selected one (remote-bridge.mjs:73).
 */
export function agentCounts(board: any): AgentCounts | null {
 const runs = Array.isArray(board?.runs) ? board.runs : null
 if (!runs) return null
 let preparing = 0,
  working = 0,
  live = 0,
  known = 0
 for (let i = 0, n = Math.min(runs.length, MAX_RUNS); i < n; i++) {
  const r = runs[i]
  if (!object(r) || r.live !== true || r.conversationTurn === true || r.role === 'Coordinator') continue
  live++
  if (typeof r.phase !== 'string' || !r.phase) continue
  known++
  if (PREPARING.has(r.phase)) preparing++
  else if (WORKING.has(r.phase)) working++
 }
 if (live && !known) return null
 return {preparing, working}
}

/** Elapsed time in the ActiveRuns.tsx:8 style, or an em dash when unknown. */
export function formatElapsed(ms: number | null | undefined) {
 if (typeof ms !== 'number' || !Number.isFinite(ms)) return '—'
 const seconds = Math.max(0, Math.floor(ms / 1000))
 const hours = Math.floor(seconds / 3600)
 const minutes = Math.floor(seconds / 60) % 60
 return (hours ? hours + 'h ' : '') + minutes + 'm ' + (seconds % 60) + 's'
}
