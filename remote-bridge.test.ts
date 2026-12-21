import test from 'node:test'
import assert from 'node:assert/strict'
import {remoteRequest} from './remote-bridge.mjs'
import {controller} from './control.ts'
import {project,makeTask} from './core.ts'

const board='Kugelbrause'
const root='C:\\AIProjects\\Kugelbrause'
function fixture(){
 const b={...project(board,root),mode:'verified',check:'private-command',memory:'private-memory'}
 const db={boards:[b,project('Other',root),project('AgentDashboard','C:\\Other')],
  profiles:[{name:'Coordinator',role:'Coordinator'},{name:'Developer',role:'Builder',prompt:'private-prompt'}],
  model:'fixture',effort:'low',slots:0}
 const resources={total:1024,rss:256,history:[{at:100,cpu:20,gpu:null,ram:512,extra:'private-data'}]}
 const store={db,payload:()=>JSON.stringify({resources}),log(){},flush(){}}
 const calls:any[]=[]
 const engine={async handle(d:any){calls.push(d)}}
 const send=(msg:any)=>remoteRequest(store,engine,msg)
 return {b,store,calls,send}
}

test('remote state requires both the configured project name and its paired root',async()=>{
 const {store,send,calls}=fixture()
 for(const name of ['Other','AgentDashboard','Missing']){
  for(const op of ['state','pause'])assert.deepEqual(await send({op,board:name}),{error:'project'})
 }
 store.db.boards[2].root='C:\\AIProjects\\AgentDashboard'
 const {state}=await send({op:'state',board:'AgentDashboard'})
 assert.deepEqual(state.boards,[board,'AgentDashboard'])
 assert.equal(state.board,'AgentDashboard')
 assert.deepEqual(calls,[])
})

test('duplicate local board names never dispatch to an ambiguous project',async()=>{
 const {store,send,calls}=fixture()
 store.db.boards.unshift(project(board,'C:\\Other'))
 assert.deepEqual(await send({op:'pause',board}),{error:'project'})
 assert.deepEqual(calls,[])
})

test('state exposes bounded dashboard fields and omits local configuration, logs and patches',async()=>{
 const {b,send}=fixture()
 const task={...makeTask('Fixture'),detail:'d'.repeat(500),scope:'private-scope'}
 b.tasks.push(task)
 b.chat=Array.from({length:15},(_,i)=>({who:'You',text:String(i),token:'private-token'}))
 b.runs=Array.from({length:26},(_,i)=>({id:String(i),task:task.id,phase:'p'.repeat(200),live:i===25,
  dir:root,diffText:'private-diff',checkOutput:'private-log',result:'private-result'}))
 const {state}=await send({op:'state'})
 assert.deepEqual(state.boards,[board])
 assert.deepEqual(state.profiles,['Developer'])
 assert.deepEqual(state.resources,{total:1024,history:[{at:100,cpu:20,gpu:null,ram:512}]})
 assert.equal(state.tasks[0].detail.length,320)
 assert.equal(state.chat.length,12)
 assert.equal(state.chat[0].text,'3')
 assert.equal(state.runs.length,25)
 assert.equal(state.runs.at(-1).id,'25')
 assert.equal(state.runs[0].phase.length,140)
 assert.doesNotMatch(JSON.stringify(state),/private-|AIProjects/)
})

test('remote mutations rebuild only supported fields and require literal auto opt-in',async()=>{
 const {b,calls,send}=fixture()
 const {id,profile}=makeTask('Example')
 b.tasks.push({...makeTask('Task'),id})
 b.runs.push({id:'run',live:true})
 const expected=[
  {op:'chat',board,text:'Plan',auto:true},{op:'chat',board,text:'Question',auto:false},
  {op:'add',board,title:'Example',profile},{op:'deploy',board,id,profile},
  {op:'queue',board,parallel:true},{op:'pause',board},{op:'resumeQueue',board},{op:'stop',board,id:'run'}
 ]
 for(const d of expected){
  const msg={text:'ignore',mode:'direct',check:'ignore',root:'ignore',...d,parallel:false,auto:d.auto||'true'}
  assert.deepEqual(await send(msg),{ok:true})
 }
 assert.deepEqual(calls,expected)
})

test('unverified boards permit state, pause and live stop only',async()=>{
 const {b,send,calls}=fixture()
 b.runs.push({id:'run',live:true})
 for(const [mode,check] of [['direct','test'],['manual','test'],['verified','  ']]){
  Object.assign(b,{mode,check})
  for(const op of ['chat','add','deploy','queue','resumeQueue']){
   assert.deepEqual(await send({board,op}),{error:'verification'})
  }
  assert.equal((await send({board,op:'state'})).state.mode,mode)
  assert.deepEqual(await send({board,op:'pause'}),{ok:true})
  assert.deepEqual(await send({board,op:'stop',id:'run'}),{ok:true})
 }
 assert.equal(calls.length,6)
})

test('invalid input, privileged actions and unknown targets never reach the controller',async()=>{
 const {send,b,calls}=fixture()
 b.runs.push({id:'done',live:false})
 const task=makeTask('Known')
 b.tasks.push(task)
 const requests=[
  ...['config','syncNow','permit','steer','merge','history','settings','profile','switch','fresh'].map(op=>({op})),
  {op:'chat',text:'  '},{op:'chat',text:[]},{op:'chat',text:'x'.repeat(6001)},
  {op:'add',title:'x'.repeat(241),profile:'Developer'},{op:'add',title:'Test',profile:'Coordinator'},
  {op:'deploy',id:task.id,profile:'Coordinator'},{op:'deploy',id:'missing',profile:'Developer'},
  {op:'stop',id:'done'},{op:'stop',id:'missing'}
 ]
 for(const d of requests)assert.deepEqual(await send({...d,board}),{error:'invalid'})
 assert.deepEqual(await send(null),{error:'invalid'})
 assert.deepEqual(calls,[])
})

test('real controller updates only in-memory queue state and redacts refusals',async()=>{
 const {store,b}=fixture()
 // Zero worker slots keep dispatch inert even when the queue is resumed.
 const engine=controller(store,()=>assert.fail('Unexpected agent launch'))
 const send=(op:string,data={})=>remoteRequest(store,engine,{op,board,...data})
 try{
  assert.deepEqual(await send('add',{title:'Example',profile:'Developer'}),{ok:true})
  assert.deepEqual(await send('queue'),{ok:true})
  assert.deepEqual(b.auto,[b.tasks[0].id])
  assert.equal(b.parallel,true)
  assert.deepEqual(await send('pause'),{ok:true})
  assert.equal(b.paused,true)
  assert.deepEqual(await send('resumeQueue'),{ok:true})
  assert.equal(b.paused,false)
  assert.deepEqual(await send('chat',{text:'Hello'}),{error:'declined'})
  assert.deepEqual(await send('deploy',{id:b.tasks[0].id,profile:'Developer'}),{error:'declined'})
  assert.equal(engine.active.size,0)
  assert.deepEqual(b.runs,[])
 }finally{engine.shutdown()}
})
