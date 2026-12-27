import {execFile} from 'node:child_process'
import {launchCodex} from '../providers/codex.mjs'
import {randomUUID} from 'node:crypto'
import {existsSync, realpathSync} from 'node:fs'
import {realpath, unlink} from 'node:fs/promises'
import {homedir} from 'node:os'
import path from 'node:path'
import {promisify} from 'node:util'
import {startGate} from './start-gate.ts'

export type IntegrationOptions = {
 mode: 'direct' | 'verified' | 'manual'
 check: string
 approve?: boolean
 /** Runs the check before a manual candidate waits for the owner, instead of only after the approval. */
 checkFirst?: boolean
 review?: (cwd: string) => Promise<void>
 executeCheck?: typeof runCheck
 onCandidate?: (cwd: string) => void | Promise<void>
 beforeAdvance?: () => Promise<void>
 log: (text: string) => void
 signal?: AbortSignal
}

const run = promisify(execFile)
const windows = process.platform === 'win32'
const gitExe = windows ? 'git.exe' : 'git'
const diffLimit = 1024 * 1024
const shortened = '\n[Diff truncated. Inspect the remaining files in Git.]\n'
const env = {...process.env, GIT_TERMINAL_PROMPT: '0', GIT_MERGE_AUTOEDIT: 'no'}
// A server started from a Git hook must never inherit the hook's repository/index.
for (const key of ['GIT_DIR', 'GIT_COMMON_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'GIT_OBJECT_DIRECTORY', 'GIT_PREFIX']) {
 delete (env as NodeJS.ProcessEnv)[key]
}

// Git writes the record of a new worktree in steps, and a command that looks through all records fails on one that is half
// written. So the commands that add, remove or look through worktrees take turns in each repository. Work inside a turn must
// not run one of them or take a turn itself, because it would wait for its own end.
const turns = new Map<string, Promise<void>>()
async function inTurn<T>(root: string, work: () => Promise<T>): Promise<T> {
 const before = turns.get(root)
 const {promise, resolve} = Promise.withResolvers<void>()
 turns.set(root, promise)
 await before
 try {
  return await work()
 } finally {
  if (turns.get(root) === promise) turns.delete(root)
  resolve()
 }
}

function git(cwd: string, ...args: string[]): Promise<string> {
 return args[0] === 'worktree' || args[0] === 'branch' ? inTurn(cwd, () => execute(cwd, args)) : execute(cwd, args)
}

async function execute(cwd: string, args: string[]): Promise<string> {
 const patch = args[0] === 'diff' && args.includes('--patch')
 try {
  const {stdout} = await run(gitExe, ['-c', 'color.ui=false', ...args], {
   cwd,
   env,
   windowsHide: true,
   encoding: 'utf8',
   timeout: 120000,
   maxBuffer: patch ? diffLimit : 8 * 1024 * 1024
  })
  return patch ? stdout : stdout.trimEnd()
 } catch (e: any) {
  if (patch && e.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER') return e.stdout + shortened
  if (args.includes('--no-index') && e.code === 1) return e.stdout
  // merge-tree emits a machine-readable list of conflicted paths on stdout.
  if (args[0] === 'merge-tree' && e.code === 1) {
   const conflicts = (e.stdout || '').split(/\r?\n/).slice(1).filter(Boolean)
   const paths = conflicts.length ? ' in ' + conflicts.join(', ') : ''
   throw Object.assign(Error('CONFLICT' + paths + '. The builder worktree was retained.'), {conflicts})
  }
  const detail = [e.stderr, e.stdout].filter(Boolean).join('\n').trim().slice(-3000)
  throw Error(detail || (e.killed ? 'Git timed out' : e.message))
 }
}

function oid(value: string) {
 if (!/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(value)) throw Error('Invalid Git commit')
 return value
}
function worktree(id: string) {
 if (!/^[\da-f-]{36}$/i.test(id)) throw Error('Invalid run ID')
 const local = process.env.LOCALAPPDATA || path.join(homedir(), '.local', 'share')
 return path.join(process.env.ORBIT_WORKTREES || path.join(local, 'Orbit', 'worktrees'), id)
}
function sameDir(a: string, b: string) {
 return path.relative(realpathSync.native(a), realpathSync.native(b)) === ''
}

async function inspect(dir: string) {
 const [info, ref] = await Promise.all([
  git(dir, 'rev-parse', '--path-format=absolute', '--show-toplevel', '--git-common-dir', '--git-dir', '--verify', 'HEAD'),
  git(dir, 'rev-parse', '--abbrev-ref', 'HEAD')
 ])
 const [top, common, metadata, head] = info.split(/\r?\n/)
 if (!top || !sameDir(dir, top)) throw Error('Project must be a Git root with a commit')
 for (const marker of ['MERGE_HEAD', 'CHERRY_PICK_HEAD', 'REVERT_HEAD', 'rebase-merge', 'rebase-apply', 'BISECT_LOG', 'sequencer']) {
  if (existsSync(path.join(metadata, marker))) throw Error('Finish the current Git operation first in ' + dir)
 }
 return {branch: ref, common, head: oid(head)}
}

/** The files of a checkout that are changed, or new and not ignored, as Git lists them. Empty when there are none. */
export async function dirty(dir: string) {
 return git(dir, 'status', '--porcelain', '--untracked-files=normal', '--ignore-submodules=none')
}
/** The new files of a checkout that Git does not ignore. The next commit of a builder would include them. */
export async function newFiles(dir: string) {
 return (await git(dir, 'ls-files', '--others', '--exclude-standard', '-z')).split('\0').filter(Boolean)
}
/** Removes the new files of a checkout that are not in known. A file that is in use, or behind a link that leads elsewhere, stays. */
export async function removeNew(dir: string, known: string[]) {
 const before = new Set(known)
 const root = await realpath(dir)
 const removed: string[] = [],
  left: string[] = []
 for (const name of (await newFiles(dir)).filter(file => !before.has(file))) {
  try {
   const file = path.join(root, name)
   const folder = path.dirname(file)
   if ((await realpath(folder)).toLowerCase() !== folder.toLowerCase()) throw Error('Behind a link')
   await unlink(file)
   removed.push(name)
  } catch {
   left.push(name)
  }
 }
 return {removed, left}
}
// A merge writes its files into the project folder one after another. This check and the merges below take turns, so a
// half written merge never counts as changes of the owner. The repository lock of the controller is no help here: it would
// keep a starting builder waiting for every check and review of the run ahead.
async function target(root: string) {
 const [info, changes] = await Promise.all([inspect(root), dirty(root)])
 if (info.branch === 'HEAD') throw Error('Check out a target branch first')
 if (changes) throw Error('Commit or stash project changes first')
 return info
}
async function builder(root: string, r: any) {
 if (r.branch !== 'orbit/' + r.id || !sameDir(r.dir, worktree(r.id)) || sameDir(root, r.dir)) {
  throw Error('Unexpected builder worktree')
 }
 const [info, common] = await Promise.all([inspect(r.dir), git(root, 'rev-parse', '--path-format=absolute', '--git-common-dir')])
 if (!sameDir(info.common, common) || info.branch !== r.branch || info.head !== (r.commit || r.base)) {
  throw Error('Unexpected builder branch or history. Inspect the worktree manually.')
 }
}

export async function prepare(root: string, r: any): Promise<string> {
 const info = await inTurn(root, () => target(root))
 r.target = info.branch
 r.base = info.head
 r.branch = 'orbit/' + r.id
 r.dir = worktree(r.id)
 await git(root, 'worktree', 'add', '-b', r.branch, r.dir, r.base)
 return r.dir
}

function warning(r: any, message: string) {
 r.warning = [r.warning, message].filter(Boolean).join('\n').slice(-4000)
}

async function removeWorktree(root: string, r: any) {
 await builder(root, r)
 await git(root, 'worktree', 'remove', r.dir)
 r.cleaned = true
}
async function cleanup(root: string, r: any) {
 try {
  await removeWorktree(root, r)
  await git(root, 'branch', '-d', r.branch)
 } catch (e: any) {
  warning(r, 'Inspect ' + r.branch + ' before removing it. ' + e.message)
 }
}
/** Removes the folder of work that nobody needs any more. Its branch stays as a copy. A folder with unsaved changes stays too. */
export async function discard(root: string, r: any) {
 if (r.merge || r.cleaned || !r.dir) return
 try {
  await removeWorktree(root, r)
 } catch (e: any) {
  warning(r, 'Worktree retained at ' + r.dir + '. ' + e.message)
 }
}

// What was learned about a candidate goes with it.
function dropCandidate(r: any) {
 for (const key of ['candidate', 'candidateBase', 'pending', 'pictures']) delete r[key]
}
async function snapshot(root: string, r: any) {
 await builder(root, r)
 if (await git(r.dir, 'ls-files', '--unmerged')) throw Error('Resolve conflicts in the builder worktree first')
 await git(r.dir, 'add', '-A', '--', '.')
 const base = oid(r.base)
 if (r.allowedScope) {
  const allowed = r.allowedScope
   .split(/[,;\n]/)
   .map((s: string) => s.trim().replaceAll('\\', '/').replace(/^\.\//, '').replace(/\/+$/, ''))
   .filter(Boolean)
  const files = (await git(r.dir, 'diff', '--cached', '--no-renames', '--name-only', '-z', base, '--')).split('\0').filter(Boolean)
  const outside = files.filter(file => !allowed.some((p: string) => file === p || file.startsWith(p + '/')))
  if (outside.length) throw Error('Outside the allowed profile scope: ' + outside.slice(0, 20).join(', '))
 }
 await git(r.dir, 'diff', '--cached', '--check', base, '--')
 if (await git(r.dir, 'diff', '--cached', '--name-only', 'HEAD', '--')) {
  const parent = r.commit || base
  await git(r.dir, 'commit', '-m', r.reverts ? 'Revert ' + r.reverts : 'Nexus builder ' + r.id)
  const [commit, previous] = (await git(r.dir, 'rev-list', '--parents', '-1', 'HEAD')).split(' ')
  if (previous !== parent) throw Error('Builder history changed during commit')
  r.commit = oid(commit)
  dropCandidate(r)
 }
 if (await dirty(r.dir)) throw Error('Builder changed during commit. Inspect its worktree and retry.')
 r.files = r.commit ? await git(root, 'diff', '--name-only', base, oid(r.commit), '--') : ''
}

async function candidate(root: string, r: any, head: string) {
 try {
  await git(root, 'merge-base', '--is-ancestor', r.base, head)
 } catch {
  throw Error('The target no longer descends from the builder base')
 }
 let tree: string
 try {
  tree = oid(await git(root, 'merge-tree', '--write-tree', '--name-only', '--no-messages', head, r.commit))
 } catch (e: any) {
  r.conflicts = e.conflicts
  dropCandidate(r)
  throw e
 }
 if (tree === (await git(root, 'rev-parse', head + '^{tree}'))) return null
 await git(root, 'diff', '--check', head, tree, '--')
 if (r.candidate && r.candidateBase === head) {
  // Reuse only the exact pending tree with the same parents, including after a restart.
  const expected = tree + ' ' + head + ' ' + r.commit
  const saved = await git(root, 'show', '-s', '--format=%T %P', oid(r.candidate)).catch(() => '')
  if (saved === expected) return false
 }
 r.candidate = oid(await git(root, 'commit-tree', tree, '-p', head, '-p', r.commit, '-m', 'Merge ' + r.branch))
 r.candidateBase = head
 delete r.pictures
 return true
}

// Codex keeps one register of its sandbox folders. Commands that start at the same moment in new folders overwrite
// each other's entry there, and some of them lose the right to write into their own folder.
const nextStart = startGate(5000)
// Runs a command in the sandbox and ends everything it started along with it.
const wholeCommand = path.join(import.meta.dirname, 'job.mjs')

// Use only operator-approved commands or fixed verification presets. Never
// interpolate repository content, task text, model output or file names.
export type CheckOptions = {
 /** A private folder outside the checkout that the command may write to as well. It becomes its TEMP. */
 temp?: string
 env?: Record<string, string>
 /** No internet. Without it the Codex settings of this PC decide, as they always have for dependencies. */
 offline?: boolean
}
export async function runCheck(cwd: string, command: string, signal?: AbortSignal, minutes = 10, {temp, env, offline}: CheckOptions = {}): Promise<string> {
 signal?.throwIfAborted()
 if (!command.trim()) throw Error('A command is required')
 if (!windows) throw Error('Configured checks require the Windows Codex sandbox')
 const started = await nextStart(signal)
 return new Promise<string>((resolve, reject) => {
  // Match the worker's write boundaries. Granting access to a shared TEMP
  // can make Windows walk unrelated files for every new checkout.
  const args = [
   'sandbox',
   '-c',
   'sandbox_mode="workspace-write"',
   '-c',
   'sandbox_workspace_write.exclude_tmpdir_env_var=true',
   '-c',
   'sandbox_workspace_write.exclude_slash_tmp=true',
   ...(offline ? ['-c', 'sandbox_workspace_write.network_access=false'] : []),
   ...(temp ? ['-c', 'sandbox_workspace_write.writable_roots=' + JSON.stringify([temp])] : []),
   '--',
   process.execPath,
   '--disable-warning=ExperimentalWarning',
   wholeCommand
  ]
  const child = launchCodex(cwd, args, {...env, NEXUS_COMMAND: command, ...(temp && {TEMP: temp, TMP: temp})})
  child.stdin.end()
  let stopped = ''
  let output = ''
  const collect = (data: Buffer) => {
   started()
   output = (output + data.toString()).slice(-16000)
  }
  child.stdout.on('data', collect)
  child.stderr.on('data', collect)
  const stop = () => {
   if (stopped) return
   stopped = signal?.aborted ? 'Check cancelled' : 'Check timed out after ' + minutes + (minutes === 1 ? ' minute' : ' minutes')
   if (!child.pid || child.exitCode !== null) return
   execFile('taskkill.exe', ['/pid', String(child.pid), '/t', '/f'], {windowsHide: true}, err => {
    if (err) child.kill()
   })
  }
  const timer = setTimeout(stop, minutes * 60000)
  signal?.addEventListener('abort', stop, {once: true})
  // A stop between its turn at the gate and this line has no event left to report it.
  if (signal?.aborted) stop()
  child.once('error', reject)
  child.once('close', (code, reason) => {
   started()
   clearTimeout(timer)
   signal?.removeEventListener('abort', stop)
   const failure = stopped || (code !== 0 && 'Configured check failed (' + (code ?? reason) + ')')
   if (failure) reject(Object.assign(Error(failure + '\n' + output.slice(-2000)), {output}))
   else resolve(output)
  })
 })
}

async function checkCandidate(cwd: string, r: any, opts: IntegrationOptions) {
 r.checkStatus = 'running'
 opts.log('Running configured check on ' + r.candidate.slice(0, 10))
 try {
  r.checkOutput = await (opts.executeCheck ?? runCheck)(cwd, opts.check, opts.signal, undefined, {offline: true})
  r.checkStatus = 'passed'
  opts.log('Configured check passed')
 } catch (e: any) {
  r.checkOutput = e.output || e.message
  r.checkStatus = 'failed'
  throw e
 }
}

// Exercise a saved check against a detached copy. The user's checkout is
// never the command's working directory, even on failure or cancellation.
export async function testSnapshot(root: string, signal: AbortSignal, runTest: (cwd: string) => Promise<void>) {
 const before = await target(root)
 signal.throwIfAborted()
 const cwd = worktree(randomUUID())
 await git(root, 'worktree', 'add', '--detach', cwd, before.head)
 const release = async () => {
  try {
   const current = await inspect(cwd)
   if (current.branch === 'HEAD' && current.head === before.head) await git(root, 'worktree', 'remove', cwd)
   else throw Error('Changed test worktree')
  } catch {
   throw Error('Inspect retained verification worktree on the PC at ' + cwd)
  }
 }
 try {
  signal.throwIfAborted()
  await runTest(cwd)
  const result = await inspect(cwd)
  if (result.branch !== 'HEAD' || result.head !== before.head || (await dirty(cwd))) throw Error('Test changed checkout')
  const after = await target(root)
  if (after.head !== before.head || after.branch !== before.branch) throw Error('Project changed')
 } catch (error) {
  // The test failure stays the reported error. A cleanup failure is attached to it.
  await release().catch(failure => {
   attachCleanupFailure(error, failure)
  })
  throw error
 }
 await release()
 return before.head
}

// Records a cleanup failure on the original error without replacing it.
function attachCleanupFailure(error: unknown, failure: unknown) {
 if (!(error instanceof Error) || !Object.isExtensible(error)) return
 if (Object.getOwnPropertyDescriptor(error, 'cause')?.configurable === false) return
 const cause = error.cause === undefined ? failure : new AggregateError([error.cause, failure], 'Cleanup also failed')
 Object.defineProperty(error, 'cause', {value: cause, configurable: true, writable: true, enumerable: false})
}

async function validateCandidate(root: string, r: any, opts: IntegrationOptions) {
 const cwd = worktree(randomUUID())
 const expected = r.candidate
 await git(root, 'worktree', 'add', '--detach', cwd, expected)
 const verify = async () => {
  opts.signal?.throwIfAborted()
  const info = await inspect(cwd)
  if (info.branch !== 'HEAD' || info.head !== expected || (await dirty(cwd))) {
   throw Error('The candidate worktree changed during verification. Inspect ' + cwd)
  }
 }
 // Cleanup failures are recorded as a run warning and never replace the result.
 const release = async () => {
  try {
   // Never force-remove a test or review worktree with unexpected edits.
   const info = await inspect(cwd)
   if (info.branch !== 'HEAD' || info.head !== expected) throw Error('Candidate HEAD changed')
   await git(root, 'worktree', 'remove', cwd)
  } catch (e: any) {
   warning(r, 'Candidate retained at ' + cwd + '. ' + e.message)
  }
 }
 try {
  await opts.onCandidate?.(cwd)
  await verify()
  await checkCandidate(cwd, r, opts)
  await verify()
  if (opts.mode === 'verified') {
   r.reviewStatus = 'running'
   opts.log('Requesting independent review of ' + expected.slice(0, 10))
   try {
    await opts.review!(cwd)
    await verify()
    r.reviewStatus = 'passed'
   } catch (e) {
    r.reviewStatus = 'failed'
    throw e
   }
  }
 } catch (e) {
  await release()
  throw e
 }
 await release()
}

export async function integrate(root: string, r: any, opts: IntegrationOptions): Promise<'merged' | 'pending' | 'unchanged'> {
 if (r.merge) return 'merged'
 if (r.cleaned) return 'unchanged'
 if (!['direct', 'verified', 'manual'].includes(opts.mode)) throw Error('Unknown integration mode')
 opts.signal?.throwIfAborted()
 delete r.checkStatus
 delete r.checkOutput
 delete r.browserStatus
 delete r.reviewStatus
 delete r.conflicts
 await snapshot(root, r)
 if (!r.files) {
  await cleanup(root, r)
  return 'unchanged'
 }
 const {branch, head} = await target(root)
 if (branch !== r.target) throw Error('Target branch changed. Return to ' + r.target + ' before retrying.')
 const changed = await candidate(root, r, head)
 // Another builder may already have landed the same patch. There is no
 // target change to approve or roll back, and no reason for an empty merge.
 if (changed === null) {
  dropCandidate(r)
  await cleanup(root, r)
  return 'unchanged'
 }
 if (opts.mode === 'manual' && (!opts.approve || changed || r.pending !== r.candidate)) {
  if (opts.checkFirst && opts.check.trim()) await validateCandidate(root, r, opts)
  r.pending = r.candidate
  opts.log(opts.approve ? 'Changes since review. Inspect and approve the new diff.' : 'Awaiting approval')
  return 'pending'
 }
 if (opts.mode === 'verified' && (!opts.check.trim() || !opts.review)) {
  throw Error('Verified mode requires a configured check and an independent reviewer')
 }
 const expected = r.candidate
 opts.signal?.throwIfAborted()
 if (opts.mode !== 'direct' && opts.check.trim()) await validateCandidate(root, r, opts)
 await builder(root, r)
 if (await dirty(r.dir)) throw Error('Builder changed during verification. Review the new changes.')
 await opts.beforeAdvance?.()
 await inTurn(root, async () => {
  const current = await target(root)
  if (current.branch !== branch || current.head !== head || expected !== r.candidate) {
   throw Error('Target moved during verification. Retry with a fresh candidate.')
  }
  opts.signal?.throwIfAborted()
  // Advance only to the exact commit reviewed and tested. Protect ignored user files too.
  await git(root, 'merge', '--ff-only', '--no-overwrite-ignore', expected)
 })
 r.merge = expected
 delete r.pending
 await cleanup(root, r)
 return 'merged'
}

// Staged integration primitives. They stay unused until the Integrator wires them.

export type TargetState = {
 branch: string | null
 head: string
 clean: boolean
}

export type StagedCandidate = {
 status: 'staged'
 candidate: string
 base: string
 branch: string
 files: string[]
}

export type AdvancePlan = {
 branch: string
 base: string
 tip: string
}

export type RunObservation = TargetState & {
 merged: string | null
 worktree: 'present' | 'missing' | 'dirty'
 branchExists: boolean
}

function isCommitId(value: unknown): value is string {
 try {
  return typeof value === 'string' && oid(value) === value
 } catch {
  return false
 }
}

function expectedWorktree(root: string, r: any) {
 try {
  return sameDir(r.dir, worktree(r.id)) && !sameDir(root, r.dir)
 } catch {
  return false
 }
}

async function succeeds(work: Promise<unknown>) {
 return work.then(
  () => true,
  () => false
 )
}

// Status without optional index refreshes or an fsmonitor hook, so observing never
// writes to the repository or starts a configured command.
async function quietStatus(dir: string) {
 return git(dir, '-c', 'core.fsmonitor=false', '--no-optional-locks', 'status', '--porcelain', '--untracked-files=normal', '--ignore-submodules=none')
}

// Read-only. Unlike target(), a dirty tree or detached HEAD is reported rather than thrown.
export async function targetState(root: string): Promise<TargetState> {
 const [info, changes] = await Promise.all([inspect(root), quietStatus(root)])
 return {branch: info.branch === 'HEAD' ? null : info.branch, head: info.head, clean: !changes}
}

// Whether merging the builder commit onto head changes nothing. Creates no commit and moves no ref.
async function contained(root: string, r: any, head: string) {
 try {
  const tree = oid(await git(root, 'merge-tree', '--write-tree', '--name-only', '--no-messages', head, r.commit))
  return tree === (await git(root, 'rev-parse', head + '^{tree}'))
 } catch (e: any) {
  // A change that conflicts with head is not in it. Any other failure decides nothing.
  if (e.conflicts) return false
  throw e
 }
}

// Builds a merge candidate on the target tip, or on a staged commit that descends
// from it, without advancing anything. 'covered' means that only the staged commit
// contains the change, not the target: the builder worktree is kept to stage again.
export async function stageCandidate(root: string, r: any, onto?: string): Promise<StagedCandidate | {status: 'unchanged'} | {status: 'covered'}> {
 delete r.checkStatus
 delete r.checkOutput
 delete r.browserStatus
 delete r.reviewStatus
 delete r.conflicts
 await snapshot(root, r)
 if (!r.files) {
  await cleanup(root, r)
  return {status: 'unchanged'}
 }
 const {branch, head} = await target(root)
 if (branch !== r.target) throw Error('Target branch changed. Return to ' + r.target + ' before retrying.')
 let base = head
 if (onto !== undefined) {
  base = oid(onto)
  if (!(await succeeds(git(root, 'merge-base', '--is-ancestor', head, base)))) {
   throw Error('The stacking base does not descend from the target tip')
  }
 }
 const changed = await candidate(root, r, base)
 if (changed === null) {
  dropCandidate(r)
  if (base !== head && !(await contained(root, r, head))) return {status: 'covered'}
  await cleanup(root, r)
  return {status: 'unchanged'}
 }
 return {status: 'staged', candidate: oid(r.candidate), base, branch, files: String(r.files).split(/\r?\n/).filter(Boolean)}
}

// Runs use(cwd) in a new detached worktree at exactly the given commit. The worktree
// is removed only when its HEAD is unchanged, never with force.
export async function inCandidate<T>(
 root: string,
 commit: string,
 signal: AbortSignal | undefined,
 use: (cwd: string) => Promise<T>,
 onWarning: (message: string) => void,
 serialize?: (work: () => Promise<unknown>) => Promise<unknown>
): Promise<T> {
 const expected = oid(commit)
 signal?.throwIfAborted()
 const cwd = worktree(randomUUID())
 const add = () => git(root, 'worktree', 'add', '--detach', cwd, expected)
 await (serialize ? serialize(add) : add())
 const verify = async () => {
  const info = await inspect(cwd)
  if (info.branch !== 'HEAD' || info.head !== expected || (await dirty(cwd))) {
   throw Error('The candidate worktree changed during verification. Inspect ' + cwd)
  }
 }
 // Cleanup failures are reported as a warning and never replace the result.
 const release = async () => {
  try {
   const info = await inspect(cwd)
   if (info.branch !== 'HEAD' || info.head !== expected) throw Error('Candidate HEAD changed')
   const remove = () => git(root, 'worktree', 'remove', cwd)
   await (serialize ? serialize(remove) : remove())
  } catch (e: any) {
   onWarning('Candidate retained at ' + cwd + '. ' + e.message)
  }
 }
 let result: T
 try {
  signal?.throwIfAborted()
  result = await use(cwd)
 } catch (error) {
  // The callback failure stays the reported error. A changed worktree is attached to it.
  await verify().catch(failure => {
   attachCleanupFailure(error, failure)
  })
  await release()
  throw error
 }
 try {
  await verify()
 } catch (error) {
  await release()
  throw error
 }
 await release()
 return result
}

// Runs use(cwd) in a new detached worktree that may be changed freely. It holds nothing but the commit and what use made of it, so
// it always goes, together with its changes.
export async function inScratch<T>(
 root: string,
 commit: string,
 signal: AbortSignal,
 use: (cwd: string) => Promise<T>,
 onWarning: (message: string) => void,
 serialize: (work: () => Promise<unknown>) => Promise<unknown> = work => work()
): Promise<T> {
 const expected = oid(commit)
 signal.throwIfAborted()
 const cwd = worktree(randomUUID())
 await serialize(() => git(root, 'worktree', 'add', '--detach', cwd, expected))
 try {
  signal.throwIfAborted()
  return await use(cwd)
 } finally {
  const remove = serialize(() => git(root, 'worktree', 'remove', '--force', cwd))
  await remove.catch(e => onWarning('Copy retained at ' + cwd + '. ' + e.message))
 }
}

export async function assertBuilderUnchanged(root: string, r: any) {
 await builder(root, r)
 if (await dirty(r.dir)) throw Error('Builder changed during verification. Review the new changes.')
}

// The only staged primitive that moves a branch: a fast-forward from the exact
// verified base to the exact verified tip.
export async function advanceTo(root: string, plan: AdvancePlan, beforeAdvance?: () => Promise<void>, signal?: AbortSignal): Promise<string> {
 await beforeAdvance?.()
 const tip = await inTurn(root, async () => {
  const current = await target(root)
  if (current.branch !== plan.branch || current.head !== plan.base) {
   throw Object.assign(Error('Target moved during verification. Retry with a fresh candidate.'), {code: 'BASE_MOVED'})
  }
  const tip = oid(plan.tip)
  if (!(await succeeds(git(root, 'merge-base', '--is-ancestor', oid(plan.base), tip)))) {
   throw Error('The candidate does not descend from the target base')
  }
  signal?.throwIfAborted()
  // Advance only to the exact commit reviewed and tested. Protect ignored user files too.
  await git(root, 'merge', '--ff-only', '--no-overwrite-ignore', tip)
  return tip
 })
 const after = await git(root, 'rev-parse', '--verify', 'HEAD')
 if (after !== tip) throw Error('The target did not advance to the verified commit. Inspect ' + plan.branch)
 return tip
}

// Records a landed member of an advanced chain and removes its builder worktree.
export async function settle(root: string, r: any, merge: string) {
 const commit = oid(merge)
 const {head} = await inspect(root)
 if (!(await succeeds(git(root, 'merge-base', '--is-ancestor', commit, head)))) throw Error('This merge has not landed on the target')
 const history = (await git(root, 'rev-list', '--parents', '-1', commit)).split(' ')
 if (history.length !== 3 || history[2] !== r.commit) throw Error('This is not the expected Nexus merge')
 r.merge = commit
 delete r.pending
 await cleanup(root, r)
}

// Read-only. Reports where a run stands after a restart without writing, staging,
// fetching or removing anything.
export async function observeRun(root: string, r: any): Promise<RunObservation> {
 const state = await targetState(root)
 let merged: string | null = null
 for (const value of [r.merge, r.candidate]) {
  if (merged || !isCommitId(value) || !isCommitId(r.commit)) continue
  if (!(await succeeds(git(root, 'merge-base', '--is-ancestor', value, state.head)))) continue
  const history = (await git(root, 'rev-list', '--parents', '-1', value).catch(() => '')).split(' ')
  if (history.length === 3 && history[2] === r.commit) merged = value
 }
 let tree: RunObservation['worktree'] = 'missing'
 if (typeof r.dir === 'string' && r.dir && existsSync(r.dir)) {
  // A run record alone cannot authorize a folder. Status runs only after builder() confirms,
  // read-only, that this is the repository's own worktree on the run branch at the recorded
  // commit. Anything else, including a redirected or missing .git link, is reported as dirty.
  const authorized = expectedWorktree(root, r) && (await succeeds(builder(root, r)))
  const changes = authorized ? await quietStatus(r.dir).catch(() => null) : null
  tree = changes === '' ? 'present' : 'dirty'
 }
 const ref = typeof r.branch === 'string' && r.branch ? 'refs/heads/' + r.branch + '^{commit}' : ''
 const branchExists = ref !== '' && (await succeeds(git(root, 'rev-parse', '--verify', '--quiet', ref)))
 return {...state, merged, worktree: tree, branchExists}
}

// A project can ask Git not to mention a repository inside it. The owner and the reviewer still have to see that it changed.
const patchArgs = ['diff', '--patch', '--no-color', '--no-ext-diff', '--no-textconv', '--ignore-submodules=none']
// A file-only reviewer must receive the full candidate patch before approving.
export async function reviewPatch(cwd: string, base?: string) {
 const patch = await git(cwd, ...patchArgs, base === undefined ? 'HEAD^1' : oid(base), 'HEAD', '--')
 if (
  !patch.trim() ||
  isShortened(patch) ||
  Buffer.byteLength(patch) > 180000 ||
  /^(?:Binary files .* differ|GIT binary patch|Submodule |[+-]Subproject commit )/m.test(patch)
 ) {
  throw Error('Claude review requires a complete text patch up to 180 KB. Use a Codex reviewer for this change.')
 }
 return patch
}
/** Whether a patch was cut, so that a part of the change is missing in it. */
export const isShortened = (patch: string): boolean => patch.includes(shortened)
export async function diff(root: string, r: any): Promise<string> {
 if (r.merge) return git(root, ...patchArgs, oid(r.merge) + '^1', r.merge, '--')
 if (r.cleaned) return ''
 const base = oid(r.base)
 if (!r.live && r.pending && r.pending === r.candidate) {
  return git(root, ...patchArgs, oid(r.candidateBase), oid(r.candidate), '--')
 }
 if (r.dir && existsSync(r.dir)) {
  await builder(root, r)
  if (!r.candidate || (await dirty(r.dir))) {
   let patch = await git(r.dir, ...patchArgs, base, '--')
   if (patch.length >= diffLimit) return patch
   // Show new files without staging anything in the live builder's index.
   const files = await newFiles(r.dir)
   for (let i = 0; i < files.length; i++) {
    if (i >= 100 || patch.length >= diffLimit) return patch.slice(0, diffLimit) + shortened
    patch += await git(r.dir, ...patchArgs, '--no-index', '--', '/dev/null', files[i])
   }
   return patch.length > diffLimit ? patch.slice(0, diffLimit) + shortened : patch
  }
 }
 if (r.candidate) return git(root, ...patchArgs, oid(r.candidateBase), oid(r.candidate), '--')
 if (r.commit) return git(root, ...patchArgs, base, oid(r.commit), '--')
 return ''
}

export async function rollback(root: string, original: any, r: any): Promise<void> {
 const merge = oid(original.merge)
 const info = await inTurn(root, () => target(root))
 if (info.branch !== original.target) throw Error('Return to ' + original.target + ' to revert this merge')
 const history = (await git(root, 'rev-list', '--parents', '-1', merge)).split(' ')
 if (history.length !== 3 || history[2] !== original.commit) throw Error('This is not the expected Nexus merge')
 await git(root, 'merge-base', '--is-ancestor', merge, info.head)
 r.reverts = merge
 const cwd = await prepare(root, r)
 if (r.base !== info.head || r.target !== info.branch) throw Error('Target moved before rollback')
 // Revert against the current branch tip, retaining later commits and preserving
 // any conflicts in the new worktree. The same approval gate applies to reverts.
 try {
  await git(cwd, 'revert', '--no-commit', '--mainline', '1', merge)
 } catch (e) {
  const files = await git(cwd, 'diff', '--name-only', '--diff-filter=U', '--')
  r.conflicts = files.split(/\r?\n/).filter(Boolean)
  throw e
 } finally {
  // Even a clean --no-commit revert can leave REVERT_HEAD. Quit retains the
  // staged patch (and any unresolved index entries) for review and recovery.
  const marker = await git(cwd, 'rev-parse', '--git-path', 'REVERT_HEAD')
  if (existsSync(path.resolve(cwd, marker))) await git(cwd, 'revert', '--quit')
 }
}

export async function github(root: string): Promise<string> {
 const url = await git(root, 'remote', 'get-url', 'origin').catch(() => '')
 // Only surface a canonical public hostname and owner/repo, never raw credentials.
 const match = /^(?:https:\/\/github\.com\/|git@github\.com:|ssh:\/\/git@github\.com\/)([a-z\d-]+)\/([a-z\d._-]+?)(?:\.git)?\/?$/i.exec(url)
 if (!match || /^\.+$/.test(match[2])) return ''
 return 'https://github.com/' + match[1] + '/' + match[2]
}
