import assert from 'node:assert/strict'
import childProcess, {type SpawnOptions} from 'node:child_process'
import {EventEmitter} from 'node:events'
import {mkdir, mkdtemp, readdir, rmdir} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import path from 'node:path'
import test, {type TestContext} from 'node:test'
import {cloneGitHub, GitHubImportError, parseGitHub} from '../integrations/github/import-github.ts'

const url = 'https://github.com/Test-Owner/Demo_1.2'
test('canonical GitHub URLs preserve owner and repository case', () => {
 for (const suffix of ['', '/', '.git', '.git/']) {
  assert.deepEqual(parseGitHub(url + suffix), {owner: 'Test-Owner', repo: 'Demo_1.2', url})
 }
 assert.equal(parseGitHub('https://github.com/user/.github').repo, '.github')
})

test('raw URL allowlist rejects credentials, tokens, escapes, ambiguous paths and Windows devices', () => {
 const values = [
  null,
  42,
  {},
  ' ' + url,
  url + '\n',
  url + '?ref=main',
  url + '#hash',
  url + '/tree/main',
  url + '//',
  'https://github.com:443/a/b',
  'http://github.com/a/b',
  'https://github.com.example.com/a/b',
  'https://user:token@github.com/a/b',
  'https://github.com@other.example/a/b',
  ...[
   'a/%2e%2e',
   'a/x/../b',
   'a/x\\y',
   '-a/b',
   'a-/b',
   'a--b/c',
   'a/..',
   'a/.git',
   'a/repo.git.git',
   'a/con.txt',
   'NUL/b',
   'a/lpt9',
   'a/COM1.git',
   'a/aux',
   'a/tail.',
   'a/github_pat_example',
   'a/ghp_example',
   'a/' + 'x'.repeat(101),
   'x'.repeat(40) + '/b'
  ].map(s => 'https://github.com/' + s)
 ]
 for (const value of values) assert.throws(() => parseGitHub(value), GitHubImportError)
})

test('early cancellation never starts Git', async t => {
 const spawn = t.mock.method(childProcess, 'spawn', () => assert.fail('Unexpected process'))
 await assert.rejects(cloneGitHub(url, '', AbortSignal.abort()), GitHubImportError)
 assert.equal(spawn.mock.callCount(), 0)
})

// Only create empty directories. Intercept every process launch, including cancellation.
const windows = {skip: process.platform !== 'win32'}
async function fixture(t: TestContext, outcome: 'ok' | 'failure' | 'cancel' | 'timeout' | 'missing') {
 const base = await mkdtemp(path.join(tmpdir(), 'orbit-import-test-'))
 const parent = path.join(base, 'Test-Owner')
 await mkdir(parent)
 t.after(async () => {
  for (const entry of await readdir(parent)) await rmdir(path.join(parent, entry))
  await rmdir(parent)
  await rmdir(base)
 })
 const abort = new AbortController()
 const calls: any[] = []
 const git = Object.assign(new EventEmitter(), {pid: 12345, exitCode: null, signalCode: null})
 t.mock.method(childProcess, 'spawn', (exe: string, args: string[], opts: SpawnOptions) => {
  calls.push({exe, args, opts})
  if (exe.endsWith('taskkill.exe')) {
   queueMicrotask(() => git.emit('close', 1))
   return new EventEmitter()
  }
  queueMicrotask(() => {
   if (outcome === 'cancel') abort.abort()
   else if (outcome === 'timeout') t.mock.timers.tick(180001)
   else {
    if (outcome === 'missing') git.emit('error', Error('private-diagnostic'))
    git.emit('close', outcome === 'ok' ? 0 : 128)
   }
  })
  return git
 })
 return {base, parent, calls, clone: () => cloneGitHub(url, base, abort.signal)}
}

test('clone uses isolated noninteractive Git and publishes to unused names', windows, async t => {
 const {parent, calls, clone} = await fixture(t, 'ok')
 const first = await clone()
 assert.deepEqual(first, {url, root: path.join(parent, 'Demo_1.2')})
 const second = await clone()
 assert.equal(second.root, path.join(parent, 'Demo_1.2-2'))
 assert.deepEqual((await readdir(parent)).sort(), ['Demo_1.2', 'Demo_1.2-2'])
 assert.equal(calls.length, 2)
 const {exe, args, opts} = calls[0]
 assert.equal(exe, 'C:\\Program Files\\Git\\cmd\\git.exe')
 assert.equal(path.dirname(opts.cwd), parent)
 assert.equal(opts.windowsHide, true)
 assert.equal(opts.shell, false)
 assert.equal(opts.stdio, 'ignore')
 assert.equal(opts.env.GIT_ALLOW_PROTOCOL, 'https')
 assert.equal(opts.env.GIT_CONFIG_GLOBAL, 'NUL')
 assert.equal(opts.env.GIT_CONFIG_NOSYSTEM, '1')
 assert.equal(opts.env.GIT_TERMINAL_PROMPT, '0')
 assert.equal(opts.env.GCM_INTERACTIVE, 'never')
 for (const key of ['GIT_CONFIG_COUNT', 'GIT_DIR', 'GIT_ASKPASS', 'GITHUB_TOKEN', 'GIT_TRACE', 'GIT_SSH_COMMAND']) {
  assert.equal(opts.env[key], undefined)
 }
 for (const arg of [
  'http.followRedirects=false',
  'credential.helper=manager',
  'credential.interactive=false',
  'core.hooksPath=/dev/null',
  '--template=',
  '--no-recurse-submodules',
  'core.symlinks=false'
 ])
  assert.ok(args.includes(arg))
 assert.deepEqual(args.slice(-3), ['--', url + '.git', '.'])
})

for (const outcome of ['failure', 'cancel', 'timeout', 'missing'] as const) {
 test('failed staging cleanup preserves existing imports on ' + outcome, windows, async t => {
  if (outcome === 'timeout') t.mock.timers.enable({apis: ['setTimeout']})
  const {parent, calls, clone} = await fixture(t, outcome)
  await mkdir(path.join(parent, 'Demo_1.2'))
  await assert.rejects(clone(), (error: Error) => {
   assert.ok(error instanceof GitHubImportError)
   assert.doesNotMatch(error.message, /private-diagnostic|orbit-import-test/)
   assert.match(error.message, {cancel: /cancelled/, timeout: /timed out/, failure: /private repositories/, missing: /Install Git/}[outcome])
   return true
  })
  assert.deepEqual(await readdir(parent), ['Demo_1.2'])
  if (outcome === 'cancel' || outcome === 'timeout') assert.deepEqual(calls[1].args, ['/pid', '12345', '/t', '/f'])
 })
}
