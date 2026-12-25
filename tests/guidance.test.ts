import assert from 'node:assert/strict'
import test from 'node:test'
import {guidanceSnapshot, guidancePrompt, deliverGuidance} from '../engine/coordinator/guidance.ts'

// The live run, task and slot records the controller keeps in memory. A slot has no agent while its worktree is prepared.
type Run = {
 id: string
 task: string
 profile: string
 role: string
 live: boolean
 phase: string
 backend: string
 attempt: number
 threadId: string
 model?: string
 stop?: string
 parentRun?: string
 approvals?: {id: string}[]
}
type Task = {id: string; title: string; detail: string; archivedAt?: number; kind?: string; parent?: string}
type Board = {sessionId: string; runs: Run[]; tasks: Task[]}
type Agent = {steer: (text: string) => Promise<void>}
type Slot = {r: Run; b: Board; agent?: Agent; control: AbortController}

function fixture() {
 const b: Board = {sessionId: 'chat', runs: [], tasks: []}
 const active = new Map<string, Slot>(),
  sent: string[][] = []
 function worker(id: string, extra: Partial<Run> = {}) {
  const r: Run = {
   id,
   task: 'task-' + id,
   profile: 'Developer',
   role: 'Builder',
   live: true,
   phase: 'Implementing',
   backend: 'app-server',
   attempt: 1,
   threadId: 'privateThread',
   ...extra
  }
  const t: Task = {id: r.task, title: 'Improve ' + id, detail: 'privateDetail'}
  const agent: Agent = {
   async steer(text: string) {
    sent.push([id, text])
   }
  }
  const slot = {r, b, agent, control: new AbortController()}
  active.set(id, slot)
  b.runs.push(r)
  b.tasks.push(t)
  return slot
 }
 return {b, active, sent, worker, snap: () => guidanceSnapshot(b, active)}
}

test('coordinator sees only live top-level workers on this board with minimal context', async () => {
 const {b, worker, sent, snap} = fixture()
 worker('coordinator', {role: 'Coordinator'})
 worker('child', {role: 'Reviewer', parentRun: 'owner'})
 worker('suite', {role: 'Verification'})
 worker('other').b = {...b}
 worker('finished', {live: false})
 worker('stopped', {stop: 'Stopped'})
 assert.equal(guidancePrompt(snap()), '')
 worker('frontend')
 worker('design', {role: 'Researcher', phase: 'Inspecting'})
 const view = snap(),
  prompt = guidancePrompt(view)
 assert.match(prompt, /"run":"frontend"/)
 assert.match(prompt, /"run":"design"/)
 assert.doesNotMatch(prompt, /privateThread|privateDetail|"(child|suite|other|finished|stopped|coordinator)"/)
 assert.deepEqual(await deliverGuidance(view, 'Question?', undefined), [])
 assert.deepEqual(await deliverGuidance(view, 'Question?', []), [])
 const text = 'Keep the existing spacing.\nUse the accent color.'
 const targets = [{run: 'frontend'}, {run: 'frontend'}, {run: 'other'}, {run: 'design', attempt: 1}]
 const [receipts, replay] = await Promise.all([deliverGuidance(view, text, targets), deliverGuidance(view, text, targets)])
 assert.deepEqual(
  receipts.map(r => r.status),
  ['sent', 'failed', 'sent']
 )
 assert.equal(receipts[0].task, 'task-frontend')
 assert.equal(receipts[1].task, '')
 assert.equal(replay[0].status, 'failed')
 assert.deepEqual(sent, [
  ['frontend', text],
  ['design', text]
 ])
})

test('invalid recipients, conflicting attempts and additional model instructions fail before any delivery', async () => {
 const {worker, snap, sent} = fixture()
 worker('a')
 for (const targets of [
  'all',
  {run: 'a'},
  [null],
  [{run: 'a', text: 'replace my instructions'}],
  [{run: 'a'}, {run: 'a', attempt: 2}],
  [{run: 'a', attempt: '1'}],
  [{run: '*'}],
  Array.from({length: 17}, () => ({run: 'a'}))
 ]) {
  assert.equal((await deliverGuidance(snap(), 'owner', targets))[0].status, 'failed')
 }
 for (const text of [' ', 'a'.repeat(12001)]) {
  assert.equal((await deliverGuidance(snap(), text, [{run: 'a'}]))[0].status, 'failed')
 }
 assert.deepEqual(sent, [])
})

test('the same run ID cannot redirect instructions to a new slot, agent, attempt, task or conversation', async () => {
 const {b, active, worker, snap, sent} = fixture()
 const replaced = worker('replaced'),
  next = worker('next'),
  resumed = worker('resumed')
 const archived = worker('archived'),
  stopped = worker('stopped'),
  pending = worker('pending')
 const merging = worker('merging'),
  other = worker('other')
 worker('stale-ui')
 const view = snap()
 active.set('replaced', {...replaced})
 next.agent = {...next.agent}
 resumed.r.attempt++
 const archivedTask = b.tasks.find(t => t.id === archived.r.task)
 assert.ok(archivedTask)
 archivedTask.archivedAt = Date.now()
 stopped.control.abort()
 pending.r.approvals = [{id: 'secret'}]
 merging.r.phase = 'Independent review'
 other.r.task = 'task-resumed'
 worker('new')
 const targets = Array.from(active.keys(), run => ({run, attempt: run === 'stale-ui' ? 2 : 1}))
 const receipts = await deliverGuidance(view, 'owner', targets)
 assert.equal(receipts.length, targets.length)
 assert.ok(receipts.every(r => r.status === 'failed'))
 const waiting = receipts.find(r => r.run === 'pending')
 assert.ok(waiting)
 assert.match(waiting.reason, /permission/)
 const switched = snap()
 b.sessionId = 'another'
 assert.equal((await deliverGuidance(switched, 'owner', [{run: 'new'}]))[0].status, 'failed')
 assert.deepEqual(sent, [])
})

test('only known unsupported runtimes or preparing assignments can use a same-run follow-up', async () => {
 const {worker, sent, snap} = fixture()
 const claude = worker('claude', {backend: 'claude', model: 'claude-opus'})
 const cli = worker('cli', {backend: 'cli'})
 const setup: Slot = worker('setup', {phase: 'Preparing worktree'})
 setup.agent = undefined
 const bad = worker('bad')
 bad.agent.steer = async () => {
  throw Error('private command or path')
 }
 worker('live', {role: 'Reviewer', phase: 'Inspecting'})
 const targets = ['claude', 'cli', 'setup', 'bad', 'live'].map(run => ({run}))
 const immediate = await deliverGuidance(snap(), 'first', targets.slice(0, 3))
 assert.deepEqual(
  immediate.map(r => r.status),
  ['unsupported', 'unsupported', 'failed']
 )
 const deferred: any[] = []
 const receipts = await deliverGuidance(snap(), 'owner', targets, (r, text) => {
  deferred.push([r, text])
  return true
 })
 assert.deepEqual(
  receipts.map(r => r.status),
  ['queued', 'queued', 'queued', 'failed', 'sent']
 )
 assert.deepEqual(deferred, [
  [claude.r, 'owner'],
  [cli.r, 'owner'],
  [setup.r, 'owner']
 ])
 assert.deepEqual(sent, [['live', 'owner']])
 assert.doesNotMatch(JSON.stringify(receipts), /private command/)
 const rejected = await deliverGuidance(snap(), 'x', targets.slice(0, 2), r => {
  if (r === cli.r) throw Error('private')
  return false
 })
 assert.deepEqual(
  rejected.map(r => r.status),
  ['unsupported', 'failed']
 )
})

test('receipts report delivered, queued until the next turn, or not deliverable with the caller’s reason', async () => {
 const {worker, sent, snap} = fixture()
 worker('live')
 worker('queued', {backend: 'cli'})
 worker('full', {backend: 'claude', model: 'claude-opus'})
 worker('closing', {backend: 'cli'})
 const reasons: Record<string, boolean | string> = {queued: true, full: '  This worker already has the maximum queued messages.  ', closing: 'x'.repeat(400)}
 const receipts = await deliverGuidance(
  snap(),
  'owner',
  ['live', 'queued', 'full', 'closing'].map(run => ({run})),
  r => reasons[r.id]
 )
 assert.deepEqual(
  receipts.map(r => [r.run, r.status]),
  [
   ['live', 'sent'],
   ['queued', 'queued'],
   ['full', 'failed'],
   ['closing', 'failed']
  ]
 )
 assert.match(receipts[0].reason, /accepted/)
 assert.match(receipts[1].reason, /next turn/)
 assert.equal(receipts[2].reason, 'This worker already has the maximum queued messages.')
 assert.equal(receipts[3].reason.length, 160)
 assert.deepEqual(sent, [['live', 'owner']])
 // Without a reason the old outcome is unchanged: the runtime cannot take queued guidance.
 const plain = await deliverGuidance(snap(), 'owner', [{run: 'queued'}], () => false)
 assert.deepEqual(
  plain.map(r => r.status),
  ['unsupported']
 )
})

test('a late acknowledgement never triggers a second delivery', async t => {
 t.mock.timers.enable({apis: ['setTimeout']})
 const {worker, snap} = fixture()
 const pending = Promise.withResolvers<void>()
 worker('late').agent.steer = () => pending.promise
 const queue = t.mock.fn(() => true)
 const delivery = deliverGuidance(snap(), 'owner', [{run: 'late'}], queue)
 t.mock.timers.tick(8000)
 assert.equal((await delivery)[0].status, 'failed')
 pending.resolve()
 assert.equal(queue.mock.callCount(), 0)
})

test('a message to one of several attempts is confirmed at the step they work on', async () => {
 const {b, worker, sent, snap} = fixture()
 worker('login-a1')
 worker('logout')
 Object.assign(b.tasks[0], {kind: 'attempt', parent: 'login'})
 // A step inside a group is no attempt of it.
 Object.assign(b.tasks[1], {parent: 'account'})
 const receipts = await deliverGuidance(snap(), 'Use blue', [{run: 'login-a1'}, {run: 'logout'}])
 assert.deepEqual(
  receipts.map(r => [r.run, r.task, r.status]),
  [
   ['login-a1', 'login', 'sent'],
   ['logout', 'task-logout', 'sent']
  ]
 )
 assert.equal(sent.length, 2)
})
