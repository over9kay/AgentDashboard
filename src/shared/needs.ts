// What needs the owner right now, in the order in which it is asked. The engine works it out for This PC and for Remote,
// because Remote does not get every field it depends on. Pure, with no browser or Node APIs.
import {OWNER_STOPS} from '../../engine/coordinator/failure-class.ts'
import {runnable, taskLine, type LineBoard, type LineRun, type LineTask} from './task-line.ts'

/** A question of the coordinator, as the card shows it: one short sentence, what it is about, and what the owner has to know first. */
export type Card = {title: string; items: string[]; note: string}
type Deed = {do: string; tasks: readonly string[]}
export type NeedMessage = {who?: string; time?: number; offer?: {deeds: readonly Deed[]; asked: string; card?: Card}}
export type NeedRun = LineRun & {
 id: string
 status?: string
 stop?: string
 dismissed?: boolean
 candidate?: string
 undoes?: string
}
// Only whether several models work on a task counts here, so the attempts can have any shape.
export type NeedTask = Omit<LineTask, 'contest'> & {archivedAt?: number; contest?: {attempts?: readonly unknown[]}}
export type NeedBoard = Pick<LineBoard, 'auto' | 'paused'> & {
 tasks: readonly NeedTask[]
 runs: readonly NeedRun[]
 chat: readonly NeedMessage[]
 mode?: string
 check?: string
 budget?: number
 used?: number
 pausedBy?: string
 cloudAlert?: string
 browser?: {state: string}
 verification?: {status?: string}
}

type About = {task: string; title: string}
/** What only the full view can settle. */
export type Elsewhere = 'limit' | 'test' | 'browser' | 'website' | 'backup'
/** A key names one open point for as long as nothing about it has changed. `about` holds the tasks it speaks for. */
export type Need = {key: string; about: string[]} & (
 | ({kind: 'permission'; run: string; request: string; expiresAt: number} & About)
 | {kind: 'question'; time: number; card: Card; asked: string}
 | ({kind: 'finished'; run: string; candidate: string; undoes?: string} & About)
 | ({kind: 'attempts'} & About)
 | ({kind: 'stuck'; run: string; why: string} & About)
 | {kind: 'paused'; waiting: number}
 | {kind: 'elsewhere'; what: Elsewhere; text: string}
)

/** What an agent reads when the owner lets it try once more. The engine adds what the failed test said. */
export const TRY_AGAIN = 'The owner asked you to try this again. Find out what went wrong, finish the assignment, verify it and report results.'
export const STUCK: readonly string[] = Object.freeze(['Failed', 'Blocked', 'Stopped', 'Interrupted', 'Needs review'])
/** A question is over after a day. */
export const OPEN_FOR = 86400000

/** The question without its last line, for one that was asked before there were cards. */
const plainCard = (asked: string): Card => {
 const [title, ...rest] = asked.replace(/\s*Just say yes or no\.$/, '').split('\n')
 const items = rest.filter(line => line.startsWith('- ')).map(line => line.slice(2))
 return {title, items, note: rest.filter(line => line.trim() && !line.startsWith('- ')).join(' ')}
}

function question({tasks, chat}: NeedBoard, now: number): (Need & {kind: 'question'}) | undefined {
 const last = chat.at(-1)
 const time = last?.time ?? 0
 if (last?.who !== 'Coordinator' || !last.offer || now - time >= OPEN_FOR) return
 const {deeds, asked, card} = last.offer
 // Saved messages are read as they are. One that is damaged must not take the whole page with it.
 if (!Array.isArray(deeds) || typeof asked !== 'string') return
 const status = new Map(tasks.map(t => [t.id, t.status]))
 const some = (deed: Deed, fits: (status: string) => boolean) => deed.tasks.some(id => fits(status.get(id) ?? ''))
 // The owner can have started or repaired the same work with a button in the meantime.
 const open = deeds.filter(deed => (deed.do === 'start' ? some(deed, s => s === 'Planned') : deed.do === 'retry' ? some(deed, s => STUCK.includes(s)) : true))
 if (!open.length) return
 return {kind: 'question', key: 'question:' + time, about: open.flatMap(deed => [...deed.tasks]), time, card: card ?? plainCard(asked), asked}
}

const isRequest = (value: unknown): value is {id: string; expiresAt?: unknown} =>
 typeof value === 'object' && value !== null && 'id' in value && typeof value.id === 'string'

/** Stands for the work at a step: its newest own run, or the newest attempt while several models try it. */
const runOf = (t: NeedTask, runs: readonly NeedRun[]) => runs.find(r => r.task === t.id && (t.contest?.attempts ? r.contest : r.main))

export function needs(b: NeedBoard, now: number): Need[] {
 const {tasks, runs} = b
 const titles = new Map(tasks.map(t => [t.id, t.title]))
 const permissions = runs.flatMap(r =>
  (r.approvals ?? []).filter(isRequest).map((request): Need & {kind: 'permission'} => {
   const task = r.task ?? ''
   const expiresAt = Number(request.expiresAt) || 0
   const key = ['permission', r.id, request.id, expiresAt].join(':')
   return {kind: 'permission', key, about: task ? [task] : [], task, title: titles.get(task) ?? '', run: r.id, request: request.id, expiresAt}
  })
 )
 const asked = question(b, now)
 const finished: Need[] = []
 const attempts: Need[] = []
 const stuck: Need[] = []
 for (const t of tasks) {
  const run = runOf(t, runs)
  const about = {about: [t.id], task: t.id, title: t.title}
  // The owner knows what they stopped themselves, so it does not need them.
  if (!runnable(t) || run?.dismissed || (t.status === 'Stopped' && OWNER_STOPS.includes(run?.stop ?? ''))) continue
  if (t.contest?.attempts) {
   if (t.status === 'Awaiting approval' || STUCK.includes(t.status)) attempts.push({kind: 'attempts', key: 'attempts:' + t.id + ':' + t.status, ...about})
  } else if (t.status === 'Awaiting approval' && run) {
   const candidate = run.candidate ?? ''
   finished.push({kind: 'finished', key: ['finished', run.id, candidate].join(':'), ...about, run: run.id, candidate, ...(run.undoes && {undoes: run.undoes})})
  } else if (STUCK.includes(t.status) && !asked?.about.includes(t.id))
   stuck.push({
    kind: 'stuck',
    key: ['stuck', t.id, run?.id ?? '', run?.finished ?? ''].join(':'),
    ...about,
    run: run?.id ?? '',
    why: taskLine({id: t.id, title: t.title, status: t.status}, {tasks: [], runs, auto: b.auto}, now).text
   })
 }
 const limit = !!b.budget && (b.used ?? 0) >= b.budget
 const waiting = b.auto.length
 const paused = b.paused && !limit && waiting && (b.pausedBy === 'restart' || b.pausedBy === 'scheduler')
 const elsewhere = (what: Elsewhere, holds: unknown, text = ''): Need[] =>
  holds ? [{kind: 'elsewhere', key: 'elsewhere:' + what + (text && ':' + text), about: [], what, text}] : []
 const looking = ['scanning', 'checking'].includes(b.verification?.status ?? '')
 return [
  ...permissions.sort((x, y) => (x.expiresAt || Infinity) - (y.expiresAt || Infinity)),
  ...(asked ? [asked] : []),
  ...finished,
  ...attempts,
  ...stuck,
  ...(paused ? [{kind: 'paused' as const, key: 'paused:' + b.pausedBy, about: [], waiting}] : []),
  ...elsewhere('limit', limit),
  ...elsewhere('test', b.mode === 'verified' && !b.check?.trim() && !looking),
  ...elsewhere('browser', b.browser?.state === 'suggested'),
  ...elsewhere('website', b.cloudAlert, b.cloudAlert)
 ]
}
