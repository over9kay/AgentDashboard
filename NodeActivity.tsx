import {memo,useEffect,useMemo,useState} from 'react'
import {BUCKETS,BUCKET_MS,activityIndex,liveClock,summarizeActivity,type ActivitySummary} from './node-activity'
import './node-activity.css'

// One timer for every node. It runs only while some node shows a live,
// changing window, fires on bucket edges and stops with the last subscriber.
const listeners=new Set<()=>void>()
let timer:ReturnType<typeof setTimeout>|undefined
function schedule(){
  timer=setTimeout(()=>{
    if(typeof document==='undefined'||!document.hidden)for(const fn of [...listeners])fn()
    schedule()
  },BUCKET_MS-Date.now()%BUCKET_MS+25)
}
function subscribe(fn:()=>void){
  listeners.add(fn)
  if(!timer)schedule()
  return ()=>{
    listeners.delete(fn)
    if(!listeners.size&&timer){clearTimeout(timer);timer=undefined}
  }
}

const W=100,H=20,TOP=2,BOTTOM=H-1.5
const x=(i:number)=>(i+.5)*W/BUCKETS

function Spark({a}:{a:ActivitySummary}){
  // A floor of four events per bucket keeps a single event small instead of full height.
  const scale=Math.max(4,a.peak)
  const y=(v:number)=>BOTTOM-v/scale*(BOTTOM-TOP)
  const lines:string[]=[],areas:string[]=[]
  let run:[number,number][]=[]
  const flush=()=>{
    if(!run.length)return
    const pts:[number,number][]=run.length===1?[[run[0][0]-W/BUCKETS/2,run[0][1]],[run[0][0]+W/BUCKETS/2,run[0][1]]]:run
    const d=pts.map(([px,py],i)=>(i?'L':'M')+px.toFixed(2)+' '+py.toFixed(2)).join('')
    lines.push(d)
    areas.push(d+'L'+pts.at(-1)[0].toFixed(2)+' '+BOTTOM+'L'+pts[0][0].toFixed(2)+' '+BOTTOM+'Z')
    run=[]
  }
  a.buckets.forEach((v,i)=>{
    if(v===null)flush()
    else run.push([x(i),y(v)])
  })
  flush()
  const firstKnown=a.buckets.findIndex(v=>v!==null)
  const unknownTo=firstKnown<0?W:x(firstKnown)
  return <svg className="node-activity-spark" viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" aria-hidden="true" focusable="false">
    {unknownTo>0&&<line className="node-activity-unknown" x1="0" x2={unknownTo} y1={BOTTOM} y2={BOTTOM}/>}
    {a.starts.map(i=><line key={i} className="node-activity-start" x1={x(i)} x2={x(i)} y1={TOP} y2={H}/>)}
    {areas.map((d,i)=><path key={'a'+i} className="node-activity-area" d={d}/>)}
    {lines.map((d,i)=><path key={'l'+i} className="node-activity-line" d={d}/>)}
    {a.frozen&&<line className="node-activity-end" x1={W-.5} x2={W-.5} y1={TOP} y2={H}/>}
  </svg>
}

type Props={board:any,task:any,status:string,reduced:boolean}

function NodeActivity({board,task,status,reduced}:Props){
  const [,redraw]=useState(0)
  const index=activityIndex(board)
  // Render reads the quantized clock; only ticking nodes subscribe to redraws.
  const clock=liveClock(Date.now())
  const a=useMemo(()=>summarizeActivity(index,task,status,clock),[index,task,status,clock])
  useEffect(()=>{
    if(!a.ticking)return
    return subscribe(()=>redraw(liveClock(Date.now())))
  },[a.ticking])
  const last=a.buckets.at(-1)
  const dot=a.state==='active'&&last!==null
  const scale=Math.max(4,a.peak)
  // pointer-events:none in CSS sends every press, drag and wheel to the node beneath.
  return <div className={'node-activity'+(reduced?' node-activity-reduced':'')}
    data-state={a.state} data-tone={a.tone} data-frozen={a.frozen||undefined}
    role="img" aria-label={a.text}>
    <span className="node-activity-plot" aria-hidden="true">
      <Spark a={a}/>
      {dot&&<i className="node-activity-pulse" style={{top:((BOTTOM-(last||0)/scale*(BOTTOM-TOP))/H*100)+'%'}}/>}
    </span>
    <span className="node-activity-rate" aria-hidden="true">{a.rate}</span>
    <span className="node-activity-label" aria-hidden="true">
      {a.attempt>1&&<span className="node-activity-attempt">#{a.attempt}</span>}
      <span className="node-activity-text">{a.label}</span>
    </span>
  </div>
}

export default memo(NodeActivity)
