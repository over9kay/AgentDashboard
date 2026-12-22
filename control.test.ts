import assert from 'node:assert/strict'
import test, {type TestContext} from 'node:test'
import {setImmediate} from 'node:timers/promises'
import {controller} from './control.ts'
import {blockedBy, createPlan, migrate, project, scopeOverlap} from './core.ts'
import {teamFor} from './team-presets.ts'
import type {RuntimeOptions, RuntimeResult} from './runtime.ts'

// Only reader and coordinator runs are launched in these tests. No project,
// repository, persistent store or subprocess is needed.
function fixture(t: TestContext) {
  const b: any = project('fixture', process.cwd())
  const db = migrate({boards:[b]}, process.cwd())
  db.boards[0] = b
  function launch(options: RuntimeOptions) {
    assert.equal(options.write, false)
    const task = Promise.withResolvers<RuntimeResult>()
    const guidance: string[] = []
    const approvals: [string,boolean][] = []
    return {
      options, guidance, approvals, result:task.promise,
      emit:options.onEvent,
      complete(text = 'ok', tokens = 0) {
        task.resolve({text,tokens,backend:options.backend === 'cli' ? 'cli' : 'app-server'})
      },
      fail(reason: string) { task.reject(Error(reason)) },
      stop() { task.reject(Error('Stopped')) },
      async steer(text: string) { guidance.push(text) },
      async approve(id: string, allow: boolean) {
        approvals.push([id,allow])
        options.onEvent({type:'resolved', text:'closed', data:{id}})
      }
    }
  }
  const jobs: ReturnType<typeof launch>[] = []
  const counter = {flushes:0}
  const claude = ['low','medium','high','xhigh','max']
  const store = {db, choices:[{name:db.model, levels:['low','medium','high','xhigh','max','ultra']},
    {name:'claude-sonnet',levels:claude},{name:'claude-opus',levels:claude},{name:'claude-fable',levels:claude},
    {name:'gpt-6.3-sol',levels:['low']}],
    flush() { counter.flushes++ }, log(_b:any, title:string, text:string) { b.events.push({title,text}) }}
  const c = controller(store, (options: RuntimeOptions) => {
    const job = launch(options)
    jobs.push(job)
    return job
  })
  t.after(() => c.shutdown())
  const send = async (op: string, fields: object = {}) => c.handle({board:b.name, op, ...fields}) as Promise<any>
  const add = async (title: string, fields: object = {}) => (await send('add',{title, profile:'Researcher', ...fields})).id
  return {c, b, db, jobs, send, add, counter, choices:store.choices}
}

test('dependency and parent edits are atomic, incomplete prerequisites and overlaps block work', async t => {
  const {b, db, send, add} = fixture(t)
  const a = await add('first')
  const bId = await add('second', {depends:[a,a], parent:a})
  assert.deepEqual(b.tasks[1].depends, [a])
  await assert.rejects(send('edit',{id:a,title:'changed',depends:[bId]}), /Circular/)
  await assert.rejects(send('edit',{id:a,parent:bId}), /Circular/)
  await assert.rejects(send('edit',{id:a,depends:['missing']}), /Unknown task/)
  assert.equal(b.tasks[0].title, 'first')
  await assert.rejects(send('remove',{id:a}), /references/)
  await assert.rejects(send('deploy',{id:bId,profile:'Researcher'}), /Waiting for first/)
  assert(scopeOverlap('src/UI/**, tests', 'src\\ui\\panel.ts'))
  assert(!scopeOverlap('src/ui', 'src/ui2'))
  b.runs.push({task:a,role:'Builder',scope:'src/ui',status:'Awaiting approval'})
  assert.match(blockedBy(db,b,{id:bId,profile:'Developer',depends:[],scope:'src/ui/app.ts'}), /overlap/)
  await assert.rejects(send('edit',{id:a,title:'blocked'}), /pending merge/)
})

test('queue honors priority, sequential mode, pause, dependencies and active edit protection', async t => {
  const {c, b, jobs, send, add} = fixture(t)
  const a = await add('prerequisite')
  await add('dependent',{priority:10,depends:[a]})
  const top = await add('priority',{priority:5})
  await send('queue',{parallel:false})
  assert.equal(c.active.size, 1)
  assert.equal(b.runs[0].task, top)
  for (const op of ['edit','reset','done','assign','remove']) {
    await assert.rejects(send(op,{id:top,title:'changed'}), /Finish assigned runs/)
  }
  await send('pause')
  jobs[0].complete()
  await setImmediate()
  assert.equal(c.active.size, 0)
  assert.equal(jobs.length, 1)
  await send('resumeQueue')
  assert.equal(b.runs[0].task, a)
  jobs[1].complete('source evidence')
  await setImmediate()
  assert.equal(jobs.length, 3)
  assert.match(jobs[2].options.prompt, /source evidence/)
  jobs[2].complete()
  await setImmediate()
  assert(b.tasks.every(task => task.status === 'Succeeded'))
})

test('parallel scheduling respects both limits and handles steer, approval and stop', async t => {
  const {b, db, c, jobs, send, add} = fixture(t)
  db.slots = 2
  b.slots = 3
  for (const title of ['a','b','c','d']) await add(title)
  await send('queue',{parallel:true})
  assert.equal(jobs.length, 2)
  const run = b.runs.at(-1), id = run.id
  jobs[0].emit({type:'approval', text:'action', data:{id:'ticket', expiresAt:Date.now()+1000}})
  await send('permit',{id,key:'ticket',allow:true})
  assert.deepEqual(jobs[0].approvals, [['ticket',true]])
  assert.deepEqual(run.approvals, [])
  await assert.rejects(send('permit',{id,key:'ticket',allow:true}), /expired/)
  await send('steer',{id,text:'inspect changes'})
  assert.deepEqual(jobs[0].guidance, ['inspect changes'])
  db.slots = 4
  c.monitor()
  assert.equal(c.active.size, 3)
  await send('stop',{id})
  await setImmediate()
  assert.equal(run.status, 'Stopped')
  assert.equal(c.active.size, 3)
  assert.equal(jobs.length, 4)
})

test('a transient failure retries on the existing CLI thread with a bounded delay and attempt limit', async t => {
  const {b, db, c, jobs, send, add} = fixture(t)
  db.backend = 'cli'
  b.retries = 1
  await add('retry')
  await send('queue')
  jobs[0].emit({type:'thread',text:'session'})
  jobs[0].emit({type:'usage',text:'12 tokens',data:{tokens:12}})
  jobs[0].fail('temporary connection failure')
  await setImmediate()
  assert.equal(b.tasks[0].status,'Retrying')
  assert(b.tasks[0].retryAt > Date.now())
  c.monitor()
  assert.equal(jobs.length, 1)
  b.tasks[0].retryAt = Date.now()-1
  c.monitor()
  assert.equal(jobs.length, 2)
  assert.equal(jobs[1].options.threadId, 'session')
  assert.equal(jobs[1].options.backend, 'cli')
  assert.equal(jobs[1].options.previousTokens, 12)
  assert.match(jobs[1].options.prompt, /temporary connection failure/)
  jobs[1].fail('network failure')
  await setImmediate()
  assert.equal(b.tasks[0].attempts, 2)
  assert.equal(b.tasks[0].status,'Failed')
  assert.equal(b.runs.length,1)
  assert.equal(c.active.size, 0)
})

test('usage updates and result totals are counted once and pause the queue at budget', async t => {
  const {b, jobs, send, add} = fixture(t)
  b.budget = 20
  await add('first')
  await add('second')
  await send('queue')
  for (const tokens of [15,15,12,20]) jobs[0].emit({type:'usage', text:'usage',data:{tokens}})
  assert.equal(b.used, 20)
  assert.equal(b.paused,true)
  jobs[0].complete('ok',20)
  await setImmediate()
  assert.equal(b.runs[0].tokens,20)
  assert.equal(b.used,20)
  await assert.rejects(send('resumeQueue'), /limit/)
  assert.equal(jobs.length,1)
  await send('resetBudget')
  await send('resumeQueue')
  assert.equal(jobs.length,2)
})

test('coordinator creates a supervised dependency graph and resumes its own thread', async t => {
  const {b, c, jobs, send} = fixture(t)
  await send('chat',{text:'plan',auto:true})
  await assert.rejects(send('chat',{text:'again'}), /already active/)
  jobs[0].emit({type:'thread',text:'planning'})
  jobs[0].complete(JSON.stringify({reply:'queued',steps:[
    {title:'inspect',profile:'Researcher'}, {title:'report',profile:'Reviewer',depends:[1]}
  ]}), 8)
  await setImmediate()
  assert.deepEqual(b.supervised,b.tasks.map(task => task.id))
  assert.deepEqual(b.tasks[1].depends,[b.tasks[0].id])
  assert.equal(jobs.length,2)
  jobs[1].complete()
  await setImmediate()
  jobs[2].complete('evidence\nBLOCKED')
  await setImmediate()
  c.monitor()
  assert.match(b.chat.at(-1).text,/report.*Blocked/)
  const count = b.chat.length
  c.monitor()
  assert.equal(b.chat.length,count)
  await send('done',{id:b.tasks[1].id})
  c.monitor()
  assert.match(b.chat.at(-1).text,/All 2 assigned steps completed/)
  assert.deepEqual(b.supervised,[])
  await send('chat',{text:'status'})
  assert.equal(jobs.at(-1).options.threadId,'planning')
  assert.equal(jobs.at(-1).options.previousTokens,8)
  jobs.at(-1).complete(JSON.stringify({reply:'complete', steps:[]}))
  await setImmediate()
  await send('fresh')
  assert.deepEqual(b.chat,[])
  assert.equal(b.coordinatorThread,null)
})

test('supervision reports completion once in the archived task session', async t => {
  const {b, c, add} = fixture(t)
  b.sessionId = 'saved'
  const id = await add('inspect')
  b.supervised = [id]
  const original = {who:'User', text:'inspect', time:1}
  b.sessions = [{id:b.sessionId, chat:[original]}]
  b.sessionId = 'current'
  b.chat = [{who:'User', text:'new request', time:2}]
  const current = structuredClone(b.chat)
  b.tasks[0].status = 'Succeeded'

  c.monitor()
  const archived = structuredClone(b.sessions[0].chat)
  assert.equal(archived.length,2)
  assert.deepEqual(archived[0],original)
  assert.equal(archived[1].who,'Coordinator')
  assert.equal(archived[1].text,'All 1 assigned steps completed.')
  assert.deepEqual(b.chat,current)
  assert.deepEqual(b.supervised,[])

  c.monitor()
  assert.deepEqual(b.sessions[0].chat,archived)
  assert.deepEqual(b.chat,current)
  assert.deepEqual(b.supervised,[])
})

test('completed coordinator batches persist an empty supervision list', t => {
  const b:any=project('idle',process.cwd())
  const db=migrate({boards:[b]},process.cwd())
  const board=db.boards[0]
  board.tasks=[{id:'one',title:'race',status:'Succeeded'}]
  board.supervised=['one']
  let saved:any
  const flush=()=>{ saved=structuredClone(board) }
  const c=controller({db,log:flush,flush})
  t.after(()=>c.shutdown())
  c.monitor()
  assert.deepEqual(saved.supervised,[])
  assert.equal(saved.lastSummary,'')
  assert.match(saved.chat.at(-1).text,/assigned steps completed/)
  c.monitor()
  assert.equal(board.chat.length,1)
})

test('a malformed coordinator plan adds no tasks, even if its first step was valid', t => {
  const {b,db} = fixture(t)
  const invalid = JSON.stringify({reply:'bad',steps:[{title:'valid'},{title:'invalid',depends:[3]}]})
  assert.throws(() => createPlan(db,b,invalid), /earlier step/)
  assert.deepEqual(b.tasks,[])
})

test('restart interrupts active runs, clears approvals and retains the paused queue', async t => {
  const {db, b, jobs, send, add} = fixture(t)
  await add('running')
  const waiting = await add('waiting')
  await send('queue')
  jobs[0].emit({type:'approval',text:'action',data:{id:'request'}})
  const [restored] = migrate(structuredClone(db),process.cwd()).boards
  assert.equal(restored.paused,true)
  assert.equal(restored.runs[0].status,'Interrupted')
  assert.equal(restored.runs[0].live,false)
  assert.deepEqual(restored.runs[0].approvals,[])
  assert.equal(restored.tasks[0].status,'Interrupted')
  assert.equal(restored.tasks[1].status,'Planned')
  assert.deepEqual(restored.auto,[waiting])
  assert.equal(b.runs[0].live,true)
})

test('runtime and stalled activity limits each stop a live worker', async t => {
  const {b, c, send, add} = fixture(t)
  await add('timeout')
  await add('stalled')
  await send('queue',{parallel:true})
  b.runs[0].time -= 60_000 * (b.minutes + 1)
  b.runs[1].last -= 60_000 * (b.stall + 1)
  c.monitor()
  await setImmediate()
  assert.equal(c.active.size,0)
  assert.match(b.runs[0].result,/Runtime limit/)
  assert.match(b.runs[1].result,/stall limit/)
})

const astra = {model:'gpt-6.3-astra',effort:'low'}
const sonnet = {model:'claude-sonnet',effort:'medium'}
const opus = {model:'claude-opus',effort:'high'}
const route = (value:any) => ({model:value.model,effort:value.effort})
const proposal = (...steps:object[]) => JSON.stringify({reply:'Ready',steps})

test('chat approval launches only the displayed proposal in parallel and preserves its prerequisites', async t => {
  const {b,c,jobs,send,add} = fixture(t)
  b.parallel=false
  await add('Unrelated high priority work',{priority:10})
  const {id} = await send('chat',{text:'Plan two investigations and a summary',auto:false})
  jobs[0].complete(proposal(
    {title:'Design',profile:'Researcher'}, {title:'Gameplay',profile:'Architect'},
    {title:'Summary',profile:'Reviewer',depends:[1,2]}
  ))
  await setImmediate()
  const [unrelated,a,other,summary]=b.tasks
  assert.deepEqual(b.chat.at(-1).planIds,[a.id,other.id,summary.id])
  assert.equal(c.active.size,0)
  await send('chat',{text:'/plan stale\ngo ahead and implement the plan'})
  assert.equal(c.active.size,0)
  assert.equal(jobs.length,1)
  const approve={text:'/plan '+id+'\ngo ahead and implement the plan'}
  await send('chat',approve)
  assert.equal(b.chat.at(-2).text,'go ahead and implement the plan')
  assert.equal(b.parallel,true)
  assert.equal(c.active.size,2)
  assert.deepEqual(b.auto,[summary.id])
  assert.deepEqual(b.supervised,[a.id,other.id,summary.id])
  assert.deepEqual(b.tasks.map(n=>n.status),['Planned','Running','Running','Planned'])
  await send('chat',approve)
  assert.equal(jobs.length,3,'repeating approval must not create another plan or assignment')
  jobs[1].complete()
  await setImmediate()
  assert.equal(summary.status,'Planned')
  jobs[2].complete()
  await setImmediate()
  assert.equal(summary.status,'Running')
  jobs[3].complete()
  await setImmediate()
  c.monitor()
  assert.equal(c.active.size,0)
  assert.equal(unrelated.status,'Planned')
  assert.equal(jobs.length,4)
  assert.match(b.chat.at(-1).text,/All 3 assigned steps completed/)
})

test('status and coordinator-routed guidance stay available when all worker slots are occupied', async t => {
  const {b,db,c,jobs,send,add} = fixture(t)
  db.slots=b.slots=1
  const task=await add('Inspect controls')
  await add('Second assignment')
  await send('queue',{parallel:true})
  const run=b.runs[0].id
  await send('chat',{text:'How is it coming along?'})
  assert.equal(c.active.size,2)
  assert.equal(jobs[1].options.coordinator,true)
  assert.equal(jobs[1].options.write,false)
  assert.ok(jobs[1].options.prompt.includes(run))
  jobs[1].complete(JSON.stringify({reply:'Inspecting controls',steps:[]}))
  await setImmediate()
  assert.equal(b.chat.at(-1).text,'Inspecting controls')
  assert.deepEqual(jobs[0].guidance,[])
  const text='Tell the researcher to check X'
  await send('chat',{text})
  jobs[2].complete(JSON.stringify({reply:'Routing',steps:[],guidance:[{run},{run}]}))
  await setImmediate()
  assert.deepEqual(jobs[0].guidance,[text])
  const receipts=b.chat.at(-1).receipts
  assert.deepEqual(receipts.map(r=>[r.run,r.task,r.status]),[[run,task,'sent']])
  assert.equal(c.active.size,1)
  assert.equal(b.tasks[1].status,'Planned')
  assert.equal(jobs.length,3)
  jobs[0].complete()
  await setImmediate()
  assert.equal(b.tasks[1].status,'Running')
  assert.equal(jobs.length,4)
})

test('a coordinator response cannot turn a status question into steering or mix guidance with new tasks', async t => {
  const {b,jobs,send,add}=fixture(t)
  const task=await add('Inspect')
  const {id:run}=await send('deploy',{id:task,profile:'Researcher'})
  for(const [text,steps] of [
    ['What is the status?',[]],
    ['Can you tell me what the agents are doing?',[]],
    ['Tell the researcher to check X',[{title:'Unexpected task',profile:'Researcher'}]]
  ] as const){
    await send('chat',{text,auto:true})
    jobs.at(-1).complete(JSON.stringify({reply:'Sent',steps,guidance:[{run}]}))
    await setImmediate()
    assert.equal(b.runs[0].status,'Failed')
    assert.notEqual(b.chat.at(-1).text,'Sent')
    assert.deepEqual(jobs[0].guidance,[])
    assert.equal(b.tasks.length,1)
    assert.deepEqual(b.auto,[])
  }
})

for(const backend of ['claude','cli']){
  test('direct '+backend+' guidance runs in a follow-up on the same assignment before completion', async t => {
    const {b,db,c,jobs,send,add}=fixture(t)
    if(backend==='claude')await send('workerModel',{profile:'Researcher',...opus})
    else db.backend='cli'
    const task=await add('Inspect controls')
    const {id}=await send('deploy',{id:task,profile:'Researcher'})
    jobs[0].emit({type:'backend',text:backend})
    await send('chat',{text:'/guide '+id+'@2\nOld instruction'})
    assert.equal(b.chat.at(-1).receipts[0].status,'failed')
    const text='Also check keyboard navigation.'
    await send('chat',{text:'/guide '+id+'@1\n'+text})
    assert.equal(b.chat.at(-2).text,text)
    const [receipt]=b.chat.at(-1).receipts
    assert.equal(receipt.status,'queued')
    assert.equal(jobs.length,1)
    assert.deepEqual(jobs[0].guidance,[])
    jobs[0].complete('Initial findings')
    await setImmediate()
    assert.equal(jobs.length,2)
    assert.equal(jobs[1].options.model,jobs[0].options.model)
    assert.equal(jobs[1].options.cwd,jobs[0].options.cwd)
    assert.ok(jobs[1].options.prompt.includes(text))
    assert.match(jobs[1].options.prompt,/Initial findings/)
    assert.doesNotMatch(jobs[1].options.prompt,/Old instruction|\/guide /)
    assert.equal(receipt.status,'sent')
    assert.equal(b.tasks[0].status,'Running')
    assert.ok(c.active.has(id))
    jobs[1].complete('Keyboard navigation checked')
    await setImmediate()
    assert.equal(b.tasks.length,1)
    assert.equal(b.tasks[0].status,'Succeeded')
    assert.equal(b.runs.length,1)
    assert.equal(b.runs[0].attempt,1)
    assert.equal(b.runs[0].result,'Keyboard navigation checked')
  })
}

test('stopping an assignment marks undelivered chat guidance as failed without restarting it', async t => {
  const {b,jobs,send,add}=fixture(t)
  const task=await add('Inspect')
  const {id}=await send('deploy',{id:task,profile:'Researcher'})
  jobs[0].emit({type:'backend',text:'cli'})
  await send('chat',{text:'/guide '+id+'@1\nCheck the layout.'})
  const [receipt]=b.chat.at(-1).receipts
  assert.equal(receipt.status,'queued')
  await send('stop',{id})
  await setImmediate()
  assert.equal(receipt.status,'failed')
  assert.equal(jobs.length,1)
  assert.equal(b.tasks[0].status,'Stopped')
})

test('migration seeds the coordinator once from its pinned profile or legacy worker defaults', () => {
  const root = process.cwd()
  const legacy = migrate({...astra,effort:'medium'},root)
  assert.deepEqual(legacy.coordinator,{...astra,effort:'medium',mixed:false})
  const coordinator = legacy.profiles.find(p=>p.role==='Coordinator')!
  Object.assign(coordinator,sonnet)
  const pinned = migrate({profiles:legacy.profiles,...astra},root)
  assert.deepEqual(pinned.coordinator,{...sonnet,mixed:false})
  const restored = migrate({...pinned,coordinator:{...opus,mixed:true}},root)
  assert.deepEqual(restored.coordinator,{...opus,mixed:true})
  assert.deepEqual(route(restored.profiles.find(p=>p.role==='Coordinator')),opus)
  assert.deepEqual(route(restored),astra)
  assert.equal(migrate({...restored,coordinator:{...opus,mixed:'true'}},root).coordinator.mixed,false)
})

const globals = (db:any) => structuredClone({model:db.model,effort:db.effort,coordinator:db.coordinator,profiles:db.profiles,presets:db.presets})

test('worker defaults, coordinator and profile saves update only this project team and its thread', async t => {
  const {db,b,jobs,send} = fixture(t)
  const other:any = project('other',process.cwd())
  db.boards.push(other)
  const mine = teamFor(db,b), theirs = teamFor(db,other)
  const before = globals(db), untouched = structuredClone(theirs)
  b.coordinatorThread='first'
  other.coordinatorThread='second'
  await send('workerModel',{profile:'',...opus})
  assert.deepEqual(route(mine),opus)
  assert.deepEqual(mine.coordinator,{...astra,mixed:false})
  // Any change to the effective team ends only this project's coordinator thread.
  assert.deepEqual([b.coordinatorThread,other.coordinatorThread],[null,'second'])
  b.coordinatorThread='first'
  await send('workerModel',{profile:'',...opus})
  assert.equal(b.coordinatorThread,'first','an unchanged team keeps its thread')
  await send('coordinator',{...sonnet,mixed:true})
  assert.deepEqual([b.coordinatorThread,other.coordinatorThread],[null,'second'])
  await send('profile',{name:'Coordinator',prompt:'Updated prompt',scope:'',minutes:0,...astra})
  const profile=mine.profiles.find(p=>p.role==='Coordinator')!
  assert.equal(profile.prompt,'Updated prompt')
  assert.deepEqual(route(profile),sonnet)
  assert.deepEqual(mine.coordinator,{...sonnet,mixed:true})
  await send('profile',{name:'Docs',role:'Researcher',prompt:'Write docs',scope:'',minutes:0})
  assert.ok(mine.profiles.some(p=>p.name==='Docs'))
  await send('settings',astra)
  assert.deepEqual(route(mine),astra)
  assert.deepEqual(theirs,untouched)
  assert.deepEqual(globals(db),before,'global settings are never changed by project configuration')
  b.coordinatorThread='old-codex-session'
  await send('chat',{text:'plan'})
  assert.deepEqual(route(jobs[0].options),sonnet)
  assert.equal(jobs[0].options.threadId,undefined)
  assert.match(jobs[0].options.prompt,/Updated prompt/)
  assert.match(jobs[0].options.prompt,/Docs \(Researcher\)/)
  // Switching during coordinator work is allowed. The running plan keeps its snapshot.
  await send('coordinator',{...astra,mixed:false})
  jobs[0].complete(proposal())
  await setImmediate()
  assert.deepEqual(mine.coordinator,{...astra,mixed:false})
})

test('unsupported model pairs, partial resets and unauthorized profile targets fail closed', async t => {
  const {db,b,jobs,send,add} = fixture(t)
  const team = teamFor(db,b)
  const before = structuredClone(team), saved = globals(db)
  for(const pair of [{...sonnet,model:'unknown'},{...opus,effort:'unsupported'},{model:'',effort:'high'},{model:opus.model,effort:''}]){
    await assert.rejects(send('coordinator',{...pair,mixed:true}),/Unsupported/)
    for(const profile of ['', 'Researcher'])await assert.rejects(send('workerModel',{profile,...pair}),/Unsupported/)
  }
  await assert.rejects(send('workerModel',{profile:'',model:'',effort:''}),/Unsupported/)
  for(const profile of ['Coordinator','missing'])await assert.rejects(send('workerModel',{profile,...opus}),/worker profile/)
  await assert.rejects(send('coordinator',{...sonnet,mixed:'yes'}),/mixed/)
  assert.deepEqual(team,before)
  assert.equal(b.team,team)
  assert.deepEqual(globals(db),saved)
  assert.deepEqual(route(team),astra)
  assert.deepEqual(team.coordinator,{...astra,mixed:false})
  const id=await add('stale route')
  Object.assign(b.tasks[0],{...sonnet,effort:'unsupported'})
  await assert.rejects(send('deploy',{id,profile:'Researcher'}),/Unsupported/)
  assert.equal(jobs.length,0)
  assert.equal(b.runs.length,0)
})

test('mixed plans route new steps independently and pinned workers win at planning and launch', async t => {
  const {db,b,jobs,send,add} = fixture(t)
  await add('preexisting')
  await send('coordinator',{...astra,mixed:true})
  await send('workerModel',{profile:'Architect',...opus})
  await send('chat',{text:'plan only'})
  assert.match(jobs[0].options.prompt,/Mixed routing is enabled/)
  jobs[0].complete(proposal(
    {title:'inspect',profile:'Researcher',...sonnet},
    {title:'design',profile:'Architect',...sonnet},
    {title:'audit',profile:'Researcher',...opus},
    {title:'standard',profile:'Researcher'}
  ))
  await setImmediate()
  assert.equal(b.tasks.length,5)
  const [existing,inspect,design,audit,standard]=b.tasks
  assert.deepEqual(route(inspect),sonnet)
  assert.deepEqual(route(audit),opus)
  for(const task of [existing,design,standard])assert.ok(!task.model&&!task.effort)
  async function deploy(task:any,expected:typeof astra){
    await send('deploy',{id:task.id,profile:task.profile})
    const job=jobs.at(-1)!
    assert.deepEqual(route(job.options),expected)
    job.complete()
    await setImmediate()
  }
  await deploy(inspect,sonnet)
  await deploy(design,opus)
  await send('workerModel',{profile:'Researcher',...sonnet})
  await deploy(audit,sonnet)
  await send('workerModel',{profile:'Researcher',model:'',effort:''})
  assert.deepEqual(route(teamFor(db,b).profiles.find(p=>p.name==='Researcher')),{model:'',effort:''})
  await deploy(standard,astra)
})

test('disabled mixed routing ignores suggestions, enabled routing rejects invalid plans atomically', async t => {
  const {db,b,send,choices} = fixture(t)
  const step={title:'read',profile:'Researcher',...sonnet}
  const {added}=createPlan(db,b,proposal(step),choices)
  assert.ok(!added[0].model&&!added[0].effort)
  await send('coordinator',{...astra,mixed:true})
  for(const invalid of [{model:'missing'},{model:'gpt-6.3-sol',effort:'low'},{effort:'invalid'},{effort:undefined},{model:undefined}]){
    assert.throws(()=>createPlan(db,b,proposal(step,{...step,...invalid}),choices),/Unsupported model or effort/)
    assert.deepEqual(b.tasks,added)
  }
  const task=createPlan(db,b,proposal(step),choices).added[0]
  await send('assign',{id:task.id,profile:'Architect'})
  assert.ok(!task.model&&!task.effort)
})

const fable = {model:'claude-fable',effort:'xhigh'}

test('each project dispatches with its own team and new projects start from Default', async t => {
  const {c,db,b,jobs,send,add} = fixture(t)
  const other:any = project('other',process.cwd())
  db.boards.push(other)
  await send('preset',{action:'apply',presetId:'ui-design'})
  const mine = teamFor(db,b)
  assert.equal(mine.name,'UI & design')
  const id = await add('inspect')
  const remoteId = (await c.handle({board:'other',op:'add',title:'inspect',profile:'Researcher'}) as any).id
  await send('deploy',{id,profile:'Researcher'})
  await c.handle({board:'other',op:'deploy',id:remoteId,profile:'Researcher'})
  assert.deepEqual(route(jobs[0].options),opus)
  assert.match(jobs[0].options.prompt,/UI & design focus/)
  assert.deepEqual(route(jobs[1].options),astra)
  assert.doesNotMatch(jobs[1].options.prompt,/UI & design focus/)
  assert.deepEqual(teamFor(db,other),db.presets[0])
  assert.notEqual(teamFor(db,other),db.presets[0])
  assert.notEqual(teamFor(db,other).profiles,mine.profiles)
})

test('a running job, its retry and its runtime limit keep the original team after a switch', async t => {
  const {c,db,b,jobs,send,add} = fixture(t)
  db.backend = 'cli'
  b.retries = 1
  Object.assign(teamFor(db,b).profiles.find(p=>p.name==='Researcher'),{prompt:'Original researcher focus',minutes:5})
  await add('inspect')
  await send('queue')
  assert.deepEqual(route(jobs[0].options),astra)
  assert.match(jobs[0].options.prompt,/Original researcher focus/)
  // Switch the project to another team while the job is running, then edit the new team's Researcher.
  await send('preset',{action:'apply',presetId:'ui-design'})
  await send('profile',{name:'Researcher',role:'Researcher',prompt:'Swapped focus',scope:'',model:'',effort:'',minutes:600})
  const swapped = teamFor(db,b)
  assert.equal(swapped.name,'UI & design')
  assert.deepEqual(route(swapped),opus)
  assert.equal(swapped.profiles.find(p=>p.name==='Researcher').minutes,600)
  jobs[0].emit({type:'thread',text:'session'})
  jobs[0].fail('temporary connection failure')
  await setImmediate()
  assert.equal(b.tasks[0].status,'Retrying')
  b.tasks[0].retryAt = Date.now()-1
  c.monitor()
  assert.equal(jobs.length,2)
  assert.deepEqual(route(jobs[1].options),astra)
  assert.equal(jobs[1].options.threadId,'session')
  assert.match(jobs[1].options.prompt,/Original researcher focus/)
  assert.doesNotMatch(jobs[1].options.prompt,/Swapped focus/)
  // The original five minute limit applies, not the new team's 600 minutes.
  b.runs[0].time -= 60_000 * 6
  c.monitor()
  await setImmediate()
  assert.match(b.runs[0].result,/Runtime limit/)
  const next = await add('fresh')
  await send('deploy',{id:next,profile:'Researcher'})
  assert.deepEqual(route(jobs.at(-1)!.options),opus)
  assert.match(jobs.at(-1)!.options.prompt,/Swapped focus/)
  assert.doesNotMatch(jobs.at(-1)!.options.prompt,/Original researcher focus/)
})

test('a running coordinator plans with its original team, Fable routes in Mixed and threads never cross teams', async t => {
  const {db,b,jobs,send} = fixture(t)
  await send('coordinator',{...astra,mixed:true})
  await send('chat',{text:'plan'})
  assert.match(jobs[0].options.prompt,/Mixed routing is enabled/)
  assert.match(jobs[0].options.prompt,/"claude-fable","levels":\["low","medium","high","xhigh","max"\]/)
  jobs[0].emit({type:'thread',text:'mixed-thread'})
  await send('preset',{action:'reset'})
  assert.equal(teamFor(db,b).coordinator.mixed,false)
  jobs[0].complete(proposal({title:'draft',profile:'Researcher',...fable}))
  await setImmediate()
  assert.deepEqual(route(b.tasks[0]),fable,'the plan follows the Mixed team it started with')
  assert.equal(b.coordinatorThread,'mixed-thread')
  await send('chat',{text:'next'})
  assert.equal(jobs[1].options.threadId,undefined,'a thread from another team is never resumed')
  assert.doesNotMatch(jobs[1].options.prompt,/Mixed routing is enabled/)
  jobs[1].emit({type:'thread',text:'default-thread'})
  jobs[1].complete(proposal())
  await setImmediate()
  await send('chat',{text:'again'})
  assert.equal(jobs[2].options.threadId,'default-thread')
  jobs[2].complete(proposal())
  await setImmediate()
  await send('deploy',{id:b.tasks[0].id,profile:'Researcher'})
  const worker = jobs.at(-1)!.options
  assert.deepEqual(route(worker),fable)
  assert.equal(worker.write,false)
  assert.equal(worker.coordinator,false)
  assert.match(worker.prompt,/Use only permitted project file tools/)
})

test('Mixed plans reject unadvertised Fable efforts atomically and pinned workers still win', async t => {
  const {db,b,send,choices} = fixture(t)
  await send('coordinator',{...astra,mixed:true})
  for(const effort of ['low','medium','high','xhigh','max']){
    const {added}=createPlan(db,b,proposal({title:'fable '+effort,profile:'Researcher',model:'claude-fable',effort}),choices)
    assert.deepEqual(route(added[0]),{model:'claude-fable',effort})
  }
  const count=b.tasks.length
  assert.throws(()=>createPlan(db,b,proposal({title:'bad',profile:'Researcher',model:'claude-fable',effort:'ultra'}),choices),/Unsupported model or effort/)
  assert.equal(b.tasks.length,count)
  await send('workerModel',{profile:'Researcher',...opus})
  const {added}=createPlan(db,b,proposal({title:'pinned',profile:'Researcher',...fable}),choices)
  assert.ok(!added[0].model&&!added[0].effort)
})

test('team presets are owner-only, flushed when they succeed and persist through reload', async t => {
  const {c,db,b,send,counter} = fixture(t)
  await assert.rejects(c.handle({board:b.name,op:'preset',action:'reset'},true),/This PC/)
  const flushed = counter.flushes
  const {preset} = await send('preset',{action:'save',name:'Mine'})
  assert.equal(counter.flushes,flushed+1)
  assert.equal(db.presets.at(-1).id,preset.id)
  await assert.rejects(send('preset',{action:'delete',presetId:'default'}),/Built-in/)
  await assert.rejects(send('preset',{action:'explode'}),/Unsupported team action/)
  assert.equal(counter.flushes,flushed+1,'rejected actions are not flushed')
  await send('preset',{action:'rename',presetId:preset.id,name:'Ours'})
  assert.equal(db.presets.at(-1).name,'Ours')
  await send('preset',{action:'apply',presetId:'maximum-quality'})
  const team = teamFor(db,b)
  assert.deepEqual(team.coordinator,{model:'claude-fable',effort:'max',mixed:true})
  assert.ok(team.profiles.filter(p=>p.role==='Builder').every(p=>!p.model&&!p.effort))
  await send('preset',{action:'delete',presetId:preset.id})
  assert.equal(counter.flushes,flushed+4)
  const reloaded = migrate(JSON.parse(JSON.stringify(db)),process.cwd())
  assert.deepEqual(reloaded.presets,db.presets)
  assert.deepEqual(reloaded.boards[0].team,team)
  assert.notEqual(reloaded.boards[0].team.profiles,reloaded.presets[8].profiles)
})
