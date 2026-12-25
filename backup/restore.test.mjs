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

/**
 * A project board that the fixture saves. The jobs test adds job and permission fields with Object.assign.
 * @typedef {object} FixtureBoard
 * @property {string} name
 * @property {string} root
 * @property {{name: string, root: string}} [ownerProject]
 * @property {unknown[]} tasks
 * @property {unknown[]} runs
 * @property {{text: string}[]} chat
 * @property {string[]} [auto]
 */
/** @typedef {{boards: FixtureBoard[]}} FixtureWorkspace */
/**
 * A board as the tests read it back. These boards have auto and run approvals, because board() writes auto
 * and no runs, and restore resets both. Only the jobs test saves supervised, verification and nexus, and only
 * that test reads them.
 * @typedef {object} StoredBoard
 * @property {string} name
 * @property {boolean} [paused]
 * @property {string} [pausedBy]
 * @property {string[]} auto
 * @property {string[]} supervised
 * @property {{status: string}[]} tasks
 * @property {{live: boolean, status: string, approvals: string[], pending?: string, finished?: number}[]} runs
 * @property {{text: string}[]} chat
 * @property {{status: string}} verification
 * @property {{enabled: boolean, deploy: boolean}} [publishing]
 * @property {{access: Record<string, boolean>, proposals: {status: string, approval?: string}[]}} nexus
 * @property {unknown} [jobs]
 */

const file = '.state-orbit.sqlite',
 sync = '.state-sync.json'
/** @param {string} dir */
const db = dir => new DatabaseSync(path.join(dir, file))
/**
 * String() is the conversion JSON.parse applies itself to a missing or non-text value.
 * @param {DatabaseSync} conn
 * @returns {{boards: StoredBoard[], remoteControl?: unknown}}
 */
const workspace = conn => JSON.parse(String(conn.prepare('SELECT doc FROM workspace WHERE id=1').get()?.doc))
/** @param {DatabaseSync} conn */
const seq = conn =>
 conn
  .prepare('SELECT seq FROM events ORDER BY seq')
  .all()
  .map(row => row.seq)

/**
 * @param {import('node:test').TestContext} t
 * @param {(docs: {current: FixtureWorkspace, saved: FixtureWorkspace, folder: (name: string) => string}) => void} [modify]
 */
async function fixture(t, modify = () => {}, constraint = '', paired = true) {
 const temp = fs.realpathSync.native(os.tmpdir())
 const root = fs.mkdtempSync(path.join(temp, 'nx-restore-test-'))
 t.after(() => {
  assert.equal(path.dirname(fs.realpathSync.native(root)), temp)
  assert.match(path.basename(root), /^nx-restore-test-[a-zA-Z0-9]{6}$/)
  fs.rmSync(root, {recursive: true, maxRetries: 3})
 })
 /** @param {string} name */
 const folder = name => {
  const dir = path.join(root, name)
  fs.mkdirSync(dir)
  return dir
 }
 const base = folder('destination'),
  src = folder('archive'),
  stage = path.join(root, 'unpacked')
 /**
  * @param {string} name
  * @param {string} dir
  * @returns {FixtureBoard}
  */
 const board = (name, dir) => ({name, root: dir, ownerProject: {name, root: dir}, tasks: [], runs: [], chat: [], auto: []})
 const current = {boards: [board('Example', folder('Project'))]}
 const saved = structuredClone(current)
 saved.boards[0].chat = [{text: 'Restored'}]
 modify({current, saved, folder})
 /**
  * @param {string} dir
  * @param {FixtureWorkspace} doc
  * @param {number[]} ids Event sequence numbers.
  * @param {string} guard Extra SQL for the events.seq column.
  */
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

test('a restore starts no waiting attempt of several models', async t => {
 const {base, stage, header} = await fixture(t, ({saved}) => {
  saved.boards[0].tasks = [
   {id: 'step', status: 'Running', contest: {models: [], attempts: ['step-a1', 'step-a2']}},
   {id: 'step-a1', kind: 'attempt', parent: 'step', status: 'Awaiting approval'},
   {id: 'step-a2', kind: 'attempt', parent: 'step', status: 'Planned'},
   {id: 'later', status: 'Planned'}
  ].map(task => ({title: 'Fix', depends: [], ...task}))
  saved.boards[0].auto = ['step-a2']
 })
 applyRestore(base, stage, header)
 const conn = db(base)
 try {
  const [b] = workspace(conn).boards
  assert.deepEqual([b.tasks.map(task => task.status), b.auto], [['Interrupted', 'Interrupted', 'Interrupted', 'Planned'], []])
 } finally {
  conn.close()
 }
})

test('restored jobs lose their next time, so none starts before its next regular one', async t => {
 const {base, stage, header} = await fixture(t, ({saved, folder}) => {
  Object.assign(saved.boards[0], {
   jobs: [{id: 'daily', active: true, next: 1000, history: [{at: 1, status: 'done'}]}, {id: 'off', active: false, history: []}, null]
  })
  saved.boards.push(Object.assign({name: 'Damaged', root: folder('Damaged'), chat: [], tasks: [], runs: [], auto: []}, {jobs: {none: true}}))
 })
 applyRestore(base, stage, header)
 const conn = db(base)
 try {
  const [b, damaged] = workspace(conn).boards
  assert.deepEqual(b.jobs, [{id: 'daily', active: true, history: [{at: 1, status: 'done'}]}, {id: 'off', active: false, history: []}, null])
  assert.deepEqual(damaged.jobs, {none: true})
 } finally {
  conn.close()
 }
})

test('a restore keeps what this PC allows the website now, never what the backup allowed', async t => {
 const device = {id: 'lost-phone', label: 'Phone', publicKey: 'MFkw', added: 1, allowed: true, signCount: 0, code: '123456'}
 const open = {review: true, approvals: true, confirm: 'signin', waitMinutes: 60, devices: [device]}
 const closed = {review: true, approvals: false, confirm: 'passkey', waitMinutes: 30, devices: []}
 for (const now of [closed, undefined]) {
  const {base, stage, header} = await fixture(t, ({current, saved}) => {
   Object.assign(saved, {remoteControl: open})
   if (now) Object.assign(current, {remoteControl: now})
  })
  applyRestore(base, stage, header)
  const restored = db(base)
  try {
   assert.deepEqual(workspace(restored).remoteControl, now)
   assert.equal(workspace(restored).boards[0].chat[0].text, 'Restored')
  } finally {
   restored.close()
  }
 }
})

test('a restored project stays paused without a reason that lets the engine resume it', async t => {
 const reasons = ['operator', 'budget', 'scheduler']
 const {base, stage, header} = await fixture(t, ({saved, folder}) => {
  Object.assign(saved.boards[0], {
   paused: true,
   pausedBy: 'restart',
   delivery: {recovery: {resumeInterrupted: true}},
   tasks: [{id: 'one', title: 'work', status: 'Running'}],
   runs: [{id: 'run', taskId: 'one', live: true, status: 'Running', approvals: []}],
   auto: ['one']
  })
  for (const pausedBy of reasons) {
   const idle = {name: pausedBy, root: folder(pausedBy), chat: [], tasks: [], runs: [], auto: []}
   saved.boards.push(Object.assign(idle, {paused: true, pausedBy}))
  }
 })
 assert.equal(applyRestore(base, stage, header).interrupted, 1)
 const conn = db(base)
 try {
  const {boards} = workspace(conn)
  assert.equal(boards.length, 1 + reasons.length)
  for (const b of boards) {
   assert.equal(b.paused, true, b.name)
   assert.equal('pausedBy' in b, false, b.name)
   assert.equal(b.auto.length, 0, b.name)
  }
  const [b] = boards
  assert.equal(b.tasks.map(t => t.status).join(), 'Interrupted')
  assert.equal(b.runs.map(r => r.status).join(), 'Interrupted')
  assert.equal(b.runs[0].live, false)
 } finally {
  conn.close()
 }
})

test('a backup without a pause reason restores as before', async t => {
 const {base, stage, header, saved} = await fixture(t, ({saved, folder}) => {
  Object.assign(saved.boards[0], {
   tasks: [{id: 'one', title: 'work', status: 'Running'}],
   runs: [{id: 'run', taskId: 'one', live: true, status: 'Running', approvals: ['once']}],
   auto: ['one']
  })
  const paused = {name: 'Paused', root: folder('Paused'), chat: [], tasks: [], runs: [], auto: []}
  saved.boards.push(Object.assign(paused, {paused: true}))
  saved.boards.push({name: 'Open', root: folder('Open'), chat: [], tasks: [], runs: [], auto: []})
 })
 assert.deepEqual(applyRestore(base, stage, header), {projects: 3, interrupted: 1, revoked: 0, publishingDisabled: 0})
 const conn = db(base)
 try {
  const {boards} = workspace(conn)
  const finished = boards[0].runs[0].finished
  assert.equal(typeof finished, 'number')
  const [working, ...idle] = saved.boards
  assert.deepEqual(boards, [
   {
    ...working,
    paused: true,
    auto: [],
    tasks: [{id: 'one', title: 'work', status: 'Interrupted', retryAt: 0, retryRun: null}],
    runs: [{id: 'run', taskId: 'one', live: false, status: 'Interrupted', phase: 'Interrupted', approvals: [], finished}]
   },
   ...idle
  ])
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
