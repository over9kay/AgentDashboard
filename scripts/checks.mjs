// Test discovery and runner for AgentDashboard (Nexus). Dependency free.
//
// Discovery only reads explicit source roots, so the result is identical on the
// flat layout and after modules move into src/, engine/, integrations/ and tests/.
// node --test receives an explicit file list through spawn with an argument array.
// No shell is involved, so PowerShell, cmd and POSIX shells behave the same.
//
//  node scripts/checks.mjs            run every discovered test
//  node scripts/checks.mjs --list     print the discovered files only
//  node scripts/checks.mjs <options>  forward node --test options, for example
//                                     --test-name-pattern=backup
//
// Runtime and package manager versions are recorded in package.json.
//
// Importing this module has no side effects. The CLI runs only when executed directly.
import {spawn} from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import {fileURLToPath} from 'node:url'

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
// Folders searched recursively when they exist. The repository root itself is
// searched non-recursively.
export const SOURCE_ROOTS = Object.freeze(['backup', 'monitor', 'scripts', 'src', 'engine', 'integrations', 'tests'])
// Never entered at any depth (compared case-insensitively). Dot folders such as
// .git, .state-cloud, .state-chat-*, .wrangler and .worktrees are skipped as well.
export const EXCLUDED_DIRS = Object.freeze([
 'node_modules',
 'dist',
 'build',
 'out',
 'coverage',
 'generated',
 'state',
 'worktree',
 'worktrees',
 'bower_components'
])
export const LIMITS = Object.freeze({maxDepth: 12, maxEntries: 20000, maxFiles: 2000})
const TEST_FILE = /\.test\.(?:ts|mjs)$/
const excluded = new Set(EXCLUDED_DIRS)

/** @typedef {'file' | 'dir' | 'link' | 'other'} EntryKind */
/** @typedef {{name: string, kind: EntryKind}} DirectoryEntry */
/**
 * Lists one folder. A missing listing or a missing entry is skipped.
 * @typedef {(dir: string) => ReadonlyArray<DirectoryEntry | null | undefined> | null | undefined} ListDirectory
 */

/** @param {string} value */
const toPosix = value => String(value).replace(/\\/g, '/')
// 'C:\\repo\\' -> 'C:/repo', 'C:\\' -> 'C:/', '' -> '.'
/** @param {string} root */
const normalizeRoot = root => {
 const value = toPosix(root)
 const trimmed = value.replace(/\/+$/, '')
 if (!trimmed) return value ? '/' : '.'
 return /^[A-Za-z]:$/.test(trimmed) ? trimmed + '/' : trimmed
}
/**
 * @param {string} a
 * @param {string} b
 */
const join = (a, b) => (a.endsWith('/') ? a + b : a + '/' + b)
// A plain entry name only. Separators, '.', '..' and empty names are never followed.
/** @param {unknown} name */
const safeName = name => typeof name === 'string' && name !== '' && name !== '.' && name !== '..' && !/[\\/]/.test(name)
// A listed entry with a safe name. Missing entries are skipped.
/**
 * @param {DirectoryEntry | null | undefined} entry
 * @returns {entry is DirectoryEntry}
 */
const usable = entry => !!entry && safeName(entry.name)
/** @param {string} name */
const skipDir = name => {
 const lower = name.toLowerCase()
 return lower.startsWith('.') || excluded.has(lower) || /^state[-_.]/.test(lower)
}
// Smoke scripts (*smoke*.mjs) are launched separately by their own npm scripts.
/** @param {string} name */
const isTest = name => TEST_FILE.test(name) && !/smoke/i.test(name)

// Real directory listing. Dirent types come from lstat semantics, so symbolic
// links and Windows junctions are reported as 'link' and never followed.
/**
 * @param {string} dir
 * @returns {DirectoryEntry[]}
 */
export function listDirectory(dir) {
 let entries
 try {
  entries = fs.readdirSync(dir, {withFileTypes: true})
 } catch (error) {
  const code = typeof error === 'object' && error !== null && 'code' in error ? error.code : undefined
  if (code === 'ENOENT' || code === 'ENOTDIR') return []
  throw error
 }
 return entries.map(entry => ({name: entry.name, kind: entry.isSymbolicLink() ? 'link' : entry.isDirectory() ? 'dir' : entry.isFile() ? 'file' : 'other'}))
}

// Returns a sorted, de-duplicated list of test files relative to root using
// forward slashes. listDir(dir) receives a forward-slash path (root + relative
// folder) and returns [{name,kind}] where kind is 'file', 'dir', 'link' or 'other'.
// Only 'file' and 'dir' entries are used. Exceeding a limit throws rather than
// silently dropping tests.
/**
 * @param {string} [root]
 * @param {ListDirectory} [listDir]
 * @param {Partial<Record<keyof typeof LIMITS, number>>} [limits]
 * @returns {string[]}
 */
export function discoverTests(root = ROOT, listDir = listDirectory, limits = {}) {
 const {maxDepth, maxEntries, maxFiles} = {...LIMITS, ...limits}
 const base = normalizeRoot(root)
 /** @type {Set<string>} */
 const found = new Set()
 let seen = 0
 /** @param {string} rel */
 const read = rel => {
  const entries = listDir(rel ? join(base, rel) : base) || []
  seen += entries.length
  if (seen > maxEntries)
   throw Error('Test discovery stopped after ' + maxEntries + ' directory entries. Check the source folders for generated or copied content.')
  return entries.filter(usable)
 }
 /** @param {string} file */
 const add = file => {
  found.add(file)
  if (found.size > maxFiles)
   throw Error('Test discovery found more than ' + maxFiles + ' test files. Check the source folders for generated or copied content.')
 }
 /**
  * @param {string} rel
  * @param {number} depth
  */
 const walk = (rel, depth) => {
  if (depth > maxDepth) throw Error('Test discovery exceeded ' + maxDepth + ' folder levels at ' + rel + '.')
  for (const entry of read(rel)) {
   const child = rel + '/' + entry.name
   if (entry.kind === 'file' && isTest(entry.name)) add(child)
   else if (entry.kind === 'dir' && !skipDir(entry.name)) walk(child, depth + 1)
  }
 }
 const roots = new Set(SOURCE_ROOTS)
 for (const entry of read('')) {
  if (entry.kind === 'file' && isTest(entry.name)) add(entry.name)
  else if (entry.kind === 'dir' && roots.has(entry.name)) walk(entry.name, 1)
 }
 return [...found].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))
}

// CLI. Resolves with the exit code instead of exiting so output can flush.
export function main(argv = process.argv.slice(2), root = ROOT) {
 const list = argv.includes('--list')
 const forward = argv.filter(arg => arg !== '--list')
 let files
 try {
  files = discoverTests(root)
 } catch (error) {
  const message = typeof error === 'object' && error !== null && 'message' in error ? error.message : undefined
  console.error('checks: test discovery failed: ' + (message || error))
  return Promise.resolve(2)
 }
 if (!files.length) {
  console.error('checks: no test files found. Expected *.test.ts or *.test.mjs at the repository root or under ' + SOURCE_ROOTS.join(', ') + ' in ' + root)
  return Promise.resolve(1)
 }
 if (list) {
  for (const file of files) console.log(file)
  return Promise.resolve(0)
 }
 // Forwarded options precede the file list because node treats every argument
 // after the first test file as another test file.
 return new Promise(resolve => {
  const child = spawn(process.execPath, ['--test', ...forward, ...files], {cwd: root, stdio: 'inherit', shell: false, windowsHide: true})
  child.on('error', error => {
   console.error('checks: could not start node --test: ' + error.message)
   resolve(1)
  })
  child.on('exit', (code, signal) => {
   if (signal) console.error('checks: node --test stopped by ' + signal)
   resolve(typeof code === 'number' ? code : 1)
  })
 })
}

const direct = () => {
 if (typeof import.meta.main === 'boolean') return import.meta.main
 if (!process.argv[1]) return false
 const self = path.resolve(fileURLToPath(import.meta.url))
 const entry = path.resolve(process.argv[1])
 return process.platform === 'win32' ? self.toLowerCase() === entry.toLowerCase() : self === entry
}
if (direct()) process.exitCode = await main()
