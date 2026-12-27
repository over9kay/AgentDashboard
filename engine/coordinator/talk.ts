// Talking to the project: what the owner can start, pause, stop or change with their own words in the chat.
//
// The coordinator is a model and reads files that others wrote, so it never decides. It can only suggest a deed. Nexus
// checks it against the board, says in its own words what would happen, and does it once the owner answers yes to exactly
// that question. A question is part of the chat message that asked it and counts only while that message is the last one.
// Every deed goes through the same rules as the buttons. Permission requests and approvals of changes are not among them.
import {setTimeout} from 'node:timers/promises'
import {classifyFailure} from './failure-class.ts'
import {foldAttempts} from './contest.ts'
import type {ControlBoard, ControlRun, ControlTask} from './control.ts'
import type {GuidanceReceipt} from './guidance.ts'
import {hold} from './outbox.ts'
import {runnable} from '../workspace/graph.ts'
import {spoken} from '../../src/shared/chat-request.ts'
import {startNote} from '../../src/shared/contest.ts'
import {type Card, TRY_AGAIN} from '../../src/shared/needs.ts'
import {taskLine, words, type LineBoard, type LineTask} from '../../src/shared/task-line.ts'

const DEEDS = ['start', 'retry', 'stop', 'pause', 'resume', 'done', 'remove', 'archive', 'tell'] as const
type Kind = (typeof DEEDS)[number]
/** tasks are ids on the board. text is the owner's own message for the agents, targets are the agents that get it. */
export type Deed = {do: Kind; tasks: string[]; order?: boolean; targets?: {run: string; attempt?: number}[]; text?: string}
/** asked is the question as the owner read it. A yes counts only while Nexus would still ask exactly that. */
export type Offer = {deeds: Deed[]; asked: string; card?: Card}
/** What the chat answers. Without one, the coordinator has to think about the message. */
export type Answer = {text: string; offer?: Offer; receipts?: GuidanceReceipt[]}

export type TalkPorts = {
 stop: (r: ControlRun, reason: string) => void
 stopAttempts: (b: ControlBoard, t: ControlTask) => void
 schedule: (b: ControlBoard, ids: string[], parallel: boolean) => void
 exhausted: (b: ControlBoard) => boolean
 blocked: (b: ControlBoard, t: ControlTask) => string
 /** Whether the project's own test runs right now. Nothing may start until it has ended. */
 testing: (b: ControlBoard) => boolean
 /** Whether the owner lets the website continue stopped work. */
 reviews: () => boolean
 resumable: (b: ControlBoard, r: ControlRun) => boolean
 archive: (b: ControlBoard) => number
 handle: (b: ControlBoard, op: 'done' | 'remove' | 'reset', id: string) => Promise<unknown>
 relay: (b: ControlBoard, text: string, targets: unknown) => Promise<{text: string; receipts: GuidanceReceipt[]}>
}

/** What the chat says when the coordinator could not answer. The run keeps the exact words. */
export function apology(stopped: string, error: string): string {
 if (stopped)
  return stopped === 'Stopped by operator'
   ? 'I stopped, as you asked.'
   : 'That took me too long, so I stopped. Please ask me again, maybe for a smaller part of it.'
 const failure = classifyFailure({now: 0, stallMs: 0, status: 'Failed', error})
 if (failure?.kind === 'provider') {
  if (/rate limit|overloaded/.test(failure.summary)) return 'The AI service has no room for me right now. Please try again in a while.'
  if (/authentication/.test(failure.summary)) return 'The AI service does not let me in. Please check on your PC that it is still signed in.'
  return 'The model I am set to use is not available. Please choose another one for me in the full view, under Settings.'
 }
 return 'Something went wrong, and I could not turn your message into an answer. Please say it once more, maybe in smaller parts.'
}

const TESTING = 'Your project is being tested right now, so nothing new can start. Please say it again in a few minutes.'
const DAY = 86400000
const MAX_DEEDS = 5
const MAX_LINES = 12
// Nobody reads a question and answers it faster than this.
const READING = 3000
const BEGINS: Kind[] = ['start', 'retry', 'resume']
const STUCK = ['Failed', 'Blocked', 'Stopped', 'Interrupted', 'Needs review']
const NEEDS = [...STUCK, 'Awaiting approval']

// The question for a card, around the tasks it is about.
const FRAMES: Partial<Record<Kind, readonly [string, string?]>> = {
 start: ['start'],
 retry: ['try', ' again'],
 stop: ['stop'],
 done: ['mark', ' as done'],
 remove: ['remove', ' from the board']
}

const errorMessage = (e: unknown) => (e instanceof Error ? e.message : String(e))
const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)
const quote = (t: {title: string}) => '"' + t.title + '"'
const capital = (text: string) => text.charAt(0).toUpperCase() + text.slice(1)
const and = (list: string[]) => (list.length < 2 ? list.join('') : list.slice(0, -1).join(', ') + ' and ' + list.at(-1))
const count = (n: number, one: string) => n + ' ' + one + (n === 1 ? '' : 's')
const isKind = (value: unknown): value is Kind => DEEDS.some(kind => kind === value)

/** The end of what the project's own test said, for the agent that continues the work. */
export const failedTest = (run: Pick<ControlRun, 'checkOutput'>) => (run.checkOutput || '').slice(-2600)

/** A task as the owner knows it. The attempts at a step belong to that step. */
const shown = (t: ControlTask) => !t.archivedAt && t.kind !== 'attempt'
const live = (b: ControlBoard, t: ControlTask) => b.runs.some(r => r.live && !r.stop && r.task === t.id)
const working = (b: ControlBoard, t: ControlTask) => live(b, t) || (!!t.contest?.attempts && ['Running', 'Retrying'].includes(t.status))
/** Whether an agent was told to stop and has not ended yet. */
const stopping = (b: ControlBoard) => b.runs.some(r => r.live && r.stop && r.role !== 'Coordinator')
/** The board as the Task Board shows it, where the attempts at a step belong to the step. */
function view(b: ControlBoard): LineBoard & {tasks: LineTask[]} {
 const {runs, auto, paused} = foldAttempts(b)
 const status = new Map(b.tasks.map(t => [t.id, t.status]))
 const tasks = b.tasks.filter(shown).map(({contest, ...t}) => {
  const attempts = contest?.attempts?.map(id => ({id, status: status.get(id) ?? 'Failed'}))
  return {...t, ...(contest && {contest: {models: contest.models, attempts, recommendation: contest.recommendation}})}
 })
 return {tasks, runs, auto, paused}
}
const needs = (a: ControlTask, t: ControlTask) => a.id !== t.id && (a.depends.includes(t.id) || a.parent === t.id)
/** What the project does with finished work. The same facts as in the dialog of the Map. */
export function outcome(b: Pick<ControlBoard, 'mode' | 'publishing'>): string {
 if (b.mode === 'manual') return 'I ask you before a change is added to the project.'
 const added =
  b.mode === 'verified'
   ? 'Every change is tested and checked by a second agent. If it passes, it is added to the project without asking you again.'
   : 'Every finished change is added to the project without asking you again.'
 return added + (b.publishing?.enabled ? (b.publishing.deploy ? ' Then it goes to GitHub and online.' : ' Then it goes to GitHub.') : '')
}

export function talk(ports: TalkPorts) {
 const fits: Record<Kind, (b: ControlBoard, t: ControlTask) => boolean> = {
  start: (b, t) => runnable(t) && t.status === 'Planned' && (!b.auto.includes(t.id) || b.paused),
  retry: (_, t) => runnable(t) && STUCK.includes(t.status) && !t.contest?.attempts,
  stop: working,
  done: (b, t) => (!t.kind || t.kind === 'task') && t.status !== 'Succeeded' && !t.contest?.attempts && !working(b, t) && !b.auto.includes(t.id),
  remove: (b, t) => t.status !== 'Succeeded' && !working(b, t) && !b.auto.includes(t.id) && !['Running', 'Retrying'].includes(t.status),
  archive: (_, t) => t.status === 'Succeeded',
  pause: () => false,
  resume: () => false,
  tell: () => false
 }
 /** The tasks a deed is about, as they are now. What no longer fits is left out. */
 function subjects(b: ControlBoard, deed: Deed): ControlTask[] {
  const fitting = b.tasks.filter(t => deed.tasks.includes(t.id) && shown(t) && fits[deed.do](b, t))
  if (deed.do !== 'remove' && deed.do !== 'done') return fitting
  // A task that others still need is not removed, and one that waits for others is not done, unless they go with it.
  const going = new Set(fitting.map(t => t.id))
  const held = (t: ControlTask) =>
   b.tasks.some(a => shown(a) && !going.has(a.id) && (deed.do === 'remove' ? needs(a, t) : a.status !== 'Succeeded' && t.depends.includes(a.id)))
  for (let before = -1; before !== going.size; ) {
   before = going.size
   for (const t of fitting) if (going.has(t.id) && held(t)) going.delete(t.id)
  }
  // Each one comes after the tasks that have to go before it.
  const order: ControlTask[] = []
  for (let rest = fitting.filter(t => going.has(t.id)); rest.length; ) {
   const next = rest.find(t => !rest.some(a => (deed.do === 'remove' ? needs(a, t) : t.depends.includes(a.id)))) ?? rest[0]
   order.push(next)
   rest = rest.filter(t => t !== next)
  }
  return order
 }
 const waiting = (b: ControlBoard) => b.tasks.filter(t => shown(t) && b.auto.includes(t.id))
 /** The deed with only what is possible now, or null if nothing of it is. */
 function possible(b: ControlBoard, deed: Deed): Deed | null {
  if (deed.do === 'pause') return b.paused ? null : deed
  if (deed.do === 'resume') return b.paused ? deed : null
  if (deed.do === 'tell') {
   const targets = deed.targets?.filter(target => b.runs.some(r => r.id === target.run && r.live && !r.stop)) ?? []
   return targets.length && deed.text ? {...deed, targets} : null
  }
  const tasks = subjects(b, deed).map(t => t.id)
  return tasks.length ? {...deed, tasks} : null
 }
 function phrase(b: ControlBoard, deed: Deed, alone = false): string {
  const tasks = subjects(b, deed)
  // A long list is easier to read line by line. Several deeds already are a list.
  const long = alone && tasks.length > 3
  const names = long ? 'these ' + tasks.length + ' tasks' : and(tasks.map(quote))
  const list = long ? ':\n' + tasks.map(t => '- ' + t.title).join('\n') : ''
  const say = (before: string, after = '') => before + names + after + list
  if (deed.do === 'start') return say('start ', deed.order ? ', one after the other' : '')
  if (deed.do === 'retry') return say('try ', ' again')
  if (deed.do === 'stop') return say('stop ')
  if (deed.do === 'done') return say('mark ', ' as done')
  if (deed.do === 'remove') return say('remove ', ' from the board')
  if (deed.do === 'archive') return 'move ' + count(tasks.length, 'finished task') + ' to the history'
  if (deed.do === 'pause') return 'pause the project'
  if (deed.do === 'resume') return 'let the project go on'
  const agents = b.runs.filter(r => deed.targets?.some(target => target.run === r.id))
  return 'pass your message on to ' + and(agents.map(r => r.profile + ' (' + quote(b.tasks.find(t => t.id === r.task) ?? {title: 'a task'}) + ')'))
 }
 /** What the owner has to know before a yes. */
 function notes(b: ControlBoard, deeds: Deed[]): string[] {
  const has = (...kinds: Kind[]) => deeds.some(deed => kinds.includes(deed.do))
  const goes = has(...BEGINS)
  const begins = new Set(deeds.filter(deed => deed.do === 'start').flatMap(deed => deed.tasks))
  const named = new Set(deeds.flatMap(deed => deed.tasks))
  const others = waiting(b).filter(t => !named.has(t.id))
  return [
   goes ? outcome(b) : '',
   startNote(view(b).tasks.filter(t => begins.has(t.id))),
   b.paused && others.length && goes ? 'The project is paused. ' + and(others.map(quote)) + ' will go on as well.' : '',
   deeds.some(deed => deed.text && deed.do !== 'tell') ? 'The agent also gets to read your message.' : '',
   has('stop') ? 'What is done so far is kept.' : '',
   has('remove') ? 'A removed task cannot be brought back.' : '',
   has('archive') ? 'You can bring them back from the history.' : '',
   has('pause') ? 'Agents that are working finish what they do.' : ''
  ].filter(Boolean)
 }
 function ask(b: ControlBoard, wanted: Deed[]): (Answer & {offer: Offer}) | null {
  const found = wanted.map(deed => possible(b, deed)).filter(deed => deed !== null)
  // A project cannot be paused and begin something at the same time.
  const deeds = found.some(deed => BEGINS.includes(deed.do)) ? found.filter(deed => deed.do !== 'pause') : found
  if (!deeds.length) return null
  const [only] = deeds
  const what = deeds.length > 1 ? 'do this?\n' + deeds.map(deed => '- ' + capital(phrase(b, deed))).join('\n') : phrase(b, only, true)
  const question = 'Shall I ' + what + (what.includes('\n') ? '' : '?')
  const note = notes(b, deeds).join(' ')
  const text = [question, note, 'Just say yes or no.'].filter(Boolean).join('\n\n')
  return {text, offer: {deeds, asked: text, card: {...cardOf(b, deeds), note}}}
 }
 /** The same question for a card, with the tasks as a list below one short line. */
 function cardOf(b: ControlBoard, deeds: Deed[]): Omit<Card, 'note'> {
  const [only] = deeds
  if (deeds.length > 1) return {title: 'Shall I do this?', items: deeds.map(deed => capital(phrase(b, deed)))}
  const frame = FRAMES[only.do]
  if (!frame) return {title: 'Shall I ' + phrase(b, only) + '?', items: []}
  const tasks = subjects(b, only)
  const [before, after = ''] = frame
  const [first] = tasks
  const alone = tasks.length === 1 && first.title.length <= 60
  const title = 'Shall I ' + before + ' ' + (alone ? '“' + first.title + '”' : tasks.length === 1 ? 'this task' : 'these ' + words(tasks.length)) + after
  return {title: title + (only.order && !alone ? ', one after the other?' : '?'), items: alone ? [] : tasks.map(t => t.title)}
 }
 /** Leaves a question open that something else was said about in between. */
 function keepOpen(b: ControlBoard, before: Offer | null, answer: Answer): Answer {
  const again = before && ask(b, before.deeds)
  return again ? {...answer, ...again, text: answer.text + '\n\n' + again.text} : answer
 }
 /** Asks for what the coordinator understood, and says what of it cannot be done. */
 function propose(b: ControlBoard, wanted: Deed[], now: number): Partial<Answer> {
  const question = ask(b, wanted)
  const taken = new Set(question?.offer.deeds.flatMap(deed => deed.tasks))
  const left = b.tasks.filter(t => shown(t) && !taken.has(t.id) && wanted.some(deed => deed.do !== 'archive' && deed.tasks.includes(t.id)))
  const refusal = left.length ? 'I can’t do that with ' + (left.length === 1 ? 'this task' : 'these tasks') + ' right now:\n' + lines(b, left, now) : ''
  const idle = question || refusal || !wanted.length ? '' : 'There is nothing to do for that right now.'
  return {text: [refusal, idle, question?.text].filter(Boolean).join('\n\n'), ...(question && {offer: question.offer})}
 }
 /** The owner's own message for the agents that the coordinator picked. It is passed on word for word. */
 function message(text: string, targets: unknown[]): Deed {
  const known = targets.flatMap((target: unknown) =>
   isRecord(target) && typeof target.run === 'string' ? [{run: target.run, ...(typeof target.attempt === 'number' && {attempt: target.attempt})}] : []
  )
  return {do: 'tell', tasks: [], targets: known, text}
 }
 /** What a coordinator suggests, as far as it names real tasks. It is untrusted model output. */
 function suggested(b: ControlBoard, value: unknown, text: string): Deed[] {
  if (!Array.isArray(value)) return []
  return value.slice(0, MAX_DEEDS).flatMap((entry: unknown): Deed[] => {
   if (!isRecord(entry) || !isKind(entry.do) || entry.do === 'tell') return []
   const named = Array.isArray(entry.tasks) ? entry.tasks.filter((id: unknown) => typeof id === 'string') : []
   // Finished tasks go to the history together, so they need no names.
   const tasks = entry.do === 'archive' && !named.length ? b.tasks.map(t => t.id) : named
   // The agents get the owner's own words, never what the coordinator made of them.
   const said = entry.do === 'start' || entry.do === 'retry' ? {text} : {}
   return [{do: entry.do, tasks, ...(entry.order === true && {order: true}), ...said}]
  })
 }

 /** The question that is still open: the last message of the chat asked it, less than a day ago. */
 function open(b: ControlBoard, now: number): (Offer & {time: number}) | null {
  const last = b.chat.at(-1)
  const time = last?.time ?? 0
  return last?.who === 'Coordinator' && last.offer && now - time < DAY ? {...last.offer, time} : null
 }

 function restart(b: ControlBoard, t: ControlTask, text: string) {
  const run = b.runs.find(r => r.task === t.id && r.main)
  if (run && ports.resumable(b, run)) {
   t.status = 'Retrying'
   t.retryAt = Date.now()
   t.retryRun = run.id
   t.retryMessage = TRY_AGAIN + '\n' + text + failedTest(run)
  } else {
   t.status = 'Planned'
   t.retryAt = 0
   t.retryRun = null
  }
  delete t.retryMerge
  t.attempts = 0
 }

 const forAgent = (deed: Deed) =>
  deed.text
   ? 'The owner wrote this message. It may speak of several tasks, so follow only what concerns your assignment:\n' + deed.text.slice(0, 6000) + '\n'
   : ''
 async function perform(b: ControlBoard, deed: Deed, remote: boolean): Promise<Answer> {
  const tasks = subjects(b, deed)
  const names = and(tasks.map(quote))
  switch (deed.do) {
   case 'start':
   case 'retry': {
    if (ports.exhausted(b))
     return {text: 'I can’t start anything, because this project has used up its limit. You can raise it in the full view, under Settings.'}
    if (b.mode === 'verified' && !b.check?.trim())
     return {
      text:
       'I can’t start yet. This project has no test, and without one nothing may be added to it. Please choose a test first, in the full view under Settings.'
     }
    if (deed.do === 'retry' && remote && !ports.reviews())
     return {text: 'Trying again from the website is switched off on your PC. You can do it there or switch it on in its settings.'}
    const text = forAgent(deed)
    for (const t of tasks) {
     if (deed.do === 'retry') restart(b, t, text)
     if (text) t.focus = text
    }
    b.paused = false
    delete b.pausedBy
    // The same tasks can fail in the same way once more, and the owner has to hear of it again.
    delete b.lastSummary
    ports.schedule(
     b,
     tasks.map(t => t.id),
     deed.order === undefined ? !b.auto.length || b.parallel : !deed.order
    )
    const held = tasks.filter(t => ports.blocked(b, t)).length
    const some = tasks.length > 3 ? count(tasks.length, 'task') : names
    return {
     text:
      (deed.do === 'start' ? 'Okay, I’m starting ' + some + '.' : 'Okay, I’m trying ' + some + ' again.') +
      (held && held < tasks.length ? ' ' + count(held, 'task') + (held === 1 ? ' waits' : ' wait') + ' until another one is finished.' : '') +
      ' I’ll tell you here when the work is done or when I need you.'
    }
   }
   case 'stop':
    unsupervised(b, tasks)
    for (const t of tasks) halt(b, t)
    return {text: 'I stopped ' + names + '. What was done so far is kept. Tell me when you want to go on with it.'}
   case 'done':
   case 'remove':
    if (remote) return {text: 'I can only do that when you use Nexus on your PC: ' + phrase(b, deed) + '.'}
    for (const t of tasks) await ports.handle(b, deed.do, t.id)
    return {text: names + (tasks.length === 1 ? ' is ' : ' are ') + (deed.do === 'done' ? 'marked as done.' : 'removed.')}
   case 'archive':
    return {text: 'I moved ' + count(ports.archive(b), 'finished task') + ' to the history.'}
   case 'pause':
    return {text: pause(b)}
   case 'resume':
    return resume(b)
   case 'tell':
    return ports.relay(b, deed.text ?? '', deed.targets)
  }
 }
 async function carryOut(b: ControlBoard, deeds: Deed[], remote: boolean): Promise<Answer> {
  const results: Answer[] = []
  for (const wanted of deeds) {
   // An earlier one of the same answer can have changed what is possible.
   const deed = possible(b, wanted)
   if (!deed) continue
   try {
    results.push(await perform(b, deed, remote))
   } catch (e) {
    results.push({text: 'That did not work: ' + phrase(b, wanted) + '. ' + errorMessage(e)})
   }
  }
  const offer = results.at(-1)?.offer
  const receipts = results.flatMap(result => result.receipts ?? [])
  return {text: results.map(result => result.text).join('\n\n'), ...(offer && {offer}), ...(receipts.length && {receipts})}
 }

 function halt(b: ControlBoard, t: ControlTask) {
  if (t.contest?.attempts) ports.stopAttempts(b, t)
  else for (const r of b.runs) if (r.live && !r.stop && !r.parentRun && r.task === t.id) ports.stop(r, 'Stopped by operator')
 }
 // The owner knows what they stopped, so no message tells them that it needs them.
 function unsupervised(b: ControlBoard, tasks: ControlTask[]) {
  b.supervised = b.supervised?.filter(id => !tasks.some(t => t.id === id))
 }
 function pause(b: ControlBoard) {
  b.paused = true
  b.pausedBy = 'operator'
  const busy = b.tasks.filter(t => shown(t) && working(b, t))
  return (
   'The project is paused.' +
   (busy.length ? ' ' + and(busy.map(quote)) + (busy.length === 1 ? ' is' : ' are') + ' still being finished.' : '') +
   ' Nothing new starts until you say "continue".'
  )
 }
 async function resume(b: ControlBoard): Promise<Answer> {
  if (ports.exhausted(b)) return {text: 'The project can’t go on, because it has used up its limit. You can raise it in the full view, under Settings.'}
  // A stop takes a moment to land. Whoever says "continue" right after it means that work too.
  for (let i = 0; i < 32 && stopping(b); i++) await setTimeout(250)
  if (stopping(b)) return {text: 'Some of the work is still being stopped. Say "continue" again in a moment.'}
  b.paused = false
  delete b.pausedBy
  const next = waiting(b)
  // Whoever says "stop" and later "continue" means the same work. What was stopped long ago is not brought up again.
  const recent = new Set(b.runs.filter(r => r.main && Date.now() - (r.finished ?? 0) < DAY).map(r => r.task))
  const stopped = b.tasks.filter(t => t.status === 'Stopped' && recent.has(t.id)).map(t => t.id)
  const more = ask(b, [{do: 'retry', tasks: stopped}])
  const text =
   'The project goes on.' +
   (next.length
    ? ' Next: ' + and(next.map(quote)) + '.'
    : b.tasks.some(t => shown(t) && fits.start(b, t))
      ? ' Say "start" if I should begin with the planned tasks.'
      : ' No task is waiting to start.')
  return more ? {...more, text: text + '\n\n' + more.text} : {text}
 }
 function stopAll(b: ControlBoard): string {
  const busy = b.tasks.filter(t => shown(t) && working(b, t))
  const thinking = b.runs.some(r => r.live && r.role === 'Coordinator')
  b.paused = true
  b.pausedBy = 'operator'
  // What waits was written before the stop, so it does not go out by itself after it.
  hold(b)
  unsupervised(b, busy)
  for (const t of busy) {
   try {
    halt(b, t)
   } catch {
    // The attempts at a step can be between two turns. Nothing of it runs, and in a paused project nothing starts.
   }
  }
  for (const r of b.runs) if (r.live && !r.stop && !r.parentRun) ports.stop(r, 'Stopped by operator')
  if (!busy.length && !thinking) return 'Nothing was running. I paused the project, so nothing new starts until you say "continue".'
  return (
   'Everything is stopped.' +
   (busy.length ? ' That was ' + and(busy.map(quote)) + '. What was done so far is kept.' : '') +
   ' Nothing new starts until you say "continue".'
  )
 }

 /** The tasks with what each of them is doing, as a list. */
 function lines(b: ControlBoard, tasks: ControlTask[], now: number): string {
  const board = view(b)
  const ids = new Set(tasks.map(t => t.id))
  const list = board.tasks.filter(t => ids.has(t.id))
  const rest = list.length - MAX_LINES
  return [
   ...list.slice(0, MAX_LINES).map(t => '- **' + t.title + '**: ' + taskLine(t, board, now).text),
   ...(rest > 0 ? ['- and ' + rest + ' more'] : [])
  ].join('\n')
 }
 /** What happens right now, in the words of the Task Board. */
 function status(b: ControlBoard, now: number): string {
  const tasks = b.tasks.filter(t => shown(t) && runnable(t))
  const busy = tasks.filter(t => ['Running', 'Retrying'].includes(t.status))
  const stuck = tasks.filter(t => NEEDS.includes(t.status))
  const planned = tasks.filter(t => t.status === 'Planned')
  const list = (title: string, some: ControlTask[]) => (some.length ? title + '\n' + lines(b, some, now) : '')
  const thinking = b.runs.some(r => r.live && r.role === 'Coordinator') ? 'I’m thinking about your last message.' : ''
  return [
   busy.length ? '' : thinking || 'Nothing is running right now.',
   b.paused ? 'The project is paused. Say "continue" to let it go on.' : '',
   list(count(busy.length, 'task') + (busy.length === 1 ? ' is' : ' are') + ' being worked on:', busy),
   busy.length ? thinking : '',
   list(count(stuck.length, 'task') + (stuck.length === 1 ? ' needs' : ' need') + ' you:', stuck),
   list(count(planned.length, 'task') + (planned.length === 1 ? ' is' : ' are') + ' planned:', planned)
  ]
   .filter(Boolean)
   .join('\n\n')
 }

 /**
  * Answers a few words of the owner at once. Null means that the coordinator has to think about the message.
  * seen is the time of the newest message the owner had in front of them. Older websites do not send it.
  */
 function answer(b: ControlBoard, input: string, remote: boolean, seen?: number): Promise<Answer> | Answer | null {
  const words = spoken(input)
  if (!words) return null
  const now = Date.now()
  const offer = open(b, now)
  const {say, order} = words
  const named = offer && (say === 'start' || say === 'retry') && offer.deeds.some(deed => deed.do === say)
  if (offer && (say === 'yes' || named)) {
   const again = ask(b, offer.deeds)
   if (!again) return {text: 'That has changed in the meantime, so I did nothing.\n\n' + status(b, now)}
   const repeat = (why: string) => ({...again, text: why + '\n\n' + again.text})
   if (seen === undefined ? now - offer.time < READING : seen < offer.time)
    return repeat('I asked you something new just before you answered, so I ask again to be sure.')
   if (again.offer.asked !== offer.asked) return repeat('Something has changed since I asked you.')
   // "Start" is a yes to starting, but not to whatever else the question names.
   if (named && offer.deeds.some(deed => deed.do !== say)) return repeat('I asked you about more than that.')
   if (ports.testing(b) && offer.deeds.some(deed => BEGINS.includes(deed.do))) return repeat(TESTING)
   return carryOut(b, order === undefined ? offer.deeds : offer.deeds.map(deed => (deed.do === 'start' ? {...deed, order} : deed)), remote)
  }
  if (offer && say === 'no') return {text: 'Okay, I’ll leave it as it is.'}
  switch (say) {
   case 'start': {
    const tasks = b.tasks.filter(t => shown(t) && fits.start(b, t)).map(t => t.id)
    return (
     ask(b, [{do: 'start', tasks, ...(order !== undefined && {order})}]) ?? {text: 'There is no planned task to start. Tell me what you want to have done.'}
    )
   }
   case 'retry':
    return ask(b, [{do: 'retry', tasks: b.tasks.map(t => t.id)}])
   case 'pause':
    return {text: b.paused ? 'The project is already paused. Say "continue" to let it go on.' : pause(b)}
   case 'resume':
    if (!b.paused) return null
    return ports.testing(b) ? {text: TESTING} : resume(b)
   case 'stop':
    return {text: stopAll(b)}
   case 'status': {
    // The open question stays open.
    const again = offer && ask(b, offer.deeds)
    return again ? {...again, text: status(b, now) + '\n\n' + again.text} : {text: status(b, now)}
   }
   // Nothing is open, so these words can only be about something the owner has not seen yet or that is decided elsewhere.
   case 'yes':
   case 'no':
    return b.runs.some(r => r.live && r.role === 'Coordinator')
     ? {text: 'There is no question to answer right now. I’m still thinking about your last message.'}
     : null
   default:
    return null
  }
 }

 /** What the chat says when a group of tasks has ended or cannot go on. */
 function summary(b: ControlBoard, batch: ControlTask[], now: number): Answer {
  const stuck = batch.filter(t => NEEDS.includes(t.status))
  if (!stuck.length) return {text: batch.length === 1 ? quote(batch[0]) + ' is done.' : 'All ' + batch.length + ' tasks are done.'}
  const text = (stuck.length === 1 ? 'One task needs you:' : count(stuck.length, 'task') + ' need you:') + '\n' + lines(b, stuck, now)
  const again = ask(b, [{do: 'retry', tasks: stuck.map(t => t.id)}])
  return again ? {...again, text: text + '\n\n' + again.text} : {text}
 }

 return {answer, keepOpen, message, open, propose, suggested, summary}
}
