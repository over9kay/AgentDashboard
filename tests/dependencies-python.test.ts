import assert from 'node:assert/strict'
import {execFileSync} from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import {tmpdir} from 'node:os'
import test, {type TestContext} from 'node:test'
import {pythonPreparation} from '../engine/verification/dependencies-python.ts'

function fixture(t: TestContext, files: Record<string, string> = {}) {
 const base = fs.realpathSync(tmpdir())
 const cwd = fs.mkdtempSync(path.join(base, 'orbit-python-api-'))
 t.after(() => {
  assert.equal(fs.realpathSync(cwd), cwd)
  assert.equal(path.dirname(cwd), base)
  assert.match(path.basename(cwd), /^orbit-python-api-[A-Za-z0-9]+$/)
  fs.rmSync(cwd, {recursive: true, maxRetries: 5})
 })
 const git = (...args: string[]) =>
  execFileSync(
   'git',
   [
    '-c',
    'user.name=Fixture',
    '-c',
    'user.email=fixture@example.invalid',
    '-c',
    'core.hooksPath=' + path.join(cwd, 'none'),
    '-c',
    'commit.gpgSign=false',
    ...args
   ],
   {cwd, windowsHide: true, stdio: 'pipe'}
  )
   .toString()
   .trim()
 git('init', '--initial-branch=main')
 for (const [name, text] of Object.entries(files)) fs.writeFileSync(path.join(cwd, name), text)
 git('add', '--force', '.')
 git('commit', '--allow-empty', '-m', 'Synthetic manifests')
 const exe = path.join(base, 'MockPython', 'python.exe')
 const calls: string[][] = []
 const installs: string[] = []
 const control = new AbortController()
 let dir = '',
  requirements = ''
 const prepare = pythonPreparation(
  async () => exe,
  async (program, folder, args, env, signal, input) => {
   calls.push(args)
   assert.equal(program, exe)
   assert.equal(signal, control.signal)
   assert.equal(path.dirname(folder), base)
   assert.notEqual(folder, cwd)
   assert.equal(env.USERPROFILE, folder)
   assert.equal(env.TEMP, folder)
   assert.equal(env.PATH, path.dirname(exe))
   assert(!Object.keys(env).some(k => /token|secret|proxy|auth|pythonpath|password/i.test(k)))
   assert(args.includes('-I'))
   dir = folder
   if (input !== undefined) {
    assert.equal(input, files['pyproject.toml'])
    assert(args.includes('-S'))
    return JSON.stringify(['tomli>=2'])
   }
   if (!args.includes('download')) return ''
   requirements = fs.readFileSync(path.join(folder, 'packages.txt'), 'utf8')
   return ''
  }
 )
 const run = async (pytest = false) =>
  prepare(
   cwd,
   async (folder, cmd, signal) => {
    assert.equal(signal, control.signal)
    assert.equal(folder, dir)
    installs.push(cmd)
    return ''
   },
   control.signal,
   pytest
  )
 return {
  run,
  git,
  exe,
  cwd,
  calls,
  installs,
  control,
  get dir() {
   return dir
  },
  get requirements() {
   return requirements
  }
 }
}

test('reads only committed declarations and keeps wheel downloads and sandbox installs separate', async t => {
 const f = fixture(t, {
  'requirements.txt': '# fixture\nExample[web, ssl]>=1.2, <2 # pin\n',
  'requirements-test.txt': 'pytest==8.3.0',
  'requirements-dev.txt': 'demo~=3.0',
  'pyproject.toml': '[project]\ndependencies = ["tomli>=2"]'
 })
 fs.writeFileSync(path.join(f.cwd, 'requirements.txt'), '--index-url https://invalid.example')
 const result = await f.run(true)
 try {
  assert.deepEqual(f.requirements.split('\n').sort(), ['Example[web,ssl]>=1.2,<2', 'demo~=3.0', 'pytest==8.3.0', 'tomli>=2'])
  const args = f.calls.at(-1)
  assert(args)
  for (const option of ['download', '--isolated', '--only-binary=:all:', '--no-cache-dir', 'https://pypi.org/simple']) assert(args.includes(option))
  assert.equal(f.installs.length, 1)
  const cmd = f.installs[0]
  assert(cmd.includes(path.join(f.dir, 'runtime', 'python.exe')))
  assert.match(cmd, /install --no-index --only-binary=:all:/)
  assert(cmd.includes('--prefix packages --find-links wheels'))
  assert(!cmd.includes('Example'))
  assert(result.prefix.includes(path.join(f.dir, 'packages')))
  assert(result.prefix.endsWith('&& '))
 } finally {
  await result.cleanup()
 }
 assert(!fs.existsSync(f.dir))
})

test('no download for unittest without dependencies, pytest requested explicitly', async t => {
 const f = fixture(t)
 const first = await f.run()
 assert(!f.calls.some(args => args.includes('download')))
 assert.equal(f.installs.length, 0)
 await first.cleanup()
 const result = await f.run(true)
 try {
  assert.equal(f.requirements, 'pytest')
 } finally {
  await result.cleanup()
 }
})

test('rejects private sources, pip options, local files and shell syntax before invoking Python', async t => {
 const f = fixture(t)
 for (const line of [
  '-r extra.txt',
  '--index-url https://example.invalid',
  'foo @ https://example.invalid/pkg',
  'git+ssh://git@example.invalid/project',
  './local',
  'demo.whl',
  'demo; python_version < "3"',
  'demo && echo bad',
  'demo\n--pre'
 ]) {
  fs.writeFileSync(path.join(f.cwd, 'requirements.txt'), line)
  f.git('add', '--force', 'requirements.txt')
  f.git('commit', '-m', 'Invalid input')
  await assert.rejects(f.run(), /public package/)
 }
 assert.equal(f.calls.length, 0)
 assert.equal(f.installs.length, 0)
})

test('rejects a Git symlink regardless of the Windows checkout representation', async t => {
 const f = fixture(t, {'requirements.txt': 'demo'})
 const oid = f.git('rev-parse', 'HEAD:requirements.txt')
 f.git('update-index', '--cacheinfo', '120000,' + oid + ',requirements.txt')
 f.git('commit', '-m', 'Synthetic link')
 await assert.rejects(f.run(), /regular Python/)
 assert.equal(f.calls.length, 0)
})

test('rejects project interpreters, redacts subprocess failures and removes staging on failure', async t => {
 const f = fixture(t, {'requirements.txt': 'demo'})
 const outside = async () => f.exe
 const mock = async () => ''
 let stage = ''
 const fail = async (_exe: string, cwd: string, args: string[]) => {
  stage = cwd
  if (args.includes('download')) throw Error('private-detail')
  return ''
 }
 await assert.rejects(pythonPreparation(async () => path.join(f.cwd, 'python.exe'), mock)(f.cwd, mock, f.control.signal, false), /outside/)
 await assert.rejects(pythonPreparation(outside, fail)(f.cwd, mock, f.control.signal, false), /Cannot fetch/)
 assert(stage && !fs.existsSync(stage))
 await assert.rejects(
  pythonPreparation(outside, mock)(
   f.cwd,
   async folder => {
    stage = folder
    throw Error('private-detail')
   },
   f.control.signal,
   false
  ),
  /Offline Python setup failed/
 )
 assert(!fs.existsSync(stage))
 f.control.abort()
 await assert.rejects(f.run(), {name: 'AbortError'})
})

// Exercise pip's installed request and requirement classes, without making
// network calls. Fail before opening a socket even if pip changes internally.
const python312 = path.join(process.env.LOCALAPPDATA || '', 'Programs', 'Python', 'Python312', 'python.exe')
test('wheel downloader rejects redirects, credentials and direct transitive references', {
 skip: process.platform !== 'win32' || !fs.existsSync(python312)
}, async t => {
 const f = fixture(t)
 const prepared = await f.run(true)
 try {
  const args = f.calls.find(args => args.includes('download'))
  assert(args)
  const program = args[args.indexOf('-c') + 1]
  const before = String.raw`
import sys
from types import SimpleNamespace
def audit(event,args):
    if event.startswith("socket."):
        raise AssertionError("Unexpected socket")
sys.addaudithook(audit)
import pip._internal.cli.main as cli
from pip._internal.network.session import PipSession
def transport(self,request,**kwargs):
    assert kwargs["allow_redirects"] is False
    return SimpleNamespace(status_code=302 if "redirect" in request.url else 200)
PipSession.send=transport
def check(args):
    def denied(call):
        try:
            call()
        except ValueError:
            return
        raise AssertionError("Unexpected acceptance")
    def fetch(url):
        return PipSession.send(None,SimpleNamespace(url=url))
    for url in ["https://pypi.org/simple/example/", "https://files.pythonhosted.org/packages/example.whl"]:
        assert fetch(url).status_code==200
    for url in ["https://pypi.org/simple/redirect/", "https://pypi.org.invalid/simple/example/",
                "https://user@pypi.org/simple/example/", "file:///example", "http://127.0.0.1/simple/"]:
        denied(lambda:fetch(url))
    assert Requirement("example>=1").name=="example"
    for dep in ["example @ https://example.invalid/a.whl", "example @ file:///example.whl"]:
        denied(lambda:Requirement(dep))
    return 0
cli.main=check
`
  execFileSync(python312, ['-I', '-B', '-c', before + program], {cwd: f.dir, windowsHide: true, timeout: 15000})
 } finally {
  await prepared.cleanup()
 }
})
