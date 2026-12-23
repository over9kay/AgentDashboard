import assert from 'node:assert/strict'
import test from 'node:test'
import {
 bindThread,
 blockedBy,
 createPlan,
 editTask,
 migrate,
 migrateTeams,
 mixedModels,
 pinTeam,
 pinnedTeam,
 profiles,
 project,
 promptFor,
 pruneSnapshots,
 readyTask,
 routingChoices,
 teamKey,
 teamOf,
 threadFor
} from '../engine/coordinator/core.ts'
import {presetAction} from '../engine/coordinator/team-presets.ts'

// Migrated workspaces stay untyped saved state in these tests. Callbacks type the saved records they receive.
type Profile = {name: string; role: string; prompt: string; model: string; effort: string; scope: string; minutes: number}
type Team = {model: string; effort: string; coordinator: {model: string; effort: string; mixed: boolean}; profiles: Profile[]}
type Board = {team: Team}

const A = 'gpt-6.3-astra',
 F = 'claude-fable'
const claude = ['low', 'medium', 'high', 'xhigh', 'max']
const choices = [
 {name: A, levels: [...claude, 'ultra']},
 {name: 'claude-sonnet', levels: claude},
 {name: 'claude-opus', levels: claude},
 {name: F, levels: claude},
 {name: 'gpt-6.3-sol', levels: ['low']}
]

function legacy() {
 const list: any[] = profiles()
 list.find(p => p.name === 'Developer').prompt = 'House style'
 return {
  model: A,
  effort: 'medium',
  coordinator: {model: 'claude-opus', effort: 'high', mixed: false},
  profiles: list,
  boards: [project('Alpha', 'in-memory'), project('Beta', 'in-memory')]
 }
}
const workspace = (): any => migrateTeams(migrate(legacy(), ''))

test('team migration captures Default once, gives every board an independent team and is idempotent on reload', () => {
 const plain: any = migrate(legacy(), '')
 assert.equal(plain.presets, undefined)
 const db: any = migrateTeams(plain)
 assert.equal(db, plain)
 const presets = db.presets
 assert.equal(migrateTeams(db).presets, presets)
 assert.equal(db.presets.length, 10)
 const [alpha, beta] = db.boards
 assert.deepEqual(alpha.team, db.presets[0])
 assert.deepEqual(beta.team, db.presets[0])
 assert.notEqual(alpha.team, beta.team)
 assert.notEqual(alpha.team.profiles, db.presets[0].profiles)
 assert.equal(alpha.team.profiles.find((p: Profile) => p.name === 'Developer').prompt, 'House style')
 assert.deepEqual(alpha.team.coordinator, {model: 'claude-opus', effort: 'high', mixed: false})
 alpha.team.model = 'claude-sonnet'
 // Later global edits never regenerate Default, and saved teams survive reloads unchanged.
 const saved = JSON.parse(JSON.stringify({...db, model: 'claude-fable', profiles: profiles()}))
 const carried: any = migrate(structuredClone(saved), '')
 assert.deepEqual(carried.presets, db.presets, 'plain migration carries saved presets verbatim')
 assert.deepEqual(carried.boards[0].team, db.boards[0].team)
 const reloaded: any = migrateTeams(migrate(saved, ''))
 assert.deepEqual(reloaded.presets, db.presets)
 assert.equal(reloaded.boards[0].team.model, 'claude-sonnet')
 assert.deepEqual(reloaded.boards[1].team, db.presets[0])
 const again: any = migrateTeams(migrate(JSON.parse(JSON.stringify(reloaded)), ''))
 assert.deepEqual(again.presets, reloaded.presets)
 assert.deepEqual(
  again.boards.map((b: Board) => b.team),
  reloaded.boards.map((b: Board) => b.team)
 )
})

test('legacy and new boards resolve their own team lazily without touching global settings', () => {
 const db: any = workspace()
 const before = structuredClone({model: db.model, effort: db.effort, coordinator: db.coordinator, profiles: db.profiles})
 const fresh: any = project('Fresh', 'in-memory')
 db.boards.push(fresh)
 const team = teamOf(db, fresh)
 assert.equal(fresh.team, team)
 assert.deepEqual(team, db.presets[0])
 assert.equal(teamOf(db, fresh), team)
 team.profiles.push({name: 'Writer', role: 'Builder', prompt: 'Docs', model: '', effort: '', scope: 'src/docs', minutes: 0})
 const t = editTask(db, fresh, {title: 'Docs', profile: 'Writer'})
 assert.equal(t.profile, 'Writer')
 assert.throws(() => editTask(db, db.boards[0], {title: 'Docs', profile: 'Writer'}), /worker profile/)
 // Dispatch overlap checks use the project's own profile scopes.
 fresh.runs.push({task: 'other', role: 'Builder', scope: 'src/docs/page.md', live: true})
 assert.match(blockedBy(db, fresh, {id: 'x', profile: 'Writer', depends: []}), /overlap/)
 assert.equal(blockedBy(db, db.boards[0], {id: 'x', profile: 'Developer', depends: []}), '')
 assert.deepEqual(structuredClone({model: db.model, effort: db.effort, coordinator: db.coordinator, profiles: db.profiles}), before)
})

test('run snapshots are deduplicated, immutable to later edits, shared by child runs and pruned', () => {
 const db: any = workspace()
 const b = db.boards[0]
 const key = pinTeam(b, b.team)
 assert.equal(pinTeam(b, structuredClone(b.team)), key)
 assert.equal(key, teamKey({...b.team, id: 'renamed', name: 'Other label'}), 'labels do not change the team identity')
 const parent = {id: 'build', teamId: key},
  child = {id: 'review', parentRun: 'build'},
  legacyRun = {id: 'old'}
 b.runs.push(parent, child, legacyRun)
 b.team.model = 'claude-opus'
 b.team.profiles.find((p: Profile) => p.name === 'Reviewer').prompt = 'Changed later'
 assert.notEqual(teamKey(b.team), key)
 for (const run of [parent, child]) {
  const team = pinnedTeam(db, b, run)
  assert.equal(team.model, A)
  assert.notEqual(team.profiles.find((p: Profile) => p.name === 'Reviewer').prompt, 'Changed later')
 }
 assert.equal(pinnedTeam(db, b, legacyRun), b.team, 'runs without a snapshot use the current team')
 const second = pinTeam(b, b.team)
 assert.deepEqual(Object.keys(b.snapshots).sort(), [key, second].sort())
 pruneSnapshots(b)
 assert.deepEqual(Object.keys(b.snapshots), [key])
 b.runs = []
 pruneSnapshots(b)
 assert.deepEqual(b.snapshots, {})
})

test('coordinator threads resume only with the team they were created under and stay per project', () => {
 const db: any = workspace()
 const [alpha, beta] = db.boards
 const key = teamKey(alpha.team)
 alpha.coordinatorThread = 'alpha-thread'
 assert.equal(threadFor(alpha, key), undefined, 'unbound legacy threads are not resumed')
 bindThread(alpha, 'alpha-thread', key)
 assert.equal(threadFor(alpha, key), 'alpha-thread')
 assert.equal(threadFor(beta, key), undefined)
 beta.coordinatorThread = 'alpha-thread'
 assert.equal(threadFor(beta, key), undefined, 'a thread never crosses projects')
 alpha.team.coordinator.mixed = true
 assert.equal(threadFor(alpha, teamKey(alpha.team)), undefined)
 // Saved conversations keep their bindings. Unreferenced threads are dropped.
 alpha.sessions = [{id: 's', coordinatorThread: 'alpha-thread'}]
 bindThread(alpha, 'next-thread', teamKey(alpha.team))
 bindThread(alpha, 'final-thread', teamKey(alpha.team))
 assert.deepEqual(alpha.threadTeams, [
  ['alpha-thread', key],
  ['final-thread', teamKey(alpha.team)]
 ])
 alpha.coordinatorThread = 'alpha-thread'
 assert.equal(threadFor(alpha, key), 'alpha-thread')
})

test('Mixed routing offers Fable at every Claude effort and plans with an explicit team snapshot', () => {
 assert.ok(mixedModels.includes(F))
 const db: any = workspace()
 const b = db.boards[0]
 const offered = routingChoices(b.team, choices)
 assert.deepEqual(
  offered.map(c => c.name),
  [A, 'claude-sonnet', 'claude-opus', F]
 )
 assert.deepEqual(offered.find(c => c.name === F)?.levels, claude)
 presetAction(db, b, {action: 'apply', presetId: 'game-development'}, choices)
 assert.equal(b.team.coordinator.mixed, true)
 const snapshot = structuredClone(b.team)
 const r = {role: 'Coordinator', task: undefined}
 const prompt = promptFor(db, b, r, undefined, snapshot.profiles[0], 'Plan', choices, snapshot)
 assert.match(prompt, /Mixed routing is enabled/)
 assert.match(prompt, /"claude-fable","levels":\["low","medium","high","xhigh","max"\]/)
 assert.match(prompt, /Worker default: gpt-6.3-astra medium/)
 // The live team switches to a non-mixed team, but the snapshot still routes the plan.
 presetAction(db, b, {action: 'apply', presetId: 'economy'}, choices)
 const plan = JSON.stringify({reply: 'ok', steps: [{title: 'Story', profile: 'Developer', model: F, effort: 'max'}]})
 assert.deepEqual(
  createPlan(db, b, plan, choices).added.map(t => [t.model, t.effort]),
  [[undefined, undefined]]
 )
 const {added} = createPlan(db, b, plan, choices, snapshot)
 assert.deepEqual([added[0].model, added[0].effort], [F, 'max'])
 assert.doesNotMatch(promptFor(db, b, r, undefined, b.team.profiles[0], 'Plan', choices), /Mixed routing is enabled/)
})

// A leaf listed before a prerequisite that two further steps share. Every step is queued.
function queue() {
 const db: any = workspace()
 const b = db.boards[0]
 const leaf = editTask(db, b, {title: 'leaf'})
 const shared = editTask(db, b, {title: 'shared'})
 const dependent = editTask(db, b, {title: 'dependent', depends: [shared.id]})
 const other = editTask(db, b, {title: 'other', depends: [shared.id]})
 b.auto = [leaf.id, shared.id, dependent.id, other.id]
 return {db, b, leaf, shared, dependent}
}

test('readyTask keeps the 3.7 order without a schedule section or with unlockFirst off', () => {
 const {db, b, leaf, shared} = queue()
 // A section that does not parse counts as missing.
 for (const delivery of [undefined, {}, {cache: {reuse: true}}, {schedule: {unlockFirst: false, backpressure: 4}}, {schedule: {unlockFirst: 'yes'}}]) {
  b.delivery = delivery
  shared.priority = 0
  assert.equal(readyTask(db, b).id, leaf.id, 'equal priorities keep the board order')
  shared.priority = 1
  assert.equal(readyTask(db, b).id, shared.id, 'a higher priority goes first')
 }
})

test('readyTask with unlockFirst prefers a shared prerequisite and still honors priority and the queue list', () => {
 const {db, b, leaf, shared} = queue()
 b.delivery = {schedule: {unlockFirst: true, backpressure: 0}}
 assert.equal(readyTask(db, b).id, shared.id)
 leaf.priority = 1
 assert.equal(readyTask(db, b).id, leaf.id)
 leaf.priority = 0
 b.auto = [leaf.id]
 assert.equal(readyTask(db, b).id, leaf.id, 'a step outside the queue is never chosen')
})

test('readyTask with unlockFirst still returns nothing for a paused, exhausted, full or blocked board', () => {
 const {db, b, shared, dependent} = queue()
 b.delivery = {schedule: {unlockFirst: true, backpressure: 0}}
 b.paused = true
 assert.equal(readyTask(db, b), undefined)
 b.paused = false
 Object.assign(b, {budget: 10, used: 10})
 assert.equal(readyTask(db, b), undefined)
 b.budget = 0
 b.runs = Array.from({length: b.slots}, (_, n) => ({id: 'live' + n, role: 'Researcher', live: true}))
 assert.equal(readyTask(db, b), undefined)
 b.runs = []
 b.auto = [dependent.id]
 assert.equal(readyTask(db, b), undefined)
 shared.status = 'Succeeded'
 assert.equal(readyTask(db, b).id, dependent.id)
})
