import {strict as assert} from 'node:assert'
import test from 'node:test'
import {createPlan,makeTask,migrate,migrateTeams,project} from './core.ts'
import {approvePlan,pendingPlan,rememberPlan} from './plan-approval.ts'

function propose(b:any,db:any,run:string,steps:any[]){
 const plan=createPlan(db,b,JSON.stringify({reply:'Proposed steps',steps}))
 for(const t of plan.added)t.sessionId=b.sessionId
 b.chat.push({who:'Coordinator',run,text:plan.reply})
 rememberPlan(b,plan.added,run,db)
 return plan.added.map(t=>t.id)
}

function fixture(){
 const db:any=migrateTeams(migrate({boards:[project('Demo','project-root')]},''))
 const b=db.boards[0]
 b.sessionId='conversation'
 b.tasks.push(makeTask('Unrelated earlier work'))
 const ids=propose(b,db,'first',[
  {title:'Layout',profile:'Frontend',scope:'styles.css'},
  {title:'Tests',depends:[1],criteria:'Cover mobile navigation'},
  {title:'Release decision',kind:'milestone',depends:[2]}
 ])
 return {db,b,ids}
}

test('only clear instructions to run an existing plan approve it, without mutating state',()=>{
 const {b,db,ids}=fixture()
 const before=structuredClone(db)
 assert.deepEqual(b.chat.at(-1).planIds,ids)
 for(const text of ['go ahead and implement it','Go ahead and implement the plan!',
  'please proceed with the plan','start the plan','run it in parallel','yes, go ahead',
  'please run these tasks','Run the proposed steps, please.','execute this plan',
  'Okay, go ahead and implement the plan in parallel.','go ahead','run it','do it',
  'go ahead and implement','proceed with implementation','Go ahead, and implement this plan now.']){
  const result=approvePlan(b,db,text,'first')
  assert.deepEqual(result?.ids,ids.slice(0,2),text)
  assert.equal(result?.parallel,true,text)
 }
 for(const text of ['Run it in order','Start this plan one at a time','Please execute the plan sequentially']){
  const result=approvePlan(b,db,text)
  assert.deepEqual(result?.ids,ids.slice(0,2),text)
  assert.equal(result?.parallel,false,text)
 }
 assert.deepEqual(db,before)
})

test('questions, discussion, quoted commands, conditions and other instructions are ordinary chat',()=>{
 const {b,db}=fixture()
 for(const text of ['yes','ok','start','run','looks good','run it?','May I say “run it”?','Do not run it!',
  'do it if the tests pass','Wait, go ahead and implement the plan','When I say run it, what happens?',
  'go ahead and implement the plan except the last step','go ahead, but change the color to teal',
  'run tests','run it and deploy','implement the plan\nonly after I sign off','"go ahead"',
  'implement a search box','tell the frontend agent to run it','stop','go ahead and explain the plan']){
  assert.equal(approvePlan(b,db,text),null,text)
 }
})

test('explicit plan approval survives clarifications and disk reload, a short reply cannot approve across turns',()=>{
 const {b,db,ids}=fixture()
 b.chat.push({who:'You',text:'Will the layout work on mobile?'})
 propose(b,db,'clarification',[])
 const saved=migrateTeams(migrate(JSON.parse(JSON.stringify(db)),''))
 const restored=saved.boards[0]
 assert.deepEqual(approvePlan(restored,saved,'go ahead')?.ids,[])
 assert.deepEqual(approvePlan(restored,saved,'implement the plan','first')?.ids,ids.slice(0,2))
})

test('new proposals replace older proposals even when the new plan is milestone-only',()=>{
 const {b,db}=fixture()
 const second=propose(b,db,'second',[{title:'New task'}])
 assert.deepEqual(approvePlan(b,db,'run it','first')?.ids,[])
 assert.deepEqual(approvePlan(b,db,'run it','second')?.ids,second)
 propose(b,db,'third',[{title:'Design review',kind:'milestone'}])
 assert.deepEqual(pendingPlan(b,db),[])
 assert.deepEqual(approvePlan(b,db,'implement the plan')?.ids,[])
})

test('reject the entire proposal on edits, task reuse, changed permissions, or a stale conversation',()=>{
 for(const mutate of [
  (b,t)=>t.title='Changed',
  (b,t)=>t.detail='New instructions',
  (b,t)=>t.scope='other-file',
  (b,t)=>t.depends=[b.tasks[0].id],
  (b,t)=>t.archivedAt=Date.now(),
  (b,t)=>t.status='Retrying',
  (b,t)=>t.attempts=1,
  (b,t)=>t.sessionId='older',
  (b,t)=>b.tasks.push({...makeTask('Extra instructions'),parent:t.id,kind:'note'}),
  (b,t)=>b.runs.push({task:t.id,status:'Failed'}),
  (b,t)=>b.auto.push(t.id),
  b=>b.tasks.splice(1,1),
  b=>b.name='Other project',
  b=>b.root='other-root',
  b=>b.sessionId='other-conversation',
  b=>b.feedSince=Date.now(),
  b=>b.chat=[],
  b=>b.chat.at(-1).planIds[0]=b.tasks[0].id,
  b=>b.team.profiles[1].prompt='Changed worker behavior',
  b=>b.check='another suite',
  b=>b.mode='direct',
  b=>b.publishing={enabled:true,deploy:true},
  b=>b.paused=true,
  b=>b.runs.push({role:'Coordinator',live:true}),
  b=>delete b.pendingPlan
 ]){
  const {b,db}=fixture()
  mutate(b,b.tasks[1])
  assert.deepEqual(approvePlan(b,db,'implement the plan')?.ids,[],String(mutate))
 }
})

test('respect pre-existing queue policy without authorizing unrelated work or overriding pauses and limits',()=>{
 const {b,db,ids}=fixture()
 b.auto.push(b.tasks[0].id)
 b.parallel=false
 b.layout={[ids[0]]:{x:50,y:80}}
 b.runs.push({role:'Builder',task:'other',live:true})
 assert.deepEqual(approvePlan(b,db,'run it in parallel')?.ids,[])
 const result=approvePlan(b,db,'implement the plan')
 assert.equal(result?.parallel,false)
 assert.deepEqual(result?.ids,ids.slice(0,2))
 assert.deepEqual(b.auto,[b.tasks[0].id])
 b.budget=100
 propose(b,db,'next',[{title:'New task'}])
 b.used=100
 assert.match(approvePlan(b,db,'run it')?.reply,/token limit/)
})
