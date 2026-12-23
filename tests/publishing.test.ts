import test from 'node:test'
import assert from 'node:assert/strict'
import {execFileSync} from 'node:child_process'
import {mkdtempSync, writeFileSync, rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {publish, publishOnce, needsRelease} from '../engine/git/publishing.ts'

const url = 'https://github.com/example/project'
const r = {merge: 'b'.repeat(40), mode: 'verified', role: 'Builder', target: 'main', checkStatus: 'passed', reviewStatus: 'passed'}
const publishing = {enabled: true, url, branch: 'main', deploy: true}
test('publishing requires a verified builder merge with both approvals and explicit opt-in', async () => {
 const b = {mode: 'verified', root: '', publishing}
 let count = 0
 const run = async () => {
  count++
  return ''
 }
 for (const delta of [{mode: 'manual'}, {mode: 'direct'}, {role: 'Reviewer'}, {checkStatus: 'failed'}, {reviewStatus: 'running'}, {merge: null}]) {
  await publish(b, {...r, ...delta}, run)
 }
 await publish({...b, publishing: null}, r, run)
 assert.equal(count, 0)
 assert.equal(needsRelease(['docs/guide.md', 'tests/code.ts', 'a.test.ts', 'README.md']), false)
 assert.equal(needsRelease(['docs/guide.md', 'app.ts']), true)
 assert.match((await publish(b, r, async () => url + '-changed')) || '', /paused|could not/)
})

test('needsRelease includes app changes and public assets but skips nested tests', () => {
 assert.equal(needsRelease(['tests/app.ts', 'src/app.ts', 'src/app.test.ts']), true)
 assert.equal(needsRelease(['tests/ui/helpers.ts', 'src/ui/button.test.tsx', 'src/api/client.spec.ts']), false)
 assert.equal(needsRelease(['public/images/logo.svg']), true)
})

test('verified Git pushes use exact revisions, skip tests and fail closed on unrelated history', async t => {
 const root = mkdtempSync(join(tmpdir(), 'orbit-publish-'))
 t.after(() => rmSync(root, {recursive: true, force: true}))
 const git = (...args: string[]) => execFileSync('git', args, {cwd: root, windowsHide: true, encoding: 'utf8'}).replace(/\r?\n$/, '')
 git('init', '-q', '-b', 'main')
 git('init', '-q', '--bare', 'remote.git')
 git('remote', 'add', 'origin', join(root, 'remote.git'))
 const commit = (file: string) => {
  writeFileSync(join(root, file), 'new')
  git('add', file)
  git('-c', 'user.name=Test', '-c', 'user.email=fixture@example.invalid', 'commit', '-qm', file)
  return git('rev-parse', 'HEAD')
 }
 commit('base')
 git('push', '-q', 'origin', 'main')
 const releases: string[] = []
 const run = async (_root: string, ...args: string[]) => {
  const last = args.at(-1)
  if (args[0] === 'push' && last?.endsWith(':refs/heads/orbit-deploy')) releases.push(last)
  return args[0] === 'remote' ? url : git(...args)
 }
 const b = {root, publishing: {...publishing}, mode: 'verified'}
 // No pattern below matches an empty message, so a missing result still fails.
 const send = async (file: string) => (await publish(b, {...r, merge: commit(file)}, run)) ?? ''
 assert.match(await send('feature.test.ts'), /No deployment/)
 assert.equal(git('ls-remote', 'origin', 'refs/heads/orbit-deploy'), '')
 assert.match(await send('app.ts'), /updated orbit-deploy/)
 const deployed = git('rev-parse', 'HEAD')
 assert.equal(git('rev-parse', 'origin/orbit-deploy'), deployed)
 assert.match(await send('README.md'), /No deployment/)
 b.publishing.deploy = false
 assert.match(await send('source.ts'), /to GitHub/)
 assert.equal(git('rev-parse', 'origin/orbit-deploy'), deployed)
 assert.equal(git('rev-parse', 'origin/main'), git('rev-parse', 'HEAD'))
 commit('unpublished')
 assert.match(await send('next.ts'), /skipped/)
 assert.notEqual(git('rev-parse', 'origin/main'), git('rev-parse', 'HEAD'))
 assert.deepEqual(releases, [deployed + ':refs/heads/orbit-deploy'])
})

// publishOnce runs against a scripted Git: a linear history, an in-memory remote and a log of every command.
type Board = Parameters<typeof publishOnce>[0]
const old = '1'.repeat(40)
const base = '2'.repeat(40)
const tip = '5'.repeat(40)
const other = '9'.repeat(40)
const history = [old, base, '3'.repeat(40), '4'.repeat(40), tip]
const range = {tip, base, branch: 'main', verified: true}
const short = tip.slice(0, 10)
const main = 'refs/heads/main'
const deploy = 'refs/heads/orbit-deploy'
const board = (delta: Partial<Board> = {}): Board => ({root: '', mode: 'verified', publishing: {...publishing}, ...delta})
const remoteAt = (branch?: string, deployed?: string) => {
 const remote = new Map<string, string>()
 if (branch) remote.set(main, branch)
 if (deployed) remote.set(deploy, deployed)
 return remote
}
const scripted = (remote: Map<string, string>, options: {head?: string; paths?: string[]; reject?: string; onPush?: () => void} = {}) => {
 const calls: string[][] = []
 const run = async (_root: string, ...args: string[]) => {
  calls.push(args)
  const name = args[0]
  if (name === 'remote') return url
  if (name === 'symbolic-ref') return 'main'
  if (name === 'rev-parse') return options.head ?? tip
  if (name === 'merge-base') {
   const from = history.indexOf(args[2])
   if (args[1] !== '--is-ancestor' || from < 0 || from > history.indexOf(args[3])) throw Error('not an ancestor')
   return ''
  }
  if (name === 'ls-remote') {
   assert.deepEqual(args, ['ls-remote', '--heads', 'origin', main, deploy])
   return [...remote].map(([ref, id]) => id + '\t' + ref).join('\n')
  }
  if (name === 'diff') return (options.paths ?? ['src/app.ts']).map(path => path + '\0').join('')
  if (name === 'push') {
   const [id, ref] = (args.at(-1) ?? '').split(':')
   if (ref === options.reject) throw Error('rejected')
   remote.set(ref, id)
   options.onPush?.()
   return ''
  }
  throw Error('unexpected git ' + args.join(' '))
 }
 const pushes = () => calls.filter(args => args[0] === 'push').map(args => args.at(-1))
 return {run, calls, pushes}
}

test('publishOnce pushes a three-merge range once and a repeated call pushes nothing', async () => {
 const remote = remoteAt(base, old)
 const first = scripted(remote)
 assert.deepEqual(await publishOnce(board(), range, first.run), {
  message: 'Pushed ' + short + ' and updated orbit-deploy. Check your host for rollout status.',
  push: 'pushed',
  release: 'pushed'
 })
 const flags = ['--no-follow-tags', '--recurse-submodules=no', 'origin']
 const commands = first.calls.filter(args => args[0] === 'push' || args[0] === 'diff').map(args => args.join(' '))
 const diff = ['diff', '--no-ext-diff', '--no-renames', '--name-only', '-z', old, tip, '--']
 assert.deepEqual(commands, [['push', ...flags, tip + ':' + main].join(' '), diff.join(' '), ['push', ...flags, tip + ':' + deploy].join(' ')])
 assert.equal(remote.get(main), tip)
 assert.equal(remote.get(deploy), tip)
 const again = scripted(remote)
 assert.deepEqual(await publishOnce(board(), range, again.run), {message: 'Already published ' + short + '.', push: 'already', release: 'already'})
 assert.deepEqual(again.pushes(), [])
})

test('publishOnce finishes a release interrupted after the branch push without pushing the branch again', async () => {
 const resumed = scripted(remoteAt(tip, old))
 const result = await publishOnce(board(), range, resumed.run)
 assert.equal(result.push, 'already')
 assert.equal(result.release, 'pushed')
 assert.deepEqual(resumed.pushes(), [tip + ':' + deploy])
})

test('publishOnce skips without pushing when the remote branch is not at base or tip', async () => {
 for (const remote of [remoteAt(other, old), remoteAt(undefined, old), remoteAt(history[2], old)]) {
  const s = scripted(remote)
  assert.deepEqual(await publishOnce(board(), range, s.run), {
   message: 'Push skipped. Sync the target branch with GitHub before the next merge.',
   push: 'skipped',
   release: 'skipped'
  })
  assert.deepEqual(s.pushes(), [])
 }
})

test('publishOnce is off without any Git call unless the range is verified and publishing is enabled', async () => {
 const s = scripted(remoteAt(base, old))
 const cases: [Board, Parameters<typeof publishOnce>[1]][] = [
  [board(), {...range, verified: false}],
  [board({publishing: {...publishing, enabled: false}}), range],
  [board({publishing: null}), range],
  [board({publishing: undefined}), range],
  [board({mode: 'manual'}), range],
  [board({mode: 'direct'}), range],
  [board(), {...range, tip: tip.slice(1)}],
  [board(), {...range, tip: 'A'.repeat(40)}],
  [board(), {...range, base: base + '2'}],
  [board(), {...range, base: ''}]
 ]
 for (const [b, r] of cases) assert.deepEqual(await publishOnce(b, r, s.run), {message: '', push: 'off', release: 'off'})
 assert.equal(s.calls.length, 0)
})

test('publishOnce pauses when the origin, branch or checked-out commit does not match', async () => {
 const paused = {message: 'Publishing paused. Check the GitHub origin and branch, then reconnect.', push: 'skipped', release: 'skipped'}
 const head = scripted(remoteAt(base, old), {head: history[3]})
 assert.deepEqual(await publishOnce(board(), range, head.run), paused)
 const branch = scripted(remoteAt(base, old))
 assert.deepEqual(await publishOnce(board(), {...range, branch: 'release'}, branch.run), paused)
 const saved = scripted(remoteAt(base, old))
 assert.deepEqual(await publishOnce(board({publishing: {...publishing, url: url + '-other'}}), range, saved.run), paused)
 assert.deepEqual([...head.pushes(), ...branch.pushes(), ...saved.pushes()], [])
})

test('publishOnce leaves release off when deployment is off and reports none for documentation-only paths', async () => {
 const off = scripted(remoteAt(base, old))
 assert.deepEqual(await publishOnce(board({publishing: {...publishing, deploy: false}}), range, off.run), {
  message: 'Pushed ' + short + ' to GitHub.',
  push: 'pushed',
  release: 'off'
 })
 assert.deepEqual(off.pushes(), [tip + ':' + main])
 const docs = scripted(remoteAt(base), {paths: ['docs/guide.md', 'README.md', 'tests/app.test.ts']})
 assert.deepEqual(await publishOnce(board(), range, docs.run), {message: 'Pushed ' + short + '. No deployment changes.', push: 'pushed', release: 'none'})
 assert.deepEqual(docs.pushes(), [tip + ':' + main])
 assert.ok(docs.calls.some(args => args[0] === 'diff' && args[5] === base && args[6] === tip))
})

test('publishOnce reports a failed deployment trigger once and keeps the branch push', async () => {
 const s = scripted(remoteAt(base, old), {reject: deploy})
 assert.deepEqual(await publishOnce(board(), range, s.run), {
  message: 'Pushed ' + short + '. Deployment trigger failed. Check orbit-deploy on GitHub.',
  push: 'pushed',
  release: 'failed'
 })
 assert.deepEqual(s.pushes(), [tip + ':' + main, tip + ':' + deploy])
 const rejected = scripted(remoteAt(base, old), {reject: main})
 assert.deepEqual(await publishOnce(board(), range, rejected.run), {
  message: 'Push of ' + short + ' could not be confirmed. Check GitHub access and branch rules.',
  push: 'failed',
  release: 'skipped'
 })
 assert.deepEqual(rejected.pushes(), [tip + ':' + main])
})

test('publishOnce stops before the release push when the configuration changes between pushes', async () => {
 const disabled = board()
 const off = scripted(remoteAt(base, old), {
  onPush: () => {
   if (disabled.publishing) disabled.publishing.enabled = false
  }
 })
 const result = await publishOnce(disabled, range, off.run)
 assert.equal(result.push, 'pushed')
 assert.equal(result.release, 'failed')
 assert.deepEqual(off.pushes(), [tip + ':' + main])
 const replaced = board()
 const swap = scripted(remoteAt(base, old), {
  onPush: () => {
   replaced.publishing = {...publishing}
  }
 })
 assert.equal((await publishOnce(replaced, range, swap.run)).release, 'failed')
 assert.deepEqual(swap.pushes(), [tip + ':' + main])
})

test('publishOnce refuses a tip that does not descend from base', async () => {
 const s = scripted(remoteAt(other, old))
 assert.deepEqual(await publishOnce(board(), {...range, base: other}, s.run), {
  message: 'Push of ' + short + ' could not be confirmed. Check GitHub access and branch rules.',
  push: 'failed',
  release: 'skipped'
 })
 assert.deepEqual(s.pushes(), [])
 assert.equal(
  s.calls.some(args => args[0] === 'ls-remote'),
  false
 )
})
