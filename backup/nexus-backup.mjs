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
const read = (dir, name) => fs.readFileSync(path.join(dir, name))
const hash = bytes => createHash('sha256').update(bytes).digest('hex')
const verify = (ok, msg) => {
 if (!ok) throw Error(msg)
}
const iso = () => new Date().toISOString()
const magic = Buffer.from('NEXUS-BACKUP-1\n')
const safeFile = p => {
 const s = fs.lstatSync(p)
 verify(s.isFile() && !s.isSymbolicLink(), 'Expected a regular file')
}
function folder(p) {
 const s = fs.lstatSync(p)
 verify(s.isDirectory() && !s.isSymbolicLink(), 'Expected a real directory')
}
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

function inspect(db) {
 db.exec('PRAGMA trusted_schema=OFF')
 const integrity = db.prepare('PRAGMA integrity_check').all()
 verify(integrity.length === 1 && integrity[0].integrity_check === 'ok', 'SQLite integrity check failed')
 const raw = db.prepare('SELECT doc FROM workspace WHERE id=1').get()?.doc
 const workspace = JSON.parse(raw)
 verify(Array.isArray(workspace.boards) && workspace.boards.length > 0, 'Missing Nexus workspace')
 const e = db.prepare('SELECT count(*) n, max(seq) last, sum(NOT json_valid(doc)) invalid FROM events').get()
 verify(!e.invalid, 'Invalid event data')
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

function syncFile(dir) {
 const name = path.join(dir, syncName)
 if (!fs.existsSync(name)) return null
 safeFile(name)
 const data = fs.readFileSync(name)
 verify(data.length < 1024 * 1024 && typeof JSON.parse(data.toString('utf8').replace(/^\uFEFF/, '')) === 'object', 'Invalid sync file')
 return data
}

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
 const header = JSON.parse(raw.subarray(0, cut).toString())
 const database = raw.subarray(cut + 1, cut + 1 + header.dbBytes),
  sync = raw.subarray(cut + 1 + header.dbBytes)
 verify(header.version === 1 && hash(database) === header.dbHash && (sync.length ? hash(sync) : null) === header.syncHash, 'Backup checksum mismatch')
 return {header, database, sync}
}

// Never overwrite an existing folder or start a restored controller.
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
function verifyRestore(text, key, work) {
 const out = path.join(work, 'verify')
 const header = recover(text, key, out)
 for (const name of [dbName, syncName]) if (fs.existsSync(path.join(out, name))) fs.unlinkSync(path.join(out, name))
 fs.rmdirSync(out)
 return header
}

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
  const [, stamp, , size] = name.match(fileRE)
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
function commandFailure(err, out, stderr) {
 const message = stderr + '\n' + (out || '').slice(0, 2048)
 const reason = err.killed
  ? 'timeout'
  : /\b(?:401|403|unauthorized|forbidden|not authenticated|authentication error|permission denied|login required|please log in)\b/i.test(message)
    ? 'access'
    : ['ENOENT', 'EACCES', 'EPERM'].includes(err.code) || /\b(?:400|404|unknown option|invalid argument|invalid namespace|cannot find module)\b/i.test(message)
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
const blocks = name => {
 const match = name.match(fileRE)
 verify(match && Number(match[3]) > 0, 'Invalid archive name')
 const count = Math.ceil(Number(match[3]) / partSize)
 return Array.from({length: count}, (_, i) => (i === 0 ? name : name + '.part' + i))
}

function parseResult(text) {
 try {
  return JSON.parse(text)
 } catch {
  throw Error('Invalid Cloudflare response')
 }
}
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
 function request(args, info) {
  const remaining = Math.floor(deadline - performance.now())
  if (remaining <= 0) throw Object.assign(Error('Cloud backup timed out'), {reason: 'timeout'})
  return call(process.execPath, [cli, 'kv', 'keys', ...args, '--namespace-id', namespace], work, env, info, Math.min(90000, remaining))
 }
 const run = (...args) => request(args)
 async function list() {
  const keys = new Set(),
   seen = new Set()
  let cursor = ''
  do {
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
 async function get(name) {
  const values = []
  for (const k of blocks(name)) values.push(await run('get', k))
  const text = values.join('')
  verify(String(text.length) === name.match(fileRE)[3] && hash(text).startsWith(name.match(fileRE)[2]), 'Incomplete cloud download')
  return text
 }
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
      record('upload', err.reason, attempt)
      if (!waits.length || performance.now() + waits[0] >= deadline || ['access', 'configuration'].includes(err.reason)) throw err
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
    record('read-back', err.reason || 'verification', attempt)
    // A just-uploaded key can still return a temporary 404 on read-back.
    if (err.reason === 'access') throw err
   }
  }
  throw Error('Could not verify cloud read-back')
 }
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

function portableKey(file) {
 const raw = fs.readFileSync(file, 'utf8').trim()
 const key = Buffer.from(raw, 'base64')
 verify(key.length === 32 && key.toString('base64') === raw, 'Invalid recovery key')
 return key
}
async function windowsKey(home) {
 const exe = path.join(process.env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
 const script =
  "$ErrorActionPreference='Stop';Add-Type -AssemblyName System.Security; $data=[IO.File]::ReadAllBytes((Join-Path $PWD 'backup.dpapi'));[Convert]::ToBase64String([Security.Cryptography.ProtectedData]::Unprotect($data,$null,'CurrentUser'))"
 const key = Buffer.from(await call(exe, ['-NoProfile', '-NonInteractive', '-Command', script], home), 'base64')
 verify(key.length === 32, 'Unable to open Windows backup key')
 return key
}
// A failed point stays eligible only while its authenticated local file is
// retained. Repair one per later job, after the new upload has been verified.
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
  const [, , prefix, size] = name.match(fileRE)
  verify(fs.statSync(file).size === +size, 'Local archive changed')
  const text = fs.readFileSync(file, 'utf8')
  verify(text.length === +size && hash(text).startsWith(prefix), 'Local archive changed')
  unseal(text, key)
  await remote.put(name, text, (_, reason, attempt) => record('catch-up', reason, attempt))
  state.pendingUploads.shift()
 } catch (err) {
  // One damaged point must not prevent other valid points from catching up.
  state.pendingUploads.push(state.pendingUploads.shift())
  throw err
 }
}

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
 const record = (stage, reason, attempt = 1) => {
  state.lastCloudIssue = {at: iso(), stage, reason: cloudReasons.includes(reason) ? reason : 'command', attempt}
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
    if (state.lastCloudIssue === latest) record(stage, err.reason || 'verification')
   }
   stage = 'retention'
   await remote.trim(name)
  }
 } catch (err) {
  failures++
  if (stage === 'upload' && state.local?.name === name) {
   state.pendingUploads = [...new Set([...(state.pendingUploads || []), name])].slice(-64)
  }
  if (stage === 'retention' || state.lastCloudIssue === previous) record(stage, err.reason || 'staging')
  const issue = state.lastCloudIssue
  state.warning = (state.warning || '') + ' Cloudflare KV ' + issue.stage + ' failed (' + issue.reason + ').'
 }
 verify(!failures, 'Backup was incomplete')
 return name
}
export {fileRE, hash, windowsKey, temp}

// The Windows task and the local dashboard share this lock. SQLite releases it
// automatically even if Windows terminates a process during a backup.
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

export async function runBackup(home, interactive = false, safety = false) {
 const config = JSON.parse(read(home, 'host.json'))
 const statusFile = path.join(home, 'status.json')
 // A missing or damaged status report must never block the next backup.
 const state = {}
 try {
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
    for (const n of names) console.log(new Date(+n.match(fileRE)[1]).toISOString(), n)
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
