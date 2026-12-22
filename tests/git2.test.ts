import assert from 'node:assert/strict'
import {execFileSync} from 'node:child_process'
import {randomUUID} from 'node:crypto'
import fs from 'node:fs'
import {tmpdir} from 'node:os'
import path from 'node:path'
import {after, test} from 'node:test'
import {diff, reviewPatch, github, integrate, prepare, rollback, runCheck, testSnapshot, type IntegrationOptions} from '../engine/git/git2.ts'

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
