// What the owner may decide about a run on the website, and how its change reads there. The PC checks every decision
// again and has the last word. These rules only keep away controls that it would refuse.

import {writeOut, type RemoteApproval} from '../../../integrations/remote/remote-control.ts'
import type {RemoteRun} from '../../../integrations/remote/remote-evidence.ts'
import {attemptRows, contestOf, type ShownContest} from '../../shared/contest.ts'

// Limited to what the rules read. The board lists the newest run first.
export type BoardRun = {
 id: string
 task?: string
 parentRun?: string
 role?: string
 main?: boolean
 live?: boolean
 status: string
 mode?: string
 merge?: string
 contest?: string
}
type Board = {tasks: {id: string; status: string; contest?: ShownContest}[]; runs: BoardRun[]}
export type Decisions = {approve: boolean; decline: boolean; choose: boolean; retry: boolean; resume: boolean}

const WAITING = ['Awaiting approval', 'Needs review']
const ENDED = [...WAITING, 'Failed', 'Blocked', 'Interrupted', 'Stopped', 'Declined']

export function decisionsFor(run: BoardRun, {tasks, runs}: Board): Decisions {
 // The attempts of several models stand at one step. Each is worked on by itself, and the owner chooses between them.
 const contest = contestOf(tasks, run)
 const same = runs.filter(other => (contest ? other.contest === run.contest : other.task === run.task))
 const current = !run.live && !run.merge && !run.parentRun && same.find(other => contest || other.main)?.id === run.id && !same.some(other => other.live)
 const open = current && tasks.some(task => task.id === run.task)
 const waiting = open && run.role === 'Builder' && WAITING.includes(run.status)
 return {
  approve: waiting && !contest && run.mode === 'manual' && run.status === 'Awaiting approval',
  decline: waiting && !contest,
  choose: !!contest && attemptRows(contest, runs).some(row => row.run === run && row.ready),
  retry: waiting && run.status === 'Needs review',
  resume: open && run.role !== 'Coordinator' && run.role !== 'Verification' && ENDED.includes(run.status)
 }
}

type Checked = Pick<RemoteRun, 'checkStatus' | 'browserStatus' | 'reviewStatus' | 'selfChecks'>
export type Fact = {text: string; ok: boolean | null}
const OUTCOMES: Record<string, string> = {passed: 'passed', failed: 'failed', running: 'is running', blocked: 'is blocked', timeout: 'took too long'}
const lasted = (seconds: number) => (seconds < 60 ? '' : Math.floor(seconds / 60) + ' min ') + (seconds % 60) + ' s'

/** The checks that ran, in their order. Of those the worker ran itself only the last try of each one counts. */
export function checkFacts({checkStatus, browserStatus, reviewStatus, selfChecks}: Checked): Fact[] {
 const gates: [string, string][] = [
  ['Project check', checkStatus],
  ['Browser tests', browserStatus],
  ['Independent review', reviewStatus]
 ]
 const last = selfChecks.filter(check => !selfChecks.some(other => other.name === check.name && other.at > check.at))
 return [
  ...gates
   .filter(([, status]) => Object.hasOwn(OUTCOMES, status))
   .map(([name, status]) => ({text: name + ' ' + OUTCOMES[status], ok: status === 'running' ? null : status === 'passed'})),
  ...last.map(({name, ok, seconds}) => ({text: 'The worker ran ' + name + ', ' + (ok ? 'passed' : 'failed') + ' in ' + lasted(seconds), ok}))
 ]
}

const some = (files: string[]) => files.slice(0, 3).join(', ') + (files.length > 3 ? ' and others.' : '.')
/** Why the change that was read cannot be approved from here, or nothing when it can. */
export function approvalBlock({patch, truncated, hidden, unreadable}: {patch: string; truncated: boolean; hidden: string[]; unreadable: string[]}): string {
 if (hidden.length) return 'Nexus does not send files that look private: ' + some(hidden)
 if (unreadable.length) return 'Some files in it are not text, so Nexus cannot show here what is in them: ' + some(unreadable)
 if (truncated) return 'Nexus cannot show it here completely. It is too long, or Nexus could not read all of it.'
 return patch ? '' : 'There are no file changes to show here.'
}

const MAX_REPEATED = 300
/** The question before a yes to a worker's request. It repeats the command, because the cards can move under a finger. */
export function allowQuestion({patch, action, folder}: Pick<RemoteApproval, 'patch' | 'action' | 'folder'>): string {
 const more = action.length - MAX_REPEATED
 return [
  patch ? 'Let the worker make these file changes once?' : 'Let the worker run this command once?',
  action.slice(0, MAX_REPEATED) + (more > 0 ? ' … and ' + more + ' more characters' : ''),
  ...(folder ? ['Folder: ' + folder] : [])
 ].join('\n\n')
}

/** The time until a request ends. The PC decides when it is over, because the two clocks may differ. */
export function timeLeft(expiresAt: number, now: number): string {
 if (!expiresAt) return ''
 const seconds = Math.ceil((expiresAt - now) / 1000)
 if (seconds <= 0) return 'Time is up'
 const pad = (value: number) => String(value).padStart(2, '0')
 const hours = Math.floor(seconds / 3600)
 const minutes = Math.floor(seconds / 60) % 60
 return (hours ? hours + ':' + pad(minutes) : minutes) + ':' + pad(seconds % 60) + ' left'
}

// A whole emoji holds invisible characters that belong to it.
const EMOJI = /(\p{RGI_Emoji})/v
const plain = (text: string) =>
 text
  .split(EMOJI)
  .map((part, i) => (i % 2 ? part : writeOut(part)))
  .join('')

/**
 * How the lines of one file are shown. Characters that hide or turn text around are written out, so that a change
 * cannot look different here from what it does. The line ends of Windows count only where a file mixes them.
 */
export function readable(rows: {kind: string; text: string}[]): (text: string) => string {
 const lines = rows.filter((row, i) => ['plus', 'minus', 'context'].includes(row.kind) && !rows[i + 1]?.text.startsWith('\\'))
 const windows = lines.length > 0 && lines.every(row => row.text.endsWith('\r'))
 return text => plain(windows && text.endsWith('\r') ? text.slice(0, -1) : text)
}
