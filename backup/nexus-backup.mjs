// Standalone Windows backup and portable recovery tool. No project code is loaded.
import {DatabaseSync, backup} from 'node:sqlite'
import {createCipheriv, createDecipheriv, randomBytes, createHash} from 'node:crypto'
import {gzipSync, gunzipSync} from 'node:zlib'
import {execFile} from 'node:child_process'
import {setTimeout as delay} from 'node:timers/promises'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'

const dbName = '.state-orbit.sqlite',
 syncName = '.state-sync.json'
const fileRE = /^nx1-(\d{13})-([0-9a-f]{16})-(\d{1,9})\.nxb$/
const partSize = 16 * 1024 * 1024
/**
 * @param {string} dir
 * @param {string} name
 */
const read = (dir, name) => fs.readFileSync(path.join(dir, name))
/** @param {string | NodeJS.ArrayBufferView} bytes */
const hash = bytes => createHash('sha256').update(bytes).digest('hex')
/** @type {(ok: unknown, msg: string) => asserts ok} */
const verify = (ok, msg) => {
 if (!ok) throw Error(msg)
}
const iso = () => new Date().toISOString()
const magic = Buffer.from('NEXUS-BACKUP-1\n')
/** @param {string} p */
const safeFile = p => {
 const s = fs.lstatSync(p)
 verify(s.isFile() && !s.isSymbolicLink(), 'Expected a regular file')
}
/** @param {string} p */
function folder(p) {
 const s = fs.lstatSync(p)
 verify(s.isDirectory() && !s.isSymbolicLink(), 'Expected a real directory')
}
/**
 * @template T
 * @param {string} dir
 * @param {(root: string) => T | PromiseLike<T>} fn Runs in a private workspace that is removed afterwards.
 * @returns {Promise<T>}
 */
function temp(dir, fn) {
 const root = fs.mkdtempSync(path.join(dir, 'nx-work-'))
 return Promise.resolve()
  .then(() => fn(root))
  .finally(() => {
   // Only files created in this private, per-run workspace. Never recurse into another directory.
   for (const name of fs.readdirSync(root)) fs.unlinkSync(path.join(root, name))
   fs.rmdirSync(root)
  })
}
/**
 * @param {string} dest
 * @param {string | NodeJS.ArrayBufferView} bytes
 */
function atomic(dest, bytes) {
 const stage = dest + '.' + randomBytes(8).toString('hex') + '.tmp'
 fs.writeFileSync(stage, bytes, {flag: 'wx', flush: true, mode: 0o600})
 try {
  fs.renameSync(stage, dest)
 } catch (e) {
  fs.unlinkSync(stage)
  throw e
 }
}

/**
 * The parts of a Nexus board that a backup counts. inspect() checks their shape.
 * @typedef {object} WorkspaceBoard
 * @property {{archivedAt?: unknown}[]} tasks
 * @property {unknown[]} runs
 * @property {unknown[]} chat
 * @property {{chat: unknown[]}[]} [sessions] Archived chats.
 */
/**
 * Totals that recover() recomputes from the restored database and compares.
 * @typedef {object} Counts
 * @property {number} projects
 * @property {number} tasks
 * @property {number} archivedTasks
 * @property {number} runs
 * @property {number} archivedChats
 * @property {number} messages
 * @property {import('node:sqlite').SQLOutputValue} events
 * @property {import('node:sqlite').SQLOutputValue} lastEvent
 */

/**
 * @param {import('node:sqlite').DatabaseSync} db
 * @returns {Counts}
 */
function inspect(db) {
 db.exec('PRAGMA trusted_schema=OFF')
 const integrity = db.prepare('PRAGMA integrity_check').all()
 verify(integrity.length === 1 && integrity[0].integrity_check === 'ok', 'SQLite integrity check failed')
 const raw = db.prepare('SELECT doc FROM workspace WHERE id=1').get()?.doc
 // String() is the conversion JSON.parse applies itself to a missing or non-text value.
 /** @type {{boards: WorkspaceBoard[]}} */
 const workspace = JSON.parse(String(raw))
 verify(Array.isArray(workspace.boards) && workspace.boards.length > 0, 'Missing Nexus workspace')
 const e = db.prepare('SELECT count(*) n, max(seq) last, sum(NOT json_valid(doc)) invalid FROM events').get()
 verify(e && !e.invalid, 'Invalid event data')
 const totals = {projects: workspace.boards.length, tasks: 0, archivedTasks: 0, runs: 0, archivedChats: 0, messages: 0, events: e.n, lastEvent: e.last}
 for (const b of workspace.boards) {
  verify([b.tasks, b.runs, b.chat, b.sessions ?? []].every(Array.isArray), 'Unexpected Nexus board format')
  totals.tasks += b.tasks.length
  totals.archivedTasks += b.tasks.filter(t => t.archivedAt).length
  totals.runs += b.runs.length
  totals.messages += b.chat.length
  for (const session of b.sessions ?? []) {
   totals.archivedChats++
   totals.messages += session.chat.length
  }
 }
 return totals
}

/** @param {string} dir */
function syncFile(dir) {
 const name = path.join(dir, syncName)
 if (!fs.existsSync(name)) return null
 safeFile(name)
 const data = fs.readFileSync(name)
 verify(data.length < 1024 * 1024 && typeof JSON.parse(data.toString('utf8').replace(/^\uFEFF/, '')) === 'object', 'Invalid sync file')
 return data
}

/**
 * A consistent copy of the Nexus state before encryption.
 * @typedef {object} Snapshot
 * @property {Buffer} database SQLite file bytes.
 * @property {Buffer | null} sync Sync settings file, null without one.
 * @property {Counts} counts
 */
/**
 * Authenticated header at the start of every sealed archive.
 * @typedef {object} BackupHeader
 * @property {number} version
 * @property {string} created
 * @property {Counts} counts
 * @property {number} dbBytes
 * @property {string} dbHash
 * @property {string | null} syncHash Null without a sync file.
 */

/**
 * @param {string} source
 * @param {string} work
 * @returns {Promise<Snapshot>}
 */
export async function capture(source, work) {
 const input = path.join(source, dbName),
  output = path.join(work, 'snapshot.sqlite')
 safeFile(input)
 const db = new DatabaseSync(input, {readOnly: true, timeout: 5000})
 try {
  db.exec('BEGIN')
  db.prepare('SELECT id FROM workspace WHERE id=1').get()
  await backup(db, output, {rate: 1024})
 } finally {
  db.close()
 }
 // Check and normalize the copy. Never checkpoint or change the live database.
 const copy = new DatabaseSync(output)
 let counts
 try {
  copy.exec('PRAGMA journal_mode=DELETE')
  counts = inspect(copy)
 } finally {
  copy.close()
 }
 const database = fs.readFileSync(output),
  sync = syncFile(source)
 fs.unlinkSync(output)
 return {database, sync, counts}
}
/**
 * @param {Snapshot} snapshot
 * @param {Buffer} key
 */
export function seal(snapshot, key) {
 const {database, sync, counts} = snapshot
 const header = {version: 1, created: iso(), counts, dbBytes: database.length, dbHash: hash(database), syncHash: sync ? hash(sync) : null}
 const compressed = gzipSync(Buffer.concat([Buffer.from(JSON.stringify(header) + '\n'), database, sync ?? Buffer.alloc(0)]))
 const nonce = randomBytes(12)
 const cipher = createCipheriv('aes-256-gcm', key, nonce, {authTagLength: 16})
 cipher.setAAD(magic)
 const data = Buffer.concat([cipher.update(compressed), cipher.final()])
 return Buffer.concat([magic, nonce, cipher.getAuthTag(), data]).toString('base64')
}
/**
 * @param {string} text
 * @param {Buffer} key
 */
export function unseal(text, key) {
 const bytes = Buffer.from(text, 'base64'),
  i = magic.length
 verify(bytes.subarray(0, i).equals(magic) && bytes.toString('base64') === text, 'Unknown or damaged backup file')
 const decipher = createDecipheriv('aes-256-gcm', key, bytes.subarray(i, i + 12), {authTagLength: 16})
 decipher.setAAD(magic)
 decipher.setAuthTag(bytes.subarray(i + 12, i + 28))
 const raw = gunzipSync(Buffer.concat([decipher.update(bytes.subarray(i + 28)), decipher.final()]), {maxOutputLength: 1024 ** 3})
 const cut = raw.indexOf(10)
 verify(cut > 0 && cut < 65536, 'Invalid backup header')
 /** @type {BackupHeader} */
 const header = JSON.parse(raw.subarray(0, cut).toString())
 const database = raw.subarray(cut + 1, cut + 1 + header.dbBytes),
  sync = raw.subarray(cut + 1 + header.dbBytes)
 verify(header.version === 1 && hash(database) === header.dbHash && (sync.length ? hash(sync) : null) === header.syncHash, 'Backup checksum mismatch')
 return {header, database, sync}
}

// Never overwrite an existing folder or start a restored controller.
/**
 * @param {string} text
 * @param {Buffer} key
 * @param {string} out
 */
export function recover(text, key, out) {
 const {header, database, sync} = unseal(text, key)
 fs.mkdirSync(out, {mode: 0o700})
 const dbPath = path.join(out, dbName)
 try {
  fs.writeFileSync(dbPath, database, {flag: 'wx', mode: 0o600})
  const db = new DatabaseSync(dbPath, {readOnly: true})
  try {
   verify(JSON.stringify(inspect(db)) === JSON.stringify(header.counts), 'Restored counts mismatch')
  } finally {
   db.close()
  }
  if (sync.length) {
   fs.writeFileSync(path.join(out, syncName), sync, {flag: 'wx', mode: 0o600})
   syncFile(out)
  }
  return header
 } catch (e) {
  for (const name of [dbName, syncName]) if (fs.existsSync(path.join(out, name))) fs.unlinkSync(path.join(out, name))
  fs.rmdirSync(out)
  throw e
 }
}
/**
 * @param {string} text
 * @param {Buffer} key
 * @param {string} work
 */
function verifyRestore(text, key, work) {
 const out = path.join(work, 'verify')
 const header = recover(text, key, out)
 for (const name of [dbName, syncName]) if (fs.existsSync(path.join(out, name))) fs.unlinkSync(path.join(out, name))
 fs.rmdirSync(out)
 return header
}

/** @param {string[]} names */
export function prune(names) {
 // Keep the newest copies, then the latest representative of each older
 // half-hour, day and week. Only manage this tool's unique archive names.
 const half = new Set(),
  day = new Set(),
  week = new Set(),
  remove = []
 let bytes = 0,
  kept = 0
 for (const name of names
  .filter(n => fileRE.test(n))
  .sort()
  .reverse()) {
  const match = name.match(fileRE)
  verify(match, 'Invalid archive name')
  const [, stamp, , size] = match
  const slot = Math.floor(+stamp / 1800000),
   d = Math.floor(slot / 48),
   w = Math.floor(d / 7)
  const wanted = kept < 3 || (half.size < 24 && !half.has(slot)) || (day.size < 30 && !day.has(d)) || (week.size < 8 && !week.has(w))
  if (kept >= 3 && (!wanted || bytes + Number(size) > 480 * 1024 * 1024)) {
   remove.push(name)
   continue
  }
  half.add(slot)
  day.add(d)
  week.add(w)
  bytes += Number(size)
  kept++
 }
 return remove
}
// CLI output can contain paths, credentials or backup data. Only fixed categories
// cross the subprocess boundary into status files and user-facing errors.
const cloudReasons = ['access', 'configuration', 'rate limit', 'service', 'timeout', 'network', 'command', 'verification', 'staging']
/**
 * The fixed category that a failed cloud command attaches to its error, if any.
 * @param {unknown} err
 */
const reasonOf = err => (typeof err === 'object' && err !== null && 'reason' in err ? err.reason : undefined)
/**
 * @param {import('node:child_process').ExecException} err
 * @param {string} out
 * @param {string} stderr
 */
function commandFailure(err, out, stderr) {
 const message = stderr + '\n' + (out || '').slice(0, 2048)
 // Exit statuses are numeric codes and never match a system error name.
 const code = typeof err.code === 'string' ? err.code : ''
 const reason = err.killed
  ? 'timeout'
  : /\b(?:401|403|unauthorized|forbidden|not authenticated|authentication error|permission denied|login required|please log in)\b/i.test(message)
    ? 'access'
    : ['ENOENT', 'EACCES', 'EPERM'].includes(code) || /\b(?:400|404|unknown option|invalid argument|invalid namespace|cannot find module)\b/i.test(message)
      ? 'configuration'
      : /\b(?:429|too many requests|rate limit)\b/i.test(message)
        ? 'rate limit'
        : /\b5\d\d\b/.test(message)
          ? 'service'
          : /\b(?:ETIMEDOUT|timeout|timed out)\b/i.test(message)
            ? 'timeout'
            : /\b(?:ECONNRESET|ENOTFOUND|EAI_AGAIN|ECONNREFUSED|fetch failed|network|socket hang up)\b/i.test(message)
              ? 'network'
              : 'command'
 return Object.assign(Error('Backup command failed (' + reason + ')'), {reason})
}
/**
 * Pagination details that the Cloudflare CLI prints on stderr.
 * @typedef {object} PageInfo
 * @property {string} [cursor]
 */

/**
 * @param {string} command
 * @param {string[]} args
 * @param {string} cwd
 * @param {NodeJS.ProcessEnv} [env]
 * @param {PageInfo} [info] Receives the listing cursor.
 * @param {number} [timeout]
 * @returns {Promise<string>} Trimmed standard output.
 */
function call(command, args, cwd, env = process.env, info, timeout = 90000) {
 return new Promise((resolve, reject) => {
  const child = execFile(command, args, {cwd, env, timeout, maxBuffer: 26 * 1024 * 1024, windowsHide: true, encoding: 'utf8'}, (err, out, stderr) => {
   if (err) return reject(commandFailure(err, out, stderr))
   if (info) {
    const metadata = /result_info:\s*(\{[^\r\n]*\})/.exec(stderr)
    if (metadata)
     try {
      info.cursor = JSON.parse(metadata[1]).cursor
     } catch {
      return reject(Error('Invalid pagination information'))
     }
   }
   resolve(out.trim())
  })
  child.stdin?.end()
 })
}
/** @param {string} name */
const blocks = name => {
 const match = name.match(fileRE)
 verify(match && Number(match[3]) > 0, 'Invalid archive name')
 const count = Math.ceil(Number(match[3]) / partSize)
 return Array.from({length: count}, (_, i) => (i === 0 ? name : name + '.part' + i))
}

/** @param {string} text */
function parseResult(text) {
 try {
  return JSON.parse(text)
 } catch {
  throw Error('Invalid Cloudflare response')
 }
}
/**
 * Cloudflare settings from cloud.json or host.json.
 * @typedef {object} CloudConfig
 * @property {string} account Cloudflare account ID.
 * @property {string} namespace Workers KV namespace ID.
 * @property {string} cli Cloudflare CLI entry script.
 */
/**
 * Receives each failed cloud step. reason may be any thrown value.
 * @callback RecordIssue
 * @param {string} stage
 * @param {unknown} reason
 * @param {number} attempt
 * @returns {void}
 */
/**
 * @typedef {object} CloudStore
 * @property {() => Promise<string[]>} list Archive names, newest first.
 * @property {(name: string) => Promise<string>} get
 * @property {(name: string, text: string, record?: RecordIssue) => Promise<void>} put Uploads, then verifies the read-back.
 * @property {(name: string) => Promise<void>} trim
 * @property {() => boolean} canCatchUp
 */

/**
 * @param {CloudConfig} config
 * @param {string} work
 * @param {(ms?: number) => Promise<void>} [wait]
 * @returns {CloudStore}
 */
export function cloud(config, work, wait = delay) {
 const {account, namespace, cli} = config
 verify(
  [namespace, account].every(v => /^[a-f0-9]{32}$/.test(v)),
  'Check namespace configuration'
 )
 const env = {...process.env, CI: 'true', CLOUDFLARE_ACCOUNT_ID: account}
 // Share an eight-minute ceiling across uploads, read-back and rotation.
 // Leave time for the scheduler lock, local snapshot and final status write.
 let deadline = Infinity
 /**
  * @param {string[]} args
  * @param {PageInfo} [info]
  */
 function request(args, info) {
  const remaining = Math.floor(deadline - performance.now())
  if (remaining <= 0) throw Object.assign(Error('Cloud backup timed out'), {reason: 'timeout'})
  return call(process.execPath, [cli, 'kv', 'keys', ...args, '--namespace-id', namespace], work, env, info, Math.min(90000, remaining))
 }
 /** @param {string[]} args */
 const run = (...args) => request(args)
 /** @returns {Promise<string[]>} */
 async function list() {
  const keys = new Set(),
   seen = new Set()
  /** @type {string | undefined} */
  let cursor = ''
  do {
   /** @type {PageInfo} */
   const info = {}
   const args = ['list', '--prefix', 'nx1-', '--limit', '1000']
   if (cursor) args.push('--cursor', cursor)
   const rows = parseResult(await request(args, info))
   verify(Array.isArray(rows) && (rows.length < 1000 || typeof info.cursor === 'string'), 'Incomplete cloud listing')
   for (const row of rows) if (fileRE.test(row.name)) keys.add(row.name)
   cursor = info.cursor
   verify(!cursor || !seen.has(cursor), 'Cloud listing repeated a page')
   if (cursor) seen.add(cursor)
  } while (cursor)
  return [...keys].sort().reverse()
 }
 /** @param {string} name */
 async function get(name) {
  const values = []
  for (const k of blocks(name)) values.push(await run('get', k))
  const text = values.join('')
  const match = name.match(fileRE)
  verify(match && String(text.length) === match[3] && hash(text).startsWith(match[2]), 'Incomplete cloud download')
  return text
 }
 /**
  * @param {string} name
  * @param {string} text
  * @param {RecordIssue} [record]
  */
 async function put(name, text, record = () => {}) {
  if (!Number.isFinite(deadline)) deadline = performance.now() + 480000
  // One retry budget for the entire snapshot, including multipart uploads.
  const waits = [3000, 12000, 30000]
  // Write later parts first. The first object doubles as the completion marker.
  const keys = blocks(name)
  for (let i = keys.length - 1; i >= 0; i--) {
   const bytes = text.slice(i * partSize, (i + 1) * partSize)
   const part = path.join(work, 'upload.nxb')
   fs.writeFileSync(part, bytes, {flag: 'wx'})
   try {
    for (let attempt = 1; ; attempt++) {
     try {
      await run('put', keys[i], '--file', part)
      break
     } catch (err) {
      const reason = reasonOf(err)
      record('upload', reason, attempt)
      if (!waits.length || performance.now() + waits[0] >= deadline || (typeof reason === 'string' && ['access', 'configuration'].includes(reason))) throw err
      // A lost response may follow a successful write. Reuse exactly the
      // same content-addressed key and staged bytes for an idempotent retry.
      await wait(waits.shift())
     }
    }
   } finally {
    fs.unlinkSync(part)
   }
  }
  let attempt = 0
  for (const ms of [0, 5000, 20000, 45000]) {
   if (ms && performance.now() + ms >= deadline) break
   if (ms) await wait(ms)
   attempt++
   try {
    verify((await get(name)) === text, 'Cloud copy differs')
    return
   } catch (err) {
    record('read-back', reasonOf(err) || 'verification', attempt)
    // A just-uploaded key can still return a temporary 404 on read-back.
    if (reasonOf(err) === 'access') throw err
   }
  }
  throw Error('Could not verify cloud read-back')
 }
 /** @param {string} name */
 async function trim(name) {
  const rows = await list()
  if (!rows.includes(name) || rows[0] !== name) return
  const stale = prune(rows).slice(0, 20).flatMap(blocks)
  if (stale.length) {
   const result = parseResult(await run('bulk-delete', '--body', JSON.stringify(stale), '--force'))
   verify(result.successful_key_count === stale.length && !result.unsuccessful_keys?.length, 'Incomplete cloud retention')
  }
 }
 return {list, get, put, trim, canCatchUp: () => deadline - performance.now() > 240000}
}

/** @param {string} file */
function portableKey(file) {
 const raw = fs.readFileSync(file, 'utf8').trim()
 const key = Buffer.from(raw, 'base64')
 verify(key.length === 32 && key.toString('base64') === raw, 'Invalid recovery key')
 return key
}
/** @param {string} home */
async function windowsKey(home) {
 const root = process.env.SystemRoot
 verify(root !== undefined, 'Unable to open Windows backup key')
 const exe = path.join(root, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
 const script =
  "$ErrorActionPreference='Stop';Add-Type -AssemblyName System.Security; $data=[IO.File]::ReadAllBytes((Join-Path $PWD 'backup.dpapi'));[Convert]::ToBase64String([Security.Cryptography.ProtectedData]::Unprotect($data,$null,'CurrentUser'))"
 const key = Buffer.from(await call(exe, ['-NoProfile', '-NonInteractive', '-Command', script], home), 'base64')
 verify(key.length === 32, 'Unable to open Windows backup key')
 return key
}
/**
 * @typedef {CloudConfig & {source: string, local: string}} BackupConfig
 */
/**
 * @typedef {object} BackupPoint
 * @property {string} at
 * @property {string} name
 */
/**
 * @typedef {object} CloudIssue
 * @property {string} at
 * @property {string} stage upload, read-back, catch-up or retention.
 * @property {string} reason One of cloudReasons.
 * @property {number} attempt
 */
/**
 * Contents of status.json. Only fixed categories, times, counts and archive names.
 * @typedef {object} BackupState
 * @property {string} [attempt]
 * @property {boolean} [ok]
 * @property {string} [warning]
 * @property {Counts} [counts]
 * @property {BackupPoint} [local] Last verified local copy.
 * @property {BackupPoint} [cloud] Last verified Cloudflare copy.
 * @property {CloudIssue} [lastCloudIssue]
 * @property {string[]} [pendingUploads] Local archives that still need a cloud copy.
 */
/**
 * The cloud operations that save() uses. An injected store may omit canCatchUp.
 * @typedef {Pick<CloudStore, 'put' | 'trim'> & Partial<Pick<CloudStore, 'canCatchUp'>>} UploadTarget
 */

// A failed point stays eligible only while its authenticated local file is
// retained. Repair one per later job, after the new upload has been verified.
/**
 * @param {BackupConfig} config
 * @param {Buffer} key
 * @param {BackupState} state
 * @param {Pick<CloudStore, 'put'>} remote
 * @param {RecordIssue} record
 */
async function catchUp(config, key, state, remote, record) {
 if (!state.pendingUploads?.length) return
 folder(config.local)
 const files = new Set(fs.readdirSync(config.local))
 state.pendingUploads = state.pendingUploads.filter(name => files.has(name))
 const name = state.pendingUploads[0]
 if (!name) return
 const file = path.join(config.local, name)
 try {
  safeFile(file)
  const match = name.match(fileRE)
  verify(match, 'Invalid archive name')
  const [, , prefix, size] = match
  verify(fs.statSync(file).size === +size, 'Local archive changed')
  const text = fs.readFileSync(file, 'utf8')
  verify(text.length === +size && hash(text).startsWith(prefix), 'Local archive changed')
  unseal(text, key)
  await remote.put(name, text, (_, reason, attempt) => record('catch-up', reason, attempt))
  state.pendingUploads.shift()
 } catch (err) {
  // One damaged point must not prevent other valid points from catching up.
  state.pendingUploads.push(...state.pendingUploads.splice(0, 1))
  throw err
 }
}

/**
 * @param {BackupConfig} config
 * @param {Buffer} key
 * @param {string} work
 * @param {BackupState} state Updated in place.
 * @param {UploadTarget} [remote]
 * @param {boolean} [safety] Safety copy before a restore: no pruning, catch-up or cloud retention.
 */
export async function save(config, key, work, state, remote = cloud(config, work), safety = false) {
 const snapshot = await capture(config.source, work)
 const text = seal(snapshot, key)
 const name = 'nx1-' + Date.now() + '-' + hash(text).slice(0, 16) + '-' + text.length + '.nxb'
 const checked = verifyRestore(text, key, work)
 verify(checked.dbHash === hash(snapshot.database), 'Snapshot verification failed')
 state.counts = checked.counts
 let failures = 0
 try {
  folder(config.local)
  const dest = path.join(config.local, name)
  atomic(dest, text)
  verify(fs.readFileSync(dest, 'utf8') === text, 'Local read-back failed')
  state.local = {at: iso(), name}
  const files = fs.readdirSync(config.local).filter(n => fileRE.test(n))
  if (!safety && files.sort().at(-1) === name)
   for (const old of prune(files)) {
    const oldPath = path.join(config.local, old)
    safeFile(oldPath)
    fs.unlinkSync(oldPath)
   }
 } catch {
  failures++
  state.warning = 'Check the local backup drive.'
 }
 /**
  * @param {string} stage
  * @param {unknown} reason Any thrown value. Only a known category is stored.
  * @param {number} [attempt]
  */
 const record = (stage, reason, attempt = 1) => {
  state.lastCloudIssue = {at: iso(), stage, reason: typeof reason === 'string' && cloudReasons.includes(reason) ? reason : 'command', attempt}
 }
 let stage = 'upload'
 const previous = state.lastCloudIssue
 try {
  await remote.put(name, text, record)
  state.cloud = {at: iso(), name}
  if (!safety) {
   stage = 'catch-up'
   const latest = state.lastCloudIssue
   try {
    if (remote.canCatchUp?.() !== false) await catchUp(config, key, state, remote, record)
   } catch (err) {
    if (state.lastCloudIssue === latest) record(stage, reasonOf(err) || 'verification')
   }
   stage = 'retention'
   await remote.trim(name)
  }
 } catch (err) {
  failures++
  if (stage === 'upload' && state.local?.name === name) {
   state.pendingUploads = [...new Set([...(state.pendingUploads || []), name])].slice(-64)
  }
  if (stage === 'retention' || state.lastCloudIssue === previous) record(stage, reasonOf(err) || 'staging')
  const issue = state.lastCloudIssue
  verify(issue, 'Backup was incomplete')
  state.warning = (state.warning || '') + ' Cloudflare KV ' + issue.stage + ' failed (' + issue.reason + ').'
 }
 verify(!failures, 'Backup was incomplete')
 return name
}
export {fileRE, hash, windowsKey, temp}

// The Windows task and the local dashboard share this lock. SQLite releases it
// automatically even if Windows terminates a process during a backup.
/**
 * @template T
 * @param {string} home
 * @param {() => Promise<T>} fn
 * @param {number} [timeout] Milliseconds to wait for the lock.
 * @returns {Promise<T>}
 */
export async function locked(home, fn, timeout = 0) {
 const owner = new DatabaseSync(path.join(home, 'job.sqlite'), {timeout})
 try {
  try {
   owner.exec('BEGIN EXCLUSIVE')
  } catch {
   throw Error('A scheduled backup is already running. Try again shortly.')
  }
  return await fn()
 } finally {
  owner.close()
 }
}

/**
 * @param {string} home
 * @param {boolean} [interactive]
 * @param {boolean} [safety]
 */
export async function runBackup(home, interactive = false, safety = false) {
 const config = JSON.parse(read(home, 'host.json').toString('utf8'))
 const statusFile = path.join(home, 'status.json')
 // A missing or damaged status report must never block the next backup.
 /** @type {BackupState} */
 const state = {}
 try {
  // Written by an earlier run. Reused fields are checked again below.
  /** @type {BackupState} */
  const prior = JSON.parse(fs.readFileSync(statusFile, 'utf8'))
  state.local = prior.local
  state.cloud = prior.cloud
  const issue = prior.lastCloudIssue
  if (
   issue &&
   ['upload', 'read-back', 'catch-up', 'retention'].includes(issue.stage) &&
   cloudReasons.includes(issue.reason) &&
   Number.isFinite(Date.parse(issue.at)) &&
   Number.isSafeInteger(issue.attempt)
  ) {
   state.lastCloudIssue = {at: new Date(issue.at).toISOString(), stage: issue.stage, reason: issue.reason, attempt: issue.attempt}
  }
  if (Array.isArray(prior.pendingUploads)) state.pendingUploads = prior.pendingUploads.filter(n => typeof n === 'string' && fileRE.test(n)).slice(-64)
 } catch {}
 state.attempt = iso()
 state.ok = false
 state.warning = ''
 try {
  const key = await windowsKey(home)
  verify(hash(key) === config.keyId, 'Unexpected Windows key')
  await temp(home, work => save(config, key, work, state, undefined, safety))
  state.ok = true
 } catch {
  state.warning ||= 'Snapshot unavailable. Check the database, disk space and Windows key.'
  if (!interactive) process.exitCode = 1
 } finally {
  atomic(statusFile, JSON.stringify(state, null, 2))
  const report = [
   'Nexus backup status (UTC)',
   state.ok ? 'Verified' : 'ATTENTION: ' + state.warning,
   'Attempt: ' + state.attempt,
   'Last verified local copy: ' + (state.local?.at || 'none'),
   'Last verified Cloudflare copy: ' + (state.cloud?.at || 'none'),
   'Missed cloud copies waiting for retry: ' + (state.pendingUploads?.length || 0),
   ...(state.lastCloudIssue
    ? [
       'Last cloud issue: ' +
        state.lastCloudIssue.at +
        ' ' +
        state.lastCloudIssue.stage +
        ' (' +
        state.lastCloudIssue.reason +
        '), attempt ' +
        state.lastCloudIssue.attempt
      ]
    : []),
   'Check Task Scheduler if timestamps are older than one hour while signed in.'
  ].join('\r\n')
  try {
   folder(config.recovery)
   atomic(path.join(config.recovery, 'Last backup.txt'), report)
  } catch {
   console.error('Recovery folder unavailable. See the installation status.json.')
  }
  if (!interactive) console.log(report)
 }
 return state
}

async function main() {
 const [command, ...args] = process.argv.slice(2)
 if (command === 'run') return locked(import.meta.dirname, () => runBackup(import.meta.dirname), 180000)
 if (command === 'restore') {
  const [file, keyFile, out] = args
  verify(out, 'Usage: restore <backup-file> <key-file> <new-folder>')
  console.log(JSON.stringify(recover(fs.readFileSync(file, 'utf8').trim(), portableKey(keyFile), out)))
  return
 }
 if (command === 'list' || command === 'recover-cloud') {
  const [settings, cli, keyFile, out, requested] = args
  const config = {...JSON.parse(fs.readFileSync(settings, 'utf8')), cli: path.resolve(cli)}
  return temp(os.tmpdir(), async work => {
   const remote = cloud(config, work)
   const names = requested ? [requested] : await remote.list()
   if (command === 'list') {
    for (const n of names) {
     const match = n.match(fileRE)
     verify(match, 'Invalid snapshot name')
     console.log(new Date(+match[1]).toISOString(), n)
    }
    return
   }
   const key = portableKey(keyFile)
   verify(hash(key) === config.keyId, 'Recovery key does not match')
   verify(out && names.length, 'Supply a new output directory and verify the KV namespace')
   const name = requested || names[0]
   verify(fileRE.test(name), 'Invalid snapshot name')
   console.log(JSON.stringify(recover(await remote.get(name), key, out)))
  })
 }
 throw Error('Use run, list, recover-cloud or restore. See the recovery guide.')
}
if (import.meta.main)
 main().catch(e => {
  console.error('Nexus backup operation failed:', e.message)
  process.exitCode = 1
 })
