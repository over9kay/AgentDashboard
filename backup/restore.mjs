// Restore into the existing SQLite database. Never replace a live database
// file or attach a saved journal. SQLite recovers an interrupted commit on open.
import {DatabaseSync} from 'node:sqlite'
import {createHash} from 'node:crypto'
import {isDeepStrictEqual} from 'node:util'
import fs from 'node:fs'
import path from 'node:path'
import {restore as migrateWorkspace} from '../engine/workspace/store.ts'

/**
 * Authenticated archive header from recover(). Restore only compares these values with
 * the staged files and the restored event rows.
 * @typedef {object} RestoreHeader
 * @property {unknown} version
 * @property {unknown} dbBytes
 * @property {unknown} dbHash
 * @property {unknown} syncHash
 * @property {{events: unknown, lastEvent: unknown}} counts
 */
/**
 * A stored workspace board, limited to the fields restore checks or resets. Other fields
 * pass through unchanged. Nexus stores name and root as strings. prepareWorkspace rejects
 * saved boards without them, but checkSync can read saved roots first and live boards are
 * not validated. Those reads rely on path.relative and toLowerCase throwing a TypeError for
 * other values. Every other value stays unknown.
 * @typedef {object} RestoreBoard
 * @property {string} name
 * @property {string} root
 * @property {{name?: unknown, root?: unknown}} [ownerProject]
 * @property {{enabled?: unknown}} [publishing]
 * @property {unknown} [publishStatus]
 * @property {{access?: unknown, proposals?: {approval?: unknown, status?: unknown, updated?: unknown}[]}} [nexus]
 * @property {unknown[]} [auto]
 * @property {unknown} [paused]
 * @property {unknown} [pausedBy]
 * @property {unknown} [pendingPlan]
 * @property {RestoreMessage[]} [chat]
 * @property {{chat?: RestoreMessage[]}[]} [sessions]
 * @property {unknown[]} [supervised]
 * @property {unknown} [jobs]
 * @property {{kind?: unknown, status?: unknown, retryAt?: unknown, retryRun?: unknown}[]} tasks
 * @property {RestoreRun[]} runs
 * @property {{status?: unknown, message?: unknown}} [verification]
 */
/** @typedef {{receipts?: {status?: unknown, reason?: unknown}[]}} RestoreMessage */
/**
 * @typedef {object} RestoreRun
 * @property {unknown} [approvals]
 * @property {unknown} [approvalCount]
 * @property {unknown} [live]
 * @property {unknown} [status]
 * @property {unknown} [phase]
 * @property {unknown} [finished]
 * @property {unknown} [pending]
 */
/** @typedef {{boards: RestoreBoard[], remoteControl?: unknown}} RestoreWorkspace */

const database = '.state-orbit.sqlite'
const owner = '.state-orbit-owner.sqlite'
const sync = '.state-sync.json'
/** @param {Buffer} bytes */
const hash = bytes => createHash('sha256').update(bytes).digest('hex')
/** @param {string} p */
const present = p => fs.lstatSync(p, {throwIfNoEntry: false})
/**
 * Throws unless ok is truthy. The asserts signature lets the checker narrow after each call.
 * @param {unknown} ok
 * @param {string} message
 * @returns {asserts ok}
 */
function check(ok, message) {
 if (!ok) throw Error(message)
}

/** @param {string} dir */
function folder(dir) {
 check(
  path.isAbsolute(dir) && present(dir)?.isDirectory() && !path.relative(dir, fs.realpathSync.native(dir)),
  'Use a local folder without links for recovery.'
 )
}
/**
 * @param {string} p
 * @param {boolean} [optional]
 */
function file(p, optional = false) {
 const s = present(p)
 if (optional && !s) return false
 check(s?.isFile() && s.nlink === 1, 'A required recovery file is missing or linked.')
 return true
}
/**
 * @param {string} base
 * @param {string} name
 * @param {import('node:sqlite').DatabaseSyncOptions} [options]
 */
function open(base, name, options = {}) {
 const p = path.join(base, name)
 file(p, name === owner)
 for (const ext of ['-journal', '-wal', '-shm']) file(p + ext, true)
 return new DatabaseSync(p, options)
}

// Sync runs at startup and has matching hooks in two other Git checkouts.
// Changing this file alone could immediately move a branch without review.
/**
 * @param {string} base
 * @param {string} stage
 * @param {RestoreHeader} header
 * @param {RestoreBoard[]} boards Saved boards.
 */
function checkSync(base, stage, header, boards) {
 /** @param {string} dir */
 const read = dir => {
  const p = path.join(dir, sync)
  return file(p, true) ? fs.readFileSync(p) : null
 }
 const saved = read(stage),
  current = read(base)
 check((saved ? hash(saved) : null) === header.syncHash, 'The staged sync file changed. Open the backup again.')
 check(
  (current ? hash(current) : null) === header.syncHash,
  'Local Git sync has changed. Use the recovery guide to review the paired folders before restoring.'
 )
 if (saved) {
  const pair = JSON.parse(saved.toString('utf8'))
  check(
   typeof pair.root === 'string' && boards.some(b => !path.relative(pair.root, b.root)),
   'The paired Git project is missing. Review local sync before restoring.'
  )
 }
}

/**
 * @param {DatabaseSync} db
 * @returns {RestoreWorkspace}
 */
function schema(db) {
 // A newer schema needs its own migration. Never silently omit additional
 // persisted tables or reset columns that this version doesn't understand.
 const tables = db.prepare("SELECT name FROM sqlite_schema WHERE type IN ('table','view','trigger') AND name NOT GLOB 'sqlite_*' ORDER BY name").all()
 /** @param {string} table */
 const fields = table =>
  db
   .prepare('SELECT name FROM pragma_table_xinfo(?) ORDER BY cid')
   .all(table)
   .map(c => c.name)
   .join(',')
 check(
  tables.length === 2 &&
   tables[0].name === 'events' &&
   tables[1].name === 'workspace' &&
   fields('events') === 'seq,board,doc' &&
   fields('workspace') === 'id,doc',
  'This version of Nexus cannot safely restore this database schema.'
 )
 const rows = db.prepare('SELECT id,doc FROM workspace').all()
 check(rows.length === 1 && rows[0].id === 1, 'Expected a single Nexus workspace.')
 // String() is the conversion JSON.parse already applies to a non-text value.
 const data = JSON.parse(String(rows[0].doc))
 check(Array.isArray(data.boards) && data.boards.length, 'The workspace has no projects.')
 return data
}

/**
 * @param {RestoreWorkspace} saved Archive copy. Its boards are checked, then reset in place.
 * @param {RestoreWorkspace} current Live workspace.
 */
function prepareWorkspace(saved, current) {
 const now = Date.now()
 const summary = {projects: saved.boards.length, interrupted: 0, revoked: 0, publishingDisabled: 0}
 const names = new Set(),
  roots = new Set()
 for (const b of saved.boards) {
  check(
   typeof b.name === 'string' &&
    b.name.trim() &&
    typeof b.root === 'string' &&
    path.isAbsolute(b.root) &&
    (process.platform !== 'win32' || /^[a-z]:[\\/]/i.test(b.root)) &&
    path.dirname(b.root) !== b.root,
   'Check the saved project folders before restoring.'
  )
  const name = b.name.toLowerCase(),
   root = path.resolve(b.root).toLowerCase()
  const old = current.boards.find(a => a.name.toLowerCase() === name)
  check(
   !names.has(name) &&
    !roots.has(root) &&
    (!old || !path.relative(b.root, old.root)) &&
    !current.boards.some(a => a !== old && !path.relative(a.root, b.root)) &&
    (!b.ownerProject || (b.ownerProject.name === b.name && b.ownerProject.root === b.root)),
   'A project name or folder has been reassigned. Review project locations before restoring.'
  )
  names.add(name)
  roots.add(root)
  if (present(b.root)) folder(b.root)
  if (!old) check(present(b.root)?.isDirectory(), 'Reconnect a missing project folder before restoring this backup.')
  if (b.publishing?.enabled && !isDeepStrictEqual(b.publishing, old?.publishing)) {
   delete b.publishing
   b.publishStatus = 'Review automatic publishing settings after restoring this backup.'
   summary.publishingDisabled++
  }
  if (b.nexus) {
   b.nexus.access = {}
   for (const p of b.nexus.proposals ?? []) {
    delete p.approval
    if (typeof p.status === 'string' && ['pending', 'approved', 'starting'].includes(p.status)) {
     p.status = 'revoked'
     p.updated = now
     summary.revoked++
    }
   }
  }
  if (b.auto?.length) b.paused = true
  b.auto = []
  // The engine un-pauses a queue by itself when the reason is a restart. After a restore only the owner does.
  delete b.pausedBy
  delete b.pendingPlan
  for (const chat of [b.chat, ...(b.sessions || []).map(s => s.chat)]) {
   for (const m of chat || [])
    for (const receipt of m.receipts || [])
     if (receipt.status === 'queued') {
      receipt.status = 'failed'
      receipt.reason = 'Cancelled by workspace restore.'
     }
  }
  if (b.supervised?.length) b.supervised = []
  // Without a next time the engine plans each job's next regular one, so an old backup starts nothing by itself.
  if (Array.isArray(b.jobs)) for (const job of b.jobs) if (job) delete job.next
  for (const t of b.tasks) {
   // An attempt of several models waits in the queue, so it would start by itself once the owner continues.
   const queued = t.kind === 'attempt' && t.status === 'Planned'
   if (queued || (typeof t.status === 'string' && ['Running', 'Retrying', 'Awaiting approval'].includes(t.status))) {
    b.paused = true
    t.status = 'Interrupted'
    t.retryAt = 0
    t.retryRun = null
   }
  }
  for (const r of b.runs) {
   r.approvals = []
   delete r.approvalCount
   if (r.live || (typeof r.status === 'string' && ['Running', 'Awaiting approval'].includes(r.status))) {
    b.paused = true
    r.live = false
    r.status = r.phase = 'Interrupted'
    r.finished = now
    delete r.pending
    summary.interrupted++
   }
  }
  // The verification manager otherwise starts a new scan on boot.
  if (typeof b.verification?.status === 'string' && ['scanning', 'checking'].includes(b.verification?.status)) {
   b.verification.status = 'failed'
   b.verification.message = 'Restored from backup. Run verification again when ready.'
  }
 }
 // What the website may do, and from which devices, is what the owner chose on this PC last. A backup could bring back a lost phone.
 if (current.remoteControl === undefined) delete saved.remoteControl
 else saved.remoteControl = current.remoteControl
 return summary
}

/**
 * @param {string} base
 * @param {string} stage
 * @param {RestoreHeader} header
 * @param {boolean} apply
 */
function restore(base, stage, header, apply) {
 folder(base)
 folder(stage)
 check(path.relative(base, stage) && header?.version === 1, 'Choose a separate verified backup to restore.')
 const staged = path.join(stage, database)
 file(staged)
 const bytes = fs.readFileSync(staged)
 check(bytes.length === header.dbBytes && hash(bytes) === header.dbHash, 'The staged backup changed. Open it again.')
 // Read only the authenticated image, even if a sidecar appeared in staging.
 const source = new DatabaseSync(':memory:')
 let lock, target
 try {
  source.deserialize(bytes)
  source.exec('PRAGMA trusted_schema=OFF; PRAGMA query_only=ON')
  check(source.prepare('PRAGMA integrity_check').get()?.integrity_check === 'ok', 'The staged database failed its integrity check.')
  const saved = schema(source)
  checkSync(base, stage, header, saved.boards)
  if (apply) {
   lock = open(base, owner)
   try {
    lock.exec('BEGIN EXCLUSIVE')
   } catch {
    throw Error('Close the running Nexus database before restoring.')
   }
  }
  target = open(base, database, {readOnly: !apply, timeout: 3000})
  target.exec('PRAGMA trusted_schema=OFF')
  if (apply) target.exec('PRAGMA synchronous=FULL; BEGIN IMMEDIATE')
  const current = schema(target)
  const summary = prepareWorkspace(saved, current)
  const doc = JSON.stringify(saved)
  // Exercise the same parser that will be used at the next engine start.
  migrateWorkspace(doc, base)
  const events = source.prepare('SELECT seq,board,doc FROM events ORDER BY seq')
  if (!apply) return summary
  target.exec('DELETE FROM events')
  target.prepare('UPDATE workspace SET doc=? WHERE id=1').run(doc)
  const insert = target.prepare('INSERT INTO events(seq,board,doc) VALUES(?,?,?)')
  for (const row of events.iterate()) insert.run(row.seq, row.board, row.doc)
  // Nexus uses INTEGER PRIMARY KEY. Preserve the actual rowids including gaps
  // so the next event follows the restored timeline.
  const count = target.prepare('SELECT count(*) n,max(seq) last FROM events').get()
  check(count && count.n === header.counts.events && count.last === header.counts.lastEvent, 'Restored event history does not match the backup.')
  check(target.prepare('PRAGMA integrity_check').get()?.integrity_check === 'ok', 'Restore integrity check failed.')
  checkSync(base, stage, header, saved.boards)
  target.exec('COMMIT')
  return summary
 } finally {
  // close() rolls back a failed write before releasing the workspace lock.
  try {
   target?.close()
  } finally {
   try {
    lock?.close()
   } finally {
    source.close()
   }
  }
 }
}

// The service owns both directories and the authenticated header. No network
// input may select file paths. Recheck all invariants after stopping the store.
/**
 * @param {string} base
 * @param {string} stage
 * @param {RestoreHeader} header
 */
export const checkRestore = (base, stage, header) => restore(base, stage, header, false)
/**
 * @param {string} base
 * @param {string} stage
 * @param {RestoreHeader} header
 */
export const applyRestore = (base, stage, header) => restore(base, stage, header, true)
