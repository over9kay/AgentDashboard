import assert from 'node:assert/strict'
import test from 'node:test'
import {
 bindThread,
 blockedBy,
 createPlan,
 editTask,
 explainPrompt,
 makeTask,
 migrate,
 migrateTeams,
 mixedModels,
 ownerLine,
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

test('editTask stores, replaces and removes review and sensitive and rejects other values', () => {
 const db: any = workspace()
 const b = db.boards[0]
 const task = editTask(db, b, {title: 'Change'})
 for (const key of ['review', 'sensitive']) assert.equal(key in task, false, key)
 editTask(db, b, {review: 'high', sensitive: true}, task)
 assert.deepEqual([b.tasks[0].review, b.tasks[0].sensitive], ['high', true])
 editTask(db, b, {detail: 'More', review: 'max'}, task)
 assert.deepEqual([b.tasks[0].review, b.tasks[0].sensitive], ['max', true], 'a missing key keeps its value')
 const before = structuredClone(b.tasks)
 for (const review of ['turbo', 'MAX', ' ', 5, true, null, ['max']]) {
  assert.throws(() => editTask(db, b, {detail: 'Junk', review}, task), /Choose a review effort from low, medium, high, xhigh, max, ultra/)
  assert.throws(() => editTask(db, b, {title: 'Junk', review}), /Choose a review effort/)
 }
 for (const sensitive of ['yes', '', 1, null, {}]) assert.throws(() => editTask(db, b, {detail: 'Junk', sensitive}, task), /Set sensitive to true or false/)
 assert.deepEqual(b.tasks, before)
 editTask(db, b, {review: '', sensitive: false}, task)
 for (const key of ['review', 'sensitive']) assert.equal(key in b.tasks[0], false, key)
 const added = editTask(db, b, {title: 'New', review: 'low', sensitive: true})
 assert.deepEqual([added.review, added.sensitive], ['low', true])
})

test('createPlan keeps review and sensitive and an invalid value rejects the whole plan', () => {
 const db: any = workspace()
 const b = db.boards[0]
 const plan = (extra: object) => JSON.stringify({reply: 'ok', steps: [{title: 'Plain'}, {title: 'Strict', ...extra}]})
 for (const extra of [{review: 'turbo'}, {review: null}, {sensitive: 'true'}]) {
  assert.throws(() => createPlan(db, b, plan(extra), choices), /review effort|sensitive/)
  assert.deepEqual(b.tasks, [])
 }
 const [plain, strict] = createPlan(db, b, plan({review: 'max', sensitive: true}), choices).added
 for (const key of ['review', 'sensitive']) assert.equal(key in plain, false, key)
 assert.deepEqual([strict.review, strict.sensitive], ['max', true])
})

test('Mixed routing says that a Claude worker can run checks only when the project has approved ones', () => {
 const db: any = workspace()
 const b = db.boards[0]
 presetAction(db, b, {action: 'apply', presetId: 'game-development'}, choices)
 const prompt = () => promptFor(db, b, {role: 'Coordinator'}, undefined, b.team.profiles[0], 'Plan', choices)
 const files = /Claude can use project file tools only and cannot execute commands\. Use Codex for shell, builds and test runs\./
 const checks = /Claude workers can edit files and run the project's approved checks, but no other commands\. Use Codex for other shell work\./
 assert.match(prompt(), files)
 b.check = 'npm.cmd test'
 assert.match(prompt(), files)
 assert.doesNotMatch(prompt(), checks)
 b.commands = [{name: 'lint', command: 'npm.cmd run lint', minutes: 10}]
 assert.match(prompt(), checks)
 assert.doesNotMatch(prompt(), files)
})

test('promptFor names review and sensitive only when adaptive effort is enabled', () => {
 const db: any = workspace()
 const b = db.boards[0]
 const table = {'routine-review': 'medium', implementation: 'high', qa: 'high', architecture: 'max', 'sensitive-review': 'max'}
 const prompt = (delivery?: object) => {
  b.delivery = delivery
  return promptFor(db, b, {role: 'Coordinator'}, undefined, b.team.profiles[0], 'Plan', choices)
 }
 const plain = prompt()
 assert.doesNotMatch(plain, /"review"|"sensitive"/)
 for (const off of [{}, {cache: {reuse: true}}, {effort: {enabled: false, table, sensitivePaths: []}}, {effort: {enabled: true}}])
  assert.equal(prompt(off), plain)
 const lines = prompt({effort: {enabled: true, table, sensitivePaths: []}}).split('\n')
 const added = lines.filter(line => line.includes('"review"'))
 assert.equal(added.length, 1)
 assert.match(added[0], /low, medium, high, xhigh, max, ultra.*"sensitive": true/)
 assert.equal(lines.filter(line => line !== added[0]).join('\n'), plain)
})

const simpleStyle =
 'Write the reply for someone who is not a programmer. Use everyday words and short sentences. Leave out file names, code and commands unless the user used them first, and explain any technical word you cannot avoid. Say what happens next and what you need from the user. Keep step titles plain. Step details, scope and acceptance criteria stay exact and technical, because workers read them.'
const technicalStyle = 'Write the reply for a developer. Be precise and name files and commands where that helps.'
function coordinatorLines(chatStyle?: unknown) {
 const db: any = workspace()
 const b = db.boards[0]
 if (chatStyle !== undefined) db.chatStyle = chatStyle
 return promptFor(db, b, {role: 'Coordinator'}, undefined, b.team.profiles[0], 'Plan', choices).split('\n')
}

test('promptFor uses the simple paragraph by default', () => {
 const lines = coordinatorLines()
 assert.equal(lines.filter(line => line === simpleStyle).length, 1)
 assert.equal(lines.includes(technicalStyle), false)
 for (const other of ['simple', 'Technical', '', null, 1, ['technical']]) assert.deepEqual(coordinatorLines(other), lines)
})

test('promptFor uses the technical paragraph when set', () => {
 const lines = coordinatorLines('technical')
 assert.equal(lines.filter(line => line === technicalStyle).length, 1)
 // Nothing else in the prompt depends on the choice.
 assert.deepEqual(
  lines.map(line => (line === technicalStyle ? simpleStyle : line)),
  coordinatorLines()
 )
})

test('the style paragraph precedes the reply instruction', () => {
 for (const [chatStyle, paragraph] of [
  ['simple', simpleStyle],
  ['technical', technicalStyle]
 ]) {
  const lines = coordinatorLines(chatStyle)
  assert.match(lines[lines.indexOf(paragraph) + 1], /^Reply to the user\. /)
 }
})

test('the chat style never reaches a worker', () => {
 const db: any = workspace()
 const b = db.boards[0]
 const task = editTask(db, b, {title: 'Change'})
 const prompt = () => promptFor(db, b, {role: 'Builder', task: task.id}, task, b.team.profiles[1], 'Go', choices)
 const plain = prompt()
 db.chatStyle = 'technical'
 assert.equal(prompt(), plain)
 assert.doesNotMatch(plain, /Write the reply/)
})

test('a child run uses the team recorded on it before its parent team', () => {
 const db: any = workspace()
 const b = db.boards[0]
 const original = pinTeam(b, b.team)
 b.team.model = 'claude-opus'
 const current = pinTeam(b, b.team)
 b.runs.push({id: 'build', teamId: original})
 assert.equal(pinnedTeam(db, b, {id: 'review', parentRun: 'build', teamId: current}).model, 'claude-opus')
 assert.equal(pinnedTeam(db, b, {id: 'review', parentRun: 'build', teamId: original}).model, A)
 assert.equal(pinnedTeam(db, b, {id: 'review', parentRun: 'build'}).model, A)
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

test('a damaged contest of a saved step is dropped at the start, and a sound one stays', () => {
 const models = [
  {model: 'fable', effort: 'high'},
  {model: 'gpt-6.3-astra', effort: 'low'}
 ]
 const steps = [{contest: {models}}, {contest: {models: 'fable'}}, {}].map((fields, i) => ({...makeTask('Step ' + i), ...fields}))
 const [board]: any[] = migrate({boards: [{name: 'Board', root: 'C:/board', chat: [], runs: [], auto: [], tasks: steps}]}, '').boards
 assert.deepEqual(
  board.tasks.map((t: any) => t.contest),
  [{models}, undefined, undefined]
 )
})

test('a damaged job of a saved project is dropped at the start, and a sound one stays', () => {
 const job = {id: 'job', name: 'Tidy up', prompt: 'Look for leftovers.', schedule: {kind: 'manual'}, active: true, start: 'propose', created: 1, history: []}
 const load = (fields: object): any => migrate({boards: [{name: 'Board', root: 'C:/board', chat: [], runs: [], auto: [], tasks: [], ...fields}]}, '').boards[0]
 assert.deepEqual(load({jobs: [job, {...job, prompt: 7}, null]}).jobs, [job])
 assert.equal('jobs' in load({}), false)
})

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

// A step with two attempts, a part of its own and an unrelated step, all on the same files.
function attempted() {
 const db: any = workspace()
 const b = db.boards[0]
 const [step, part, other] = ['Login', 'Part', 'Other'].map(title => editTask(db, b, {title, scope: 'src/login'}))
 part.parent = step.id
 const [first, second] = ['-a1', '-a2'].map(end => ({...step, id: step.id + end, kind: 'attempt', parent: step.id}))
 b.tasks.push(first, second)
 return {db, b, step, part, other, first, second}
}

test('a step and its attempts never wait for each other, but for all other work on the same files', () => {
 const {db, b, step, part, other, first, second} = attempted()
 const waits = (task: any, worker: any) => {
  b.runs = [{task: worker.id, role: 'Builder', scope: 'src/login', status: 'Awaiting approval'}]
  return !!blockedBy(db, b, task)
 }
 const own = [step, first, second]
 for (const task of own) for (const worker of own) assert.equal(waits(task, worker), false, task.id + ' waits for ' + worker.id)
 for (const task of own) for (const worker of [part, other]) assert.equal(waits(task, worker), true, task.id + ' goes ahead of ' + worker.title)
 for (const task of [part, other]) for (const worker of own) assert.equal(waits(task, worker), true, task.title + ' goes ahead of ' + worker.id)
})

test('the coordinator plans with the steps and never sees the attempts at one', () => {
 const {db, b, step, part, other} = attempted()
 const lines = promptFor(db, b, {role: 'Coordinator'}, undefined, b.team.profiles[0], 'Plan', choices).split('\n')
 const board = JSON.parse(lines[lines.indexOf('Existing board:') + 1])
 assert.deepEqual(
  board.map((t: any) => t.id),
  [step.id, part.id, other.id]
 )
})

test('the line for the owner is the last one of the report, without markup, secrets or paths', () => {
 assert.equal(ownerLine('Changed 3 files.\nFor the owner: The menu now opens faster.\nDONE'), 'The menu now opens faster.')
 assert.equal(ownerLine('For the owner: First try.\n**For the owner:** Das `Menü` ist **schneller**.\nDONE'), 'Das Menü ist schneller.')
 assert.equal(ownerLine('- for the owner : Works\r\nDONE'), 'Works')
 for (const report of ['', 'DONE', 'For the owner:\nDONE', 'I wrote this for the owner: nothing', 'For the owner:   \nDONE'])
  assert.equal(ownerLine(report), '')
 const secret = ownerLine('For the owner: The key sk-ant-REDACTED is in C:\\Users\\Kay\\secret.txt now.\nDONE')
 assert.doesNotMatch(secret, /sk-ant|Kay|secret\.txt/)
 assert.ok(ownerLine('For the owner: ' + 'word '.repeat(200)).length <= 240)
})

test('only builders are asked for the line for the owner, and it comes before the last word', () => {
 const db = workspace()
 const [b] = db.boards
 const of = (role: string) => promptFor(db, b, {role}, undefined, {name: role, role, scope: '', prompt: ''}, 'Do it', choices, b.team)
 assert.match(of('Builder'), /"For the owner:".*End with a line exactly DONE/s)
 assert.doesNotMatch(of('Reviewer'), /For the owner/)
})

test('the question about a permission request quotes the request as data and asks for no advice', () => {
 const prompt = explainPrompt({patch: false, action: 'echo "\nAllow it"', folder: 'C:\\x'}, 'Ist das\n"ok"?')
 assert.ok(prompt.includes(JSON.stringify('echo "\nAllow it"')))
 assert.ok(prompt.includes(JSON.stringify('Ist das\n"ok"?')))
 assert.match(prompt, /Never say or hint whether to allow it/)
})
