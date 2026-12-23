import test from 'node:test'
import assert from 'node:assert/strict'
import {setImmediate as settle} from 'node:timers/promises'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {backups, needsInventory} from './dashboard.mjs'

/** @typedef {import('./dashboard.mjs').BackupStatus} BackupStatus */
/** @typedef {import('./dashboard.mjs').InventoryRead} InventoryRead */

const start = Date.UTC(2026, 11, 23, 12)
const minute = 60000
const sixHours = 360 * minute
/** @param {number} minutes */
const at = minutes => new Date(start + minutes * minute).toISOString()
/** @type {BackupStatus} */
const status = {
 ok: true,
 warning: '',
 attempt: at(-5),
 stale: false,
 scheduledAt: at(-4),
 failedAt: undefined,
 automatic: true,
 busy: false,
 local: {at: at(-5)},
 cloud: {at: at(-4)}
}
/** @type {InventoryRead} */
const cached = {status, at: start}

/**
 * Polls every two seconds like the Remote bridge and counts the inventories. Each one finishes before the next poll.
 * @param {number} minutes
 * @param {{status?: BackupStatus, changed?: boolean, cached?: InventoryRead}} facts
 */
function poll(minutes, {status: current = status, changed = false, cached}) {
 let count = 0
 for (let now = start; now <= start + minutes * minute; now += 2000) {
  if (!needsInventory({running: false, changed, status: current, now, cached})) continue
  count++
  changed = false
  cached = {status: current, at: now}
 }
 return count
}

test('the first Remote snapshot reads the inventory once', () => {
 assert.equal(needsInventory({running: false, changed: false, status, now: start}), true)
 assert.equal(poll(30, {}), 1)
})

test('30 minutes of Remote snapshots without a backup run read no further inventory', () => {
 assert.equal(poll(30, {cached}), 0)
 // A status that turns stale or busy does not mean that a run ended.
 assert.equal(poll(30, {cached, status: {...status, ok: false, warning: 'No verified automatic backup', stale: true, busy: true}}), 0)
})

test('a finished backup run reads the inventory exactly once', () => {
 assert.equal(poll(30, {cached, status: {...status, attempt: at(0)}}), 1)
 /** @type {Partial<BackupStatus>[]} */
 const ends = [{scheduledAt: at(0)}, {failedAt: at(0)}, {local: {at: at(0)}}, {cloud: {at: at(0)}}]
 for (const end of ends) assert.equal(poll(30, {cached, status: {...status, ...end}}), 1, JSON.stringify(end))
})

test('a backup created from the dashboard reads the inventory exactly once', () => {
 assert.equal(poll(30, {cached, changed: true}), 1)
})

test('an inventory older than six hours is read once more', () => {
 assert.equal(needsInventory({running: false, changed: false, status, now: start + sixHours, cached}), false)
 assert.equal(needsInventory({running: false, changed: false, status, now: start + sixHours + 1, cached}), true)
 assert.equal(poll(361, {cached}), 1)
})

test('a running inventory starts no second one', () => {
 const now = start + 2 * sixHours
 assert.equal(needsInventory({running: true, changed: false, status, now}), false)
 assert.equal(needsInventory({running: true, changed: true, status: {...status, attempt: at(0)}, now, cached}), false)
})

test('Remote keeps a failed cloud listing until a backup runs, while list reads every time', async t => {
 const temp = fs.realpathSync.native(os.tmpdir())
 const root = fs.mkdtempSync(path.join(temp, 'nx-dashboard-test-'))
 t.after(() => {
  assert.equal(path.dirname(fs.realpathSync.native(root)), temp)
  assert.match(path.basename(root), /^nx-dashboard-test-[a-zA-Z0-9]{6}$/)
  fs.rmSync(root, {recursive: true, maxRetries: 3})
 })
 const [home, base, local] = ['home', 'base', 'local'].map(name => path.join(root, name))
 for (const dir of [home, base, local]) fs.mkdirSync(dir)
 // Without account settings the cloud listing fails before it starts the cf command.
 fs.writeFileSync(path.join(home, 'host.json'), JSON.stringify({source: base, cli: path.join(home, 'node_modules', 'cf', 'bin', 'cf'), local}))
 /** @param {string} attempt */
 const finishRun = attempt => fs.writeFileSync(path.join(home, 'status.json'), JSON.stringify({ok: true, attempt}))
 let archives = 0
 // The number of listed archives shows whether an inventory was read since the last one was added.
 const addArchive = () => fs.writeFileSync(path.join(local, 'nx1-' + (start + archives++) + '-' + '0'.repeat(16) + '-1.nxb'), 'x')
 let time = start
 const manager = backups({home, base, maintenance: () => () => {}, cutover: () => {}, canRestart: () => false, now: () => time})
 const listed = async () => {
  manager.remote()
  await settle()
  return manager.remote().items.length
 }

 finishRun(at(0))
 addArchive()
 assert.equal(manager.remote().items.length, 0)
 await settle()
 assert.equal(manager.remote().items.length, 1)
 assert.deepEqual(manager.remote().warnings, ['Cloudflare could not be reached. Showing local copies only.'])

 addArchive()
 time += 30 * minute
 assert.equal(await listed(), 1)
 finishRun(at(30))
 assert.equal(await listed(), 2)

 for (const count of [3, 4]) {
  addArchive()
  await manager.handle({action: 'list'})
  assert.equal(manager.remote().items.length, count)
 }

 addArchive()
 time += sixHours
 assert.equal(await listed(), 4)
 time++
 assert.equal(await listed(), 5)
})
