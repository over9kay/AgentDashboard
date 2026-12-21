import assert from 'node:assert/strict'
import test, {type TestContext} from 'node:test'
import {setImmediate} from 'node:timers/promises'
import {controller} from './control.ts'
import {blockedBy, createPlan, migrate, project, scopeOverlap} from './core.ts'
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
  const store = {db, choices:[{name:db.model, levels:['low','medium']}],
    flush() {}, log(_b:any, title:string, text:string) { b.events.push({title,text}) }}
  const c = controller(store, (options: RuntimeOptions) => {
    const job = launch(options)
    jobs.push(job)
    return job
  })
  t.after(() => c.shutdown())
  const send = async (op: string, fields: object = {}) => c.handle({board:b.name, op, ...fields}) as Promise<any>
  const add = async (title: string, fields: object = {}) => (await send('add',{title, profile:'Researcher', ...fields})).id
  return {c, b, db, jobs, send, add}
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
