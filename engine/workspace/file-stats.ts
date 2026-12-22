import {execFile} from 'node:child_process'
import {lstat, realpath} from 'node:fs/promises'
import {homedir} from 'node:os'
import path from 'node:path'

// Per-file line statistics for an ORBIT builder worktree, compared with the run's
// base commit exactly like the live diff: tracked edits in the working tree plus
// untracked files. Unknown counts stay null and are never reported as zero.
// These records are private owner data. They are never part of Remote payloads.
export type FileStat = {path: string; added: number | null; removed: number | null}
export type ExecOptions = {cwd: string; maxBuffer: number; timeout: number; signal: AbortSignal}
export type ExecResult = {code: number | null; stdout: string; truncated: boolean}
export type Exec = (args: string[], options: ExecOptions) => Promise<ExecResult>
export type Limits = {files: number; untracked: number; concurrency: number; untrackedBytes: number; output: number; timeout: number}

export const limits: Limits = {files: 100, untracked: 20, concurrency: 2, untrackedBytes: 256 * 1024, output: 512 * 1024, timeout: 8000}
const deadline = 15000,
 activeLimit = 2

const gitExe = process.platform === 'win32' ? 'git.exe' : 'git'
const env: NodeJS.ProcessEnv = {...process.env, GIT_TERMINAL_PROMPT: '0', GIT_OPTIONAL_LOCKS: '0'}
// A server started from a Git hook must never inherit the hook's repository, index or diff driver.
for (const key of [
 'GIT_DIR',
 'GIT_COMMON_DIR',
 'GIT_WORK_TREE',
 'GIT_INDEX_FILE',
 'GIT_OBJECT_DIRECTORY',
 'GIT_PREFIX',
 'GIT_EXTERNAL_DIFF',
 'GIT_DIFF_OPTS',
 'GIT_CONFIG_PARAMETERS',
 'GIT_CONFIG_COUNT'
])
 delete env[key]
// Read-only sampling. No index refresh, filesystem monitor hook, quoting or colour.
const prefix = ['--no-optional-locks', '-c', 'core.fsmonitor=false', '-c', 'core.quotePath=false', '-c', 'color.ui=false']
const diffFlags = ['--numstat', '-z', '--no-ext-diff', '--no-textconv', '--no-color']
const commit = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/
const unsafeChars = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}�\\]/u

// Arguments are passed directly to Git. No shell is involved and output is bounded.
export const gitExec: Exec = (args, {cwd, maxBuffer, timeout, signal}) =>
 new Promise((resolve, reject) => {
  if (signal.aborted) return reject(Error('Statistics cancelled'))
  execFile(gitExe, args, {cwd, env, windowsHide: true, encoding: 'utf8', maxBuffer, timeout, signal}, (error: any, stdout) => {
   const out = typeof stdout === 'string' ? stdout : typeof error?.stdout === 'string' ? error.stdout : ''
   if (!error) return resolve({code: 0, stdout: out, truncated: false})
   if (error.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER') return resolve({code: null, stdout: out, truncated: true})
   if (Number.isInteger(error.code) && !error.killed && !signal.aborted) return resolve({code: error.code, stdout: out, truncated: false})
   reject(Error('Git statistics unavailable'))
  })
 })

// Project-relative Git paths only. Absolute, parent, repository-internal or
// ambiguous names are omitted rather than guessed.
export function safePath(value: unknown): value is string {
 if (typeof value !== 'string' || !value || Buffer.byteLength(value) > 1024 || unsafeChars.test(value) || /^[a-z]:/i.test(value)) return false
 return value.split('/').every(part => part && part !== '.' && part !== '..' && part.toLowerCase() !== '.git')
}
const count = (value: string) => {
 if (value === '-') return null
 const n = Number(value)
 return Number.isSafeInteger(n) && n >= 0 ? n : null
}

// git diff --numstat -z records are "added<TAB>removed<TAB>path<NUL>", or for a
// rename or copy "added<TAB>removed<TAB><NUL>old<NUL>new<NUL>". Binary files use "-".
// Truncated output keeps only complete records.
function records(output: string, truncated: boolean): FileStat[] {
 const parts = output.split('\0')
 const tail = parts.pop()
 if (!truncated && tail) throw Error('Unterminated statistics output')
 const rows: FileStat[] = []
 for (let i = 0; i < parts.length; i++) {
  const match = /^(\d+|-)\t(\d+|-)\t([\s\S]*)$/.exec(parts[i])
  if (!match) throw Error('Unexpected statistics output')
  let name = match[3]
  if (!name) {
   if (i + 2 >= parts.length) {
    if (truncated) break
    throw Error('Incomplete rename record')
   }
   name = parts[i + 2]
   i += 2
  }
  rows.push({path: name, added: count(match[1]), removed: count(match[2])})
 }
 return rows
}
export function parseNumstat(output: string, truncated = false): FileStat[] {
 const seen = new Set<string>()
 return records(output, truncated).filter(row => safePath(row.path) && !seen.has(row.path) && !!seen.add(row.path))
}
export function parseList(output: string, truncated = false): string[] {
 const parts = output.split('\0')
 const tail = parts.pop()
 if (!truncated && tail) throw Error('Unterminated file list')
 return [...new Set(parts.filter(safePath))]
}

async function pool<T>(items: T[], size: number, work: (item: T) => Promise<void>) {
 let next = 0
 await Promise.all(
  Array.from({length: Math.max(1, Math.min(size, items.length))}, async () => {
   while (next < items.length) await work(items[next++])
  })
 )
}

type Runner = (args: string[], maxBuffer: number) => Promise<ExecResult>
// Measure a new file only when it is a small regular file inside the worktree.
// Git reads it, so binary detection matches tracked files. Otherwise counts stay unknown.
async function measure(root: string, dir: string, name: string, run: Runner, bound: Limits) {
 try {
  const full = path.join(dir, ...name.split('/'))
  const info = await lstat(full)
  if (!info.isFile() || info.size > bound.untrackedBytes) return null
  const inside = path.relative(root, await realpath(full))
  if (!inside || inside === '..' || inside.startsWith('..' + path.sep) || path.isAbsolute(inside)) return null
  const out = await run(['diff', '--no-index', ...diffFlags, '--', '/dev/null', name], 4096)
  if (out.truncated || (out.code !== 0 && out.code !== 1)) return null
  const rows = records(out.stdout, false)
  return rows.length === 1 ? {added: rows[0].added, removed: rows[0].removed} : null
 } catch {
  return null
 }
}

export type CollectOptions = {exec?: Exec; signal?: AbortSignal; limits?: Partial<Limits>}
export async function collectFileStats(dir: string, base: string, options: CollectOptions = {}): Promise<FileStat[]> {
 const exec = options.exec || gitExec,
  bound = {...limits, ...options.limits}
 const signal = options.signal || AbortSignal.timeout(deadline)
 if (typeof dir !== 'string' || !path.isAbsolute(dir)) throw Error('Worktree unavailable')
 if (typeof base !== 'string' || !commit.test(base)) throw Error('Invalid base commit')
 const run: Runner = (args, maxBuffer) => {
  signal.throwIfAborted()
  return exec([...prefix, ...args], {cwd: dir, maxBuffer, timeout: bound.timeout, signal})
 }
 // Same comparison as the live builder diff: working tree against the base commit, without staging.
 const tracked = await run(['diff', ...diffFlags, '--no-renames', '--no-relative', base, '--'], bound.output)
 if (!tracked.truncated && tracked.code !== 0) throw Error('Git statistics unavailable')
 const listed = await run(['ls-files', '--others', '--exclude-standard', '-z', '--'], bound.output)
 if (!listed.truncated && listed.code !== 0) throw Error('Git file list unavailable')
 const result = new Map<string, FileStat>()
 for (const row of parseNumstat(tracked.stdout, tracked.truncated)) {
  if (result.size >= bound.files) break
  result.set(row.path, row)
 }
 const created: FileStat[] = []
 for (const name of parseList(listed.stdout, listed.truncated)) {
  if (result.size >= bound.files) break
  if (result.has(name)) continue
  const row = {path: name, added: null, removed: null}
  result.set(name, row)
  created.push(row)
 }
 const sampled = created.slice(0, Math.max(0, bound.untracked))
 if (sampled.length) {
  const root = await realpath(dir)
  await pool(sampled, bound.concurrency, async row => {
   const counts = await measure(root, dir, row.path, run, bound)
   if (counts) Object.assign(row, counts)
  })
 }
 signal.throwIfAborted()
 return [...result.values()].sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0))
}

export function worktreeBase() {
 const local = process.env.LOCALAPPDATA || path.join(homedir(), '.local', 'share')
 return path.resolve(process.env.ORBIT_WORKTREES || path.join(local, 'Orbit', 'worktrees'))
}
const same = (a: string, b: string) => path.relative(a, b) === ''
// Only ORBIT's own linked builder worktree for this run may be sampled. A run
// record alone cannot authorize an arbitrary folder.
export async function authorizedWorktree(root: string, r: any, base = worktreeBase()): Promise<string | null> {
 try {
  if (
   !r ||
   r.role !== 'Builder' ||
   r.cleaned ||
   typeof r.id !== 'string' ||
   !/^[\da-f-]{36}$/i.test(r.id) ||
   r.branch !== 'orbit/' + r.id ||
   typeof r.base !== 'string' ||
   !commit.test(r.base) ||
   typeof r.dir !== 'string' ||
   !path.isAbsolute(r.dir) ||
   typeof root !== 'string' ||
   !path.isAbsolute(root)
  )
   return null
  const slot = path.join(path.resolve(base), r.id)
  if (!same(r.dir, slot) || same(root, slot)) return null
  const info = await lstat(slot)
  if (!info.isDirectory() || info.isSymbolicLink() || !same(slot, await realpath(slot))) return null
  if (!(await lstat(path.join(slot, '.git'))).isFile()) return null
  const link = await lstat(path.join(root, '.git', 'worktrees', r.id))
  if (!link.isDirectory() || link.isSymbolicLink()) return null
  return slot
 } catch {
  return null
 }
}

function sanitize(stats: unknown, max: number): FileStat[] | null {
 if (!Array.isArray(stats)) return null
 const known = (n: unknown) => (Number.isSafeInteger(n) && (n as number) >= 0 ? (n as number) : null)
 const seen = new Set<string>()
 const rows: FileStat[] = []
 for (const row of stats) {
  if (rows.length >= max) break
  if (!row || !safePath(row.path) || seen.has(row.path)) continue
  seen.add(row.path)
  rows.push({path: row.path, added: known(row.added), removed: known(row.removed)})
 }
 return rows
}
function within(promise: Promise<void>, ms: number) {
 let timer: NodeJS.Timeout | undefined
 return Promise.race([
  promise.then(() => true),
  new Promise<boolean>(resolve => {
   timer = setTimeout(() => resolve(false), ms)
   timer.unref()
  })
 ]).finally(() => clearTimeout(timer))
}

type Job = {seq: number; control: AbortController; done: Promise<void>}
type State = {applied: number; floor: number; sealed: boolean; running?: Job}
export type TrackerOptions = {
 collect?: (dir: string, base: string, signal: AbortSignal) => Promise<FileStat[]>
 authorize?: (root: string, r: any) => Promise<string | null>
 onChange?: (r: any) => void
 deadline?: number
 active?: number
 files?: number
}
// Best-effort, nonblocking sampling. Results are applied only when they are newer
// than the last applied result for the same run and were not superseded by a final
// capture. Failures keep the last successful values.
export function fileStatsTracker(options: TrackerOptions = {}) {
 const collect = options.collect || ((dir: string, base: string, signal: AbortSignal) => collectFileStats(dir, base, {signal}))
 const authorize = options.authorize || ((root: string, r: any) => authorizedWorktree(root, r))
 const wait = options.deadline ?? deadline,
  cap = Math.max(1, options.active ?? activeLimit),
  max = options.files ?? limits.files
 const states = new WeakMap<object, State>()
 const running = new Set<AbortController>()
 const queued = new Map<object, string>()
 let counter = 0,
  stopped = false
 function state(r: any) {
  let s = states.get(r)
  if (!s) {
   s = {applied: 0, floor: 0, sealed: false}
   states.set(r, s)
  }
  return s
 }
 function drain() {
  for (const [r, root] of queued) {
   if (stopped || running.size >= cap) return
   const s = state(r)
   if (s.running) continue
   queued.delete(r)
   if (!s.sealed) begin(root, r, s)
  }
 }
 function begin(root: string, r: any, s: State): Job {
  const seq = ++counter,
   control = new AbortController()
  const timer = setTimeout(() => control.abort(), wait)
  timer.unref()
  running.add(control)
  const dir = r.dir,
   base = r.base
  const job: Job = {seq, control, done: Promise.resolve()}
  s.running = job
  job.done = (async () => {
   try {
    const slot = await authorize(root, r)
    if (!slot || control.signal.aborted) return
    const stats = sanitize(await collect(slot, base, control.signal), max)
    if (!stats || stopped || control.signal.aborted || seq < s.floor || seq <= s.applied || r.cleaned || r.dir !== dir || r.base !== base) return
    s.applied = seq
    const changed = JSON.stringify(stats) !== JSON.stringify(r.fileStats)
    r.fileStats = stats
    if (changed)
     try {
      options.onChange?.(r)
     } catch {}
   } catch {
    /* Statistics are optional. Keep the last successful values. */
   } finally {
    clearTimeout(timer)
    running.delete(control)
    if (s.running === job) s.running = undefined
    drain()
   }
  })()
  return job
 }
 return {
  // Starts a sample unless one is already running for this run. With queue,
  // a busy request runs as soon as capacity allows.
  sample(root: string, r: any, queue = false) {
   if (stopped || !r || typeof r !== 'object') return false
   const s = state(r)
   if (s.sealed) return false
   if (s.running || running.size >= cap) {
    if (queue) queued.set(r, root)
    return false
   }
   begin(root, r, s)
   return true
  },
  // Supersedes any earlier sample and captures the final statistics. Resolves
  // within a bounded time and never rejects.
  async finalize(root: string, r: any) {
   if (stopped || !r || typeof r !== 'object') return
   const s = state(r)
   queued.delete(r)
   s.sealed = true
   try {
    const previous = s.running
    if (previous) {
     previous.control.abort()
     await within(previous.done, wait)
    }
    s.floor = counter + 1
    const job = begin(root, r, s)
    if (!(await within(job.done, wait))) {
     job.control.abort()
     await within(job.done, Math.min(wait, 2000))
    }
   } catch {
   } finally {
    s.sealed = false
   }
  },
  busy: () => running.size,
  stop() {
   stopped = true
   queued.clear()
   for (const control of running) control.abort()
  }
 }
}
