import test from 'node:test'
import assert from 'node:assert/strict'
import {execFileSync} from 'node:child_process'
import {setTimeout as wait} from 'node:timers/promises'
import path from 'node:path'
import fs from 'node:fs'
import os from 'node:os'
import {migrate, project} from '../engine/coordinator/core.ts'
import {controller} from '../engine/coordinator/control.ts'
import type {Recovery} from '../engine/coordinator/failure-class.ts'
import type {RuntimeOptions} from '../engine/providers/runtime.ts'
import type {Run} from '../engine/workspace/graph.ts'
import {openStore} from '../engine/workspace/store.ts'
import {tunnel} from '../remote.mjs'

// These tests use the Windows sandbox and Git for Windows.
const windowsOnly = {skip: process.platform !== 'win32'}

test('optional remote control only forwards the loopback dashboard', () => {
 assert.throws(() => tunnel('-p22'))
 assert.throws(() => tunnel('host test'))
 assert.deepEqual(tunnel('admin@orbit-pc').slice(-3), ['-L', '127.0.0.1:4782:127.0.0.1:4782', 'admin@orbit-pc'])
})

test('SQLite migrates the original JSON once, rejects a competing writer and keeps event history', () => {
 const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'orbit-db-')),
  before = process.cwd()
 process.chdir(dir)
 try {
  const raw = {
   model: 'gpt-6.3-astra',
   effort: 'low',
   boards: [{name: 'sample', tasks: [{id: 'one', title: 'old'}], events: [{time: 10, title: 'old', msg: 'work'}], chat: [], runs: [], auto: []}]
  }
  fs.writeFileSync('.state.json', JSON.stringify(raw))
  const a = openStore(dir)
  try {
   assert.throws(() => openStore(dir), /active server/)
   assert.equal(a.db.boards[0].tasks[0].profile, 'Developer')
   a.db.boards[0].memory = 'persist'
   a.log(a.db.boards[0], 'test', 'new', null, 'task')
  } finally {
   a.close()
  }
  const b = openStore(dir)
  try {
   assert.equal(b.db.boards[0].memory, 'persist')
   assert.deepEqual(
    b.history(b.db.boards[0]).map(e => e.msg),
    ['new', 'work']
   )
   assert.deepEqual(JSON.parse(fs.readFileSync('.state.json', 'utf8')), raw)
  } finally {
   b.close()
  }
 } finally {
  process.chdir(before)
 }
})

test('paused plans, cross-project controls and shutdown cannot dispatch unintended work', async () => {
 const jobs: any[] = []
 const db = migrate({boards: [project('first', process.cwd()), project('second', process.cwd())]}, process.cwd())
 const c = controller({db, log() {}, flush() {}, choices: [{name: db.model, levels: ['low']}]}, () => {
  const job = Promise.withResolvers()
  jobs.push(job)
  return {...job, result: job.promise, stop: () => job.reject(Error('cancelled'))}
 })
 try {
  const send = (op: string, data = {}) => c.handle({op, board: 'first', ...data})
  const {id} = (await send('chat', {text: 'plan', auto: true})) as {id: string}
  await assert.rejects(send('stop', {board: 'second', id}), /active run/)
  await send('pause')
  jobs[0].resolve({
   text: JSON.stringify({
    reply: 'ok',
    steps: [
     {title: 'one', profile: 'Researcher'},
     {title: 'two', profile: 'Researcher'}
    ]
   })
  })
  await wait(50)
  assert.equal(jobs.length, 1)
  await send('queue', {parallel: false})
  assert.equal(jobs.length, 2)
  c.shutdown()
  await wait(50)
  assert.equal(jobs.length, 2)
 } finally {
  c.shutdown()
 }
})

test('failed sandboxed check returns to same worker, then new combined snapshot reaches reviewer before dependents', windowsOnly, async () => {
 const root = fs.mkdtempSync(path.join(os.tmpdir(), 'orbit-repair-'))
 const git = (...args: string[]) => execFileSync('git.exe', args, {cwd: root, windowsHide: true, encoding: 'utf8'}).trim()
 git('init', '-b', 'main')
 fs.writeFileSync(path.join(root, 'item.txt'), 'initial\r\n')
 git('add', 'item.txt')
 git('commit', '-m', 'Initial')
 const db = migrate({boards: [project('repair', root)]}, root),
  b = db.boards[0]
 b.mode = 'verified'
 b.check = 'findstr correct item.txt'
 b.slots = 1
 const jobs: any[] = []
 const c = controller({db, log() {}, flush() {}, choices: [{name: db.model, levels: ['low']}]}, (opts: RuntimeOptions) => {
  jobs.push(opts)
  const n = jobs.length
  if (n <= 2) fs.writeFileSync(path.join(opts.cwd, 'item.txt'), n === 1 ? 'wrong\r\n' : 'correct\r\n')
  opts.onEvent({type: 'thread', text: 'turn-' + (n < 3 ? 1 : n)})
  const result = Promise.resolve({text: n === 3 ? 'Checked\nAPPROVE' : n === 4 ? 'read' : 'DONE', backend: 'app-server'})
  return {result, stop() {}}
 })
 try {
  const send = (op: string, data = {}) => c.handle({op, board: 'repair', ...data})
  const {id} = (await send('add', {title: 'change'})) as {id: string}
  await send('add', {title: 'read', depends: [id], profile: 'Researcher'})
  await send('queue', {parallel: true})
  for (let n = 0; n < 600 && b.tasks[1].status !== 'Succeeded'; n++) {
   await wait(200)
   if (b.tasks[0].status === 'Needs review' || b.tasks[0].status === 'Failed') assert.fail(b.runs[0].result)
  }
  assert.equal(jobs.length, 4)
  assert.equal(jobs[1].threadId, 'turn-1')
  assert.equal(jobs[0].cwd, jobs[1].cwd)
  assert.match(jobs[1].prompt, /check failed/)
  assert.equal(jobs[2].write, false)
  assert.notEqual(jobs[2].cwd, root)
  assert.notEqual(jobs[2].cwd, jobs[1].cwd)
  assert.equal(jobs[3].cwd, root)
  assert.equal(git('show', 'HEAD:item.txt'), 'correct')
  assert.equal(git('rev-list', '--count', '--merges', 'HEAD'), '1')
  assert.equal(b.tasks[1].status, 'Succeeded')
 } finally {
  c.shutdown()
 }
})

function repository(prefix: string) {
 const root = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
 const git = (...args: string[]) => execFileSync('git.exe', args, {cwd: root, windowsHide: true, encoding: 'utf8'}).trim()
 git('init', '-b', 'main')
 fs.writeFileSync(path.join(root, 'item.txt'), 'initial\r\n')
 git('add', 'item.txt')
 git('commit', '-m', 'Initial')
 return {root, git}
}
const content = (dir: string) => fs.readFileSync(path.join(dir, 'item.txt'), 'utf8')

test('a failed check without auto-repair records a verification failure, keeps the worktree and never retries or merges', windowsOnly, async () => {
 const {root, git} = repository('orbit-gate-')
 const db = migrate({boards: [project('gate', root)]}, root),
  b = db.boards[0]
 b.mode = 'verified'
 b.check = 'findstr correct item.txt'
 b.autoRepair = false
 b.retries = 3
 const jobs: any[] = []
 const c = controller({db, log() {}, flush() {}, choices: [{name: db.model, levels: ['low']}]}, (opts: RuntimeOptions) => {
  jobs.push(opts)
  fs.writeFileSync(path.join(opts.cwd, 'item.txt'), 'wrong\r\n')
  return {result: Promise.resolve({text: 'DONE', backend: 'app-server'}), stop() {}}
 })
 try {
  await c.handle({op: 'add', board: 'gate', title: 'change'})
  await c.handle({op: 'queue', board: 'gate', parallel: false})
  const builder = () => b.runs.find((r: Run) => r.role === 'Builder')
  for (let n = 0; n < 600 && !['Needs review', 'Failed', 'Succeeded'].includes(builder()?.status); n++) await wait(100)
  const r = builder()
  assert.equal(r.status, 'Needs review', r.result)
  assert.equal(r.checkStatus, 'failed')
  assert.equal(r.failure.kind, 'verification')
  assert.deepEqual(
   r.failure.recovery.map((x: Recovery) => x.id),
   ['rerun-checks', 'inspect']
  )
  assert.ok(r.failure.recovery.every((x: Recovery) => x.automatic === false))
  assert.equal(b.tasks[0].status, 'Needs review')
  assert.ok(!b.tasks[0].retryAt && !b.auto.includes(b.tasks[0].id))
  c.monitor()
  await wait(100)
  assert.equal(jobs.length, 1)
  // The merge gate held: the project did not advance, and the attempt's worktree and edit remain.
  assert.equal(git('rev-list', '--count', 'HEAD'), '1')
  assert.equal(git('show', 'HEAD:item.txt'), 'initial')
  assert.ok(r.dir && fs.existsSync(r.dir))
  assert.equal(content(r.dir), 'wrong\r\n')
 } finally {
  c.shutdown()
 }
})

test('a restart-interrupted builder keeps its worktree and partial edit, resumes there only when asked and merges through the gate', windowsOnly, async () => {
 const {root, git} = repository('orbit-interrupted-')
 const db = migrate({boards: [project('resume', root)]}, root),
  b = db.boards[0]
 b.mode = 'verified'
 b.check = 'findstr correct item.txt'
 const choices = [{name: db.model, levels: ['low']}]
 const first: any[] = []
 const c1 = controller({db, log() {}, flush() {}, choices}, (opts: RuntimeOptions) => {
  first.push(opts)
  fs.writeFileSync(path.join(opts.cwd, 'item.txt'), 'partial\r\n')
  opts.onEvent({type: 'thread', text: 'turn-1'})
  const job = Promise.withResolvers()
  return {result: job.promise, stop: () => job.reject(Error('Stopped'))}
 })
 let saved: any
 try {
  await c1.handle({op: 'add', board: 'resume', title: 'change'})
  await c1.handle({op: 'queue', board: 'resume', parallel: false})
  for (let n = 0; n < 600 && !first.length; n++) await wait(100)
  assert.equal(first.length, 1)
  // The saved state of a process that stopped while the builder was still running.
  saved = structuredClone(db)
 } finally {
  c1.shutdown()
 }
 await wait(50)
 const restored = migrate(saved, root),
  rb = restored.boards[0]
 const r = rb.runs.find((x: Run) => x.role === 'Builder'),
  dir = r.dir
 assert.equal(r.status, 'Interrupted')
 assert.ok(dir && fs.existsSync(dir))
 assert.equal(content(dir), 'partial\r\n')
 const jobs: any[] = []
 const c2 = controller({db: restored, log() {}, flush() {}, choices}, (opts: RuntimeOptions) => {
  jobs.push({...opts, content: content(opts.cwd)})
  if (opts.write) fs.writeFileSync(path.join(opts.cwd, 'item.txt'), 'correct\r\n')
  return {result: Promise.resolve({text: opts.write ? 'DONE' : 'Checked\nAPPROVE', backend: 'app-server'}), stop() {}}
 })
 try {
  assert.equal(r.failure.kind, 'interrupted')
  assert.equal(r.failure.recovery[0].id, 'resume')
  assert.ok(r.failure.recovery.every((x: Recovery) => x.automatic === false))
  c2.monitor()
  await wait(100)
  assert.equal(jobs.length, 0, 'interrupted work is never resumed automatically after a restart')
  assert.equal(content(dir), 'partial\r\n')
  await c2.handle({op: 'resume', board: 'resume', id: r.id, text: 'Continue the change.'})
  for (let n = 0; n < 600 && r.status !== 'Succeeded'; n++) {
   await wait(100)
   if (['Needs review', 'Failed', 'Blocked'].includes(r.status)) assert.fail(r.result)
  }
  assert.equal(jobs[0].cwd, dir)
  assert.equal(jobs[0].content, 'partial\r\n')
  assert.equal(jobs[0].threadId, 'turn-1')
  assert.deepEqual([jobs[0].model, jobs[0].effort], [r.model, r.effort])
  assert.equal(r.status, 'Succeeded')
  assert.equal('failure' in r, false, 'a later successful attempt clears the failure')
  assert.equal(rb.runs.filter((x: Run) => x.role === 'Builder').length, 1)
  assert.equal(git('show', 'HEAD:item.txt'), 'correct')
 } finally {
  c2.shutdown()
 }
})

test('messages that waited for the coordinator are held back after a restart, and wait for a running test', async () => {
 const db = migrate({boards: [project('sample', process.cwd())]}, process.cwd())
 const b = db.boards[0]
 const jobs: unknown[] = []
 const open = () =>
  controller({db, log() {}, flush() {}, choices: [{name: db.model, levels: ['low']}]}, () => {
   const job = Promise.withResolvers()
   jobs.push(job)
   return {...job, result: job.promise, stop: () => job.reject(Error('cancelled'))}
  })
 const first = open()
 await first.handle({op: 'chat', board: 'sample', text: 'plan'})
 await first.handle({op: 'chat', board: 'sample', text: 'and this'})
 // The program ended without the chance to close anything.
 const saved = JSON.parse(JSON.stringify(b.waiting))
 first.shutdown()
 await wait(20)
 assert.equal(jobs.length, 1)
 for (const r of b.runs) r.live = false
 b.waiting = saved
 assert.equal(b.waiting[0].held, undefined)

 const second = open()
 try {
  second.monitor()
  assert.equal(b.waiting[0].held, true)
  assert.equal(jobs.length, 1)
  b.runs.unshift({id: 'check', role: 'Verification', live: true, status: 'Running'})
  await second.handle({op: 'chat', board: 'sample', text: 'one more'})
  second.monitor()
  assert.deepEqual(
   b.waiting.map((m: {text: string}) => m.text),
   ['and this', 'one more']
  )
  b.runs[0].live = false
  second.monitor()
  assert.deepEqual(
   b.waiting.map((m: {text: string}) => m.text),
   ['and this']
  )
  assert.equal(b.chat.at(-1).text, 'one more')
  assert.equal(jobs.length, 2)
 } finally {
  second.shutdown()
 }
})
