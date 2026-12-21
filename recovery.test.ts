import test from 'node:test'
import assert from 'node:assert/strict'
import {execFileSync} from 'node:child_process'
import {setTimeout as wait} from 'node:timers/promises'
import path from 'node:path'
import fs from 'node:fs'
import os from 'node:os'
import {migrate,project} from './core.ts'
import {controller} from './control.ts'
import {openStore} from './store.ts'
import {tunnel} from './remote.mjs'

test('optional remote control only forwards the loopback dashboard',()=>{
 assert.throws(()=>tunnel('-p22'))
 assert.throws(()=>tunnel('host test'))
 assert.deepEqual(tunnel('admin@orbit-pc').slice(-3),['-L','127.0.0.1:4782:127.0.0.1:4782','admin@orbit-pc'])
})

test('SQLite migrates the original JSON once, rejects a competing writer and keeps event history',()=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'orbit-db-')),before=process.cwd()
 process.chdir(dir)
 try{
  const raw={model:'gpt-6.3-astra',effort:'low',boards:[{name:'sample',tasks:[{id:'one',title:'old'}],events:[{time:10,title:'old',msg:'work'}],chat:[],runs:[],auto:[]}]}
  fs.writeFileSync('.state.json',JSON.stringify(raw))
  const a=openStore(dir)
  try{
   assert.throws(()=>openStore(dir),/active server/)
   assert.equal(a.db.boards[0].tasks[0].profile,'Developer')
   a.db.boards[0].memory='persist'
   a.log(a.db.boards[0],'test','new',null,'task')
  }finally{a.close()}
  const b=openStore(dir)
  try{
   assert.equal(b.db.boards[0].memory,'persist')
   assert.deepEqual(b.history(b.db.boards[0]).map(e=>e.msg),['new','work'])
   assert.deepEqual(JSON.parse(fs.readFileSync('.state.json','utf8')),raw)
  }finally{b.close()}
 }finally{process.chdir(before)}
})

test('paused plans, cross-project controls and shutdown cannot dispatch unintended work',async()=>{
 const jobs:any[]=[]
 const db=migrate({boards:[project('first',process.cwd()),project('second',process.cwd())]},process.cwd())
 const c=controller({db,log(){},flush(){},choices:[{name:db.model,levels:['low']}]},()=>{
  const job=Promise.withResolvers()
  jobs.push(job)
  return {...job,result:job.promise,stop:()=>job.reject(Error('cancelled'))}
 })
 try{
  const send=(op:string,data={})=>c.handle({op,board:'first',...data})
  const {id}=await send('chat',{text:'plan',auto:true}) as {id:string}
  await assert.rejects(send('stop',{board:'second',id}),/active run/)
  await send('pause')
  jobs[0].resolve({text:JSON.stringify({reply:'ok',steps:[{title:'one',profile:'Researcher'},{title:'two',profile:'Researcher'}]})})
  await wait(50)
  assert.equal(jobs.length,1)
  await send('queue',{parallel:false})
  assert.equal(jobs.length,2)
  c.shutdown()
  await wait(50)
  assert.equal(jobs.length,2)
 }finally{c.shutdown()}
})

test('failed sandboxed check returns to same worker, then new combined snapshot reaches reviewer before dependents',async()=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'orbit-repair-'))
 const git=(...args:string[])=>execFileSync('git.exe',args,{cwd:root,windowsHide:true,encoding:'utf8'}).trim()
 git('init','-b','main')
 fs.writeFileSync(path.join(root,'item.txt'),'initial\r\n')
 git('add','item.txt');git('commit','-m','Initial')
 const db=migrate({boards:[project('repair',root)]},root),b=db.boards[0]
 b.mode='verified';b.check='findstr correct item.txt';b.slots=1
 const jobs:any[]=[]
 const c=controller({db,log(){},flush(){},choices:[{name:db.model,levels:['low']}]},opts=>{
  jobs.push(opts)
  const n=jobs.length
  if(n<=2)fs.writeFileSync(path.join(opts.cwd,'item.txt'),n===1?'wrong\r\n':'correct\r\n')
  opts.onEvent({type:'thread',text:'turn-'+(n<3?1:n)})
  const result=Promise.resolve({text:n===3?'Checked\nAPPROVE':n===4?'read':'DONE',backend:'app-server'})
  return {result,stop(){}}
 })
 try{
  const send=(op:string,data={})=>c.handle({op,board:'repair',...data})
  const {id}=await send('add',{title:'change'}) as {id:string}
  await send('add',{title:'read',depends:[id],profile:'Researcher'})
  await send('queue',{parallel:true})
  for(let n=0;n<600&&b.tasks[1].status!=='Succeeded';n++){
   await wait(200)
   if(b.tasks[0].status==='Needs review'||b.tasks[0].status==='Failed')assert.fail(b.runs[0].result)
  }
  assert.equal(jobs.length,4)
  assert.equal(jobs[1].threadId,'turn-1')
  assert.equal(jobs[0].cwd,jobs[1].cwd)
  assert.match(jobs[1].prompt,/check failed/)
  assert.equal(jobs[2].write,false)
  assert.notEqual(jobs[2].cwd,root)
  assert.notEqual(jobs[2].cwd,jobs[1].cwd)
  assert.equal(jobs[3].cwd,root)
  assert.equal(git('show','HEAD:item.txt'),'correct')
  assert.equal(git('rev-list','--count','--merges','HEAD'),'1')
  assert.equal(b.tasks[1].status,'Succeeded')
 }finally{c.shutdown()}
})
