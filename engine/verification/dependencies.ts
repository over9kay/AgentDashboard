import * as fs from 'node:fs/promises'
import path from 'node:path'
import {setTimeout as delay} from 'node:timers/promises'
import {ci, projectFacts} from './verification-detect.ts'
import * as npm from './dependencies-npm.ts'
import {preparePython} from './dependencies-python.ts'
import {runCheck} from '../git/git2.ts'

export type Environment = {prefix: string; cleanup: () => Promise<void>; output: string}
const empty: Environment = {prefix: '', cleanup: async () => {}, output: ''}
type Progress = (label: string) => void

// Concurrent npm starts on Windows can leave one of the sandboxed children
// temporarily unable to create node_modules. Only built-in installs share this
// queue. Worktrees, builders, tests and reviewers remain independent.
const installers = new Set<() => void>()
async function reserveInstaller(signal: AbortSignal, progress: Progress) {
 signal.throwIfAborted()
 if (installers.size) progress('Waiting for npm installer')
 signal.throwIfAborted()
 const {promise, resolve, reject} = Promise.withResolvers<void>()
 const release = () => {
  const front = installers.values().next().value
  if (installers.delete(resolve) && front === resolve) installers.values().next().value?.()
 }
 const cancel = () => {
  release()
  reject(signal.reason)
 }
 installers.add(resolve)
 if (installers.size === 1) resolve()
 signal.addEventListener('abort', cancel, {once: true})
 try {
  await promise
  signal.throwIfAborted()
  return release
 } finally {
  signal.removeEventListener('abort', cancel)
 }
}

function temporaryInstallError(error: any, modules: string) {
 const output = String(error.output || error.message || '')
 if (!/^npm (?:error|ERR!) code (?:EPERM|EBUSY|EACCES)\s*$/im.test(output)) return false
 const reported = output.match(/^npm (?:error|ERR!) path (.+)$/im)?.[1]?.trim()
 if (!reported || !path.isAbsolute(reported)) return false
 const rel = path.relative(modules, reported)
 return !path.isAbsolute(rel) && rel !== '..' && !rel.startsWith('..' + path.sep)
}

// A rejected install is untrusted. Read its output, then its message, as property access would.
function failureText(error: unknown): unknown {
 if (typeof error !== 'object' || error === null) return undefined
 return ('output' in error && error.output) || ('message' in error ? error.message : undefined)
}

async function ensureModulesPath(modules: string) {
 const dir = await fs.lstat(modules).catch(e => {
  if (e.code !== 'ENOENT') throw e
 })
 if (dir && (!dir.isDirectory() || dir.isSymbolicLink())) throw Error('Unsafe dependency directory.')
 return dir
}

async function install(cwd: string, modules: string, locked: boolean, runner: typeof runCheck, signal: AbortSignal, progress: Progress) {
 const windows = process.platform === 'win32'
 const release = windows ? await reserveInstaller(signal, progress) : undefined
 try {
  let warmed = false,
   retries = 0
  for (;;) {
   signal.throwIfAborted()
   await ensureModulesPath(modules)
   progress('Installing npm dependencies')
   signal.throwIfAborted()
   try {
    return await runner(cwd, ci, signal)
   } catch (e) {
    signal.throwIfAborted()
    if (windows && retries < 2 && temporaryInstallError(e, modules)) {
     progress('Retrying npm after a Windows file lock')
     await delay([600, 1800][retries++], undefined, {signal})
    } else if (!warmed && locked && /ENOTCACHED|only-if-cached|cache (?:miss|is empty)|EINTEGRITY/i.test(String(failureText(e)))) {
     warmed = true
     progress('Downloading missing npm packages')
     await npm.warmNpm(cwd, signal)
    } else throw e
   }
  }
 } finally {
  release?.()
 }
}

// Called only for isolated builder, detached test and combined candidate trees.
// A custom command keeps its original behavior. The built-in offline npm
// command also covers the two pre-existing, manually configured projects.
export async function prepareDependencies(
 b: any,
 cwd: string,
 signal: AbortSignal,
 progress: Progress,
 runner: typeof runCheck = runCheck,
 forBuilder = false
): Promise<Environment> {
 signal.throwIfAborted()
 const id = b.verification?.selected || ''
 if (b.setup && b.setup !== ci) return {...empty, output: await runner(cwd, b.setup, signal)}
 if (!b.setup && id.includes('python') && !forBuilder) {
  progress('Preparing Python dependencies')
  return {...empty, ...(await preparePython(cwd, runner, signal, id === 'python-pytest'))}
 }
 if (!b.setup && !/^(?:npm-|node-|bootstrap-node|coordinator-node)/.test(id)) return empty
 const {signals, dependencies, locked, files} = await projectFacts(cwd)
 if (!b.setup && (!signals.npm || (!dependencies && !locked))) return empty
 if ([...files].some(k => /^node_modules(?:\/|$)/i.test(k))) throw Error('Remove tracked node_modules before automatic setup.')
 const modules = path.join(cwd, 'node_modules')
 await ensureModulesPath(modules)
 let removeLock = empty.cleanup
 try {
  if (!locked && !b.setup) {
   if ([...files].some(file => /^\.npmrc$/i.test(file))) throw Error('Commit a public npm lockfile for projects with custom registry settings.')
   if (files.has('yarn.lock') || files.has('pnpm-lock.yaml') || files.has('bun.lock') || files.has('bun.lockb'))
    throw Error('This project requires another package manager.')
   progress('Resolving public npm dependencies')
   removeLock = await npm.prepareUnlocked(cwd, signal)
  }
  const output = await install(cwd, modules, locked, runner, signal, progress)
  signal.throwIfAborted()
  // Keep generated packages out of status and the builder's Git diff even
  // if the project does not ship a .gitignore. Never edit a tracked file.
  const dir = await ensureModulesPath(modules)
  if (dir) {
   await fs.writeFile(path.join(modules, '.gitignore'), '*\n', {flag: 'wx'}).catch(e => {
    if (e.code !== 'EEXIST') throw e
   })
  }
  return {...empty, output}
 } finally {
  await removeLock()
 }
}
