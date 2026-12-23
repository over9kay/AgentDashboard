import test from 'node:test'
import assert from 'node:assert/strict'
import {advanceDecision, chainOk, furthest, independent, rebased, requirements, satisfied, shrink} from '../engine/coordinator/evidence.ts'
import type {CheckEvidence, Evidence, Member, Observed, Requirement, ReviewEvidence} from '../engine/coordinator/evidence.ts'

const hex = (n: number, length = 40) => n.toString(16).padStart(length, '0')
const BASE = hex(0xb0)
const OTHER = hex(0xbad)
const ok: Observed = {branch: 'main', head: BASE, clean: true}

function chain(count: number, floors: string[] = []): Member[] {
 const list: Member[] = []
 let parent = BASE
 for (let i = 0; i < count; i++) {
  const merge = hex(0xe0 + i)
  list.push({run: `run-${i}`, task: `task-${i}`, commit: hex(0xc0 + i), merge, parent, files: [`src/f${i}.ts`], floor: floors[i] ?? ''})
  parent = merge
 }
 return list
}

const check = (target: string, base: string, status: CheckEvidence['status'] = 'passed'): CheckEvidence => ({target, base, status})
const review = (target: string, base: string, extra: Partial<ReviewEvidence> = {}): ReviewEvidence => ({
 scope: 'member',
 target,
 base,
 reviewer: 'reviewer-1',
 reviewerRole: 'Reviewer',
 reviewerMain: false,
 verdict: 'approved',
 effort: 'high',
 ...extra
})
const evidence = (members: Member[], mode: Evidence['mode'], checks: CheckEvidence[] = [], reviews: ReviewEvidence[] = []): Evidence => ({
 branch: 'main',
 base: BASE,
 mode,
 members,
 checks,
 reviews
})
// Mode 'each' with a passed check and an approved member review for every member.
function eachComplete(members: Member[]): Evidence {
 const checks = members.map(m => check(m.merge, m.parent))
 return evidence(
  members,
  'each',
  checks,
  members.map(m => review(m.merge, m.parent))
 )
}
// Mode 'tip' with a passed tip check, every member review and, for more than one member, a batch review.
function tipComplete(members: Member[], batchEffort = 'high'): Evidence {
 const tip = members[members.length - 1].merge
 const reviews = members.map(m => review(m.merge, m.parent, {effort: m.floor === '' ? 'high' : m.floor}))
 if (members.length > 1) reviews.push(review(tip, BASE, {scope: 'batch', effort: batchEffort}))
 return evidence(members, 'tip', [check(tip, BASE)], reviews)
}
const checkOf = (m: Member): Requirement => ({kind: 'check', target: m.merge, base: m.parent})
const reviewOf = (m: Member): Requirement => ({kind: 'review', scope: 'member', target: m.merge, base: m.parent, floor: m.floor})

test('a fully evidenced single member advances', () => {
 const [m] = chain(1)
 const e = eachComplete([m])
 assert.equal(chainOk(e), true)
 assert.deepEqual(requirements(e, 0), [checkOf(m), reviewOf(m)])
 assert.deepEqual(advanceDecision(e, ok, 0), {action: 'advance', to: m.merge, runs: ['run-0']})
 assert.equal(furthest(e, ok), 0)
 // With one member the tip pair is the member pair, so the same evidence also satisfies mode 'tip'.
 assert.deepEqual(advanceDecision({...e, mode: 'tip'}, ok, 0), {action: 'advance', to: m.merge, runs: ['run-0']})
 assert.equal(furthest({...e, mode: 'tip'}, ok), 0)
})

test('missing or differently bound evidence and under-floor reviews wait with the precise missing requirement', () => {
 const [m] = chain(1)
 const [strict] = chain(1, ['max'])
 const cases: {name: string; e: Evidence; missing: Requirement[]}[] = [
  {name: 'missing check', e: evidence([m], 'each', [], [review(m.merge, m.parent)]), missing: [checkOf(m)]},
  {name: 'missing review', e: evidence([m], 'each', [check(m.merge, m.parent)], []), missing: [reviewOf(m)]},
  {name: 'review bound to another base', e: evidence([m], 'each', [check(m.merge, m.parent)], [review(m.merge, OTHER)]), missing: [reviewOf(m)]},
  {name: 'review bound to another target', e: evidence([m], 'each', [check(m.merge, m.parent)], [review(OTHER, m.parent)]), missing: [reviewOf(m)]},
  {name: 'check bound to another base', e: evidence([m], 'each', [check(m.merge, OTHER)], [review(m.merge, m.parent)]), missing: [checkOf(m)]},
  {name: 'check bound to another target', e: evidence([m], 'each', [check(OTHER, m.parent)], [review(m.merge, m.parent)]), missing: [checkOf(m)]},
  {
   name: 'review with the batch scope',
   e: evidence([m], 'each', [check(m.merge, m.parent)], [review(m.merge, m.parent, {scope: 'batch'})]),
   missing: [reviewOf(m)]
  },
  {
   name: 'under-floor review',
   e: evidence([strict], 'each', [check(strict.merge, strict.parent)], [review(strict.merge, strict.parent, {effort: 'xhigh'})]),
   missing: [reviewOf(strict)]
  },
  {
   name: 'review with an unknown effort under a floor',
   e: evidence([strict], 'each', [check(strict.merge, strict.parent)], [review(strict.merge, strict.parent, {effort: 'maximum'})]),
   missing: [reviewOf(strict)]
  }
 ]
 for (const c of cases) {
  assert.deepEqual(advanceDecision(c.e, ok, 0), {action: 'wait', missing: c.missing}, c.name)
  assert.equal(furthest(c.e, ok), -1, c.name)
 }
 assert.equal(reviewOf(strict).floor, 'max')
 // A review at or above the floor satisfies it.
 for (const effort of ['max', 'ultra']) {
  const e = evidence([strict], 'each', [check(strict.merge, strict.parent)], [review(strict.merge, strict.parent, {effort})])
  assert.equal(advanceDecision(e, ok, 0).action, 'advance', effort)
 }
})

test('approvals from a member run, a Builder or a main run are ignored', () => {
 const members = chain(2)
 const [first] = members
 const cases: {name: string; extra: Partial<ReviewEvidence>}[] = [
  {name: 'own run', extra: {reviewer: 'run-0'}},
  {name: 'another member run', extra: {reviewer: 'run-1'}},
  {name: 'Builder role', extra: {reviewerRole: 'Builder'}},
  {name: 'main run', extra: {reviewerMain: true}},
  {name: 'blank reviewer', extra: {reviewer: ''}}
 ]
 for (const c of cases) {
  const bad = review(first.merge, first.parent, c.extra)
  const e = evidence(members, 'each', [check(first.merge, first.parent)], [bad])
  assert.equal(independent(bad, e), false, c.name)
  assert.equal(satisfied(reviewOf(first), e), false, c.name)
  assert.deepEqual(advanceDecision(e, ok, 0), {action: 'wait', missing: [reviewOf(first)]}, c.name)
 }
 const good = review(first.merge, first.parent)
 const e = evidence(members, 'each', [check(first.merge, first.parent)], [good])
 assert.equal(independent(good, e), true)
 assert.equal(satisfied(reviewOf(first), e), true)
 assert.equal(satisfied(checkOf(first), e), true)
 // A requirement with an unknown floor fails closed.
 assert.equal(satisfied({...reviewOf(first), floor: 'bogus'}, e), false)
})

test('a moved head gives rebuild even with complete evidence', () => {
 const members = chain(2)
 const e = eachComplete(members)
 assert.equal(furthest(e, ok), 1)
 for (const head of [OTHER, members[0].merge, members[1].merge, '']) {
  assert.deepEqual(advanceDecision(e, {...ok, head}, 1), {action: 'rebuild', reason: 'base-moved'})
  assert.equal(furthest(e, {...ok, head}), -1)
 }
 // Rebuild comes first, even over a failed check or a broken chain.
 const failed = {...e, checks: [check(members[0].merge, members[0].parent, 'failed')]}
 assert.deepEqual(advanceDecision(failed, {...ok, head: OTHER}, 0), {action: 'rebuild', reason: 'base-moved'})
 const broken = {...e, members: [members[1]]}
 assert.deepEqual(advanceDecision(broken, {...ok, head: OTHER}, 0), {action: 'rebuild', reason: 'base-moved'})
})

test('a dirty target and a changed branch give rebuild', () => {
 const e = eachComplete(chain(1))
 assert.deepEqual(advanceDecision(e, {...ok, clean: false}, 0), {action: 'rebuild', reason: 'dirty-target'})
 assert.deepEqual(advanceDecision(e, {...ok, branch: 'release'}, 0), {action: 'rebuild', reason: 'branch-changed'})
 assert.deepEqual(advanceDecision(e, {branch: 'release', head: OTHER, clean: false}, 0), {action: 'rebuild', reason: 'branch-changed'})
 assert.deepEqual(advanceDecision(e, {...ok, head: OTHER, clean: false}, 0), {action: 'rebuild', reason: 'base-moved'})
 assert.equal(furthest(e, {...ok, clean: false}), -1)
 assert.equal(furthest(e, {...ok, branch: 'release'}), -1)
})

test('a rejected member review names only that run', () => {
 const members = chain(3)
 const rejected = review(members[1].merge, members[1].parent, {verdict: 'rejected', reviewer: 'reviewer-2'})
 const each = eachComplete(members)
 const e = {...each, reviews: [...each.reviews, rejected]}
 assert.deepEqual(advanceDecision(e, ok, 2), {action: 'reject', culprits: ['run-1']})
 assert.deepEqual(advanceDecision(e, ok, 1), {action: 'reject', culprits: ['run-1']})
 // The rejection lies outside the first prefix, which may still advance.
 assert.deepEqual(advanceDecision(e, ok, 0), {action: 'advance', to: members[0].merge, runs: ['run-0']})
 assert.equal(furthest(e, ok), 0)
 const tip = tipComplete(members)
 const t = {...tip, reviews: [...tip.reviews, rejected]}
 assert.deepEqual(advanceDecision(t, ok, 2), {action: 'reject', culprits: ['run-1']})
 // A failed member check also names only that member.
 const f = {...each, checks: [...each.checks, check(members[2].merge, members[2].parent, 'failed')]}
 assert.deepEqual(advanceDecision(f, ok, 2), {action: 'reject', culprits: ['run-2']})
})

test('a failed tip check or a rejected batch review names the whole prefix', () => {
 const members = chain(3)
 const tip = members[2].merge
 const e = tipComplete(members)
 assert.deepEqual(advanceDecision(e, ok, 2), {action: 'advance', to: tip, runs: ['run-0', 'run-1', 'run-2']})
 const failed = {...e, checks: [...e.checks, check(tip, BASE, 'failed')]}
 assert.deepEqual(advanceDecision(failed, ok, 2), {action: 'reject', culprits: ['run-0', 'run-1', 'run-2']})
 assert.equal(furthest(failed, ok), -1)
 const rejected = {...e, reviews: [...e.reviews, review(tip, BASE, {scope: 'batch', verdict: 'rejected', reviewer: 'reviewer-2'})]}
 assert.deepEqual(advanceDecision(rejected, ok, 2), {action: 'reject', culprits: ['run-0', 'run-1', 'run-2']})
 // Failures bound to other pairs do not reject, they only fail to satisfy.
 const elsewhere = {...e, checks: [...e.checks, check(tip, OTHER, 'failed'), check(OTHER, BASE, 'failed')]}
 assert.equal(advanceDecision(elsewhere, ok, 2).action, 'advance')
})

test('mode each: furthest returns a strict prefix and never skips an incomplete member', () => {
 const members = chain(3)
 const full = eachComplete(members)
 assert.equal(furthest(full, ok), 2)
 assert.deepEqual(advanceDecision(full, ok, 2), {action: 'advance', to: members[2].merge, runs: ['run-0', 'run-1', 'run-2']})
 const without = (drop: Member): Evidence => ({...full, reviews: full.reviews.filter(r => r.target !== drop.merge)})
 const lastMissing = without(members[2])
 assert.equal(furthest(lastMissing, ok), 1)
 assert.deepEqual(advanceDecision(lastMissing, ok, 1), {action: 'advance', to: members[1].merge, runs: ['run-0', 'run-1']})
 const middleMissing = without(members[1])
 assert.equal(furthest(middleMissing, ok), 0)
 assert.deepEqual(advanceDecision(middleMissing, ok, 2), {action: 'wait', missing: [reviewOf(members[1])]})
 const firstMissing = {...full, checks: full.checks.slice(1)}
 assert.equal(furthest(firstMissing, ok), -1)
 assert.deepEqual(advanceDecision(firstMissing, ok, 2), {action: 'wait', missing: [checkOf(members[0])]})
 assert.throws(() => advanceDecision(full, ok, 3), RangeError)
 assert.throws(() => requirements(full, -1), RangeError)
 assert.throws(() => requirements(full, 0.5), RangeError)
})

test('mode tip needs the batch review for two members and none for one', () => {
 const two = chain(2)
 const tip = two[1].merge
 const batch: Requirement = {kind: 'review', scope: 'batch', target: tip, base: BASE, floor: ''}
 const e = tipComplete(two)
 assert.deepEqual(requirements(e, 1), [{kind: 'check', target: tip, base: BASE}, reviewOf(two[0]), reviewOf(two[1]), batch])
 assert.deepEqual(advanceDecision(e, ok, 1), {action: 'advance', to: tip, runs: ['run-0', 'run-1']})
 assert.equal(furthest(e, ok), 1)
 const noBatch = {...e, reviews: e.reviews.filter(r => r.scope === 'member')}
 assert.deepEqual(advanceDecision(noBatch, ok, 1), {action: 'wait', missing: [batch]})
 assert.equal(furthest(noBatch, ok), -1)
 // Member checks do not stand in for the tip check.
 const memberChecks = {...e, checks: two.map(m => check(m.merge, m.parent))}
 assert.deepEqual(advanceDecision(memberChecks, ok, 1), {action: 'wait', missing: [{kind: 'check', target: tip, base: BASE}]})
 // Only the last index can qualify, even when the first prefix is fully evidenced.
 const firstOnly = {...noBatch, checks: [check(two[0].merge, BASE)]}
 assert.equal(advanceDecision(firstOnly, ok, 0).action, 'advance')
 assert.equal(furthest(firstOnly, ok), -1)
 const one = tipComplete(chain(1))
 assert.deepEqual(requirements(one, 0), [{kind: 'check', target: one.members[0].merge, base: BASE}, reviewOf(one.members[0])])
 assert.equal(furthest(one, ok), 0)
})

test('one member with floor max makes the batch review require max', () => {
 const members = chain(3, ['', 'max', 'low'])
 const tip = members[2].merge
 const batch: Requirement = {kind: 'review', scope: 'batch', target: tip, base: BASE, floor: 'max'}
 const low = tipComplete(members, 'high')
 assert.deepEqual(requirements(low, 2).at(-1), batch)
 assert.deepEqual(advanceDecision(low, ok, 2), {action: 'wait', missing: [batch]})
 assert.equal(furthest(low, ok), -1)
 assert.deepEqual(advanceDecision(tipComplete(members, 'max'), ok, 2), {action: 'advance', to: tip, runs: ['run-0', 'run-1', 'run-2']})
 // Without a sensitive member the batch floor is the highest remaining one.
 assert.equal(requirements(tipComplete(chain(2, ['low', 'medium'])), 1).at(-1)?.floor, 'medium')
})

test('shrink keeps the prefix member approvals and drops the old tip evidence', () => {
 const members = chain(3)
 const e = tipComplete(members)
 const s = shrink(e, 2)
 assert.deepEqual(
  s.members.map(m => m.run),
  ['run-0', 'run-1']
 )
 assert.deepEqual(s.reviews, [review(members[0].merge, members[0].parent), review(members[1].merge, members[1].parent)])
 assert.deepEqual(s.checks, [])
 assert.deepEqual(advanceDecision(s, ok, 1), {
  action: 'wait',
  missing: [
   {kind: 'check', target: members[1].merge, base: BASE},
   {kind: 'review', scope: 'batch', target: members[1].merge, base: BASE, floor: ''}
  ]
 })
 // The input is untouched and the copy shares no members.
 assert.equal(e.members.length, 3)
 assert.equal(e.reviews.length, 4)
 s.members[0].files.push('changed.ts')
 assert.deepEqual(e.members[0].files, ['src/f0.ts'])
 // Mode 'each' keeps the prefix's checks and reviews and drops the rest.
 const each = shrink(eachComplete(members), 1)
 assert.deepEqual(each.checks, [check(members[0].merge, members[0].parent)])
 assert.deepEqual(each.reviews, [review(members[0].merge, members[0].parent)])
 assert.deepEqual(advanceDecision(each, ok, 0), {action: 'advance', to: members[0].merge, runs: ['run-0']})
 assert.deepEqual(shrink(e, 0).members, [])
 assert.throws(() => shrink(e, -1), RangeError)
})

test('rebased drops every check and review', () => {
 const members = chain(2)
 const e = eachComplete(members)
 const r = rebased(e)
 assert.deepEqual(r.checks, [])
 assert.deepEqual(r.reviews, [])
 assert.deepEqual(r.members, members)
 assert.notEqual(r.members[0], members[0])
 assert.equal(e.checks.length, 2)
 assert.deepEqual(advanceDecision(r, ok, 1), {action: 'wait', missing: [checkOf(members[0]), reviewOf(members[0]), checkOf(members[1]), reviewOf(members[1])]})
 assert.equal(furthest(r, ok), -1)
})

test('broken chains, duplicate runs and malformed ids are rejected', () => {
 const [a, b] = chain(2)
 const cases: {name: string; e: Evidence}[] = [
  {name: 'no members', e: evidence([], 'each')},
  {name: 'first parent is not the base', e: evidence([{...a, parent: OTHER}], 'each')},
  {name: 'second parent is not the first merge', e: evidence([a, {...b, parent: a.commit}], 'each')},
  {name: 'members out of order', e: evidence([b, a], 'each')},
  {name: 'duplicate run', e: evidence([a, {...b, run: a.run}], 'each')},
  {name: 'duplicate merge', e: evidence([a, {...b, parent: a.merge, merge: a.merge}], 'each')},
  {name: 'merge equals the base', e: evidence([{...a, merge: BASE}], 'each')},
  {name: 'blank run', e: evidence([{...a, run: ''}], 'each')},
  {name: 'uppercase id', e: evidence([{...a, commit: a.commit.toUpperCase()}], 'each')},
  {name: 'short id', e: evidence([{...a, commit: hex(0xc0, 39)}], 'each')},
  {name: '41-character id', e: evidence([{...a, commit: hex(0xc0, 41)}], 'each')},
  {name: 'non-hex id', e: evidence([{...a, commit: `g${hex(0xc0, 39)}`}], 'each')},
  {name: 'malformed merge', e: evidence([{...a, merge: 'HEAD'}], 'each')},
  {name: 'unknown floor', e: evidence([{...a, floor: 'huge'}], 'each')}
 ]
 for (const c of cases) {
  const e = {...c.e, checks: c.e.members.map(m => check(m.merge, m.parent)), reviews: c.e.members.map(m => review(m.merge, m.parent))}
  assert.equal(chainOk(e), false, c.name)
  assert.deepEqual(advanceDecision(e, ok, 0), {action: 'reject', culprits: [...new Set(e.members.map(m => m.run))]}, c.name)
  assert.equal(furthest(e, ok), -1, c.name)
 }
 // A malformed base is rejected even when the observed head matches it.
 const badBase = {...eachComplete([{...a, parent: 'main'}]), base: 'main'}
 assert.equal(chainOk(badBase), false)
 assert.deepEqual(advanceDecision(badBase, {...ok, head: 'main'}, 0), {action: 'reject', culprits: ['run-0']})
 // 64-character ids are accepted.
 const long: Member = {...a, commit: hex(0xc0, 64), merge: hex(0xe0, 64), parent: hex(0xb0, 64)}
 const sha256 = {...eachComplete([long]), base: long.parent}
 assert.equal(chainOk(sha256), true)
 assert.equal(advanceDecision(sha256, {...ok, head: long.parent}, 0).action, 'advance')
})

test('no combination advances unless the exact pair is checked and independently reviewed at the floor on an unmoved base', () => {
 const [m] = chain(1, ['max'])
 const checks: [string, CheckEvidence[], boolean][] = [
  ['none', [], false],
  ['exact', [check(m.merge, m.parent)], true],
  ['failed', [check(m.merge, m.parent, 'failed')], false],
  ['other target', [check(OTHER, m.parent)], false],
  ['other base', [check(m.merge, OTHER)], false]
 ]
 const good = review(m.merge, m.parent, {effort: 'max'})
 const reviews: [string, ReviewEvidence[], boolean][] = [
  ['none', [], false],
  ['exact', [good], true],
  ['under floor', [{...good, effort: 'xhigh'}], false],
  ['other target', [{...good, target: OTHER}], false],
  ['other base', [{...good, base: OTHER}], false],
  ['batch scope', [{...good, scope: 'batch'}], false],
  ['builder role', [{...good, reviewerRole: 'Builder'}], false],
  ['main run', [{...good, reviewerMain: true}], false],
  ['own run', [{...good, reviewer: m.run}], false],
  ['rejected', [{...good, verdict: 'rejected'}], false],
  ['approved and rejected', [good, {...good, verdict: 'rejected', reviewer: 'reviewer-2'}], false]
 ]
 const observed: [string, Observed, boolean][] = [
  ['ok', ok, true],
  ['moved', {...ok, head: OTHER}, false],
  ['dirty', {...ok, clean: false}, false],
  ['branch', {...ok, branch: 'other'}, false]
 ]
 for (const mode of ['each', 'tip'] as const) {
  for (const [checkName, checkList, checkGood] of checks) {
   for (const [reviewName, reviewList, reviewGood] of reviews) {
    for (const [observedName, seen, seenGood] of observed) {
     const e = evidence([m], mode, checkList, reviewList)
     const name = `${mode} / ${checkName} / ${reviewName} / ${observedName}`
     const expected = checkGood && reviewGood && seenGood
     assert.equal(advanceDecision(e, seen, 0).action === 'advance', expected, name)
     assert.equal(furthest(e, seen), expected ? 0 : -1, name)
    }
   }
  }
 }
})
