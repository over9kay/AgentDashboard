import test from 'node:test'
import assert from 'node:assert/strict'
import {DatabaseSync} from 'node:sqlite'
import {randomBytes} from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import {capture, seal, recover, prune, save, cloud} from './nexus-backup.mjs'

/** @typedef {import('./nexus-backup.mjs').BackupState} BackupState */
/** @typedef {import('./nexus-backup.mjs').BackupPoint} BackupPoint */
/** @typedef {import('./nexus-backup.mjs').UploadTarget} UploadTarget */

const file = '.state-orbit.sqlite'
/**
 * Archive name of a point that save() recorded. Throws a TypeError, like reading .name directly, when there is none.
 * @param {BackupPoint | undefined} point
 */
const nameOf = point => {
 if (!point) throw TypeError('save() recorded no backup point')
 return point.name
}
/** @param {import('node:test').TestContext} t */
function fixture(t) {
 const root = fs.mkdtempSync(path.join(os.tmpdir(), 'nexus-backup-test-'))
 const writer = new DatabaseSync(path.join(root, file))
 t.after(() => {
  writer.close()
  assert.equal(path.dirname(root), os.tmpdir())
  assert.match(path.basename(root), /^nexus-backup-test-[a-zA-Z0-9]{6}$/)
  fs.rmSync(root, {recursive: true, maxRetries: 3})
 })
 writer.exec(
  'PRAGMA journal_mode=WAL;PRAGMA wal_autocheckpoint=0; CREATE TABLE workspace(id INTEGER PRIMARY KEY,doc TEXT);CREATE TABLE events(seq INTEGER PRIMARY KEY,board TEXT,doc TEXT)'
 )
 const doc = JSON.stringify({
  boards: [
   {
    name: 'fixture',
    memory: 'private',
    team: {model: 'test'},
    tasks: [{archivedAt: 123}, {}],
    sessions: [{chat: [{text: 'archived'}]}],
    chat: [{text: 'current'}],
    runs: [{}]
   }
  ]
 })
 writer.prepare('INSERT INTO workspace VALUES(1,?)').run(doc)
 writer.exec("INSERT INTO events VALUES(1,'fixture','{}')")
 fs.writeFileSync(path.join(root, '.state-sync.json'), '{"branch":"main"}')
 return {root, writer, doc, key: randomBytes(32)}
}
test('online snapshot includes committed WAL data, archives and settings, excludes a later transaction', async t => {
 const {root, writer, doc, key} = fixture(t)
 assert.ok(fs.statSync(path.join(root, file + '-wal')).size > 0)
 writer.exec("BEGIN; INSERT INTO events VALUES(2,'fixture','{}')")
 const snapshot = await capture(root, root)
 writer.exec('COMMIT')
 const text = seal(snapshot, key)
 assert.notEqual(text, seal(snapshot, key))
 assert.ok(!text.includes('archived'))
 const out = path.join(root, 'restore')
 const {counts} = recover(text, key, out)
 assert.deepEqual(counts, {projects: 1, tasks: 2, archivedTasks: 1, runs: 1, archivedChats: 1, messages: 2, events: 1, lastEvent: 1})
 const copy = new DatabaseSync(path.join(out, file), {readOnly: true})
 try {
  assert.equal(copy.prepare('SELECT doc FROM workspace').get()?.doc, doc)
 } finally {
  copy.close()
 }
 assert.equal(fs.readFileSync(path.join(out, '.state-sync.json'), 'utf8'), '{"branch":"main"}')
 assert.equal(writer.prepare('SELECT count(*) n FROM events').get()?.n, 2)
 assert.throws(() => recover(text, key, out), /EEXIST/)
})
test('wrong keys and damaged archives fail before creating output', async t => {
 const {root, key} = fixture(t)
 const value = seal(await capture(root, root), key)
 const out = path.join(root, 'bad')
 const bytes = Buffer.from(value, 'base64')
 bytes[60] ^= 1
 assert.throws(() => recover(value, randomBytes(32), out))
 assert.throws(() => recover(bytes.toString('base64'), key, out))
 assert.throws(() => recover(value.slice(0, -10), key, out))
 assert.equal(fs.existsSync(out), false)
})
test('one destination may fail independently, only prune after cloud verification', async t => {
 const {root, key, writer} = fixture(t)
 const local = path.join(root, 'dest')
 fs.mkdirSync(local)
 /** @type {BackupState} */
 const state = {}
 // save() only uses the injected stub, so it never reads these cloud settings. cloud() would reject the empty IDs.
 const config = {local, source: root, cli: '', account: '', namespace: ''}
 let uploads = 0,
  trims = 0
 /** @type {UploadTarget} */
 const cloud = {
  put: async () => {
   uploads++
   throw Error('offline')
  },
  trim: async () => {
   trims++
  }
 }
 await assert.rejects(save(config, key, root, state, cloud))
 assert.equal(trims, 0)
 const original = fs.readFileSync(path.join(local, nameOf(state.local)), 'utf8')
 recover(original, key, path.join(root, 'offline'))
 cloud.put = async () => {
  uploads++
 }
 await assert.rejects(save({...config, local: path.join(root, 'missing')}, key, root, state, cloud))
 assert.equal(trims, 1)
 assert.ok(state.cloud?.at)
 writer.exec('DELETE FROM workspace')
 await assert.rejects(save(config, key, root, state, cloud))
 assert.equal(uploads, 2)
 assert.equal(fs.readFileSync(path.join(local, nameOf(state.local)), 'utf8'), original)
})
test('retention keeps recent, daily and weekly points and leaves foreign names alone', () => {
 const rows = Array.from({length: 4000}, (_, i) => 'nx1-' + (1700000000000 - i * 1800000) + '-1234567890abcdef-500000.nxb')
 const remove = prune(['personal.txt', 'nx1-unrelated.nxb', ...rows])
 assert.ok(remove.every(n => rows.includes(n)))
 assert.ok(rows.slice(0, 24).every(n => !remove.includes(n)))
 assert.ok(rows.filter(n => !remove.includes(n)).length <= 62)
 assert.ok(rows.slice(48 * 35).some(n => !remove.includes(n)))
})

test('cloud listing uses every page, skips parts and reports incomplete retention', async t => {
 const {root} = fixture(t)
 const cli = path.join(root, 'mock-cli.mjs')
 const latest = 'nx1-1797904579149-0000000000000000-1024.nxb'
 fs.writeFileSync(
  cli,
  `
  const a=process.argv.slice(2)
  if(a[2]==='list'){
   if(a.includes('--cursor')){
    if(a[a.indexOf('--cursor')+1]!=='second')process.exit(1)
    console.log(JSON.stringify([{name:'${latest}'},{name:'${latest}.part1'}]))
   }else{
    console.error('result_info: {"count":1000,"cursor":"second"}')
    console.log(JSON.stringify(Array.from({length:1000},(_,i)=>({name:'nx1-'+(1700000000000+i)+'-1234567890abcdef-100.nxb'}))))
   }
  }else if(a[2]==='bulk-delete'){
   const names=JSON.parse(a[a.indexOf('--body')+1])
   if(names.includes('${latest}')||names.length!==20)process.exit(2)
   console.log(JSON.stringify({successful_key_count:19,unsuccessful_keys:[names[0]]}))
  }else process.exit(3)
 `
 )
 const remote = cloud({cli, account: '1'.repeat(32), namespace: '2'.repeat(32)}, root)
 const names = await remote.list()
 assert.equal(names.length, 1001)
 assert.equal(names[0], latest)
 await assert.rejects(remote.trim(latest), /Incomplete cloud retention/)
})

/** @param {string} root */
function simulatedKV(root) {
 const cli = path.join(root, 'offline-cli.mjs')
 /** @type {(number | undefined)[]} */
 const delays = []
 fs.writeFileSync(
  cli,
  `
  import fs from 'node:fs'
  const a=process.argv.slice(2),op=a[2],name=a[3]
  const mode=fs.readFileSync('mode','utf8')
  fs.appendFileSync('requests',op+' '+name+'\\n')
  function fail(reason){console.error(reason+' PRIVATE_SENTINEL');process.exit(1)}
  if(op==='put'){
   const source=a[a.indexOf('--file')+1]
   if(mode==='denied')fail('HTTP 403')
   if(mode==='offline')fail('ECONNRESET')
   const data=fs.readFileSync(source)
   if(fs.existsSync(name)&&!data.equals(fs.readFileSync(name)))fail('wrong bytes')
   fs.writeFileSync(name,data)
   if(mode==='dropped'){
    fs.writeFileSync('mode','delay')
    fail('socket hang up')
   }
  }else if(op==='get'){
   if(mode==='delay'){fs.writeFileSync('mode','ok');fail('HTTP 404')}
   process.stdout.write(fs.readFileSync(name))
  }else if(op==='list'){
   if(mode==='bad-list')console.log('PRIVATE_SENTINEL')
   else console.log(JSON.stringify(fs.readdirSync('.').filter(n=>n.endsWith('.nxb')).map(name=>({name}))))
  }else fail('unexpected operation')
 `
 )
 const local = path.join(root, 'local')
 fs.mkdirSync(local)
 const config = {cli, account: '1'.repeat(32), namespace: '2'.repeat(32), local, source: root}
 /** @type {BackupState} */
 const state = {}
 const remote = () =>
  cloud(config, root, async ms => {
   delays.push(ms)
  })
 return {
  config,
  state,
  delays,
  remote,
  /** @param {string} value */
  mode: value => fs.writeFileSync(path.join(root, 'mode'), value),
  calls: () => fs.readFileSync(path.join(root, 'requests'), 'utf8').trim().split('\n')
 }
}

test('lost upload response retries identical bytes and accepts a delayed read-back', async t => {
 const {root, key} = fixture(t),
  kv = simulatedKV(root)
 kv.mode('dropped')
 const name = await save(kv.config, key, root, kv.state, kv.remote())
 assert.deepEqual(kv.delays, [3000, 5000])
 assert.deepEqual(kv.calls(), ['put ' + name, 'put ' + name, 'get ' + name, 'get ' + name, 'list --prefix'])
 assert.equal(kv.state.cloud?.name, name)
 assert.equal(kv.state.local?.name, name)
 assert.equal(kv.state.lastCloudIssue?.stage, 'read-back')
 assert.ok(!fs.existsSync(path.join(root, 'upload.nxb')))
 assert.doesNotMatch(JSON.stringify(kv.state), /PRIVATE_SENTINEL/)
})
test('an outage stops rotation and the next good run verifies the newest copy before repairing the gap', async t => {
 const {root, key} = fixture(t),
  kv = simulatedKV(root)
 kv.mode('offline')
 await assert.rejects(save(kv.config, key, root, kv.state, kv.remote()), /incomplete/)
 const missing = nameOf(kv.state.local)
 assert.deepEqual(kv.delays, [3000, 12000, 30000])
 assert.deepEqual(kv.calls(), Array(4).fill('put ' + missing))
 assert.equal(kv.state.cloud, undefined)
 assert.equal(kv.state.lastCloudIssue?.reason, 'network')
 assert.equal(kv.state.lastCloudIssue?.attempt, 4)
 assert.deepEqual(kv.state.pendingUploads, [missing])
 assert.ok(!fs.existsSync(path.join(root, 'upload.nxb')))
 kv.mode('ok')
 const state = JSON.parse(JSON.stringify(kv.state))
 const newest = await save(kv.config, key, root, state, kv.remote())
 assert.deepEqual(kv.calls().slice(4), ['put ' + newest, 'get ' + newest, 'put ' + missing, 'get ' + missing, 'list --prefix'])
 assert.equal(state.cloud.name, newest)
 assert.deepEqual(state.pendingUploads, [])
 assert.deepEqual(fs.readFileSync(path.join(root, missing)), fs.readFileSync(path.join(kv.config.local, missing)))
 recover(await kv.remote().get(missing), key, path.join(root, 'cloud-copy'))
})
test('permanent denial stops immediately, CLI output stays private and corrupt backlog cannot block a good point', async t => {
 const {root, key} = fixture(t),
  kv = simulatedKV(root)
 kv.mode('denied')
 await assert.rejects(save(kv.config, key, root, kv.state, kv.remote()))
 const bad = nameOf(kv.state.local)
 assert.deepEqual(kv.calls(), ['put ' + bad])
 assert.equal(kv.state.lastCloudIssue?.reason, 'access')
 assert.doesNotMatch(JSON.stringify(kv.state), /PRIVATE_SENTINEL/)
 await assert.rejects(save(kv.config, key, root, kv.state, kv.remote()))
 const good = nameOf(kv.state.local)
 assert.deepEqual(kv.delays, [])
 fs.writeFileSync(path.join(kv.config.local, bad), 'corrupt')
 kv.mode('ok')
 await save(kv.config, key, root, kv.state, kv.remote())
 assert.equal(kv.state.lastCloudIssue?.stage, 'catch-up')
 assert.deepEqual(kv.state.pendingUploads, [good, bad])
 await save(kv.config, key, root, kv.state, kv.remote())
 assert.ok(!fs.existsSync(path.join(root, bad)))
 assert.ok(fs.existsSync(path.join(root, good)))
 // Four saves can fall into the same retention window, expiring the oldest.
 assert.deepEqual(kv.state.pendingUploads, fs.existsSync(path.join(kv.config.local, bad)) ? [bad] : [])
 kv.mode('bad-list')
 await assert.rejects(kv.remote().list(), {message: 'Invalid Cloudflare response'})
})
