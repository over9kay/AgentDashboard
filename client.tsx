import React,{createContext,useContext,useState,useRef,useEffect,lazy,Suspense} from 'react'
import {createPortal} from 'react-dom'
import {AlertCircle,ArrowRight,CheckCircle2,Play,Pause,Plus,ChevronRight,Clock3,ShieldCheck,Save,FolderGit2,Link2,History,Settings2,Bell} from 'lucide-react'
import {Review,RunDetail} from './Review'
import './extras.css'
import {Profiles,Settings} from './Settings'

const Orbit=createContext<any>(null)
export const useOrbit=()=>useContext(Orbit)
const Resources=lazy(()=>import('./Resources'))
const stamp=(time:number)=>new Date(time).toLocaleString()
const friendly=(r:any)=>r.profile||r.role
const titleOf=(b:any,r:any)=>b.tasks.find(t=>t.id===r.task)?.title||friendly(r)
function issues(b:any){
 return b.runs.filter((r,i)=>{
  if(r.approvals?.length)return true
  if(r.dismissed||!['Needs review','Blocked','Failed','Interrupted','Awaiting approval','Stopped'].includes(r.status))return false
  if(r.parentRun)return false
  if(r.task&&!b.tasks.some(t=>t.id===r.task&&t.status!=='Succeeded'))return false
  return !b.runs.slice(0,i).some(n=>r.task===n.task&&n.role===r.role)
 })
}
function RunModal({id,close}){
 const ref=useRef<HTMLDialogElement>(null)
 useEffect(()=>{const dialog=ref.current;dialog.showModal();return ()=>dialog.close()},[])
 return <dialog ref={ref} id="run-detail" className="review-dialog" onCancel={close}>
  <RunDetail id={id} close={close}/>
 </dialog>
}
export function Provider({children}){
 const [db,update]=useState<any>(),[view,setView]=useState('map'),[online,connect]=useState(false)
 const [selected,select]=useState<string>(null),[project,setProject]=useState(localStorage.board)
 const [run,openRun]=useState(''),[toast,setToast]=useState('')
 const socket=useRef<WebSocket>(null),pendingCalls=useRef(new Map()),timer=useRef<any>(null)
 function notify(message:string){
  clearTimeout(timer.current);setToast(message);timer.current=setTimeout(()=>setToast(''),5500)
 }
 useEffect(()=>{
  const source=new EventSource('/events')
  let reconnect:any,closed=false
  source.onmessage=e=>{update(JSON.parse(e.data));connect(true)}
  source.onerror=()=>connect(false)
  function start(){
   const ws=new WebSocket((location.protocol==='https:'?'wss://':'ws://')+location.host+'/control')
   socket.current=ws
   ws.onmessage=e=>{
    const {key,error,result}=JSON.parse(e.data),call=pendingCalls.current.get(key)
    if(!call)return
    clearTimeout(call.timer);pendingCalls.current.delete(key)
    if(error)call.reject(new Error(error));else call.resolve(result)
   }
   ws.onclose=()=>{
    for(const c of pendingCalls.current.values()){clearTimeout(c.timer);c.reject(new Error('Connection interrupted. Check the run before retrying.'))}
    pendingCalls.current.clear()
    if(!closed)reconnect=setTimeout(start,2500)
   }
  }
  start()
  return ()=>{closed=true;clearTimeout(reconnect);source.close();socket.current?.close()}
 },[])
 const b=db?.boards.find(b=>b.name===project)||db?.boards[0]
 async function send(op:string,data:any={}):Promise<any>{
  try{
   if(op==='switch'){localStorage.board=data.name;setProject(data.name);select(null);openRun('');setView('map');return {}}
   const request={...data,board:b.name,op}
   if(['stop','steer','permit'].includes(op)&&socket.current?.readyState===WebSocket.OPEN){
    return await new Promise((resolve,reject)=>{
     const key=crypto.randomUUID()
     const timer=setTimeout(()=>{pendingCalls.current.delete(key);reject(new Error('No response. Check run status.'))},65000)
     pendingCalls.current.set(key,{resolve,reject,timer});socket.current.send(JSON.stringify({key,request}))
    })
   }
   const res=await fetch('/api',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(request)})
   const answer=await res.json()
   if(!res.ok)throw Error(answer.error||'Request failed')
   return answer
  }catch(e){notify(e.message);return null}
 }
 const pending=b?issues(b).length+Number(!!b.budget&&b.used>=b.budget):0
 const prev=useRef<number>(null)
 useEffect(()=>{
  if(!b)return
  if(pending&&prev.current!=null&&pending>prev.current&&document.hidden&&localStorage.alerts==='yes'&&window.Notification?.permission==='granted'){
   new Notification('ORBIT · '+b.name,{body:pending+' items need your attention',tag:'orbit-'+b.name})
  }
  prev.current=pending
  document.title=(pending?'('+pending+') ':'')+b.name+' · ORBIT'
 },[pending,b?.name])
 if(!b)return <div style={{margin:60,color:'#9fe9d9'}}>Connecting to ORBIT…</div>
 return <Orbit.Provider value={{db,b,send,view,setView,selected,select,online,notify,openRun,pending}}>
  {children}
  {run&&<RunModal key={run} id={run} close={()=>openRun('')}/>}
  {toast&&createPortal(<button role="alert" className="toast2" onClick={()=>setToast('')}>{toast}</button>,document.querySelector('dialog[open]')||document.body)}
 </Orbit.Provider>
}
export function Extras(){
 const {view}=useOrbit()
 if(view==='review')return <Review/>
 const Contents=({tasks:Tasks,agents:Profiles,attention:Attention,timeline:Timeline,settings:Settings,memory:Memory,resources:Resources} as any)[view]
 return <div key={view} className="views"><Suspense fallback={<p>Loading…</p>}><Contents/></Suspense></div>
}
export function Heading({children,caption}:{children:any,caption:string}){
 const {b}=useOrbit()
 return <div className="heading"><span className="eyebrow">{b.name} / ORBIT 2.0</span><h1>{children}</h1><p>{caption}</p></div>
}
const hue=(status:string)=>status==='Succeeded'?'green':status==='Planned'?'blue':status==='Running'||status==='Retrying'?'gold':'red'
function Tasks(){
 const {b,setView,select,openRun,send}=useOrbit()
 const [search,query]=useState('')
 const lanes=[['Planned'],['Running','Retrying'],['Awaiting approval','Needs review','Blocked','Stopped','Interrupted','Failed'],['Succeeded']]
 return <>
  <Heading caption="Choose a step to edit its prerequisites, assign workers or inspect a run. Drag planned tasks to reorder equal priorities.">Task board</Heading>
  <div className="row tools"><input placeholder="Filter by title or agent" onChange={e=>query(e.target.value)}/><button onClick={()=>setView('map')}>Mission map <ArrowRight/></button></div>
  <div className="kanban">{lanes.map((states,i)=>{
   const tasks=b.tasks.filter(t=>states.includes(t.status)&&(t.title+' '+t.profile).toLowerCase().includes(search.toLowerCase()))
   return <div className="lane" key={i}><h3 className="row spread">{['Planned','In progress','Needs attention','Completed'][i]} <span>{tasks.length}</span></h3>
    {tasks.map(t=>{
     const run=b.runs.find(a=>a.task===t.id)
     const blockers=b.tasks.filter(x=>t.depends.includes(x.id)&&x.status!=='Succeeded')
     return <div key={t.id} className="panel stack" draggable={i===0} onDragStart={e=>e.dataTransfer.setData('task',t.id)} onDragOver={e=>e.preventDefault()} onDrop={e=>{
      const id=e.dataTransfer.getData('task');if(id&&i===0)send('move',{id,target:t.id})
     }}>
      <small className={hue(t.status)}>{t.status} · P{t.priority}</small>
      <button className="card-title" onClick={()=>{select(t.id);setView('map')}}>{t.title}</button>
      {blockers.length>0&&<p>Waiting for {blockers.map(x=>x.title).join(', ')}</p>}
      {t.status==='Retrying'&&<small>Next attempt {stamp(t.retryAt)}</small>}
      {t.scope&&<code>{t.scope}</code>}
      <div className="row spread"><span className="muted">{t.profile}</span>{run&&<button onClick={()=>openRun(run.id)}>Run <ChevronRight/></button>}</div>
     </div>
    })}
    {!tasks.length&&<p className="empty">No tasks</p>}</div>
  })}</div>
 </>
}
function Attention(){
 const {b,openRun,setView,send,notify}=useOrbit()
 const list=issues(b)
 const [alerts,toggle]=useState(localStorage.alerts==='yes')
 return <>
 <Heading caption="Review blocked work, permissions and changes ready for approval.">Attention center</Heading>
 <button onClick={async()=>{
  if(!alerts&&(!window.Notification||await Notification.requestPermission()!=='granted'))return notify('Desktop notifications unavailable. Check browser permissions.')
  localStorage.alerts=alerts?'no':'yes';toggle(!alerts)
 }}><Bell/>{alerts?'Disable':'Enable'} background alerts</button>
 <div className="stack alert-list">
 {b.budget>0&&b.used>=b.budget&&<button onClick={()=>setView('resources')}>Token budget reached. Review usage <ChevronRight/></button>}
 {b.paused&&<button onClick={()=>send('resumeQueue')}>Queue paused · Resume {b.auto.length} waiting tasks</button>}
 {list.map(r=><div key={r.id} className="panel stack">
  <div className="row spread"><h2>{titleOf(b,r)}</h2><span className="gold">{r.approvals?.length?'Permission requested':r.status}</span></div>
  <p>{friendly(r)} · {stamp(r.finished||r.time)}</p>
  {r.approvals?.map(req=><div key={req.id} className="stack"><pre>{req.text}</pre>
   <div className="row"><button onClick={()=>send('permit',{id:r.id,key:req.id,allow:false})}>Deny</button>
   <button className="danger" onClick={()=>confirm('Allow this one sandbox exception? Review the exact command and scope first.')&&send('permit',{id:r.id,key:req.id,allow:true})}>Allow once</button></div>
  </div>)}
  <p>{r.warning||r.lastError||r.result?.slice(-250)}</p>
  <div className="row"><button className="primary" onClick={()=>openRun(r.id)}>Inspect run <ArrowRight/></button>
   {!r.live&&r.status!=='Awaiting approval'&&<button onClick={()=>send('dismiss',{id:r.id})}>Dismiss</button>}</div>
 </div>)}
 {!list.length&&<div className="panel row"><CheckCircle2 className="green"/>No outstanding run decisions.</div>}
 </div></>
}
function Timeline(){
 const {b,send,openRun}=useOrbit()
 const [events,setEvents]=useState<any[]>([]),[query,filter]=useState(''),[idx,jump]=useState(-1),[playing,play]=useState(false)
 const frames=events.filter(e=>e.frame).reverse(),frame=frames[idx]
 async function load(before?:number){
  const res=await send('history',{before})
  if(res){setEvents(old=>before?[...old,...res.events]:res.events);jump(-1);play(false)}
 }
 useEffect(()=>{load()},[b.name])
 useEffect(()=>{
  if(!playing)return
  if(idx>=frames.length-1){play(false);return}
  const tick=setTimeout(()=>jump(i=>i+1),1100);return ()=>clearTimeout(tick)
 },[idx,playing])
 const items=idx<0?[...b.events.filter(e=>e.seq>(events[0]?.seq||0)),...events]:events.filter(e=>e.seq<=frame?.seq)
 return <>
 <Heading caption="Replay saved changes to task state. Live work continues while you look back.">Execution timeline</Heading>
 <div className="panel stack">
  <div className="row tools"><button disabled={!frames.length} onClick={()=>{if(idx===frames.length-1)jump(-1);play(!playing)}}>{playing?<Pause/>:<Play/>}Replay</button>
   <input aria-label="Select checkpoint" type="range" min="0" max={Math.max(0,frames.length-1)} disabled={!frames.length} value={idx<0?Math.max(0,frames.length-1):idx} onChange={e=>{play(false);jump(Number(e.target.value))}}/>
   <button onClick={()=>load()} className={idx<0?'green':''}>Live</button></div>
  {frame&&<><small>{stamp(frame.time)} · {frame.msg.slice(0,120)}</small><div className="row tools">{frame.frame.map(([id,title,status])=><span key={id} className={'chip '+hue(status)}>{title} / {status}</span>)}</div></>}
 </div>
 <div className="row tools"><input placeholder="Filter events" value={query} onChange={e=>filter(e.target.value)}/><button disabled={!events.length} onClick={()=>load(events.at(-1)?.seq)}>Load older</button></div>
 {items.filter(e=>(e.title+' '+e.msg).toLowerCase().includes(query.toLowerCase())).map(e=><details key={e.seq} className="trace-line"><summary><time>{stamp(e.time)}</time> <b>{e.title}</b> {e.msg.slice(0,170)}</summary><pre>{e.msg}</pre>{e.run&&<button onClick={()=>openRun(e.run)}>Open run</button>}</details>)}
 {!items.length&&<p>No events yet.</p>}</>
}
function Memory(){
 const {b,send,notify}=useOrbit()
 const [text,change]=useState(b.memory)
 return <><Heading caption="Every new assignment receives these project notes. Record architecture, conventions, decisions and open issues. Keep credentials out.">Shared memory</Heading>
 <div className="panel stack">
  <textarea rows={15} maxLength={40000} placeholder="Project knowledge…" value={text} onChange={e=>change(e.target.value)}/>
  <div className="row spread"><small>{text.length.toLocaleString()} / 40,000</small><button className="primary" disabled={text===b.memory} onClick={async()=>{if(await send('memory',{text}))notify('Project memory saved')}}><Save/>Save notes</button></div>
 </div>
 <h2 className="section-title">Previous versions</h2>
 {b.memoryLog.map((x,i)=><details className="trace-line" key={i}><summary>{stamp(x.time)} · {x.text.length} characters</summary><pre>{x.text}</pre><button onClick={()=>change(x.text)}>Restore to editor</button></details>)}
 {!b.memoryLog.length&&<p>No earlier versions.</p>}</>

}
