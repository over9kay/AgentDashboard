import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import {reconcileRun, type ReconcileRun, type ReconcileSeen, type ReconcileState} from '../engine/coordinator/reconcile.ts'

const builder: ReconcileRun = {id: 'run-1', role: 'Builder', status: 'Interrupted'}
const seen: ReconcileSeen = {head: 'h1', clean: true, merged: null, worktree: 'present', branchExists: true, publishing: false, published: []}
const states: ReconcileState[] = ['merged', 'merged-unrecorded', 'integration-pending', 'work-pending', 'lost', 'not-applicable']

test('runs that are not interrupted workers are not reconciled', () => {
 const runs: ReconcileRun[] = [
  {...builder, status: 'Running'},
  {...builder, status: 'Failed', merge: 'm1'},
  {...builder, status: 'Succeeded'},
  {id: 'run-2', role: 'Builder', status: ''},
  {...builder, role: 'Coordinator'},
  {...builder, role: 'Verification', commit: 'c1'},
  {...builder, role: 'Coordinator', merge: 'm1'}
 ]
 for (const run of runs) {
  const r = reconcileRun(run, {...seen, merged: 'm1', publishing: true})
  assert.equal(r.state, 'not-applicable', JSON.stringify(run))
  assert.deepEqual(r.actions, [], JSON.stringify(run))
  assert.equal(r.fresh, false)
 }
})

test('a recorded merge is merged and publishes once only when needed', () => {
 const run = {...builder, merge: 'm1', commit: 'c1'}
 assert.deepEqual(reconcileRun(run, seen), {state: 'merged', actions: [], fresh: false, note: reconcileRun(run, seen).note})
 assert.deepEqual(reconcileRun(run, {...seen, publishing: true}).actions, ['publish-once'])
 assert.deepEqual(reconcileRun(run, {...seen, publishing: true, published: ['m1']}).actions, [])
 assert.deepEqual(reconcileRun(run, {...seen, publishing: true, published: ['other']}).actions, ['publish-once'])
 assert.deepEqual(reconcileRun(run, {...seen, publishing: false, published: ['other']}).actions, [])
 // The recorded merge wins over everything Git or the worktree shows.
 for (const worktree of ['present', 'missing', 'dirty'] as const) {
  const r = reconcileRun({...run, cleaned: true}, {...seen, worktree, merged: 'm1', clean: false})
  assert.equal(r.state, 'merged')
  assert.deepEqual(r.actions, [])
 }
 assert.equal(reconcileRun({...run, role: 'Reviewer'}, seen).state, 'merged')
})

test('a merge Git already shows is recorded and never repeated', () => {
 // seen.merged is the run's merge commit on the target branch, which is how publication records are keyed,
 // so it differs from the builder's own commit.
 const run = {...builder, commit: 'c1'}
 const r = reconcileRun(run, {...seen, merged: 'm2'})
 assert.equal(r.state, 'merged-unrecorded')
 assert.deepEqual(r.actions, ['record-merge'])
 assert.equal(r.fresh, false)
 assert.deepEqual(reconcileRun(run, {...seen, merged: 'm2', publishing: true}).actions, ['record-merge', 'publish-once'])
 assert.deepEqual(reconcileRun(run, {...seen, merged: 'm2', publishing: true, published: ['m2']}).actions, ['record-merge'])
 // A record for the builder commit is not a record for the merge commit.
 assert.deepEqual(reconcileRun(run, {...seen, merged: 'm2', publishing: true, published: ['c1']}).actions, ['record-merge', 'publish-once'])
 for (const worktree of ['present', 'missing', 'dirty'] as const)
  assert.deepEqual(reconcileRun({...run, cleaned: true}, {...seen, merged: 'm2', worktree, clean: false}).actions, ['record-merge'])
 assert.equal(reconcileRun({...builder, role: 'Reviewer'}, {...seen, merged: 'm2'}).state, 'merged-unrecorded')
})

test('a committed builder with a clean worktree retries integration with fresh evidence', () => {
 const r = reconcileRun({...builder, commit: 'c1', checkStatus: 'passed', reviewStatus: 'approved'}, seen)
 assert.equal(r.state, 'integration-pending')
 assert.deepEqual(r.actions, ['discard-evidence', 'retry-integration'])
 assert.equal(r.fresh, true)
})

test('unfinished work resumes with fresh evidence', () => {
 const cases: [ReconcileRun, ReconcileSeen][] = [
  [
   {...builder, commit: 'c1'},
   {...seen, worktree: 'dirty', clean: false}
  ],
  [
   {...builder, commit: 'c1'},
   {...seen, clean: false}
  ],
  [builder, seen],
  [{...builder, commit: ''}, seen],
  [builder, {...seen, worktree: 'dirty', clean: false}],
  [
   {...builder, role: 'Reviewer'},
   {...seen, worktree: 'missing'}
  ],
  [{...builder, role: 'QA', cleaned: true}, seen]
 ]
 for (const [run, s] of cases) {
  const r = reconcileRun(run, s)
  assert.equal(r.state, 'work-pending', JSON.stringify([run, s]))
  assert.deepEqual(r.actions, ['discard-evidence', 'resume-work'])
  assert.equal(r.fresh, true)
 }
})

test('a builder whose worktree is missing or cleaned with nothing merged is lost', () => {
 const cases: [ReconcileRun, ReconcileSeen][] = [
  [
   {...builder, commit: 'c1'},
   {...seen, worktree: 'missing'}
  ],
  [builder, {...seen, worktree: 'missing', branchExists: false}],
  [{...builder, commit: 'c1', cleaned: true}, seen],
  [
   {...builder, cleaned: true},
   {...seen, worktree: 'dirty', clean: false}
  ]
 ]
 for (const [run, s] of cases) {
  const r = reconcileRun(run, s)
  assert.equal(r.state, 'lost', JSON.stringify([run, s]))
  assert.deepEqual(r.actions, ['inspect'])
  assert.equal(r.fresh, true)
 }
})

test('a stored run without a role is inspected, never resumed, unless a merge is known', () => {
 for (const role of [undefined, null, '', ' ', 7]) {
  const run: ReconcileRun = {...builder, commit: 'c1'}
  Object.assign(run, {role})
  const r = reconcileRun(run, seen)
  assert.equal(r.state, 'lost', String(role))
  assert.deepEqual(r.actions, ['inspect'])
  assert.equal(r.fresh, true)
  assert.equal(reconcileRun({...run, merge: 'm1'}, seen).state, 'merged', String(role))
  assert.deepEqual(reconcileRun(run, {...seen, merged: 'm2'}).actions, ['record-merge'], String(role))
 }
})

test('no input repeats a merge, records it twice or publishes an existing record', () => {
 const roles = ['Builder', 'Reviewer', 'Coordinator', 'Verification', '']
 const statuses = ['Interrupted', 'Failed']
 const tips = [undefined, '', 'm1']
 const commits = [undefined, 'c1']
 const notes = new Map<ReconcileState, string>()
 let count = 0
 for (const role of roles)
  for (const status of statuses)
   for (const merge of tips)
    for (const commit of commits)
     for (const cleaned of [false, true])
      for (const merged of [null, 'm2'])
       for (const worktree of ['present', 'missing', 'dirty'] as const)
        for (const clean of [false, true])
         for (const publishing of [false, true])
          for (const published of [[], ['m1'], ['m2'], ['c1'], ['m1', 'm2', 'c1']]) {
           const run: ReconcileRun = {id: 'secret-run-id', role, status, merge, commit, cleaned, main: 'main', candidate: 'cand'}
           const s: ReconcileSeen = {head: 'h1', clean, merged, worktree, branchExists: true, publishing, published}
           const r = reconcileRun(run, s)
           const label = JSON.stringify([run, s])
           count++
           assert.ok(states.includes(r.state), label)
           assert.equal(r.actions.filter(a => a === 'record-merge').length <= 1, true, label)
           assert.equal(r.actions.filter(a => a === 'publish-once').length <= 1, true, label)
           assert.equal(new Set(r.actions).size, r.actions.length, label)
           if (merge || merged) {
            assert.ok(!r.actions.includes('retry-integration'), label)
            assert.ok(!r.actions.includes('resume-work'), label)
            assert.ok(!r.actions.includes('discard-evidence'), label)
           }
           if (merge && r.state !== 'not-applicable') assert.ok(!r.actions.includes('record-merge'), label)
           if (r.actions.includes('record-merge')) assert.equal(r.state, 'merged-unrecorded', label)
           if (r.actions.includes('retry-integration')) assert.ok(r.state === 'integration-pending' && !merge && !merged, label)
           if (!publishing) assert.ok(!r.actions.includes('publish-once'), label)
           if (r.actions.includes('publish-once')) {
            const tip = merge || merged
            assert.ok(tip && !published.some(p => p === tip), label)
           }
           if (r.state === 'work-pending' || r.state === 'integration-pending' || r.state === 'lost') assert.equal(r.fresh, true, label)
           if (r.state === 'merged' || r.state === 'merged-unrecorded' || r.state === 'not-applicable') assert.equal(r.fresh, false, label)
           if (r.state !== 'not-applicable' && (merge || merged)) assert.ok(r.state === 'merged' || r.state === 'merged-unrecorded', label)
           assert.doesNotMatch(r.note, /secret-run-id|c1|m1|m2|h1|cand|[\\\/]/, label)
           const known = notes.get(r.state)
           if (known === undefined) notes.set(r.state, r.note)
           else assert.equal(r.note, known, 'one fixed note per state')
           assert.deepEqual(reconcileRun(run, s), r, label + ' is deterministic')
          }
 assert.ok(count > 1000)
 assert.deepEqual([...notes.keys()].sort(), [...states].sort())
 assert.equal(new Set(notes.values()).size, states.length)
 for (const note of notes.values()) assert.match(note, /^[A-Z][^\n\r]+\.$/)
})

test('module has only type imports and no side effects', () => {
 const source = fs.readFileSync(new URL('../engine/coordinator/reconcile.ts', import.meta.url), 'utf8')
 const imports = source.split('\n').filter(l => /^\s*import\b/.test(l))
 assert.ok(imports.every(l => /^import type\b/.test(l)))
 assert.doesNotMatch(source, /\brequire\(|\bimport\(|Date\.now|Math\.random|process\.|console\./)
})
