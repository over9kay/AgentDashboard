import test from 'node:test'
import assert from 'node:assert/strict'
import {
  ACTIVE_MS,BUCKETS,BUCKET_MS,FEED_LIMIT,MAX_EVENTS,WINDOW_MS,
  activityIndex,buildActivityIndex,liveClock,scrub,summarizeActivity,
} from './node-activity.ts'

// A fixed instant aligned to a bucket edge. No test reads the real clock.
const T=1_800_000_000_000
const newestFirst=(events:any[])=>[...events].sort((a,b)=>(b?.time||0)-(a?.time||0))
const board=(events:any[],runs:any[]=[])=>({events:newestFirst(events),runs})
const at=(b:any,task:any,status=task.status,clock=T)=>summarizeActivity(buildActivityIndex(b,T),task,status,clock)
const phase=(time:number,extra:any={})=>({time,type:'phase',msg:'Implementing',...extra})

test('clock is quantized to shared bucket edges',()=>{
  assert.equal(WINDOW_MS,60000)
  assert.equal(BUCKETS*BUCKET_MS,WINDOW_MS)
  assert.equal(liveClock(T),T)
  assert.equal(liveClock(T+1),T+BUCKET_MS)
  assert.equal(liveClock(T+BUCKET_MS-1),T+BUCKET_MS)
})

test('events are associated by task id or by the run that belongs to the task',()=>{
  const b=board([
    phase(T-1000,{run:'r1'}),
    phase(T-2000,{task:'a'}),
    phase(T-3000,{run:'r2'}),
    phase(T-4000),
    phase(T-5000,{run:'ghost'}),
    {time:T-6000,type:'usage',run:'r1',msg:'tokens'},
    {time:T-7000,type:'thread',run:'r1',msg:'id'},
  ],[{id:'r1',task:'a',live:true,main:true,phase:'Implementing'},{id:'r2',task:'b',status:'Succeeded'}])
  const index=buildActivityIndex(b,T)
  assert.deepEqual(index.tracks.get('a').times,[T-2000,T-1000])
  assert.deepEqual(index.tracks.get('b').times,[T-3000])
  assert.equal(index.tracks.has('ghost'),false)
  const a=summarizeActivity(index,{id:'a',status:'Running'},'Running',T)
  assert.equal(a.count,2)
  assert.equal(a.state,'active')
  assert.equal(a.label,'Implementing')
  assert.equal(a.rate,'2/min')
  assert.equal(summarizeActivity(index,{id:'c',status:'Planned'},'Planned',T).count,0)
})

test('the window is (end - 60 s, end] with stable three-second buckets',()=>{
  const task={id:'t',status:'Running'}
  const b=board([phase(T-60000,{task:'t'}),phase(T-59999,{task:'t'}),phase(T-57000,{task:'t'}),
    phase(T-56999,{task:'t'}),phase(T,{task:'t'})])
  const a=at(b,task)
  assert.equal(a.end,T)
  assert.equal(a.count,4)
  assert.equal(a.buckets.length,BUCKETS)
  assert.equal(a.buckets[0],2)
  assert.equal(a.buckets[1],1)
  assert.equal(a.buckets[19],1)
  assert.equal(a.buckets.reduce((n,v)=>n+v,0),4)
  // One millisecond later the clock moves to the next edge and the window shifts by one bucket.
  const later=at(b,task,'Running',T+1)
  assert.equal(later.end,T+BUCKET_MS)
  assert.equal(later.count,2)
  assert.equal(later.buckets[0],1)
  assert.equal(later.buckets[18],1)
})

test('rates are counts over the covered minute and say so when coverage is partial',()=>{
  const steady=board(Array.from({length:30},(_,k)=>phase(T-58000+k*2000,{task:'s'})))
  const s=at(steady,{id:'s',status:'Running'})
  assert.equal(s.count,30)
  assert.equal(s.rate,'30/min')
  assert.equal(s.partial,false)
  // Two-second spacing puts at most two events in a three-second bucket.
  assert.equal(s.peak,2)
  assert.ok(s.buckets.every(v=>v===1||v===2))

  // A full feed that only reaches 44.5 s back cannot vouch for the start of the minute.
  const burst=board(Array.from({length:90},(_,k)=>phase(T-500*k,{task:'p'})))
  assert.ok(burst.events.length>=FEED_LIMIT)
  const p=at(burst,{id:'p',status:'Running'})
  assert.equal(p.partial,true)
  assert.equal(p.count,90)
  assert.equal(p.rate,'≥90/min')
  assert.deepEqual(p.buckets.slice(0,5),[null,null,null,null,null])
  assert.equal(typeof p.buckets[5],'number')
  assert.match(p.text,/at least 90 events/)
  assert.match(p.text,/earlier events are not available/)
})

test('completed history freezes at the actual completion time',()=>{
  const C=T-600000
  const events=[phase(C-55000,{task:'d'}),phase(C-30000,{task:'d'}),phase(C-3000,{task:'d'}),phase(C-1,{task:'d'}),
    {time:C,type:'state',task:'d',msg:'Succeeded · Ship'},{time:C+10000,type:'merge',task:'d',msg:'Merged'}]
  const task={id:'d',status:'Succeeded',completedAt:C}
  const now=at(board(events),task)
  assert.equal(now.state,'completed')
  assert.equal(now.frozen,true)
  assert.equal(now.end,C)
  assert.equal(now.count,5)
  assert.equal(now.buckets[1],1)
  assert.equal(now.buckets[9],1)
  assert.equal(now.buckets[18],1)
  assert.equal(now.buckets[19],2)
  assert.equal(now.ticking,false)
  assert.equal(now.tone,'mint')
  assert.match(now.text,/history frozen/)
  // An hour later nothing decays.
  assert.deepEqual(at(board(events),task,'Succeeded',T+3600000),now)

  // Studio Remote omits completedAt: use the main run's finish, then the logged marker.
  const remote=at(board(events,[{id:'r',task:'d',main:true,status:'Succeeded',finished:C}]),{id:'d',status:'Succeeded'})
  assert.equal(remote.end,C)
  assert.deepEqual(remote.buckets,now.buckets)
  const marker=at(board(events),{id:'d',status:'Succeeded'})
  assert.equal(marker.end,C)
  assert.equal(marker.count,5)
})

test('finished tasks without an observable end or feed coverage are unavailable, not empty',()=>{
  const unknown=at(board([phase(T-1000,{task:'x'})]),{id:'x',status:'Succeeded'})
  assert.equal(unknown.state,'unavailable')
  assert.equal(unknown.rate,'—')
  assert.ok(unknown.buckets.every(v=>v===null))
  assert.equal(unknown.ticking,false)

  // The feed holds only the last 100 s, so a completion ten minutes ago is out of reach.
  const recent=board(Array.from({length:100},(_,k)=>phase(T-1000*k,{task:'other'})))
  const old=at(recent,{id:'x',status:'Succeeded',completedAt:T-600000})
  assert.equal(old.state,'unavailable')
  assert.match(old.text,/Activity history unavailable/)

  const failed=at(board([phase(T-90000,{run:'r'}),{time:T-80000,type:'state',run:'r',msg:'Failed · Fix · boom'}],
    [{id:'r',task:'f',main:true,status:'Failed',finished:T-80000}]),{id:'f',status:'Failed'})
  assert.equal(failed.state,'failed')
  assert.equal(failed.frozen,true)
  assert.equal(failed.end,T-80000)
  assert.equal(failed.count,2)
  assert.equal(failed.tone,'red')
})

test('retries keep both attempts, mark run starts and wait without freezing',()=>{
  const runs=[{id:'r2',task:'t',live:true,main:true,phase:'Implementing',attempt:2},
    {id:'r1',task:'t',main:true,status:'Failed',finished:T-40000,attempt:1}]
  const events=[
    {time:T-50000,run:'r1',type:'state',msg:'Started · Fix'},
    {time:T-45000,run:'r1',type:'command',msg:'Command activity'},
    {time:T-40000,run:'r1',type:'state',msg:'Failed · Fix · timeout'},
    {time:T-20000,run:'r2',type:'state',msg:'Started · Fix'},
    {time:T-10000,run:'r2',type:'phase',msg:'Implementing'},
  ]
  const a=at(board(events,runs),{id:'t',status:'Running',attempts:2})
  assert.equal(a.state,'active')
  assert.equal(a.count,5)
  assert.deepEqual(a.starts,[3,13])
  assert.equal(a.attempt,2)
  assert.match(a.text,/attempt 2/)

  const pending=at(board(events.slice(0,3),[{...runs[1]}]),{id:'t',status:'Retrying',attempts:1,retryAt:T+5000})
  assert.equal(pending.state,'waiting')
  assert.equal(pending.label,'Retry pending')
  assert.equal(pending.frozen,false)
  assert.equal(pending.count,3)
  assert.equal(pending.ticking,true)
  // A single start is not a retry and gets no marker.
  assert.deepEqual(pending.starts,[])
})

test('running work is active only with a recent event, otherwise quiet',()=>{
  const run=[{id:'r',task:'q',live:true,main:true,phase:'Inspecting'}]
  const edge=at(board([phase(T-ACTIVE_MS,{run:'r'})],run),{id:'q',status:'Running'})
  assert.equal(edge.state,'active')
  const quiet=at(board([phase(T-ACTIVE_MS-1,{run:'r'})],run),{id:'q',status:'Running'})
  assert.equal(quiet.state,'quiet')
  assert.equal(quiet.label,'Inspecting')
  assert.equal(quiet.ticking,true)
  const silent=at(board([],run),{id:'q',status:'Running'})
  assert.equal(silent.state,'quiet')
  assert.equal(silent.rate,'0/min')
  // A reviewer run keeps a Planned-looking task live.
  const review=at(board([phase(T-2000,{run:'r'})],run),{id:'q',status:'Reviewing'})
  assert.equal(review.state,'active')
  assert.equal(review.tone,'violet')
})

test('waiting and blocked states are distinct and never invent activity',()=>{
  const empty=board([])
  const planned=at(empty,{id:'w',status:'Planned'})
  assert.equal(planned.state,'waiting')
  assert.equal(planned.tone,'blue')
  assert.deepEqual(planned.buckets,Array(BUCKETS).fill(0))
  assert.equal(planned.ticking,false)
  const waiting=at(empty,{id:'w',status:'Planned'},'Waiting')
  assert.equal(waiting.state,'waiting')
  assert.equal(waiting.tone,'amber')
  assert.equal(waiting.label,'Waiting')
  const blocked=at(empty,{id:'w',status:'Blocked'})
  assert.equal(blocked.state,'blocked')
  assert.equal(blocked.frozen,false)
  const review=at(board([{time:T-5000,type:'state',run:'r',msg:'Needs review · x'}],
    [{id:'r',task:'w',main:true,status:'Needs review',finished:T-5000}]),{id:'w',status:'Needs review'})
  assert.equal(review.state,'blocked')
  assert.equal(review.frozen,true)
  assert.equal(at(empty,{id:'w',status:'Awaiting approval'}).state,'waiting')
})

test('missing boards, timestamps and redacted remote events are handled honestly',()=>{
  for(const b of [undefined,null,{},{runs:[]}]){
    const a=summarizeActivity(activityIndex(b,T),{id:'t',status:'Running'},'Running',T)
    assert.equal(a.state,'unavailable')
    assert.ok(a.buckets.every(v=>v===null))
    assert.equal(a.rate,'—')
  }
  assert.equal(summarizeActivity(activityIndex(undefined,T),undefined,'',T).state,'unavailable')

  // Studio Remote sends time 0 when a timestamp is missing.
  const untimed=board([{time:0,type:'phase',task:'u',msg:'Phase changed'},{type:'command',task:'u'}])
  const none=at(untimed,{id:'u',status:'Running'})
  assert.equal(none.state,'unavailable')
  assert.equal(none.untimed,2)
  assert.match(none.text,/2 events without a timestamp/)

  const mixed=at(board([phase(T-1000,{task:'u'}),{time:0,type:'phase',task:'u'},{time:NaN,type:'phase',task:'u'},
    phase(T-2000,{task:'v'}),{time:0,type:'phase',task:'w'}]),{id:'u',status:'Running'})
  assert.equal(mixed.count,1)
  assert.equal(mixed.untimed,2)
  assert.equal(mixed.state,'active')
  const onlyUntimed=at(board([phase(T-1000,{task:'u'}),{time:0,type:'phase',task:'w'}]),{id:'w',status:'Running'})
  assert.equal(onlyUntimed.state,'unavailable')

  // Sanitized remote events: generic messages, ids only, junk rows skipped.
  const redacted=board([null,'x',{time:T-3000,seq:9,run:'r',type:'command',title:'Developer',msg:'Command activity'},
    {time:T-4000,seq:8,type:'state',title:'ORBIT',msg:'Run updated'}],
    [{id:'r',task:'z',live:true,main:true,phase:'Implementing',status:'Running'}])
  const z=at(redacted,{id:'z',status:'Running'})
  assert.equal(z.count,1)
  assert.equal(z.state,'active')
})

test('labels never expose paths',()=>{
  const runs=[{id:'r',task:'p',live:true,main:true,phase:'Reading C:\\Users\\owner\\private\\notes.txt'}]
  const a=at(board([phase(T-1000,{run:'r'})],runs),{id:'p',status:'Running'})
  assert.equal(a.label,'Reading [path]')
  assert.doesNotMatch(a.text,/Users|private/)
  assert.equal(scrub('Editing /home/owner/app.ts now'),'Editing [path] now')
  assert.equal(scrub('Implementing'),'Implementing')
  assert.equal(scrub(undefined),'')
})

test('processing is bounded and one cached index serves every node',()=>{
  const events=Array.from({length:5000},(_,i)=>phase(T-i*10,{task:'t'+(i%300)}))
  const b={events,runs:[]}
  const index=activityIndex(b,T)
  assert.equal(index.scanned,MAX_EVENTS)
  // Many nodes on one update share the single pass instead of rescanning the feed per node.
  let total=0
  for(let n=0;n<300;n++){
    const shared=activityIndex(b,T)
    assert.equal(shared,index)
    total+=summarizeActivity(shared,{id:'t'+n,status:'Running'},'Running',T).count
  }
  assert.equal(total,MAX_EVENTS)
  assert.equal(index.scanned,MAX_EVENTS)
  // A new event array, or a new run list, is a new update and is indexed once.
  const next={events:[phase(T,{task:'t0'}),...events],runs:b.runs}
  assert.notEqual(activityIndex(next,T),index)
  assert.notEqual(activityIndex({events,runs:[]},T),index)
  assert.ok(index.complete===false)
})
