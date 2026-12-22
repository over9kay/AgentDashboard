// Trusted loopback owner operations. Only sanitized history goes to the Studio relay.
import fs from 'node:fs'
import {DatabaseSync} from 'node:sqlite'
import path from 'node:path'
import {randomUUID} from 'node:crypto'
import {fileRE, hash, windowsKey, cloud, temp, locked, runBackup, recover} from './nexus-backup.mjs'
import {checkRestore, applyRestore} from './restore.mjs'

const read = file => JSON.parse(fs.readFileSync(file, 'utf8'))
const date = value => (Number.isFinite(Date.parse(value)) ? new Date(value).toISOString() : undefined)
const stamp = file => {
 try {
  return fs.statSync(file).mtimeMs
 } catch {
  return 0
 }
}
const field = at => (at ? {at} : undefined)
const exact = (d, fields) => Object.keys(d).every(k => ['op', 'board', 'action', ...fields].includes(k))
const same = (a, b) => typeof a === 'string' && typeof b === 'string' && path.resolve(a).toLowerCase() === path.resolve(b).toLowerCase()
const maxAge = 65 * 60000

export function backupStatus(home, busy = false, now = Date.now()) {
 let data = {}
 try {
  data = read(path.join(home, 'status.json')) || {}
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
  local: field(date(data.local?.at)),
  cloud: field(date(data.cloud?.at))
 }
}

function localFile(dir, name) {
 const file = path.join(dir, name)
 const stat = fs.lstatSync(file)
 if (!stat.isFile() || stat.isSymbolicLink() || stat.size !== Number(name.match(fileRE)?.[3])) throw Error('Local snapshot is damaged')
 const text = fs.readFileSync(file, 'utf8')
 if (!hash(text).startsWith(name.match(fileRE)[2])) throw Error('Local snapshot is damaged')
 return text
}

function projectNames(stage) {
 const db = new DatabaseSync(path.join(stage, '.state-orbit.sqlite'), {readOnly: true})
 try {
  return JSON.parse(db.prepare('SELECT doc FROM workspace WHERE id=1').get().doc).boards.map(b => b.name)
 } finally {
  db.close()
 }
}

function clearStage(stage) {
 for (const file of ['.state-orbit.sqlite', '.state-sync.json', '.state-orbit.sqlite-wal', '.state-orbit.sqlite-shm']) {
  try {
   fs.unlinkSync(path.join(stage, file))
  } catch (e) {
   if (e.code !== 'ENOENT') throw e
  }
 }
 if (fs.existsSync(stage)) fs.rmdirSync(stage)
}

export function backups({home, base, maintenance, cutover, canRestart, now = Date.now}) {
 const host = path.join(home, 'host.json')
 let config
 try {
  const c = read(host)
  if (same(c.source, base) && same(c.cli, path.join(home, 'node_modules', 'cf', 'bin', 'cf')) && path.isAbsolute(c.local)) config = c
 } catch {}
 let active = false,
  refresh,
  cache,
  cacheTime = 0,
  previews = new Map(),
  index = new Map()
 const available = !!config
 const status = () => (available ? backupStatus(home, active, now()) : undefined)
 const result = () => ({available, status: status(), items: cache?.items || [], warnings: cache?.warnings || []})

 async function inventory() {
  const local = new Set(),
   warnings = []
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
   remote = await temp(home, work => cloud(config, work).list())
  } catch {
   warnings.push('Cloudflare could not be reached. Showing local copies only.')
  }
  const online = new Set(remote)
  const next = new Map()
  const items = [...new Set([...local, ...online])]
   .sort()
   .reverse()
   .map(name => {
    const [, time, , size] = name.match(fileRE)
    const id = hash(name)
    next.set(id, name)
    return {id, at: new Date(+time).toISOString(), bytes: +size, local: local.has(name), cloud: online.has(name)}
   })
  index = next
  cache = {items, warnings}
  cacheTime = now()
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
 function remote() {
  if (!available) return {available: false, items: [], warnings: []}
  if (!refresh && (!cache || now() - cacheTime > 60000)) void list().catch(() => {})
  const value = result()
  // Remote gets no paths, cloud keys, restore tokens, content or usable local IDs.
  value.items = value.items.map(({id, ...item}, i) => ({...item, id: 'point-' + i}))
  return value
 }
 const changed = () => {
  cacheTime = 0
 }
 async function withStage(text, key, fn) {
  return temp(home, async work => {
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
 async function preview(id) {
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
   text = await temp(home, work => cloud(config, work).get(name))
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
 async function restore(d) {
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
    text = await temp(home, work => cloud(config, work).get(p.name))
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
 async function handle(d) {
  if (d.action === 'list' && exact(d, [])) return list()
  if (!available) throw Error('The Nexus backup installation is unavailable on this PC.')
  if (active) throw Error('A backup operation is running. Please wait.')
  if (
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
