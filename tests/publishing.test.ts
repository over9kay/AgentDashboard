import test from 'node:test'
import assert from 'node:assert/strict'
import {execFileSync} from 'node:child_process'
import {mkdtempSync, writeFileSync, rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {publish, needsRelease} from '../engine/git/publishing.ts'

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
