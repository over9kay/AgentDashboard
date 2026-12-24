import * as fs from 'node:fs/promises'
import path from 'node:path'
import {setTimeout as delay} from 'node:timers/promises'
import {ci, projectFacts} from './verification-detect.ts'
import * as npm from './dependencies-npm.ts'
import {preparePython} from './dependencies-python.ts'
import {type DependencyStore, installKey} from './dependency-store.ts'
import {runCheck} from '../git/git2.ts'
import type {InstallMetric} from '../../src/shared/delivery.ts'

export type Environment = {prefix: string; cleanup: () => Promise<void>; output: string}
const empty: Environment = {prefix: '', cleanup: async () => {}, output: ''}
type Progress = (label: string) => void
type InstallStats = {waitedMs: number; retries: number; warmed: boolean}
/** Opt-in 3.8 behaviour. Without it prepareDependencies runs exactly the 3.7 commands. */
export type DependencyOptions = {store?: DependencyStore; onMetric?: (metric: InstallMetric) => void}

// The npm bundled beside the modules dependencies-npm.ts loads.
const npmPackage = 'C:\\Program Files\\nodejs\\node_modules\\npm\\package.json'
const stampName = '.orbit-deps.json'
let npmVersion: Promise<string> | undefined
function bundledNpm() {
 npmVersion ??= fs
  .readFile(npmPackage, 'utf8')
  .then(text => {
   const version = JSON.parse(text)?.version
   return typeof version === 'string' && version ? version : 'unknown'
  })
  .catch(() => 'unknown')
 return npmVersion
}

// A tree can only be reused when every locked package is a registry archive. A workspace, a link or a local `file:`
// package (also when install-links=true packs it) depends on folder contents the key does not cover.
function registryOnly(text: string) {
 const lock: unknown = JSON.parse(text.replace(/^﻿/, ''))
 if (typeof lock !== 'object' || lock === null || !('packages' in lock)) return false
 const {packages} = lock
 if (typeof packages !== 'object' || packages === null || Array.isArray(packages)) return false
 return Object.entries(packages).every(([name, entry]: [string, unknown]) => {
  if (!name) return true
  if (!name.startsWith('node_modules/') || typeof entry !== 'object' || entry === null) return false
  if ('link' in entry && entry.link) return false
  return !('resolved' in entry) || (typeof entry.resolved === 'string' && entry.resolved.startsWith('https://'))
 })
}

// The worktree's own manifest, lockfile and .npmrc. Anything but a regular file, or any problem reading them,
// disables the store; the install then runs exactly as without one.
// Not covered by the key: user and global npm configuration and npm_config_* or NODE_ENV variables inherited by the
// sandboxed npm. They are fixed for an engine process; change them only together with clearing the store folder.
async function storeKey(cwd: string) {
 try {
  const read = async (name: string) => {
   const file = path.join(cwd, name)
   const info = await fs.lstat(file).catch(e => {
    if (e.code !== 'ENOENT') throw e
   })
   if (!info) return undefined
   if (!info.isFile()) throw Error('Not a regular file.')
   return fs.readFile(file, 'utf8')
  }
  const [manifest, shrinkwrap, packageLock, npmrc] = await Promise.all([
   read('package.json'),
   read('npm-shrinkwrap.json'),
   read('package-lock.json'),
   read('.npmrc')
  ])
  // npm ci prefers npm-shrinkwrap.json when both are present.
  const lock = shrinkwrap ?? packageLock
  if (manifest === undefined || lock === undefined || !registryOnly(lock)) return ''
  const version = await bundledNpm()
  return installKey({lock, manifest, npmrc: npmrc ?? '', node: process.version, npm: version, platform: process.platform, arch: process.arch, policy: ci})
 } catch {
  return ''
 }
}

async function readStamp(modules: string) {
 try {
  const file = path.join(modules, stampName)
  const info = await fs.lstat(file)
  if (!info.isFile() || info.size > 4096) return ''
  const key = JSON.parse(await fs.readFile(file, 'utf8'))?.key
  return typeof key === 'string' ? key : ''
 } catch {
  return ''
 }
}

// Never write through an existing entry. A stamp only saves work, so a failure is not an install failure.
async function writeStamp(modules: string, key: string) {
 const file = path.join(modules, stampName)
 try {
  await fs.rm(file, {force: true})
  await fs.writeFile(file, JSON.stringify({key}) + '\n', {flag: 'wx'})
 } catch {
  await fs.rm(file, {force: true}).catch(() => {})
 }
}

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

async function install(
 cwd: string,
 modules: string,
 locked: boolean,
 runner: typeof runCheck,
 signal: AbortSignal,
 progress: Progress,
 stats: InstallStats = {waitedMs: 0, retries: 0, warmed: false}
) {
 const windows = process.platform === 'win32'
 const queued = performance.now()
 const release = windows ? await reserveInstaller(signal, progress) : undefined
 stats.waitedMs += performance.now() - queued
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
     stats.retries++
     await delay([600, 1800][retries++], undefined, {signal})
    } else if (!warmed && locked && /ENOTCACHED|only-if-cached|cache (?:miss|is empty)|EINTEGRITY/i.test(String(failureText(e)))) {
     warmed = true
     stats.warmed = true
     progress('Downloading missing npm packages')
     await npm.warmNpm(cwd, signal)
    } else throw e
   }
  }
 } finally {
  release?.()
 }
}

// The recipes whose npm packages Nexus installs itself, and the lockfiles of tools it does not run.
const npmRecipe = /^(?:npm-|node-|bootstrap-node|coordinator-node)/
const otherLocks = ['yarn.lock', 'pnpm-lock.yaml', 'bun.lock', 'bun.lockb']
type Facts = Pick<Awaited<ReturnType<typeof projectFacts>>, 'dependencies' | 'locked' | 'files'>
type Configured = {setup?: string; verification?: {selected?: string}}
/** Whether the scripts of a project find their npm packages in a candidate that prepareDependencies has prepared. */
export function providesPackages(b: Configured, {dependencies, locked, files}: Facts) {
 if (b.setup || !dependencies) return true
 return npmRecipe.test(b.verification?.selected || '') && (locked || !otherLocks.some(name => files.has(name)))
}

/** Whether the packages live outside the worktree, so that a builder's own copy cannot run the project's checks yet. */
export const needsEnvironment = (b: Configured) => !b.setup && !!b.verification?.selected?.includes('python')

// Called only for isolated builder, detached test and combined candidate trees.
// A custom command keeps its original behavior. The built-in offline npm
// command also covers the two pre-existing, manually configured projects.
export async function prepareDependencies(
 b: any,
 cwd: string,
 signal: AbortSignal,
 progress: Progress,
 runner: typeof runCheck = runCheck,
 forBuilder = false,
 options?: DependencyOptions
): Promise<Environment> {
 const started = performance.now()
 signal.throwIfAborted()
 const id = b.verification?.selected || ''
 if (b.setup && b.setup !== ci) return {...empty, output: await runner(cwd, b.setup, signal)}
 if (needsEnvironment(b) && !forBuilder) {
  progress('Preparing Python dependencies')
  return {...empty, ...(await preparePython(cwd, runner, signal, id === 'python-pytest'))}
 }
 if (!b.setup && !npmRecipe.test(id)) return empty
 const {signals, dependencies, locked, files} = await projectFacts(cwd)
 if (!b.setup && (!signals.npm || (!dependencies && !locked))) return empty
 if ([...files].some(k => /^node_modules(?:\/|$)/i.test(k))) throw Error('Remove tracked node_modules before automatic setup.')
 const modules = path.join(cwd, 'node_modules')
 const existing = await ensureModulesPath(modules)
 const stats: InstallStats = {waitedMs: 0, retries: 0, warmed: false}
 const report = (source: InstallMetric['source']) =>
  options?.onMetric?.({source, ms: Math.round(performance.now() - started), waitedMs: Math.round(stats.waitedMs), retries: stats.retries, warmed: stats.warmed})
 // Keep generated packages out of status and the builder's Git diff even
 // if the project does not ship a .gitignore. Never edit a tracked file.
 const ignoreModules = () =>
  fs.writeFile(path.join(modules, '.gitignore'), '*\n', {flag: 'wx'}).catch(e => {
   if (e.code !== 'EEXIST') throw e
  })
 let removeLock = empty.cleanup
 try {
  if (!locked && !b.setup) {
   if ([...files].some(file => /^\.npmrc$/i.test(file))) throw Error('Commit a public npm lockfile for projects with custom registry settings.')
   if (otherLocks.some(name => files.has(name))) throw Error('This project requires another package manager.')
   progress('Resolving public npm dependencies')
   removeLock = await npm.prepareUnlocked(cwd, signal)
  }
  const key = options?.store && locked ? await storeKey(cwd) : ''
  // A builder only ever keeps its own directory, and only when it was installed for exactly these facts.
  if (key && forBuilder && existing && (await readStamp(modules)) === key) {
   signal.throwIfAborted()
   await ensureModulesPath(modules)
   await ignoreModules()
   report('kept')
   return {...empty, output: 'Kept dependencies installed for the same lockfile and toolchain.'}
  }
  const store = key && !existing ? options?.store : undefined
  const run = () => install(cwd, modules, locked, runner, signal, progress, stats)
  const result = store ? await store.materialize(key, modules, signal, run, progress) : {source: 'npm' as const, output: await run()}
  signal.throwIfAborted()
  const dir = await ensureModulesPath(modules)
  if (dir) {
   await ignoreModules()
   if (key) await writeStamp(modules, key)
  }
  report(result.source)
  return {...empty, output: result.output}
 } finally {
  await removeLock()
 }
}
