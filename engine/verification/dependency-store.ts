// Verified, copy-only dependency store. An entry is the folder <store>/<key> with a `tree` folder and a manifest.json
// written last. Entries are only ever copied into a fresh destination with streams, hashing every byte. Nothing here
// creates a hard link, junction or symbolic link, so no two worktrees ever share a writable file.

import {createHash, randomUUID} from 'node:crypto'
import {setMaxListeners} from 'node:events'
import {createReadStream, createWriteStream} from 'node:fs'
import {lstat, mkdir, readdir, readFile, rename, rm, unlink, utimes, writeFile} from 'node:fs/promises'
import path from 'node:path'
import {Transform} from 'node:stream'
import {pipeline} from 'node:stream/promises'

export type InstallFacts = {lock: string; manifest: string; npmrc: string; node: string; npm: string; platform: string; arch: string; policy: string}
export type StoreSource = 'store-hit' | 'store-miss' | 'bypass'
export type Materialized = {source: StoreSource; output: string}
export type DependencyStore = {
 materialize: (key: string, dest: string, signal: AbortSignal, install: () => Promise<string>, progress: (label: string) => void) => Promise<Materialized>
 prune: (max?: number) => Promise<void>
}

const FIELDS = ['arch', 'lock', 'manifest', 'node', 'npm', 'npmrc', 'platform', 'policy'] as const
const KEY = /^[0-9a-f]{64}$/
const LEFTOVER = /^([0-9a-f]{64})\.(tmp|bad)-(.+)$/
const HOUR = 60 * 60 * 1000
const WIDTH = 16
const corrupt = 'The stored dependency entry does not match its manifest.'
const restored = 'Copied dependencies from the verified store.'

// Shared by every store in this process: one build per key, entries being read and folders being written.
const building = new Map<string, Promise<void>>()
const reading = new Map<string, number>()
const writing = new Set<string>()

/** SHA-256 of a canonical JSON with sorted keys. A difference in any field gives a different key. */
export function installKey(facts: InstallFacts): string {
 const canonical: Record<string, string> = {}
 for (const field of FIELDS) {
  const value = facts[field]
  if (typeof value !== 'string') throw Error('Invalid install facts.')
  canonical[field] = value
 }
 return createHash('sha256').update(JSON.stringify(canonical)).digest('hex')
}

type FileRecord = {path: string; size: number; sha256: string}
type Manifest = {key: string; dirs: string[]; files: FileRecord[]}
type Tree = {dirs: string[]; files: string[]; special: boolean}

const record = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)

function safePath(rel: unknown): rel is string {
 return (
  typeof rel === 'string' &&
  rel.length > 0 &&
  rel.length <= 1024 &&
  rel.split('/').every(part => part !== '' && part !== '.' && part !== '..' && !/[\\:*?"<>|]/.test(part) && part.split('').every(c => c >= ' '))
 )
}

function parent(rel: string) {
 const end = rel.lastIndexOf('/')
 return end < 0 ? '' : rel.slice(0, end)
}

function readManifest(text: string, key: string): Manifest {
 const value: unknown = JSON.parse(text)
 if (!record(value) || value.key !== key || !Array.isArray(value.dirs) || !Array.isArray(value.files)) throw Error(corrupt)
 const dirs: string[] = []
 const known = new Set<string>([''])
 for (const dir of value.dirs) {
  if (!safePath(dir) || known.has(dir) || !known.has(parent(dir))) throw Error(corrupt)
  known.add(dir)
  dirs.push(dir)
 }
 const files: FileRecord[] = []
 const seen = new Set<string>()
 for (const file of value.files) {
  if (!record(file)) throw Error(corrupt)
  const {path: rel, size, sha256} = file
  if (!safePath(rel) || seen.has(rel) || known.has(rel) || !known.has(parent(rel))) throw Error(corrupt)
  if (typeof size !== 'number' || !Number.isSafeInteger(size) || size < 0 || typeof sha256 !== 'string' || !KEY.test(sha256)) throw Error(corrupt)
  seen.add(rel)
  files.push({path: rel, size, sha256})
 }
 return {key, dirs, files}
}

// Lists every directory and regular file below root with '/' separators, parents first.
// Any other entry (a symbolic link, junction, device or unsafe name) marks the tree as special.
async function walk(root: string): Promise<Tree> {
 const tree: Tree = {dirs: [], files: [], special: false}
 const pending = ['']
 for (let rel = pending.pop(); rel !== undefined; rel = pending.pop()) {
  for (const entry of await readdir(rel ? path.join(root, rel) : root, {withFileTypes: true})) {
   const child = rel ? rel + '/' + entry.name : entry.name
   if (!safePath(child)) tree.special = true
   else if (entry.isDirectory()) {
    tree.dirs.push(child)
    pending.push(child)
   } else if (entry.isFile()) tree.files.push(child)
   else tree.special = true
   if (tree.special) return tree
  }
 }
 tree.dirs.sort()
 tree.files.sort()
 return tree
}

const sameList = (a: readonly string[], b: readonly string[]) => a.length === b.length && a.every((item, i) => item === b[i])

// The source of a copy could not be read, or its bytes did not match the manifest. Only this sets a stored entry aside;
// a problem on the writing side (a full disk, a locked file) says nothing about the entry.
class Damaged extends Error {}

// Streams one regular file into a new file (never an existing one) and hashes the bytes on the way.
async function copyHashed(from: string, to: string, signal: AbortSignal) {
 const hash = createHash('sha256')
 let size = 0
 const failed: {side?: 'read' | 'write'} = {}
 const source = createReadStream(from)
 const sink = createWriteStream(to, {flags: 'wx'})
 // The side that fails first emits first; pipeline only then destroys the other side with the same error.
 source.on('error', () => {
  failed.side ??= 'read'
 })
 sink.on('error', () => {
  failed.side ??= 'write'
 })
 try {
  await pipeline(
   source,
   new Transform({
    transform(chunk, _, done) {
     hash.update(chunk)
     size += chunk.length
     done(null, chunk)
    }
   }),
   sink,
   {signal}
  )
 } catch (error) {
  if (failed.side === 'read' && !signal.aborted) throw new Damaged(corrupt, {cause: error})
  throw error
 }
 return {size, sha256: hash.digest('hex')}
}

// Runs work over items with bounded concurrency. The first failure stops the rest, and every started copy
// has settled (and closed its files) before the failure is rethrown.
async function parallel<T>(items: readonly T[], signal: AbortSignal, work: (item: T, index: number, signal: AbortSignal) => Promise<void>) {
 const local = new AbortController()
 const inner = AbortSignal.any([signal, local.signal])
 // Every running copy listens on inner. Avoid MaxListenersExceededWarning for a full node_modules.
 setMaxListeners(WIDTH + 1, inner)
 const failures: unknown[] = []
 let next = 0
 const worker = async () => {
  while (!failures.length && next < items.length) {
   const index = next++
   try {
    inner.throwIfAborted()
    await work(items[index], index, inner)
   } catch (error) {
    failures.push(error)
    local.abort()
   }
  }
 }
 await Promise.all(Array.from({length: Math.min(WIDTH, items.length)}, worker))
 if (failures.length) throw failures[0]
}

async function missing(file: string) {
 try {
  await lstat(file)
  return false
 } catch (error) {
  if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return true
  throw error
 }
}

// Removes a folder this module owns. A link is removed itself and never followed.
async function remove(target: string) {
 const info = await lstat(target).catch(() => undefined)
 if (!info) return
 await (info.isSymbolicLink() ? unlink(target) : rm(target, {recursive: true, force: true, maxRetries: 3})).catch(() => {})
}

function until(pending: Promise<void>, signal: AbortSignal) {
 return new Promise<void>((resolve, reject) => {
  const abort = () => reject(signal.reason)
  if (signal.aborted) {
   abort()
   return
  }
  signal.addEventListener('abort', abort, {once: true})
  pending.then(() => {
   signal.removeEventListener('abort', abort)
   resolve()
  })
 })
}

async function checkRoot(root: string) {
 const info = await lstat(root)
 if (!info.isDirectory() || info.isSymbolicLink()) throw Error('Unsafe dependency store directory.')
}

export async function openStore(dir: string): Promise<DependencyStore> {
 const root = path.resolve(dir)
 await mkdir(root, {recursive: true})
 await checkRoot(root)
 const id = (key: string) => root + '\0' + key

 async function setAside(entry: string, key: string) {
  await rename(entry, path.join(root, key + '.bad-' + Date.now())).catch(() => remove(entry))
 }

 // Copies a verified entry into dest (which must not exist yet).
 // 'miss': nothing usable is stored; a broken or unreadable entry has been set aside.
 // 'blocked': the destination could not be written; the partial copy is removed and the entry is kept.
 async function restore(key: string, dest: string, signal: AbortSignal): Promise<'hit' | 'miss' | 'blocked'> {
  const entry = path.join(root, key)
  const tree = path.join(entry, 'tree')
  let manifest: Manifest
  try {
   if (await missing(entry)) return 'miss'
   const info = await lstat(entry)
   const top = await lstat(tree)
   if (!info.isDirectory() || info.isSymbolicLink() || !top.isDirectory() || top.isSymbolicLink()) throw Error(corrupt)
   manifest = readManifest(await readFile(path.join(entry, 'manifest.json'), 'utf8'), key)
   const found = await walk(tree)
   if (
    found.special ||
    !sameList(found.dirs, manifest.dirs) ||
    !sameList(
     found.files,
     manifest.files.map(file => file.path)
    )
   )
    throw Error(corrupt)
  } catch {
   signal.throwIfAborted()
   await setAside(entry, key)
   return 'miss'
  }
  signal.throwIfAborted()
  await mkdir(dest)
  try {
   for (const dir of manifest.dirs) {
    signal.throwIfAborted()
    await mkdir(path.join(dest, dir))
   }
   await parallel(manifest.files, signal, async (file, _, inner) => {
    const copied = await copyHashed(path.join(tree, file.path), path.join(dest, file.path), inner)
    if (copied.size !== file.size || copied.sha256 !== file.sha256) throw new Damaged(corrupt)
   })
   signal.throwIfAborted()
  } catch (error) {
   await remove(dest)
   signal.throwIfAborted()
   if (!(error instanceof Damaged)) return 'blocked'
   await setAside(entry, key)
   return 'miss'
  }
  const now = new Date()
  await utimes(path.join(entry, 'manifest.json'), now, now).catch(() => {})
  return 'hit'
 }

 // Stores a hashed copy of a finished install. A problem only means nothing is stored; cancellation still rejects.
 async function snapshot(key: string, dest: string, signal: AbortSignal): Promise<StoreSource> {
  const tmp = path.join(root, key + '.tmp-' + randomUUID())
  let found: Tree
  try {
   const info = await lstat(dest)
   if (!info.isDirectory() || info.isSymbolicLink()) return 'bypass'
   found = await walk(dest)
   if (found.special) return 'bypass'
  } catch {
   signal.throwIfAborted()
   return 'store-miss'
  }
  writing.add(tmp)
  try {
   signal.throwIfAborted()
   await mkdir(tmp)
   const tree = path.join(tmp, 'tree')
   await mkdir(tree)
   for (const dir of found.dirs) await mkdir(path.join(tree, dir))
   const files: FileRecord[] = new Array(found.files.length)
   await parallel(found.files, signal, async (rel, index, inner) => {
    files[index] = {path: rel, ...(await copyHashed(path.join(dest, rel), path.join(tree, rel), inner))}
   })
   signal.throwIfAborted()
   const manifest: Manifest = {key, dirs: found.dirs, files}
   await writeFile(path.join(tmp, 'manifest.json'), JSON.stringify(manifest), {flag: 'wx'})
   await rename(tmp, path.join(root, key))
  } catch {
   await remove(tmp)
   signal.throwIfAborted()
  } finally {
   writing.delete(tmp)
  }
  return 'store-miss'
 }

 // The store only saves work. Any store-side problem other than a cancel runs the caller's install as usual.
 async function produce(key: string, dest: string, signal: AbortSignal, install: () => Promise<string>): Promise<Materialized> {
  signal.throwIfAborted()
  // Never mix a stored tree into an existing destination, and never delete it. An unknown state counts as existing.
  if (!(await missing(dest).catch(() => false))) return {source: 'bypass', output: await install()}
  // dest did not exist before this call, so a cancel removes whatever the install left there.
  const fresh = async (store: boolean): Promise<Materialized> => {
   try {
    const output = await install()
    signal.throwIfAborted()
    return {source: store ? await snapshot(key, dest, signal) : 'bypass', output}
   } catch (error) {
    if (!signal.aborted) throw error
    await remove(dest)
    throw signal.reason
   }
  }
  try {
   // The folder may have been removed since openStore. It must still not be a link or junction.
   await mkdir(root, {recursive: true})
   await checkRoot(root)
  } catch {
   signal.throwIfAborted()
   return fresh(false)
  }
  signal.throwIfAborted()
  reading.set(id(key), (reading.get(id(key)) ?? 0) + 1)
  let state: 'hit' | 'miss' | 'blocked'
  try {
   state = await restore(key, dest, signal)
  } finally {
   const left = (reading.get(id(key)) ?? 1) - 1
   if (left) reading.set(id(key), left)
   else reading.delete(id(key))
  }
  if (state === 'hit') return {source: 'store-hit', output: restored}
  // A blocked copy leaves a good entry in place, so there is nothing to store.
  return fresh(state === 'miss')
 }

 async function materialize(key: string, dest: string, signal: AbortSignal, install: () => Promise<string>, progress: (label: string) => void) {
  signal.throwIfAborted()
  if (!KEY.test(key)) throw Error('Invalid dependency install key.')
  const target = path.resolve(dest)
  // Wait until no build for this key is running, then become its only builder. Nothing awaits between the last check
  // and the claim, so two waiters released together never build at the same time.
  let waited = false
  for (let pending = building.get(id(key)); pending; pending = building.get(id(key))) {
   if (!waited) progress('Waiting for a matching dependency install')
   waited = true
   await until(pending, signal)
  }
  const done = Promise.withResolvers<void>()
  building.set(id(key), done.promise)
  try {
   return await produce(key, target, signal, install)
  } finally {
   building.delete(id(key))
   done.resolve()
  }
 }

 async function prune(max = 8) {
  if (!Number.isSafeInteger(max) || max < 0) throw Error('Invalid dependency store size.')
  await mkdir(root, {recursive: true})
  await checkRoot(root)
  const now = Date.now()
  const entries: {name: string; used: number}[] = []
  for (const name of await readdir(root)) {
   const full = path.join(root, name)
   if (KEY.test(name)) {
    if (building.has(id(name)) || reading.has(id(name))) continue
    const info = await lstat(path.join(full, 'manifest.json')).catch(() => undefined)
    entries.push({name, used: info?.mtimeMs ?? 0})
    continue
   }
   const leftover = LEFTOVER.exec(name)
   if (!leftover || writing.has(full)) continue
   const info = await lstat(full).catch(() => undefined)
   if (!info) continue
   const time = leftover[2] === 'bad' && /^\d+$/.test(leftover[3]) ? Number(leftover[3]) : info.mtimeMs
   if (now - time > HOUR) await remove(full)
  }
  entries.sort((a, b) => b.used - a.used)
  for (const {name} of entries.slice(max)) await remove(path.join(root, name))
 }

 return {materialize, prune}
}
