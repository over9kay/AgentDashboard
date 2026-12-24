import test from 'node:test'
import assert from 'node:assert/strict'
import {archiveAction, autoArchive, historySummary, validArchive} from '../engine/workspace/archive.ts'
import {bindThread, makeTask, migrate, project, profiles, teamKey, threadFor, validateGraph, blockedBy} from '../engine/coordinator/core.ts'
import type {Message, Session, Task} from '../engine/workspace/graph.ts'

function fixture() {
 const b: any = project('Sample', 'unused')
 const db: any = {boards: [b], profiles: profiles(), coordinator: {model: 'demo'}}
 const saved: any[] = []
 const store = {log: () => saved.push(structuredClone(b))}
 const send = (action: string, data: any = {}, remote = false) => archiveAction(db, b, {action, ...data}, store, remote)
 const add = (status = 'Planned', extra = {}) => {
  const task: any = {...makeTask('Task ' + b.tasks.length), status, ...extra}
  b.tasks.push(task)
  return task
 }
 return {db, b, saved, send, add}
}

test('new and continued conversations preserve the old chat, provider handle and session ID through migration', () => {
 const {db, b, send, saved} = fixture()
 b.chat = [
  {who: 'You', text: 'Write tests'},
  {who: 'Coordinator', text: 'Done'}
 ]
 b.coordinatorThread = 'thread-one'
 send('fresh')
 const original = b.sessions[0].id
 assert.deepEqual(b.chat, [])
 assert.equal(b.coordinatorThread, null)
 assert.equal(saved[0].sessions[0].chat[1].text, 'Done')
 assert.equal(saved[0].sessions[0].coordinatorThread, 'thread-one')
 assert.notEqual(b.sessionId, original)
 assert.match(historySummary(b), /Write tests/)
 const second = b.sessionId
 b.chat.push({who: 'You', text: 'Another topic'})
 b.coordinatorThread = 'thread-two'
 send('continue', {id: original})
 assert.equal(b.sessionId, original)
 assert.equal(b.coordinatorThread, 'thread-one')
 assert.equal(b.chat.length, 2)
 assert.equal(b.sessions.length, 1)
 assert.equal(b.sessions[0].id, second)
 assert.equal(b.sessions[0].coordinatorThread, 'thread-two')
 const reloaded = migrate(JSON.parse(JSON.stringify(db)), '.').boards[0]
 assert.deepEqual(reloaded.sessions, b.sessions)
 db.coordinator.model = 'another-model'
 send('continue', {id: second})
 assert.equal(b.coordinatorThread, null)
 assert.equal(b.chat[0].text, 'Another topic')
 assert.equal(b.sessions[0].id, original)
})

const ASTRA = 'gpt-6.3-astra',
 FABLE = 'claude-fable'
const team = (coordinator: string) => ({
 id: 'default',
 name: 'Default',
 model: ASTRA,
 effort: 'low',
 coordinator: {model: coordinator, effort: 'high', mixed: false},
 profiles: profiles()
})

test('archived conversations record the project coordinator model rather than the global setting', () => {
 const {db, b, send} = fixture()
 b.team = team(ASTRA)
 b.chat = [{who: 'You', text: 'Plan the feature'}]
 b.coordinatorThread = 'astra-thread'
 send('fresh')
 const first = b.sessions[0]
 assert.equal(first.model, ASTRA)
 assert.notEqual(first.model, db.coordinator.model)
 // Global settings no longer drive the coordinator, so changing them cannot drop a valid handle.
 db.coordinator.model = 'global-change'
 send('continue', {id: first.id})
 assert.equal(b.coordinatorThread, 'astra-thread')
 assert.equal(b.chat[0].text, 'Plan the feature')
 assert.equal(db.coordinator.model, 'global-change')
 assert.equal(b.team.coordinator.model, ASTRA)
})

test('changing the coordinator between Astra and Claude Fable keeps chat text but never revives the old handle', () => {
 const {b, send} = fixture()
 b.team = team(ASTRA)
 b.chat = [
  {who: 'You', text: 'Astra request'},
  {who: 'Coordinator', text: 'Astra reply'}
 ]
 b.coordinatorThread = 'astra-thread'
 send('fresh')
 const astra = b.sessions[0].id
 // Astra to Fable: the text continues and the coordinator starts a fresh provider session.
 b.team.coordinator.model = FABLE
 send('continue', {id: astra})
 assert.equal(b.sessionId, astra)
 assert.equal(b.coordinatorThread, null)
 assert.deepEqual(
  b.chat.map((m: Message) => m.text),
  ['Astra request', 'Astra reply']
 )
 b.chat.push({who: 'You', text: 'Fable follow-up'})
 b.coordinatorThread = 'fable-handle'
 send('fresh')
 assert.equal(b.sessions[0].id, astra)
 assert.equal(b.sessions[0].model, FABLE)
 assert.equal(b.sessions[0].coordinatorThread, 'fable-handle')
 // Fable to Astra: the Fable handle is not reused by the Astra coordinator.
 b.team.coordinator.model = ASTRA
 send('continue', {id: astra})
 assert.equal(b.coordinatorThread, null)
 assert.deepEqual(
  b.chat.map((m: Message) => m.text),
  ['Astra request', 'Astra reply', 'Fable follow-up']
 )
 // A fresh compatible session created after the change continues under the same model.
 b.coordinatorThread = 'astra-fresh'
 send('fresh')
 assert.equal(b.sessions[0].model, ASTRA)
 send('continue', {id: astra})
 assert.equal(b.coordinatorThread, 'astra-fresh')
 assert.equal(b.chat.length, 3)
 // Switching back to Fable again still refuses the Astra handle.
 send('fresh')
 b.team.coordinator.model = FABLE
 send('continue', {id: astra})
 assert.equal(b.coordinatorThread, null)
 assert.equal(b.chat[2].text, 'Fable follow-up')
})

test('same-model continuation restores the handle and the team binding guard still applies', () => {
 const {b, send} = fixture()
 b.team = team(ASTRA)
 b.chat = [{who: 'You', text: 'Bound work'}]
 b.coordinatorThread = 'bound-thread'
 const key = teamKey(b.team)
 bindThread(b, 'bound-thread', key)
 send('fresh')
 assert.equal(threadFor(b, key), undefined)
 send('continue', {id: b.sessions[0].id})
 assert.equal(b.coordinatorThread, 'bound-thread')
 assert.equal(threadFor(b, key), 'bound-thread')
 // Same coordinator model but a different team: the handle is kept with the text and
 // threadFor still refuses to resume it under the changed team.
 send('fresh')
 b.team.model = 'claude-opus'
 send('continue', {id: b.sessions[0].id})
 assert.equal(b.coordinatorThread, 'bound-thread')
 assert.equal(threadFor(b, teamKey(b.team)), undefined)
 assert.equal(threadFor(b, key), 'bound-thread')
})

test('projects without a working team keep the global coordinator fallback', () => {
 for (const unusable of [undefined, {coordinator: {model: FABLE}}, {profiles: [], coordinator: null}, {profiles: [], coordinator: {model: ''}}]) {
  const {db, b, send} = fixture()
  if (unusable) b.team = unusable
  b.chat = [{who: 'You', text: 'Legacy'}]
  b.coordinatorThread = 'legacy-thread'
  send('fresh')
  assert.equal(b.sessions[0].model, 'demo')
  assert.deepEqual(b.team, unusable, 'switching never creates or repairs a team')
  send('continue', {id: b.sessions[0].id})
  assert.equal(b.coordinatorThread, 'legacy-thread')
  send('fresh')
  db.coordinator.model = FABLE
  send('continue', {id: b.sessions[0].id})
  assert.equal(b.coordinatorThread, null)
  assert.equal(b.chat[0].text, 'Legacy')
 }
 const {db, b, send} = fixture()
 delete db.coordinator
 db.model = ASTRA
 b.chat = [{who: 'You', text: 'Oldest'}]
 send('fresh')
 assert.equal(b.sessions[0].model, ASTRA)
})

test('switching conversations in one project leaves other projects histories and session IDs untouched', () => {
 const {db, b, send} = fixture()
 const other: any = project('Other', 'unused')
 db.boards.push(other)
 b.team = team(ASTRA)
 other.team = team(FABLE)
 Object.assign(other, {
  sessionId: 'other-current',
  chat: [{who: 'You', text: 'Other current'}],
  coordinatorThread: 'other-thread',
  sessions: [{id: 'other-saved', title: 'Other saved', chat: [{who: 'You', text: 'Other saved'}], coordinatorThread: 'other-old', model: FABLE, archivedAt: 1}]
 })
 const before = structuredClone(other)
 b.sessionId = 'mine'
 b.chat = [{who: 'You', text: 'Mine'}]
 b.coordinatorThread = 'my-thread'
 send('fresh')
 assert.throws(() => send('continue', {id: 'other-saved'}), /unavailable/)
 send('continue', {id: 'mine'})
 assert.equal(b.coordinatorThread, 'my-thread')
 send('fresh')
 b.team.coordinator.model = FABLE
 send('continue', {id: 'mine'})
 assert.equal(b.coordinatorThread, null)
 assert.deepEqual(other, before)
 assert.ok(!b.sessions.some((s: Session) => s.id.startsWith('other')))
 archiveAction(db, other, {action: 'continue', id: 'other-saved'}, {log() {}})
 assert.equal(other.coordinatorThread, 'other-old')
 assert.equal(other.sessionId, 'other-saved')
 assert.equal(other.sessions[0].id, 'other-current')
 assert.equal(other.sessions[0].model, FABLE)
 assert.equal(b.sessionId, 'mine')
 assert.equal(b.chat[0].text, 'Mine')
})

test('empty chats do not fill history and a live coordinator cannot switch or lose messages', () => {
 const {b, send} = fixture()
 send('fresh')
 send('fresh')
 assert.equal(b.sessions.length, 0)
 b.chat.push({who: 'You', text: 'Retain'})
 b.runs.push({live: true, role: 'Coordinator'})
 const before = structuredClone(b)
 assert.throws(() => send('fresh'), /coordinator/)
 assert.deepEqual(b, before)
 b.runs[0].live = false
 assert.throws(() => send('continue', {id: 'other-project'}), /unavailable/)
 assert.equal(b.chat[0].text, 'Retain')
})

test('search finds earlier prompts and jumps to the correct page of a saved conversation', () => {
 const {b, send} = fixture()
 b.chat = Array.from({length: 123}, (_, i) => ({who: 'You', text: 'Message ' + i}))
 send('fresh')
 b.chat.push({who: 'You', text: 'Current'})
 const tab = 'conversations'
 const list = send('list', {tab, q: 'mEsSaGe 91'})
 assert.equal(list.total, 1)
 const {id, offset} = list.items[0]
 const batch = send('detail', {tab, id, offset})
 assert.equal(batch.previous, 80)
 assert.equal(batch.items[3].text, 'Message 91')
 assert.equal(batch.next, 96)
 assert.equal(send('list', {tab}).items[0].status, 'Current')
 assert.equal(send('detail', {tab, id, offset: 120}).next, null)
})

test('task archiving keeps satisfied dependencies and restoration preserves task identity and status', () => {
 const {db, b, add, send} = fixture()
 const a = add('Succeeded')
 const next = add('Planned', {depends: [a.id]})
 send('archiveTask', {id: a.id})
 assert.ok(a.archivedAt)
 assert.equal(blockedBy(db, b, next), '')
 validateGraph(b.tasks)
 assert.equal(send('list', {tab: 'tasks', q: 'archived'}).total, 1)
 assert.throws(() => send('delete', {tab: 'tasks', id: a.id, confirm: 'DELETE'}), /references/)
 send('restoreTask', {id: a.id})
 assert.equal(a.archivedAt, undefined)
 assert.equal(a.status, 'Succeeded')
 assert.equal(b.tasks[0], a)
})

test('bulk and individual archive guards protect queued, active, approval and unresolved work', () => {
 const {b, send, add} = fixture()
 const queued = add('Succeeded')
 b.auto.push(queued.id)
 const live = add('Succeeded')
 const waiting = add('Succeeded')
 const pending = add('Succeeded')
 b.runs.push({task: live.id, live: true}, {task: waiting.id, status: 'Awaiting approval'}, {task: pending.id, approvals: [{}]})
 const dependency = add()
 const needs = add('Succeeded', {depends: [dependency.id]})
 const locked = [queued, live, waiting, pending, dependency, needs, add('Retrying'), add('Running'), add('Awaiting approval')]
 const done = add('Succeeded')
 assert.equal(send('completed').count, 1)
 assert.ok(done.archivedAt)
 assert.equal(send('completed').count, 0)
 for (const t of locked) {
  assert.throws(() => send('archiveTask', {id: t.id}))
  assert.equal(t.archivedAt, undefined)
 }
})

test('automatic archiving follows completion dates, honors off and grants restored tasks a new interval', () => {
 const {b, send, add} = fixture()
 const day = 86400000,
  now = Date.now()
 const done = add('Succeeded', {created: now - 50 * day})
 const manual = add('Succeeded', {created: now - 50 * day, completedAt: now - day})
 const live = add('Planned', {created: now - 50 * day})
 b.runs.push({task: done.id, main: true, status: 'Succeeded', finished: now - 7 * day})
 assert.equal(autoArchive(b, now), 0)
 send('auto', {days: 30})
 assert.equal(autoArchive(b, now), 0)
 send('auto', {days: 7})
 assert.equal(autoArchive(b, now), 1)
 assert.equal(done.archivedAt, now)
 send('restoreTask', {id: done.id})
 assert.equal(autoArchive(b, now), 0)
 send('auto', {days: 1})
 assert.equal(autoArchive(b, now), 1)
 assert.equal(manual.archivedAt, now)
 send('auto', {days: 0})
 assert.equal(autoArchive(b, now + 365 * day), 0)
 assert.equal(live.archivedAt, undefined)
})

test('duplicate creates an independent unqueued assignment without copying evidence or retry state', () => {
 const {b, send, add} = fixture()
 const parent = add('Succeeded')
 const old = add('Succeeded', {
  detail: 'Implement',
  criteria: 'Test',
  scope: 'ui',
  archivedAt: 1,
  attempts: 5,
  depends: [parent.id],
  parent: parent.id,
  retryMessage: 'retain in original',
  sessionId: 'prior'
 })
 const {id} = send('duplicateTask', {id: old.id})
 const copy = b.tasks.find((t: Task) => t.id === id)
 assert.notEqual(id, old.id)
 assert.equal(copy.detail, 'Implement')
 assert.equal(copy.criteria, 'Test')
 assert.equal(copy.scope, 'ui')
 assert.equal(copy.status, 'Planned')
 assert.equal(copy.attempts, 0)
 assert.equal(copy.parent, '')
 assert.deepEqual(copy.depends, [])
 assert.equal(copy.retryMessage, undefined)
 assert.equal(copy.archivedAt, undefined)
 assert.equal(copy.sessionId, undefined)
 assert.deepEqual(b.auto, [])
})

test('permanent deletion requires a saved or archived entry, local access and literal confirmation', () => {
 const {b, send, add} = fixture()
 const t = add('Succeeded')
 const request = {id: t.id, tab: 'tasks', confirm: 'DELETE'}
 assert.throws(() => send('delete', request), /Archive/)
 send('archiveTask', {id: t.id})
 assert.throws(() => send('delete', {...request, confirm: true}))
 assert.throws(() => send('delete', request, true), /PC/)
 assert.equal(b.tasks.length, 1)
 send('delete', request)
 assert.equal(b.tasks.length, 0)
 b.chat = [{who: 'You', text: 'Prior request'}]
 send('fresh')
 const conversation = {tab: 'conversations', id: b.sessions[0].id, confirm: 'DELETE'}
 assert.throws(() => send('delete', conversation, true))
 assert.throws(() => send('delete', {...conversation, id: b.sessionId}))
 send('delete', conversation)
 assert.equal(b.sessions.length, 0)
})

test('project-only task, change and run records paginate and link to source conversations', () => {
 const {b, send, add} = fixture()
 b.sessionId = 'conversation-one'
 b.chat = [{who: 'You', text: 'Carry out work', run: 'run-one'}]
 const t = add('Succeeded', {sessionId: b.sessionId, detail: 'Distinct assignment'})
 send('fresh')
 const run = {
  id: 'run-one',
  role: 'Builder',
  task: t.id,
  profile: 'Developer',
  files: 'lib/model.ts',
  report: 'Build finished',
  status: 'Succeeded',
  merge: 'a'.repeat(40),
  checkStatus: 'passed',
  reviewStatus: 'passed'
 }
 b.runs.push(run, {id: 'read', role: 'Reviewer'})
 for (let i = 0; i < 42; i++) add()
 const page = send('list', {tab: 'tasks', offset: 20})
 assert.equal(page.items.length, 20)
 assert.equal(page.previous, 0)
 assert.equal(page.next, 40)
 assert.equal(page.total, 43)
 assert.equal(send('list', {tab: 'tasks', q: 'Distinct'}).total, 1)
 const detail = send('detail', {tab: 'tasks', id: t.id})
 assert.equal(detail.detail.conversationId, 'conversation-one')
 assert.equal(detail.items[0].id, run.id)
 assert.equal(send('list', {tab: 'changes', q: 'model.ts'}).total, 1)
 assert.equal(send('list', {tab: 'runs', q: 'Build finished'}).total, 1)
 const change = send('detail', {tab: 'changes', id: run.id}).detail
 assert.equal(change.merge, run.merge)
 assert.equal(change.report, run.report)
 assert.equal(change.conversationId, 'conversation-one')
 assert.equal(change.taskId, t.id)
 assert.throws(() => fixture().send('detail', {tab: 'tasks', id: t.id}), /unavailable/)
})

test('owner changes search finds an archived merge by status and commit prefix without leaking its report', () => {
 const {b, send, add} = fixture()
 const t = add('Succeeded')
 const run = {
  id: 'run-one',
  role: 'Builder',
  task: t.id,
  profile: 'Developer',
  status: 'Succeeded',
  merge: 'abcdef12' + '3'.repeat(32),
  checkStatus: 'passed',
  reviewStatus: 'passed',
  report: 'private-local-report'
 }
 const tab = 'changes'
 assert.equal(send('list', {tab, q: 'Merged'}, true).total, 0)
 b.runs.push(run)
 send('archiveTask', {id: t.id})
 assert.ok(t.archivedAt)
 for (const q of ['Merged', run.merge.slice(0, 7)]) {
  const page = send('list', {tab, q}, true)
  assert.equal(page.total, 1)
  const item = page.items[0]
  assert.equal(item.id, run.id)
  const result = send('detail', {tab, id: item.id}, true)
  assert.ok(!JSON.stringify([page, result]).includes(run.report))
  assert.equal(item.status, 'Merged')
  assert.equal(result.detail.merge, run.merge)
  assert.equal(result.detail.checks, 'passed')
 }
 assert.equal(send('list', {tab, q: run.report}, true).total, 0)
})

test('owner pages omit paths, local reports, provider IDs and logs even when searching', () => {
 const {b, send, add} = fixture()
 const secret = 'private-marker'
 const localPath = 'C:\\work\\' + secret
 const t = add('Succeeded', {title: 'Review ' + localPath, detail: localPath, scope: secret})
 b.chat = [{who: 'You', text: 'See ' + localPath}, ...Array.from({length: 16}, () => ({who: 'Coordinator', text: 'a'.repeat(15000)}))]
 b.coordinatorThread = secret
 send('fresh')
 b.runs.push({
  id: 'run',
  task: t.id,
  role: 'Builder',
  profile: 'Developer',
  files: secret,
  report: secret,
  prompt: secret,
  threadId: secret,
  result: secret,
  checkOutput: secret,
  action: secret,
  merge: 'f'.repeat(40)
 })
 for (const tab of ['conversations', 'tasks', 'runs', 'changes']) {
  const page = send('list', {tab}, true)
  const detail = send('detail', {tab, id: page.items[0].id}, true)
  assert.ok(!JSON.stringify([page, detail]).includes(secret))
  assert.equal(send('list', {tab, q: secret}, true).total, 0)
  if (tab === 'conversations') {
   assert.equal(detail.items.length, 8)
   assert.equal(detail.items[1].text.length, 12000)
  }
 }
})

test('a saved conversation keeps the name of the job that sent a message', () => {
 const {b, send} = fixture()
 b.chat = [
  {who: 'You', text: 'Look for failing tests.', job: 'Check C:\\work\\private-marker'},
  {who: 'Coordinator', text: 'All tests pass.'}
 ]
 const detail = (remote: boolean) => send('detail', {tab: 'conversations', id: send('list', {tab: 'conversations'}).items[0].id}, remote).items
 assert.deepEqual(
  detail(false).map((m: {job?: string}) => m.job),
  ['Check C:\\work\\private-marker', undefined]
 )
 assert.doesNotMatch(detail(true)[0].job, /private-marker/)
})

test('history requests reject bad identifiers, invalid pages, excessive queries and unsupported actions', () => {
 for (const data of [
  null,
  {action: 'export'},
  {action: 'auto', days: 2},
  {action: 'auto', days: '7'},
  {action: 'continue', id: '../oops'},
  {action: 'list', tab: 'logs'},
  {action: 'detail', tab: 'tasks'},
  {action: 'list', tab: 'runs', q: 'x'.repeat(201)},
  {action: 'list', tab: 'runs', offset: -1},
  {action: 'list', tab: 'runs', offset: 0.1},
  {action: 'delete', tab: 'runs', id: 'run', confirm: 'DELETE'}
 ])
  assert.equal(validArchive(data), false)
})

test('bookmarks pin tasks and protect them from bulk and automatic archiving until removed', () => {
 const {send, add, b} = fixture()
 const keep = add('Succeeded', {created: 1})
 const ordinary = add('Succeeded', {created: 2})
 b.pins = [
  {kind: 'task', id: keep.id},
  {kind: 'agent', id: ordinary.id}
 ]
 send('auto', {days: 1})
 assert.equal(autoArchive(b), 1)
 assert.ok(ordinary.archivedAt)
 assert.equal(send('completed').count, 0)
 assert.equal(send('list', {tab: 'tasks'}).items[0].id, keep.id)
 assert.equal(send('list', {tab: 'tasks', q: 'bookmarked'}).total, 1)
 b.pins = []
 assert.equal(send('completed').count, 1)
})

test('restoring a nested task brings back archived ancestors and keeps unrelated tasks archived', () => {
 const {send, add, b} = fixture()
 const parent = add('Succeeded')
 const child = add('Succeeded', {parent: parent.id})
 const leaf = add('Succeeded', {parent: child.id})
 const other = add('Succeeded')
 send('completed')
 const {detail} = send('detail', {tab: 'tasks', id: leaf.id})
 assert.equal(detail.parentId, child.id)
 assert.equal(detail.restoreParents, 2)
 send('restoreTask', {id: leaf.id})
 assert.equal(parent.archivedAt, undefined)
 assert.equal(child.archivedAt, undefined)
 assert.equal(leaf.archivedAt, undefined)
 assert.ok(other.archivedAt)
 validateGraph(b.tasks)
})

test('attempts of several models are listed as runs of their step and never archived on their own', () => {
 const {b, send, add} = fixture()
 const step = add('Failed', {id: 'step', title: 'Fix the login', contest: {models: [], attempts: ['step-a1', 'step-a2']}})
 add('Succeeded', {id: 'step-a1', title: 'Fix the login', kind: 'attempt', parent: 'step'})
 add('Failed', {id: 'step-a2', title: 'Fix the login', kind: 'attempt', parent: 'step'})
 b.runs.push({id: 'r1', task: 'step-a1', role: 'Builder', main: true, status: 'Succeeded', files: 'M a.ts', finished: 1})
 assert.deepEqual(
  send('list', {tab: 'tasks'}).items.map((row: any) => row.id),
  ['step']
 )
 assert.deepEqual([send('list', {tab: 'changes'}).items[0].title, send('detail', {tab: 'changes', id: 'r1'}).detail.taskId], ['Fix the login', 'step'])
 assert.deepEqual(
  send('detail', {tab: 'tasks', id: 'step'}).items.map((row: any) => row.id),
  ['r1']
 )
 assert.throws(() => send('detail', {tab: 'tasks', id: 'step-a1'}), /unavailable/)
 assert.throws(() => send('archiveTask', {id: 'step-a2'}), /Unknown task/)
 assert.equal(send('completed').count, 0)
 b.autoArchiveDays = 1
 assert.equal(autoArchive(b, Date.now() + 9e9), 0)
 send('archiveTask', {id: 'step'})
 assert.ok(step.archivedAt)
})
