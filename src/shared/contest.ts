// Several models try the same step and the owner picks one of their attempts. The engine and the screens share these records and rules.
// Pure data and functions only: no Node or browser APIs and no feature imports.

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
