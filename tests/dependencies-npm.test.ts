import assert from 'node:assert/strict'
import test, {type TestContext} from 'node:test'
import {createHash} from 'node:crypto'
import {EventEmitter} from 'node:events'
import {Readable, PassThrough} from 'node:stream'
import childProcess, {type ExecFileOptions} from 'node:child_process'
import https, {type RequestOptions} from 'node:https'
import net from 'node:net'
import {mkdtemp, realpath, rm, access, writeFile, readFile, rename, readdir} from 'node:fs/promises'
import path from 'node:path'
import {tmpdir} from 'node:os'
import {fillNpmCache, lockedNpmArchives, warmNpm, resolveNpmTree, prepareUnlocked} from '../engine/verification/dependencies-npm.ts'

const windows = {skip: process.platform !== 'win32'}
const bytes = Buffer.from('synthetic archive')
const integrity = 'sha512-' + createHash('sha512').update(bytes).digest('base64')
const url = 'https://registry.npmjs.org/@demo/example/-/example-1.0.0.tgz'
const manifest = {dependencies: {'@demo/example': '^1.0.0'}, scripts: {postinstall: 'private-command'}}
const pkg = {version: '1.0.0', resolved: url, integrity}
function lock(entry: object = pkg) {
 return {lockfileVersion: 3, packages: {'': manifest, 'node_modules/@demo/example': entry}}
}
// Stubs accept the arguments their engine callers pass: registry metadata requests
// always send headers, and every process runs in an explicit working folder.
type Respond = (response: Readable & {statusCode: number}) => void
type MetadataOptions = RequestOptions & {headers: Record<string, string>}
type CommandOptions = ExecFileOptions & {cwd: string}
type Done = (error: Error | null, stdout: string) => void

test('only canonical registry tarballs with complete SHA-512 digests pass', windows, () => {
 assert.deepEqual(lockedNpmArchives(manifest, lock()), [{url, integrity}])
 for (const change of [
  {resolved: url + '?auth=token'},
  {resolved: url.replace('https:', 'http:')},
  {resolved: url.replace('registry.', 'user:password@registry.')},
  {resolved: url.replace('npmjs.org', 'npmjs.org.example')},
  {resolved: url.replace('/-/', '/%2e%2e/')},
  {resolved: 'file:archive.tgz'},
  {resolved: 'git+ssh://example/repo'},
  {integrity: undefined},
  {integrity: 'sha512-fake'},
  {integrity: integrity + ' ' + integrity},
  {link: true},
  {inBundle: true}
 ]) {
  assert.throws(() => lockedNpmArchives(manifest, lock({...pkg, ...change})))
 }
})

test('published workspace metadata is inert, but project workspaces and local dependencies stay blocked', windows, () => {
 const workspaces = ['packages/*']
 const published = {...pkg, workspaces}
 assert.deepEqual(lockedNpmArchives(manifest, lock(published)), [{url, integrity}])
 const tree = lock(published)
 assert.throws(() => lockedNpmArchives({...manifest, workspaces}, tree))
 assert.throws(() => lockedNpmArchives(manifest, {...tree, workspaces}))
 assert.throws(() => lockedNpmArchives(manifest, {...tree, packages: {...tree.packages, '': {...manifest, workspaces}}}))
 for (const change of [
  {link: true},
  {integrity: undefined},
  {resolved: 'file:packages/lib'},
  {dependencies: {lib: 'workspace:*'}},
  {devDependencies: {lib: 'file:../lib'}}
 ]) {
  assert.throws(() => lockedNpmArchives(manifest, lock({...published, ...change})))
 }
})

test('reject unsafe direct, nested and legacy references before starting any request', windows, () => {
 for (const spec of ['file:../folder', 'https://example.com', 'git+ssh://example/repo.git', 'owner/repo', 'workspace:*', 'npm:demo@file:../../']) {
  assert.throws(() => lockedNpmArchives({dependencies: {lib: spec}}, lock()))
  assert.throws(() => lockedNpmArchives(manifest, lock({...pkg, optionalDependencies: {lib: spec}})))
 }
 const v2 = {...lock(), lockfileVersion: 2, dependencies: {'@demo/example': pkg}}
 assert.deepEqual(lockedNpmArchives(manifest, v2), [{url, integrity}])
 assert.throws(() => lockedNpmArchives(manifest, {...v2, dependencies: {nested: {...pkg, dependencies: {lib: {...pkg, resolved: 'file:local'}}}}}))
})

async function tempCache(t: TestContext) {
 const parent = await realpath(tmpdir())
 const dir = await mkdtemp(path.join(parent, 'orbit-cache-test-'))
 t.after(async () => {
  assert.equal(await realpath(dir), dir)
  assert.equal(path.dirname(dir), parent)
  assert.match(path.basename(dir), /^orbit-cache-test-[a-zA-Z0-9]{6}$/)
  await rm(dir, {recursive: true, maxRetries: 3})
 })
 return dir
}

test('mocked HTTPS verifies bytes in a disposable npm cache and reuses a digest hit', windows, async t => {
 const cache = await tempCache(t)
 let status = 302,
  data = bytes
 const transport = t.mock.method(https, 'get', (address: string, options: RequestOptions, respond: Respond) => {
  assert.equal(address, url)
  assert.equal(options.rejectUnauthorized, true)
  assert.equal(options.agent, false)
  assert.equal(options.headers, undefined)
  queueMicrotask(() => respond(Object.assign(Readable.from([data]), {statusCode: status})))
  return new EventEmitter()
 })
 const fill = () => fillNpmCache([{url, integrity}], cache)
 await assert.rejects(fill())
 assert.equal(transport.mock.callCount(), 1)
 status = 200
 data = Buffer.from('wrong content')
 await assert.rejects(fill())
 data = bytes
 await fill()
 await fill()
 assert.equal(transport.mock.callCount(), 3)
})

test('worker receives only registry URLs and digests, outside the project with a clean environment', windows, async t => {
 let tree = '100644 blob abcd\tpackage.json\0' + '100644 blob ef01\tpackage-lock.json\0'
 let worker: any
 const exec = t.mock.method(childProcess, 'execFile', (exe: string, args: string[], options: CommandOptions, done: Done) => {
  const stdin = new PassThrough()
  let data = ''
  stdin.on('data', chunk => {
   data += chunk
  })
  stdin.on('finish', () => {
   if (exe.endsWith('git.exe')) {
    const output = args.includes('ls-tree') ? tree : JSON.stringify(args.at(-1) === 'abcd' ? manifest : lock())
    done(null, output)
   } else {
    worker = {exe, args, options, data}
    done(null, '')
   }
  })
  return {stdin}
 })
 await assert.rejects(warmNpm(process.cwd(), AbortSignal.abort()))
 assert.equal(exec.mock.callCount(), 0)
 await warmNpm(process.cwd(), new AbortController().signal)
 assert.equal(worker.exe, 'C:\\Program Files\\nodejs\\node.exe')
 assert.deepEqual(JSON.parse(worker.data), [{url, integrity}])
 assert.doesNotMatch(JSON.stringify(worker), /private-command|npm_token|node_options|_authtoken/i)
 assert.equal(worker.options.windowsHide, true)
 assert.equal(worker.options.env.npm_config_userconfig, 'NUL')
 assert.equal(worker.options.env.npm_config_globalconfig, 'NUL')
 assert.equal(worker.options.env.USERPROFILE, worker.options.cwd)
 assert.notEqual(worker.options.cwd, process.cwd())
 await assert.rejects(access(worker.options.cwd))
 worker = null
 tree = '100644 blob abcd\tpackage.json\0'
 await assert.rejects(warmNpm(process.cwd(), new AbortController().signal), /Commit package.json/)
 tree += '120000 blob ef01\tpackage-lock.json\0'
 await assert.rejects(warmNpm(process.cwd(), new AbortController().signal), /lockfile/)
 assert.equal(worker, null)
})

test('offline Arborist resolves only sanitized public metadata and rejects unsafe transitive specs', windows, async t => {
 const dir = await tempCache(t)
 await writeFile(path.join(dir, 'package.json'), JSON.stringify({name: 'fixture', dependencies: manifest.dependencies}))
 const sockets = t.mock.method(net.Socket.prototype, 'connect', () => {
  throw Error('Network disabled for tests')
 })
 let childSpec = '^1.0.0',
  tarball = url,
  status = 200
 const calls: string[] = []
 t.mock.method(https, 'get', (address: string, options: MetadataOptions, respond: Respond) => {
  const child = address === 'https://registry.npmjs.org/child'
  assert.ok(child || address === 'https://registry.npmjs.org/@demo%2fexample')
  assert.deepEqual(Object.keys(options.headers), ['accept'])
  calls.push(address)
  const name = child ? 'child' : '@demo/example'
  const version = {
   name,
   version: '1.0.0',
   workspaces: ['packages/*'],
   scripts: {install: 'private-command'},
   dependencies: child ? {} : {child: childSpec},
   dist: {integrity, tarball: child ? 'https://registry.npmjs.org/child/-/child-1.0.0.tgz' : tarball}
  }
  const doc = {name, versions: {'1.0.0': version}, 'dist-tags': {latest: '1.0.0'}}
  queueMicrotask(() => respond(Object.assign(Readable.from([Buffer.from(JSON.stringify(doc))]), {statusCode: status})))
  return new EventEmitter()
 })
 const tree = await resolveNpmTree(dir)
 assert.deepEqual(await readdir(dir), ['package.json'])
 assert.equal(tree.lockfileVersion, 3)
 assert.equal(tree.packages['node_modules/child'].integrity, integrity)
 assert.equal(tree.packages['node_modules/@demo/example'].resolved, url)
 assert.doesNotMatch(JSON.stringify(tree), /private-command|workspaces/)
 assert.equal(calls.length, 2)
 for (childSpec of ['git+ssh://example.invalid/repo', 'file:../folder', 'https://other.invalid/example.tgz']) {
  calls.length = 0
  await assert.rejects(resolveNpmTree(dir))
  assert.equal(calls.length, 1)
 }
 childSpec = '^1.0.0'
 tarball = 'https://other.invalid/example.tgz'
 await assert.rejects(resolveNpmTree(dir))
 tarball = url
 status = 302
 await assert.rejects(resolveNpmTree(dir))
 assert.equal(sockets.mock.callCount(), 0)
})

test('temporary lock is exclusive, warmed first and only the original unchanged file is removed', windows, async t => {
 const dir = await tempCache(t)
 const file = path.join(dir, 'package-lock.json')
 let cached = false
 const controller = new AbortController()
 const dirs = new Set<string>()
 let stop = false
 t.mock.method(childProcess, 'execFile', (exe: string, args: string[], options: CommandOptions, done: Done) => {
  const stdin = new PassThrough()
  stdin.on('finish', () => {
   if (exe.endsWith('git.exe')) done(null, args.includes('ls-tree') ? '100644 blob abcd\tpackage.json\0' : JSON.stringify(manifest))
   else if (args.includes('--resolve-only')) {
    assert.notEqual(options.cwd, dir)
    dirs.add(options.cwd)
    done(null, JSON.stringify(lock()))
   } else {
    dirs.add(options.cwd)
    cached = true
    if (stop) controller.abort()
    done(null, '')
   }
  })
  return {stdin}
 })
 const prepare = () => prepareUnlocked(dir, new AbortController().signal)
 const cleanup = await prepare()
 assert.equal(cached, true)
 const bytes = await readFile(file)
 await assert.rejects(prepare())
 await cleanup()
 await cleanup()
 await assert.rejects(access(file))
 stop = true
 await assert.rejects(prepareUnlocked(dir, controller.signal), {name: 'AbortError'})
 await assert.rejects(access(file))
 for (const path of dirs) await assert.rejects(access(path))
 stop = false
 const changed = await prepare()
 await writeFile(file, 'changed')
 await assert.rejects(changed(), /left in place/)
 assert.equal(await readFile(file, 'utf8'), 'changed')
 await rename(file, path.join(dir, 'changed.json'))
 const swapped = await prepare()
 await rename(file, path.join(dir, 'first.json'))
 await writeFile(file, bytes)
 await assert.rejects(swapped(), /left in place/)
 assert.deepEqual(await readFile(file), bytes)
})
