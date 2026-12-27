// One short plain sentence about each task: what happens right now, what it waits for or why it needs the owner.
// It reads only what This PC and Remote both have. Pure, with no browser or Node APIs.
import {contestText, notPicked, type ShownContest} from './contest.ts'
import {PHASES, stageOfPhase} from './delivery.ts'

export type LineTask = {
 id: string
 title: string
 status: string
 kind?: string
 depends?: string[]
 retryAt?: number | null
 contest?: ShownContest
}
export type LineRun = {
 task?: string
 main?: boolean
 live?: boolean
 phase?: string
 contest?: string
 time?: number
 finished?: number | null
 checkStatus?: string
 reviewStatus?: string
 approvals?: readonly unknown[]
 approvalCount?: number
 workingFiles?: readonly string[]
 fileStats?: readonly unknown[]
 failure?: {kind?: string}
 stop?: string
}
export type LineBoard = {tasks: readonly LineTask[]; runs: readonly LineRun[]; auto: readonly string[]; paused?: boolean}
/** owner: waits for the owner. trouble: something went wrong. The time is how long it runs, or how long ago it ended. */
export type TaskLine = {text: string; tone: 'calm' | 'work' | 'owner' | 'trouble' | 'done'; time: string}

const SMALL = ['no', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten']
/** A small number as a word, as people say it. */
export const words = (n: number): string => SMALL[n] ?? String(n)
const plural = (n: number, one: string) => n + ' ' + one + (n === 1 ? '' : 's')

/** A length of time in the fewest words. */
export function span(ms: number): string {
 const minutes = Math.floor(ms / 60000)
 if (!(minutes >= 1)) return 'just now'
 if (minutes < 60) return minutes + ' min'
 const hours = Math.floor(minutes / 60)
 return hours < 48 ? plural(hours, 'hour') : plural(Math.floor(hours / 24), 'day')
}
const ago = (time: number | null | undefined, now: number) => {
 if (!time) return ''
 const text = span(now - time)
 return text === 'just now' ? text : text + ' ago'
}

function blockers(task: LineTask, {tasks}: LineBoard): string {
 const open = tasks.filter(t => task.depends?.includes(t.id) && t.status !== 'Succeeded').map(t => t.title)
 if (!open.length) return ''
 return 'Waiting for ' + open[0] + (open.length > 1 ? ' and ' + (open.length - 1) + ' more' : '')
}

const PHASE_LINES = new Map<string, string>([
 ['Planning', 'Making a plan'],
 ['Inspecting', 'Reading the project'],
 [PHASES.queued, 'Done. Waiting for its turn to be added'],
 [PHASES.reviewSlot, 'Waiting for a second agent to check the work'],
 [PHASES.rebuilding, 'Being fitted to the newest version'],
 [PHASES.splitting, 'Being tested again on its own'],
 [PHASES.staging, 'Being put together for the test'],
 [PHASES.reconciling, 'Finding out where it stopped']
])
const STAGE_LINES = {
 install: 'Getting ready',
 queue: 'Waiting for its turn',
 test: 'Being tested',
 pictures: 'Taking pictures of the pages',
 review: 'A second agent checks the work',
 publish: 'Being added to the project'
}

function working(run: LineRun | undefined): string {
 if (run?.stop) return 'Being stopped'
 const phase = run?.phase || ''
 const known = PHASE_LINES.get(phase)
 if (known) return known
 if (phase === 'Starting' || phase === 'Creating worktree') return 'Getting ready'
 const stage = stageOfPhase(phase)
 if (stage && stage !== 'active') return STAGE_LINES[stage]
 const files = run?.fileStats?.length || run?.workingFiles?.length || 0
 return 'Working on it' + (files ? ', ' + plural(files, 'file') + ' changed so far' : '')
}

const FAILURES = new Map([
 ['provider', 'Stopped by a problem with the AI service'],
 ['stall', 'Stopped, because nothing happened for a while'],
 ['permission', 'Stopped, because something was not allowed']
])
const TROUBLE = new Map([
 ['Needs review', 'Needs a look from you'],
 ['Blocked', 'Got stuck and needs your help'],
 ['Stopped', 'Was stopped'],
 ['Interrupted', 'Was interrupted']
])
function trouble(status: string, run: LineRun | undefined): string {
 if (status === 'Needs review') {
  if (run?.checkStatus === 'failed') return 'Did not pass its test'
  if (run?.reviewStatus === 'timeout') return 'The check by a second agent did not finish'
  if (run?.reviewStatus === 'failed' || run?.reviewStatus === 'blocked') return 'The second agent found a problem'
 }
 return FAILURES.get(run?.failure?.kind || '') || TROUBLE.get(status) || 'Did not work out'
}

const KINDS = new Map([
 ['note', 'Note'],
 ['group', 'Group'],
 ['milestone', 'Milestone'],
 ['decision', 'Decision']
])

/** Whether agents or a test can work on it. Notes, groups, milestones and decisions only describe the plan. */
export const runnable = (t: {kind?: string; archivedAt?: number}) => !t.archivedAt && ['', 'task', 'verification'].includes(t.kind ?? '')

export function taskLine(task: LineTask, board: LineBoard, now: number): TaskLine {
 const {status} = task
 const kind = KINDS.get(task.kind || '')
 if (kind) return {text: kind, tone: 'calm', time: ''}
 const runs = board.runs.filter(r => r.task === task.id && !notPicked(r))
 const run = runs.find(r => r.main && r.live) || runs.find(r => r.live) || runs.find(r => r.main) || runs[0]
 if (status === 'Succeeded') return {text: 'Done', tone: 'done', time: ago(run?.finished, now)}
 if (status === 'Planned') {
  const waits = blockers(task, board) || contestText(task, board.paused)
  const queued = board.auto.includes(task.id)
  return {
   text: waits || (!queued ? 'Not started yet' : board.paused ? 'Waits until you resume the queue' : 'Starts as soon as an agent is free'),
   tone: 'calm',
   time: ''
  }
 }
 if (status === 'Running') {
  const time = run?.live && run.time ? span(now - run.time) : ''
  if (runs.some(r => r.live && (r.approvals?.length || r.approvalCount))) return {text: 'Asks for your permission', tone: 'owner', time}
  return {text: contestText(task, board.paused) || working(run?.live ? run : undefined), tone: 'work', time}
 }
 if (status === 'Retrying') {
  const left = (task.retryAt || 0) - now
  return {text: contestText(task, board.paused) || 'Tries again in ' + (left >= 60000 ? span(left) : 'a moment'), tone: 'work', time: ''}
 }
 const time = ago(run?.finished, now)
 const contest = contestText(task, board.paused)
 if (status === 'Awaiting approval') return {text: contest || 'Ready. Waiting for your okay', tone: 'owner', time}
 return {text: contest || trouble(status, run), tone: 'trouble', time}
}
