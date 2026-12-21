// Observation and bucketing for the compact Mission Map activity panel.
// Everything here is pure and works on the owner payload (This PC) or the
// sanitized Studio Remote dashboard. Nothing is estimated: a bucket is either
// a count of observed events or null when the feed cannot cover that time.

export const WINDOW_MS=60000
export const BUCKETS=20
export const BUCKET_MS=WINDOW_MS/BUCKETS
// A running task counts as active only if an event arrived this recently.
export const ACTIVE_MS=15000
// Hard bounds on work per board update, independent of payload size.
export const MAX_EVENTS=400
export const MAX_RUNS=400
// The smallest feed ORBIT sends (Studio Remote keeps 80 events, This PC 100).
// A feed this long may have dropped older events, so only its span is covered.
export const FEED_LIMIT=80

// The same lifecycle and work types Studio Remote forwards, so This PC and
// remote clients report the same rate. Bookkeeping such as token usage,
// thread ids and rate limits is not task activity.
const ACTIVITY_TYPES=new Set(['state','phase','queue','task','merge','file','guidance','plan','message','approval','resolved','error','command'])
const MARKER=/^(Started|Succeeded|Failed|Blocked|Stopped|Needs review|Interrupted)(?: · |$)/

export type ActivityState='active'|'quiet'|'blocked'|'waiting'|'failed'|'completed'|'unavailable'
export type ActivityTone='gold'|'violet'|'mint'|'blue'|'amber'|'red'|'dim'
type Mark={time:number,status:string}
export type ActivityTrack={times:number[],starts:number[],marks:Mark[],untimed:number,runs:any[]}
export type ActivityIndex={
  valid:boolean,complete:boolean,oldest:number,newest:number,skew:number,scanned:number,
  tracks:Map<string,ActivityTrack>
}
export type ActivitySummary={
  state:ActivityState,tone:ActivityTone,status:string,label:string,phase:string,
  buckets:(number|null)[],count:number,peak:number,rate:string,partial:boolean,
  frozen:boolean,end:number,starts:number[],attempt:number,untimed:number,ticking:boolean,text:string
}

const key=(value:unknown)=>typeof value==='string'&&value?value:''
const stamp=(value:unknown)=>typeof value==='number'&&Number.isFinite(value)&&value>0?value:0
const EMPTY_TRACK:ActivityTrack={times:[],starts:[],marks:[],untimed:0,runs:[]}

// Labels are short display strings. Never show anything that looks like a path.
export function scrub(value:unknown,n=48){
  if(typeof value!=='string')return ''
  return value.replace(/[\r\n\t]+/g,' ')
    .replace(/(?:file:\/\/\/|\b[a-z]:[\\/]|\\\\|(?<![\w/:])(?:~|\.\.?)?\/)[^\s"<>]*/gi,'[path]')
    .replace(/(?<![\w./\\-])(?:\.\.?\\|[\w.-]+[\\/])[\w.\\/-]+/g,'[path]')
    .trim().slice(0,n)
}

/** One pass over the bounded event feed and run list, shared by every node. */
export function buildActivityIndex(board:any,at=Date.now()):ActivityIndex{
  const tracks=new Map<string,ActivityTrack>()
  const events=Array.isArray(board?.events)?board.events:null
  const runs=Array.isArray(board?.runs)?board.runs:[]
  const track=(id:string)=>{
    let t=tracks.get(id)
    if(!t)tracks.set(id,t={times:[],starts:[],marks:[],untimed:0,runs:[]})
    return t
  }
  const owner=new Map<string,string>()
  for(let i=0,n=Math.min(runs.length,MAX_RUNS);i<n;i++){
    const r=runs[i]
    const task=key(r?.task)
    if(!task)continue
    if(key(r.id))owner.set(r.id,task)
    track(task).runs.push(r)
  }
  let oldest=Infinity,newest=-Infinity,timed=0,scanned=0
  const limit=events?Math.min(events.length,MAX_EVENTS):0
  for(let i=0;i<limit;i++){
    scanned++
    const e=events[i]
    if(!e||typeof e!=='object')continue
    const time=stamp(e.time)
    if(time){
      timed++
      if(time<oldest)oldest=time
      if(time>newest)newest=time
    }
    if(!ACTIVITY_TYPES.has(e.type))continue
    const task=key(e.task)||owner.get(key(e.run))
    if(!task)continue
    const t=track(task)
    if(!time){t.untimed++;continue}
    t.times.push(time)
    const marker=e.type==='state'&&typeof e.msg==='string'?MARKER.exec(e.msg)?.[1]:undefined
    if(marker==='Started')t.starts.push(time)
    else if(marker)t.marks.push({time,status:marker})
  }
  // The feed is newest first; reversing is linear and sorting is a guard for unordered input.
  for(const t of tracks.values()){
    t.times.reverse().sort((a,b)=>a-b)
    t.starts.reverse().sort((a,b)=>a-b)
  }
  return {
    valid:!!events&&(limit===0||timed>0),
    complete:!!events&&events.length<FEED_LIMIT,
    oldest:timed?oldest:NaN,newest:timed?newest:NaN,
    // When the source clock runs ahead of this one, align to its newest event.
    skew:timed?Math.max(0,newest-at):0,
    scanned,tracks,
  }
}

// Board updates replace the event array, so one cached index serves all nodes of an update.
const cache=new WeakMap<object,{events:any,runs:any,index:ActivityIndex}>()
const INVALID=buildActivityIndex(null,0)
export function activityIndex(board:any,at=Date.now()):ActivityIndex{
  const events=Array.isArray(board?.events)?board.events:null
  const runs=Array.isArray(board?.runs)?board.runs:null
  const anchor=events||runs
  if(!anchor)return INVALID
  const hit=cache.get(anchor)
  if(hit&&hit.events===events&&hit.runs===runs)return hit.index
  const index=buildActivityIndex(board,at)
  cache.set(anchor,{events,runs,index})
  return index
}

/** Quantized clock so every node shares bucket edges and memoization stays effective. */
export const liveClock=(now:number)=>Math.ceil(now/BUCKET_MS)*BUCKET_MS

const RUNNING=new Set(['Running','Reviewing'])
const WAITING=new Set(['Planned','Waiting','Retrying','Awaiting approval','Queued','Paused'])
const TERMINAL:Record<string,ActivityState>={
  Succeeded:'completed',Failed:'failed',Stopped:'failed',Interrupted:'failed',Blocked:'blocked','Needs review':'blocked',
}
type Kind='running'|ActivityState

export function classify(status:string,live:boolean):Kind{
  if(live||RUNNING.has(status))return 'running'
  if(TERMINAL[status])return TERMINAL[status]
  if(!status||WAITING.has(status))return 'waiting'
  return 'blocked'
}

// Actual end time of the latest terminal outcome, or NaN when it was not observed.
export function terminalTime(task:any,track:ActivityTrack,status:string){
  if(status==='Succeeded'&&stamp(task?.completedAt))return task.completedAt
  let best=0
  for(const r of track.runs)if(r.status===status&&r.main!==false)best=Math.max(best,stamp(r.finished))
  if(best)return best
  for(const m of track.marks)if(m.status===status)best=Math.max(best,m.time)
  return best||NaN
}

export function toneOf(state:ActivityState,status:string):ActivityTone{
  if(state==='active'||state==='quiet')return status==='Reviewing'?'violet':'gold'
  if(state==='completed')return 'mint'
  if(state==='failed')return 'red'
  if(state==='blocked')return status==='Needs review'?'violet':'red'
  if(state==='waiting')return status==='Planned'?'blue':'amber'
  return 'dim'
}

// First index whose value is strictly greater than limit.
function after(values:number[],limit:number){
  let lo=0,hi=values.length
  while(lo<hi){
    const mid=(lo+hi)>>1
    if(values[mid]<=limit)lo=mid+1
    else hi=mid
  }
  return lo
}
const bucketOf=(time:number,start:number)=>Math.min(BUCKETS-1,Math.max(0,Math.ceil((time-start)/BUCKET_MS)-1))
const plural=(n:number,word:string)=>n+' '+word+(n===1?'':'s')

/**
 * Summarize one task over (end - 60 s, end]. Live windows end at the shared
 * clock. Terminal windows end at the observed completion or failure time.
 */
export function summarizeActivity(index:ActivityIndex,task:any,status:string,clock:number):ActivitySummary{
  const id=key(task?.id)
  const track=(id&&index.tracks.get(id))||EMPTY_TRACK
  const s=scrub(status||task?.status,40)
  let live:any
  for(const r of track.runs)if(r?.live&&(!live||(r.main&&!live.main)))live=r
  const kind=classify(s,!!live)
  const phase=live?scrub(live.phase):''
  const shownPhase=phase&&phase!==s?phase:''
  const attempt=stamp(task?.attempts)
  let frozen=false,end=NaN,missing=false
  if(kind==='completed'||kind==='failed'||kind==='blocked'){
    end=terminalTime(task,track,s)
    frozen=Number.isFinite(end)
    // A finished task with no known end cannot be placed honestly.
    missing=!frozen&&kind!=='blocked'
  }
  if(!frozen)end=liveClock(clock+index.skew)
  const start=end-WINDOW_MS
  const covered=index.complete?-Infinity:index.oldest
  const unavailable=missing||!index.valid||!(covered<=end)||(track.untimed>0&&!track.times.length)
  const partial=!unavailable&&covered>start
  const buckets:(number|null)[]=[]
  for(let i=0;i<BUCKETS;i++)buckets.push(unavailable||start+(i+1)*BUCKET_MS<covered?null:0)
  let count=0,last=0
  const starts:number[]=[]
  if(!unavailable){
    const times=track.times
    for(let j=after(times,start);j<times.length&&times[j]<=end;j++){
      const b=bucketOf(times[j],start)
      buckets[b]=(buckets[b]??0)+1
      count++
      last=times[j]
    }
    if(track.starts.length>1||attempt>1){
      for(let j=after(track.starts,start);j<track.starts.length&&track.starts[j]<=end;j++){
        const b=bucketOf(track.starts[j],start)
        if(starts.at(-1)!==b)starts.push(b)
      }
    }
  }
  let peak=0
  for(const v of buckets)if(v!==null&&v>peak)peak=v
  // Recency uses the unquantized time so the active state does not linger for a bucket.
  const reference=frozen?end:clock+index.skew
  const state:ActivityState=unavailable?'unavailable':kind==='running'?
    (last&&reference-last<=ACTIVE_MS?'active':'quiet'):kind
  const label=shownPhase||(s==='Retrying'?'Retry pending':s==='Succeeded'?'Completed':s||'No status')
  const rate=unavailable?'—':(partial?'≥':'')+count+'/min'
  const summary:ActivitySummary={
    state,tone:toneOf(state,s),status:s,label,phase:shownPhase,buckets,count,peak,rate,partial,frozen,end,starts,
    attempt,untimed:track.untimed,
    ticking:!frozen&&index.valid&&(kind==='running'||count>0),text:'',
  }
  summary.text=describe(summary)
  return summary
}

const WORDS:Record<ActivityState,string>={
  active:'Active',quiet:'Quiet, no events in the last 15 seconds',blocked:'Blocked',waiting:'Waiting',
  failed:'Failed',completed:'Completed',unavailable:'Activity history unavailable',
}
export function describe(a:ActivitySummary){
  const status=a.status==='Succeeded'?'Completed':a.status
  const parts=[...new Set([WORDS[a.state],status,a.phase].filter(Boolean))].join('. ')
  let body=''
  if(a.state!=='unavailable'){
    const amount=(a.partial?'at least ':'')+plural(a.count,'event')
    body=a.frozen?amount+' in the final 60 seconds before it ended; history frozen at that time':amount+' in the last 60 seconds'
    if(a.partial)body+='; earlier events are not available'
  }
  const extra=[
    a.attempt>1?'attempt '+a.attempt:'',
    a.untimed?plural(a.untimed,'event')+' without a timestamp':'',
  ].filter(Boolean).join('; ')
  return 'Task activity: '+[parts,body,extra].filter(Boolean).join('. ')+'.'
}
