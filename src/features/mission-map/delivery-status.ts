// Pure board-level delivery status for Mission Control: what is integrating, the remaining estimate and why new work is held.
// Reads the board as unknown data, never throws and never mutates. Texts are built from counts, durations and fixed words only,
// never from task titles, paths or run output.

import {boardOutlook, formatRange} from '../../shared/estimate.ts'
import type {BoardOutlook, Role, WaitReason} from '../../shared/estimate.ts'
import {readTimings, readWait} from '../../shared/delivery.ts'

export type Part = {key: 'integration' | 'estimate' | 'hold' | 'paused'; text: string; title: string; tone: 'muted' | 'gold' | 'green'}
export type DeliveryStatus = {parts: Part[]; label: string}

type Step = 'queue' | 'test' | 'review' | 'publish'
type RunView = {
 id: string
 task: unknown
 // The run as the board carries it.
 source: unknown
 // The run carries timings or a wait record. Older engines write neither.
 tracked: boolean
 step: Step | null
 // The role whose history this finished run belongs to.
 sample: Role | null
}

// The estimator reads at most this many runs, and this many finished runs per role.
const MAX_RUNS = 5000
const MAX_SAMPLES = 200
const MAX_PART = 48
const ROLES: readonly Role[] = ['Builder', 'Reviewer', 'Researcher']
const WAITING: readonly WaitReason[] = ['integration-queue', 'review-slot', 'stale-base', 'batch-split']
// The short words keep the line within MAX_PART when every step has runs.
const STEPS: readonly {step: Step; word: string; short: string}[] = [
 {step: 'queue', word: 'waiting', short: 'waiting'},
 {step: 'test', word: 'testing', short: 'testing'},
 {step: 'review', word: 'in review', short: 'review'},
 {step: 'publish', word: 'publishing', short: 'publish'}
]

function isRecord(value: unknown): value is Record<string, unknown> {
 return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function readRun(value: unknown): RunView | null {
 try {
  if (!isRecord(value)) return null
  const {id, task, role, status, live, finished, parentRun, conversationTurn} = value
  if (typeof id !== 'string' || !id) return null
  const wait = readWait(value.wait)
  const last = readTimings(value.timings)?.spans.at(-1)
  const main = !parentRun && conversationTurn !== true
  // Verification runs test the project but never integrate.
  const integrates = main && live === true && typeof task === 'string' && task !== '' && role !== 'Verification'
  const open = last && last.end === undefined ? last.stage : null
  const step = wait && WAITING.includes(wait.reason) ? 'queue' : (STEPS.find(item => item.step === open)?.step ?? null)
  const measured = main && live !== true && status === 'Succeeded' && typeof finished === 'number' && Number.isFinite(finished) && last !== undefined
  return {
   id,
   task,
   source: value,
   tracked: wait !== null || last !== undefined,
   step: integrates ? step : null,
   sample: measured ? (ROLES.find(item => item === role) ?? null) : null
  }
 } catch {
  return null
 }
}

function readRuns(board: unknown): RunView[] {
 try {
  const list = isRecord(board) ? board.runs : undefined
  if (!Array.isArray(list)) return []
  const runs = new Map<string, RunView>()
  for (const item of list.slice(0, MAX_RUNS)) {
   const run = readRun(item)
   if (run && !runs.has(run.id)) runs.set(run.id, run)
  }
  return [...runs.values()]
 } catch {
  return []
 }
}

function backpressured(board: unknown): boolean {
 try {
  return isRecord(board) && isRecord(board.hold) && board.hold.reason === 'backpressure'
 } catch {
  return false
 }
}

function integrationPart(runs: readonly RunView[]): Part | null {
 const counts = STEPS.map(item => ({...item, count: runs.filter(run => run.step === item.step).length})).filter(item => item.count > 0)
 if (!counts.length) return null
 const words = counts.map(item => `${item.count} ${item.word}`)
 const full = words.join(' · ')
 const text = full.length > MAX_PART ? counts.map(item => `${item.count} ${item.short}`).join(' · ') : full
 return {key: 'integration', text, title: `Runs being integrated: ${words.join(', ')}`, tone: 'muted'}
}

function field(value: unknown, key: string): unknown {
 try {
  return isRecord(value) ? value[key] : undefined
 } catch {
  return undefined
 }
}

// The roles whose history the board's range draws on. The estimator gives no range when a role in the remaining work has no history,
// so a role is in use exactly when the range disappears without that role's samples. Call it only for a board that has a range.
function rolesInUse(board: unknown, runs: readonly RunView[], now: number): readonly Role[] {
 const known = ROLES.filter(role => runs.some(run => run.sample === role))
 if (known.length < 2) return known
 // Only these fields decide which work remains. A board with a range is neither paused nor out of tokens.
 const work = {tasks: field(board, 'tasks'), team: field(board, 'team'), auto: field(board, 'auto')}
 return known.filter(role => {
  // The run itself stays, without its timings, because it can still tell the role of its task.
  const rest = runs.map(run => (run.sample === role ? {id: run.id, task: run.task, role, status: 'Succeeded'} : run.source))
  return boardOutlook({...work, runs: rest}, now).remaining === null
 })
}

// The finished runs of the given roles, split by role when more than one of them has history.
function historyText(runs: readonly RunView[], roles: readonly Role[]): string {
 const counts = roles.map(role => ({role, count: Math.min(MAX_SAMPLES, runs.filter(run => run.sample === role).length)})).filter(item => item.count > 0)
 const total = counts.reduce((sum, item) => sum + item.count, 0)
 const split = counts.length > 1 ? ` (${counts.map(item => `${item.count} ${item.role}`).join(', ')})` : ''
 return `${total} finished ${total === 1 ? 'run' : 'runs'}${split}`
}

function estimatePart(board: unknown, outlook: BoardOutlook, runs: readonly RunView[], now: number): Part | null {
 if (outlook.remaining) {
  const rough = outlook.confidence === 'sparse'
  const range = formatRange(outlook.remaining.lowMs, outlook.remaining.highMs)
  const title = `Based on ${historyText(runs, rolesInUse(board, runs, now))}`
  return {key: 'estimate', text: `Est. ${range} left${rough ? ' (rough)' : ''}`, title, tone: rough ? 'muted' : 'green'}
 }
 if (outlook.running + outlook.waitingToIntegrate === 0) return null
 return {key: 'estimate', text: 'No estimate yet', title: `History so far: ${historyText(runs, ROLES)}`, tone: 'muted'}
}

/** The board's delivery status, or null while nothing runs or is queued and on boards without delivery data. */
export function deliveryStatus(board: unknown, now: number): DeliveryStatus | null {
 const runs = readRuns(board)
 if (!runs.some(run => run.tracked)) return null
 const outlook = boardOutlook(board, now)
 if (outlook.running + outlook.waitingToIntegrate + outlook.queued === 0) return null
 const parts: Part[] = []
 const integration = integrationPart(runs)
 if (integration) parts.push(integration)
 // A paused queue takes the estimate's place, so narrow screens, which show two parts, keep it visible.
 const estimate = outlook.paused ? null : estimatePart(board, outlook, runs, now)
 if (outlook.paused) parts.push({key: 'paused', text: 'Queue paused', title: 'Resume the queue to start more work', tone: 'gold'})
 if (estimate) parts.push(estimate)
 if (backpressured(board)) {
  parts.push({
   key: 'hold',
   text: 'New starts slowed · integration is behind',
   title: 'New builders start when the integration queue drains',
   tone: 'gold'
  })
 }
 return parts.length ? {parts, label: parts.map(part => part.text).join('. ')} : null
}
