// Pure reconciliation rules for an interrupted run, compared against what Git shows after a restart.
// Type-only imports and no side effects. Nothing here ever repeats a merge that Git already shows,
// and the notes are fixed sentences that never contain paths, ids or input text.
import type {ReconcileState} from './failure-class.ts'

export type {ReconcileState}
export type ReconcileAction = 'record-merge' | 'publish-once' | 'discard-evidence' | 'retry-integration' | 'resume-work' | 'inspect'
export type ReconcileRun = {
 id: string
 role: string
 status: string
 stop?: string
 main?: string
 merge?: string
 candidate?: string
 commit?: string
 cleaned?: boolean
 checkStatus?: string
 reviewStatus?: string
}
export type ReconcileSeen = {
 head: string | null
 clean: boolean
 // The tip on the target branch that contains this run, in the same form publication records use (the run's merge
 // commit), so the publish-once check below matches them.
 merged: string | null
 worktree: 'present' | 'missing' | 'dirty'
 branchExists: boolean
 publishing: boolean
 published: string[]
}
export type Reconciliation = {state: ReconcileState; actions: ReconcileAction[]; fresh: boolean; note: string}

const NOTES: Record<ReconcileState, string> = {
 merged: 'The work was already merged and recorded, so it is never merged again.',
 'merged-unrecorded': 'Git shows the work on the target branch, so the merge is recorded and never repeated.',
 'integration-pending': 'The committed work is intact, so integration is retried with fresh checks and review.',
 'work-pending': 'The work is unfinished, so it resumes and earlier checks and review are discarded.',
 lost: 'The work could not be found, so an operator must inspect it.',
 'not-applicable': 'This run is not an interrupted worker run, so nothing is reconciled.'
}
// These roles never own a worktree or a merge, so reconciliation leaves them to their own restart handling.
const EXEMPT = new Set(['Coordinator', 'Verification'])

const text = (value: unknown) => (typeof value === 'string' && value.trim() ? value : null)
const result = (state: ReconcileState, actions: ReconcileAction[], fresh: boolean): Reconciliation => ({state, actions, fresh, note: NOTES[state]})

// Rules apply in order and the first match wins. A merge seen in the run record or in Git always ends the decision
// before any integration action is considered, so no input can yield a second merge.
export function reconcileRun(run: ReconcileRun, seen: ReconcileSeen): Reconciliation {
 const role = typeof run?.role === 'string' ? run.role : ''
 if (run?.status !== 'Interrupted' || EXEMPT.has(role)) return result('not-applicable', [], false)
 const published = Array.isArray(seen?.published) ? seen.published.filter(x => typeof x === 'string') : []
 const publish = (tip: string): ReconcileAction[] => (seen?.publishing === true && !published.includes(tip) ? ['publish-once'] : [])
 const merge = text(run.merge)
 if (merge) return result('merged', publish(merge), false)
 const merged = text(seen?.merged)
 if (merged) return result('merged-unrecorded', ['record-merge', ...publish(merged)], false)
 // A stored run without a role matches no worker rule, so an operator inspects it instead of it being resumed.
 if (!text(role)) return result('lost', ['inspect'], true)
 if (role !== 'Builder') return result('work-pending', ['discard-evidence', 'resume-work'], true)
 const worktree = seen?.worktree
 // Rule 6 is checked before rules 4 and 5 on purpose: cleaned is only set after the worktree was removed, so a cleaned
 // run that still looks present or dirty is never trusted for resume or integration and goes to an operator instead.
 if (run.cleaned === true || (worktree !== 'present' && worktree !== 'dirty')) return result('lost', ['inspect'], true)
 const committed = text(run.commit) !== null && worktree === 'present' && seen.clean === true
 if (committed) return result('integration-pending', ['discard-evidence', 'retry-integration'], true)
 return result('work-pending', ['discard-evidence', 'resume-work'], true)
}
