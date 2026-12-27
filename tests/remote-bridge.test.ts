import test from 'node:test'
import assert from 'node:assert/strict'
import {remoteRequest, handshake, remoteSession} from '../integrations/remote/remote-bridge.mjs'
import type {SavedEvent, SavedMessage, SavedRun, SavedTask} from '../integrations/remote/remote-bridge.mjs'
import {CONTRACT_VERSION, LEGACY_CONTRACT, describeLocal, featuresAt, describeEngine, compatibilityStatus, validateDescriptor} from '../src/shared/contract.ts'
import {claudeModels} from '../engine/providers/claude.ts'
import {controller} from '../engine/coordinator/control.ts'
import {project, makeTask} from '../engine/coordinator/core.ts'
import {teamFor} from '../engine/coordinator/team-presets.ts'
import type {WaitingMessage} from '../engine/coordinator/outbox.ts'
import type {Job} from '../engine/coordinator/schedule.ts'
import {remoteDefaults, type RemoteControl} from '../integrations/remote/remote-control.ts'

const board = 'Kugelbrause'
const root = 'C:\\AIProjects\\Kugelbrause'
// project() boards with typed records. Saved runs also keep private local fields that Remote must never forward.
type FixtureRun = SavedRun & {
 dir?: string
 branch?: string
 threadId?: string
 cleaned?: boolean
 fileStats?: {path: string; added: number | null; removed: number | null}[]
}
type FixtureBoard = Omit<ReturnType<typeof project>, 'tasks' | 'runs' | 'chat' | 'events'> & {
 waiting?: WaitingMessage[]
 tasks: SavedTask[]
 runs: FixtureRun[]
 chat: SavedMessage[]
 events: SavedEvent[]
 jobs?: Job[]
}
// SavedRun requires an id. One test stores a live run without one on an unselected project, so it uses this view
// of that project. Remote summarizes such a run as live only.
type UnselectedBoard = {name: string; root: string; chat: SavedMessage[]; runs: Pick<SavedRun, 'live' | 'profile'>[]}
// The field of a Remote history item these tests check.
type ArchiveItem = {snippet?: string}
function fixture() {
 const b: FixtureBoard = {...project(board, root), mode: 'verified', check: 'private-command', memory: 'private-memory'}
 const boards: FixtureBoard[] = [b, project('Other', root), project('AgentDashboard', 'C:\\Other')]
 const db = {
  boards,
  profiles: [
   {name: 'Coordinator', role: 'Coordinator'},
   {name: 'Developer', role: 'Builder', prompt: 'private-prompt'}
  ],
  model: 'fixture',
  effort: 'low',
  slots: 0
 }
 const resources = {at: 100, cpu: 20, gpu: null, ram: 512, total: 1024, rss: 256, history: [{at: 100, cpu: 20, gpu: null, ram: 512, extra: 'private-data'}]}
 const store = {db, resources: () => resources, log() {}, flush() {}}
 const calls: any[] = []
 const engine = {
  async handle(d: any) {
   calls.push(d)
  }
 }
 const send = (msg: any) => remoteRequest(store, engine, msg)
 return {b, store, calls, send}
}

test('owner publishing rejects extra parameters and scopes changes to the paired project', async () => {
 const {send, calls, b} = fixture()
 const request = {op: 'publishing', board, action: 'enable', url: 'https://github.com/example/project', branch: 'main', deploy: false}
 for (const bad of [{command: 'run'}, {deploy: 'true'}, {action: 'other'}, {url: null}]) {
  assert.deepEqual(await send({...request, ...bad}), {error: 'invalid'})
 }
 assert.equal(calls.length, 0)
 await send(request)
 assert.deepEqual(calls, [request])
 Object.assign(b, {publishing: {...request, enabled: true, extra: 'private'}})
 const {dashboard} = await send({op: 'dashboard'})
 assert.ok(dashboard)
 assert.deepEqual(dashboard.boards[0].publishing, {enabled: true, url: request.url, branch: 'main', deploy: false})
})

test('owner model controls accept only advertised pairs and preserve verification settings', async () => {
 const {b, store} = fixture()
 const choices = [
  {name: 'fixture', levels: ['low']},
  {name: 'claude-sonnet', levels: ['low', 'high']}
 ]
 const context = {...store, choices}
 const engine = controller(context)
 const send = (data: any) => remoteRequest(context, engine, {board, ...data})
 const plan = {op: 'coordinator', model: 'claude-sonnet', effort: 'high', mixed: true}
 const worker = {op: 'workerModel', profile: 'Developer', model: 'claude-sonnet', effort: 'low'}
 try {
  for (const bad of [
   {...plan, mixed: 1},
   {...plan, effort: 'ultra'},
   {...plan, model: 'other'},
   {...worker, profile: 'Coordinator'},
   {...worker, profile: 'missing'},
   {...worker, profile: '', model: '', effort: ''},
   {...worker, effort: ''}
  ]) {
   assert.deepEqual(await send(bad), {error: 'invalid'})
  }
  assert.deepEqual(await send({...plan, check: 'unsafe', mode: 'direct'}), {ok: true})
  assert.deepEqual(await send(worker), {ok: true})
  const {dashboard} = await send({op: 'dashboard'})
  assert.ok(dashboard)
  assert.deepEqual(dashboard.models, choices)
  assert.deepEqual(dashboard.coordinator, {model: plan.model, effort: 'high', mixed: true})
  assert.equal(dashboard.profiles[1].model, worker.model)
  assert.equal(dashboard.model, 'fixture')
  assert.deepEqual(await send({...worker, model: '', effort: ''}), {ok: true})
  assert.deepEqual(await send({...worker, profile: ''}), {ok: true})
  assert.equal((await send({op: 'dashboard'})).dashboard?.profiles[1].model, '')
  // Remote model controls change only the selected project's team, never the global settings.
  assert.equal(teamFor(store.db, b).model, worker.model)
  assert.equal((await send({op: 'dashboard'})).dashboard?.model, worker.model)
  assert.equal(store.db.model, 'fixture')
  assert.equal(teamFor(store.db, store.db.boards[2]).model, 'fixture')
  assert.equal(b.mode, 'verified')
  assert.equal(b.check, 'private-command')
  b.mode = 'manual'
  assert.deepEqual(await send(plan), {error: 'verification'})
 } finally {
  engine.shutdown()
 }
})

test('remote clients cannot manage team presets and see only a safe label and effective routing', async () => {
 const {b, store, calls, send} = fixture()
 for (const action of ['apply', 'reset', 'save', 'rename', 'delete', 'import']) {
  assert.deepEqual(await send({op: 'preset', board, action, presetId: 'economy', name: 'Mine', team: {name: 'x'}, confirm: true}), {error: 'invalid'})
 }
 assert.deepEqual(calls, [])
 const second = store.db.boards[2]
 second.root = 'C:\\AIProjects\\AgentDashboard'
 const team = teamFor(store.db, b)
 Object.assign(team, {name: 'Private C:\\Users\\owner\\team', model: 'claude-fable', effort: 'max'})
 team.coordinator = {model: 'claude-fable', effort: 'high', mixed: true}
 Object.assign(team.profiles[1], {prompt: 'private-team-prompt', scope: 'private-scope', enforce: true, minutes: 7, apiKey: 'private-key'})
 ;(store.db as any).presets.push({
  id: 'custom-private',
  name: 'private-preset',
  builtin: false,
  model: 'private-model',
  effort: 'low',
  coordinator: {model: 'private-model', effort: 'low', mixed: false},
  profiles: []
 })
 Object.assign(teamFor(store.db, second), {name: 'Second team label'})
 const {dashboard} = await send({op: 'dashboard'})
 assert.ok(dashboard)
 assert.equal(dashboard.team, 'Private [path]')
 assert.deepEqual([dashboard.model, dashboard.effort], ['claude-fable', 'max'])
 assert.deepEqual(dashboard.coordinator, {model: 'claude-fable', effort: 'high', mixed: true})
 assert.deepEqual(dashboard.profiles[1], {name: 'Developer', role: 'Builder', model: '', effort: ''})
 assert.equal('presets' in dashboard, false)
 const text = JSON.stringify(dashboard)
 assert.doesNotMatch(text, /private-|custom-private|Users|owner|Second team label/)
 const {state} = await send({op: 'state'})
 assert.ok(state)
 assert.equal(state.team, 'Private [path]')
 assert.deepEqual([state.model, state.effort], ['claude-fable', 'max'])
 assert.deepEqual(state.profiles, ['Developer'])
 assert.doesNotMatch(JSON.stringify(state), /private-|custom-private|Users|Second team label/)
 const other = (await send({op: 'dashboard', board: second.name})).dashboard
 assert.ok(other)
 assert.equal(other.team, 'Second team label')
 assert.deepEqual([other.model, other.coordinator.mixed], ['fixture', false])
 assert.deepEqual(calls, [])
})

test('the real controller refuses remote preset management', async () => {
 const {b, store} = fixture()
 const choices = [{name: 'fixture', levels: ['low']}]
 const engine = controller({...store, choices})
 try {
  const before = structuredClone(teamFor(store.db, b))
  await assert.rejects(engine.handle({op: 'preset', board, action: 'reset'}, true), /This PC/)
  assert.deepEqual(await remoteRequest({...store, choices}, engine, {op: 'preset', board, action: 'reset'}), {error: 'invalid'})
  assert.deepEqual((b as any).team, before)
 } finally {
  engine.shutdown()
 }
})

test('remote state requires both the configured project name and its paired root', async () => {
 const {store, send, calls} = fixture()
 for (const name of ['Other', 'AgentDashboard', 'Missing']) {
  for (const op of ['state', 'pause']) assert.deepEqual(await send({op, board: name}), {error: 'project'})
 }
 store.db.boards[2].root = 'C:\\AIProjects\\AgentDashboard'
 const {state} = await send({op: 'state', board: 'AgentDashboard'})
 assert.ok(state)
 assert.deepEqual(state.boards, [board, 'AgentDashboard'])
 assert.equal(state.board, 'AgentDashboard')
 assert.deepEqual(calls, [])
})

test('duplicate local board names never dispatch to an ambiguous project', async () => {
 const {store, send, calls} = fixture()
 store.db.boards.unshift(project(board, 'C:\\Other'))
 assert.deepEqual(await send({op: 'pause', board}), {error: 'project'})
 assert.deepEqual(await send({op: 'dashboard', board}), {error: 'project'})
 assert.deepEqual(calls, [])
})

test('state exposes bounded dashboard fields and omits local configuration, logs and patches', async () => {
 const {b, send} = fixture()
 const task = {...makeTask('Fixture'), detail: 'd'.repeat(500), scope: 'private-scope'}
 b.tasks.push(task)
 b.chat = Array.from({length: 15}, (_, i) => ({who: 'You', text: String(i), token: 'private-token'}))
 b.runs = Array.from({length: 26}, (_, i) => ({
  id: String(i),
  task: task.id,
  phase: 'p'.repeat(200),
  live: i === 25,
  dir: root,
  diffText: 'private-diff',
  checkOutput: 'private-log',
  result: 'private-result'
 }))
 const {state} = await send({op: 'state'})
 assert.ok(state)
 assert.deepEqual(state.boards, [board])
 assert.deepEqual(state.profiles, ['Developer'])
 assert.deepEqual(state.resources, {total: 1024, history: [{at: 100, cpu: 20, gpu: null, ram: 512}]})
 assert.equal(state.tasks[0].detail.length, 320)
 assert.equal(state.chat.length, 12)
 assert.equal(state.chat[0].text, '3')
 assert.equal(state.runs.length, 25)
 assert.equal(state.runs.at(-1)?.id, '25')
 assert.equal(state.runs[0].phase.length, 140)
 assert.doesNotMatch(JSON.stringify(state), /private-|AIProjects/)
})

test('dashboard hydrates only the selected paired project, even in manual mode', async () => {
 const {store, send, calls} = fixture()
 const other: UnselectedBoard = store.db.boards[2]
 assert.deepEqual(await send({op: 'dashboard', board: other.name}), {error: 'project'})
 other.root = 'C:\\AIProjects\\AgentDashboard'
 other.chat.push({who: 'You', text: 'Only on dashboard'})
 other.runs.push({live: true, profile: 'Other agent'})
 const {dashboard: db} = await send({op: 'dashboard'})
 assert.ok(db)
 assert.equal(db.board, board)
 assert.deepEqual(
  db.boards.map(b => b.name),
  [board, other.name]
 )
 assert.deepEqual(db.boards[1].chat, [])
 assert.deepEqual(db.boards[1].runs, [{live: true, parentRun: ''}])
 assert.equal(db.models[0].name, db.model)
 assert.deepEqual(
  db.profiles.map(p => p.role),
  ['Coordinator', 'Builder']
 )
 const {dashboard: next} = await send({op: 'dashboard', board: other.name})
 assert.ok(next)
 assert.equal(next.board, other.name)
 assert.deepEqual(next.boards[1].chat, other.chat)
 assert.deepEqual(calls, [])
})

test('dashboard shows a live builder and child reviewer sharing one worker slot', async () => {
 const {b, send} = fixture()
 const t = makeTask('Fixture')
 b.tasks.push(t)
 const active = {task: t.id, live: true, status: 'Running'}
 b.runs.push(
  {...active, id: 'build', role: 'Builder', profile: 'Developer', model: 'fixture-builder', effort: 'medium'},
  {
   ...active,
   id: 'review',
   role: 'Reviewer',
   profile: 'Reviewer',
   parentRun: 'build',
   model: 'fixture-reviewer',
   effort: 'high',
   approvals: [{id: 'private-token', expiresAt: 1, patch: false, reason: 'private-reason', folder: 'private-folder', action: 'private-review-request'}]
  }
 )
 const {dashboard} = await send({op: 'dashboard'})
 assert.ok(dashboard)
 const live = dashboard.boards[0].runs.filter(r => r.live)
 assert.equal(live.length, 2)
 const builder = live.find(r => r.id === 'build')
 const reviewer = live.find(r => r.id === 'review')
 assert.ok(builder && reviewer)
 assert.deepEqual(
  live.filter(r => !r.parentRun).map(r => r.id),
  ['build']
 )
 assert.equal(reviewer.parentRun, builder.id)
 assert.deepEqual([builder.model, builder.effort], ['fixture-builder', 'medium'])
 assert.deepEqual([reviewer.model, reviewer.effort], ['fixture-reviewer', 'high'])
 assert.equal(reviewer.approvalCount, 1)
 assert.deepEqual(reviewer.approvals, [])
 assert.doesNotMatch(JSON.stringify(dashboard), /private-(?:token|reason|folder|review-request)/)
})

test('dashboard summarizes trace and sync without exposing local data or approvals', async () => {
 const {b, send} = fixture()
 const t = {...makeTask('Fixture'), detail: 'Check C:\\private-data\\file.txt', criteria: 'Read /home/private-user/file', scope: 'private-scope'}
 b.tasks.push(t)
 Object.assign(b, {
  setup: 'private-setup',
  coordinatorThread: 'private-thread',
  memoryLog: [{text: 'private-history'}],
  localSync: {state: 'blocked', message: 'private-failure', peer: root, checked: 42, head: 'abcdef1234567890'}
 })
 b.runs.push({
  id: 'r',
  task: t.id,
  role: 'Builder',
  live: true,
  profile: 'Developer',
  phase: 'Implementing',
  status: 'Running',
  time: 80,
  tokens: 300,
  threadId: 'private-id',
  approvals: [{id: 'private-token', expiresAt: 1, patch: false, reason: 'private-reason', folder: 'private-folder', action: 'private-request'}],
  dir: root,
  checkOutput: 'private-log',
  action: 'private-action',
  diffText: 'private-diff',
  files: 'private-files'
 })
 b.events.push(
  {time: 98, seq: 4, run: 'r', type: 'phase', msg: 'Implementing'},
  {time: 97, seq: 3, run: 'r', type: 'state', msg: 'Started · private-message'},
  {time: 96, seq: 2, run: 'r', type: 'command', msg: 'private-command'},
  {time: 95, seq: 1, type: 'thread', msg: 'private-thread'}
 )
 b.chat.push(
  {who: 'You', text: 'Inspect ' + root},
  {who: 'Coordinator', text: 'See src/private-file.ts'},
  {who: 'You', text: 'Read https://example.com/docs and check ' + String.raw`\\private-host\share`}
 )
 const {dashboard: db} = await send({op: 'dashboard'})
 assert.ok(db)
 const a = db.boards[0]
 assert.equal(a.tasks[0].id, t.id)
 assert.equal(a.chat.at(-1)?.text, 'Read https://example.com/docs and check [path]')
 assert.equal(a.runs[0].approvalCount, 1)
 assert.deepEqual(a.runs[0].approvals, [])
 assert.equal(a.runs[0].tokens, 300)
 assert.ok(a.localSync)
 assert.equal(a.localSync.state, 'blocked')
 assert.equal(a.localSync.head, 'abcdef123456')
 assert.deepEqual(
  a.events.map(e => [e.time, e.msg]),
  [
   [98, 'Implementing · Fixture'],
   [97, 'Started · Fixture'],
   [96, 'Command activity · Fixture']
  ]
 )
 assert.deepEqual(db.resources, {at: 100, cpu: 20, gpu: null, ram: 512, total: 1024, history: [{at: 100, cpu: 20, gpu: null, ram: 512}]})
 assert.doesNotMatch(JSON.stringify(db), /private-|AIProjects|threadId|checkOutput|diffText/)
})

// A project with a change waiting for approval and a worker waiting for a permission.
const open = {id: '7', expiresAt: 5000, patch: false, reason: 'Needs a library', folder: 'C:\\Sample', action: 'npm install'}
const candidate = 'c0ffee'.repeat(6) + 'abcd'
function controlled(settings?: Partial<RemoteControl>) {
 const {b, store, send} = fixture()
 b.mode = 'manual'
 b.runs.push(
  {id: 'waiting', live: true, status: 'Running', role: 'Builder', mode: 'manual', approvals: [open]},
  {id: 'ready', live: false, status: 'Awaiting approval', role: 'Builder', mode: 'manual', candidate}
 )
 if (settings) Object.assign(store.db, {remoteControl: {...remoteDefaults, ...settings}})
 return {
  async dashboard() {
   const answer = (await send({op: 'dashboard'})).dashboard
   assert.ok(answer)
   return answer
  },
  b
 }
}
const phone = {id: 'phone', label: 'Phone', publicKey: 'MFkw', added: 1, allowed: true, signCount: 3, code: '123456'}

test('with both switches off the Remote payload is the one of a PC that never had them', async () => {
 const before = await controlled().dashboard()
 assert.equal('remoteControl' in before, false)
 for (const off of [{}, {confirm: 'signin' as const, waitMinutes: 90, devices: [phone]}]) {
  assert.equal(JSON.stringify(await controlled(off).dashboard()), JSON.stringify(before))
 }
 assert.doesNotMatch(JSON.stringify(before), /npm install|c0ffee|123456/)
})

test('once a switch is on the Remote payload names the switches and the phones by their ids alone', async () => {
 const devices = [phone, {...phone, id: 'tablet', label: 'Tablet', allowed: false}]
 assert.deepEqual((await controlled({review: true, devices}).dashboard()).remoteControl, {
  review: true,
  approvals: false,
  confirm: 'passkey',
  paired: ['phone'],
  waiting: ['tablet']
 })
 const both = await controlled({approvals: true, confirm: 'signin', devices}).dashboard()
 assert.deepEqual(both.remoteControl, {review: false, approvals: true, confirm: 'signin', paired: ['phone'], waiting: ['tablet']})
 // Keys, codes and names stay on the PC.
 assert.doesNotMatch(JSON.stringify(both), /MFkw|123456|Phone|Tablet/)
})

test('a candidate reaches Remote only with review on, permission text only with permission answers on', async () => {
 const review = (await controlled({review: true}).dashboard()).boards[0].runs
 assert.deepEqual(
  review.map(r => [r.id, r.mode, r.candidate, r.approvals]),
  [
   ['waiting', 'manual', '', []],
   ['ready', 'manual', candidate, []]
  ]
 )
 const approvals = (await controlled({approvals: true}).dashboard()).boards[0].runs
 assert.deepEqual(
  approvals.map(r => [r.id, r.approvalCount, r.approvals]),
  [
   ['waiting', 1, [{...open, complete: true}]],
   ['ready', 0, []]
  ]
 )
 assert.equal(
  approvals.some(r => 'candidate' in r),
  false
 )
})

test('Remote gets the open points of the project it shows and a number for every other one', async () => {
 const {b, store} = fixture()
 const other: FixtureBoard & {cloudAlert: string} = {
  ...project('AgentDashboard', 'C:\\AIProjects\\AgentDashboard'),
  mode: 'verified',
  cloudAlert: 'C:\\private failed'
 }
 store.db.boards = [b, other]
 b.tasks = [
  {...makeTask('Fix src/app/login.ts'), id: 'login', status: 'Failed'},
  {...makeTask('Old work'), id: 'old', status: 'Failed', archivedAt: 1}
 ]
 b.runs = [{id: 'r', task: 'login', main: true, status: 'Failed', finished: 5}]
 other.tasks = [{...makeTask('One'), id: 'one', status: 'Blocked'}]
 const {dashboard} = await remoteRequest(store, {async handle() {}}, {op: 'dashboard', board})
 assert.ok(dashboard)
 const [shown, rest] = dashboard.boards
 assert.deepEqual(
  shown.needs?.map(({key, ...need}) => need),
  [{kind: 'stuck', about: ['login'], task: 'login', title: 'Fix [path]', run: 'r', why: 'Did not work out'}]
 )
 assert.match(shown.needs?.[0].key ?? '', /^[a-f0-9]{24}$/)
 // The stuck task, the failed website and the missing test. What they are stays on the PC.
 assert.deepEqual([shown.needed, rest.needed], [1, 3])
 assert.equal('needs' in rest, false)
})

test('Remote sees what waits for the coordinator in the project it shows, cleaned like the chat', async () => {
 const {b, store} = fixture()
 b.waiting = [
  {id: '0d9f5a4e-1c2b-4f6a-8e7d-2b3c4d5e6f70', text: 'Look at C:\\private\\plan.txt', time: 5},
  {id: '1d9f5a4e-1c2b-4f6a-8e7d-2b3c4d5e6f71', text: 'And make it blue', time: 6, held: true}
 ]
 const other = {...project('AgentDashboard', 'C:\\AIProjects\\AgentDashboard'), waiting: b.waiting}
 store.db.boards = [b, other]
 const {dashboard} = await remoteRequest(store, {async handle() {}}, {op: 'dashboard', board})
 assert.ok(dashboard)
 assert.deepEqual(dashboard.boards[0].waiting, [
  {id: '0d9f5a4e-1c2b-4f6a-8e7d-2b3c4d5e6f70', text: 'Look at [path]', time: 5},
  {id: '1d9f5a4e-1c2b-4f6a-8e7d-2b3c4d5e6f71', text: 'And make it blue', time: 6, held: true}
 ])
 assert.equal('waiting' in dashboard.boards[1], false)
})

test('an open point tells Remote no more than its switches allow', async () => {
 const points = async (on: Partial<RemoteControl>) =>
  (await controlled(on).dashboard()).boards[0].needs?.map(need =>
   need.kind === 'permission'
    ? [need.kind, need.run, need.request, need.expiresAt]
    : need.kind === 'finished'
      ? [need.kind, need.run, need.candidate]
      : [need.kind]
  )
 assert.deepEqual(await points({}), [['permission', 'waiting', '', 0]])
 assert.deepEqual(await points({approvals: true}), [['permission', 'waiting', open.id, open.expiresAt]])
})

test('what the chat says about a permission request reaches Remote only as far as the request itself does', async () => {
 const texts = async (on: Partial<RemoteControl>) => {
  const {b, dashboard} = controlled(on)
  b.chat = [
   {who: 'You', text: 'Explain npm install', time: 1, request: 'whole'},
   {who: 'Coordinator', text: 'It prints the key', time: 2, request: 'hidden'},
   {who: 'You', text: 'Thanks', time: 3}
  ]
  return (await dashboard()).boards[0].chat.map(m => m.text)
 }
 const hidden = 'This is about a permission request. You can read it on your PC.'
 assert.deepEqual(await texts({review: true}), [hidden, hidden, 'Thanks'])
 assert.deepEqual(await texts({approvals: true}), ['Explain npm install', hidden, 'Thanks'])
})

test('a permission request that Remote could not name or show is only counted', async () => {
 const {b, dashboard} = controlled({approvals: true})
 b.runs[0].approvals = [
  {...open, id: 'bad id'},
  ...['patch', 'reason', 'folder', 'action'].map(part => ({...open, [part]: undefined})),
  {...open, files: [7]},
  'x',
  ...Array.from({length: 5}, (_, i) => ({...open, id: 'n' + i}))
 ]
 const [run] = (await dashboard()).boards[0].runs
 assert.equal(run.approvalCount, 12)
 assert.deepEqual(
  run.approvals?.map(a => a.id),
  ['n0', 'n1', 'n2', 'n3']
 )
})

for (const phase of ['Waiting for npm installer', 'Retrying npm after a Windows file lock']) {
 test('Studio dashboard safely projects ' + phase, async () => {
  const {b, send} = fixture()
  const dir = 'C:\\Users\\fixture-host\\workspace'
  const raw = 'npm ERR! code EPERM unlink ' + dir + '\\node_modules\\locked'
  b.runs.push({id: 'r', live: true, status: 'Running', phase, dir, checkOutput: raw})
  b.events.push({run: 'r', type: 'phase', msg: phase}, {run: 'r', type: 'phase', msg: raw})
  const {dashboard} = await send({op: 'dashboard'})
  assert.ok(dashboard)
  const {runs, events} = dashboard.boards[0]
  assert.equal(runs[0].phase, phase)
  assert.deepEqual(
   events.map(e => e.msg),
   [phase, 'Phase changed']
  )
  for (const output of [runs[0].phase, JSON.stringify(events)]) {
   assert.doesNotMatch(output, /npm ERR!|EPERM|unlink/i)
   assert.doesNotMatch(output, /[A-Z]:[\\/]|fixture-host|node_modules/i)
  }
 })
}

test('trace retains safe Git and coordinator updates without trailing file lists', async () => {
 const {b, send} = fixture()
 b.events = [
  {title: 'Local Git sync', type: 'state', msg: 'Both local branches are at 1234567890.'},
  {title: 'Coordinator', type: 'state', msg: 'All 4 assigned steps completed.'},
  {title: 'Git', type: 'merge', msg: 'Merged abcdef1234 · private/files.txt'},
  {title: 'Local Git sync', type: 'state', msg: 'Blocked in private/folder'}
 ]
 const {dashboard} = await send({op: 'dashboard'})
 assert.ok(dashboard)
 assert.deepEqual(
  dashboard.boards[0].events.map(e => e.msg),
  ['Both local branches are at 1234567890.', 'All 4 assigned steps completed.', 'Merged abcdef1234', 'Local sync status updated']
 )
})

test('file statistics, working files and worktree paths never reach Remote payloads', async () => {
 const {b, store} = fixture()
 const engine = controller({...store, choices: [{name: 'fixture', levels: ['low']}]})
 const send = (msg: any) => remoteRequest({...store, choices: [{name: 'fixture', levels: ['low']}]}, engine, {board, ...msg})
 try {
  const t = makeTask('Fixture')
  b.tasks.push(t)
  const dir = 'C:\\Users\\fixture-host\\AppData\\Local\\Orbit\\worktrees\\12345678-1234-1234-1234-123456789abc'
  const fileStats = [
   {path: 'private-stat/secret.ts', added: 12, removed: 3},
   {path: 'private-stat/logo.png', added: null, removed: null}
  ]
  const shared = {
   task: t.id,
   role: 'Builder',
   profile: 'Developer',
   dir,
   branch: 'orbit/private-branch',
   fileStats,
   workingFiles: ['private-stat/secret.ts'],
   files: 'private-stat/secret.ts',
   diffText: 'private-diff'
  }
  b.runs.push(
   {...shared, id: 'live-run', live: true, status: 'Running', phase: 'Implementing'},
   {...shared, id: 'done-run', live: false, status: 'Succeeded', phase: 'Succeeded', merge: 'f'.repeat(40), cleaned: true}
  )
  b.events.push({run: 'live-run', type: 'file', title: 'Developer', msg: 'Working tree · private-stat/secret.ts'})
  const {dashboard} = await send({op: 'dashboard'})
  assert.ok(dashboard)
  const runs = dashboard.boards[0].runs
  assert.deepEqual(
   runs.map(r => r.id),
   ['live-run', 'done-run']
  )
  for (const r of runs) for (const key of ['fileStats', 'workingFiles', 'files', 'dir', 'branch', 'diffText']) assert.equal(key in r, false, key)
  assert.deepEqual(
   dashboard.boards[0].events.map(e => e.msg),
   ['Working files updated · Fixture']
  )
  const {state} = await send({op: 'state'})
  const history = []
  for (const tab of ['runs', 'changes']) {
   const list = await send({op: 'archive', action: 'list', tab})
   assert.equal(list.ok, true)
   assert.ok(list.data.items.length > 0)
   history.push(list, await send({op: 'archive', action: 'list', tab, q: 'secret'}))
   for (const id of ['live-run', 'done-run']) history.push(await send({op: 'archive', action: 'detail', tab, id}))
  }
  assert.ok(history.every(h => h.ok === true))
  assert.ok(history.every(h => !h.data.total || h.data.items.every((i: ArchiveItem) => !i.snippet)))
  for (const payload of [dashboard, state, history]) {
   const text = JSON.stringify(payload)
   assert.doesNotMatch(text, /private-|secret|fixture-host|worktrees|"(?:fileStats|workingFiles|added|removed|files|dir)"/)
  }
 } finally {
  engine.shutdown()
 }
})

test('the website learns that a message is a question, and the PC learns whose words and which message a yes belongs to', async () => {
 const {b, store, send} = fixture()
 b.chat = [
  {who: 'Coordinator', text: 'Shall I start?', time: 5, offer: {deeds: [{do: 'start', tasks: ['private-task']}], asked: 'private-question'}},
  {who: 'You', text: 'Yes', time: 6}
 ]
 const {dashboard} = await send({op: 'dashboard'})
 assert.ok(dashboard)
 assert.deepEqual(
  dashboard.boards[0].chat.map(m => m.offer),
  [true, undefined]
 )
 assert.doesNotMatch(JSON.stringify(dashboard), /private-/)
 const calls: unknown[][] = []
 const engine = {handle: async (...given: unknown[]) => void calls.push(given)}
 for (const seen of [5, '5']) assert.deepEqual(await remoteRequest(store, engine, {op: 'chat', board, text: 'Yes', seen}), {ok: true})
 await remoteRequest(store, engine, {op: 'pause', board})
 assert.deepEqual(calls, [
  [{op: 'chat', board, text: 'Yes', auto: false, seen: 5}, true],
  [{op: 'chat', board, text: 'Yes', auto: false}, true],
  [{op: 'pause', board}]
 ])
})

test('dashboard bounds chat history and retains recent messages', async () => {
 const {b, send} = fixture()
 b.chat = Array.from({length: 100}, (_, i) => ({who: 'You', text: String(i) + 'x'.repeat(16000)}))
 const {dashboard} = await send({op: 'dashboard'})
 assert.ok(dashboard)
 const chat = dashboard.boards[0].chat
 assert.equal(chat.length, 10)
 const last = chat.at(-1)
 assert.ok(last)
 assert.equal(last.text.length, 12000)
 assert.match(last.text, /^99/)
})

test('remote mutations rebuild only supported fields and require literal auto opt-in', async () => {
 const {b, calls, send} = fixture()
 const {id, profile} = makeTask('Example')
 b.tasks.push({...makeTask('Task'), id})
 b.runs.push({id: 'run', live: true})
 const expected = [
  {op: 'chat', board, text: 'Plan', auto: true},
  {op: 'chat', board, text: 'Question', auto: false},
  {op: 'add', board, title: 'Example', profile},
  {op: 'deploy', board, id, profile, text: 'Read first'},
  {op: 'queue', board, parallel: false},
  {op: 'pause', board},
  {op: 'resumeQueue', board},
  {op: 'stop', board, id: 'run'}
 ]
 for (const d of expected) {
  const msg = {text: 'ignore', mode: 'direct', check: 'ignore', root: 'ignore', ...d, parallel: false, auto: d.auto || 'true'}
  assert.deepEqual(await send(msg), {ok: true})
 }
 assert.deepEqual(calls, expected)
})

test('unverified boards block remote execution while allowing planning, pause and live stop', async () => {
 const {b, send, calls} = fixture()
 b.runs.push({id: 'run', live: true})
 for (const [mode, check] of [
  ['direct', 'test'],
  ['manual', 'test'],
  ['verified', '  ']
 ]) {
  Object.assign(b, {mode, check})
  for (const op of ['chat', 'deploy', 'queue', 'resumeQueue']) {
   assert.deepEqual(await send({board, op}), {error: 'verification'})
  }
  assert.deepEqual(await send({board, op: 'add', title: 'Plan', profile: 'Developer'}), {ok: true})
  assert.equal((await send({board, op: 'state'})).state?.mode, mode)
  assert.deepEqual(await send({board, op: 'pause'}), {ok: true})
  assert.deepEqual(await send({board, op: 'stop', id: 'run'}), {ok: true})
 }
 assert.equal(calls.length, 9)
})

test('invalid input, privileged actions and unknown targets never reach the controller', async () => {
 const {send, b, calls} = fixture()
 b.runs.push({id: 'done', live: false})
 const task = makeTask('Known')
 b.tasks.push(task)
 const requests = [
  ...['config', 'syncNow', 'permit', 'steer', 'merge', 'history', 'settings', 'profile', 'switch', 'fresh', 'opened'].map(op => ({op})),
  {op: 'remoteControl', review: true, approvals: true, confirm: 'signin', waitMinutes: 30},
  {op: 'chat', text: '  '},
  {op: 'chat', text: []},
  {op: 'chat', text: 'x'.repeat(6001)},
  {op: 'add', title: 'x'.repeat(241), profile: 'Developer'},
  {op: 'add', title: 'Test', profile: 'Coordinator'},
  {op: 'deploy', id: task.id, profile: 'Coordinator'},
  {op: 'deploy', id: 'missing', profile: 'Developer'},
  {op: 'deploy', id: task.id, profile: 'Developer', text: 'x'.repeat(12001)},
  ...[
   {parent: 'missing'},
   {depends: ['missing']},
   {depends: 'wrong'},
   {priority: 101},
   {priority: []},
   {criteria: {}},
   {scope: 0},
   {detail: 'x'.repeat(12001)}
  ].map(data => ({op: 'add', profile: 'Developer', title: 'Test', ...data})),
  {op: 'stop', id: 'done'},
  {op: 'stop', id: 'missing'}
 ]
 for (const d of requests) assert.deepEqual(await send({...d, board}), {error: 'invalid'})
 assert.deepEqual(await send(null), {error: 'invalid'})
 assert.deepEqual(calls, [])
})

test('the chat style is chosen on Remote for every project and nothing else gets through', async () => {
 const {store, calls, send, peerSend} = seeded()
 const db: typeof store.db & {chatStyle?: unknown} = store.db
 const style = async () => (await send({op: 'dashboard'})).dashboard?.chatStyle
 assert.equal(await style(), 'simple')
 db.chatStyle = 'technical'
 assert.equal(await style(), 'technical')
 db.chatStyle = root
 assert.equal(await style(), 'simple')
 // The website's relay counts as a legacy peer and has to be able to pass the choice on.
 assert.deepEqual(await peerSend({op: 'chatStyle', style: 'technical'}, handshake({op: 'hello'}).status), {ok: true})
 assert.deepEqual(await send({op: 'chatStyle', style: 'simple'}), {ok: true})
 const passed = [
  {op: 'chatStyle', style: 'technical'},
  {op: 'chatStyle', style: 'simple'}
 ]
 assert.deepEqual(calls, passed)
 for (const other of [{}, {style: 'x'}, {style: 1}, {style: ['simple']}, {style: 'simple', board}, {style: 'simple', text: 'private'}]) {
  assert.deepEqual(await send({op: 'chatStyle', ...other}), {error: 'invalid'})
 }
 assert.deepEqual(calls, passed)
 const refusing = {
  async handle() {
   throw Error('private-reason')
  }
 }
 assert.deepEqual(await remoteRequest(store, refusing, {op: 'chatStyle', style: 'simple'}), {error: 'declined'})
})

test('real controller updates only in-memory queue state and redacts refusals', async () => {
 const {store, b} = fixture()
 // Zero worker slots keep dispatch inert even when the queue is resumed.
 const engine = controller(store, () => assert.fail('Unexpected agent launch'))
 const send = (op: string, data = {}) => remoteRequest(store, engine, {op, board, ...data})
 try {
  const result = await send('add', {title: 'Example', profile: 'Developer'})
  assert.deepEqual(result, {ok: true, id: b.tasks[0].id})
  const fields = {
   title: 'Child',
   detail: 'Implement',
   scope: 'src',
   criteria: 'Tests pass',
   parent: b.tasks[0].id,
   depends: [b.tasks[0].id],
   profile: 'Developer',
   priority: '3'
  }
  const child = await send('add', fields)
  assert.deepEqual(child, {ok: true, id: b.tasks[1].id})
  assert.deepEqual(b.tasks[1], {...b.tasks[1], ...fields, priority: 3})
  assert.deepEqual(await send('queue'), {ok: true})
  assert.deepEqual(
   b.auto,
   b.tasks.map(t => t.id)
  )
  assert.equal(b.parallel, true)
  assert.deepEqual(await send('pause'), {ok: true})
  assert.equal(b.paused, true)
  assert.deepEqual(await send('resumeQueue'), {ok: true})
  assert.equal(b.paused, false)
  assert.deepEqual(await send('chat', {text: 'Hello'}), {error: 'declined'})
  assert.deepEqual(await send('deploy', {id: b.tasks[0].id, profile: 'Developer'}), {error: 'declined'})
  assert.equal(engine.active.size, 0)
  assert.deepEqual(b.runs, [])
 } finally {
  engine.shutdown()
 }
})

const local = describeLocal()
// A peer without a descriptor always supports exactly the legacy features.
const newFeatures = featuresAt(CONTRACT_VERSION).filter(f => !featuresAt(LEGACY_CONTRACT).includes(f))
const peers = {
 match: handshake({op: 'hello', capabilities: local}).status,
 legacy: handshake({op: 'hello'}).status,
 incompatible: handshake({op: 'hello', capabilities: {...local, contract: CONTRACT_VERSION + 1}}).status,
 malformed: handshake({op: 'hello', capabilities: {...local, root: root}}).status
}
// The private data of the trace and sync redaction fixture, with a peer-aware sender.
function seeded() {
 const f = fixture()
 const engine = {
  async handle(d: any) {
   f.calls.push(d)
  }
 }
 const t = {...makeTask('Fixture'), detail: 'Check C:\\private-data\\file.txt', criteria: 'Read /home/private-user/file', scope: 'private-scope'}
 f.b.tasks.push(t)
 Object.assign(f.b, {
  setup: 'private-setup',
  coordinatorThread: 'private-thread',
  memoryLog: [{text: 'private-history'}],
  localSync: {state: 'blocked', message: 'private-failure', peer: root, checked: 42, head: 'abcdef1234567890'}
 })
 f.b.runs.push({
  id: 'r',
  task: t.id,
  role: 'Builder',
  live: true,
  profile: 'Developer',
  phase: 'Implementing',
  status: 'Running',
  time: 80,
  tokens: 300,
  threadId: 'private-id',
  approvals: [{id: 'private-token', expiresAt: 1, patch: false, reason: 'private-reason', folder: 'private-folder', action: 'private-request'}],
  dir: root,
  checkOutput: 'private-log',
  diffText: 'private-diff'
 })
 f.b.events.push(
  {time: 98, seq: 4, run: 'r', type: 'phase', msg: 'Implementing'},
  {time: 97, seq: 3, run: 'r', type: 'state', msg: 'Started · private-message'}
 )
 f.b.chat.push({who: 'You', text: 'Inspect ' + root}, {who: 'Coordinator', text: 'See src/private-file.ts'})
 return {...f, task: t, peerSend: (msg: any, peer?: any) => remoteRequest(f.store, engine, msg, peer)}
}

test('hello handshake exchanges path-free capabilities and reports a match', () => {
 const {status, reply} = handshake({op: 'hello', capabilities: local})
 assert.deepEqual(reply, {ok: true, capabilities: local, compatibility: {level: 'match', legacy: false, missingFeatures: []}})
 assert.deepEqual([status.ok, status.level, status.legacy, status.peerContract], [true, 'match', false, CONTRACT_VERSION])
 assert.doesNotMatch(JSON.stringify(reply), /[\\/]|AIProjects|Kugelbrause|AgentDashboard|Users|owner|private-/)
})

test('a legacy peer without capabilities is degraded and keeps every existing operation', async () => {
 const {status, reply} = handshake({op: 'hello'})
 assert.deepEqual(reply.compatibility, {level: 'degraded', legacy: true, missingFeatures: newFeatures})
 assert.deepEqual([status.ok, status.peerContract], [true, LEGACY_CONTRACT])
 assert.ok(status.reasons.length > 0)
 const {b, calls, peerSend} = seeded()
 const {id, profile} = makeTask('Example')
 b.tasks.push({...makeTask('Task'), id})
 b.runs.push({id: 'run', live: true})
 const expected = [
  {op: 'chat', board, text: 'Plan', auto: true},
  {op: 'add', board, title: 'Example', profile},
  {op: 'deploy', board, id, profile, text: 'Read first'},
  {op: 'queue', board, parallel: false},
  {op: 'pause', board},
  {op: 'resumeQueue', board},
  {op: 'stop', board, id: 'run'}
 ]
 for (const d of expected) assert.equal((await peerSend(d, status)).ok, true, d.op)
 assert.deepEqual(calls, expected)
})

test('an incompatible or malformed peer keeps read access but cannot run operations', async () => {
 for (const peer of [peers.incompatible, peers.malformed]) {
  assert.deepEqual([peer.ok, peer.level], [false, 'incompatible'])
  const {b, calls, send, peerSend, task} = seeded()
  b.runs.push({id: 'run', live: true})
  assert.deepEqual(await peerSend({op: 'state'}, peer), await send({op: 'state'}))
  assert.deepEqual(await peerSend({op: 'dashboard'}, peer), await send({op: 'dashboard'}))
  // Every read-only action passes through unchanged.
  const readOnly = [
   {op: 'files', board, action: 'view'},
   {op: 'publishing', board, action: 'inspect'},
   {op: 'cloud', board, action: 'detect'},
   {op: 'cloud', board, action: 'history'},
   {op: 'cloud', board, action: 'logs', id: 'build'},
   {op: 'cloud', board, action: 'inspect', worker: 'site', domain: '', private: false, existing: false, preview: false, template: 'auto', autoRollback: false}
  ]
  for (const msg of readOnly) assert.equal((await peerSend(msg, peer)).ok, true, msg.op + ' ' + msg.action)
  for (const msg of [
   {op: 'chat', text: 'Plan'},
   {op: 'add', title: 'Example', profile: 'Developer'},
   {op: 'deploy', id: task.id, profile: 'Developer'},
   {op: 'queue'},
   {op: 'pause'},
   {op: 'resumeQueue'},
   {op: 'stop', id: 'run'},
   {op: 'coordinator', model: 'fixture', effort: 'low', mixed: false},
   {op: 'workerModel', profile: 'Developer', model: '', effort: ''},
   {op: 'verification', action: 'scan'},
   {op: 'publishing', action: 'off'},
   {op: 'cloud', action: 'redeploy'},
   {op: 'cloud', action: 'advice'},
   {op: 'cloud', action: 'health'},
   {op: 'importGitHub', url: 'https://github.com/example/project'},
   {op: 'archive', action: 'fresh'},
   {op: 'preset', action: 'reset'},
   {op: 'nexusMcp', client: 'claude', rpc: {}},
   {op: 'desktop', challenge: 'x'}
  ]) {
   assert.deepEqual(await peerSend({board, ...msg}, peer), {error: 'unsupported'}, msg.op)
  }
  assert.deepEqual(calls, readOnly)
 }
})

test('a peer that lacks a feature is refused only that feature', async () => {
 const {status} = handshake({op: 'hello', capabilities: {...local, features: local.features.filter(f => f !== 'publishing')}})
 assert.deepEqual(status.missingFeatures, ['publishing'])
 const {calls, peerSend} = seeded()
 assert.deepEqual(await peerSend({op: 'publishing', board, action: 'off'}, status), {error: 'unsupported'})
 assert.deepEqual(await peerSend({op: 'publishing', board, action: 'inspect'}, status), {ok: true, data: undefined})
 assert.deepEqual(await peerSend({op: 'add', board, title: 'Example', profile: 'Developer'}, status), {ok: true})
 assert.deepEqual(
  calls.map(c => c.op + ':' + (c.action || '')),
  ['publishing:inspect', 'add:']
 )
})

test('unknown peer models are reported and never routed or substituted', async () => {
 const advertised = [
  {name: 'claude-opus', levels: ['low', 'high']},
  {name: 'gpt-6.3-astra', levels: ['low']}
 ]
 const {status} = handshake({op: 'hello', capabilities: {...local, models: [...local.models, 'gpt-9-mystery']}})
 assert.equal(status.level, 'match')
 assert.ok(status.reasons.some(r => r.includes('gpt-9-mystery')))
 const {store, calls, peerSend} = seeded()
 ;(store as any).choices = structuredClone(advertised)
 // The peer's advertised model never extends this side's choices and is never replaced by one of them.
 for (const op of ['workerModel', 'coordinator']) {
  const msg = {op, board, profile: 'Developer', model: 'gpt-9-mystery', effort: 'low', mixed: false}
  assert.deepEqual(await peerSend(msg, status), {error: 'invalid'})
 }
 assert.deepEqual((store as any).choices, advertised)
 assert.deepEqual(calls, [])
 // A supported pair is forwarded verbatim, so a refused one is not a routing gap.
 assert.deepEqual(await peerSend({op: 'workerModel', board, profile: 'Developer', model: 'claude-opus', effort: 'high'}, status), {ok: true})
 assert.deepEqual(await peerSend({op: 'coordinator', board, model: 'claude-opus', effort: 'low', mixed: false}, status), {ok: true})
 assert.deepEqual(calls, [
  {op: 'workerModel', board, profile: 'Developer', model: 'claude-opus', effort: 'high'},
  {op: 'coordinator', board, mixed: false, model: 'claude-opus', effort: 'low'}
 ])
 // The contract check itself refuses the same advertised pair to a peer without model routing.
 const limited = handshake({op: 'hello', capabilities: {...local, features: local.features.filter(f => f !== 'modelRouting')}}).status
 assert.deepEqual(await peerSend({op: 'workerModel', board, profile: 'Developer', model: 'claude-opus', effort: 'high'}, limited), {error: 'unsupported'})
 assert.equal(calls.length, 2)
})

test('a relay session tracks its own handshake and exposes a path-free UI status', async () => {
 const {store, calls, send} = seeded()
 const engine = {
  async handle(d: any) {
   calls.push(d)
  }
 }
 const first: any = remoteSession(store, engine)
 // Before hello, requests behave exactly as without a contract.
 assert.equal(first.contract(), null)
 assert.deepEqual(await first.handle({op: 'pause', board}), {ok: true})
 const reply: any = await first.handle({op: 'hello', capabilities: {...local, contract: CONTRACT_VERSION + 1}})
 assert.deepEqual(reply, {ok: true, capabilities: local, compatibility: {level: 'incompatible', legacy: false, missingFeatures: []}})
 const status: any = first.contract()
 assert.deepEqual([status.ok, status.level, status.legacy, status.peerContract], [false, 'incompatible', false, CONTRACT_VERSION + 1])
 assert.deepEqual(Object.keys(status).sort(), ['legacy', 'level', 'missingFeatures', 'ok', 'peerContract', 'reasons'])
 assert.doesNotMatch(JSON.stringify(status), /[\\/]|AIProjects|Kugelbrause|private-/)
 // The status is a copy that callers cannot change.
 status.level = 'match'
 assert.equal(first.contract().level, 'incompatible')
 assert.deepEqual(await first.handle({op: 'resumeQueue', board}), {error: 'unsupported'})
 assert.deepEqual(await first.handle({op: 'state'}), await send({op: 'state'}))
 // A reconnect starts a new session without the previous peer's status.
 const second: any = remoteSession(store, engine)
 assert.equal(second.contract(), null)
 assert.deepEqual(await second.handle({op: 'resumeQueue', board}), {ok: true})
 await second.handle({op: 'hello'})
 assert.deepEqual([second.contract().level, second.contract().legacy, second.contract().missingFeatures], ['degraded', true, newFeatures])
 assert.deepEqual(await second.handle({op: 'pause', board}), {ok: true})
 assert.equal(first.contract().level, 'incompatible')
 assert.deepEqual(
  calls.map(c => c.op),
  ['pause', 'resumeQueue', 'pause']
 )
})

const newer = {...local, contract: CONTRACT_VERSION + 1}
// Read-only requests an incompatible peer keeps, as in the incompatible peer test above.
const readOnly = [
 {op: 'files', board, action: 'view'},
 {op: 'publishing', board, action: 'inspect'},
 {op: 'cloud', board, action: 'detect'},
 {op: 'cloud', board, action: 'history'},
 {op: 'cloud', board, action: 'logs', id: 'build'},
 {op: 'cloud', board, action: 'inspect', worker: 'site', domain: '', private: false, existing: false, preview: false, template: 'auto', autoRollback: false}
]

test('a later hello on the same connection never lifts an incompatible restriction', async () => {
 for (const first of [newer, {...local, root}]) {
  const {store, calls} = seeded()
  const engine = {
   async handle(d: any) {
    calls.push(d)
   }
  }
  const session: any = remoteSession(store, engine)
  await session.handle({op: 'hello', capabilities: first})
  const peerContract = session.contract().peerContract
  // A bare legacy hello, a malformed descriptor, a matching descriptor and a repeat of the first.
  for (const later of [{op: 'hello'}, {op: 'hello', capabilities: {contract: 'x'}}, {op: 'hello', capabilities: local}, {op: 'hello', capabilities: first}]) {
   const reply: any = await session.handle(later)
   assert.deepEqual([reply.ok, reply.compatibility.level, reply.compatibility.legacy], [true, 'incompatible', false])
   assert.deepEqual([session.contract().level, session.contract().peerContract], ['incompatible', peerContract])
   for (const msg of [{op: 'pause'}, {op: 'add', title: 'Example', profile: 'Developer'}, {op: 'publishing', action: 'off'}]) {
    assert.deepEqual(await session.handle({board, ...msg}), {error: 'unsupported'}, msg.op)
   }
   assert.equal((await session.handle({op: 'files', board, action: 'view'})).ok, true)
  }
  assert.deepEqual(
   calls.map(c => c.op + ':' + c.action),
   Array(4).fill('files:view')
  )
 }
})

test('a later hello on the same connection can tighten its status but never widen it', async () => {
 const {store, calls} = seeded()
 const engine = {
  async handle(d: any) {
   calls.push(d)
  }
 }
 const session: any = remoteSession(store, engine)
 assert.equal((await session.handle({op: 'hello', capabilities: local})).compatibility.level, 'match')
 assert.deepEqual(await session.handle({op: 'pause', board}), {ok: true})
 const without = (f: string) => ({...local, features: local.features.filter(x => x !== f)})
 assert.deepEqual((await session.handle({op: 'hello', capabilities: without('publishing')})).compatibility.missingFeatures, ['publishing'])
 assert.deepEqual(await session.handle({op: 'publishing', board, action: 'off'}), {error: 'unsupported'})
 // A descriptor missing another feature adds that refusal and keeps the earlier one.
 assert.deepEqual((await session.handle({op: 'hello', capabilities: without('chat')})).compatibility.missingFeatures, ['chat', 'publishing'])
 // A full descriptor or a bare legacy hello afterwards restores neither feature. The legacy hello adds its own.
 const laterHellos: [any, string, string[]][] = [
  [{op: 'hello', capabilities: local}, 'match', ['chat', 'publishing']],
  [{op: 'hello'}, 'degraded', [...newFeatures, 'chat', 'publishing']]
 ]
 for (const [later, level, missing] of laterHellos) {
  const reply: any = await session.handle(later)
  assert.deepEqual([reply.compatibility.level, reply.compatibility.missingFeatures], [level, missing])
  assert.deepEqual(await session.handle({op: 'publishing', board, action: 'off'}), {error: 'unsupported'})
  assert.deepEqual(await session.handle({op: 'chat', board, text: 'Plan'}), {error: 'unsupported'})
 }
 assert.deepEqual(await session.handle({op: 'resumeQueue', board}), {ok: true})
 assert.equal((await session.handle({op: 'hello', capabilities: newer})).compatibility.level, 'incompatible')
 assert.equal(session.contract().level, 'incompatible')
 assert.deepEqual(await session.handle({op: 'pause', board}), {error: 'unsupported'})
 assert.equal((await session.handle({op: 'files', board, action: 'view'})).ok, true)
 assert.deepEqual(
  calls.map(c => c.op),
  ['pause', 'resumeQueue', 'files']
 )
})

test('repeated legacy hellos on a never incompatible connection keep a usable legacy peer', async () => {
 const {b, store, calls} = seeded()
 const engine = {
  async handle(d: any) {
   calls.push(d)
  }
 }
 const session: any = remoteSession(store, engine)
 const {id, profile} = makeTask('Example')
 b.tasks.push({...makeTask('Task'), id})
 b.runs.push({id: 'run', live: true})
 const expected = [
  {op: 'chat', board, text: 'Plan', auto: true},
  {op: 'add', board, title: 'Example', profile},
  {op: 'deploy', board, id, profile, text: 'Read first'},
  {op: 'queue', board, parallel: false},
  {op: 'pause', board},
  {op: 'resumeQueue', board},
  {op: 'stop', board, id: 'run'}
 ]
 for (let i = 0; i < 3; i++) {
  const reply: any = await session.handle({op: 'hello'})
  assert.deepEqual(reply, {ok: true, capabilities: local, compatibility: {level: 'degraded', legacy: true, missingFeatures: newFeatures}})
  assert.deepEqual([session.contract().level, session.contract().legacy, session.contract().missingFeatures], ['degraded', true, newFeatures])
  for (const d of expected) assert.equal((await session.handle(d)).ok, true, d.op)
 }
 assert.deepEqual(calls, [...expected, ...expected, ...expected])
})

test('each connection keeps its own restrictions and a new connection is evaluated fresh', async () => {
 const {store, calls} = seeded()
 const engine = {
  async handle(d: any) {
   calls.push(d)
  }
 }
 const first: any = remoteSession(store, engine),
  second: any = remoteSession(store, engine)
 await first.handle({op: 'hello', capabilities: newer})
 await second.handle({op: 'hello'})
 assert.deepEqual([first.contract().level, second.contract().level, second.contract().legacy], ['incompatible', 'degraded', true])
 assert.deepEqual(await second.handle({op: 'pause', board}), {ok: true})
 assert.deepEqual(await first.handle({op: 'pause', board}), {error: 'unsupported'})
 await second.handle({op: 'hello'})
 assert.deepEqual(await second.handle({op: 'resumeQueue', board}), {ok: true})
 // An updated peer recovers by reconnecting: the new connection is evaluated only on its own hello.
 const third: any = remoteSession(store, engine)
 assert.equal(third.contract(), null)
 assert.equal((await third.handle({op: 'hello', capabilities: local})).compatibility.level, 'match')
 assert.deepEqual(await third.handle({op: 'stop', board, id: 'r'}), {ok: true})
 assert.equal(first.contract().level, 'incompatible')
 assert.deepEqual(await first.handle({op: 'resumeQueue', board}), {error: 'unsupported'})
 assert.deepEqual(
  calls.map(c => c.op),
  ['pause', 'resumeQueue', 'stop']
 )
})

test('read actions and redaction output are unchanged after any sequence of hellos', async () => {
 const {store, calls, send} = seeded()
 const before = {state: await send({op: 'state'}), dashboard: await send({op: 'dashboard'})}
 const engine = {
  async handle(d: any) {
   calls.push(d)
  }
 }
 const sequences = [
  [{op: 'hello'}, {op: 'hello'}],
  [
   {op: 'hello', capabilities: local},
   {op: 'hello', capabilities: newer}
  ],
  [{op: 'hello', capabilities: {...local, root}}, {op: 'hello'}],
  [
   {op: 'hello', capabilities: newer},
   {op: 'hello', capabilities: local}
  ]
 ]
 for (const hellos of sequences) {
  const session: any = remoteSession(store, engine)
  for (const hello of hellos) {
   await session.handle(hello)
   const level = session.contract().level
   assert.deepEqual({state: await session.handle({op: 'state'}), dashboard: await session.handle({op: 'dashboard'})}, before, level)
   for (const msg of readOnly) assert.equal((await session.handle(msg)).ok, true, level + ' ' + msg.op + ' ' + msg.action)
  }
 }
 assert.equal(calls.length, sequences.length * 2 * readOnly.length)
 assert.deepEqual(new Set(calls.map(c => c.op + ':' + c.action)), new Set(readOnly.map(m => m.op + ':' + m.action)))
 assert.deepEqual({state: await send({op: 'state'}), dashboard: await send({op: 'dashboard'})}, before)
})

test('a contract status inside local sync never reaches the remote dashboard', async () => {
 const {b, send} = seeded()
 const before: any = await send({op: 'dashboard'})
 for (const peer of Object.values(peers)) {
  const host: any = b
  host.localSync = {...host.localSync, contract: structuredClone(peer)}
  assert.deepEqual(await send({op: 'dashboard'}), before, peer.level)
 }
 assert.deepEqual(Object.keys(before.dashboard.boards[0].localSync).sort(), ['checked', 'head', 'message', 'peerHead', 'state'])
})

test('Remote receives only the failure kind and a path-free summary, plus the recorded model', async () => {
 const {b, send} = fixture()
 const t = makeTask('Fixture')
 b.tasks.push(t)
 const recovery = [{id: 'inspect', label: 'Inspect the run output', automatic: false}]
 b.runs.push(
  {
   id: 'provider',
   task: t.id,
   role: 'Builder',
   profile: 'Developer',
   status: 'Failed',
   live: false,
   model: 'claude-opus',
   effort: 'high',
   actual: {model: 'claude-opus-5-5', effort: 'high', modelSource: 'provider', effortSource: 'requested', extra: 'private-extra'},
   failure: {
    kind: 'provider',
    at: 5,
    attempts: 2,
    recovery,
    summary: 'Failed in C:\\Users\\private-user\\repo\\x.ts and /home/private-user/x.ts with token=private-token'
   }
  },
  {
   id: 'odd',
   task: t.id,
   role: 'Reviewer',
   profile: 'Reviewer',
   status: 'Blocked',
   live: false,
   parentRun: 'provider',
   actual: {model: 'C:\\private-model', effort: '/private-effort', modelSource: 'sneaky'},
   failure: {kind: 'private-kind', summary: {text: 'private-object'}, recovery: 'private-recovery'}
  },
  {id: 'old', task: t.id, role: 'Researcher', profile: 'Researcher', status: 'Failed', live: false}
 )
 const {dashboard} = await send({op: 'dashboard'})
 assert.ok(dashboard)
 const runs = new Map(dashboard.boards[0].runs.map((r: any) => [r.id, r]))
 const provider: any = runs.get('provider'),
  odd: any = runs.get('odd'),
  old: any = runs.get('old')
 assert.deepEqual(Object.keys(provider.failure).sort(), ['kind', 'summary'])
 assert.equal(provider.failure.kind, 'provider')
 assert.match(provider.failure.summary, /^Failed in /)
 assert.deepEqual(provider.actual, {model: 'claude-opus-5-5', effort: 'high', modelSource: 'provider', effortSource: 'requested'})
 assert.deepEqual(odd.failure, {kind: 'unknown', summary: ''})
 assert.deepEqual(odd.actual, {model: '', effort: '', modelSource: 'requested', effortSource: 'requested'})
 assert.equal('failure' in old, false)
 assert.equal('actual' in old, false)
 const text = JSON.stringify(dashboard.boards[0].runs)
 assert.doesNotMatch(text, /private-|Users|home|[\\]|"(?:recovery|attempts|at|label)"/)
 for (const r of [provider, odd]) assert.doesNotMatch(JSON.stringify(r.failure), /[\\/]/)
 const {state} = await send({op: 'state'})
 assert.doesNotMatch(JSON.stringify(state), /private-|failure/)
})

test('redaction output is unchanged for every peer status', async () => {
 const {send, peerSend} = seeded()
 const before = {state: await send({op: 'state'}), dashboard: await send({op: 'dashboard'})}
 for (const peer of [peers.match, peers.legacy, peers.incompatible, peers.malformed]) {
  assert.deepEqual({state: await peerSend({op: 'state'}, peer), dashboard: await peerSend({op: 'dashboard'}, peer)}, before, peer.level)
 }
 assert.deepEqual({state: await send({op: 'state'}), dashboard: await send({op: 'dashboard'})}, before)
 // No peer status reaches the dashboard. Its only contract data is the engine's own descriptor field.
 const {engineContract, ...rest} = (before.dashboard as any).dashboard
 assert.doesNotMatch(JSON.stringify(rest), /private-|AIProjects|threadId|checkOutput|diffText|capabilit|contract/)
 assert.deepEqual(engineContract, describeEngine(rest.models))
})

const DASHBOARD_KEYS = [
 'board',
 'boards',
 'team',
 'profiles',
 'model',
 'effort',
 'models',
 'coordinator',
 'imports',
 'slots',
 'backups',
 'resources',
 'chatStyle'
]
test('the Remote dashboard carries one redacted engine descriptor built from its own model list', async () => {
 const {store, send} = seeded()
 const offered = [
  {name: 'gpt-6.3-astra', levels: ['low', 'medium', 'high', 'xhigh', 'max', 'ultra']},
  {name: 'gpt-6.4-sol', levels: ['low', 'high']},
  ...claudeModels(),
  {name: 'C:\\Users\\owner\\model', levels: ['low']},
  {name: 'Private-Model', levels: ['low', '/private-effort']}
 ]
 ;(store as any).choices = offered
 const {dashboard} = await send({op: 'dashboard'})
 assert.ok(dashboard)
 assert.deepEqual(Object.keys(dashboard), [...DASHBOARD_KEYS, 'engineContract'])
 const d = dashboard.engineContract
 assert.deepEqual(validateDescriptor(d), {ok: true, descriptor: d})
 assert.deepEqual(Object.keys(d), ['contract', 'app', 'models', 'efforts', 'features'])
 // Only ids the redacted models list already exposes, in its order. Rejected entries are left out, not renamed.
 const exposed = dashboard.models.map((m: any) => m.name).filter((n: string) => /^[a-z0-9][a-z0-9.-]*$/.test(n))
 assert.deepEqual(d.models, exposed)
 assert.deepEqual(d.models, ['gpt-6.3-astra', 'gpt-6.4-sol', 'claude-sonnet', 'claude-opus', 'claude-fable'])
 assert.deepEqual(d.efforts, [...new Set(dashboard.models.flatMap((m: any) => m.levels))])
 assert.doesNotMatch(JSON.stringify(d), /[\\/@]|AIProjects|Kugelbrause|AgentDashboard|Users|owner|private|Private|fixture-host/)
 const status = compatibilityStatus(describeLocal(), d)
 assert.deepEqual([status.level, status.unknownModels, status.unknownEfforts], ['match', [], []])
 // Every model stays offered on Remote exactly as before.
 assert.deepEqual(
  dashboard.models.map((m: any) => m.name),
  ['gpt-6.3-astra', 'gpt-6.4-sol', 'claude-sonnet', 'claude-opus', 'claude-fable', 'Private-Model']
 )
})

test('existing redaction fixtures produce the same dashboard apart from the new descriptor', async () => {
 const {send} = seeded()
 const {dashboard} = await send({op: 'dashboard'})
 assert.ok(dashboard)
 const {engineContract, ...rest} = dashboard
 assert.deepEqual(Object.keys(rest), DASHBOARD_KEYS)
 // Without store.choices the dashboard exposes the team routing only; the descriptor mirrors exactly that.
 assert.equal(rest.models[0].name, 'fixture')
 assert.deepEqual(
  engineContract.models,
  rest.models.map((m: any) => m.name)
 )
 assert.deepEqual(engineContract.efforts, [...new Set(rest.models.flatMap((m: any) => m.levels))])
 assert.doesNotMatch(JSON.stringify(engineContract), /private-|AIProjects|Kugelbrause|Users|[\\/]/)
 assert.deepEqual((await send({op: 'dashboard'})).dashboard, dashboard)
})

test('a hello without capabilities causes no error and no incompatibility on the Remote dashboard', async () => {
 const {store, calls} = seeded()
 ;(store as any).choices = [{name: 'gpt-6.3-astra', levels: ['low', 'high']}, ...claudeModels()]
 const engine = {
  async handle(d: any) {
   calls.push(d)
  }
 }
 const session: any = remoteSession(store, engine)
 const reply: any = await session.handle({op: 'hello'})
 assert.equal(reply.ok, true)
 assert.notEqual(session.contract().level, 'incompatible')
 const result: any = await session.handle({op: 'dashboard'})
 assert.equal(result.error, undefined)
 const status = compatibilityStatus(describeLocal(), result.dashboard.engineContract)
 assert.deepEqual([status.level, status.engineVersion, status.action], ['match', CONTRACT_VERSION, null])
 // A dashboard without the field, as an older engine sends it, reads as legacy and stays usable.
 const {engineContract, ...older} = result.dashboard
 const legacy = compatibilityStatus(describeLocal(), (older as any).engineContract)
 assert.deepEqual([legacy.level, legacy.engineVersion, legacy.action], ['legacy', null, null])
 assert.deepEqual(await session.handle({op: 'pause', board}), {ok: true})
 assert.deepEqual(
  calls.map(c => c.op),
  ['pause']
 )
})

// Delivery fields (3.8). Remote receives only validated numbers and enumerated ids, rebuilt field by field.
type DeliveryField = 'timings' | 'wait' | 'route' | 'install'
const LEGACY_RUN_KEYS = [
 'id',
 'task',
 'parentRun',
 'profile',
 'role',
 'conversationTurn',
 'status',
 'live',
 'phase',
 'main',
 'time',
 'last',
 'finished',
 'tokens',
 'attempt',
 'model',
 'effort',
 'mode',
 'merge',
 'checkStatus',
 'reviewStatus',
 'dismissed',
 'approvalCount',
 'approvals'
]
const at = 1_800_000_000_000
const span = {stage: 'active', start: at, end: at + 1000, attempt: 1}
const delivery = {
 timings: {spans: [span, {stage: 'queue', start: at + 1000, attempt: 1}]},
 wait: {reason: 'integration-queue', since: at + 1000, position: 2, of: 3},
 route: {
  rule: 'sensitive-review',
  source: 'adaptive',
  effort: 'max',
  floor: 'high',
  sensitive: ['sandbox', 'credentials'],
  mismatch: {wanted: 'ultra', used: 'max', why: 'not-offered'}
 },
 install: {source: 'store-hit', ms: 1200, waitedMs: 300, retries: 1, warmed: true}
}
// Path-like strings in every form Remote redacts, plus out-of-range numbers, nested objects and arrays.
const hostileValues: unknown[] = [
 'C:\\Users\\private-user\\repo',
 String.raw`\\private-host\share`,
 '~/private-home',
 '/home/private-user/x',
 'src/private-file.ts',
 'unknown-rule',
 -1,
 -0.5,
 1e300,
 Number.MAX_SAFE_INTEGER + 2,
 Infinity,
 NaN,
 null,
 {nested: 'C:\\Users\\private-user'},
 ['C:\\Users\\private-user']
]
function hostileDelivery() {
 const out: [DeliveryField, unknown][] = []
 const {wait, route, install} = delivery
 for (const bad of hostileValues) {
  for (const key of Object.keys(span)) out.push(['timings', {spans: [{...span, [key]: bad}]}])
  out.push(['timings', {spans: bad}], ['timings', bad])
  for (const key of Object.keys(wait)) out.push(['wait', {...wait, [key]: bad}])
  out.push(['wait', bad])
  for (const key of Object.keys(route)) out.push(['route', {...route, [key]: bad}])
  for (const key of Object.keys(route.mismatch)) out.push(['route', {...route, mismatch: {...route.mismatch, [key]: bad}}])
  out.push(['route', {...route, sensitive: [bad]}], ['route', bad])
  for (const key of Object.keys(install)) out.push(['install', {...install, [key]: bad}])
  out.push(['install', bad])
 }
 // An oversized span list and arrays where objects are expected.
 out.push(['timings', {spans: Array.from({length: 49}, (_, i) => ({stage: 'active', start: i, end: i + 1, attempt: 1}))}])
 for (const field of ['timings', 'wait', 'route', 'install'] as const) out.push([field, [delivery[field]]])
 out.push(['route', {...route, mismatch: [route.mismatch]}], ['route', {...route, rule: 'unknown-rule'}])
 return out
}

test('valid delivery fields reach the Remote dashboard with exactly the allow-listed keys', async () => {
 const {b, send} = fixture()
 const t = makeTask('Fixture')
 b.tasks.push(t)
 // Each saved record also holds private extras that must never be forwarded.
 b.runs.push({
  id: 'r',
  task: t.id,
  role: 'Builder',
  profile: 'Developer',
  live: true,
  status: 'Running',
  phase: 'Waiting for integration',
  timings: {...delivery.timings, spans: delivery.timings.spans.map(s => ({...s, label: 'private-label'})), note: 'private-note'},
  wait: {...delivery.wait, note: 'C:\\Users\\private-user\\repo'},
  route: {...delivery.route, reason: 'private-reason', path: 'src/private-file.ts', mismatch: {...delivery.route.mismatch, detail: 'private-detail'}},
  install: {...delivery.install, cache: '/home/private-user/cache', command: 'private-command'}
 })
 const {dashboard} = await send({op: 'dashboard'})
 assert.ok(dashboard)
 const run: any = dashboard.boards[0].runs[0]
 assert.deepEqual(Object.keys(run), [...LEGACY_RUN_KEYS, 'timings', 'wait', 'route', 'install'])
 assert.deepEqual(run.timings, delivery.timings)
 assert.deepEqual(Object.keys(run.timings.spans[0]), ['stage', 'start', 'end', 'attempt'])
 assert.deepEqual(Object.keys(run.timings.spans[1]), ['stage', 'start', 'attempt'])
 assert.deepEqual(run.wait, delivery.wait)
 assert.deepEqual(run.route, delivery.route)
 assert.deepEqual(run.install, delivery.install)
 assert.equal(run.phase, 'Waiting for integration')
 assert.equal(dashboard.boards[0].waitingToIntegrate, 1)
 assert.doesNotMatch(JSON.stringify(dashboard.boards[0].runs), /private-|Users|home|[\\]|"(?:label|note|path|detail|cache|command)"/)
 // Optional fields stay absent when the saved record has none, and the full 48 spans are kept.
 const spans = Array.from({length: 48}, (_, i) => ({stage: 'test', start: i, end: i + 1, attempt: 2}))
 b.runs[0] = {
  id: 'r',
  live: true,
  timings: {spans},
  wait: {reason: 'review-slot', since: 5},
  route: {rule: 'qa', source: 'team', effort: 'high'},
  install: {source: 'npm', ms: 0, waitedMs: 0, retries: 0, warmed: false}
 }
 const next: any = (await send({op: 'dashboard'})).dashboard?.boards[0]
 assert.deepEqual(next.runs[0].timings, {spans})
 assert.deepEqual(next.runs[0].wait, {reason: 'review-slot', since: 5})
 assert.deepEqual(next.runs[0].route, {rule: 'qa', source: 'team', effort: 'high'})
 assert.deepEqual(next.runs[0].install, {source: 'npm', ms: 0, waitedMs: 0, retries: 0, warmed: false})
 assert.equal('waitingToIntegrate' in next, false)
})

test('hostile delivery values are dropped and leave the Remote dashboard unchanged', async () => {
 const {b, send} = fixture()
 const legacy: FixtureRun = {id: 'h', live: true, status: 'Running', phase: 'Implementing'}
 b.runs = [{...legacy}]
 const before = (await send({op: 'dashboard'})).dashboard
 assert.ok(before)
 const variants = hostileDelivery()
 assert.ok(variants.length > 400)
 for (const [field, value] of variants) {
  const run: FixtureRun = {...legacy}
  run[field] = value
  b.runs = [run]
  const {dashboard} = await send({op: 'dashboard'})
  assert.deepEqual(dashboard, before, field)
  assert.doesNotMatch(JSON.stringify(dashboard?.boards[0].runs), /private-|unknown-rule|nested|e\+300|Infinity/, field)
 }
})

test('a legacy run and a legacy board keep the projection they had before the delivery fields', async () => {
 const {b, store, send} = seeded()
 const {dashboard} = await send({op: 'dashboard'})
 assert.ok(dashboard)
 const selected: any = dashboard.boards[0]
 assert.deepEqual(Object.keys(selected.runs[0]), LEGACY_RUN_KEYS)
 assert.equal('waitingToIntegrate' in selected, false)
 // Invalid delivery records on every run change nothing, on the dashboard or in the state reply.
 const state = await send({op: 'state'})
 for (const r of b.runs) Object.assign(r, {timings: [], wait: {reason: 'private-reason', since: 1}, route: {rule: 'private-rule'}, install: 'private-install'})
 assert.deepEqual((await send({op: 'dashboard'})).dashboard, dashboard)
 assert.deepEqual(await send({op: 'state'}), state)
 // Another paired board keeps its minimal live summary, whatever delivery data its runs hold.
 const other = store.db.boards[2]
 other.root = 'C:\\AIProjects\\AgentDashboard'
 other.runs.push({id: 'o', live: true, profile: 'Other agent', ...delivery}, {id: 'p', live: true, wait: {reason: 'integration-queue', since: 1}})
 const both = (await send({op: 'dashboard'})).dashboard
 assert.ok(both)
 assert.deepEqual(both.boards[1].runs, [
  {live: true, parentRun: ''},
  {live: true, parentRun: ''}
 ])
 assert.equal('waitingToIntegrate' in both.boards[1], false)
})

test('waitingToIntegrate counts only live runs with a valid integration-queue wait', async () => {
 const {b, send} = fixture()
 const queued = {reason: 'integration-queue', since: at}
 b.runs.push(
  {id: 'a', live: true, wait: queued},
  {id: 'b', live: true, wait: {...queued, position: 1, of: 2}},
  {id: 'c', live: false, wait: queued},
  {id: 'd', live: true, wait: {reason: 'review-slot', since: at}},
  {id: 'e', live: true, wait: {...queued, reason: 'C:\\Users\\private-user'}},
  {id: 'f', live: true, wait: {...queued, since: -1}},
  {id: 'g', live: true, wait: {...queued, position: 1e300}},
  {id: 'h', live: true, wait: [queued]},
  {id: 'i', live: true, wait: {nested: queued}},
  {id: 'j', live: true}
 )
 const {dashboard} = await send({op: 'dashboard'})
 assert.ok(dashboard)
 assert.equal(dashboard.boards[0].waitingToIntegrate, 2)
 assert.deepEqual(
  dashboard.boards[0].runs.filter(r => r.wait).map(r => r.id),
  ['a', 'b', 'c', 'd']
 )
})

test('board delivery settings, batch and publication records never reach Remote', async () => {
 const {b, send} = seeded()
 const before = {dashboard: await send({op: 'dashboard'}), state: await send({op: 'state'})}
 Object.assign(b, {
  delivery: {
   review: {parallel: 3},
   batch: {enabled: true, max: 4},
   effort: {
    enabled: true,
    table: {'routine-review': 'medium', implementation: 'high', qa: 'high', architecture: 'max', 'sensitive-review': 'max'},
    sensitivePaths: ['kx9leak-keys/secrets']
   }
  },
  batches: [{id: 'kx9leak-batch', base: 'a'.repeat(40), tip: 'b'.repeat(40), runs: ['r'], mode: 'tip', status: 'advanced', created: 1}],
  publications: [{tip: 'c'.repeat(40), base: 'd'.repeat(40), branch: 'kx9leak-branch', at: 1, push: 'pushed', release: 'none'}]
 })
 const after = {dashboard: await send({op: 'dashboard'}), state: await send({op: 'state'})}
 assert.deepEqual(after, before)
 assert.doesNotMatch(JSON.stringify(after), /kx9leak|"delivery"|sensitivePaths|"batches"|"publications"|routine-review/)
})

test('the delivery phases reach Remote while a phase holding a path or commit falls back to the status', async () => {
 const {b, send} = fixture()
 const labels = [
  'Waiting for integration',
  'Waiting for a review slot',
  'Preparing combined revision',
  'Testing combined batch',
  'Reviewing combined batch',
  'Rebuilding candidate on a new base',
  'Splitting batch',
  'Publishing verified merge',
  'Reconciling after restart'
 ]
 const withheld = ['Publishing verified merge C:\\Users\\private-user\\repo', 'Splitting batch /home/private-user/x', 'Publishing verified merge abcdef1234']
 b.runs = [...labels, ...withheld].map((phase, i) => ({id: 'r' + i, live: true, status: 'Running', phase}))
 b.events = [...labels, ...withheld].map((msg, i) => ({seq: i, time: i, type: 'phase', msg}))
 const {dashboard} = await send({op: 'dashboard'})
 assert.ok(dashboard)
 assert.deepEqual(
  dashboard.boards[0].runs.map(r => r.phase),
  [...labels, 'Running', 'Running', 'Running']
 )
 assert.deepEqual(
  dashboard.boards[0].events.map(e => e.msg),
  [...labels, 'Phase changed', 'Phase changed', 'Phase changed']
 )
 assert.doesNotMatch(JSON.stringify(dashboard.boards[0]), /private-|abcdef1234/)
})

const jobInput = {name: 'Morning check', prompt: 'Look for failing tests.', schedule: {kind: 'daily', time: '09:00'}, active: true, start: 'auto'} as const
const savedJob = (fields: Partial<Job> = {}): Job => ({...jobInput, id: 'job-1', created: 5, history: [], ...fields})

test('a job passes with a valid schedule and is refused with time 24:00', async () => {
 const {b, send, calls} = fixture()
 b.jobs = [savedJob()]
 const save = {op: 'job', board, action: 'save', job: jobInput}
 assert.deepEqual(await send({...save, check: 'unsafe', active: false}), {ok: true})
 assert.deepEqual(await send({...save, id: 'job-1'}), {ok: true})
 for (const action of ['remove', 'run']) assert.deepEqual(await send({op: 'job', board, action, id: 'job-1', job: jobInput}), {ok: true})
 assert.deepEqual(await send({op: 'job', board, action: 'toggle', id: 'job-1', active: false}), {ok: true})
 assert.deepEqual(calls, [
  save,
  {...save, id: 'job-1'},
  {op: 'job', board, action: 'remove', id: 'job-1'},
  {op: 'job', board, action: 'run', id: 'job-1'},
  {op: 'job', board, action: 'toggle', id: 'job-1', active: false}
 ])
 for (const bad of [
  {...save, job: {...jobInput, schedule: {kind: 'daily', time: '24:00'}}},
  {...save, job: {...jobInput, prompt: 'p'.repeat(6001)}},
  {...save, job: {...jobInput, history: []}},
  {...save, job: undefined},
  {...save, id: 'missing'},
  {...save, id: null},
  {op: 'job', board, action: 'run'},
  {op: 'job', board, action: 'remove', id: 'missing'},
  {op: 'job', board, action: 'toggle', id: 'job-1', active: 'yes'},
  {op: 'job', board, action: 'start', id: 'job-1'}
 ])
  assert.deepEqual(await send(bad), {error: 'invalid'}, JSON.stringify(bad).slice(0, 120))
 assert.equal(calls.length, 5)
})

test('without verified merging a job can only be switched off or removed from Remote', async () => {
 const {b, send, calls} = fixture()
 b.mode = 'manual'
 b.jobs = [savedJob()]
 for (const request of [
  {action: 'save', job: jobInput},
  {action: 'save', job: jobInput, active: false},
  {action: 'run', id: 'job-1'},
  {action: 'toggle', id: 'job-1', active: true}
 ])
  assert.deepEqual(await send({op: 'job', board, ...request}), {error: 'verification'})
 assert.deepEqual(await send({op: 'job', board, action: 'toggle', id: 'job-1', active: false}), {ok: true})
 assert.deepEqual(await send({op: 'job', board, action: 'remove', id: 'job-1'}), {ok: true})
 assert.equal(calls.length, 2)
})

test('the Remote dashboard shows the jobs of the selected project without file names', async () => {
 const {b, send} = fixture()
 const before = (await send({op: 'dashboard'})).dashboard
 assert.ok(before)
 assert.equal('jobs' in before.boards[0], false)
 const secret = 'C:\\Users\\owner\\private.txt'
 b.jobs = [
  savedJob({
   prompt: 'Read ' + secret,
   next: 90,
   tasks: ['task-1', 'bad id!'],
   history: [
    {at: 7, status: 'failed', reason: 'Cannot open ' + secret},
    {at: 8, status: 'done'}
   ]
  })
 ]
 b.chat = [{who: 'You', text: 'Look for failing tests.', job: 'Check ' + secret}]
 const {dashboard} = await send({op: 'dashboard'})
 assert.ok(dashboard)
 assert.deepEqual(dashboard.boards[0].jobs, [
  {
   ...savedJob(),
   prompt: 'Read [path]',
   next: 90,
   tasks: ['task-1'],
   history: [
    {at: 7, status: 'failed', reason: 'Cannot open [path]'},
    {at: 8, status: 'done'}
   ]
  }
 ])
 assert.deepEqual(dashboard.boards[0].chat, [{who: 'You', text: 'Look for failing tests.', job: 'Check [path]'}])
 assert.doesNotMatch(JSON.stringify(dashboard), /private\.txt/)
})

test('an edit from Remote keeps the file names that it was not shown', async () => {
 const {b, send, calls} = fixture()
 const prompt = 'Compare src/app/main.tsx with docs/LAYOUT.md.\nThen read C:\\notes\\today.txt'
 b.jobs = [savedJob({name: 'CI/CD check', prompt})]
 const shown = (await send({op: 'dashboard'})).dashboard?.boards[0].jobs?.[0]
 assert.ok(shown)
 assert.deepEqual([shown.name, shown.prompt], ['[path] check', 'Compare [path] with [path]\nThen read [path]'])
 const save = async (job: object) => {
  calls.length = 0
  const answer = await send({op: 'job', board, action: 'save', id: 'job-1', job: {...jobInput, name: shown.name, prompt: shown.prompt, ...job}})
  return answer.ok ? [calls[0].job.name, calls[0].job.prompt] : answer
 }
 assert.deepEqual(await save({start: 'propose'}), ['CI/CD check', prompt])
 assert.deepEqual(await save({name: 'Nightly [path]', prompt: 'First compare [path] with [path]\nThen skim [path]'}), [
  'Nightly CI/CD',
  'First compare src/app/main.tsx with docs/LAYOUT.md.\nThen skim C:\\notes\\today.txt'
 ])
 assert.deepEqual(await save({prompt: 'Look for slow tests.'}), ['CI/CD check', 'Look for slow tests.'])
 // With one mark missing, a name could end up in the wrong place.
 assert.deepEqual(await save({prompt: 'Compare [path] with [path]'}), {error: 'invalid'})
 // Marks that the owner typed cannot be told from hidden names once the text has changed.
 b.jobs = [savedJob({prompt: 'Replace [path] in docs/README.md'})]
 assert.deepEqual(await save({name: 'Marks', prompt: 'Replace [path] in [path]'}), ['Marks', 'Replace [path] in docs/README.md'])
 assert.deepEqual(await save({name: 'Marks', prompt: 'Replace all [path] in [path]'}), {error: 'invalid'})
 assert.deepEqual(await save({name: 'Marks', prompt: 'Replace [path] everywhere'}), {error: 'invalid'})
 assert.deepEqual(await save({name: 'Marks', prompt: 7}), {error: 'invalid'})
})

// A step that two models try. Both are ready, and the reviewer has recommended the first.
const routes = [
 {model: 'gpt-6.3-astra', effort: 'low'},
 {model: 'claude-opus', effort: 'high'}
]
function contested(mode: string, settings: Partial<RemoteControl> = {review: true}) {
 const made = fixture()
 const {b, store} = made
 b.mode = mode
 Object.assign(store.db, {remoteControl: {...remoteDefaults, ...settings}})
 const ids = ['login-a1', 'login-a2']
 const recommendation = {attempt: 'login-a1', reasons: 'It keeps src/private/login.ts short. Signed by owner@example.com.'}
 const step = {...makeTask('Fix the login'), id: 'login', status: 'Awaiting approval'}
 b.tasks.push(
  {...step, contest: {models: routes, attempts: ids, recommendation, compared: true}},
  ...ids.map((id, i) => ({...step, ...routes[i], id, kind: 'attempt', parent: 'login'})),
  {...makeTask('Other'), id: 'other'}
 )
 Object.assign(b, {auto: ['login-a2', 'other']})
 const done = {role: 'Builder', main: true, live: false, status: 'Awaiting approval', mode: 'manual', candidate, browserStatus: 'passed'}
 const files = {files: 'src/private/login.ts', fileStats: [{path: 'src/private/login.ts', added: 4, removed: 1}]}
 b.runs.push(
  {...done, ...files, id: 'r1', task: ids[0]},
  {...done, id: 'r2', task: ids[1]},
  {id: 'judge', task: 'login', role: 'Reviewer', live: true, comparison: true}
 )
 return made
}

test('the Remote dashboard shows several models at their step, without file names', async () => {
 const {send, b} = contested('manual')
 // Only what the dashboard shows of a model leaves the PC, whatever else a saved record holds.
 for (const t of b.tasks) if (t.contest) t.contest.models = routes.map(route => ({...route, note: 'src/private/notes.md'}))
 const {dashboard} = await send({op: 'dashboard'})
 assert.ok(dashboard)
 const [shown] = dashboard.boards
 assert.deepEqual(
  shown.tasks.map(t => [t.id, t.contest]),
  [
   [
    'login',
    {
     models: routes,
     attempts: [
      {id: 'login-a1', status: 'Awaiting approval'},
      {id: 'login-a2', status: 'Awaiting approval'}
     ],
     recommendation: {attempt: 'login-a1', reasons: 'It keeps [path] short. Signed by [email].'}
    }
   ],
   ['other', undefined]
  ]
 )
 // An attempt that is done waits for nothing. One that has not started keeps its step in the queue, under the step's own id.
 assert.deepEqual(shown.auto, ['other'])
 const waiting = b.tasks.find(t => t.id === 'login-a2')
 assert.ok(waiting)
 waiting.status = 'Planned'
 assert.deepEqual((await send({op: 'dashboard'})).dashboard?.boards[0].auto, ['login', 'other'])
 waiting.status = 'Awaiting approval'
 assert.deepEqual(
  shown.runs.map(r => [r.id, r.task, r.main, r.contest, r.browserStatus, r.size, r.comparison]),
  [
   ['r1', 'login', false, 'login-a1', 'passed', {files: 1, added: 4, removed: 1}, undefined],
   ['r2', 'login', false, 'login-a2', 'passed', {files: 0}, undefined],
   ['judge', 'login', false, undefined, undefined, undefined, true]
  ]
 )
 const {state} = await send({op: 'state'})
 assert.deepEqual(
  [state?.tasks.map(t => t.id), state?.runs.map(r => r.task)],
  [
   ['login', 'other'],
   ['login', 'login', 'login']
  ]
 )
 assert.doesNotMatch(JSON.stringify([dashboard, state]), /private|owner@/)
})

test('an attempt is picked from Remote by its step and the exact change', async () => {
 const pick = {op: 'choose', board, id: 'login', attempt: 'login-a1', candidate}
 for (const mode of ['manual', 'verified']) {
  const {send, calls} = contested(mode)
  assert.deepEqual(await send({...pick, text: 'more'}), {ok: true})
  assert.deepEqual(calls, [pick])
 }
 const {send, calls} = contested('manual')
 const wrong = [
  ...[undefined, 'missing', 'other', 'r1', 'login-a1', ['login']].map(id => ({id})),
  ...[undefined, 'login', 'login-a3', 'r1', ['login-a1']].map(attempt => ({attempt})),
  ...[undefined, '', 'HEAD', candidate + '\n', [candidate]].map(value => ({candidate: value}))
 ]
 for (const fields of wrong) assert.deepEqual(await send({...pick, ...fields}), {error: 'invalid'}, JSON.stringify(fields))
 assert.deepEqual(calls, [])
})

test('a pick from Remote needs the review switch, and a project where the website may start work', async () => {
 const pick = {op: 'choose', board, id: 'login', attempt: 'login-a1', candidate}
 const off = {review: false, approvals: true}
 // A direct project would merge without a check, so it is picked at the PC.
 for (const [made, error] of [
  [contested('manual', off), 'verification'],
  [contested('verified', off), 'invalid'],
  [contested('direct'), 'verification']
 ] as const) {
  assert.deepEqual(await made.send(pick), {error})
  assert.deepEqual(made.calls, [])
 }
})

test('Remote stops and declines all attempts at their step, and never names one as a step', async () => {
 const {send, calls} = contested('verified')
 for (const op of ['stop', 'decline']) assert.deepEqual(await send({op, board, id: 'login'}), {ok: true}, op)
 assert.deepEqual(calls.splice(0), [
  {op: 'stop', board, id: 'login'},
  {op: 'decline', board, id: 'login'}
 ])
 for (const request of [
  {op: 'stop', id: 'other'},
  {op: 'stop', id: 'login-a1'},
  {op: 'decline', id: 'other'},
  {op: 'decline', id: 'login-a1'},
  {op: 'approve', id: 'login', candidate},
  {op: 'deploy', id: 'login-a1', profile: 'Developer'},
  {op: 'add', title: 'Next', profile: 'Developer', parent: 'login-a1'},
  {op: 'add', title: 'Next', profile: 'Developer', depends: ['login-a1']}
 ])
  assert.deepEqual(await send({board, ...request}), {error: 'invalid'}, JSON.stringify(request))
 assert.deepEqual(calls, [])
})
