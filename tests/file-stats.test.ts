import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {setImmediate as tick} from 'node:timers/promises'
import {
 parseNumstat,
 parseList,
 safePath,
 collectFileStats,
 authorizedWorktree,
 fileStatsTracker,
 type Exec,
 type ExecOptions,
 type FileStat
} from '../engine/workspace/file-stats.ts'

// No Git process is started. Execution is mocked and only temporary fixture files are inspected.
const base = 'a'.repeat(40)
function folder(t: any) {
 // Canonical path, so short or linked temporary folder names cannot affect containment checks.
 const dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'orbit-stats-')))
 t.after(() => fs.rmSync(dir, {recursive: true, force: true}))
 return dir
}
type Call = {args: string[]; options: ExecOptions}
function mock(responses: {diff?: any; list?: any; measure?: (name: string) => any}) {
 const calls: Call[] = []
 const exec: Exec = async (args, options) => {
  calls.push({args, options})
  if (args.includes('ls-files')) return typeof responses.list === 'function' ? responses.list() : (responses.list ?? {code: 0, stdout: '', truncated: false})
  if (args.includes('--no-index')) {
   // A measurement always names the untracked file last.
   const name = args.at(-1)
   return responses.measure && name !== undefined ? responses.measure(name) : {code: 1, stdout: '', truncated: false}
  }
  return typeof responses.diff === 'function' ? responses.diff() : (responses.diff ?? {code: 0, stdout: '', truncated: false})
 }
 return {exec, calls}
}
const ok = (stdout: string) => ({code: 0, stdout, truncated: false})

test('numstat parsing handles binary, deleted, renamed and unusual names without guessing', () => {
 const output =
  [
   '4\t1\tsrc/app.ts',
   '-\t-\timages/logo.png',
   '0\t7\tremoved.md',
   '2\t2\tdir with space/file name.ts',
   '2\t2\tdir with space/tab\tname.ts', // Control characters are intentionally hidden.
   '5\t0\tÜnïcødé/日本.txt',
   '1\t1\t',
   'old/name.ts',
   'new/name.ts',
   '9\t9\t' + '9'.repeat(30) + '.ts'
  ].join('\0') + '\0'
 assert.deepEqual(parseNumstat(output), [
  {path: 'src/app.ts', added: 4, removed: 1},
  {path: 'images/logo.png', added: null, removed: null},
  {path: 'removed.md', added: 0, removed: 7},
  {path: 'dir with space/file name.ts', added: 2, removed: 2},
  {path: 'Ünïcødé/日本.txt', added: 5, removed: 0},
  {path: 'new/name.ts', added: 1, removed: 1},
  {path: '9'.repeat(30) + '.ts', added: 9, removed: 9}
 ])
 // Counts beyond a safe integer are unknown, never clamped or zero.
 assert.deepEqual(parseNumstat('99999999999999999999\t0\tx.ts\0'), [{path: 'x.ts', added: null, removed: 0}])
 assert.deepEqual(parseNumstat(''), [])
})

test('unsafe, absolute, repository-internal and duplicate paths are omitted', () => {
 const names = [
  '../escape.ts',
  '/abs.ts',
  'C:/abs.ts',
  'c:rel.ts',
  'a\\b.ts',
  '.git/config',
  'sub/.GIT/hooks',
  'a//b',
  './a',
  'line\nbreak.ts',
  'tab\tname.ts',
  'bidi\u202e.ts',
  'bad\uFFFD.ts',
  'x'.repeat(1025)
 ]
 for (const name of names) assert.equal(safePath(name), false, name)
 assert.equal(safePath('.github/workflows/ci.yml'), true)
 assert.equal(safePath('.gitignore'), true)
 const output = names.map(n => '1\t1\t' + n).join('\0') + '\x001\t2\tkeep.ts\x00' + '3\t4\tkeep.ts\x00'
 assert.deepEqual(parseNumstat(output), [{path: 'keep.ts', added: 1, removed: 2}])
 assert.deepEqual(parseList('a.ts\0../b.ts\0.git/x\0a.ts\0'), ['a.ts'])
})

test('truncated output keeps only complete records and malformed output fails', () => {
 assert.deepEqual(parseNumstat('1\t1\ta.ts\x002\t0\tb.t', true), [{path: 'a.ts', added: 1, removed: 1}])
 assert.deepEqual(parseNumstat('1\t1\ta.ts\x001\t1\t\x00old.ts\x00', true), [{path: 'a.ts', added: 1, removed: 1}])
 assert.deepEqual(parseList('a.ts\0b.t', true), ['a.ts'])
 assert.throws(() => parseNumstat('1\t1\ta.ts'), /Unterminated/)
 assert.throws(() => parseNumstat('garbage\0'), /Unexpected/)
 assert.throws(() => parseNumstat('1\t1\t\0old.ts\0'), /Incomplete/)
 assert.throws(() => parseList('a.ts'), /Unterminated/)
})

test('collection compares with the base, measures only safe untracked files and keeps unknown counts null', async t => {
 const dir = folder(t)
 fs.writeFileSync(path.join(dir, 'new.txt'), 'a\nb\nc\n')
 fs.writeFileSync(path.join(dir, 'big.bin'), 'x'.repeat(100))
 fs.mkdirSync(path.join(dir, 'folder'))
 const {exec, calls} = mock({
  diff: ok(
   [
    '4\t1\tsrc/app.ts',
    '-\t-\timages/logo.png',
    '0\t7\tremoved.md',
    '2\t2\tdir with space/file name.ts',
    '2\t2\tdir with space/tab\tname.ts',
    '1\t0\t../escape.ts',
    '3\t3\t.git/config'
   ].join('\0') + '\0'
  ),
  list: ok('new.txt\0big.bin\0folder\0missing.txt\0src/app.ts\0'),
  measure: name => (name === 'new.txt' ? {code: 1, stdout: '3\t0\tnew.txt\0', truncated: false} : assert.fail('Unexpected read of ' + name))
 })
 const stats = await collectFileStats(dir, base, {exec, limits: {untrackedBytes: 50}})
 assert.deepEqual(stats, [
  {path: 'big.bin', added: null, removed: null},
  {path: 'dir with space/file name.ts', added: 2, removed: 2},
  {path: 'folder', added: null, removed: null},
  {path: 'images/logo.png', added: null, removed: null},
  {path: 'missing.txt', added: null, removed: null},
  {path: 'new.txt', added: 3, removed: 0},
  {path: 'removed.md', added: 0, removed: 7},
  {path: 'src/app.ts', added: 4, removed: 1}
 ])
 const [diff, list, measure] = calls
 assert.equal(calls.length, 3)
 for (const call of calls) {
  assert.equal(call.options.cwd, dir)
  assert.ok(call.options.timeout > 0 && call.options.timeout <= 8000)
  assert.ok(call.options.maxBuffer > 0 && call.options.maxBuffer <= 512 * 1024)
  assert.deepEqual(call.args.slice(0, 2), ['--no-optional-locks', '-c'])
  assert.ok(call.args.includes('core.fsmonitor=false'))
 }
 for (const flag of ['diff', '--numstat', '-z', '--no-renames', '--no-ext-diff', '--no-textconv', '--no-relative']) assert.ok(diff.args.includes(flag), flag)
 assert.deepEqual(diff.args.slice(-2), [base, '--'])
 assert.ok(!diff.args.includes('--cached'))
 assert.deepEqual(list.args.slice(-5), ['ls-files', '--others', '--exclude-standard', '-z', '--'])
 assert.deepEqual(measure.args.slice(-3), ['--', '/dev/null', 'new.txt'])
 assert.ok(measure.args.includes('--no-ext-diff') && measure.args.includes('--no-textconv'))
 assert.ok(measure.options.maxBuffer <= 4096)
})

test('binary or unmeasurable new files stay unknown, never zero', async t => {
 const dir = folder(t)
 for (const name of ['image.bin', 'weird.txt', 'fail.txt']) fs.writeFileSync(path.join(dir, name), 'data')
 const {exec} = mock({
  list: ok('fail.txt\0image.bin\0weird.txt\0'),
  measure: name =>
   name === 'image.bin'
    ? {code: 1, stdout: '-\t-\timage.bin\0', truncated: false}
    : name === 'weird.txt'
      ? {code: 1, stdout: '1\t0\ta\x001\t0\tb\x00', truncated: false}
      : {code: 128, stdout: '', truncated: false}
 })
 assert.deepEqual(await collectFileStats(dir, base, {exec}), [
  {path: 'fail.txt', added: null, removed: null},
  {path: 'image.bin', added: null, removed: null},
  {path: 'weird.txt', added: null, removed: null}
 ])
})

test('symbolic links are never measured', async t => {
 const dir = folder(t),
  outside = folder(t)
 fs.writeFileSync(path.join(outside, 'secret.txt'), 'private')
 try {
  fs.symlinkSync(path.join(outside, 'secret.txt'), path.join(dir, 'link.txt'), 'file')
 } catch {
  t.skip('Symbolic links are unavailable for this account')
  return
 }
 const {exec, calls} = mock({list: ok('link.txt\0'), measure: () => assert.fail('Link target read')})
 assert.deepEqual(await collectFileStats(dir, base, {exec}), [{path: 'link.txt', added: null, removed: null}])
 assert.equal(calls.filter(c => c.args.includes('--no-index')).length, 0)
})

test('a directory junction outside the worktree is never measured', async t => {
 const dir = folder(t),
  outside = folder(t)
 fs.writeFileSync(path.join(outside, 'secret.txt'), 'private')
 fs.symlinkSync(outside, path.join(dir, 'linked'), process.platform === 'win32' ? 'junction' : 'dir')
 const {exec, calls} = mock({list: ok('linked/secret.txt\0'), measure: () => assert.fail('Link target read')})
 assert.deepEqual(await collectFileStats(dir, base, {exec}), [{path: 'linked/secret.txt', added: null, removed: null}])
 assert.equal(calls.filter(c => c.args.includes('--no-index')).length, 0)
})

test('file, untracked and concurrency limits bound the work', async t => {
 const dir = folder(t)
 const names = Array.from({length: 6}, (_, i) => 'n' + i + '.txt')
 for (const name of names) fs.writeFileSync(path.join(dir, name), 'x\n')
 let active = 0,
  peak = 0
 const {exec, calls} = mock({
  list: ok(names.join('\0') + '\0'),
  measure: async (name: string) => {
   active++
   peak = Math.max(peak, active)
   await tick()
   await tick()
   active--
   return {code: 1, stdout: '1\t0\t' + name + '\0', truncated: false}
  }
 })
 const all = await collectFileStats(dir, base, {exec, limits: {concurrency: 2}})
 assert.equal(all.length, 6)
 assert.ok(all.every(s => s.added === 1 && s.removed === 0))
 assert.ok(peak <= 2 && peak > 0)
 calls.length = 0
 const sampled = await collectFileStats(dir, base, {exec, limits: {untracked: 2}})
 assert.deepEqual(
  sampled.map(s => s.added),
  [1, 1, null, null, null, null]
 )
 assert.equal(calls.filter(c => c.args.includes('--no-index')).length, 2)
 const few = await collectFileStats(dir, base, {
  exec: mock({diff: ok('1\t1\tz.ts\0'), list: ok(names.join('\0') + '\0'), measure: name => ({code: 1, stdout: '1\t0\t' + name + '\0', truncated: false})})
   .exec,
  limits: {files: 3}
 })
 assert.deepEqual(
  few.map(s => s.path),
  ['n0.txt', 'n1.txt', 'z.ts']
 )
 const truncated = await collectFileStats(dir, base, {exec: mock({diff: {code: null, stdout: '1\t1\ta.ts\x002\t0\tb.t', truncated: true}}).exec})
 assert.deepEqual(truncated, [{path: 'a.ts', added: 1, removed: 1}])
})

test('failures and unsafe inputs reject without running Git or inventing values', async t => {
 const dir = folder(t)
 const {exec, calls} = mock({})
 await assert.rejects(collectFileStats(dir, 'HEAD', {exec}), /Invalid base/)
 await assert.rejects(collectFileStats(dir, '--output=x', {exec}), /Invalid base/)
 await assert.rejects(collectFileStats('relative/dir', base, {exec}), /Worktree unavailable/)
 assert.equal(calls.length, 0)
 await assert.rejects(collectFileStats(dir, base, {exec: mock({diff: {code: 128, stdout: '', truncated: false}}).exec}), /unavailable/)
 await assert.rejects(collectFileStats(dir, base, {exec: mock({list: {code: 128, stdout: '', truncated: false}}).exec}), /unavailable/)
 await assert.rejects(collectFileStats(dir, base, {exec: mock({diff: () => Promise.reject(Error('timeout'))}).exec}), /timeout/)
 await assert.rejects(collectFileStats(dir, base, {exec: mock({diff: ok('nonsense\0')}).exec}), /Unexpected/)
 const control = new AbortController()
 control.abort()
 await assert.rejects(collectFileStats(dir, base, {exec, signal: control.signal}))
 assert.equal(calls.length, 0)
})

test('only ORBIT linked builder worktrees are authorized', async t => {
 const tmp = folder(t)
 const id = '12345678-1234-1234-1234-123456789abc'
 const root = path.join(tmp, 'project'),
  worktrees = path.join(tmp, 'worktrees'),
  slot = path.join(worktrees, id)
 fs.mkdirSync(path.join(root, '.git', 'worktrees', id), {recursive: true})
 fs.mkdirSync(slot, {recursive: true})
 fs.writeFileSync(path.join(slot, '.git'), 'gitdir: fixture')
 const r = {role: 'Builder', id, branch: 'orbit/' + id, base, dir: slot}
 const check = (changes: any) => authorizedWorktree(root, {...r, ...changes}, worktrees)
 assert.equal(await check({}), slot)
 for (const changes of [
  {cleaned: true},
  {role: 'Reviewer'},
  {branch: 'main'},
  {id: '../x'},
  {base: 'HEAD'},
  {dir: root},
  {dir: path.join(tmp, id)},
  {dir: 'relative'}
 ])
  assert.equal(await check(changes), null, JSON.stringify(changes))
 assert.equal(await authorizedWorktree(slot, r, worktrees), null)
 assert.equal(await authorizedWorktree(path.join(tmp, 'other'), r, worktrees), null)
 fs.rmSync(path.join(slot, '.git'))
 fs.mkdirSync(path.join(slot, '.git'))
 assert.equal(await check({}), null)
})

function controlled() {
 const pending: {dir: string; signal: AbortSignal; resolve: (v: FileStat[]) => void; reject: (e: Error) => void}[] = []
 const collect = (dir: string, _base: string, signal: AbortSignal) => {
  const {promise, resolve, reject} = Promise.withResolvers<FileStat[]>()
  pending.push({dir, signal, resolve, reject})
  return promise
 }
 return {pending, collect}
}
const run = (extra: any = {}): any => ({role: 'Builder', dir: 'C:\\fixture', base, ...extra})
const settle = async () => {
 for (let i = 0; i < 5; i++) await tick()
}

test('live samples refresh changed counts for unchanged names and keep values after failures', async () => {
 const {pending, collect} = controlled()
 const changes: any[] = []
 const tracker = fileStatsTracker({collect, authorize: async (_root, r) => (r.cleaned ? null : r.dir), onChange: r => changes.push(r)})
 const r = run()
 assert.equal(tracker.sample('root', r), true)
 await settle()
 assert.equal(tracker.sample('root', r), false, 'no overlapping sample for one run')
 assert.equal(pending.length, 1)
 pending[0].resolve([
  {path: 'a.ts', added: 1, removed: 0},
  {path: 'logo.png', added: null, removed: null}
 ])
 await settle()
 assert.deepEqual(r.fileStats, [
  {path: 'a.ts', added: 1, removed: 0},
  {path: 'logo.png', added: null, removed: null}
 ])
 assert.equal(changes.length, 1)
 assert.equal(tracker.sample('root', r), true)
 await settle()
 pending[1].resolve([
  {path: 'a.ts', added: 5, removed: 2},
  {path: 'logo.png', added: null, removed: null}
 ])
 await settle()
 assert.deepEqual(r.fileStats[0], {path: 'a.ts', added: 5, removed: 2})
 assert.equal(r.fileStats[1].added, null)
 assert.equal(changes.length, 2)
 tracker.sample('root', r)
 await settle()
 pending[2].resolve([
  {path: 'a.ts', added: 5, removed: 2},
  {path: 'logo.png', added: null, removed: null}
 ])
 await settle()
 assert.equal(changes.length, 2, 'identical values do not trigger a save')
 tracker.sample('root', r)
 await settle()
 pending[3].reject(Error('transient'))
 await settle()
 assert.deepEqual(r.fileStats[0], {path: 'a.ts', added: 5, removed: 2})
 tracker.sample('root', r)
 await settle()
 pending[4].resolve([{path: '../private.ts', added: 1, removed: 1}, {path: 'b.ts', added: -1, removed: 1.5} as any])
 await settle()
 assert.deepEqual(r.fileStats, [{path: 'b.ts', added: null, removed: null}])
 tracker.stop()
})

test('final capture supersedes stale samples and later results never overwrite it', async () => {
 const {pending, collect} = controlled()
 const tracker = fileStatsTracker({collect, authorize: async (_root, r) => (r.cleaned ? null : r.dir), deadline: 1000})
 const r = run({fileStats: [{path: 'old.ts', added: 1, removed: 1}]})
 tracker.sample('root', r)
 await settle()
 const final = tracker.finalize('root', r)
 await settle()
 assert.equal(pending[0].signal.aborted, true)
 pending[0].resolve([{path: 'stale.ts', added: 9, removed: 9}])
 await settle()
 assert.equal(tracker.sample('root', r), false, 'sampling is sealed during the final capture')
 assert.equal(pending.length, 2)
 pending[1].resolve([{path: 'final.ts', added: 3, removed: 0}])
 await final
 assert.deepEqual(r.fileStats, [{path: 'final.ts', added: 3, removed: 0}])
 // Cleanup removes the worktree. The last values remain and nothing samples it again.
 r.cleaned = true
 tracker.sample('root', r)
 await settle()
 assert.equal(pending.length, 2)
 assert.deepEqual(r.fileStats, [{path: 'final.ts', added: 3, removed: 0}])
 tracker.stop()
})

test('results that arrive after cleanup or for another run are discarded', async () => {
 const {pending, collect} = controlled()
 const tracker = fileStatsTracker({collect, authorize: async (_root, r) => r.dir})
 const first = run({fileStats: [{path: 'kept.ts', added: 2, removed: 0}]}),
  second = run({dir: 'C:\\other'})
 tracker.sample('root', first)
 tracker.sample('root', second)
 await settle()
 first.cleaned = true
 pending[0].resolve([{path: 'kept.ts', added: 0, removed: 0}])
 pending[1].resolve([{path: 'second.ts', added: 1, removed: 0}])
 await settle()
 assert.deepEqual(first.fileStats, [{path: 'kept.ts', added: 2, removed: 0}])
 assert.deepEqual(second.fileStats, [{path: 'second.ts', added: 1, removed: 0}])
 const moved = run()
 tracker.sample('root', moved)
 await settle()
 moved.dir = 'C:\\elsewhere'
 pending[2].resolve([{path: 'x.ts', added: 1, removed: 1}])
 await settle()
 assert.equal(moved.fileStats, undefined)
 tracker.stop()
})

test('final capture is bounded when collection hangs and late results are ignored', async () => {
 const {pending, collect} = controlled()
 const tracker = fileStatsTracker({collect, authorize: async (_root, r) => r.dir, deadline: 20})
 const r = run({fileStats: [{path: 'a.ts', added: 1, removed: 0}]})
 const started = Date.now()
 await tracker.finalize('root', r)
 assert.ok(Date.now() - started < 2000)
 assert.equal(pending[0].signal.aborted, true)
 pending[0].resolve([{path: 'late.ts', added: 1, removed: 0}])
 await settle()
 assert.deepEqual(r.fileStats, [{path: 'a.ts', added: 1, removed: 0}])
 assert.equal(tracker.sample('root', r), true, 'sampling resumes for a retained worktree')
 tracker.stop()
})

test('sampling concurrency is capped, queued refreshes run later and stop discards work', async () => {
 const {pending, collect} = controlled()
 const tracker = fileStatsTracker({collect, authorize: async (_root, r) => r.dir, active: 1})
 const a = run(),
  b = run({dir: 'C:\\b'}),
  c = run({dir: 'C:\\c'})
 assert.equal(tracker.sample('root', a), true)
 assert.equal(tracker.sample('root', b), false)
 assert.equal(tracker.sample('root', c, true), false)
 await settle()
 assert.equal(pending.length, 1)
 pending[0].resolve([])
 await settle()
 assert.deepEqual(a.fileStats, [], 'a known empty result differs from unknown')
 assert.equal(pending.length, 2)
 assert.equal(pending[1].dir, 'C:\\c')
 tracker.stop()
 assert.equal(pending[1].signal.aborted, true)
 pending[1].resolve([{path: 'c.ts', added: 1, removed: 0}])
 await settle()
 assert.equal(c.fileStats, undefined)
 assert.equal(tracker.sample('root', b), false)
 await tracker.finalize('root', b)
 assert.equal(pending.length, 2)
})

test('unauthorized runs are never collected', async () => {
 const {pending, collect} = controlled()
 const tracker = fileStatsTracker({collect, authorize: async () => null})
 const r = run()
 tracker.sample('root', r)
 await tracker.finalize('root', r)
 assert.equal(pending.length, 0)
 assert.equal(r.fileStats, undefined)
 tracker.stop()
})
