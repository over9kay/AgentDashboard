import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import {discoverTests, EXCLUDED_DIRS, listDirectory, main, SOURCE_ROOTS} from './checks.mjs'

/** @typedef {import('./checks.mjs').EntryKind} EntryKind */
/** @typedef {import('./checks.mjs').ListDirectory} ListDirectory */

// In-memory directory tree. files may use Windows separators. links and others
// are entries that are neither files nor directories. Listing a path that is not
// a known directory fails the test, so following a link or file is detected.
/**
 * @param {string} root
 * @param {readonly string[]} files
 * @param {{links?: readonly string[], others?: readonly string[], reverse?: boolean, duplicate?: boolean}} [options]
 */
function memory(root, files, {links = [], others = [], reverse = false, duplicate = false} = {}) {
 const base = root.replace(/\\/g, '/').replace(/\/+$/, '')
 /** @type {Map<string, Map<string, EntryKind>>} */
 const dirs = new Map([['', new Map()]])
 /**
  * @param {string} rel
  * @returns {Map<string, EntryKind>}
  */
 const ensure = rel => {
  let entries = dirs.get(rel)
  if (!entries) {
   entries = new Map()
   dirs.set(rel, entries)
   const i = rel.lastIndexOf('/')
   ensure(i < 0 ? '' : rel.slice(0, i)).set(rel.slice(i + 1), 'dir')
  }
  return entries
 }
 /**
  * @param {string} file
  * @param {EntryKind} kind
  */
 const add = (file, kind) => {
  const rel = file.replace(/\\/g, '/')
  const i = rel.lastIndexOf('/')
  ensure(i < 0 ? '' : rel.slice(0, i)).set(rel.slice(i + 1), kind)
 }
 for (const file of files) add(file, 'file')
 for (const file of links) add(file, 'link')
 for (const file of others) add(file, 'other')
 /** @type {string[]} */
 const calls = []
 /** @type {ListDirectory} */
 const listDir = dir => {
  calls.push(dir)
  const rel = dir === base ? '' : dir.startsWith(base + '/') ? dir.slice(base.length + 1) : null
  assert.notEqual(rel, null, 'listed outside root: ' + dir)
  const entries = rel === null ? undefined : dirs.get(rel)
  assert.ok(entries, 'listed a path that is not a directory: ' + dir)
  let list = [...entries].map(([name, kind]) => ({name, kind}))
  if (reverse) list = list.reverse()
  if (duplicate) list = [...list, ...list]
  return list
 }
 return {listDir, calls}
}

const ROOT = '/repo'
const KEPT = [
 'activity.test.ts',
 'control.test.ts',
 'github.test.ts',
 'runtime.test.ts',
 'desktop-proof.test.ts',
 'backup/backup.test.mjs',
 'backup/launcher.test.mjs',
 'backup/restore.test.mjs',
 'monitor/guard.test.mjs',
 'monitor/probes.test.mjs',
 'monitor/watch.test.mjs',
 'scripts/checks.test.mjs',
 'src/features/backups/backups.test.ts',
 'src/shared/format.test.ts',
 'src/engine/control.test.ts',
 'src/integrations/github/github.test.ts',
 'src/features/map/deep/a/b/c/map.test.ts',
 'engine/runtime/runtime.test.ts',
 'integrations/cloud/cf-ops.test.mjs',
 'tests/unit/core.test.ts',
 'tests/backup/restore.test.mjs'
]
const IGNORED = [
 // Not tests
 'control.ts',
 'github.ts',
 'runtime.ts',
 'orbit-actions.js',
 'sandbox-test.mjs',
 'sandbox-browser-test.mjs',
 'README.md',
 'client.tsx',
 'view.test.tsx',
 'legacy.test.js',
 'backup/restore.mjs',
 'monitor/guard.mjs',
 'scripts/checks.mjs',
 'src/engine/core.ts',
 // Smoke scripts, wherever they are
 'backup-smoke.mjs',
 'chat-smoke.mjs',
 'deployments-smoke.mjs',
 'desktop-smoke.mjs',
 'pictures-smoke.mjs',
 'ui-smoke.mjs',
 'visualizer-smoke.mjs',
 'monitor/studio-smoke.mjs',
 'tests/e2e/ui-smoke.mjs',
 'tests/e2e/chat-smoke.test.mjs',
 'smoke.test.mjs',
 // Dependencies, VCS, state, worktrees, generated and build output
 'node_modules/zod/src/v3/tests/base.test.ts',
 'node_modules/@xyflow/system/src/utils/graph.test.ts',
 'src/node_modules/pkg/index.test.ts',
 'backup/node_modules/x.test.mjs',
 '.git/hooks/pre-commit.test.mjs',
 '.git/worktrees/abc/x.test.ts',
 '.state/db.test.ts',
 '.state-cloud/orbit-bundle.test.mjs',
 '.state-chat-1234/x.test.ts',
 '.state-nexus/y.test.mjs',
 'src/state/store.test.ts',
 'tests/state-fixture/x.test.ts',
 'monitor/.state-local/x.test.mjs',
 '.wrangler/tmp/bundle.test.mjs',
 '.worktrees/run/control.test.ts',
 'worktrees/run/control.test.ts',
 'src/worktree/x.test.ts',
 'tests/Worktrees/x.test.ts',
 'dist/assets/index.test.mjs',
 'build/out.test.ts',
 'src/generated/api.test.ts',
 'engine/build/x.test.ts',
 'tests/coverage/x.test.ts',
 'src/.cache/c.test.ts',
 'tests/.tmp/t.test.mjs',
 'scripts/Node_Modules/x.test.mjs',
 // Folders that are not explicit source roots
 'docs/a.test.ts',
 'misc/deep/x.test.mjs',
 'public/x.test.ts',
 'vendor/v.test.ts'
]
/** @param {Iterable<string>} list */
const sorted = list => [...list].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))

test('discovers root, backup, monitor, scripts and nested src/engine/integrations/tests tests only', () => {
 const {listDir} = memory(ROOT, [...KEPT, ...IGNORED])
 assert.deepEqual(discoverTests(ROOT, listDir), sorted(KEPT))
})

test('root control, github and runtime tests are always included when present', () => {
 const {listDir} = memory(ROOT, ['control.test.ts', 'github.test.ts', 'runtime.test.ts', 'control.ts', 'ui-smoke.mjs'])
 assert.deepEqual(discoverTests(ROOT, listDir), ['control.test.ts', 'github.test.ts', 'runtime.test.ts'])
 const full = discoverTests(ROOT, memory(ROOT, [...KEPT, ...IGNORED]).listDir)
 for (const name of ['control.test.ts', 'github.test.ts', 'runtime.test.ts']) assert.ok(full.includes(name), name)
})

test('the repository root is not searched recursively outside the source roots', () => {
 const {listDir, calls} = memory(ROOT, ['a.test.ts', 'docs/b.test.ts', 'misc/c.test.mjs', 'backup/d.test.mjs'])
 assert.deepEqual(discoverTests(ROOT, listDir), ['a.test.ts', 'backup/d.test.mjs'])
 assert.deepEqual(calls, [ROOT, ROOT + '/backup'])
})

test('never lists excluded, state, worktree, generated or dot folders', () => {
 const {listDir, calls} = memory(ROOT, [...KEPT, ...IGNORED])
 const result = discoverTests(ROOT, listDir)
 const blocked = new Set(EXCLUDED_DIRS)
 for (const dir of calls) {
  for (const part of dir
   .slice(ROOT.length + 1)
   .split('/')
   .filter(Boolean)) {
   const lower = part.toLowerCase()
   assert.ok(!lower.startsWith('.'), 'entered dot folder ' + dir)
   assert.ok(!blocked.has(lower), 'entered excluded folder ' + dir)
   assert.ok(!/^state[-_.]/.test(lower), 'entered state folder ' + dir)
  }
 }
 for (const file of result) {
  assert.doesNotMatch(file, /(^|\/)(node_modules|dist|build|generated|state|worktrees?|coverage)(\/|$)/i)
  assert.doesNotMatch(file, /(^|\/)\./)
 }
 for (const name of ['node_modules', 'dist', 'build', 'generated', 'state', 'worktree', 'worktrees']) assert.ok(blocked.has(name), name)
})

test('smoke scripts are never treated as tests', () => {
 const smoke = IGNORED.filter(file => /smoke/i.test(file))
 assert.ok(smoke.length >= 8)
 const {listDir} = memory(ROOT, [...smoke, 'control.test.ts'])
 assert.deepEqual(discoverTests(ROOT, listDir), ['control.test.ts'])
})

test('does not follow symbolic links, junctions or special entries', () => {
 const {listDir, calls} = memory(ROOT, ['backup/backup.test.mjs', 'tests/unit/a.test.ts'], {
  links: ['src', 'linked.test.ts', 'backup/linked', 'tests/junction', 'tests/unit/link.test.ts'],
  others: ['monitor/pipe.test.mjs']
 })
 assert.deepEqual(discoverTests(ROOT, listDir), ['backup/backup.test.mjs', 'tests/unit/a.test.ts'])
 assert.ok(!calls.some(dir => /\/(src|linked|junction)$/.test(dir)))
})

test('ordering is deterministic and duplicates are removed', () => {
 const files = [...KEPT, ...IGNORED]
 const forward = discoverTests(ROOT, memory(ROOT, files).listDir)
 const reversed = discoverTests(ROOT, memory(ROOT, [...files].reverse(), {reverse: true}).listDir)
 const doubled = discoverTests(ROOT, memory(ROOT, files, {duplicate: true}).listDir)
 assert.deepEqual(reversed, forward)
 assert.deepEqual(doubled, forward)
 assert.deepEqual(forward, sorted(forward))
 assert.equal(new Set(forward).size, forward.length)
 // Plain code unit order, independent of locale: upper case before lower case, '-' before '.'.
 const {listDir} = memory(ROOT, ['b.test.ts', 'B.test.ts', 'a-b.test.ts', 'a.test.ts'])
 assert.deepEqual(discoverTests(ROOT, listDir), ['B.test.ts', 'a-b.test.ts', 'a.test.ts', 'b.test.ts'])
})

test('Windows roots and backslash paths produce forward-slash results', () => {
 const root = 'C:\\Users\\Admin\\Agent Dashboard\\'
 const files = [
  'control.test.ts',
  'backup\\backup.test.mjs',
  'src\\features\\map\\map.test.ts',
  'tests\\unit\\core.test.ts',
  'node_modules\\x\\y.test.ts',
  '.state-cloud\\z.test.mjs'
 ]
 const {listDir, calls} = memory(root, files)
 assert.deepEqual(discoverTests(root, listDir), ['backup/backup.test.mjs', 'control.test.ts', 'src/features/map/map.test.ts', 'tests/unit/core.test.ts'])
 assert.equal(calls[0], 'C:/Users/Admin/Agent Dashboard')
 for (const dir of calls) assert.ok(!dir.includes('\\'), dir)
 // A drive root keeps its slash so it is never read as the drive's current folder.
 const drive = memory('C:', ['a.test.ts', 'src\\b.test.ts'])
 assert.deepEqual(discoverTests('C:\\', drive.listDir), ['a.test.ts', 'src/b.test.ts'])
 assert.deepEqual(drive.calls, ['C:/', 'C:/src'])
})

test('unsafe entry names are ignored', () => {
 /** @type {ListDirectory} */
 const listDir = dir =>
  dir === ROOT
   ? [
      {name: '..', kind: 'dir'},
      {name: '.', kind: 'dir'},
      {name: '', kind: 'file'},
      {name: 'src\\x.test.ts', kind: 'file'},
      {name: 'src/y.test.ts', kind: 'file'},
      {name: 'ok.test.ts', kind: 'file'},
      null
     ]
   : assert.fail('listed ' + dir)
 assert.deepEqual(discoverTests(ROOT, listDir), ['ok.test.ts'])
})

test('returns an empty list when nothing qualifies', () => {
 assert.deepEqual(discoverTests(ROOT, memory(ROOT, []).listDir), [])
 assert.deepEqual(
  discoverTests(ROOT, () => null),
  []
 )
 const {listDir} = memory(ROOT, ['ui-smoke.mjs', 'control.ts', 'docs/a.test.ts', 'node_modules/b.test.ts', '.state-cloud/c.test.mjs'])
 assert.deepEqual(discoverTests(ROOT, listDir), [])
})

test('depth, entry and file counts are bounded', () => {
 const deep = 'src/' + Array.from({length: 12}, (_, i) => 'd' + i).join('/') + '/deep.test.ts'
 assert.throws(() => discoverTests(ROOT, memory(ROOT, [deep]).listDir), /folder levels/)
 assert.deepEqual(discoverTests(ROOT, memory(ROOT, [deep]).listDir, {maxDepth: 13}), [deep])
 const many = Array.from({length: 30}, (_, i) => 'tests/t' + i + '.test.ts')
 assert.throws(() => discoverTests(ROOT, memory(ROOT, many).listDir, {maxFiles: 10}), /more than 10 test files/)
 assert.throws(() => discoverTests(ROOT, memory(ROOT, many).listDir, {maxEntries: 10}), /10 directory entries/)
 assert.equal(discoverTests(ROOT, memory(ROOT, many).listDir).length, 30)
})

test('source roots are explicit', () => {
 assert.deepEqual([...SOURCE_ROOTS].sort(), ['backup', 'engine', 'integrations', 'monitor', 'scripts', 'src', 'tests'])
})

test('the real repository lists this file and nothing excluded', () => {
 const files = discoverTests()
 assert.ok(files.includes('scripts/checks.test.mjs'))
 assert.deepEqual(files, sorted(new Set(files)))
 for (const file of files) {
  assert.match(file, /\.test\.(ts|mjs)$/)
  assert.ok(!file.includes('\\'), file)
  assert.doesNotMatch(file, /smoke/i)
  assert.doesNotMatch(file, /(^|\/)(node_modules|dist|build|generated|state|worktrees?)(\/|$)|(^|\/)\./i)
 }
})

test('a missing folder or a file lists as empty', () => {
 const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'orbit-checks-'))
 try {
  const file = path.join(dir, 'file.txt')
  fs.writeFileSync(file, '')
  assert.deepEqual(listDirectory(dir), [{name: 'file.txt', kind: 'file'}])
  assert.deepEqual(listDirectory(path.join(dir, 'missing')), [])
  assert.deepEqual(listDirectory(file), [])
 } finally {
  fs.rmSync(dir, {recursive: true, force: true})
 }
})

test('a failed discovery prints its reason and exits with 2', async t => {
 const root = fs.mkdtempSync(path.join(os.tmpdir(), 'orbit-checks-'))
 try {
  const deep = 'src/d0/d1/d2/d3/d4/d5/d6/d7/d8/d9/d10/d11'
  fs.mkdirSync(path.join(root, deep), {recursive: true})
  const logged = t.mock.method(console, 'error', () => {})
  assert.equal(await main(['--list'], root), 2)
  assert.deepEqual(
   logged.mock.calls.map(call => call.arguments),
   [['checks: test discovery failed: Test discovery exceeded 12 folder levels at ' + deep + '.']]
  )
 } finally {
  fs.rmSync(root, {recursive: true, force: true})
 }
})
