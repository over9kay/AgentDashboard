import assert from 'node:assert/strict'
import {test, type TestContext} from 'node:test'
import {setImmediate} from 'node:timers/promises'
import {controller} from '../engine/coordinator/control.ts'
import {migrate, project} from '../engine/coordinator/core.ts'
import {GitHubImportError} from '../integrations/github/import-github.ts'
import {registeredProject} from '../engine/workspace/projects.ts'
import {remoteRequest} from '../integrations/remote/remote-bridge.mjs'

// Owner dashboard entries, limited to the fields these tests read.
type BoardView = {name: string; canRun: boolean}
type ImportView = {id: string; name: string; status: string; error: string}

// The default pairing is matched by string only. No folder, checkout, agent or device is opened.
const board = 'AgentDashboard'
const root = 'C:\\AIProjects\\AgentDashboard'
const base = 'C:\\Synthetic\\PrivateClones'
const checkout = base + '\\example'
const url = 'https://github.com/demo/example'
const extra = {
 root: 'C:\\Injected',
 setup: 'untrusted setup',
 check: 'untrusted check',
 mode: 'verified',
 ownerProject: {name: 'spoof', root: 'C:\\Injected'},
 init: true,
 auto: true,
 backend: 'cli',
 token: 'not-a-token'
}

function fixture(t: TestContext, saved?: any) {
 const db = migrate(saved ?? {boards: [project(board, root), project('Unpaired', 'C:\\Synthetic\\Hidden')]}, base)
 const clones: {url: string; base: string; signal: AbortSignal; finish: (root?: string) => void; fail: (reason: Error) => void}[] = []
 const calls: any[] = []
 const snapshots: any[] = []
 const store = {
  db,
  importBase: base,
  choices: [{name: db.model, levels: [db.effort]}],
  flush() {
   snapshots.push(structuredClone(db))
  },
  log() {},
  payload: () => JSON.stringify({resources: {total: 0, history: []}})
 }
 const launch = t.mock.fn(() => {
  throw Error('An import must never launch an agent')
 })
 const engine = controller(store, launch, (input, folder, signal) => {
  const task = Promise.withResolvers<{root: string; url: string}>()
  clones.push({url: input, base: folder, signal, finish: (root = checkout) => task.resolve({root, url: input}), fail: task.reject})
  return task.promise
 })
 t.after(() => {
  engine.shutdown()
  assert.equal(launch.mock.callCount(), 0)
 })
 const remote = async (op: string, data: object = {}): Promise<any> =>
  remoteRequest(
   store,
   {
    handle(request: any) {
     calls.push(request)
     return engine.handle(request)
    }
   },
   {board, op, ...data}
  )
 const begin = (data: object = {}) => remote('importGitHub', {url, ...data})
 const dashboard = async (name = board) => (await remote('dashboard', {board: name})).dashboard
 return {db, engine, remote, begin, dashboard, calls, clones, snapshots}
}

test('remote import forwards only URL and label, exposes safe progress and registers a planning-only board', async t => {
 const {db, begin, remote, dashboard, calls, clones, snapshots} = fixture(t)
 assert.deepEqual(
  (await dashboard()).boards.map((b: BoardView) => b.name),
  [board]
 )
 assert.deepEqual(await begin({board: 'Unpaired'}), {error: 'project'})
 const result = await begin({...extra, name: '  Example  '})
 assert.equal(result.ok, true)
 assert.ok(result.id)
 assert.deepEqual(calls, [{op: 'importGitHub', board, url, name: 'Example'}])
 assert.equal(clones.length, 1)
 assert.equal(clones[0].base, base)
 assert.equal(clones[0].url, url)
 assert.equal(snapshots.at(-1).imports[0].status, 'cloning')
 assert.deepEqual((await dashboard()).imports, [{id: result.id, name: 'Example', status: 'cloning', error: ''}])
 clones[0].finish()
 await setImmediate()
 const b = db.boards.at(-1)
 assert.deepEqual(b.ownerProject, {name: 'Example', root: checkout})
 assert.equal(b.github, url)
 assert.equal(b.mode, 'manual')
 assert.equal(b.setup, '')
 assert.equal(b.check, '')
 assert.equal(snapshots.at(-1).imports[0].status, 'ready')
 const view = await dashboard(b.name)
 assert.equal(view.board, 'Example')
 assert.equal(view.imports[0].status, 'ready')
 assert.deepEqual(
  view.boards.map((b: BoardView) => b.canRun),
  [false, false]
 )
 assert.doesNotMatch(JSON.stringify(view), /PrivateClones|Injected|github\.com|untrusted|not-a-token|ownerProject|Hidden/)
 const add = await remote('add', {board: b.name, title: 'Plan a fix', profile: 'Researcher', auto: true})
 assert.equal(add.ok, true)
 assert.equal(b.tasks[0].status, 'Planned')
 assert.deepEqual(b.auto, [])
 for (const op of ['queue', 'resumeQueue', 'chat', 'deploy', 'config', 'project', 'workerModel', 'coordinator']) {
  assert.deepEqual(await remote(op, {board: b.name, id: add.id, profile: 'Researcher', text: 'go', ...extra}), {error: 'verification'})
 }
 assert.equal(calls.length, 2)
 b.mode = 'verified'
 b.check = '   '
 assert.equal((await dashboard(b.name)).boards[1].canRun, false)
 b.check = 'local check only'
 assert.equal((await dashboard(b.name)).boards[1].canRun, true)
 assert.doesNotMatch(JSON.stringify(await dashboard(b.name)), /local check only/)
 assert.deepEqual(await remote('config', {board: b.name, ...extra}), {error: 'invalid'})
 assert.deepEqual(b.runs, [])
})

test('a project remains paired across migration only while the original folder and name match', async t => {
 const first = fixture(t)
 await first.begin()
 first.clones[0].finish()
 await setImmediate()
 const {db, dashboard, remote} = fixture(t, first.snapshots.at(-1))
 const b = db.boards.at(-1)
 assert.equal((await dashboard(b.name)).board, 'example')
 b.root = 'C:\\Synthetic\\Changed'
 for (const op of ['dashboard', 'state', 'add', 'importGitHub']) {
  assert.deepEqual(await remote(op, {board: 'example', url}), {error: 'project'})
 }
 assert.deepEqual(
  (await dashboard()).boards.map((b: BoardView) => b.name),
  [board]
 )
 b.root = checkout
 b.name = 'Renamed'
 assert.deepEqual(await remote('dashboard', {board: b.name}), {error: 'project'})
 b.name = 'example'
 db.boards.push(registeredProject('EXAMPLE', 'C:\\Synthetic\\Second'))
 assert.deepEqual(await remote('dashboard', {board: b.name}), {error: 'project'})
 db.boards[0].root = 'C:\\Synthetic\\Changed'
 assert.deepEqual(await remote('dashboard'), {error: 'project'})
})

test('duplicate repository requests share one clone, with case-insensitive name reservations and a concurrency limit', async t => {
 const {begin, clones, db, engine} = fixture(t)
 const one = await begin({url: url + '.git/', name: 'Example'})
 assert.equal(one.ok, true)
 assert.deepEqual(await begin({url: 'https://github.com/DEMO/EXAMPLE', name: 'Other'}), one)
 assert.deepEqual(await begin({url: url + '2', name: 'EXAMPLE'}), {error: 'nameTaken'})
 assert.deepEqual(await begin({url: url + '2', name: board.toLowerCase()}), {error: 'nameTaken'})
 assert.equal(clones.length, 1)
 const other = await begin({url: 'https://github.com/another/example'})
 assert.equal(other.ok, true)
 assert.equal(db.imports[0].name, 'another · example')
 assert.deepEqual(await begin({url: url + '3'}), {error: 'importBusy'})
 assert.equal(engine.imports.size, 2)
 clones[0].finish()
 clones[1].finish(checkout + '-other')
 await setImmediate()
 assert.equal(engine.imports.size, 0)
 assert.deepEqual(await begin({name: 'Other'}), {error: 'alreadyImported'})
 assert.equal(clones.length, 2)
 assert.equal(db.boards.length, 4)
})

test('validation runs before cloning and only safe clone errors reach Studio', async t => {
 const {begin, dashboard, calls, clones, db} = fixture(t)
 for (const input of [{url: 'file:///tmp/x'}, {url: url + '?key=x'}, {name: '../path'}, {name: 'bad\nname'}, {name: 'github_pat_example'}]) {
  assert.deepEqual(await begin(input), {error: 'invalid'})
 }
 assert.equal(calls.length, 0)
 assert.equal(clones.length, 0)
 const message = 'Check Git Credential Manager on the PC.'
 await begin()
 clones[0].fail(new GitHubImportError(message))
 await setImmediate()
 assert.equal((await dashboard()).imports[0].error, message)
 const retry = await begin()
 assert.equal(retry.ok, true)
 clones[1].fail(Error('unexpected private value in ' + checkout))
 await setImmediate()
 const jobs = (await dashboard()).imports
 assert.equal(jobs[0].status, 'failed')
 assert.match(jobs[0].error, /access and disk space/)
 assert.doesNotMatch(JSON.stringify([jobs, db.imports]), /unexpected private value|PrivateClones/)
 assert.equal(db.boards.length, 2)
})

test('a conflicting local registration during cloning cannot overwrite or expose an existing project', async t => {
 const {db, clones, begin, dashboard} = fixture(t)
 await begin()
 db.boards.push(project('EXAMPLE', 'C:\\Synthetic\\Other'))
 clones[0].finish()
 await setImmediate()
 assert.equal(db.imports[0].status, 'failed')
 assert.equal(db.boards.length, 3)
 assert.deepEqual(
  (await dashboard()).boards.map((b: BoardView) => b.name),
  [board]
 )
})

test('shutdown aborts clones, ignores late completion and restart never resumes interrupted imports', async t => {
 const {db, engine, begin, clones, snapshots} = fixture(t)
 await begin()
 const interrupted = snapshots.at(-1)
 engine.shutdown()
 assert.ok(clones[0].signal.aborted)
 assert.equal(snapshots.at(-1).imports[0].status, 'failed')
 clones[0].finish()
 await setImmediate()
 assert.equal(db.boards.length, 2)
 assert.equal(engine.imports.size, 0)
 assert.equal(db.imports[0].status, 'failed')
 const restarted = fixture(t, interrupted)
 assert.equal(restarted.clones.length, 0)
 assert.equal(restarted.db.imports[0].status, 'failed')
 assert.match(restarted.db.imports[0].error, /stopped during import/)
 assert.equal((await restarted.begin()).ok, true)
})

test('bounded history retains an active import while later jobs complete', async t => {
 const {db, begin, clones, dashboard} = fixture(t)
 const active = await begin()
 for (let i = 1; i <= 9; i++) {
  await begin({url: url + i})
  clones[i].finish(checkout + i)
  await setImmediate()
 }
 assert.equal(db.imports.length, 8)
 const jobs = (await dashboard()).imports
 assert.equal(jobs.length, 8)
 assert.equal(jobs.find((j: ImportView) => j.id === active.id).status, 'cloning')
 assert.equal(jobs[0].name, 'example9')
})
