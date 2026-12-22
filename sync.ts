// Local checkout pairs only. Synchronize committed history without staging files,
// creating merge commits, contacting origin, or changing the checked-out branch.
import fs from 'node:fs'
import path from 'node:path'
import {execFile} from 'node:child_process'
import {promisify} from 'node:util'
import {DatabaseSync} from 'node:sqlite'
import type {PeerStatus} from './src/shared/contract.ts'

type Pair = {root: string; branch: string; peer: string; peerBranch: string}
// The pinned hook copy in .git runs alone and never evaluates capability descriptors.
const contract = path.basename(import.meta.filename) === 'orbit-local-sync.mts' ? undefined : await import('./src/shared/contract.ts')
function requireContract() {
 if (!contract) throw Error('The Nexus capability contract is unavailable to this copy.')
 return contract
}
type Side = {dir: string; branch: string}
const filename = '.state-sync.json'
const exec = promisify(execFile)
const real = fs.realpathSync.native
const same = (a: string, b: string) => path.relative(a, b) === ''
const env = {...process.env}
// Git hooks inherit the invoking repository's index and object paths.
for (const k of Object.keys(env)) if (/^GIT_/i.test(k)) delete env[k]
Object.assign(env, {GIT_ALLOW_PROTOCOL: 'file', GIT_TERMINAL_PROMPT: '0', GIT_OPTIONAL_LOCKS: '0', GIT_NO_REPLACE_OBJECTS: '1', ORBIT_SYNC_ACTIVE: '1'})

async function git(dir: string, ...args: string[]) {
 const {stdout} = await exec(process.platform === 'win32' ? 'git.exe' : 'git', args, {
  cwd: dir,
  windowsHide: true,
  env,
  encoding: 'utf8',
  timeout: 30000,
  maxBuffer: 4 * 1024 * 1024
 })
 return stdout.trimEnd()
}
function sides(pair: Pair) {
 const both = [
  {dir: pair.root, branch: pair.branch},
  {dir: pair.peer, branch: pair.peerBranch}
 ]
 for (const {dir, branch} of both) {
  if (
   !path.isAbsolute(dir) ||
   /^[/\\]{2}/.test(dir) ||
   !same(dir, real(dir)) ||
   !fs.lstatSync(path.join(dir, '.git')).isDirectory() ||
   !branch ||
   /[\s:~^*?\\]/.test(branch)
  )
   throw Error('Select two local repository roots and their branch names.')
 }
 if (same(pair.root, pair.peer)) throw Error('Choose two separate repositories.')
 return both
}
async function inspect({dir, branch}: Side) {
 const meta = path.join(dir, '.git')
 for (const marker of [
  'MERGE_HEAD',
  'REBASE_HEAD',
  'CHERRY_PICK_HEAD',
  'REVERT_HEAD',
  'BISECT_LOG',
  'sequencer',
  'rebase-apply',
  'rebase-merge',
  'index.lock'
 ]) {
  if (fs.existsSync(path.join(meta, marker))) throw Error('Finish the Git operation in ' + dir + ' before syncing.')
 }
 const lines = (await git(dir, 'status', '--porcelain=v2', '--branch', '--untracked-files=no', '--ignore-submodules=none')).split(/\r?\n/)
 if (!lines.includes('# branch.head ' + branch)) throw Error('Return ' + dir + ' to ' + branch + ' to resume sync.')
 const head = lines.find(s => s.startsWith('# branch.oid '))?.slice(13)
 if (!head || !/^[0-9a-f]{40,64}$/.test(head)) throw Error('Missing local commit in ' + dir)
 if (lines.some(s => !s.startsWith('# '))) throw Error('Commit or set aside tracked edits in ' + dir + ' to resume sync.')
 return head
}
async function fetchLocal(to: Side, from: Side) {
 await git(
  to.dir,
  'fetch',
  '--no-tags',
  '--no-write-fetch-head',
  '--no-recurse-submodules',
  '--no-auto-maintenance',
  '--',
  from.dir,
  'refs/heads/' + from.branch
 )
}
async function ancestor(dir: string, older: string, newer: string) {
 try {
  await git(dir, 'merge-base', '--is-ancestor', older, newer)
  return true
 } catch (e: any) {
  if (e.code === 1) return false
  throw e
 }
}
async function checkAddedPaths(dir: string, from: string, to: string) {
 const changes = await git(dir, 'diff', '--no-renames', '--name-only', '--diff-filter=A', '-z', from, to, '--')
 for (const file of changes.split('\0').filter(Boolean)) {
  const parts = file.split('/')
  let current = dir
  for (const [i, part] of parts.entries()) {
   current = path.join(current, part)
   const entry = fs.lstatSync(current, {throwIfNoEntry: false})
   if (!entry) break
   if (i === parts.length - 1 || !entry.isDirectory()) throw Error('Local file would be overwritten in ' + dir + ' · ' + file)
  }
 }
}

// write=false only inspects both checkouts and reports their heads.
export async function syncPair(pair: Pair, write = true) {
 let head: string | undefined, peerHead: string | undefined, lock: DatabaseSync | undefined
 const result = (state: 'synced' | 'blocked', message: string) => ({...pair, state, message, head, peerHead, checked: Date.now()})
 try {
  const [root, peer] = sides(pair)
  if (!write) {
   ;[head, peerHead] = await Promise.all([inspect(root), inspect(peer)])
   if (head !== peerHead)
    throw Error('The installed sync hooks use an incompatible Nexus contract. Nexus only inspects ' + 'both branches until local sync is reinstalled.')
   return result('synced', 'Both local branches are at ' + head.slice(0, 10) + '.')
  }
  // Serialize the service, manual retries and hooks. SQLite releases the
  // lock on process exit even if a hook is interrupted.
  lock = new DatabaseSync(path.join(root.dir, '.git', 'orbit-sync.sqlite'))
  lock.exec('PRAGMA busy_timeout=2000; BEGIN IMMEDIATE; CREATE TABLE IF NOT EXISTS last_sync(id INTEGER PRIMARY KEY, oid TEXT NOT NULL)')
  const previous = (lock.prepare('SELECT oid FROM last_sync WHERE id=1').get() as any)?.oid
  ;[head, peerHead] = await Promise.all([inspect(root), inspect(peer)])
  if (head !== peerHead) {
   await fetchLocal(root, peer)
   if (previous && (!(await ancestor(root.dir, previous, head)) || !(await ancestor(root.dir, previous, peerHead))))
    throw Error('A branch was rewound or rewritten. Reconcile both local branches before continuing.')
   const incoming = await ancestor(root.dir, head, peerHead)
   if (!incoming && !(await ancestor(root.dir, peerHead, head))) throw Error('Local histories have diverged. Reconcile the branches manually, then sync again.')
   const [to, , old, tip] = incoming ? ([root, peer, head, peerHead] as const) : ([peer, root, peerHead, head] as const)
   if (!incoming) await fetchLocal(peer, root)
   await checkAddedPaths(to.dir, old, tip)
   const latest = await Promise.all([inspect(root), inspect(peer)])
   if (latest[0] !== head || latest[1] !== peerHead) throw Error('The checkout changed during sync. Retry after Git finishes.')
   await git(to.dir, 'merge', '--ff-only', '--no-autostash', '--no-overwrite-ignore', '--no-edit', tip)
   ;[head, peerHead] = await Promise.all([inspect(root), inspect(peer)])
   if (head !== tip || peerHead !== tip) throw Error('Another commit arrived during sync. Waiting to retry.')
  }
  if (head !== previous) lock.prepare('INSERT OR REPLACE INTO last_sync VALUES(1,?)').run(head)
  lock.exec('COMMIT')
  return result('synced', 'Both local branches are at ' + head.slice(0, 10) + '.')
 } catch (e: any) {
  const reason = e.stderr?.trim() || e.message || 'Git sync failed'
  return result('blocked', reason.slice(0, 400))
 } finally {
  lock?.close()
 }
}

// Hooks use a pinned, untracked copy. A future dashboard checkout or builder
// worktree must never change which program Git runs on a local commit.
const hookNames = ['post-commit', 'post-merge']
// Keep recognizing existing installations when updating the hook.
const hookMarker = '# Managed by ORBIT local sync'
function hookBody() {
 const node = process.execPath.replaceAll('\\', '/').replaceAll("'", "'\\''")
 return [
  '#!/bin/sh',
  hookMarker,
  'if [ -d .git ] && [ -z "$ORBIT_SYNC_ACTIVE" ]; then',
  "  '" + node + "' .git/orbit-local-sync.mts hook || echo 'Nexus sync paused. Check the dashboard.' >&2",
  'fi',
  'exit 0',
  ''
 ].join('\n')
}
export async function installPair(pair: Pair, base = import.meta.dirname) {
 const files = new Map<string, string>()
 // Record the installing build's path-free descriptor next to the pinned hook program.
 const config = JSON.stringify({...pair, capabilities: requireContract().describeLocal()}, null, 2) + '\n'
 for (const {dir} of sides(pair)) {
  const meta = path.join(dir, '.git')
  const hooks = path.join(meta, 'hooks')
  if (!same(path.resolve(dir, await git(dir, 'rev-parse', '--git-path', 'hooks')), hooks) || !fs.lstatSync(hooks).isDirectory())
   throw Error('Custom hooks directory in ' + dir)
  for (const name of hookNames) files.set(path.join(hooks, name), hookBody())
  files.set(path.join(meta, 'orbit-local-sync.mts'), fs.readFileSync(import.meta.filename, 'utf8'))
  files.set(path.join(meta, 'orbit-local-sync.json'), config)
 }
 files.set(path.join(base, filename), config)
 for (const file of files.keys()) if (fs.lstatSync(file, {throwIfNoEntry: false})) throw Error('Already exists: ' + file)
 const status = await syncPair(pair)
 if (status.state !== 'synced') throw Error(status.message)
 const created: string[] = []
 try {
  for (const [file, body] of files) {
   fs.writeFileSync(file, body, {flag: 'wx', mode: 0o700})
   created.push(file)
  }
 } catch (error) {
  for (const file of created) if (fs.readFileSync(file, 'utf8') === files.get(file)) fs.unlinkSync(file)
  throw error
 }
 return status
}

// The link is a local administrative setting, never provided by a task,
// browser command or version-controlled game file.
export function startLocalSync(store: any, base = import.meta.dirname) {
 const config = path.join(base, filename)
 for (const b of store.db.boards) delete b.localSync
 if (!fs.existsSync(config)) return
 const {capabilities, ...pair}: Pair & {capabilities?: unknown} = JSON.parse(fs.readFileSync(config, 'utf8'))
 const board = store.db.boards.find((b: {root: string}) => same(b.root, pair.root))
 if (!board) throw Error('Local sync project is missing. Inspect ' + filename)
 // The hooks run the program pinned at install time. Its recorded descriptor decides whether this
 // service may fast-forward. A legacy install has none and keeps syncing as before.
 // An incompatible descriptor makes this service inspect-only: every check, including Sync now, still
 // inspects both checkouts and reports their heads, but it never fetches, fast-forwards or writes the
 // sync lock database. The status is evaluated once when the service starts; no later check replaces it. This check does not
 // change hook copies an earlier build already installed: they run their own pinned program and may
 // continue to fast-forward on commits until local sync is reinstalled.
 const {peerStatus, supports} = requireContract()
 const peer: PeerStatus = peerStatus(capabilities)
 const write = supports(peer, 'localSync')
 board.localSync = {...pair, state: 'checking', message: 'Checking local Git branches…', checked: 0, contract: peer}
 let pending: Promise<Awaited<ReturnType<typeof syncPair>> & {contract: PeerStatus}> | undefined,
  closed = false
 const run = () => {
  if (!pending)
   pending = syncPair(pair, write)
    .then(status => {
     const result = {...status, contract: peer}
     if (!closed) {
      const prev = board.localSync
      board.localSync = result
      if (result.message !== prev.message || result.state !== prev.state) store.log(board, 'Local Git sync', result.message, undefined, 'state')
      else for (const listener of store.listeners) listener()
     }
     return result
    })
    .finally(() => {
     pending = undefined
    })
  return pending
 }
 store.syncLocal = async (b: any) => (b === board ? run() : undefined)
 store.syncBusy = () => !!pending
 const tick = setInterval(() => {
  if (!closed && !store.maintenance) void run()
 }, 15000)
 tick.unref()
 void run()
 return () => {
  closed = true
  clearInterval(tick)
 }
}

if (import.meta.main) {
 const [action, root, branch, peer, peerBranch] = process.argv.slice(2)
 if (action === 'hook') {
  const pair: Pair = JSON.parse(fs.readFileSync(path.join(import.meta.dirname, 'orbit-local-sync.json'), 'utf8'))
  if (same(process.cwd(), pair.root) || same(process.cwd(), pair.peer)) {
   const result = await syncPair(pair)
   if (result.state !== 'synced') console.error('Nexus sync paused. ' + result.message)
  }
 } else if (action === 'install') {
  const pair = {root: real(root), branch, peer: real(peer), peerBranch}
  console.log((await installPair(pair)).message)
 } else if (action === 'check') {
  const result = await syncPair(JSON.parse(fs.readFileSync(path.join(import.meta.dirname, filename), 'utf8')))
  console.log(result.message)
  if (result.state !== 'synced') process.exitCode = 1
 } else throw Error('Use install <project> <branch> <peer> <peerBranch> or check.')
}
