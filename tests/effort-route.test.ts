import test from 'node:test'
import assert from 'node:assert/strict'
import {profiles} from '../engine/coordinator/core.ts'
import {EFFORTS} from '../src/shared/contract.ts'
import {DELIVERY_DEFAULTS, ROUTE_RULES, ROUTE_SOURCES, effortRank, readRoute} from '../src/shared/delivery.ts'
import {
 DEFAULT_TABLE,
 chooseReviewer,
 describeRoute,
 reportedMismatch,
 reviewerCandidates,
 routeEffort,
 ruleFor,
 sensitiveAreas
} from '../src/shared/effort-route.ts'
import type {EffortTable, RouteInput, RouteResult, SourcedRoute} from '../src/shared/effort-route.ts'

const ALL = [...EFFORTS]
const TEAM = {model: 'claude-opus', effort: 'medium'}

function input(extra: Partial<RouteInput>): RouteInput {
 return {enabled: false, rule: 'implementation', table: DEFAULT_TABLE, team: TEAM, levels: ALL, ...extra}
}

// The fields that decide a run, as a fresh object so assertions never narrow the result.
function picked(result: RouteResult) {
 return {model: result.model, effort: result.effort, source: result.record.source, blocked: result.blocked, mismatch: result.record.mismatch}
}

test('the default table holds the delivery default values', () => {
 assert.deepEqual({...DEFAULT_TABLE}, {'routine-review': 'medium', implementation: 'high', qa: 'high', architecture: 'max', 'sensitive-review': 'max'})
 assert.deepEqual({...DEFAULT_TABLE}, {...DELIVERY_DEFAULTS.effort.table})
 assert.ok(Object.isFrozen(DEFAULT_TABLE))
})

test('each sensitive area fires for representative paths of this repository', () => {
 const cases: [string, string[]][] = [
  ['engine/git/git2.ts', ['git-advancement']],
  ['engine/git/publishing.ts', ['git-advancement', 'publication']],
  ['engine/coordinator/control.ts', ['git-advancement']],
  ['engine/providers/runtime.ts', ['sandbox']],
  ['backup/restore.mjs', ['data-recovery']],
  ['integrations/remote/desktop.ts', ['git-advancement']],
  ['engine\\Git\\Git2.ts', ['git-advancement']],
  ['./engine/sandbox/check.ts', ['sandbox']],
  ['engine/coordinator/approvals.ts', ['permissions']],
  ['src/features/settings/Policy.tsx', ['permissions']],
  ['engine/coordinator/permissions.ts', ['permissions']],
  ['engine/remote/pairing.ts', ['credentials']],
  ['engine/providers/oauth.ts', ['sandbox', 'credentials']],
  ['engine/vault/secrets.ts', ['credentials']],
  ['.env.local', ['credentials']],
  ['engine/store/dpapi.ts', ['credentials']],
  ['engine/coordinator/store.ts', ['data-recovery']],
  ['scripts/migrate-db.mjs', ['data-recovery']],
  ['engine/data/sqlite.ts', ['data-recovery']],
  ['engine/coordinator/worktrees.ts', ['git-advancement']],
  ['engine/coordinator/merge-queue.ts', ['git-advancement']],
  ['engine/git', ['git-advancement']],
  ['engine/git/*', ['git-advancement']],
  ['wrangler.toml', ['publication']],
  ['scripts/deploy.mjs', ['publication']],
  ['scripts/release.mjs', ['publication']]
 ]
 for (const [path, areas] of cases) assert.deepEqual(sensitiveAreas({paths: [path]}), areas, path)
})

test('neutral paths are not sensitive', () => {
 for (const path of ['README.md', 'src/styles/ui.css', 'tests/estimate.test.ts', 'src/app/client.tsx', 'docs/git.md', 'src/providers.ts', '', '/']) {
  assert.deepEqual(sensitiveAreas({paths: [path]}), [], path)
 }
 assert.deepEqual(sensitiveAreas({paths: []}), [])
})

test('areas come back in SENSITIVE_AREAS order without duplicates', () => {
 const paths = ['scripts/release.mjs', 'engine/git/git2.ts', 'engine/git/merge.ts', 'engine/coordinator/approvals.ts', 'engine/providers/runtime.ts']
 assert.deepEqual(sensitiveAreas({paths}), ['permissions', 'sandbox', 'git-advancement', 'publication'])
})

test('text matches the same words only as whole words', () => {
 assert.deepEqual(sensitiveAreas({paths: [], text: 'Fix the author list and repair the tokenizer'}), [])
 assert.deepEqual(sensitiveAreas({paths: [], text: 'Rotate the OAuth token and update approval prompts'}), ['permissions', 'credentials'])
 assert.deepEqual(sensitiveAreas({paths: [], text: 'Publish the release after the merge'}), ['git-advancement', 'publication'])
 assert.deepEqual(sensitiveAreas({paths: [], text: 'Write the integration test for SQLite migrations'}), ['data-recovery', 'git-advancement'])
 assert.deepEqual(sensitiveAreas({paths: [], text: 'Keep tokens out of the .env file'}), ['credentials'])
 assert.deepEqual(sensitiveAreas({paths: ['README.md'], text: 'Restyle the sandbox badge'}), ['sandbox'])
})

test('text matches inflected forms, including a dropped e and -ies', () => {
 assert.deepEqual(sensitiveAreas({paths: [], text: 'Stop releasing on merging'}), ['git-advancement', 'publication'])
 assert.deepEqual(sensitiveAreas({paths: [], text: 'Restoring the database'}), ['data-recovery'])
 assert.deepEqual(sensitiveAreas({paths: [], text: 'Approving the change'}), ['permissions'])
 assert.deepEqual(sensitiveAreas({paths: [], text: 'Update the policies'}), ['permissions'])
 const past = sensitiveAreas({paths: [], text: 'Merged, released, restored and approved'})
 assert.deepEqual(past, ['permissions', 'data-recovery', 'git-advancement', 'publication'])
 assert.deepEqual(sensitiveAreas({paths: [], text: 'Merges, releases and worktrees'}), ['git-advancement', 'publication'])
 assert.deepEqual(sensitiveAreas({paths: [], text: 'Sandboxed tokens, deployed and publishing'}), ['sandbox', 'credentials', 'publication'])
 assert.deepEqual(sensitiveAreas({paths: [], text: 'Recovery after a deployment'}), ['data-recovery', 'publication'])
 assert.deepEqual(sensitiveAreas({paths: [], text: 'Authentication for the publication'}), ['credentials', 'publication'])
 assert.deepEqual(sensitiveAreas({paths: [], text: 'Emerging releasers and policyholders'}), [])
})

test('configured paths add configured for the entry itself and anything below it', () => {
 assert.deepEqual(sensitiveAreas({paths: ['engine/coordinator/estimate.ts'], configured: ['engine/coordinator/estimate.ts']}), ['configured'])
 assert.deepEqual(sensitiveAreas({paths: ['src/billing/invoice.ts'], configured: ['src/billing']}), ['configured'])
 assert.deepEqual(sensitiveAreas({paths: ['SRC\\Billing\\Invoice.ts'], configured: ['src/billing/']}), ['configured'])
 assert.deepEqual(sensitiveAreas({paths: ['src/billing-old/invoice.ts'], configured: ['src/billing']}), [])
 assert.deepEqual(sensitiveAreas({paths: ['src/billing/invoice.ts'], configured: []}), [])
 assert.deepEqual(sensitiveAreas({paths: ['engine/git/git2.ts', 'src/billing/invoice.ts'], configured: ['src/billing']}), ['git-advancement', 'configured'])
})

test('an explicit flag counts as configured only when nothing else matched', () => {
 assert.deepEqual(sensitiveAreas({paths: ['README.md'], flagged: true}), ['configured'])
 assert.deepEqual(sensitiveAreas({paths: [], flagged: true}), ['configured'])
 assert.deepEqual(sensitiveAreas({paths: ['engine/git/git2.ts'], flagged: true}), ['git-advancement'])
 assert.deepEqual(sensitiveAreas({paths: ['README.md'], flagged: false}), [])
})

test('ruleFor picks a rule for every profile core.ts ships', () => {
 const expected: Record<string, string> = {
  Coordinator: 'architecture',
  Developer: 'implementation',
  Architect: 'architecture',
  Frontend: 'implementation',
  Researcher: 'implementation',
  Reviewer: 'qa',
  'QA Engineer': 'qa',
  Integrator: 'implementation',
  'Performance Engineer': 'implementation'
 }
 const shipped = profiles()
 assert.deepEqual(shipped.map(profile => profile.name).sort(), Object.keys(expected).sort())
 for (const {name, role} of shipped) {
  const rule = (review: boolean, batch: boolean, sensitive: boolean) => ruleFor({role, profile: name, review, batch, sensitive})
  assert.equal(rule(false, false, false), expected[name], name)
  assert.equal(rule(false, true, true), expected[name], name)
  assert.equal(rule(true, false, false), 'routine-review', name)
  assert.equal(rule(true, false, true), 'sensitive-review', name)
  assert.equal(rule(true, true, false), 'batch-review', name)
  assert.equal(rule(true, true, true), 'batch-review', name)
  for (const review of [false, true]) assert.ok(ROUTE_RULES.includes(rule(review, false, false)))
 }
})

test('with enabled false and no floor the route is exactly the 3.7 route for pin, task and team', () => {
 for (const rule of ROUTE_RULES) {
  for (const levels of [ALL, ['low', 'high'], []]) {
   for (const source of ['pin', 'task'] as const) {
    const result = routeEffort(input({rule, levels, explicit: {model: 'claude-sonnet', effort: 'ultra', source}}))
    assert.deepEqual(picked(result), {model: 'claude-sonnet', effort: 'ultra', source, blocked: undefined, mismatch: undefined})
    assert.equal('blocked' in result, false)
   }
   const team = routeEffort(input({rule, levels}))
   assert.deepEqual(picked(team), {model: 'claude-opus', effort: 'medium', source: 'team', blocked: undefined, mismatch: undefined})
   const blank = routeEffort(input({rule, levels, team: {model: 'claude-opus', effort: ''}, floor: ''}))
   assert.deepEqual(picked(blank), {model: 'claude-opus', effort: '', source: 'team', blocked: undefined, mismatch: undefined})
  }
 }
})

test('with enabled true the table applies only without an explicit choice', () => {
 const table: EffortTable = {'routine-review': 'low', implementation: 'medium', qa: 'high', architecture: 'xhigh', 'sensitive-review': 'ultra'}
 for (const rule of ['routine-review', 'implementation', 'qa', 'architecture', 'sensitive-review'] as const) {
  const result = routeEffort(input({enabled: true, rule, table}))
  assert.deepEqual(picked(result), {model: 'claude-opus', effort: table[rule], source: 'adaptive', blocked: undefined, mismatch: undefined})
  assert.deepEqual(readRoute(result.record), {rule, source: 'adaptive', effort: table[rule]})
  for (const source of ['pin', 'task'] as const) {
   const explicit = routeEffort(input({enabled: true, rule, table, explicit: {model: 'claude-sonnet', effort: 'medium', source}}))
   assert.deepEqual(picked(explicit), {model: 'claude-sonnet', effort: 'medium', source, blocked: undefined, mismatch: undefined})
  }
 }
 assert.equal(routeEffort(input({enabled: true, rule: 'batch-review', table})).effort, 'low')
 assert.equal(routeEffort(input({enabled: true, rule: 'batch-review', table, floor: 'medium'})).effort, 'ultra')
 assert.equal(routeEffort(input({enabled: true, rule: 'architecture'})).effort, 'max')
})

test('an offered level above an unoffered table value is used without a mismatch', () => {
 const result = routeEffort(input({enabled: true, rule: 'routine-review', levels: ['low', 'high', 'max']}))
 assert.deepEqual(picked(result), {model: 'claude-opus', effort: 'high', source: 'adaptive', blocked: undefined, mismatch: undefined})
})

test('a floor raises a pinned reviewer and never lowers it', () => {
 const raised = routeEffort(input({rule: 'sensitive-review', explicit: {model: 'claude-sonnet', effort: 'medium', source: 'pin'}, floor: 'max'}))
 assert.deepEqual(picked(raised), {model: 'claude-sonnet', effort: 'max', source: 'pin', blocked: undefined, mismatch: undefined})
 assert.equal(raised.record.floor, 'max')
 const kept = routeEffort(input({rule: 'sensitive-review', explicit: {model: 'claude-sonnet', effort: 'ultra', source: 'pin'}, floor: 'high'}))
 assert.deepEqual(picked(kept), {model: 'claude-sonnet', effort: 'ultra', source: 'pin', blocked: undefined, mismatch: undefined})
 const team = routeEffort(input({rule: 'sensitive-review', floor: 'xhigh'}))
 assert.deepEqual(picked(team), {model: 'claude-opus', effort: 'xhigh', source: 'team', blocked: undefined, mismatch: undefined})
})

test('an unmet floor blocks and names the effort instead of downgrading', () => {
 const levels = ['low', 'medium', 'high']
 const pinned = routeEffort(input({rule: 'sensitive-review', levels, explicit: {model: 'claude-sonnet', effort: 'medium', source: 'pin'}, floor: 'max'}))
 assert.match(pinned.blocked ?? '', /\bmax effort\b/)
 assert.match(pinned.blocked ?? '', /does not offer it/)
 assert.equal(pinned.model, 'claude-sonnet')
 assert.notEqual(pinned.effort, 'high')
 assert.equal(pinned.record.mismatch, undefined)
 const adaptive = routeEffort(input({enabled: true, rule: 'sensitive-review', levels: ['low', 'xhigh'], floor: 'max'}))
 assert.match(adaptive.blocked ?? '', /\bmax effort\b/)
 const unknown = routeEffort(input({rule: 'sensitive-review', floor: 'C:/Users/me/secret'}))
 assert.ok(unknown.blocked)
 assert.doesNotMatch(unknown.blocked ?? '', /secret|users/i)
})

test('an explicit effort the model does not offer blocks with enabled true and no floor', () => {
 for (const source of ['pin', 'task'] as const) {
  const result = routeEffort(input({enabled: true, levels: ['low', 'high'], explicit: {model: 'claude-sonnet', effort: 'max', source}}))
  assert.equal(result.blocked, 'This run needs max effort, but the chosen model does not offer it or any higher level.')
  assert.equal(result.model, 'claude-sonnet')
  assert.equal(result.effort, 'max')
  assert.equal(result.record.source, source)
  assert.equal(result.record.mismatch, undefined)
 }
})

test('sensitive areas are kept on the record in SENSITIVE_AREAS order without duplicates', () => {
 const result = routeEffort(input({enabled: true, rule: 'sensitive-review', floor: 'max', sensitive: ['publication', 'git-advancement', 'publication']}))
 assert.equal(result.blocked, undefined)
 assert.deepEqual(result.record.sensitive, ['git-advancement', 'publication'])
 assert.deepEqual(readRoute(result.record), result.record)
 assert.deepEqual(describeRoute(result.record), {
  label: 'Max · sensitive review · adaptive',
  detail: 'Max required for a sensitive change: Git advancement, publication'
 })
 const off = routeEffort(input({sensitive: ['sandbox']}))
 assert.deepEqual(off.record.sensitive, ['sandbox'])
 assert.equal(routeEffort(input({sensitive: []})).record.sensitive, undefined)
})

test('an unmet table value records a mismatch and never blocks', () => {
 const result = routeEffort(input({enabled: true, rule: 'architecture', levels: ['low', 'medium', 'high', 'xhigh']}))
 assert.deepEqual(picked(result), {
  model: 'claude-opus',
  effort: 'xhigh',
  source: 'adaptive',
  blocked: undefined,
  mismatch: {wanted: 'max', used: 'xhigh', why: 'not-offered'}
 })
 assert.deepEqual(readRoute(result.record), result.record)
 for (const rule of ROUTE_RULES) {
  for (const levels of [['low'], ['medium'], ['low', 'medium'], []]) {
   assert.equal(routeEffort(input({enabled: true, rule, levels})).blocked, undefined, `${rule} ${levels.join(',')}`)
  }
 }
})

test('no result is lower than an explicit choice or a floor, and the model never changes', () => {
 const levelSets = [ALL, ['low', 'medium', 'high'], ['high'], ['max', 'ultra'], ['medium', 'xhigh'], []]
 for (const enabled of [false, true]) {
  for (const levels of levelSets) {
   for (const floor of [undefined, ...EFFORTS]) {
    for (const effort of EFFORTS) {
     for (const source of ['pin', 'task'] as const) {
      const result = routeEffort(input({enabled, levels, floor, explicit: {model: 'claude-sonnet', effort, source}}))
      const name = `${enabled} ${levels.join(',')} ${floor} ${effort} ${source}`
      assert.equal(result.model, 'claude-sonnet', name)
      assert.equal(result.record.source, source, name)
      assert.ok(effortRank(result.effort) >= effortRank(effort), name)
      if (floor !== undefined) assert.ok(effortRank(result.effort) >= effortRank(floor), name)
      if (result.blocked === undefined && (enabled || floor !== undefined) && levels.length) assert.ok(levels.includes(result.effort), name)
     }
    }
   }
  }
 }
})

test('chooseReviewer prefers the pinned reviewer and falls back to the current team only when the pinned model cannot meet the floor', () => {
 const offered = new Map<string, readonly string[]>([
  ['claude-sonnet', ['low', 'medium', 'high']],
  ['claude-opus', ['low', 'medium', 'high', 'xhigh', 'max']]
 ])
 const levelsOf = (model: string) => offered.get(model) ?? []
 const pinned: SourcedRoute = {model: 'claude-sonnet', effort: 'high', source: 'pin'}
 const current: SourcedRoute = {model: 'claude-opus', effort: 'high', source: 'team'}
 const candidates = reviewerCandidates({pinned, current})
 assert.deepEqual(candidates, [
  {model: 'claude-sonnet', effort: 'high', source: 'pin', team: 'pinned'},
  {model: 'claude-opus', effort: 'high', source: 'team', team: 'current'}
 ])
 assert.deepEqual(reviewerCandidates({pinned, current: {...pinned, source: 'team'}}), [{model: 'claude-sonnet', effort: 'high', source: 'pin', team: 'pinned'}])
 assert.deepEqual(reviewerCandidates({pinned: null, current}), [{model: 'claude-opus', effort: 'high', source: 'team', team: 'current'}])
 assert.deepEqual(reviewerCandidates({}), [])
 assert.equal(chooseReviewer(candidates, undefined, levelsOf)?.team, 'pinned')
 assert.equal(chooseReviewer(candidates, 'high', levelsOf)?.team, 'pinned')
 assert.equal(chooseReviewer(candidates, 'xhigh', levelsOf)?.team, 'current')
 assert.equal(chooseReviewer(candidates, 'max', levelsOf)?.model, 'claude-opus')
 assert.equal(chooseReviewer(candidates, 'ultra', levelsOf), null)
 assert.equal(chooseReviewer(candidates, 'not-an-effort', levelsOf), null)
 assert.equal(chooseReviewer([], 'low', levelsOf), null)
 const own = new Set(candidates.map(candidate => candidate.model))
 for (const floor of EFFORTS) {
  const chosen = chooseReviewer(candidates, floor, levelsOf)
  if (chosen) assert.ok(own.has(chosen.model), floor)
 }
})

test('reportedMismatch records only a known effort that differs from the request', () => {
 assert.deepEqual(reportedMismatch('high', 'medium'), {wanted: 'high', used: 'medium', why: 'reported'})
 assert.equal(reportedMismatch('high', 'high'), null)
 assert.equal(reportedMismatch('high', undefined), null)
 assert.equal(reportedMismatch('high', ''), null)
 assert.equal(reportedMismatch('high', 'C:/Users/me/secret'), null)
})

test('describeRoute builds the label and detail from the enumerated fields', () => {
 assert.equal(describeRoute({rule: 'implementation', source: 'adaptive', effort: 'high'}).label, 'High · implementation · adaptive')
 assert.deepEqual(describeRoute({rule: 'sensitive-review', source: 'pin', effort: 'max', floor: 'max', sensitive: ['git-advancement', 'publication']}), {
  label: 'Max · sensitive review · pinned',
  detail: 'Max required for a sensitive change: Git advancement, publication'
 })
 const mismatch = describeRoute({rule: 'architecture', source: 'adaptive', effort: 'xhigh', mismatch: {wanted: 'max', used: 'xhigh', why: 'not-offered'}})
 assert.match(mismatch.detail, /Max wanted, but the model does not offer it, so Extra high was used/)
 const reported = describeRoute({rule: 'qa', source: 'task', effort: 'high', mismatch: {wanted: 'high', used: 'low', why: 'reported'}})
 assert.match(reported.detail, /High requested, but the provider reported Low/)
 for (const rule of ROUTE_RULES) {
  for (const source of ROUTE_SOURCES) {
   for (const effort of EFFORTS) {
    const {label, detail} = describeRoute({rule, source, effort})
    assert.doesNotMatch(`${label} ${detail}`, /undefined|Unknown/, `${rule} ${source} ${effort}`)
   }
  }
 }
})

test('describeRoute never echoes free text', () => {
 const secret = 'C:/Users/me/secret-token'
 const values: unknown[] = [
  {rule: 'implementation', source: 'adaptive', effort: secret},
  {rule: secret, source: 'adaptive', effort: 'high'},
  {rule: 'implementation', source: secret, effort: 'high'},
  {rule: 'implementation', source: 'adaptive', effort: 'high', floor: secret},
  {rule: 'implementation', source: 'adaptive', effort: 'high', sensitive: [secret]},
  {rule: 'implementation', source: 'adaptive', effort: 'high', mismatch: {wanted: secret, used: 'high', why: 'reported'}},
  {rule: 'implementation', source: 'adaptive', effort: 'high', mismatch: {wanted: 'max', used: 'high', why: secret}},
  {rule: 'implementation', source: 'adaptive', effort: 'high', note: secret},
  secret,
  null,
  undefined
 ]
 for (const [index, value] of values.entries()) {
  const text = JSON.stringify(describeRoute(value))
  assert.doesNotMatch(text, /secret|users/i, `value ${index}`)
 }
 assert.equal(describeRoute(secret).label, 'Unknown route')
})
