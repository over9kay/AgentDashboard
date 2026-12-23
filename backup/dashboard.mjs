// Trusted loopback owner operations. Only sanitized history goes to the Studio relay.
import fs from 'node:fs'
import {DatabaseSync} from 'node:sqlite'
import path from 'node:path'
import {randomUUID} from 'node:crypto'
import {fileRE, hash, windowsKey, cloud, temp, locked, runBackup, recover} from './nexus-backup.mjs'
import {checkRestore, applyRestore} from './restore.mjs'

/**
 * @typedef {object} BackupOptions
 * @property {string} home NexusBackup installation folder.
 * @property {string} base Nexus folder that a restore replaces.
 * @property {() => () => void} maintenance Freezes writes and returns the release callback.
 * @property {(apply: () => void) => void} cutover Stops Nexus, then runs apply.
 * @property {() => boolean} canRestart
 * @property {() => number} [now]
 */
/**
 * host.json fields that installed() checked. hasCloudAccount() and cloud() check the account settings.
 * @typedef {{source: string, cli: string, local: string, keyId?: unknown, account?: unknown, namespace?: unknown}} HostConfig
 */
/** @typedef {{id: string, at: string, bytes: number, local: boolean, cloud: boolean}} BackupItem */
/** @typedef {{items: BackupItem[], warnings: string[]}} Inventory */
/** @typedef {{id: unknown, name: string, sha: string, expires: number}} PreviewRecord */
/**
 * Owner dashboard request. Values stay unknown until handle() and restore() check them.
 * @typedef {{action?: unknown, id?: unknown, token?: unknown, confirm?: unknown}} BackupRequest
 */
/** @typedef {import('./restore.mjs').RestoreHeader & {created: unknown}} ArchiveHeader */

/**
 * @param {string} file
 * @returns {unknown}
 */
const read = file => JSON.parse(fs.readFileSync(file, 'utf8'))
/**
 * ISO time for an untrusted status value. new Date keeps numbers as epoch milliseconds.
 * @param {unknown} value
 */
const date = value => (Number.isFinite(Date.parse(String(value))) ? new Date(typeof value === 'number' ? value : String(value)).toISOString() : undefined)
/** @param {string} file */
const stamp = file => {
 try {
  return fs.statSync(file).mtimeMs
 } catch {
  return 0
 }
}
/** @param {string | undefined} at */
const field = at => (at ? {at} : undefined)
/**
 * @param {object} d
 * @param {string[]} fields
 */
const exact = (d, fields) => Object.keys(d).every(k => ['op', 'board', 'action', ...fields].includes(k))
/**
 * @param {unknown} a
 * @param {unknown} b
 */
const same = (a, b) => typeof a === 'string' && typeof b === 'string' && path.resolve(a).toLowerCase() === path.resolve(b).toLowerCase()
/**
 * @param {unknown} value
 * @returns {value is Record<string, unknown>}
 */
const isRecord = value => typeof value === 'object' && value !== null
/**
 * Accepts host.json only for this Nexus folder, its cf CLI and an absolute local store.
 * @param {unknown} c Parsed host.json.
 * @param {string} base
 * @param {string} cli
 * @returns {c is HostConfig}
 */
const installed = (c, base, cli) => isRecord(c) && same(c.source, base) && same(c.cli, cli) && typeof c.local === 'string' && path.isAbsolute(c.local)
/**
 * Checks that the account settings are strings, as cloud() takes them. cloud() still validates
 * the values. Callers check inside temp(), so a rejection takes the same catch path as cloud().
 * @param {HostConfig} c
 * @returns {c is HostConfig & Pick<Parameters<typeof cloud>[0], 'account' | 'namespace'>}
 */
const hasCloudAccount = c => typeof c.account === 'string' && typeof c.namespace === 'string'
const maxAge = 65 * 60000
const inventoryAge = 6 * 60 * 60000

/**
 * @param {string} home NexusBackup installation folder.
 * @param {boolean} [busy]
 * @param {number} [now]
 */
export function backupStatus(home, busy = false, now = Date.now()) {
 /** @type {Record<string, unknown>} */
 let data = {}
 try {
  const report = read(path.join(home, 'status.json'))
  if (isRecord(report)) data = report
 } catch {}
 const okAt = stamp(path.join(home, 'automatic-success.json'))
 const failAt = stamp(path.join(home, 'automatic-failure.json'))
 const scheduledAt = okAt ? new Date(okAt).toISOString() : undefined
 const failedAt = failAt >= okAt && failAt ? new Date(failAt).toISOString() : undefined
 const attempt = date(data.attempt)
 const stale = !failedAt && (!okAt || now - okAt > maxAge)
 let warning = ''
 if (failedAt) warning = 'Automatic backup failed. Check the backup drive and Cloudflare connection.'
 else if (stale) warning = 'No verified automatic backup in over an hour. Check Windows Task Scheduler.'
 else if (data.ok !== true) warning = 'The last backup did not finish on both destinations.'
 return {
  ok: !warning,
  warning,
  attempt,
  stale,
  scheduledAt,
  failedAt,
  automatic: !!(okAt || failAt),
  busy,
  local: field(date(isRecord(data.local) ? data.local.at : undefined)),
  cloud: field(date(isRecord(data.cloud) ? data.cloud.at : undefined))
 }
}

/** @typedef {ReturnType<typeof backupStatus>} BackupStatus */
/** @typedef {{status: BackupStatus | undefined, at: number}} InventoryRead Backup status before the read and the time it finished. */
/**
 * @typedef {object} InventoryFacts
 * @property {boolean} running An inventory is being read.
 * @property {boolean} changed The dashboard created a backup since the cached inventory was read.
 * @property {BackupStatus | undefined} status
 * @property {number} now
 * @property {InventoryRead} [cached] Missing until the first inventory finished.
 */
/**
 * The status values that change when a backup run ends. stale and busy also change without one.
 * @param {BackupStatus | undefined} s
 */
const lastRun = s => JSON.stringify([s?.attempt, s?.scheduledAt, s?.failedAt, s?.local?.at, s?.cloud?.at])
/**
 * Decides whether remote() starts an inventory. Each one costs a Workers KV list operation.
 * @param {InventoryFacts} facts
 */
export const needsInventory = ({running, changed, status, now, cached}) =>
 !running && (!cached || changed || lastRun(status) !== lastRun(cached.status) || now - cached.at > inventoryAge)

/**
 * @param {string} dir
 * @param {string} name Archive name that matches fileRE.
 */
function localFile(dir, name) {
 const file = path.join(dir, name)
 const stat = fs.lstatSync(file)
 const match = name.match(fileRE)
 if (!match || !stat.isFile() || stat.isSymbolicLink() || stat.size !== Number(match[3])) throw Error('Local snapshot is damaged')
 const text = fs.readFileSync(file, 'utf8')
 if (!hash(text).startsWith(match[2])) throw Error('Local snapshot is damaged')
 return text
}

/** @param {string} stage */
function projectNames(stage) {
 const db = new DatabaseSync(path.join(stage, '.state-orbit.sqlite'), {readOnly: true})
 try {
  const row = db.prepare('SELECT doc FROM workspace WHERE id=1').get()
  if (!row) throw Error('Expected a single Nexus workspace.')
  /** @type {{boards: {name: unknown}[]}} */
  const workspace = JSON.parse(String(row.doc))
  return workspace.boards.map(b => b.name)
 } finally {
  db.close()
 }
}

/** @param {string} stage */
function clearStage(stage) {
 for (const file of ['.state-orbit.sqlite', '.state-sync.json', '.state-orbit.sqlite-wal', '.state-orbit.sqlite-shm']) {
  try {
   fs.unlinkSync(path.join(stage, file))
  } catch (e) {
   if (!isRecord(e) || e.code !== 'ENOENT') throw e
  }
 }
 if (fs.existsSync(stage)) fs.rmdirSync(stage)
}

/**
 * Owner backup operations for the installed dashboard.
 * @param {BackupOptions} options
 */
export function backups({home, base, maintenance, cutover, canRestart, now = Date.now}) {
 const host = path.join(home, 'host.json')
 /** @type {HostConfig | undefined} */
 let config
 try {
  const c = read(host)
  if (installed(c, base, path.join(home, 'node_modules', 'cf', 'bin', 'cf'))) config = c
 } catch {}
 let active = false
 /** @type {Promise<void> | undefined} */
 let refresh
 /** @type {Inventory | undefined} */
 let cache
 /** @type {InventoryRead | undefined} */
 let cached
 let outdated = false
 /** @type {Map<unknown, PreviewRecord>} */
 let previews = new Map()
 /** @type {Map<unknown, string>} */
 let index = new Map()
 const available = !!config
 const status = () => (available ? backupStatus(home, active, now()) : undefined)
 const result = () => ({available, status: status(), items: cache?.items || [], warnings: cache?.warnings || []})

 async function inventory() {
  if (!config) throw Error('The Nexus backup installation is unavailable on this PC.')
  // Taken before the listing, so a backup that ends while it runs still counts as new.
  const before = status()
  outdated = false
  /** @type {Set<string>} */
  const local = new Set()
  /** @type {string[]} */
  const warnings = []
  /** @type {string[]} */
  let remote = []
  try {
   if (fs.lstatSync(config.local).isSymbolicLink()) throw Error()
   for (const file of fs.readdirSync(config.local, {withFileTypes: true})) {
    if (file.isFile() && fileRE.test(file.name)) local.add(file.name)
   }
  } catch {
   warnings.push('Local storage is unavailable. Showing cloud copies only.')
  }
  try {
   remote = await temp(home, (/** @type {string} */ work) => {
    if (!hasCloudAccount(config)) throw Error('Check namespace configuration')
    return cloud(config, work).list()
   })
  } catch {
   warnings.push('Cloudflare could not be reached. Showing local copies only.')
  }
  const online = new Set(remote)
  const next = new Map()
  const items = [...new Set([...local, ...online])]
   .sort()
   .reverse()
   .map(name => {
    // Both sources keep only fileRE names. Destructuring a failed match also threw here.
    const match = name.match(fileRE)
    if (!match) throw Error('Invalid archive name')
    const [, time, , size] = match
    const id = hash(name)
    next.set(id, name)
    return {id, at: new Date(+time).toISOString(), bytes: +size, local: local.has(name), cloud: online.has(name)}
   })
  index = next
  cache = {items, warnings}
  cached = {status: before, at: now()}
 }
 async function list() {
  if (available) {
   refresh ??= inventory().finally(() => {
    refresh = undefined
   })
   await refresh
  }
  return result()
 }
 // Relay polls every two seconds. Never block a dashboard refresh on a CLI request.
 // The free Cloudflare plan limits list operations per day, so ask for a new list only
 // after a backup run or six hours. A failed listing counts as read and waits as well.
 function remote() {
  if (!available) return {available: false, items: [], warnings: []}
  const value = result()
  if (needsInventory({running: !!refresh, changed: outdated, status: value.status, now: now(), cached})) void list().catch(() => {})
  // Remote gets no paths, cloud keys, restore tokens, content or usable local IDs.
  value.items = value.items.map(({id, ...item}, i) => ({...item, id: 'point-' + i}))
  return value
 }
 const changed = () => {
  outdated = true
 }
 /**
  * Recovers an archive into a private stage, checks it against this workspace, then runs fn.
  * @template T
  * @param {string} text Encrypted archive.
  * @param {Buffer} key
  * @param {(stage: string, header: ArchiveHeader) => T} fn
  * @returns {Promise<T>}
  */
 async function withStage(text, key, fn) {
  return temp(home, async (/** @type {string} */ work) => {
   const stage = path.join(work, 'restore')
   try {
    const header = recover(text, key, stage)
    checkRestore(base, stage, header)
    return fn(stage, header)
   } finally {
    clearStage(stage)
   }
  })
 }
 /** @param {unknown} id Point id that handle() checked. */
 async function preview(id) {
  if (!config) throw Error('The Nexus backup installation is unavailable on this PC.')
  const name = index.get(id)
  if (!name) throw Error('Refresh the list and choose a current recovery point.')
  const key = await windowsKey(home)
  if (hash(key) !== config.keyId) throw Error()
  let text,
   source = 'Local'
  try {
   if (fs.lstatSync(config.local).isSymbolicLink()) throw Error()
   text = localFile(config.local, name)
  } catch {
   text = await temp(home, (/** @type {string} */ work) => {
    if (!hasCloudAccount(config)) throw Error('Check namespace configuration')
    return cloud(config, work).get(name)
   })
   source = 'Cloudflare'
  }
  return withStage(text, key, (stage, header) => {
   const token = randomUUID()
   // Cache only the digest of the encrypted file. Re-fetch it on confirmation.
   previews.clear()
   previews.set(token, {id, name, sha: hash(text), expires: now() + 300000})
   const {created, counts} = header
   return {token, created, counts, projects: projectNames(stage), source}
  })
 }
 /** @param {BackupRequest} d */
 async function restore(d) {
  if (!config) throw Error('The Nexus backup installation is unavailable on this PC.')
  const p = previews.get(d.token)
  if (!p || p.id !== d.id || p.expires <= now() || d.confirm !== 'RESTORE') throw Error('Preview this backup again and type RESTORE to confirm.')
  previews.clear()
  if (!canRestart()) throw Error('Start Nexus using Start Dashboard.cmd before restoring.')
  const key = await windowsKey(home)
  if (hash(key) !== config.keyId) throw Error('Recovery key mismatch.')
  let text
  try {
   if (fs.lstatSync(config.local).isSymbolicLink()) throw Error()
   text = localFile(config.local, p.name)
  } catch {
   try {
    text = await temp(home, (/** @type {string} */ work) => {
     if (!hasCloudAccount(config)) throw Error('Check namespace configuration')
     return cloud(config, work).get(p.name)
    })
   } catch {
    throw Error('The previewed backup is unavailable. Refresh and retry.')
   }
  }
  if (hash(text) !== p.sha) throw Error('The backup changed. Refresh and preview it again.')
  // Validate again before freezing writes, then preserve the complete current workspace.
  await withStage(text, key, () => true)
  const release = maintenance()
  try {
   const state = await runBackup(home, true, true)
   changed()
   if (!state.ok) throw Error('Restore cancelled. A verified safety backup on both destinations is required.')
   return await withStage(text, key, (stage, header) => {
    cutover(() => applyRestore(base, stage, header))
    return {restarting: true, pid: process.pid}
   })
  } finally {
   release()
  }
 }
 /** @param {BackupRequest} d */
 async function handle(d) {
  if (d.action === 'list' && exact(d, [])) return list()
  if (!available) throw Error('The Nexus backup installation is unavailable on this PC.')
  if (active) throw Error('A backup operation is running. Please wait.')
  if (
   typeof d.action !== 'string' ||
   !['create', 'preview', 'restore'].includes(d.action) ||
   !exact(d, d.action === 'create' ? [] : d.action === 'preview' ? ['id'] : ['id', 'token', 'confirm']) ||
   (d.action !== 'create' && (typeof d.id !== 'string' || !/^[a-f0-9]{64}$/.test(d.id)))
  )
   throw Error('Invalid backup request.')
  active = true
  try {
   return await locked(home, async () => {
    if (d.action === 'preview') {
     try {
      return await preview(d.id)
     } catch {
      throw Error('Cannot preview this backup. Check its availability, integrity, project paths and Git sync settings.')
     }
    }
    if (d.action === 'restore') return restore(d)
    const result = await runBackup(home, true)
    changed()
    if (!result.ok) throw Error('Backup incomplete. Check the local drive and Cloudflare sign-in.')
    return {ok: true}
   })
  } finally {
   active = false
  }
 }
 return {status, remote, handle}
}
