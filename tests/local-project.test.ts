import assert from 'node:assert/strict'
import {execFileSync} from 'node:child_process'
import fs from 'node:fs'
import {tmpdir} from 'node:os'
import path from 'node:path'
import {test, type TestContext} from 'node:test'
import {controller} from '../engine/coordinator/control.ts'
import {migrate} from '../engine/coordinator/core.ts'
import {localProjects, createPrivate} from '../engine/workspace/local-project.ts'
import {registeredProject} from '../engine/workspace/projects.ts'

const url = 'https://github.com/orbit-fixture/demo'
const git = (cwd: string, ...args: string[]) => execFileSync('git', args, {cwd, windowsHide: true, stdio: 'pipe', encoding: 'utf8'}).trim()
// add() reports a recoverable GitHub problem as a warning. A missing warning fails the test.
function warningOf(result: {warning?: string}) {
 assert.ok(result.warning, 'expected a warning')
 return result.warning
}
function fixture(t: TestContext, create?: (name: string, signal: AbortSignal) => Promise<string>) {
 const parent = fs.realpathSync.native(tmpdir())
 const base = fs.mkdtempSync(path.join(parent, 'orbit-local-'))
 const dir = (name: string) => path.join(base, name)
 const root = dir('Example project')
 const db: any = migrate({boards: [registeredProject('Source', dir('Source'))]}, base)
 const scan = t.mock.fn(() => {})
 const provision = t.mock.fn(create || (() => assert.fail('Unexpected GitHub request')))
 const store = {db, log() {}, flush() {}, choices: []}
 const engine = localProjects(store, name => name === 'Busy', scan, provision)
 t.after(() => {
  engine.stop()
  assert.equal(fs.realpathSync.native(base), base)
  assert.equal(path.dirname(base), parent)
  assert.match(path.basename(base), /^orbit-local-[\w-]{6}$/)
  fs.rmSync(base, {recursive: true, maxRetries: 3})
 })
 return {engine, store, db, scan, provision, root, dir}
}

test('open a checkout in place and preserve SSH origin, dirty files, index and branch', async t => {
 const {engine, root, db, scan} = fixture(t)
 fs.mkdirSync(root)
 git(root, 'init', '--template=', '-b', 'release')
 git(root, 'remote', 'add', 'origin', 'git@github.com:orbit-fixture/demo.git')
 fs.writeFileSync(path.join(root, 'keep.txt'), 'keep')
 const before = git(root, 'status', '--porcelain')
 const added = await engine.add({root, name: 'Local', init: true})
 assert.deepEqual(added, {name: 'Local', github: url})
 assert.equal(git(root, 'remote', 'get-url', 'origin'), 'git@github.com:orbit-fixture/demo.git')
 assert.equal(git(root, 'branch', '--show-current'), 'release')
 assert.equal(git(root, 'status', '--porcelain'), before)
 assert.deepEqual(db.boards[1].ownerProject, {name: 'Local', root})
 assert.equal(scan.mock.callCount(), 1)
 await assert.rejects(engine.add({root, name: 'Another'}), /already added/)
 await assert.rejects(engine.connect(db.boards[1], {githubUrl: url + 'other'}), /already has an origin/)
 assert.deepEqual(await engine.connect(db.boards[1], {githubUrl: url}), {url})
})

test('open an untracked folder only with explicit Git initialization and link HTTPS without a fetch or push', async t => {
 const {engine, root, db} = fixture(t)
 fs.mkdirSync(root)
 fs.writeFileSync(path.join(root, 'keep.txt'), 'keep')
 await assert.rejects(engine.add({root}), /initialize/i)
 assert.equal(fs.existsSync(path.join(root, '.git')), false)
 assert.deepEqual(await engine.add({root, init: true, githubUrl: url + '.git'}), {name: 'Example project', github: url})
 assert.equal(git(root, 'remote', 'get-url', 'origin'), url + '.git')
 assert.equal(git(root, 'for-each-ref', 'refs/remotes'), '')
 assert.equal(git(root, 'ls-files'), '')
 assert.equal(git(root, 'status', '--porcelain'), '?? keep.txt')
 assert.equal(db.boards[1].publishing, undefined)
})

test('create an empty main branch in a fresh folder and reject duplicate, nested and invalid destinations before writing', async t => {
 const {engine, root, dir, db} = fixture(t)
 for (const request of [
  {root: '.'},
  {root: dir('missing/sub')},
  {root: dir('.git')},
  {root: dir('nul')},
  {root, name: 'sOuRce'},
  {root, name: 'Busy'},
  {root, githubUrl: 'https://user@github.com/demo/repo'},
  {root, githubUrl: url, privateRepo: 'demo'},
  {root, privateRepo: '../name'},
  {root, privateRepo: 'demo.git'},
  {root, create: 'true'}
 ]) {
  await assert.rejects(engine.add({create: true, ...request}))
 }
 assert.equal(fs.existsSync(root), false)
 assert.deepEqual(await engine.add({root, create: true}), {name: 'Example project', github: ''})
 assert.equal(git(root, 'branch', '--show-current'), 'main')
 assert.equal(git(root, 'rev-list', '--count', 'HEAD'), '1')
 assert.equal(git(root, 'ls-tree', 'HEAD'), '')
 const inner = path.join(root, 'inner')
 await assert.rejects(engine.add({root: inner, create: true}), /inside an existing/)
 assert.equal(fs.existsSync(inner), false)
 fs.mkdirSync(dir('already'))
 await assert.rejects(engine.add({root: dir('already'), create: true}), /already exists/)
 assert.deepEqual(fs.readdirSync(dir('already')), [])
 assert.equal(db.boards.length, 2)
})

test('private creation reserves the project, makes a single request and never replaces an intervening origin', async t => {
 const pending = Promise.withResolvers<string>()
 const {engine, root, db, dir, provision} = fixture(t, () => pending.promise)
 const result = engine.add({root, create: true, privateRepo: 'demo'})
 const b = db.boards[1]
 await assert.rejects(engine.add({name: b.name, root: dir('different'), create: true}), /already added/)
 await assert.rejects(engine.connect(b, {privateRepo: 'demo'}), /in progress/)
 git(root, 'remote', 'add', 'origin', 'git@example.invalid:existing.git')
 pending.resolve(url)
 assert.match(warningOf(await result), /Created https:.*privately/)
 assert.equal(git(root, 'remote', 'get-url', 'origin'), 'git@example.invalid:existing.git')
 assert.equal(b.github, '')
 assert.equal(provision.mock.callCount(), 1)
})

test('unsupported existing origins are preserved without exposing credentials or creating a private repo', async t => {
 const {engine, root, provision} = fixture(t)
 fs.mkdirSync(root)
 git(root, 'init', '--template=', '-b', 'release')
 const origin = 'https://private:fixture-password@example.invalid/old.git'
 git(root, 'remote', 'add', 'origin', origin)
 const result = await engine.add({root, privateRepo: 'demo'})
 assert.match(warningOf(result), /already has an origin/)
 assert.equal(result.github, '')
 assert.doesNotMatch(JSON.stringify(result), /fixture-password/)
 assert.equal(git(root, 'remote', 'get-url', 'origin'), origin)
 assert.equal(provision.mock.callCount(), 0)
})

test('private creation can be retried after failure without registering or uploading files twice', async t => {
 const {engine, root, db} = fixture(t, async name => {
  if (name !== 'demo') throw Error('Choose a different name.')
  return url
 })
 const result = await engine.add({root, create: true, privateRepo: 'taken'})
 assert.match(warningOf(result), /different name/)
 assert.equal(git(root, 'remote'), '')
 db.boards[1].runs.push({live: true, verificationAdvice: true})
 assert.deepEqual(await engine.connect(db.boards[1], {privateRepo: 'demo'}), {url})
 assert.equal(git(root, 'remote', 'get-url', 'origin'), url + '.git')
 assert.equal(db.boards.length, 2)
})

test('private repository creation sends only an empty private repo request and validates the GitHub response', async t => {
 const request = t.mock.method(globalThis, 'fetch', async (address: string, options: RequestInit) => {
  assert.equal(address, 'https://api.github.com/user/repos')
  assert.equal(options.method, 'POST')
  assert.equal(options.redirect, 'error')
  assert.deepEqual(JSON.parse(String(options.body)), {name: 'demo', private: true, auto_init: false})
  return Response.json({html_url: url, private: true}, {status: 201})
 })
 const create = () => createPrivate('demo', new AbortController().signal, async () => 'fictional-token')
 assert.equal(await create(), url)
 request.mock.mockImplementationOnce(async () => Response.json({html_url: url, private: false}, {status: 201}))
 await assert.rejects(create(), /Could not confirm/)
 request.mock.mockImplementationOnce(async () => Response.json({html_url: url + 'other', private: true}, {status: 201}))
 await assert.rejects(create(), /Could not confirm/)
 request.mock.mockImplementationOnce(async () => new Response('secret', {status: 403}))
 await assert.rejects(create(), /denied repository creation/)
})

test('controller rejects both local-only operations from remote clients', async t => {
 const {store, root} = fixture(t)
 const engine = controller(store)
 t.after(() => engine.shutdown())
 for (const op of ['project', 'connectGitHub']) {
  await assert.rejects(engine.handle({op, root, create: true, board: 'Source', githubUrl: url}, true), /This PC/)
 }
 assert.equal(fs.existsSync(root), false)
})
