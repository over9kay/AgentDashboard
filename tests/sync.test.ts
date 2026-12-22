import assert from 'node:assert/strict'
import {execFileSync} from 'node:child_process'
import fs from 'node:fs'
import {tmpdir} from 'node:os'
import path from 'node:path'
import {test, type TestContext} from 'node:test'
import {syncPair, installPair, startLocalSync} from '../sync.ts'
import {CONTRACT_VERSION, LEGACY_CONTRACT, describeLocal, featuresAt} from '../src/shared/contract.ts'

function git(cwd: string, ...args: string[]) {
 return execFileSync('git', args, {cwd, windowsHide: true, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe']}).trim()
}
const write = (dir: string, file: string, value: string) => fs.writeFileSync(path.join(dir, file), value)
const read = (dir: string, file: string) => fs.readFileSync(path.join(dir, file), 'utf8')
const head = (dir: string) => git(dir, 'rev-parse', 'HEAD')
function commit(dir: string, file: string, value: string) {
 write(dir, file, value)
 git(dir, 'add', '-f', '--', file)
 git(dir, 'commit', '-m', value)
 return head(dir)
}

function fixture(t: TestContext) {
 const parent = fs.realpathSync(tmpdir())
 const base = fs.mkdtempSync(path.join(parent, 'orbit-sync-'))
 t.after(() => {
  assert.equal(fs.realpathSync(base), base)
  assert.equal(path.dirname(base), parent)
  assert.match(path.basename(base), /^orbit-sync-[a-zA-Z0-9]+$/)
  fs.rmSync(base, {recursive: true, maxRetries: 5})
 })
 const root = path.join(base, 'dashboard'),
  peer = path.join(base, 'project')
 const branch = 'orbit/game',
  peerBranch = 'main'
 for (const dir of [root, peer]) {
  fs.mkdirSync(dir)
  git(dir, 'init', '--initial-branch=' + (dir === root ? branch : peerBranch))
  git(dir, 'config', 'user.name', 'Sync fixture')
  git(dir, 'config', 'user.email', 'sync@example.invalid')
  git(dir, 'config', 'commit.gpgSign', 'false')
  git(dir, 'config', 'core.hooksPath', path.join(base, 'no-hooks'))
 }
 write(peer, '.gitignore', 'ignored.txt\n')
 git(peer, 'add', '.gitignore')
 commit(peer, 'shared.txt', 'base')
 git(root, 'fetch', peer, peerBranch)
 git(root, 'reset', '--hard', 'FETCH_HEAD')
 return {root, branch, peer, peerBranch}
}

async function blocked(pair: ReturnType<typeof fixture>) {
 const snapshot = () =>
  [pair.root, pair.peer].map(dir => ({
   branch: git(dir, 'branch', '--show-current'),
   branches: git(dir, 'show-ref', '--heads'),
   index: git(dir, 'ls-files', '--stage'),
   files: fs
    .readdirSync(dir)
    .filter(name => name !== '.git')
    .map(name => [name, read(dir, name)])
  }))
 const before = snapshot()
 const result = await syncPair(pair)
 assert.equal(result.state, 'blocked', result.message)
 assert.ok(result.message.trim())
 assert.deepEqual(snapshot(), before)
}

for (const source of ['root', 'peer'] as const) {
 const target = source === 'root' ? 'peer' : 'root'
 test('sync fast-forwards from ' + source + ' and preserves branch names', async t => {
  const pair = fixture(t)
  const expected = commit(pair[source], 'shared.txt', 'from ' + source)
  const result = await syncPair(pair)
  assert.equal(result.state, 'synced', result.message)
  assert.equal(git(pair.root, 'branch', '--show-current'), pair.branch)
  assert.equal(git(pair.peer, 'branch', '--show-current'), pair.peerBranch)
  for (const dir of [pair.root, pair.peer]) {
   assert.equal(head(dir), expected)
   assert.equal(read(dir, 'shared.txt'), 'from ' + source)
   assert.equal(git(dir, 'status', '--porcelain'), '')
  }
 })
 for (const kind of ['unstaged', 'staged', 'untracked', 'ignored']) {
  test('sync preserves ' + kind + ' collision in ' + target, async t => {
   const pair = fixture(t)
   const file = kind === 'ignored' || kind === 'untracked' ? kind + '.txt' : 'shared.txt'
   commit(pair[source], file, 'incoming')
   write(pair[target], file, 'local')
   if (kind === 'staged') git(pair[target], 'add', '--', file)
   await blocked(pair)
  })
 }
 test('sync blocks unexpected branch in ' + target, async t => {
  const pair = fixture(t)
  commit(pair[source], 'shared.txt', 'incoming')
  git(pair[target], 'switch', '-c', 'other')
  await blocked(pair)
 })
}

test('installed hooks sync commits and ORBIT-style fast-forwards even with the service closed', async t => {
 const pair = fixture(t),
  base = path.dirname(pair.root)
 for (const dir of [pair.root, pair.peer]) git(dir, 'config', 'core.hooksPath', path.join(dir, '.git', 'hooks'))
 const status = await installPair(pair, base)
 assert.equal(status.state, 'synced')
 write(pair.peer, 'notes.txt', 'private local draft')
 const original = commit(pair.peer, 'shared.txt', 'from original')
 assert.equal(head(pair.root), original)
 const orbit = commit(pair.root, 'from-orbit.txt', 'from dashboard')
 assert.equal(head(pair.peer), orbit)
 const builder = path.join(base, 'builder')
 git(pair.root, 'worktree', 'add', '-b', 'orbit/worker', builder)
 const worker = commit(builder, 'new-test.txt', 'agent work')
 assert.equal(head(pair.peer), orbit)
 git(pair.root, 'merge', '--ff-only', '--no-overwrite-ignore', worker)
 assert.equal(head(pair.peer), worker)
 assert.equal(read(pair.peer, 'new-test.txt'), 'agent work')
 assert.equal(read(pair.peer, 'notes.txt'), 'private local draft')
 assert.equal(git(pair.root, 'status', '--porcelain'), '')
 assert.equal(git(pair.peer, 'status', '--porcelain'), '?? notes.txt')
})

test('dashboard retries a blocked checkout only when the tracked edit is safe', async t => {
 const pair = fixture(t),
  board: any = {root: pair.root}
 const base = path.dirname(pair.root)
 write(base, '.state-sync.json', JSON.stringify(pair))
 write(pair.root, 'shared.txt', 'keep me')
 const next = commit(pair.peer, 'extra.txt', 'later change')
 const store: any = {db: {boards: [board]}, log() {}, listeners: new Set()}
 const stop = startLocalSync(store, base)
 t.after(() => stop?.())
 assert.equal((await store.syncLocal(board)).state, 'blocked')
 assert.equal(read(pair.root, 'shared.txt'), 'keep me')
 assert.notEqual(head(pair.root), next)
 write(pair.root, 'shared.txt', 'base')
 const result = await store.syncLocal(board)
 assert.equal(result.state, 'synced', result.message)
 assert.equal(head(pair.root), next)
 assert.equal(board.localSync.head, next)
})

test('a rewound branch needs reconciliation instead of replaying removed commits', async t => {
 const pair = fixture(t)
 const older = head(pair.root)
 commit(pair.root, 'new.txt', 'new')
 assert.equal((await syncPair(pair)).state, 'synced')
 git(pair.peer, 'reset', '--hard', older)
 await blocked(pair)
})

test('sync blocks divergent histories even when changes could merge cleanly', async t => {
 const pair = fixture(t)
 commit(pair.root, 'one.txt', 'first')
 commit(pair.peer, 'two.txt', 'second')
 await blocked(pair)
})

// Starts the service against a pair config with the given installed descriptor (absent for legacy installs).
function service(t: TestContext, pair: ReturnType<typeof fixture>, config: object) {
 const base = path.dirname(pair.root),
  board: any = {root: pair.root}
 write(base, '.state-sync.json', JSON.stringify(config))
 const store: any = {db: {boards: [board]}, log() {}, listeners: new Set()}
 const stop = startLocalSync(store, base)
 t.after(() => stop?.())
 return {board, sync: () => store.syncLocal(board)}
}

test('install records a path-free descriptor and the service reports a matching hook contract', async t => {
 const pair = fixture(t),
  base = path.dirname(pair.root)
 for (const dir of [pair.root, pair.peer]) git(dir, 'config', 'core.hooksPath', path.join(dir, '.git', 'hooks'))
 await installPair(pair, base)
 const saved = JSON.parse(read(base, '.state-sync.json'))
 assert.deepEqual(saved, {...pair, capabilities: describeLocal()})
 for (const dir of [pair.root, pair.peer]) assert.deepEqual(JSON.parse(read(path.join(dir, '.git'), 'orbit-local-sync.json')), saved)
 const text = JSON.stringify(saved.capabilities)
 for (const secret of [path.basename(base), pair.branch, '\\', '/']) assert.equal(text.includes(secret), false, secret)
 // The pinned hook copy still syncs on its own without the contract module next to it.
 const next = commit(pair.peer, 'shared.txt', 'after install')
 assert.equal(head(pair.root), next)
 const board: any = {root: pair.root}
 const store: any = {db: {boards: [board]}, log() {}, listeners: new Set()}
 const stop = startLocalSync(store, base)
 t.after(() => stop?.())
 const result = await store.syncLocal(board)
 assert.equal(result.state, 'synced', result.message)
 assert.deepEqual([board.localSync.contract.level, board.localSync.contract.legacy], ['match', false])
 assert.equal(JSON.stringify(board.localSync.contract).includes(path.basename(base)), false)
})

test('a legacy install without a descriptor is degraded and keeps fast-forwarding', async t => {
 const pair = fixture(t)
 const next = commit(pair.peer, 'extra.txt', 'later change')
 const {board, sync} = service(t, pair, pair)
 const result = await sync()
 assert.equal(result.state, 'synced', result.message)
 assert.equal(head(pair.root), next)
 const status = board.localSync.contract
 assert.deepEqual([status.ok, status.level, status.legacy, status.peerContract], [true, 'degraded', true, LEGACY_CONTRACT])
 // A legacy install supports exactly the legacy features, which include fast-forwarding, at any contract version.
 assert.deepEqual(
  status.missingFeatures,
  describeLocal().features.filter(f => !featuresAt(LEGACY_CONTRACT).includes(f))
 )
 assert.ok(featuresAt(LEGACY_CONTRACT).includes('localSync'))
})

for (const [name, capabilities] of [
 ['newer', {...describeLocal(), contract: CONTRACT_VERSION + 1}],
 ['malformed', {contract: 'x'}]
] as const) {
 test('an install with a ' + name + ' descriptor is only inspected, never fast-forwarded', async t => {
  const pair = fixture(t)
  const before = head(pair.root)
  const next = commit(pair.peer, 'extra.txt', 'later change')
  const {board, sync} = service(t, pair, {...pair, capabilities})
  const result = await sync()
  assert.equal(result.state, 'blocked')
  assert.match(result.message, /incompatible Nexus contract/)
  // Read access remains: both heads are still reported.
  assert.deepEqual([result.head, result.peerHead], [before, next])
  assert.equal(head(pair.root), before)
  assert.equal(fs.existsSync(path.join(pair.root, '.git', 'orbit-sync.sqlite')), false)
  assert.deepEqual([board.localSync.contract.ok, board.localSync.contract.level], [false, 'incompatible'])
  assert.equal('capabilities' in board.localSync, false)
  // Once the branches agree, the inspection reports them as synced without writing.
  git(pair.root, 'fetch', pair.peer, pair.peerBranch)
  git(pair.root, 'merge', '--ff-only', 'FETCH_HEAD')
  assert.equal(head(pair.root), next)
  assert.equal((await sync()).state, 'synced')
 })
}

const newer = {...describeLocal(), contract: CONTRACT_VERSION + 1}

test('an incompatible service is inspect-only on every check and never fetches the other checkout', async t => {
 const pair = fixture(t)
 const before = head(pair.root)
 const next = commit(pair.peer, 'extra.txt', 'later change')
 const {board, sync} = service(t, pair, {...pair, capabilities: newer})
 for (let i = 0; i < 2; i++) {
  const result = await sync()
  assert.equal(result.state, 'blocked')
  assert.match(result.message, /only inspects/)
  assert.deepEqual([result.head, result.peerHead], [before, next])
  assert.equal(board.localSync.contract.level, 'incompatible')
 }
 assert.throws(() => git(pair.root, 'cat-file', '-e', next + '^{commit}'))
 assert.equal(head(pair.root), before)
 assert.equal(git(pair.root, 'status', '--porcelain'), '')
 assert.equal(fs.existsSync(path.join(pair.root, '.git', 'orbit-sync.sqlite')), false)
})

test('an incompatible service leaves hook copies installed by an earlier build running until reinstalled', async t => {
 const pair = fixture(t),
  base = path.dirname(pair.root)
 for (const dir of [pair.root, pair.peer]) git(dir, 'config', 'core.hooksPath', path.join(dir, '.git', 'hooks'))
 await installPair(pair, base)
 const installed = () =>
  [pair.root, pair.peer].flatMap(dir =>
   ['hooks/post-commit', 'hooks/post-merge', 'orbit-local-sync.mts', 'orbit-local-sync.json'].map(file => read(path.join(dir, '.git'), file))
  )
 const copies = installed()
 const {board, sync} = service(t, pair, {...pair, capabilities: newer})
 assert.equal((await sync()).state, 'synced')
 assert.equal(board.localSync.contract.level, 'incompatible')
 // The pinned hook copy does not evaluate descriptors and still fast-forwards the other checkout.
 const next = commit(pair.peer, 'shared.txt', 'hook still runs')
 assert.equal(head(pair.root), next)
 assert.equal((await sync()).state, 'synced')
 assert.deepEqual(installed(), copies)
})
