import assert from 'node:assert/strict'
import {execFileSync} from 'node:child_process'
import {randomUUID} from 'node:crypto'
import fs from 'node:fs'
import {tmpdir} from 'node:os'
import path from 'node:path'
import {after, test} from 'node:test'
import {setTimeout as delay} from 'node:timers/promises'
import {
 advanceTo,
 assertBuilderUnchanged,
 diff,
 discard,
 inCandidate,
 inScratch,
 observeRun,
 reviewPatch,
 github,
 integrate,
 prepare,
 rollback,
 runCheck,
 settle,
 stageCandidate,
 targetState,
 testSnapshot,
 type IntegrationOptions
} from '../engine/git/git2.ts'

// One disposable parent includes all worktrees, outside TEMP on Windows so that
// the sandbox check can also exercise denial of writes to sibling directories.
const parent = fs.realpathSync(process.env.LOCALAPPDATA || tmpdir())
const base = fs.mkdtempSync(path.join(parent, 'orbit-git2-'))
const previous = process.env.ORBIT_WORKTREES
process.env.ORBIT_WORKTREES = path.join(base, 'worktrees')
after(() => {
 if (previous === undefined) delete process.env.ORBIT_WORKTREES
 else process.env.ORBIT_WORKTREES = previous
 const actual = fs.realpathSync(base)
 assert.equal(actual, base)
 assert.equal(path.dirname(actual), parent)
 assert.match(path.basename(actual), /^orbit-git2-[a-zA-Z0-9]+$/)
 fs.rmSync(actual, {recursive: true, maxRetries: 5})
})

const direct: IntegrationOptions = {mode: 'direct', check: '', log() {}}
const manual: IntegrationOptions = {...direct, mode: 'manual'}
const approve = {...manual, approve: true}
const verified: IntegrationOptions = {...direct, mode: 'verified', check: 'echo OK', review: async () => {}}
const windowsOnly = {skip: process.platform !== 'win32'}
const fresh = (): any => ({id: randomUUID()})
function git(cwd: string, ...args: string[]) {
 return execFileSync('git', args, {cwd, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'], encoding: 'utf8'}).trim()
}
const write = (dir: string, file: string, content: string) => fs.writeFileSync(path.join(dir, file), content + '\n')
const read = (dir: string, file: string) => fs.readFileSync(path.join(dir, file), 'utf8').trim()

function fixture() {
 const root = fs.mkdtempSync(path.join(base, 'repository-'))
 git(root, 'init', '--initial-branch=main')
 git(root, 'config', 'user.name', 'Orbit fixture')
 git(root, 'config', 'user.email', 'fixture@example.invalid')
 git(root, 'config', 'commit.gpgSign', 'false')
 git(root, 'config', 'core.hooksPath', path.join(base, 'no-hooks'))
 for (const name of ['alpha', 'beta']) write(root, name, 'initial')
 write(root, '.gitignore', 'cache/')
 git(root, 'add', '.')
 git(root, 'commit', '-m', 'Initial fixture')
 const head = () => git(root, 'rev-parse', 'HEAD')
 const start = async (name = 'alpha', value = 'changed') => {
  const r = fresh()
  const cwd = await prepare(root, r)
  write(cwd, name, value)
  return r
 }
 return {root, head, start}
}

test('worktrees of one repository are made one after another', async () => {
 const {root, start} = fixture()
 const hooks = fs.mkdtempSync(path.join(base, 'hooks-'))
 // Git runs this hook while it makes a worktree. A second one at the same moment finds the folder taken.
 const hook = '#!/bin/sh\nmkdir "$0.busy" || echo overlap >> "$0.log"\nsleep 0.3\nrmdir "$0.busy"\ntouch "$0.ran"\n'
 fs.writeFileSync(path.join(hooks, 'post-checkout'), hook, {mode: 0o755})
 git(root, 'config', 'core.hooksPath', hooks)
 await Promise.all([start(), start(), start('beta')])
 assert.deepEqual(fs.readdirSync(hooks).sort(), ['post-checkout', 'post-checkout.ran'])
})

test('Claude review receives a complete candidate diff or stops before approval', async () => {
 const {root} = fixture()
 function commit(value: string) {
  write(root, 'alpha', value)
  git(root, 'add', 'alpha')
  git(root, 'commit', '-m', 'Candidate')
 }
 commit('review me')
 assert.match(await reviewPatch(root), /\+review me/)
 git(root, 'commit', '--allow-empty', '-m', 'No diff')
 await assert.rejects(reviewPatch(root), /complete text patch/)
 commit('x'.repeat(185000))
 await assert.rejects(reviewPatch(root), /complete text patch/)
 commit('a\0b')
 await assert.rejects(reviewPatch(root), /complete text patch/)
 // A project can ask Git not to mention a repository inside it. A change of it has to show all the same.
 write(root, '.gitmodules', '[submodule "lib"]\n\tpath = lib\n\turl = https://example.invalid/lib.git\n\tignore = all\n')
 git(root, 'add', '.gitmodules')
 commit('one')
 git(root, 'update-index', '--add', '--cacheinfo', '160000,' + git(root, 'rev-parse', 'HEAD') + ',lib')
 commit('two')
 await assert.rejects(reviewPatch(root), /complete text patch/)
})

test('a scoped builder cannot merge an unrelated file even in direct mode', async () => {
 const {root, head, start} = fixture()
 const initial = head(),
  r = await start()
 r.allowedScope = 'alpha'
 write(r.dir, 'alphabet', 'unexpected')
 await assert.rejects(integrate(root, r, direct), /Outside the allowed profile scope/)
 assert.equal(head(), initial)
 assert.equal(read(r.dir, 'alphabet'), 'unexpected')
 r.allowedScope = 'alpha,alphabet'
 assert.equal(await integrate(root, r, direct), 'merged')
})

test('live patch includes staged and untracked files without touching the index, then remains available after cleanup', async () => {
 const {root, head, start} = fixture()
 const r = await start()
 git(r.dir, 'add', 'alpha')
 write(r.dir, 'new file.txt', 'extra')
 const index = git(r.dir, 'write-tree')
 const patch = await diff(root, r)
 assert.match(patch, /\+changed/)
 assert.match(patch, /\+extra/)
 assert.equal(git(r.dir, 'write-tree'), index)
 assert.equal(await integrate(root, r, direct), 'merged')
 assert.equal(head(), r.merge)
 assert.equal(r.cleaned, true)
 assert.equal(fs.existsSync(r.dir), false)
 assert.match(await diff(root, r), /\+extra/)
 assert.equal(await integrate(root, r, direct), 'merged')
 const empty = fresh()
 await prepare(root, empty)
 assert.equal(await integrate(root, empty, manual), 'unchanged')
 assert.equal(empty.cleaned, true)
 assert.equal(head(), r.merge)
})

test('parallel builders combine in order, conflicting work is preserved and can be retried', async () => {
 const {root, head, start} = fixture()
 const [a, b, c] = await Promise.all([start(), start('beta', 'second'), start('alpha', 'third')])
 assert.equal(a.base, b.base)
 assert.equal(await integrate(root, a, direct), 'merged')
 assert.equal(await integrate(root, b, direct), 'merged')
 assert.equal(git(root, 'rev-parse', 'HEAD^1'), a.merge)
 assert.equal(git(root, 'rev-parse', 'HEAD^2'), b.commit)
 await assert.rejects(integrate(root, c, direct), /CONFLICT/)
 assert.deepEqual(c.conflicts, ['alpha'])
 assert.equal(head(), b.merge)
 assert.equal(git(root, 'status', '--porcelain'), '')
 assert.equal(read(c.dir, 'alpha'), 'third')
 assert.match(await diff(root, c), /\+third/)
 write(c.dir, 'alpha', 'changed')
 write(c.dir, 'extra', 'resolution')
 assert.equal(await integrate(root, c, direct), 'merged')
 assert.equal(read(root, 'beta'), 'second')
 assert.equal(read(root, 'extra'), 'resolution')
})

// Runs work while a merge is half written. Git runs the filter before it writes beta, so for a second the project folder holds
// the new alpha and the old beta.
async function duringMerge<T>(root: string, value: string, land: () => Promise<unknown>, work: () => Promise<T>): Promise<T> {
 const now = () => {
  try {
   return read(root, 'alpha')
  } catch {
   // Git replaces a file by removing it first.
   return ''
  }
 }
 fs.writeFileSync(path.join(root, '.git', 'info', 'attributes'), 'beta filter=slow\n')
 git(root, 'config', 'filter.slow.smudge', 'sleep 1 && cat')
 let done = false
 const merged = land().finally(() => {
  done = true
 })
 while (!done && now() !== value) await delay(10)
 const [result] = await Promise.all([work(), merged])
 git(root, 'config', '--unset', 'filter.slow.smudge')
 return result
}

test('a builder that starts while a merge is written into the project waits for that merge', async () => {
 const {root, head, start} = fixture()
 const ways: [string, (r: any) => Promise<unknown>][] = [
  ['single merge', r => integrate(root, r, direct)],
  [
   'batch',
   async r => {
    const staged = await stageCandidate(root, r)
    assert.ok(staged.status === 'staged')
    return advanceTo(root, {branch: 'main', base: staged.base, tip: staged.candidate})
   }
  ]
 ]
 for (const [name, land] of ways) {
  const r = await start('alpha', name)
  write(r.dir, 'beta', name)
  const next = fresh()
  const dir = await duringMerge(
   root,
   name,
   () => land(r),
   () => prepare(root, next)
  )
  assert.equal(next.base, head(), name)
  assert.equal(read(dir, 'beta'), name)
 }
})

test('a revert that starts while a merge is written into the project waits for that merge', async () => {
 const {root, head, start} = fixture()
 const old = await start('gamma', 'added')
 await integrate(root, old, direct)
 const r = await start('alpha', 'later')
 write(r.dir, 'beta', 'later')
 const undo = fresh()
 await duringMerge(
  root,
  'later',
  () => integrate(root, r, direct),
  () => rollback(root, old, undo)
 )
 assert.equal(undo.base, head())
 assert.equal(read(undo.dir, 'beta'), 'later')
 assert.equal(fs.existsSync(path.join(undo.dir, 'gamma')), false)
})

test('manual approval binds exact changes and current target, rollback retains later work', async () => {
 const {root, head, start} = fixture()
 const r = await start()
 assert.equal(await integrate(root, r, manual), 'pending')
 const first = r.candidate
 assert.equal(head(), r.base)
 write(r.dir, 'alpha', 'updated')
 git(r.dir, 'add', 'alpha')
 assert.equal(await integrate(root, r, approve), 'pending')
 assert.notEqual(r.candidate, first)
 assert.match(await diff(root, r), /\+updated/)
 const parallel = await start('beta', 'parallel')
 await integrate(root, parallel, direct)
 assert.equal(await integrate(root, r, approve), 'pending')
 assert.equal(r.candidateBase, parallel.merge)
 assert.doesNotMatch(await diff(root, r), /\+parallel/)
 const expected = r.candidate
 assert.equal(await integrate(root, r, approve), 'merged')
 assert.equal(head(), expected)
 const later = await start('beta', 'keep')
 await integrate(root, later, direct)
 const undo = fresh()
 await rollback(root, r, undo)
 assert.equal(head(), later.merge)
 assert.equal(read(root, 'alpha'), 'updated')
 assert.equal(await integrate(root, undo, manual), 'pending')
 assert.match(await diff(root, undo), /\-updated/)
 assert.equal(await integrate(root, undo, approve), 'merged')
 assert.equal(read(root, 'alpha'), 'initial')
 assert.equal(read(root, 'beta'), 'keep')
 assert.equal(git(root, 'rev-parse', 'HEAD^1'), later.merge)
})

test('duplicate changes require no empty merge or approval', async () => {
 const {root, head, start} = fixture()
 const [a, b] = await Promise.all([start(), start()])
 await integrate(root, a, direct)
 assert.equal(await integrate(root, b, manual), 'unchanged')
 assert.equal(head(), a.merge)
 assert.equal(git(root, 'rev-list', '--count', '--merges', 'HEAD'), '1')
})

test('manual checks run only after approval and a failing check leaves the target unchanged', windowsOnly, async () => {
 const {root, head, start} = fixture()
 const r = await start()
 const check = 'echo check-denied & exit /b 1'
 assert.equal(await integrate(root, r, {...manual, check}), 'pending')
 assert.equal(r.checkStatus, undefined)
 await assert.rejects(integrate(root, r, {...approve, check}), /check-denied/)
 assert.equal(head(), r.base)
 assert.equal(r.checkStatus, 'failed')
 assert.equal(await integrate(root, r, {...approve, check: 'echo passed'}), 'merged')
 assert.equal(r.checkStatus, 'passed')
})

test('with checkFirst a manual change is checked before it waits for the owner', async () => {
 const {root, head, start} = fixture()
 const target = head(),
  r = await start()
 const checked = {...manual, check: 'npm test', checkFirst: true}
 const failing = async () => {
  throw Error('2 tests failed')
 }
 await assert.rejects(integrate(root, r, {...checked, executeCheck: failing}), /2 tests failed/)
 assert.equal(r.pending, undefined)
 const seen: string[] = []
 const passing = async (cwd: string) => String(seen.push(read(cwd, 'alpha')))
 assert.equal(await integrate(root, r, {...checked, executeCheck: passing}), 'pending')
 assert.deepEqual([seen, r.pending, head()], [['changed'], r.candidate, target])
 // Without a configured check there is nothing to wait for.
 const free = await start('beta')
 assert.equal(await integrate(root, free, {...manual, checkFirst: true, executeCheck: failing}), 'pending')
 // Without checkFirst the check runs only after the approval.
 assert.equal(await integrate(root, free, {...checked, checkFirst: false, executeCheck: failing}), 'pending')
})

test('work that nobody needs loses its folder and keeps its branch, and changes that were never saved keep both', async () => {
 const {root, start} = fixture()
 const saved = await start()
 await integrate(root, saved, manual)
 await discard(root, saved)
 assert.deepEqual([saved.cleaned, fs.existsSync(saved.dir), saved.warning], [true, false, undefined])
 assert.equal(git(root, 'show', saved.branch + ':alpha'), 'changed')
 // Asking again changes nothing.
 await discard(root, saved)
 assert.equal(saved.warning, undefined)
 const unsaved = await start('beta')
 await discard(root, unsaved)
 assert.deepEqual([unsaved.cleaned, read(unsaved.dir, 'beta')], [undefined, 'changed'])
 assert.match(unsaved.warning, /^Worktree retained at /)
 // Merged work is cleaned up by its merge, and a run that never got a folder has none to remove.
 for (const run of [{merge: 'a'.repeat(40), dir: unsaved.dir}, {id: 'early'}]) {
  const before = {...run}
  await discard(root, run)
  assert.deepEqual(run, before)
 }
})

test('verified mode blocks missing checks, failed checks and rejected reviews, then merges the exact combined commit', windowsOnly, async () => {
 const {root, head, start} = fixture()
 const [a, b] = await Promise.all([start(), start('beta', 'parallel')])
 await integrate(root, b, direct)
 await assert.rejects(integrate(root, a, {...verified, check: ''}), /requires/)
 await assert.rejects(integrate(root, a, {...verified, review: undefined}), /requires/)
 let reviews = 0
 const blocked = async () => {
  reviews++
  throw Error('review blocked')
 }
 await assert.rejects(integrate(root, a, {...verified, review: blocked, check: 'echo Check failed & exit /b 9'}), /Check failed/)
 assert.equal(a.checkStatus, 'failed')
 assert.match(a.checkOutput, /Check failed/)
 assert.equal(reviews, 0)
 assert.equal(head(), b.merge)
 await assert.rejects(integrate(root, a, {...verified, review: blocked}), /review blocked/)
 assert.equal(reviews, 1)
 assert.equal(a.reviewStatus, 'failed')
 assert.equal(head(), b.merge)
 let reviewed = ''
 let candidateDir = ''
 const result = await integrate(root, a, {
  ...verified,
  check: 'type alpha & type beta',
  onCandidate(cwd) {
   candidateDir = cwd
  },
  async review(cwd) {
   assert.equal(cwd, candidateDir)
   assert.notEqual(cwd, a.dir)
   assert.notEqual(cwd, root)
   reviewed = git(cwd, 'rev-parse', 'HEAD')
   assert.equal(read(cwd, 'alpha'), 'changed')
   assert.equal(read(cwd, 'beta'), 'parallel')
   assert.equal(head(), b.merge)
  }
 })
 assert.equal(result, 'merged')
 assert.match(a.checkOutput, /changed[\s\S]+parallel/)
 assert.equal(a.checkStatus, 'passed')
 assert.equal(a.reviewStatus, 'passed')
 assert.equal(head(), reviewed)
 assert.equal(fs.existsSync(candidateDir), false)
})

test('target and candidate changes during verification cannot slip through', windowsOnly, async () => {
 const {root, head, start} = fixture()
 const r = await start()
 await assert.rejects(integrate(root, r, {...verified, check: 'echo wrong>alpha'}), /candidate worktree changed/)
 assert.equal(head(), r.base)
 assert.match(r.warning, /Candidate retained/)
 await assert.rejects(
  integrate(root, r, {
   ...verified,
   async review() {
    write(root, 'beta', 'new target')
    git(root, 'commit', '-am', 'Target advanced independently')
   }
  }),
  /Target moved/
 )
 assert.equal(read(root, 'alpha'), 'initial')
 assert.equal(read(root, 'beta'), 'new target')
 assert.equal(fs.existsSync(r.dir), true)
})

test('sandbox permits workspace files, denies sibling changes and stops a running command', windowsOnly, async () => {
 const {root} = fixture()
 await assert.rejects(runCheck(root, 'echo allowed>inside.txt & echo denied>..\\outside.txt'))
 assert.equal(read(root, 'inside.txt'), 'allowed')
 assert.equal(fs.existsSync(path.join(base, 'outside.txt')), false)
 const controller = new AbortController()
 const pending = runCheck(root, 'for /l %i in (1,1,100000000) do @rem wait', controller.signal)
 const timer = setTimeout(() => controller.abort(), 350)
 try {
  await assert.rejects(pending, /cancelled/)
 } finally {
  clearTimeout(timer)
 }
})

// Codex keeps one register of sandbox folders. Starts at the same moment used to cost some of them their write access.
test('sandboxed commands that begin together in new folders can all write there', windowsOnly, async () => {
 const folders = [1, 2, 3].map(() => fs.mkdtempSync(path.join(base, 'together-')))
 await Promise.all(folders.map(cwd => runCheck(cwd, 'echo allowed>inside.txt')))
 for (const cwd of folders) assert.equal(read(cwd, 'inside.txt'), 'allowed')
})

// A page server that is started through a shell loses its parent and used to stay, so the next tests looked at old pages.
test('a sandboxed command takes everything it started with it', windowsOnly, async () => {
 const cwd = fs.mkdtempSync(path.join(base, 'leftover-'))
 write(
  cwd,
  'serve.mjs',
  "import http from 'node:http'\nconst s = http.createServer((_, r) => r.end('old page'))\ns.listen(0, '127.0.0.1', () => console.log(s.address().port))"
 )
 write(
  cwd,
  'suite.mjs',
  `import {spawn} from 'node:child_process'
import {once} from 'node:events'
const server = spawn('node serve.mjs', {shell: true})
const [port] = await once(server.stdout, 'data')
server.kill()
console.log('old page on ' + port)
process.exit(0)`
 )
 const output = await runCheck(cwd, 'node suite.mjs')
 const port = /old page on (\d+)/.exec(output)?.[1]
 assert(port, output)
 // Asked from outside, because Windows can keep the account of the sandbox away from 127.0.0.1.
 await assert.rejects(fetch('http://127.0.0.1:' + port, {signal: AbortSignal.timeout(3000)}), /fetch failed/)
})

// Codex opens the internet to its sandbox when the settings of this PC say so. The address is reserved for examples and never answers.
const ask = `import net from 'node:net'
const socket = net.connect({host: '192.0.2.1', port: 80, timeout: 3000})
const tell = answer => { console.log('answer ' + answer); process.exit(0) }
socket.once('connect', () => tell('connected')).once('timeout', () => tell('timeout')).once('error', e => tell(e.code))`

test('an offline command cannot reach the internet, whatever the Codex settings of this PC say', windowsOnly, async () => {
 const cwd = fs.mkdtempSync(path.join(base, 'offline-'))
 write(cwd, 'ask.mjs', ask)
 assert.match(await runCheck(cwd, 'node ask.mjs', undefined, 1, {offline: true}), /^answer EACCES\r?$/m)
})

test('the check of a candidate cannot reach the internet either', windowsOnly, async () => {
 const {root, start} = fixture()
 const r = await start('ask.mjs', ask)
 assert.equal(await integrate(root, r, {...verified, check: 'node ask.mjs'}), 'merged')
 assert.match(r.checkOutput, /^answer EACCES\r?$/m)
})

test('a sandboxed command keeps its quotes and its exit code', windowsOnly, async () => {
 const cwd = fs.mkdtempSync(path.join(base, 'quotes-'))
 assert.match(await runCheck(cwd, 'set "GREETING=two words" && set GREETING'), /^GREETING=two words\r?$/m)
 await assert.rejects(runCheck(cwd, 'exit 7'), /failed \(7\)/)
})

test('guardrails reject dirty roots, wrong branches, whitespace errors and cancelled approvals', async () => {
 const {root, head, start} = fixture()
 const r = await start('alpha', 'bad   ')
 await assert.rejects(integrate(root, r, direct), /whitespace/)
 write(r.dir, 'alpha', 'fixed')
 write(root, 'beta', 'dirty')
 await assert.rejects(prepare(root, fresh()), /stash/)
 await assert.rejects(integrate(root, r, direct), /stash/)
 write(root, 'beta', 'initial')
 git(root, 'switch', '-c', 'other')
 await assert.rejects(integrate(root, r, direct), /branch changed/)
 git(root, 'switch', 'main')
 assert.equal(await integrate(root, r, manual), 'pending')
 await assert.rejects(integrate(root, r, {...approve, signal: AbortSignal.abort()}), /abort/i)
 assert.equal(head(), r.base)
 assert.equal(read(root, 'alpha'), 'initial')
})

test('snapshot tests report the original failure and never hide a retained worktree', async () => {
 const {root, head} = fixture()
 const signal = new AbortController().signal
 let cwd = ''
 // A locked worktree stays clean on the same commit, but Git refuses to remove it.
 const lock = (dir: string) => {
  cwd = dir
  git(root, 'worktree', 'lock', dir)
 }
 const unlock = () => {
  assert.equal(fs.existsSync(cwd), true)
  git(root, 'worktree', 'unlock', cwd)
  git(root, 'worktree', 'remove', cwd)
 }
 assert.equal(
  await testSnapshot(root, signal, async dir => {
   cwd = dir
  }),
  head()
 )
 assert.equal(fs.existsSync(cwd), false)
 await assert.rejects(
  testSnapshot(root, signal, async dir => {
   cwd = dir
   throw Error('suite failed')
  }),
  /^Error: suite failed$/
 )
 assert.equal(fs.existsSync(cwd), false)
 await assert.rejects(
  testSnapshot(root, signal, async dir => {
   lock(dir)
  }),
  /Inspect retained verification worktree/
 )
 unlock()
 await assert.rejects(
  testSnapshot(root, signal, async dir => {
   lock(dir)
   throw Error('suite failed')
  }),
  (e: any) => {
   assert.equal(e.message, 'suite failed')
   assert.match(e.cause?.message, /Inspect retained verification worktree/)
   return true
  }
 )
 unlock()
 assert.equal(git(root, 'status', '--porcelain'), '')
})

const ignore = () => {}
const commitOnTarget = (root: string, file: string, value: string) => {
 write(root, file, value)
 git(root, 'add', file)
 git(root, 'commit', '-m', 'Target advanced independently')
 return git(root, 'rev-parse', 'HEAD')
}

test('stacked candidates combine disjoint builders and the target moves only in advanceTo', async () => {
 const {root, head, start} = fixture()
 const initial = head()
 const [a, b] = await Promise.all([start(), start('beta', 'second')])
 const first = await stageCandidate(root, a)
 assert.ok(first.status === 'staged')
 assert.equal(first.base, initial)
 assert.equal(first.branch, 'main')
 assert.deepEqual(first.files, ['alpha'])
 const second = await stageCandidate(root, b, first.candidate)
 assert.ok(second.status === 'staged')
 assert.equal(second.base, first.candidate)
 assert.deepEqual(second.files, ['beta'])
 assert.equal(git(root, 'rev-parse', first.candidate + '^1'), initial)
 assert.equal(git(root, 'rev-parse', first.candidate + '^2'), a.commit)
 assert.equal(git(root, 'rev-parse', second.candidate + '^1'), first.candidate)
 assert.equal(git(root, 'rev-parse', second.candidate + '^2'), b.commit)
 assert.equal(head(), initial)
 const warnings: string[] = []
 const seen = await inCandidate(
  root,
  second.candidate,
  undefined,
  async cwd => {
   assert.notEqual(cwd, root)
   const combined = await reviewPatch(cwd, initial)
   const last = await reviewPatch(cwd)
   await assert.rejects(reviewPatch(cwd, 'HEAD~2'), /Invalid Git commit/)
   return {alpha: read(cwd, 'alpha'), beta: read(cwd, 'beta'), target: head(), combined, last}
  },
  message => warnings.push(message)
 )
 assert.equal(seen.alpha, 'changed')
 assert.equal(seen.beta, 'second')
 assert.equal(seen.target, initial)
 assert.match(seen.combined, /\+changed[\s\S]+\+second/)
 assert.match(seen.last, /\+second/)
 assert.doesNotMatch(seen.last, /\+changed/)
 assert.deepEqual(warnings, [])
 assert.equal(head(), initial)
 assert.equal(read(root, 'alpha'), 'initial')
 assert.equal(await advanceTo(root, {branch: 'main', base: initial, tip: second.candidate}), second.candidate)
 assert.equal(head(), second.candidate)
 assert.equal(read(root, 'alpha'), 'changed')
 assert.equal(read(root, 'beta'), 'second')
 await settle(root, a, first.candidate)
 await settle(root, b, second.candidate)
 assert.equal(a.merge, first.candidate)
 assert.equal(b.merge, second.candidate)
 for (const r of [a, b]) {
  assert.equal(r.cleaned, true)
  assert.equal(r.warning, undefined)
  assert.equal(fs.existsSync(r.dir), false)
  assert.equal(git(root, 'branch', '--list', r.branch), '')
 }
 assert.equal(git(root, 'status', '--porcelain'), '')
})

test('advanceTo refuses a cancelled advance, an unrelated tip, a dirty target and a moved target', async () => {
 const {root, head, start} = fixture()
 const initial = head()
 const r = await start()
 const staged = await stageCandidate(root, r)
 assert.ok(staged.status === 'staged')
 const plan = {branch: 'main', base: initial, tip: staged.candidate}
 const orphan = git(root, 'commit-tree', 'HEAD^{tree}', '-m', 'Unrelated history')
 await assert.rejects(advanceTo(root, {...plan, tip: orphan}), /does not descend from the target base/)
 await assert.rejects(advanceTo(root, {...plan, tip: 'HEAD'}), /Invalid Git commit/)
 await assert.rejects(advanceTo(root, plan, undefined, AbortSignal.abort()), /abort/i)
 assert.equal(head(), initial)
 write(root, 'beta', 'dirty')
 await assert.rejects(advanceTo(root, plan), /stash/)
 write(root, 'beta', 'initial')
 assert.equal(head(), initial)
 await assertBuilderUnchanged(root, r)
 // Restore the exact checked-out bytes. Git may have converted line endings on
 // checkout, and status treats a changed file size as a change without comparing content.
 const checkedOut = fs.readFileSync(path.join(r.dir, 'beta'))
 write(r.dir, 'beta', 'late edit')
 await assert.rejects(assertBuilderUnchanged(root, r), /Builder changed during verification/)
 fs.writeFileSync(path.join(r.dir, 'beta'), checkedOut)
 await assertBuilderUnchanged(root, r)
 const moved = commitOnTarget(root, 'beta', 'moved')
 let checked = false
 await assert.rejects(
  advanceTo(root, plan, async () => {
   checked = true
  }),
  (e: any) => {
   assert.equal(e.code, 'BASE_MOVED')
   assert.equal(e.message, 'Target moved during verification. Retry with a fresh candidate.')
   return true
  }
 )
 assert.equal(checked, true)
 assert.equal(head(), moved)
 assert.equal(read(root, 'alpha'), 'initial')
 assert.equal(read(root, 'beta'), 'moved')
 assert.equal(fs.existsSync(r.dir), true)
})

test('a conflicting stacked builder records its paths and leaves the earlier candidate usable', async () => {
 const {root, head, start} = fixture()
 const initial = head()
 const [a, c] = await Promise.all([start(), start('alpha', 'third')])
 const first = await stageCandidate(root, a)
 assert.ok(first.status === 'staged')
 await assert.rejects(stageCandidate(root, c, first.candidate), /CONFLICT/)
 assert.deepEqual(c.conflicts, ['alpha'])
 assert.equal(c.candidate, undefined)
 assert.equal(read(c.dir, 'alpha'), 'third')
 assert.equal(head(), initial)
 assert.equal(await inCandidate(root, first.candidate, undefined, async cwd => read(cwd, 'alpha'), ignore), 'changed')
 assert.equal(await advanceTo(root, {branch: 'main', base: initial, tip: first.candidate}), first.candidate)
 await settle(root, a, first.candidate)
 assert.equal(read(root, 'alpha'), 'changed')
 assert.equal(fs.existsSync(c.dir), true)
})

test('stageCandidate stacks only on a commit that descends from the current target tip', async () => {
 const {root, start} = fixture()
 const [a, b] = await Promise.all([start(), start('beta', 'second')])
 const first = await stageCandidate(root, a)
 assert.ok(first.status === 'staged')
 const orphan = git(root, 'commit-tree', 'HEAD^{tree}', '-m', 'Unrelated history')
 await assert.rejects(stageCandidate(root, b, orphan), /does not descend from the target tip/)
 await assert.rejects(stageCandidate(root, b, 'HEAD'), /Invalid Git commit/)
 commitOnTarget(root, 'extra', 'target')
 await assert.rejects(stageCandidate(root, b, first.candidate), /does not descend from the target tip/)
 assert.equal(b.candidate, undefined)
 const restaged = await stageCandidate(root, b)
 assert.ok(restaged.status === 'staged')
 assert.equal(git(root, 'rev-parse', restaged.candidate + '^1'), git(root, 'rev-parse', 'HEAD'))
 const empty = await start('alpha', 'initial')
 assert.deepEqual(await stageCandidate(root, empty), {status: 'unchanged'})
 assert.equal(empty.cleaned, true)
})

// The run keeps everything needed to stage it again and offers no candidate.
function assertKept(root: string, r: any) {
 assert.equal(r.cleaned, undefined)
 assert.equal(r.warning, undefined)
 assert.equal(r.conflicts, undefined)
 assert.equal(r.files, 'alpha')
 assert.equal(read(r.dir, 'alpha'), 'changed')
 assert.equal(git(root, 'rev-parse', 'refs/heads/' + r.branch), r.commit)
 assert.equal(git(root, 'rev-parse', r.commit + '^1'), r.base)
 for (const key of ['candidate', 'candidateBase', 'pending']) assert.equal(key in r, false, key)
}

test('a change that only an unlanded candidate contains is covered and ends unchanged once that candidate landed', async () => {
 const {root, head, start} = fixture()
 const initial = head()
 const [a, b, c, d, other] = await Promise.all([start(), start(), start(), start(), start('beta', 'second')])
 const first = await stageCandidate(root, a)
 assert.ok(first.status === 'staged')
 assert.deepEqual(await stageCandidate(root, b, first.candidate), {status: 'covered'})
 assertKept(root, b)
 assert.equal(head(), initial)
 // The builder commit exists now, so deciding again leaves every ref as it is.
 const refs = git(root, 'for-each-ref')
 assert.deepEqual(await stageCandidate(root, b, first.candidate), {status: 'covered'})
 assertKept(root, b)
 assert.equal(git(root, 'for-each-ref'), refs)
 await advanceTo(root, {branch: 'main', base: initial, tip: first.candidate})
 assert.deepEqual(await stageCandidate(root, b), {status: 'unchanged'})
 // The target contains the change now, whether it is the stacking base itself or below another candidate.
 assert.deepEqual(await stageCandidate(root, c, head()), {status: 'unchanged'})
 const stacked = await stageCandidate(root, other)
 assert.ok(stacked.status === 'staged')
 assert.deepEqual(await stageCandidate(root, d, stacked.candidate), {status: 'unchanged'})
 for (const r of [b, c, d]) {
  assert.equal(r.cleaned, true)
  assert.equal(r.candidate, undefined)
  assert.equal(fs.existsSync(r.dir), false)
 }
 assert.equal(head(), first.candidate)
})

test('a covered change gets its own candidate on the tip when the candidate ahead is dropped', async () => {
 const {root, head, start} = fixture()
 const initial = head()
 const [a, b] = await Promise.all([start(), start()])
 const first = await stageCandidate(root, a)
 assert.ok(first.status === 'staged')
 // Candidate fields of an earlier attempt must not survive.
 const earlier = await stageCandidate(root, b)
 assert.ok(earlier.status === 'staged')
 b.pending = b.candidate
 assert.deepEqual(await stageCandidate(root, b, first.candidate), {status: 'covered'})
 assertKept(root, b)
 const own = await stageCandidate(root, b)
 assert.ok(own.status === 'staged')
 assert.equal(own.base, initial)
 assert.deepEqual(own.files, ['alpha'])
 assert.equal(git(root, 'rev-parse', own.candidate + '^1'), initial)
 assert.equal(git(root, 'rev-parse', own.candidate + '^2'), b.commit)
 assert.equal(head(), initial)
 assert.equal(fs.existsSync(b.dir), true)
})

test('a change contained in the candidate ahead that conflicts with the target is covered, not a conflict', async () => {
 const {root, start} = fixture()
 const b = await start()
 commitOnTarget(root, 'alpha', 'moved')
 const a = await start()
 const first = await stageCandidate(root, a)
 assert.ok(first.status === 'staged')
 assert.deepEqual(await stageCandidate(root, b, first.candidate), {status: 'covered'})
 assertKept(root, b)
 await assert.rejects(stageCandidate(root, b), /CONFLICT/)
 assert.deepEqual(b.conflicts, ['alpha'])
 assert.equal(fs.existsSync(b.dir), true)
})

test('inCandidate retains a modified worktree, keeps callback errors and serializes add and remove', async () => {
 const {root, head} = fixture()
 const commit = head()
 const warnings: string[] = []
 const warn = (message: string) => {
  warnings.push(message)
 }
 let cwd = ''
 await assert.rejects(
  inCandidate(
   root,
   commit,
   undefined,
   async dir => {
    cwd = dir
    write(dir, 'alpha', 'edited')
   },
   warn
  ),
  /The candidate worktree changed during verification/
 )
 assert.equal(fs.existsSync(cwd), true)
 assert.equal(read(cwd, 'alpha'), 'edited')
 assert.equal(warnings.length, 1)
 assert.match(warnings[0], /^Candidate retained at /)
 assert.ok(warnings[0].includes(cwd))
 assert.equal(head(), commit)
 await assert.rejects(
  inCandidate(
   root,
   commit,
   undefined,
   async dir => {
    cwd = dir
    throw Error('callback failed')
   },
   warn
  ),
  /^Error: callback failed$/
 )
 assert.equal(fs.existsSync(cwd), false)
 assert.equal(warnings.length, 1)
 const count = () =>
  git(root, 'worktree', 'list', '--porcelain')
   .split(/\r?\n/)
   .filter(line => line.startsWith('worktree ')).length
 const changes: number[] = []
 const serialize = async (work: () => Promise<unknown>) => {
  const before = count()
  const value = await work()
  changes.push(count() - before)
  return value
 }
 await assert.rejects(
  inCandidate(root, commit, AbortSignal.abort(), async () => 'never', warn, serialize),
  /abort/i
 )
 assert.deepEqual(changes, [])
 assert.equal(await inCandidate(root, commit, undefined, async dir => read(dir, 'beta'), warn, serialize), 'initial')
 assert.deepEqual(changes, [1, -1])
 assert.equal(warnings.length, 1)
})

test('inScratch opens a commit that may be changed freely and leaves nothing behind', async () => {
 const {root, head} = fixture()
 const commit = head()
 const warn = (message: string) => assert.fail(message)
 const worktrees = () => git(root, 'worktree', 'list').split('\n').length
 const {signal} = new AbortController()
 let cwd = ''
 const steps: number[] = []
 const serialize = async (work: () => Promise<unknown>) => {
  const before = worktrees()
  const value = await work()
  steps.push(worktrees() - before)
  return value
 }
 const use = async (dir: string) => {
  cwd = dir
  write(dir, 'alpha', 'edited')
  write(dir, 'built', 'new')
  assert.notEqual(git(dir, 'status', '--porcelain'), '')
  return read(dir, 'beta')
 }
 assert.equal(await inScratch(root, commit, signal, use, warn, serialize), 'initial')
 assert.equal(fs.existsSync(cwd), false)
 assert.deepEqual(steps, [1, -1])
 const fail = async (dir: string) => {
  await use(dir)
  throw Error('build failed')
 }
 await assert.rejects(inScratch(root, commit, signal, fail, warn), {message: 'build failed'})
 await assert.rejects(inScratch(root, commit, AbortSignal.abort(Error('stopped')), use, warn), {message: 'stopped'})
 await assert.rejects(inScratch(root, 'main', signal, use, warn), {message: 'Invalid Git commit'})
 assert.equal(worktrees(), 1)
 assert.equal(git(root, 'status', '--porcelain'), '')
})

test('settle refuses commits that are not the member merge and observeRun only reports state', async () => {
 const {root, head, start} = fixture()
 const initial = head()
 const [a, b] = await Promise.all([start(), start('beta', 'second')])
 const first = await stageCandidate(root, a)
 assert.ok(first.status === 'staged')
 const second = await stageCandidate(root, b, first.candidate)
 assert.ok(second.status === 'staged')
 const state = () => [git(root, 'for-each-ref'), git(root, 'worktree', 'list', '--porcelain'), git(root, 'status', '--porcelain'), head()].join('\n')
 const pending = await observeRun(root, b)
 assert.deepEqual(pending, {branch: 'main', head: initial, clean: true, merged: null, worktree: 'present', branchExists: true})
 await assert.rejects(settle(root, a, first.candidate), /not landed/)
 await advanceTo(root, {branch: 'main', base: initial, tip: second.candidate})
 await assert.rejects(settle(root, a, second.candidate), /not the expected Nexus merge/)
 await assert.rejects(settle(root, a, initial), /not the expected Nexus merge/)
 await assert.rejects(settle(root, a, 'HEAD'), /Invalid Git commit/)
 assert.equal(a.merge, undefined)
 assert.equal(fs.existsSync(a.dir), true)
 const landed = await observeRun(root, a)
 assert.deepEqual(landed, {branch: 'main', head: second.candidate, clean: true, merged: first.candidate, worktree: 'present', branchExists: true})
 write(b.dir, 'beta', 'edited after staging')
 const before = state()
 const dirtyRun = await observeRun(root, b)
 assert.equal(dirtyRun.worktree, 'dirty')
 assert.equal(dirtyRun.merged, second.candidate)
 assert.equal(state(), before)
 assert.equal(git(b.dir, 'diff', '--cached', '--name-only'), '')
 assert.equal(read(b.dir, 'beta'), 'edited after staging')
 await settle(root, a, first.candidate)
 const after = state()
 const settled = await observeRun(root, a)
 assert.deepEqual(settled, {branch: 'main', head: second.candidate, clean: true, merged: first.candidate, worktree: 'missing', branchExists: false})
 assert.equal(state(), after)
 assert.equal(fs.existsSync(b.dir), true)
})

test('observeRun reports a redirected or missing builder .git link as dirty without running status there', async () => {
 const {root, head, start} = fixture()
 const r = await start()
 const staged = await stageCandidate(root, r)
 assert.ok(staged.status === 'staged')
 assert.equal((await observeRun(root, r)).worktree, 'present')
 // A separate repository on the same branch and commit whose index matches the files.
 const decoy = path.join(base, 'decoy-' + randomUUID())
 git(base, 'clone', '--quiet', '--no-checkout', root, decoy)
 git(decoy, 'update-ref', 'refs/heads/' + r.branch, r.commit)
 git(decoy, 'symbolic-ref', 'HEAD', 'refs/heads/' + r.branch)
 git(decoy, 'read-tree', r.commit)
 const link = path.join(r.dir, '.git')
 const original = fs.readFileSync(link)
 // Git for Windows marks the link file hidden, and Node cannot overwrite a hidden file in place.
 fs.rmSync(link)
 fs.writeFileSync(link, 'gitdir: ' + path.join(decoy, '.git') + '\n')
 assert.equal(git(r.dir, 'rev-parse', 'HEAD'), r.commit)
 assert.equal(git(r.dir, 'rev-parse', '--abbrev-ref', 'HEAD'), r.branch)
 assert.equal(git(r.dir, 'status', '--porcelain'), '')
 const state = () => [git(root, 'for-each-ref'), git(root, 'worktree', 'list', '--porcelain'), git(root, 'status', '--porcelain'), head()].join('\n')
 const before = state()
 const redirected = await observeRun(root, r)
 assert.equal(redirected.worktree, 'dirty')
 assert.equal(redirected.branchExists, true)
 assert.equal(state(), before)
 // Without its link Git would walk up to an enclosing repository. Removing the link
 // also makes worktree list report the entry as prunable, so compare a fresh state.
 fs.rmSync(link)
 const unlinked = state()
 assert.equal((await observeRun(root, r)).worktree, 'dirty')
 assert.equal(state(), unlinked)
 fs.writeFileSync(link, original)
 assert.equal((await observeRun(root, r)).worktree, 'present')
 assert.equal(read(r.dir, 'alpha'), 'changed')
})

test('inCandidate keeps a callback error, attaches a changed worktree to it and retains the worktree', async () => {
 const {root, head} = fixture()
 const commit = head()
 const warnings: string[] = []
 let cwd = ''
 await assert.rejects(
  inCandidate(
   root,
   commit,
   undefined,
   async dir => {
    cwd = dir
    write(dir, 'alpha', 'edited before failing')
    throw Error('callback failed')
   },
   message => {
    warnings.push(message)
   }
  ),
  (e: any) => {
   assert.equal(e.message, 'callback failed')
   assert.ok(e.cause instanceof Error)
   assert.match(e.cause.message, /The candidate worktree changed during verification/)
   return true
  }
 )
 assert.equal(fs.existsSync(cwd), true)
 assert.equal(read(cwd, 'alpha'), 'edited before failing')
 assert.equal(warnings.length, 1)
 assert.match(warnings[0], /^Candidate retained at /)
 assert.ok(warnings[0].includes(cwd))
 assert.equal(head(), commit)
 assert.equal(read(root, 'alpha'), 'initial')
})

test('targetState reports a dirty tree and a detached HEAD without throwing', async () => {
 const {root, head} = fixture()
 const initial = head()
 assert.deepEqual(await targetState(root), {branch: 'main', head: initial, clean: true})
 write(root, 'beta', 'dirty')
 assert.deepEqual(await targetState(root), {branch: 'main', head: initial, clean: false})
 git(root, 'checkout', '--detach')
 assert.deepEqual(await targetState(root), {branch: null, head: initial, clean: false})
 assert.equal(read(root, 'beta'), 'dirty')
 assert.equal(head(), initial)
})

test('GitHub links come solely from recognized origins, without credentials or network requests', async () => {
 const {root} = fixture()
 assert.equal(await github(root), '')
 git(root, 'remote', 'add', 'origin', 'git@github.com:someone/example.git')
 assert.equal(await github(root), 'https://github.com/someone/example')
 git(root, 'remote', 'set-url', 'origin', 'https://github.com/someone/test')
 assert.equal(await github(root), 'https://github.com/someone/test')
 for (const url of ['https://token@github.com/a/b', 'https://github.com.invalid/a/b', 'https://github.com/a/..']) {
  git(root, 'remote', 'set-url', 'origin', url)
  assert.equal(await github(root), '')
 }
})
