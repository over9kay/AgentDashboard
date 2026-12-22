import test from 'node:test'
import assert from 'node:assert/strict'
import {DatabaseSync} from 'node:sqlite'
import {randomBytes} from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import {capture,seal,recover,prune,save,cloud} from './nexus-backup.mjs'

const file='.state-orbit.sqlite'
function fixture(t){
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'nexus-backup-test-'))
 const writer=new DatabaseSync(path.join(root,file))
 t.after(()=>{
  writer.close()
  assert.equal(path.dirname(root),os.tmpdir())
  assert.match(path.basename(root),/^nexus-backup-test-[a-zA-Z0-9]{6}$/)
  fs.rmSync(root,{recursive:true,maxRetries:3})
 })
 writer.exec('PRAGMA journal_mode=WAL;PRAGMA wal_autocheckpoint=0; CREATE TABLE workspace(id INTEGER PRIMARY KEY,doc TEXT);CREATE TABLE events(seq INTEGER PRIMARY KEY,board TEXT,doc TEXT)')
 const doc=JSON.stringify({boards:[{name:'fixture',memory:'private',team:{model:'test'},tasks:[{archivedAt:123},{}],sessions:[{chat:[{text:'archived'}]}],chat:[{text:'current'}],runs:[{}]}]})
 writer.prepare('INSERT INTO workspace VALUES(1,?)').run(doc)
 writer.exec("INSERT INTO events VALUES(1,'fixture','{}')")
 fs.writeFileSync(path.join(root,'.state-sync.json'),'{"branch":"main"}')
 return {root,writer,doc,key:randomBytes(32)}
}
test('online snapshot includes committed WAL data, archives and settings, excludes a later transaction',async t=>{
 const {root,writer,doc,key}=fixture(t)
 assert.ok(fs.statSync(path.join(root,file+'-wal')).size>0)
 writer.exec("BEGIN; INSERT INTO events VALUES(2,'fixture','{}')")
 const snapshot=await capture(root,root)
 writer.exec('COMMIT')
 const text=seal(snapshot,key)
 assert.notEqual(text,seal(snapshot,key))
 assert.ok(!text.includes('archived'))
 const out=path.join(root,'restore')
 const {counts}=recover(text,key,out)
 assert.deepEqual(counts,{projects:1,tasks:2,archivedTasks:1,runs:1,archivedChats:1,messages:2,events:1,lastEvent:1})
 const copy=new DatabaseSync(path.join(out,file),{readOnly:true})
 try{assert.equal(copy.prepare('SELECT doc FROM workspace').get().doc,doc)}finally{copy.close()}
 assert.equal(fs.readFileSync(path.join(out,'.state-sync.json'),'utf8'),'{"branch":"main"}')
 assert.equal(writer.prepare('SELECT count(*) n FROM events').get().n,2)
 assert.throws(()=>recover(text,key,out),/EEXIST/)
})
test('wrong keys and damaged archives fail before creating output',async t=>{
 const {root,key}=fixture(t)
 const value=seal(await capture(root,root),key)
 const out=path.join(root,'bad')
 const bytes=Buffer.from(value,'base64')
 bytes[60]^=1
 assert.throws(()=>recover(value,randomBytes(32),out))
 assert.throws(()=>recover(bytes.toString('base64'),key,out))
 assert.throws(()=>recover(value.slice(0,-10),key,out))
 assert.equal(fs.existsSync(out),false)
})
test('one destination may fail independently, only prune after cloud verification',async t=>{
 const {root,key,writer}=fixture(t)
 const local=path.join(root,'dest')
 fs.mkdirSync(local)
 const state={},config={local,source:root}
 let uploads=0,trims=0
 const cloud={put:async()=>{uploads++;throw Error('offline')},trim:async()=>{trims++}}
 await assert.rejects(save(config,key,root,state,cloud))
 assert.equal(trims,0)
 const original=fs.readFileSync(path.join(local,state.local.name),'utf8')
 recover(original,key,path.join(root,'offline'))
 cloud.put=async()=>{uploads++}
 await assert.rejects(save({...config,local:path.join(root,'missing')},key,root,state,cloud))
 assert.equal(trims,1)
 assert.ok(state.cloud.at)
 writer.exec('DELETE FROM workspace')
 await assert.rejects(save(config,key,root,state,cloud))
 assert.equal(uploads,2)
 assert.equal(fs.readFileSync(path.join(local,state.local.name),'utf8'),original)
})
test('retention keeps recent, daily and weekly points and leaves foreign names alone',()=>{
 const rows=Array.from({length:4000},(_,i)=>'nx1-'+(1700000000000-i*1800000)+'-1234567890abcdef-500000.nxb')
 const remove=prune(['personal.txt','nx1-unrelated.nxb',...rows])
 assert.ok(remove.every(n=>rows.includes(n)))
 assert.ok(rows.slice(0,24).every(n=>!remove.includes(n)))
 assert.ok(rows.filter(n=>!remove.includes(n)).length<=62)
 assert.ok(rows.slice(48*35).some(n=>!remove.includes(n)))
})

test('cloud listing uses every page, skips parts and reports incomplete retention',async t=>{
 const {root}=fixture(t)
 const cli=path.join(root,'mock-cli.mjs')
 const latest='nx1-1797904579149-0000000000000000-1024.nxb'
 fs.writeFileSync(cli,`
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
 `)
 const remote=cloud({cli,account:'1'.repeat(32),namespace:'2'.repeat(32)},root)
 const names=await remote.list()
 assert.equal(names.length,1001)
 assert.equal(names[0],latest)
 await assert.rejects(remote.trim(latest),/Incomplete cloud retention/)
})
