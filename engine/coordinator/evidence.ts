// Pure evidence gate for branch advancement. No I/O and no side effects.
// A branch may advance only to the exact merge commit that was checked and independently reviewed
// against the exact base the branch still points at. Anything else rebuilds, rejects or waits.
// Unused until the train driver and the Integrator are wired to it.

import {effortRank} from '../../src/shared/delivery.ts'

/** One builder change in the train. merge is its merge commit, parent that commit's first parent, floor the minimum review effort ('' for none). */
export type Member = {run: string; task: string; commit: string; merge: string; parent: string; files: string[]; floor: string}
export type CheckEvidence = {target: string; base: string; status: 'passed' | 'failed'}
export type ReviewEvidence = {
 scope: 'member' | 'batch'
 target: string
 base: string
 reviewer: string
 reviewerRole: string
 reviewerMain: boolean
 verdict: 'approved' | 'rejected'
 effort: string
}
export type Evidence = {branch: string; base: string; mode: 'each' | 'tip'; members: Member[]; checks: CheckEvidence[]; reviews: ReviewEvidence[]}
export type Requirement = {kind: 'check' | 'review'; scope?: 'member' | 'batch'; target: string; base: string; floor?: string}
export type Observed = {branch: string; head: string; clean: boolean}
export type Decision =
 | {action: 'rebuild'; reason: 'branch-changed' | 'base-moved' | 'dirty-target'}
 | {action: 'reject'; culprits: string[]}
 | {action: 'wait'; missing: Requirement[]}
 | {action: 'advance'; to: string; runs: string[]}

const ID = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/
const isId = (value: unknown) => typeof value === 'string' && ID.test(value)
const isFloor = (value: unknown) => value === '' || effortRank(value) >= 0
// Collision-free key for a (target, base) pair, whatever characters a malformed id contains.
const pair = (target: string, base: string) => JSON.stringify([target, base])
const copyMember = (m: Member): Member => ({...m, files: [...m.files]})
const runsOf = (members: Member[]) => [...new Set(members.map(m => m.run))]
const memberCheck = (m: Member): Requirement => ({kind: 'check', target: m.merge, base: m.parent})
const memberReview = (m: Member): Requirement => ({kind: 'review', scope: 'member', target: m.merge, base: m.parent, floor: m.floor})

function prefix(e: Evidence, upTo: number): Member[] {
 if (!Number.isInteger(upTo) || upTo < 0 || upTo >= e.members.length) throw new RangeError('upTo must index a member')
 return e.members.slice(0, upTo + 1)
}

function highest(members: Member[]): string {
 let floor = ''
 for (const m of members) {
  if (effortRank(m.floor) > effortRank(floor)) floor = m.floor
 }
 return floor
}

/** True only for a non-empty, unbroken chain from e.base with well-formed ids, unique runs and merges and known floors. */
export function chainOk(e: Evidence): boolean {
 if (e.mode !== 'each' && e.mode !== 'tip') return false
 if (!Array.isArray(e.members) || e.members.length === 0 || !isId(e.base)) return false
 const runs = new Set<string>()
 // The base counts as seen, so no member can merge back to it.
 const merges = new Set<string>([e.base])
 let previous = e.base
 for (const m of e.members) {
  if (typeof m.run !== 'string' || m.run === '' || runs.has(m.run) || merges.has(m.merge)) return false
  if (!isId(m.commit) || !isId(m.merge) || !isId(m.parent) || !isFloor(m.floor)) return false
  if (m.parent !== previous) return false
  runs.add(m.run)
  merges.add(m.merge)
  previous = m.merge
 }
 return true
}

/** What the prefix members[0..upTo] needs before the branch may advance to members[upTo].merge. Throws a RangeError for an upTo outside members. */
export function requirements(e: Evidence, upTo: number): Requirement[] {
 const members = prefix(e, upTo)
 if (e.mode === 'each') return members.flatMap(m => [memberCheck(m), memberReview(m)])
 const tip = e.members[upTo].merge
 const list: Requirement[] = [{kind: 'check', target: tip, base: e.base}, ...members.map(memberReview)]
 // A single sensitive member raises the review of the batch as a whole.
 if (members.length > 1) list.push({kind: 'review', scope: 'batch', target: tip, base: e.base, floor: highest(members)})
 return list
}

/** An approval counts only from a non-main Reviewer run that is not one of the members. A builder never approves its own work. */
export function independent(review: ReviewEvidence, e: Evidence): boolean {
 if (review.reviewerRole !== 'Reviewer' || review.reviewerMain !== false) return false
 if (typeof review.reviewer !== 'string' || review.reviewer === '') return false
 return !e.members.some(m => m.run === review.reviewer)
}

function approves(review: ReviewEvidence, requirement: Requirement, e: Evidence): boolean {
 if (review.verdict !== 'approved' || review.scope !== requirement.scope) return false
 if (review.target !== requirement.target || review.base !== requirement.base) return false
 return effortRank(review.effort) >= effortRank(requirement.floor ?? '') && independent(review, e)
}

/** True when evidence bound to exactly the requirement's (target, base) pair meets it. */
export function satisfied(requirement: Requirement, e: Evidence): boolean {
 if (requirement.kind === 'check') return e.checks.some(c => c.status === 'passed' && c.target === requirement.target && c.base === requirement.base)
 if (requirement.kind !== 'review') return false
 // An unknown floor fails closed instead of reading as no floor.
 if (!isFloor(requirement.floor ?? '')) return false
 return e.reviews.some(r => approves(r, requirement, e))
}

// The prefix runs blamed by failed checks and rejected reviews bound to a pair inside the prefix, in member order.
function culprits(e: Evidence, members: Member[]): string[] {
 const owners = new Map<string, string>()
 for (const m of members) owners.set(pair(m.merge, m.parent), m.run)
 const tip = e.mode === 'tip' ? pair(members[members.length - 1].merge, e.base) : null
 const blamed = new Set<string>()
 // A failed tip check or a rejected batch review blames every prefix run.
 let whole = false
 const blameOwner = (key: string) => {
  const run = owners.get(key)
  if (run !== undefined) blamed.add(run)
 }
 for (const c of e.checks) {
  if (c.status !== 'failed') continue
  const key = pair(c.target, c.base)
  blameOwner(key)
  if (key === tip) whole = true
 }
 for (const r of e.reviews) {
  if (r.verdict !== 'rejected') continue
  const key = pair(r.target, r.base)
  if (r.scope === 'member') blameOwner(key)
  if (r.scope === 'batch' && key === tip) whole = true
 }
 return members.map(m => m.run).filter(run => whole || blamed.has(run))
}

/**
 * Decides whether the branch may advance to members[upTo].merge.
 * Rebuild is evaluated first: a moved base invalidates everything, whatever passed.
 * Throws a RangeError for an upTo outside a valid chain.
 */
export function advanceDecision(e: Evidence, observed: Observed, upTo: number): Decision {
 if (observed.branch !== e.branch) return {action: 'rebuild', reason: 'branch-changed'}
 if (observed.head !== e.base) return {action: 'rebuild', reason: 'base-moved'}
 if (observed.clean !== true) return {action: 'rebuild', reason: 'dirty-target'}
 if (!chainOk(e)) return {action: 'reject', culprits: Array.isArray(e.members) ? runsOf(e.members) : []}
 const members = prefix(e, upTo)
 const blamed = culprits(e, members)
 if (blamed.length > 0) return {action: 'reject', culprits: blamed}
 const missing = requirements(e, upTo).filter(r => !satisfied(r, e))
 if (missing.length > 0) return {action: 'wait', missing}
 return {action: 'advance', to: e.members[upTo].merge, runs: members.map(m => m.run)}
}

/** The largest upTo that may advance, or -1. In mode 'tip' only the last index can qualify. */
export function furthest(e: Evidence, observed: Observed): number {
 if (!chainOk(e)) return -1
 const last = e.members.length - 1
 if (e.mode === 'tip') return advanceDecision(e, observed, last).action === 'advance' ? last : -1
 let best = -1
 for (let upTo = 0; upTo <= last; upTo++) {
  if (advanceDecision(e, observed, upTo).action !== 'advance') break
  best = upTo
 }
 return best
}

/** A copy with the first keep members and only the evidence bound to a pair the shorter prefix still requires. */
export function shrink(e: Evidence, keep: number): Evidence {
 if (!Number.isInteger(keep) || keep < 0) throw new RangeError('keep must be a whole number of members')
 const members = e.members.slice(0, keep).map(copyMember)
 const kept: Evidence = {...e, members, checks: [], reviews: []}
 const pairs = new Set<string>(members.length > 0 ? requirements(kept, members.length - 1).map(r => pair(r.target, r.base)) : [])
 return {
  ...kept,
  checks: e.checks.filter(c => pairs.has(pair(c.target, c.base))).map(c => ({...c})),
  reviews: e.reviews.filter(r => pairs.has(pair(r.target, r.base))).map(r => ({...r}))
 }
}

/** A copy without checks and reviews, for use after the base moved: every rebuilt candidate is a new commit. */
export function rebased(e: Evidence): Evidence {
 return {...e, members: e.members.map(copyMember), checks: [], reviews: []}
}
