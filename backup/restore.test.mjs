import test from 'node:test'
import assert from 'node:assert/strict'
import {DatabaseSync} from 'node:sqlite'
import {randomBytes} from 'node:crypto'
import {spawnSync} from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {capture, seal, recover} from './nexus-backup.mjs'
import {applyRestore, checkRestore} from './restore.mjs'

const file = '.state-orbit.sqlite',
 sync = '.state-sync.json'
const db = dir => new DatabaseSync(path.join(dir, file))
const workspace = conn => JSON.parse(conn.prepare('SELECT doc FROM workspace WHERE id=1').get().doc)
const seq = conn =>
 conn
  .prepare('SELECT seq FROM events ORDER BY seq')
  .all()
  .map(row => row.seq)

async function fixture(t, modify = () => {}, constraint = '', paired = true) {
 const temp = fs.realpathSync.native(os.tmpdir())
 const root = fs.mkdtempSync(path.join(temp, 'nx-restore-test-'))
 t.after(() => {
  assert.equal(path.dirname(fs.realpathSync.native(root)), temp)
  assert.match(path.basename(root), /^nx-restore-test-[a-zA-Z0-9]{6}$/)
  fs.rmSync(root, {recursive: true, maxRetries: 3})
 })
 const folder = name => {
  const dir = path.join(root, name)
  fs.mkdirSync(dir)
  return dir
 }
 const base = folder('destination'),
  src = folder('archive'),
  stage = path.join(root, 'unpacked')
 const board = (name, dir) => ({name, root: dir, ownerProject: {name, root: dir}, tasks: [], runs: [], chat: [], auto: []})
 const current = {boards: [board('Example', folder('Project'))]}
 const saved = structuredClone(current)
 saved.boards[0].chat = [{text: 'Restored'}]
 modify({current, saved, folder})
 const create = (dir, doc, ids, guard) => {
  const c = db(dir)
  try {
   c.exec(
    'PRAGMA journal_mode=WAL;CREATE TABLE workspace(id INTEGER PRIMARY KEY,doc TEXT NOT NULL);' +
     'CREATE TABLE events(seq INTEGER PRIMARY KEY ' +
     guard +
     ',board TEXT NOT NULL,doc TEXT NOT NULL);CREATE INDEX board_events ON events(board,seq)'
   )
   c.prepare('INSERT INTO workspace VALUES(1,?)').run(JSON.stringify(doc))
   for (const i of ids) c.prepare('INSERT INTO events VALUES(?,?,?)').run(i, 'Example', JSON.stringify({time: i}))
  } finally {
   c.close()
  }
 }
 create(base, current, [50, 51], constraint)
 create(src, saved, [2, 7], '')
 const pair = JSON.stringify({root: current.boards[0].root, peer: folder('Peer'), branch: 'game', peerBranch: 'main'})
 if (paired) for (const dir of [base, src]) fs.writeFileSync(path.join(dir, sync), pair)
 const key = randomBytes(32)
 const image = seal(await capture(src, root), key)
 const header = recover(image, key, stage)
 return {base, stage, header, current, saved, pair, src, root}
}

test('preflight leaves both copies intact and only offline activation takes the owner lock', async t => {
 const {base, stage, header, current, saved, pair} = await fixture(t)
 const bytes = fs.readFileSync(path.join(stage, file))
 const owner = new DatabaseSync(path.join(base, '.state-orbit-owner.sqlite'))
 try {
  owner.exec('BEGIN EXCLUSIVE')
  assert.equal(checkRestore(base, stage, header).projects, 1)
  assert.throws(() => applyRestore(base, stage, header), /Close the running Nexus database/)
 } finally {
  owner.close()
 }
 const reader = db(base)
 try {
  reader.exec('BEGIN')
  assert.deepEqual(workspace(reader), current)
  applyRestore(base, stage, header)
  assert.deepEqual(workspace(reader), current)
  assert.deepEqual(seq(reader), [50, 51])
  reader.exec('COMMIT')
  assert.deepEqual(workspace(reader).boards[0].chat, saved.boards[0].chat)
  assert.deepEqual(seq(reader), [2, 7])
  assert.equal(reader.prepare("INSERT INTO events(board,doc) VALUES('Example','{}')").run().lastInsertRowid, 8)
  assert.equal(fs.readFileSync(path.join(base, sync), 'utf8'), pair)
  assert.deepEqual(fs.readFileSync(path.join(stage, file)), bytes)
 } finally {
  reader.close()
 }
})

test('late write failure rolls the entire transaction back including existing WAL rows', async t => {
 const {base, stage, header, current} = await fixture(t, undefined, 'CHECK(seq!=7)')
 const writer = db(base)
 try {
  writer.exec("PRAGMA wal_autocheckpoint=0;INSERT INTO events VALUES(52,'Example','{}')")
  assert.throws(() => applyRestore(base, stage, header), /constraint/i)
  assert.deepEqual(seq(writer), [50, 51, 52])
  assert.deepEqual(workspace(writer), current)
 } finally {
  writer.close()
 }
 const reopened = db(base)
 try {
  assert.deepEqual(seq(reopened), [50, 51, 52])
  assert.deepEqual(workspace(reopened), current)
 } finally {
  reopened.close()
 }
})

test('exiting halfway through an unpaired restore leaves the previous database usable', async t => {
 const {base, stage, header, current, root} = await fixture(t, undefined, '', false)
 // Interrupt a disposable child after it has replaced the workspace and
 // written only one event. None of the child's finally blocks can run.
 const child = spawnSync(
  process.execPath,
  [
   '--input-type=module',
   '-e',
   `
  import {DatabaseSync} from 'node:sqlite'
  import {readFileSync} from 'node:fs'
  const [module,base,stage]=process.argv.slice(1)
  const {applyRestore}=await import(module)
  const prepare=DatabaseSync.prototype.prepare
  DatabaseSync.prototype.prepare=function(sql){
   const stmt=prepare.call(this,sql)
   if(sql.startsWith('INSERT INTO events'))return {run(...args){stmt.run(...args);process.exit(87)}}
   return stmt
  }
  applyRestore(base,stage,JSON.parse(readFileSync(0,'utf8')))
 `,
   new URL('./restore.mjs', import.meta.url).href,
   base,
   stage
  ],
  {
   input: JSON.stringify(header),
   cwd: root,
   env: {SystemRoot: process.env.SystemRoot},
   encoding: 'utf8',
   timeout: 15000,
   windowsHide: true
  }
 )
 assert.equal(child.status, 87, child.stderr)
 const reopened = db(base)
 try {
  assert.deepEqual(seq(reopened), [50, 51])
  assert.deepEqual(workspace(reopened), current)
 } finally {
  reopened.close()
 }
 applyRestore(base, stage, header)
 const restored = db(base)
 try {
  assert.deepEqual(seq(restored), [2, 7])
  assert.equal(fs.existsSync(path.join(base, sync)), false)
 } finally {
  restored.close()
 }
})

test('restored jobs cannot resume automatically or reuse pending and revoked permissions', async t => {
 const {base, stage, header} = await fixture(t, ({saved, folder}) => {
  Object.assign(saved.boards[0], {
   tasks: [
    {id: 'one', title: 'work', status: 'Running'},
    {id: 'two', title: 'retry', status: 'Retrying', retryAt: 33},
    {id: 'three', title: 'review', status: 'Awaiting approval'}
   ],
   runs: [
    {live: true, status: 'Running', approvals: ['once']},
    {live: false, status: 'Awaiting approval', pending: 'old'}
   ],
   auto: ['two'],
   supervised: ['one'],
   verification: {status: 'scanning'},
   publishing: {enabled: true, deploy: true},
   nexus: {
    access: {local: true, chatgpt: true},
    proposals: ['approved', 'starting', 'pending', 'rejected'].map(status => ({status, approval: 'old'})),
    audit: []
   }
  })
  saved.boards.push({name: 'Other', root: folder('Other'), chat: [], tasks: [], runs: [], auto: []})
 })
 assert.deepEqual(applyRestore(base, stage, header), {projects: 2, interrupted: 2, revoked: 3, publishingDisabled: 1})
 const conn = db(base)
 try {
  const [b, second] = workspace(conn).boards
  assert.equal(second.name, 'Other')
  assert.ok(b.paused && !b.auto.length && !b.supervised.length)
  assert.ok(b.tasks.every(t => t.status === 'Interrupted'))
  assert.ok(b.runs.every(r => !r.live && r.status === 'Interrupted' && !r.approvals.length && !r.pending))
  assert.deepEqual(b.nexus.access, {})
  assert.ok(b.nexus.proposals.every(p => !p.approval))
  assert.deepEqual(
   b.nexus.proposals.map(p => p.status),
   ['revoked', 'revoked', 'revoked', 'rejected']
  )
  assert.equal(b.verification.status, 'failed')
  assert.equal(b.publishing, undefined)
 } finally {
  conn.close()
 }
})

test('rejects reassigned project paths and changed sync configuration', async t => {
 const {base, stage, header} = await fixture(t, ({saved, folder}) => {
  const alternate = folder('Elsewhere')
  saved.boards.push({name: 'Second', root: alternate, ownerProject: {name: 'Second', root: folder('Wrong')}, tasks: [], runs: [], chat: []})
 })
 assert.throws(() => checkRestore(base, stage, header), /reassigned/)
 fs.writeFileSync(path.join(base, sync), '{}')
 assert.throws(() => applyRestore(base, stage, header), /Local Git sync has changed/)
 fs.unlinkSync(path.join(stage, sync))
 assert.throws(() => applyRestore(base, stage, header), /staged sync file changed/)
})

test('detects changed staged content after preview and refuses linked targets', async t => {
 const {base, stage, header, root} = await fixture(t)
 checkRestore(base, stage, header)
 const link = path.join(root, 'other-file')
 fs.linkSync(path.join(base, file), link)
 assert.throws(() => applyRestore(base, stage, header), /linked/)
 fs.unlinkSync(link)
 fs.appendFileSync(path.join(stage, file), 'unexpected')
 assert.throws(() => applyRestore(base, stage, header), /staged backup changed/)
})

test('a schema change between preview and activation cannot erase unknown data', async t => {
 const {base, stage, header, current} = await fixture(t)
 checkRestore(base, stage, header)
 const changed = db(base)
 try {
  changed.exec('ALTER TABLE workspace ADD COLUMN extra TEXT')
  assert.throws(() => applyRestore(base, stage, header), /database schema/)
  assert.deepEqual(workspace(changed), current)
 } finally {
  changed.close()
 }
})
