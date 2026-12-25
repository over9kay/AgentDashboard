// Several models try the same step and the owner picks one of their attempts. The engine and the screens share these records and rules.
// Pure data and functions only: no Node or browser APIs and no feature imports.

import {isClaudeFamily, isClaudeVersion} from './claude-models.ts'
import {effortRank} from './delivery.ts'
import type {Route} from './effort-route.ts'

export type Recommendation = {attempt: string; reasons: string}
// attempts holds the ids of the attempts while the contest is open. compared is set once a reviewer was asked or is not wanted.
export type Contest = {models: Route[]; attempts?: string[]; recommendation?: Recommendation; compared?: boolean}
/** A contest as the screens get it, with the state of each attempt. */
export type ShownContest = {models: Route[]; attempts?: {id: string; status: string}[]; recommendation?: Recommendation}
/** How much a run changed. The lines are missing when Git could not count them. */
export type ChangeSize = {files: number; added?: number; removed?: number}

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)
const isRoute = (value: unknown): value is Route =>
 isRecord(value) && Object.keys(value).length === 2 && typeof value.model === 'string' && typeof value.effort === 'string'

/** The models the owner wants to try. An empty list ends the wish. Whether a model is offered is checked by the caller. */
export function parseRoutes(value: unknown): {ok: true; models: Route[]} | {ok: false; reason: string} {
 if (!Array.isArray(value) || value.length === 1 || value.length > 3) return {ok: false, reason: 'Choose two or three models.'}
 if (!value.every(isRoute)) return {ok: false, reason: 'Choose a model and effort for each attempt.'}
 const models = value.map(({model, effort}) => ({model, effort}))
 if (new Set(models.map(route => JSON.stringify(route))).size !== models.length)
  return {ok: false, reason: 'Choose a different model or effort for each attempt.'}
 return {ok: true, models}
}

/** The contest of a saved step. What is damaged is left out, and without its models there is none. */
export function readContest(saved: unknown): Contest | undefined {
 if (!isRecord(saved)) return
 const {attempts, recommendation: advice, compared} = saved
 const parsed = parseRoutes(saved.models)
 if (!parsed.ok || !parsed.models.length) return
 const contest: Contest = {models: parsed.models}
 if (Array.isArray(attempts) && attempts.every((id: unknown) => typeof id === 'string')) contest.attempts = attempts
 if (isRecord(advice) && typeof advice.attempt === 'string' && typeof advice.reasons === 'string')
  contest.recommendation = {attempt: advice.attempt, reasons: advice.reasons}
 if (compared === true) contest.compared = true
 return contest
}

/** The number by which the owner and the reviewer know an attempt. */
export const attemptNumber = (id: string) => Number(id.slice(id.lastIndexOf('-a') + 2))
/** Who worked on a run, and in which attempt. */
export const workerOf = (r: {contest?: string; profile?: string; role?: string}) =>
 (r.contest ? 'Attempt ' + attemptNumber(r.contest) + ' · ' : '') + (r.profile || r.role)

/** Whether a run is an attempt that the owner has not picked. It never stands for the work at its step. */
export const notPicked = (r: {contest?: string; main?: boolean}) => !!r.contest && !r.main

/** A step, a run and a model as the screens read them. */
type ShownStep = {status: string; contest?: ShownContest}
type ShownRun = {task?: string; contest?: string; comparison?: boolean; dismissed?: boolean}
export type AttemptRun = ShownRun & {live?: boolean; phase?: string; checkStatus?: string; browserStatus?: string}
type Offered = {name: string; levels?: string[]}

export type AttemptState = {label: string; tone: 'waiting' | 'running' | 'succeeded' | 'failed' | 'attention' | 'planned'}
export type AttemptRow<R> = {
 id: string
 number: number
 route: Route
 run?: R
 state: AttemptState
 recommended: boolean
 /** Whether the owner can pick it now. */
 ready: boolean
}

const working = ({status}: {status: string}) => ['Planned', 'Running', 'Retrying'].includes(status)
/** An attempt that has not started, or waits for its next try. The queue starts it. */
const waiting = ({status}: {status: string}) => status === 'Planned' || status === 'Retrying'

function stateOf(status: string, run?: AttemptRun): AttemptState {
 if (status === 'Running') return {label: run?.phase || 'Working', tone: 'running'}
 if (waiting({status})) return {label: 'Waiting', tone: 'waiting'}
 if (status === 'Awaiting approval') return {label: 'Ready', tone: 'succeeded'}
 if (status === 'Succeeded') return {label: 'Nothing changed', tone: 'planned'}
 if (status === 'Stopped' || status === 'Interrupted') return {label: status, tone: 'attention'}
 return {label: run?.checkStatus === 'failed' ? 'Check failed' : run?.browserStatus === 'failed' ? 'Browser tests failed' : status, tone: 'failed'}
}

/** One row per attempt of a step, in their order. runs is the board's list, newest first. */
export function attemptRows<R extends AttemptRun>(t: ShownStep, runs: R[]): AttemptRow<R>[] {
 const {models = [], attempts = [], recommendation} = t.contest ?? {}
 const open = attempts.some(working)
 return attempts.map(({id, status}) => {
  const number = attemptNumber(id)
  const run = runs.find(r => r.contest === id)
  return {
   id,
   number,
   route: models[number - 1],
   run,
   state: stateOf(status, run),
   recommended: recommendation?.attempt === id,
   ready: !open && status === 'Awaiting approval'
  }
 })
}

type View = {page: string; width: number; scheme: string; after?: string; changed: boolean; moving?: boolean}
/** One picture per attempt, all of the same view of the pages: the one that most of the attempts changed. */
export function comparedViews<P extends View>(attempts: P[][]): (P | undefined)[] {
 const shown = attempts.flatMap(pairs => pairs.filter(pair => pair.after))
 const views = Map.groupBy(shown, ({page, width, scheme}) => JSON.stringify([page, width, scheme]))
 // A page that moves by itself differs in every picture.
 const changes = (pairs: P[]) => pairs.filter(pair => pair.changed && !pair.moving).length
 const [best = []] = [...views.values()].sort((a, b) => changes(b) - changes(a))
 return attempts.map(pairs => pairs.find(pair => best.includes(pair)))
}

/** Whether the attempts of a step stand still because the queue of the project is paused: one waits for its start and none
 *  works. An attempt that works goes on during a pause, so the step is at work until it ends. */
export const contestPaused = ({status, contest}: ShownStep, paused: boolean | undefined): boolean =>
 !!paused && status === 'Running' && !!contest?.attempts?.some(waiting) && !contest.attempts.some(a => a.status === 'Running')

/** How far the attempts of a step are, in a few words. Empty for a step without them. `paused` is the state of the project's queue. */
export function contestText(step: ShownStep, paused?: boolean): string {
 const {status, contest} = step
 if (!contest) return ''
 const {models, attempts} = contest
 if (!attempts) return status === 'Planned' ? 'Tries ' + models.length + ' models' : ''
 const done = attempts.filter(a => !working(a)).length
 const progress = done + ' of ' + attempts.length + ' attempts done'
 if (contestPaused(step, paused)) return 'Queue paused, ' + progress
 if (status === 'Running') return done === attempts.length ? 'Comparing the attempts' : progress
 if (status === 'Awaiting approval') return 'Choose an attempt'
 if (status === 'Stopped' || status === 'Interrupted') return 'The attempts were ' + status.toLowerCase()
 return 'No attempt can be merged'
}

/** What happens next, for the owner who looks at the attempts. Empty once one of them is recommended. */
export function contestHint(step: ShownStep, paused?: boolean): string {
 const {status, contest} = step
 if (contest?.recommendation) return ''
 if (contestPaused(step, paused)) {
  const count = contest?.attempts?.filter(waiting).length
  return 'Resume the queue to let the ' + (count === 1 ? 'waiting attempt' : count + ' waiting attempts') + ' start.'
 }
 if (status === 'Awaiting approval') return 'There is no recommendation. Compare the attempts yourself.'
 if (status !== 'Running') return 'Open an attempt to continue it, or start the step again to let all models try once more.'
 return contest?.attempts?.some(working)
  ? 'When all attempts are done, a reviewer compares them and recommends one.'
  : 'A reviewer compares the attempts. Wait for the recommendation, or choose now.'
}

/** What a task form has to send about several models: the new list, or nothing. A place where models cannot be chosen, such as
 *  Remote, has no say, so the task keeps the ones it has. Where they can be chosen, a task that no longer gets any loses them. */
export const contestChange = (saved: Route[], wanted: Route[], chooses: boolean): Route[] | undefined =>
 chooses && JSON.stringify(wanted) !== JSON.stringify(saved) ? wanted : undefined

/** What follows a pick in a project with this merge mode. */
export const pickNote = (mode: string) =>
 (mode === 'verified'
  ? 'The attempt you choose goes on to the normal check, review and merge.'
  : mode === 'manual'
    ? 'Choosing an attempt approves its merge.'
    : 'The attempt you choose is merged after Git checks.') + ' The others are thrown away.'

/** The step that a run is an attempt of, as long as its attempts are open. */
export const contestOf = <T extends ShownStep>(tasks: T[], r: ShownRun): T | undefined => tasks.find(t => t.contest?.attempts?.some(a => a.id === r.contest))

/** Whether a run is an attempt that its step was closed without. On the screens an open attempt is not picked either, but it
 *  can still be continued and chosen. This one is over for good. */
export const discarded = (tasks: ShownStep[], r: ShownRun & {main?: boolean}) => notPicked(r) && !contestOf(tasks, r)

/** Whether a run stands for its step in the lists of what needs the owner. Open attempts are one entry, whatever each of them did,
 *  and none while one still works. Undefined for a run that follows the usual rules. */
export function attemptEntry<R extends ShownRun>(b: {tasks: (ShownStep & {id: string})[]; runs: R[]}, r: R): boolean | undefined {
 if (r.comparison) return false
 const t = contestOf(b.tasks, r)
 return t && !r.dismissed && t.status !== 'Running' && b.runs.find(n => n.contest && n.task === r.task) === r
}

/** What several attempts cost, said before they start. */
export const usageText = (attempts: number) => 'Uses about ' + attempts + ' times the usage of one attempt.'
/** The same for all planned steps that start together. Empty when none is tried with several models. */
export function startNote(tasks: ShownStep[]): string {
 const counts = tasks.flatMap(t => (t.status === 'Planned' && t.contest ? [t.contest.models.length] : []))
 const total = counts.reduce((sum, count) => sum + count, 0)
 if (counts.length > 1) return counts.length + ' tasks are tried with several models. Together they use about as much as ' + total + ' attempts.'
 return total ? '1 task is tried with ' + total + ' models. It uses about ' + total + ' times the usage of one attempt.' : ''
}

const isClaude = (model: string) => isClaudeFamily(model) || isClaudeVersion(model)
/** The effort itself where a model offers it, otherwise the next higher one, or the highest there is. */
export const fitEffort = (levels: string[], effort: string) =>
 levels.includes(effort) ? effort : (levels.find(level => effortRank(level) > effortRank(effort)) ?? levels.at(-1) ?? '')

/** The routes with one more: a model of another provider if possible, then any other model, then another effort of the first one. */
export function suggestRoutes(offered: Offered[], routes: Route[]): Route[] {
 const [first] = routes
 const taken = new Set(routes.map(route => route.model))
 const others = offered.filter(m => m.levels?.length && !taken.has(m.name))
 const next = others.find(m => routes.every(route => isClaude(route.model) !== isClaude(m.name))) ?? others[0]
 if (next?.levels) return [...routes, {model: next.name, effort: fitEffort(next.levels, first.effort)}]
 const used = routes.filter(route => route.model === first.model).map(route => route.effort)
 const free = (offered.find(m => m.name === first.model)?.levels ?? []).filter(level => !used.includes(level))
 return free.length ? [...routes, {model: first.model, effort: fitEffort(free, first.effort)}] : routes
}
