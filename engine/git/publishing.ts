import {execFile} from 'node:child_process'
import {promisify} from 'node:util'
import {parseGitHub} from '../../integrations/github/import-github.ts'
import type {PublicationRecord} from '../../src/shared/delivery.ts'

const exec = promisify(execFile)
const branchPattern = /^[a-zA-Z0-9][a-zA-Z0-9._/-]{0,119}$/
const hash = /^[a-f0-9]{40}$/
const release = 'refs/heads/orbit-deploy'
type GitRunner = (root: string, ...args: string[]) => Promise<string>
export const git: GitRunner = async (root, ...args) => {
 const {stdout} = await exec(
  process.platform === 'win32' ? 'C:/Program Files/Git/cmd/git.exe' : 'git',
  ['-c', 'credential.interactive=false', '-c', 'push.followTags=false', '-c', 'push.recurseSubmodules=no', ...args],
  {
   cwd: root,
   windowsHide: true,
   timeout: 60000,
   maxBuffer: 4 * 1024 * 1024,
   env: {...process.env, GIT_TERMINAL_PROMPT: '0', GCM_INTERACTIVE: 'never', GIT_NO_REPLACE_OBJECTS: '1'}
  }
 )
 return stdout.replace(/\r?\n$/, '')
}
export async function destination(root: string, run: GitRunner = git): Promise<{url: string; branch: string}> {
 const raw = await run(root, 'remote', 'get-url', '--push', '--all', 'origin')
 if (raw !== (await run(root, 'remote', 'get-url', 'origin')) || raw.includes('\n')) throw Error('Multiple destinations')
 const url = parseGitHub(raw.replace(/^git@github\.com:/, 'https://github.com/')).url
 const branch = await run(root, 'symbolic-ref', '--short', 'HEAD')
 if (
  !branchPattern.test(branch) ||
  ['orbit-deploy', 'orbit-preview'].includes(branch) ||
  (branch.startsWith('orbit/') && !(branch === 'orbit/kugelbrause' && url === 'https://github.com/over9kay/SuperFunkyBall'))
 )
  throw Error('Unsupported branch')
 return {url, branch}
}
export function needsRelease(paths: string[]): boolean {
 return paths.some(
  p => !(/^(docs|tests?|__tests__)\//i.test(p) || /\.(test|spec)\.[cm]?[jt]sx?$/i.test(p) || /^(readme|changelog|contributing|license)(\.md|\.txt)?$/i.test(p))
 )
}
export async function publish(b: any, r: any, run: GitRunner = git): Promise<string | undefined> {
 const cfg = b.publishing
 if (
  !cfg?.enabled ||
  b.mode !== 'verified' ||
  r.mode !== 'verified' ||
  r.role !== 'Builder' ||
  r.checkStatus !== 'passed' ||
  r.reviewStatus !== 'passed' ||
  !hash.test(r.merge)
 )
  return
 const id = r.merge.slice(0, 10),
  cmd = (...args: string[]) => run(b.root, ...args)
 let pushed = false
 try {
  const {url, branch} = await destination(b.root, run)
  if (branch !== cfg.branch || url !== cfg.url || branch !== r.target || (await cmd('rev-parse', 'HEAD')) !== r.merge)
   return 'Publishing paused. Check the GitHub origin and branch, then reconnect.'
  const parent = await cmd('rev-parse', r.merge + '^1')
  const ref = 'refs/heads/' + branch
  const remote = await cmd('ls-remote', '--heads', 'origin', ref, release)
  const tip = (key: string) =>
   remote
    .split('\n')
    .find(line => line.endsWith('\t' + key))
    ?.split('\t')[0]
  if (tip(ref) !== parent || !hash.test(parent)) return 'Push skipped. Sync the target branch with GitHub before the next merge.'
  const push = async (target: string) => {
   if (cfg !== b.publishing || !cfg.enabled) throw Error()
   await cmd('push', '--no-follow-tags', '--recurse-submodules=no', 'origin', r.merge + ':' + target)
  }
  await push(ref)
  pushed = true
  if (!cfg.deploy) return 'Pushed ' + id + ' to GitHub.'
  const base = tip(release) || parent
  if (!hash.test(base)) throw Error()
  await cmd('merge-base', '--is-ancestor', base, r.merge)
  const paths = (await cmd('diff', '--no-ext-diff', '--no-renames', '--name-only', '-z', base, r.merge, '--')).split('\0').filter(Boolean)
  if (!needsRelease(paths)) return 'Pushed ' + id + '. No deployment changes.'
  await push(release)
  return 'Pushed ' + id + ' and updated orbit-deploy. Check your host for rollout status.'
 } catch {
  return pushed
   ? 'Pushed ' + id + '. Deployment trigger failed. Check orbit-deploy on GitHub.'
   : 'Push of ' + id + ' could not be confirmed. Check GitHub access and branch rules.'
 }
}
type Publisher = {root: string; mode?: string; publishing?: {url: string; branch: string; enabled: boolean; deploy: boolean} | null}
type Range = {tip: string; base: string; branch: string; verified: boolean}
type Publication = {message: string; push: PublicationRecord['push']; release: PublicationRecord['release']}
// Publishes a verified range at most once. The remote is read before any write, so calling again after a restart
// reports 'already' instead of pushing. A push is never retried or forced here.
export async function publishOnce(b: Publisher, range: Range, run: GitRunner = git): Promise<Publication> {
 const cfg = b.publishing
 if (!cfg?.enabled || b.mode !== 'verified' || range.verified !== true || !hash.test(range.tip) || !hash.test(range.base))
  return {message: '', push: 'off', release: 'off'}
 const {tip, base} = range,
  id = tip.slice(0, 10),
  cmd = (...args: string[]) => run(b.root, ...args)
 let push: Publication['push'] = 'failed'
 try {
  const {url, branch} = await destination(b.root, run)
  if (branch !== cfg.branch || url !== cfg.url || branch !== range.branch || (await cmd('rev-parse', 'HEAD')) !== tip)
   return {message: 'Publishing paused. Check the GitHub origin and branch, then reconnect.', push: 'skipped', release: 'skipped'}
  await cmd('merge-base', '--is-ancestor', base, tip)
  const ref = 'refs/heads/' + branch
  const remote = await cmd('ls-remote', '--heads', 'origin', ref, release)
  const at = (key: string) =>
   remote
    .split('\n')
    .find(line => line.endsWith('\t' + key))
    ?.split('\t')[0]
  const send = async (target: string) => {
   if (cfg !== b.publishing || !cfg.enabled) throw Error()
   await cmd('push', '--no-follow-tags', '--recurse-submodules=no', 'origin', tip + ':' + target)
  }
  const current = at(ref)
  if (current !== tip && current !== base)
   return {message: 'Push skipped. Sync the target branch with GitHub before the next merge.', push: 'skipped', release: 'skipped'}
  if (current === tip) push = 'already'
  else {
   await send(ref)
   push = 'pushed'
  }
  const done = push === 'already' ? 'Already published ' + id + '.' : 'Pushed ' + id + ' to GitHub.'
  if (!cfg.deploy) return {message: done, push, release: 'off'}
  const deployed = at(release)
  if (deployed === tip) return {message: done, push, release: 'already'}
  const from = deployed || base
  if (!hash.test(from)) throw Error()
  await cmd('merge-base', '--is-ancestor', from, tip)
  const paths = (await cmd('diff', '--no-ext-diff', '--no-renames', '--name-only', '-z', from, tip, '--')).split('\0').filter(Boolean)
  if (!needsRelease(paths)) return {message: push === 'already' ? done : 'Pushed ' + id + '. No deployment changes.', push, release: 'none'}
  await send(release)
  return {message: 'Pushed ' + id + ' and updated orbit-deploy. Check your host for rollout status.', push, release: 'pushed'}
 } catch {
  return push === 'failed'
   ? {message: 'Push of ' + id + ' could not be confirmed. Check GitHub access and branch rules.', push, release: 'skipped'}
   : {message: 'Pushed ' + id + '. Deployment trigger failed. Check orbit-deploy on GitHub.', push, release: 'failed'}
 }
}
