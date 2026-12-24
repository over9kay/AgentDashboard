import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {tmpdir} from 'node:os'
import path from 'node:path'
import test from 'node:test'
import {setImmediate, setTimeout} from 'node:timers/promises'
import {blockedBy, migrate, project, readyTask, teamOf} from '../engine/coordinator/core.ts'
import {activeBoard, graphAction, runnable, type Task} from '../engine/workspace/graph.ts'
import {validWorkspaceAction} from '../src/shared/orbit-actions.js'
import {controller} from '../engine/coordinator/control.ts'
import type {RuntimeOptions} from '../engine/providers/runtime.ts'

type GraphResult = ReturnType<typeof graphAction>
// Team profiles, limited to the fields these tests read.
type Profile = {name: string; role: string}
// graphAction reports optional fields. Each action used below reports the field read from it, so a missing one fails the test.
function createdId({id}: GraphResult) {
 assert.ok(id, 'the graph action reported no node id')
 return id
}
function createdIds({ids}: GraphResult) {
 assert.ok(ids, 'the graph action reported no node ids')
 return ids
}
function templateList({items}: GraphResult) {
 assert.ok(items, 'the graph action listed no templates')
 return items
}

function fixture() {
 const db = migrate({boards: [project('Map fixture', 'in-memory')]}, '')
 const b: any = db.boards[0]
 b.sessionId = 'test-session'
 let writes = 0
 const store = {
  db,
  choices: [{name: db.model, levels: [db.effort]}],
  flush() {
   writes++
  },
  log(_b: any, who: string, text: string) {
   writes++
   b.events.push({who, text})
  }
 }
 const request = (action: string, data: object = {}) => ({op: 'graph', board: b.name, action, ...data})
 const act = (action: string, data: object = {}, remote = false) => graphAction(db, b, request(action, data), store, remote)
 const add = (title: string, kind = 'task', fields: object = {}) => createdId(act('save', {title, kind, profile: 'Researcher', ...fields}))
 const node = (id: string) => b.tasks.find((t: Task) => t.id === id)
 function reject(action: string, data: object, reason: RegExp, remote = false) {
  const snapshot = structuredClone(b),
   before = writes
  assert.throws(() => act(action, data, remote), reason)
  assert.deepEqual(b, snapshot)
  assert.equal(writes, before, 'rejection must not publish or persist intermediate changes')
 }
 return {b, db, store, request, act, add, node, reject}
}

test('idle shortcuts and coordinator keep their positions locally and over Studio', () => {
 const {act, b} = fixture()
 const positions = {coordinator: {x: -35, y: 24}, chat: {x: 1, y: 21}, agents: {x: 520, y: 202}, create: {x: 0, y: -35}}
 for (const remote of [true, false]) {
  act('layout', {layout: {...positions, unknown: {x: 10, y: 15}}}, remote)
  assert.deepEqual(b.layout, positions)
  assert.deepEqual(activeBoard(b).layout, positions)
  act('layout', {layout: {}}, remote)
  assert.deepEqual(activeBoard(b).layout, {})
 }
})

test('Studio preserves idle map positions and task placement across creation, editing and reload', () => {
 const {act, b, node} = fixture()
 const idle = {coordinator: {x: -70, y: 12}, chat: {x: 40, y: 95}, agents: {x: 320, y: -25}, create: {x: 150, y: 210}}
 act('layout', {layout: structuredClone(idle)}, true)
 assert.deepEqual(b.layout, idle)
 const position = {x: 480, y: 135}
 const id = createdId(act('save', {kind: 'task', title: 'Draft', position: {...position}}, true))
 const expected = {...idle, [id]: position}
 assert.deepEqual(b.layout, expected)
 act('save', {id, kind: 'task', title: 'Revised draft'}, true)
 assert.equal(node(id).title, 'Revised draft')
 assert.deepEqual(b.layout, expected)
 assert.deepEqual(activeBoard(b).layout, expected)
})

test('dependency and parent links can coexist, split and disconnect independently', () => {
 const {act, add, node, reject} = fixture()
 const a = add('Scope'),
  z = add('Ship'),
  edge = {source: a, target: z, relation: 'depends'}
 act('connect', edge)
 act('connect', {...edge, relation: 'parent'})
 reject('connect', edge, /link changed/)
 const other = add('Unrelated')
 reject('connect', {source: other, target: z, relation: 'parent'}, /existing parent/)
 const v = add('Combined checks', 'verification', {insert: edge})
 assert.deepEqual(node(v).depends, [a])
 assert.deepEqual(node(z).depends, [v])
 assert.equal(node(z).parent, a)
 const parent = add('Phase', 'group', {insert: {...edge, relation: 'parent'}})
 assert.equal(node(parent).parent, a)
 assert.equal(node(z).parent, parent)
 const earlier = add('Research', 'task', {before: z})
 assert.deepEqual(node(z).depends, [v, earlier])
 act('disconnect', {source: parent, target: z, relation: 'parent'})
 assert.equal(node(z).parent, '')
 assert.deepEqual(node(z).depends, [v, earlier])
 act('disconnect', {source: v, target: z, relation: 'depends'})
 assert.deepEqual(node(z).depends, [earlier])
})

test('stale insertion, cycles and broken references roll back both edges and positions', () => {
 const {add, reject} = fixture()
 const a = add('First'),
  b = add('Second', 'task', {depends: [a], parent: a})
 for (const relation of ['depends', 'parent']) {
  reject('connect', {source: b, target: a, relation}, /Circular/)
  reject('save', {kind: 'task', title: 'Stale edge', position: {x: -1, y: 2}, insert: {source: b, target: a, relation}}, /link changed/)
 }
 reject('save', {kind: 'task', title: 'Back edge', depends: [b], before: a}, /Circular/)
 reject('save', {kind: 'task', title: 'Loop', depends: [b], insert: {source: a, target: b, relation: 'depends'}}, /Circular/)
 reject('save', {kind: 'task', title: 'Missing', parent: 'gone'}, /unavailable/)
 reject('save', {kind: 'task', title: 'Missing', depends: ['gone']}, /unavailable/)
 reject('save', {id: a, kind: 'note', title: 'Type swap'}, /type cannot change/)
 reject('save', {id: b, kind: 'task', title: 'Overwrite', before: a}, /new node/)
})

test('notes and groups provide hierarchy only and cannot satisfy prerequisites', () => {
 const {act, add, node, reject} = fixture()
 const source = add('Design'),
  target = add('Build', 'task', {depends: [source]})
 for (const kind of ['note', 'group']) {
  const id = add('Reference', kind, {parent: source})
  assert.equal(node(id).parent, source)
  assert.equal(runnable(node(id)), false)
  reject('connect', {source, target: id, relation: 'depends'}, /cannot run after/)
  reject('connect', {source: id, target, relation: 'depends'}, /prerequisite/)
  reject('save', {kind, title: 'Cannot split', insert: {source, target, relation: 'depends'}}, /cannot run after|prerequisite/)
  reject('complete', {id}, /verification|complete|passive/i)
 }
 assert.deepEqual(node(target).depends, [source])
 act('complete', {id: source})
 act('complete', {id: target})
 reject('reopen', {id: source}, /dependent/)
 reject('save', {id: source, kind: 'task', title: 'Implicit reopen'}, /dependent/)
 act('reopen', {id: target})
 act('reopen', {id: source})
 assert.equal(node(source).status, 'Planned')
})

test('grouping keeps nested relationships and cannot partly move a protected selection', () => {
 const {b, act, add, node, reject} = fixture()
 const a = add('First'),
  child = add('Child', 'task', {parent: a}),
  z = add('Other', 'task', {depends: [a]})
 const ids = [a, child, z],
  position = {x: 25, y: -108}
 b.auto.push(z)
 reject('group', {ids, position}, /finish/)
 b.auto = []
 const id = createdId(act('group', {ids, position}))
 assert.equal(node(id).kind, 'group')
 assert.equal(node(a).parent, id)
 assert.equal(node(child).parent, a)
 assert.equal(node(z).parent, id)
 assert.deepEqual(node(z).depends, [a])
 assert.deepEqual(b.layout[id], position)
 const live = node(a)
 live.status = 'Running'
 b.runs.push({task: a, live: true})
 reject('save', {kind: 'task', id: a, title: 'Changed'}, /finish/)
 reject('connect', {source: z, target: a, relation: 'parent'}, /finish/)
 add('Unrelated')
 assert.strictEqual(node(a), live, 'the controller still owns this running task')
 b.runs[0] = {task: a, live: false, status: 'Awaiting approval'}
 live.status = 'Planned'
 reject('complete', {id: a}, /finish/)
})

test('duplicates rewire only the selection, map old positions and reset execution state', () => {
 const {b, act, add, node} = fixture()
 const outside = add('Outside')
 const a = add('First', 'task', {parent: outside, depends: [outside], priority: 7, criteria: 'Pass', scope: 'src'})
 const z = add('Next', 'milestone', {parent: a, depends: [a, outside]})
 Object.assign(node(a), {status: 'Succeeded', attempts: 3, retryRun: 'old', completedAt: 1, model: 'old-model'})
 const positions = {[a]: {x: 101.5, y: -5}, [z]: {x: 284, y: 100}}
 const [copy, next] = createdIds(act('duplicate', {ids: [a, z], positions}))
 assert.equal(new Set([a, z, copy, next]).size, 4)
 assert.equal(node(copy).parent, '')
 assert.deepEqual(node(copy).depends, [])
 assert.equal(node(next).parent, copy)
 assert.deepEqual(node(next).depends, [copy])
 assert.equal(node(next).kind, 'milestone')
 assert.deepEqual(b.layout[copy], positions[a])
 assert.deepEqual(b.layout[next], positions[z])
 assert.equal(node(copy).status, 'Planned')
 assert.equal(node(copy).attempts, 0)
 for (const k of ['model', 'retryRun', 'completedAt']) assert.ok(!node(copy)[k])
 for (const k of ['criteria', 'scope', 'priority', 'profile']) assert.equal(node(copy)[k], node(a)[k])
 assert.deepEqual(node(z).depends, [a, outside])
})

test('custom templates are reusable snapshots and built-ins have ordered, typed steps', () => {
 const {b, db, act, add, node, reject} = fixture()
 const items = templateList(act('templates'))
 assert(items.some(t => t.id === 'feature' && !t.custom))
 const ids = createdIds(act('applyTemplate', {id: 'feature'}))
 assert.deepEqual(
  ids.map(id => node(id).kind),
  ['task', 'task', 'verification', 'decision']
 )
 assert.deepEqual(
  ids.map(id => node(id).depends),
  [[], [ids[0]], [ids[1]], [ids[2]]]
 )
 const a = add('Original'),
  note = add('Instructions', 'note', {parent: a, detail: 'Initial context'})
 const id = createdId(act('saveTemplate', {name: '  My pattern  ', ids: [a, note]}))
 const summary = templateList(act('templates')).find(t => t.id === id)
 assert.ok(summary, 'the saved template is listed')
 assert.equal(summary.name, 'My pattern')
 assert.equal(summary.custom, true)
 assert.equal(summary.count, 2)
 act('save', {id: a, kind: 'task', title: 'Updated'})
 const first = createdIds(act('applyTemplate', {id}))
 const second = createdIds(act('applyTemplate', {id}))
 assert.equal(new Set([...first, ...second, a, note]).size, 6)
 for (const [root, child] of [first, second]) {
  assert.equal(node(root).title, 'Original')
  assert.equal(node(child).detail, 'Initial context')
  assert.equal(node(child).parent, root)
 }
 // Templates are validated against this project's team, not the global settings.
 db.profiles = []
 act('applyTemplate', {id: 'bug'})
 b.team.profiles = b.team.profiles.filter((p: Profile) => p.name !== 'Researcher')
 reject('applyTemplate', {id}, /profiles/)
 act('removeTemplate', {id})
 assert(!templateList(act('templates')).some(t => t.id === id))
 assert.equal(b.tasks.length, 13)
})

test('graph edits use the project team and the owner projection omits internal team records', () => {
 const {b, db, act, reject} = fixture()
 const other: any = project('Other', 'in-memory')
 db.boards.push(other)
 teamOf(db, b).profiles.push({name: 'Writer', role: 'Builder', prompt: 'Write', model: '', effort: '', scope: '', minutes: 0})
 const {id} = act('save', {kind: 'task', title: 'Docs', profile: 'Writer'})
 assert.equal(b.tasks.find((t: Task) => t.id === id).profile, 'Writer')
 assert.throws(
  () => graphAction(db, other, {op: 'graph', board: other.name, action: 'save', kind: 'task', title: 'Docs', profile: 'Writer'}, {flush() {}, log() {}}),
  /worker profile/
 )
 b.team.profiles = b.team.profiles.filter((p: Profile) => p.name !== 'Writer')
 reject('save', {kind: 'task', title: 'Again', profile: 'Writer'}, /worker profile/)
 Object.assign(b, {snapshots: {key: {model: 'private'}}, threadTeams: [['thread', 'key']]})
 const view = activeBoard(b)
 assert.equal(view.snapshots, undefined)
 assert.equal(view.threadTeams, undefined)
 assert.deepEqual(view.team, b.team)
})

test('active projection hides archived references, templates and stale coordinates without editing history', () => {
 const {b, db, act, add, node, reject} = fixture()
 const a = add('Complete'),
  z = add('Active', 'task', {parent: a, depends: [a]})
 act('complete', {id: a})
 assert.equal(act('pin', {kind: 'task', id: a}).pinned, true)
 assert.equal(act('pin', {kind: 'task', id: z}).pinned, true)
 assert.equal(act('pin', {kind: 'task', id: z}).pinned, false)
 const point = {x: -20.75, y: 41}
 act('layout', {layout: {[a]: point, [z]: point, coordinator: point, missing: point}})
 assert(!('missing' in b.layout))
 b.sessions = [{id: 'past'}]
 b.runs = [{task: a}, {task: z}, {role: 'Coordinator', sessionId: 'past'}]
 act('saveTemplate', {ids: [z], name: 'Saved'})
 node(a).archivedAt = Date.now()
 const view = activeBoard(b)
 assert.equal(view.archiveCount, 1)
 assert.equal(view.conversationCount, 1)
 assert.equal(view.tasks.length, 1)
 assert.deepEqual(view.tasks[0].depends, [])
 assert.equal(view.tasks[0].parent, '')
 assert.deepEqual(view.layout, {[z]: point, coordinator: point})
 assert.deepEqual(view.runs, [{task: z}])
 assert.deepEqual(view.pins, [])
 assert.equal(view.sessions, undefined)
 assert.equal(view.templates, undefined)
 assert.deepEqual(node(z).depends, [a])
 assert.equal(node(z).parent, a)
 assert.equal(blockedBy(db, b, node(z)), '')
 reject('duplicate', {ids: [a]}, /unavailable/)
 reject('connect', {source: a, target: z, relation: 'parent'}, /unavailable/)
 act('layout', {layout: {}})
 assert.deepEqual(activeBoard(b).layout, {})
})

test('shared graph request schema refuses malformed or oversized edits and unrelated control fields', () => {
 const {request, reject, act, add, node} = fixture()
 const id = add('Original', 'task', {scope: 'internal', detail: 'Preserve', criteria: 'Unchanged'})
 const fields = {title: 'Updated', kind: 'task'}
 const invalid: [string, object][] = [
  ['connect', {source: id, target: id, relation: 'depends'}],
  ['disconnect', {source: id, target: 'other', relation: 'invalid'}],
  ['save', {...fields, kind: 'unknown'}],
  ['save', {...fields, due: '2025-02-29'}],
  ['save', {...fields, priority: 101}],
  ['save', {...fields, detail: 'x'.repeat(12001)}],
  ['save', {...fields, check: 'unrelated setting'}],
  ['save', {...fields, insert: {source: id, target: 'other', relation: 'parent', extra: true}}],
  ['group', {ids: [id, id]}],
  ['duplicate', {ids: Array.from({length: 251}, (_, i) => String(i))}],
  ['layout', {layout: {[id]: {x: NaN, y: 1}}}],
  ['layout', {layout: {[id]: {x: 1e7, y: 2}}}],
  ['layout', {layout: {[id]: {x: 0, y: 0, extra: 1}}}],
  ['pin', {kind: 'file', id: '../elsewhere'}],
  ['saveTemplate', {ids: [id], name: '  '}]
 ]
 for (const [action, data] of invalid) {
  assert.equal(validWorkspaceAction(request(action, data)), false, action)
  reject(action, data, /Invalid graph request/, true)
 }
 reject('save', {...fields, profile: 'Coordinator'}, /worker profile/)
 reject('complete', {id}, /requires the PC/, true)
 act('save', {id, ...fields}, true)
 assert.equal(node(id).title, 'Updated')
 assert.equal(node(id).detail, 'Preserve')
 assert.equal(node(id).scope, 'internal')
 assert.equal(node(id).criteria, 'Unchanged')
})

test('queue eligibility respects manual gates and never runs archived nodes', () => {
 const {b, db, add, act, node, reject} = fixture()
 const note = add('Context', 'note'),
  group = add('Phase', 'group')
 const decision = add('Approve', 'decision'),
  release = add('Ready', 'milestone', {depends: [decision], due: '2028-02-29'})
 const check = add('Checks', 'verification', {depends: [release]})
 const archived = add('Past')
 node(archived).archivedAt = Date.now()
 b.auto = [note, group, archived, check]
 assert.deepEqual(
  b.tasks.filter(runnable).map((t: Task) => t.id),
  [check]
 )
 assert.equal(readyTask(db, b), undefined)
 reject('complete', {id: release}, /prerequisites/, true)
 act('complete', {id: decision}, true)
 assert.equal(readyTask(db, b), undefined)
 act('complete', {id: release}, true)
 assert.equal(readyTask(db, b).id, check)
 b.auto = []
 reject('complete', {id: check}, /verification runner/)
})

test('controller dispatches a reader only after approval and supplies only its active linked notes', async t => {
 const {b, store, add, node, request} = fixture()
 const gate = add('Decision', 'decision')
 const work = add('Inspect', 'task', {depends: [gate]})
 const note = add('Source', 'note', {parent: work, detail: 'Only include this context'})
 const archived = add('Old context', 'note', {parent: work, detail: 'Archived text'})
 node(archived).archivedAt = Date.now()
 add('Unrelated note', 'note', {parent: gate, detail: 'Different task'})
 add('Phase', 'group')
 const prompts: string[] = []
 const c = controller(store, (options: RuntimeOptions) => {
  assert.equal(options.write, false)
  prompts.push(options.prompt)
  return {result: Promise.resolve({backend: 'cli', tokens: 0, text: 'Read complete'})}
 })
 t.after(() => c.shutdown())
 const send = (op: string, fields: object = {}) => c.handle({op, board: b.name, ...fields})
 await assert.rejects(send('deploy', {id: note, profile: 'Researcher'}), /active agent task/)
 await assert.rejects(send('done', {id: gate}), /own controls/)
 await assert.rejects(send('done', {id: work}), /prerequisites/)
 await assert.rejects(send('remove', {id: work}), /references/)
 await send('queue', {parallel: true})
 assert.deepEqual(b.auto, [work])
 assert.equal(prompts.length, 0)
 await c.handle(request('complete', {id: gate}), true)
 await setImmediate()
 assert.equal(prompts.length, 1)
 assert.match(prompts[0], /reference data only/)
 assert.match(prompts[0], /Only include this context/)
 assert.doesNotMatch(prompts[0], /Archived text|Different task/)
 assert.equal(node(work).status, 'Succeeded')
 await assert.rejects(send('edit', {id: gate, title: 'Undo approval'}), /dependent|node editor/)
 await assert.rejects(c.handle(request('reopen', {id: gate})), /dependent/)
 assert.equal(node(note).status, 'Planned')
 assert.deepEqual(b.auto, [])
})

test('queued verification uses its own runner and a failed checkout keeps downstream work blocked', async t => {
 const {b, store, add, node, request} = fixture()
 // Nonexistent synthetic root forces the checkout precondition to fail before any test command runs.
 b.root = path.join(tmpdir(), 'orbit-no-checkout-' + randomUUID())
 const gate = add('Ready', 'milestone')
 const check = add('Verify', 'verification', {depends: [gate]})
 const next = add('Publish summary', 'task', {depends: [check]})
 let launches = 0
 const c = controller(store, () => {
  launches++
  throw Error('Unexpected agent')
 })
 t.after(() => c.shutdown())
 const verify = () => c.handle(request('verify', {id: check}))
 await assert.rejects(verify(), /Configure verified checks/)
 Object.assign(b, {mode: 'verified', check: 'node --version'})
 await assert.rejects(verify(), /prerequisites/)
 await c.handle({op: 'queue', board: b.name, parallel: true})
 assert.deepEqual(b.auto, [check, next])
 assert.equal(b.runs.length, 0)
 await c.handle(request('complete', {id: gate}))
 const deadline = Date.now() + 5000
 while (c.active.size && Date.now() < deadline) await setTimeout(10)
 assert.equal(c.active.size, 0)
 assert.equal(launches, 0)
 assert.equal(b.runs.length, 1)
 assert.equal(b.runs[0].role, 'Verification')
 assert.equal(b.runs[0].checkStatus, 'failed')
 assert.equal(node(check).status, 'Failed')
 assert.equal(node(next).status, 'Planned')
 assert.deepEqual(b.auto, [next])
})

test('attempts of several models are no steps of the map and never stand in the way of an edit', () => {
 const {b, act, add, node, reject} = fixture()
 const first = add('First')
 const step = add('Step', 'task', {depends: [first]})
 act('complete', {id: first})
 node(step).contest = {models: [], attempts: [step + '-a1']}
 node(step).status = 'Failed'
 b.tasks.push({...node(step), id: step + '-a1', kind: 'attempt', parent: step, contest: undefined})
 b.runs.push({id: 'r', task: step + '-a1', main: true, status: 'Failed'})
 const view = activeBoard(b)
 assert.deepEqual(
  view.tasks.map(t => t.id),
  [first, step]
 )
 assert.deepEqual([view.runs[0].task, view.runs[0].main], [step, false])
 for (const action of ['complete', 'reopen', 'duplicate', 'group', 'pin'])
  reject(
   action,
   action === 'duplicate' || action === 'group' ? {ids: [step + '-a1']} : {id: step + '-a1', ...(action === 'pin' ? {kind: 'task'} : {})},
   /unavailable/
  )
 act('disconnect', {source: first, target: step, relation: 'depends'})
 b.tasks = b.tasks.filter((t: Task) => t.id !== first)
 add('Next', 'task', {depends: [step]})
 assert.equal(b.tasks.length, 3)
})
