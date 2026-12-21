import { useEffect, useRef, useState, type ReactNode, type FormEvent } from 'react'
import { createRoot } from 'react-dom/client'
import { MotionConfig, motion } from 'motion/react'
import {
  Activity, ArrowDown, ArrowRight, ArrowUp, Bell, BookOpen, Bot, Boxes, BrainCircuit, ChartNoAxesColumn,
  ChevronDown, ChevronRight, CircleCheck, CirclePlus, CircuitBoard, Clock3, FileText, FolderGit2, GitMerge,
  ListChecks, ListOrdered, MessageSquare, Network, PanelRight, Pause, PencilLine, Play, Plus, Rocket,
  Settings2, ShieldCheck, Square, Terminal, Trash2, Users, X,
} from 'lucide-react'
import { Extras, Provider, useOrbit, claude, disclosure, modelName, effortName, useWorkerModel, planningHelp, verificationHint } from './client'
import {studio,toggleStudio} from './studio'
import MonitorStrip from './MonitorStrip'
import MissionMap, { tone } from './Map'
import '@xyflow/react/dist/style.css'
import './ui.css'
import Tutorial from './Tutorial'

const views = [
  ['map','Mission map',Network],['tasks','Tasks',ListChecks],['agents','Agents',Users],
  ['review','Review',GitMerge],['timeline','Timeline',Activity],['memory','Memory',BookOpen],
  ['resources','Resources',ChartNoAxesColumn],['attention','Attention',Bell],['settings','Settings',Settings2],
] as const
const labels = {direct:'Automatic merge',manual:'Approval required',verified:'Verified merge'}
function policy(b:any) {
  return b.mode==='manual' ? 'Builder changes require your approval before merging.' :
    b.mode==='verified' ? 'Successful builder changes merge automatically after checks and review.' :
    'Successful builder changes merge automatically into '+b.name+' after Git checks.'
}
const workerProfiles=(db:any)=>db.profiles.filter((p:any)=>p.role!=='Coordinator')

function workerLabel(db:any,task:any,profile:any){
  const route=profile?.model?profile:task?.model&&task.profile===profile?.name?task:db
  const {model,effort}=route
  return modelName(model)+' · '+effortName(model,effort)
}

type Routing={model:string,effort:string,mixed:boolean}
const routingHelp='For each new task, the coordinator can choose the default worker model, Astra, Claude Sonnet or Claude Opus. A model pinned in the worker profile takes priority. Turning Mixed off keeps choices already saved on planned tasks.'

function CoordinatorSettings({locked,onPending}:{locked:boolean,onPending:(saving:boolean)=>void}){
  const {db,online,send}=useOrbit()
  const request=useRef(0)
  const [pending,setPending]=useState<Routing|null>(null)
  const [error,setError]=useState('')
  const saved:Routing=db.coordinator||{model:db.model,effort:db.effort,mixed:false}
  const {model,effort,mixed}=pending||saved
  const models:{name:string,levels:string[]}[]=(db.models||[]).filter(m=>m.levels?.length)
  const levels=models.find(m=>m.name===model)?.levels||[]
  const disabled=locked||!online||!!pending||!models.length
  const confirmed=pending&&saved.model===pending.model&&saved.effort===pending.effort&&!!saved.mixed===pending.mixed
  useEffect(()=>{
    if(!pending)return
    if(confirmed){
      request.current++
      setPending(null)
      onPending(false)
      return
    }
    const timer=setTimeout(()=>{
      request.current++
      setError('Save unconfirmed. Check the current settings before sending.')
      setPending(null)
      onPending(false)
    },20000)
    return ()=>clearTimeout(timer)
  },[pending,confirmed,onPending])
  async function save(next:Routing){
    const enableMixed=next.mixed&&!mixed
    if((enableMixed||claude(next.model)&&!claude(model))&&!confirm(
      (enableMixed?routingHelp+'\n\n':'')+disclosure+'\n\nApply this setting across all projects?'
    ))return
    setError('')
    setPending(next)
    onPending(true)
    const ticket=++request.current
    const result=await send('coordinator',next)
    if(!result&&ticket===request.current){
      setError('Could not save coordinator settings. Please try again.')
      setPending(null)
      onPending(false)
    }
  }
  return <div className="coord-settings" role="group" aria-label="Coordinator settings for all projects" aria-busy={!!pending}>
    <div className="row">
      <select className="space" id="coordinator-model" aria-label="Coordinator model" title="Coordinator model for all projects" disabled={disabled}
        value={model} onChange={e=>{
          const name=e.target.value
          const choices=models.find(m=>m.name===name)!.levels
          save({model:name,effort:choices.includes(effort)?effort:choices[0],mixed})
        }}>
        {!levels.length&&<option value={model} disabled>Unavailable</option>}
        {models.map(m=><option key={m.name} value={m.name}>{modelName(m.name)}</option>)}
      </select>
      <select id="coordinator-effort" aria-label="Coordinator effort" title="Coordinator reasoning effort"
        disabled={disabled||!levels.length} value={effort} onChange={e=>save({model,effort:e.target.value,mixed})}>
        {!levels.includes(effort)&&<option value={effort} disabled>—</option>}
        {levels.map(level=><option key={level} value={level}>{effortName(model,level)}</option>)}
      </select>
      <label className="row" title={routingHelp}>
        <input type="checkbox" id="coordinator-mixed" aria-label="Mixed worker models" checked={mixed}
          disabled={disabled||!levels.includes(effort)} onChange={e=>save({model,effort,mixed:e.target.checked})}/>Mixed
      </label>
    </div>
    {error?<small className="red" role="alert">{error}</small>:pending?<small role="status">Saving settings…</small>:
      !levels.length?<small role="status">Coordinator model unavailable</small>:
      mixed?<small>New tasks can use the default, Astra or Claude. Pinned profiles take priority.</small>:
      claude(model)?<small>Coordinator requests go to Anthropic.</small>:null}
  </div>
}

function Brand(){
  const identity=<>
    <svg viewBox="-20 -20 40 40" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true">
      <ellipse rx="18" ry="8" transform="rotate(-45)"/>
      <ellipse rx="18" ry="8" transform="rotate(45)"/>
      <circle r="3" fill="currentColor" stroke="none"/>
    </svg>
    <strong>ORBIT</strong>
  </>
  return studio?<button className="brand row" title="Open Studio navigation" aria-label="Open Studio navigation" aria-haspopup="dialog" onClick={toggleStudio}>{identity}</button>:<div className="brand row">{identity}</div>
}

function Topbar({onNew}:{onNew:()=>void}){
  const {db,b,send,online,setImportOpen}=useOrbit()
  const {models,model,effort,levels,change,disabled}=useWorkerModel()
  return <header className={studio?'row topbar studio-topbar':'row topbar'}>
    <Brand/>
    <label className="top-select row project">
      <FolderGit2/>
      <select id="project" aria-label="Project" title={b.root} value={b.name} onChange={e=>e.target.selectedIndex===db.boards.length?setImportOpen(true):send('switch',{name:e.target.value})}>
        {db.boards.map((board:any)=><option key={board.name}>{board.name}</option>)}
        <option value="">Import from GitHub</option>
      </select>
      <ChevronDown/>
    </label>
    <MonitorStrip/>
    <span role="status" title={online?'Live':'Reconnecting'} className={'row online '+(online?'green':'gold')}><i className="signal"/>{online?'Live':'Reconnecting'}</span>
    <div className="row defaults">
      <label className="row top-select">
        <CircuitBoard/>
        <select id="model" disabled={disabled} title="Default worker model across all projects" aria-label="Default agent model" value={model}
          onChange={e=>change(e.target.value)}>
          {models.map((m:any)=><option key={m.name} value={m.name}>{modelName(m.name)}</option>)}
        </select>
        <ChevronDown/>
      </label>
      <label className="row top-select">
        <BrainCircuit/>
        <select id="effort" disabled={disabled||!levels.length} title="Default worker effort across all projects" aria-label="Default reasoning effort" value={effort}
          onChange={e=>change(model,e.target.value)}>
          {levels.map((level:string)=><option key={level} value={level}>{effortName(model,level)}</option>)}
        </select>
        <ChevronDown/>
      </label>
    </div>
    <button className="primary" data-op="new" onClick={onNew}><Plus/>New task</button>
  </header>
}

function Rail(){
  const {view,setView,pending}=useOrbit()
  return <nav className="rail" aria-label="Workspace">
    {views.map(([key,title,Icon])=><button key={key} aria-label={title} aria-current={view===key?'page':undefined}
      className={'icon '+key} data-label={title} onClick={()=>setView(key)}>
      <Icon/>{key==='attention' && pending>0 && <span>{pending}</span>}
    </button>)}
    <Tutorial/>
  </nav>
}

const planningOnly=(b:any)=>studio&&b.canRun===false

function MapBar(){
  const {b,send,setView,select}=useOrbit()
  const planned = b.tasks.some((t:any)=>t.status==='Planned')
  const complete = b.tasks.filter((t:any)=>t.status==='Succeeded').length
  function queue(parallel:boolean) {
    const question=(parallel?'Run independent tasks in parallel':'Run planned tasks in order')+' in '+b.name+'? '+policy(b)
    if(confirm(question))send('queue',{parallel})
  }
  return <>{planningOnly(b)&&<div className="planning-notice"><ShieldCheck/><span className="space">{verificationHint(b)}</span><button id="verification-open" onClick={()=>setView('settings')}>Settings</button></div>}
  <div className="map-bar row">
    <h1>Mission map</h1>
    <span className="muted" id="stats">{complete} / {b.tasks.length} completed</span>
    <div className="space"/>
    {b.localSync&&<button className="ghost local-sync" data-state={b.localSync.state}
      title={b.localSync.message} onClick={()=>setView('settings')}><FolderGit2/>Git {b.localSync.state}</button>}
    <button className="ghost mode" title={policy(b)} onClick={()=>setView('settings')}><ShieldCheck/>{labels[b.mode]}</button>
    {b.auto.length ?
      <button disabled={b.paused&&planningOnly(b)} onClick={()=>send(b.paused?'resumeQueue':'pause')}>
        {b.paused?<Play/>:<Pause/>}{b.paused?'Resume':'Pause'} queue ({b.auto.length})
      </button> :
      <>
        <button id="queue" disabled={!planned||planningOnly(b)} onClick={()=>queue(false)}><ListOrdered/>Run in order</button>
        <button id="parallel" className="run-parallel" disabled={!planned||planningOnly(b)} onClick={()=>queue(true)}><Play/>Run parallel</button>
      </>}
    <button className="icon mobile-only" title="Open coordinator" onClick={()=>{select(null);document.getElementById('inspector')?.scrollIntoView()}}><PanelRight/></button>
  </div></>
}

function Modal({children,close,title,id}:{children:ReactNode,close:()=>void,title:string,id:string}){
  const dialog=useRef<HTMLDialogElement>(null)
  useEffect(()=>{
    const el=dialog.current!
    el.showModal()
    return ()=>el.close()
  },[])
  return <dialog id={id} ref={dialog} onCancel={close} className="orbit-modal" aria-label={title}>
    <div className="row spread modal-bar"><h2>{title}</h2><button className="ghost icon" title="Close" onClick={close}><X/></button></div>
    {children}
  </dialog>
}

// Only the opaque job ID survives a reload. Project data comes from the live snapshot.
const importKey='orbit.pendingImport'
function rememberImport(id:string){
  try{
    if(id)sessionStorage.setItem(importKey,id)
    else sessionStorage.removeItem(importKey)
  }catch{ /* Storage may be unavailable in an embedded browser. */ }
}
function RepositoryImport(){
  const {db,online,send,notify,importOpen,setImportOpen}=useOrbit()
  const [id,track]=useState(()=>{
    try{return sessionStorage.getItem(importKey)||''}catch{return ''}
  })
  const [submitting,setSubmitting]=useState(false)
  const [error,setError]=useState('')
  const [slow,setSlow]=useState(false)
  const imports=db.imports||[]
  const job=imports.find(item=>item.id===id)
  const ready=job?.status==='ready'&&db.boards.some(board=>board.name===job.name)
  const pending=submitting||!!id
  useEffect(()=>{
    if(!id)return
    const timer=setTimeout(()=>setSlow(true),45000)
    return ()=>{clearTimeout(timer);setSlow(false)}
  },[id])
  useEffect(()=>{
    if(!id||!online||(!ready&&job?.status!=='failed'))return
    rememberImport('')
    track('')
    if(ready){
      setImportOpen(false)
      setError('')
      send('switch',{name:job.name})
      notify('Imported '+job.name)
    }else{
      const reason=job.error||'Import failed. Check the repository URL and GitHub access on your PC.'
      setError(reason)
      if(!importOpen)notify(reason)
    }
  },[id,online,ready,job?.status,job?.name,job?.error])
  async function submit(event:FormEvent<HTMLFormElement>){
    event.preventDefault()
    if(pending||!online)return
    const form=new FormData(event.currentTarget)
    const url=String(form.get('url')).trim(), name=String(form.get('name')).trim()
    if(!/^https:\/\/github\.com\/[A-Za-z\d-]{1,39}\/[A-Za-z\d_.-]{1,104}\/?$/.test(url)||/(?:github_pat_|gh[pousr]_)/i.test(url)){
      setError('Use the HTTPS repository address, such as https://github.com/owner/repo. Remove credentials, query strings and file paths.')
      return
    }
    if(/[\\/:*?"<>|@%=#]|\.$|\b(?:github_pat_|gh[pousr]_|bearer\s|www\.|github\.com\b)/i.test(name)){
      setError('Use a display name without URLs, paths or credentials.')
      return
    }
    setError('')
    setSubmitting(true)
    const result=await send('importGitHub',{url,name})
    setSubmitting(false)
    if(!result?.id){
      setError(result?.error||'Import unconfirmed. Check recent imports and your PC connection before retrying.')
      return
    }
    rememberImport(result.id)
    track(result.id)
  }
  if(!importOpen)return pending?<button className="import-progress" onClick={()=>setImportOpen(true)}>
    <FolderGit2/>Importing {job?.name||'repository'}…
  </button>:null
  return <Modal title="Import from GitHub" id="github-import" close={()=>setImportOpen(false)}>
    <form className="stack" onSubmit={submit} autoComplete="off">
      <p>ORBIT clones the repository on your PC. The new project appears automatically in the owner’s Studio dashboard.</p>
      <label>GitHub repository URL<input type="url" required autoFocus id="github-url" name="url" maxLength={512}
        disabled={pending} placeholder="https://github.com/owner/repo" spellCheck={false} autoCapitalize="none"/></label>
      <label>Display name <small>(optional)</small><input id="github-name" name="name" disabled={pending}
        placeholder="Defaults to repository name" maxLength={80}/></label>
      <small>Private repositories use Git Credential Manager on your PC. Never paste passwords or tokens here.</small>
      <div className="import-note"><ShieldCheck/><span>{planningHelp}</span></div>
      {!online&&<small className="gold" role="status">Waiting for the PC to reconnect…</small>}
      {pending&&<p role="status" className="green">{submitting?'Requesting import…':job?.status==='cloning'?'Cloning '+job.name+'…':'Waiting for the project to appear…'} You can close this window.</p>}
      {slow&&!job&&online&&<button type="button" onClick={()=>{rememberImport('');track('')}}>Stop tracking this request</button>}
      {error&&<p className="red" role="alert">{error}</p>}
      <button className="primary" type="submit" disabled={pending||!online}><FolderGit2/>Import repository</button>
    </form>
    {imports.length>0&&<div className="recent-imports stack"><h3>Recent imports</h3>
      {imports.slice(0,8).map(item=><div key={item.id}>
        <div className="row spread"><b>{item.name}</b><small className={item.status==='ready'?'green':item.status==='failed'?'red':'gold'}>{item.status}</small></div>
        {item.status==='failed'&&item.error&&<small>{item.error}</small>}
      </div>)}
    </div>}
  </Modal>
}

type EditState={id?:string,parent?:string,profile?:string}
function Editor({draft,close}:{draft:EditState,close:()=>void}){
  const {b,db,send,select,setView}=useOrbit()
  const task=b.tasks.find((t:any)=>t.id===draft.id)||draft
  const options=b.tasks.filter((t:any)=>t.id!==draft.id)
  const [busy,setBusy]=useState(false)
  async function save(e:FormEvent<HTMLFormElement>){
    e.preventDefault()
    const form=new FormData(e.currentTarget)
    setBusy(true)
    const result=await send(draft.id?'edit':'add',{...Object.fromEntries(form),id:draft.id,depends:form.getAll('depends')})
    setBusy(false)
    if(result){
      close()
      setView('map')
      select(draft.id || result.id || null)
    }
  }
  return <Modal id="modal" close={close} title={draft.id?'Edit and replan':'New task'}>
    <form id="editor" className="stack" onSubmit={save}>
      <label>Task title<input autoFocus id="title" name="title" defaultValue={task.title} required maxLength={studio?240:12000} placeholder="What needs to change?"/></label>
      <label>Instructions<textarea id="detail" name="detail" defaultValue={task.detail} maxLength={12000} rows={4} placeholder="Describe the goal and constraints"/></label>
      <div className="row">
        <label className="space">Agent profile<select name="profile" defaultValue={task.profile||'Developer'}>
          {workerProfiles(db).map((p:any)=><option key={p.name} value={p.name}>{p.name} · {p.role}</option>)}
        </select></label>
        <label>Priority<input type="number" min={-10} max={100} name="priority" defaultValue={task.priority??0} required title="Higher numbers run first"/></label>
      </div>
      <label>File scope<input name="scope" defaultValue={task.scope} placeholder="Relative files or folders, separated by commas"/></label>
      <label>Acceptance criteria<textarea name="criteria" rows={2} defaultValue={task.criteria} placeholder="How should the agent verify the result?"/></label>
      {!!options.length && <>
        <label>Parent task<select name="parent" defaultValue={task.parent||''}>
          <option value="">None</option>
          {options.map((t:any)=><option key={t.id} value={t.id}>{t.title}</option>)}
        </select></label>
        <fieldset><legend>Run after</legend>
          {options.map((t:any)=><label className="row" key={t.id}>
            <input type="checkbox" name="depends" value={t.id} defaultChecked={task.depends?.includes(t.id)}/>{t.title}
          </label>)}
        </fieldset>
      </>}
      <div className="row end"><button type="button" onClick={close}>Cancel</button><button className="primary" disabled={busy}>{draft.id?'Save and replan':'Save task'}</button></div>
    </form>
  </Modal>
}

type DeployState={id:string,profile:string}
function Deployment({draft,close}:{draft:DeployState,close:()=>void}){
  const {b,db,send}=useOrbit()
  const [name,setName]=useState(draft.profile)
  const [busy,setBusy]=useState(false)
  const [id,setId]=useState(draft.id)
  const task=b.tasks.find((t:any)=>t.id===id)
  const profile=workerProfiles(db).find((p:any)=>p.name===name)
  const [text,setText]=useState('')
  async function run(op:string){
    if(planningOnly(b))return
    setBusy(true)
    const result=await send(op,{id,profile:name,text})
    setBusy(false)
    if(result)close()
  }
  return <Modal id="deploy" close={close} title="Assign agent">
    <div className="stack">
      <label>Task<select value={id} onChange={e=>setId(e.target.value)}>
        <option value="">Choose a task</option>
        {b.tasks.map((t:any)=><option key={t.id} value={t.id}>{t.title}</option>)}
      </select></label>
      <label>Profile<select value={name} onChange={e=>setName(e.target.value)}>
        {workerProfiles(db).map((p:any)=><option key={p.name} value={p.name}>{p.name} · {p.role}</option>)}
      </select></label>
      {profile && <>
        <p>{workerLabel(db,task,profile)}<br/>
        {profile.role==='Builder'?'This agent can edit files in an isolated worktree. '+policy(b):'This agent has read-only access.'}</p>
        <label>Focus for immediate deployment<textarea rows={3} value={text} onChange={e=>setText(e.target.value)} placeholder="Optional instructions for this run"/></label>
      </>}
      <div className="row end">
        {!studio&&<button disabled={!task||!profile||busy} title="Save this profile for the next queue" onClick={()=>run('assign')}>Assign only</button>}
        <button className="primary" disabled={!task||!profile||busy||planningOnly(b)} onClick={()=>run('deploy')}><Rocket/>Deploy now</button>
      </div>
    </div>
  </Modal>
}

function Chat(){
  const {b,send,openRun,setView}=useOrbit()
  const [saving,setSaving]=useState(false)
  const [auto,setAuto]=useState(false)
  const [text,setText]=useState('')
  const [busy,setBusy]=useState(false)
  const history=useRef<HTMLDivElement>(null)
  const plan=b.runs.find((r:any)=>r.live && r.role==='Coordinator')
  useEffect(()=>{
    const el=history.current
    if(el)el.scrollTop=el.scrollHeight
  },[b.chat.length,plan?.id,studio?b.chat.at(-1)?.text:null])
  async function submit(e:FormEvent<HTMLFormElement>){
    e.preventDefault()
    if(planningOnly(b)||!text.trim() || plan || busy || saving)return
    if(auto && !confirm('Start the proposed plan automatically in '+b.name+'? '+policy(b)))return
    setBusy(true)
    if(await send('chat',{text,auto}))setText('')
    setBusy(false)
  }
  return <>
    <CoordinatorSettings locked={busy||planningOnly(b)} onPending={setSaving}/>
    <div ref={history} className="history" role="log" aria-label="Coordinator conversation">
      {planningOnly(b)&&<div className="stack"><p className="gold">{verificationHint(b)}</p><button id="verification-chat" onClick={()=>setView('settings')}>Open verification settings</button></div>}
      {!planningOnly(b)&&!b.chat.length && <motion.div initial={{opacity:0,y:8}} animate={{opacity:1,y:0}} className="welcome">
        <div className="welcome-icon"><Bot/></div>
        <h2>What should we build?</h2>
        <p>Describe the outcome you want. I’ll break it into tasks, suggest agents and flag what needs to happen first.</p>
        <span className="label muted">Start a conversation</span>
        {['Explore this project','Plan a new feature','Review recent changes'].map((title,i)=>
          <button key={title} className="spread" onClick={()=>{
            setText(['Summarize this project and explain where to start.','Plan the following feature and identify which tasks can run in parallel. ','Review recent changes and summarize any risks.'][i])
            document.getElementById('message')?.focus()
          }}>{title}<ArrowRight/></button>)}
      </motion.div>}
      {b.chat.map((m:any,i:number)=><div key={i} className="message">
        <b className={m.who==='You'?'blue':'green'}>{m.who}</b><p>{m.text}</p>
      </div>)}
      {plan && <button className="row gold" onClick={()=>openRun(plan.id)}><Activity/>Coordinator working<ChevronRight/></button>}
    </div>
    <form id="chat" className="stack" onSubmit={submit}>
      <label className="row"><input type="checkbox" disabled={planningOnly(b)} checked={auto} onChange={e=>setAuto(e.target.checked)}/>Start proposed tasks automatically</label>
      <div className="composer">
        <textarea required id="message" rows={3} placeholder="Give the coordinator a goal…" maxLength={studio?6000:12000}
          value={text} onChange={e=>setText(e.target.value)} disabled={busy||planningOnly(b)}
          onKeyDown={e=>{if(e.key==='Enter' && !e.shiftKey && !e.nativeEvent.isComposing){e.preventDefault();e.currentTarget.form?.requestSubmit()}}}/>
        <div className="row spread"><small>{auto?'Auto-start enabled':'Review before running'}</small>
          <button className="primary icon" title="Send message" disabled={planningOnly(b)||busy||saving||!!plan||!text.trim()}><ArrowUp/></button>
        </div>
      </div>
    </form>
  </>
}

function RunRow({run:r}:{run:any}){
  const {b,openRun,send}=useOrbit()
  const verified=!r.live && r.status==='Succeeded' && r.role==='Builder' && typeof r.merge==='string' && r.merge.trim() &&
    r.mode==='verified' && r.checkStatus==='passed' && r.reviewStatus==='passed'
  return <div className="row run-wrap">
    <button className="run" onClick={()=>openRun(r.id)} title={r.action||'Open report'}>
      <span className="row">
        <Bot size={16}/>
        <b className="truncate">{r.profile||r.role}</b>
        {r.model&&<small className="muted truncate" title={modelName(r.model)+' · '+effortName(r.model,r.effort)}>
          {modelName(r.model).replace(/^gpt-[\d.]+-astra$/,'Astra')} · {effortName(r.model,r.effort)}
        </small>}
        <span className="space"/>
        <span className="truncate" style={{color:tone(r.status)}}
          title={verified?'Tests and independent review passed for merge '+r.merge.trim().slice(0,10):undefined}>
          {verified?'Verified':r.live && r.phase || r.status}
        </span>
      </span>
      <span className="truncate muted">{b.tasks.find((t:any)=>t.id===r.task)?.title||r.model}</span>
    </button>
    {r.live && <button className="icon danger" title={'Stop '+(r.profile||r.role)} onClick={()=>{
      if(confirm('Stop this run?'))send('stop',{id:r.id})
    }}><Square/></button>}
  </div>
}

function LiveFeed(){
  const {b,db,openRun,select,setView}=useOrbit()
  const active=db.boards.flatMap((board:any)=>board.runs).filter((r:any)=>r.live).length
  const [shut,setShut]=useState(false)
  const runs=[...b.runs].sort((a,c)=>Number(c.live)-Number(a.live))
  return <div className={'feed'+(shut?' closed':'')}>
    <section>
      <div className="row feed-bar">
        <button className="ghost icon" title={shut?'Expand activity':'Collapse activity'} onClick={()=>setShut(!shut)}>
          {shut?<ChevronRight/>:<ChevronDown/>}
        </button>
        <Terminal/><h2>Execution trace</h2>
        <span className="space"/>
        <button className="ghost" onClick={()=>setView('timeline')}>Timeline<ArrowRight/></button>
      </div>
      <div id="trace">
        {b.events.length ? b.events.map((ev:any,i:number)=><button key={ev.seq||i} className="trace-line"
          onClick={()=>ev.run?openRun(ev.run):b.tasks.some((t:any)=>t.id===ev.task)?select(ev.task):setView('timeline')} title={ev.msg}>
          <time>{new Date(ev.time).toTimeString().slice(0,8)}</time><b className="truncate">{ev.title}</b><span className="truncate">{ev.msg}</span>
        </button>):<div className="empty row"><Activity/>Commands and results will appear here.</div>}
      </div>
    </section>
    <section>
      <div className="row feed-bar">
        <Users/><h2>Agent runs</h2>
        <span className="space"/>
        <button className="ghost" title="View resource usage" onClick={()=>setView('resources')}>{active} / {db.slots} slots<ArrowRight/></button>
      </div>
      <div id="runs">
        {runs.length ? runs.map(r=><RunRow key={r.id} run={r}/>):<div className="empty row"><Clock3/>No agents deployed yet.</div>}
      </div>
    </section>
  </div>
}

function Details({task:t,edit,deploy}:{task:any,edit:(draft:EditState)=>void,deploy:(d:DeployState)=>void}){
  const {b,db,select,send}=useOrbit()
  const tasks=b.tasks
  const index=tasks.indexOf(t)
  const runs=b.runs.filter((r:any)=>r.task===t.id)
  const running=runs.some((r:any)=>r.live)
  const done=t.status==='Succeeded'
  const move=(target:number)=>send('move',{id:t.id,target:tasks[target].id})
  return <motion.div key={t.id} initial={{opacity:0,x:8}} animate={{opacity:1,x:0}} className="task-info stack">
    <div className="row">
      <span className="label" style={{color:tone(t.status)}}>{t.status}</span>
      <span className="space"/>
      <button className="icon ghost" title="Move earlier" disabled={studio||!index} onClick={()=>move(index-1)}><ArrowUp/></button>
      <span className="mono muted">{index+1} / {tasks.length}</span>
      <button className="icon ghost" title="Move later" disabled={studio||index===tasks.length-1} onClick={()=>move(index+1)}><ArrowDown/></button>
    </div>
    <h2>{t.title}</h2>
    {t.detail && <p>{t.detail}</p>}
    {!studio&&<div className="row task-actions">
      <button disabled={running} onClick={()=>edit({id:t.id})}><PencilLine/>Edit</button>
      <button disabled={running} onClick={()=>send(done?'reset':'done',{id:t.id})}><CircleCheck/>{done?'Reopen':'Mark done'}</button>
      <button className="icon danger" disabled={running} title="Remove task" onClick={async()=>{
        if(confirm('Remove this task?') && await send('remove',{id:t.id}))select(null)
      }}><Trash2/></button>
    </div>}
    <div className="assignment stack">
      <div className="row"><Bot/><b>{t.profile}</b><span className="space"/><small>Priority {t.priority}</small></div>
      <small>{workerLabel(db,t,workerProfiles(db).find((p:any)=>p.name===t.profile))}</small>
      <button className="primary" disabled={planningOnly(b)} onClick={()=>deploy({id:t.id,profile:t.profile})}><Rocket/>Assign or deploy agent</button>
    </div>
    {t.scope && <div><h3>File scope</h3><p>{t.scope}</p></div>}
    {runs.filter(r=>r.live&&r.workingFiles?.length).map(r=><div key={r.id}><h3>Changed files · {r.profile}</h3><p className="mono">{r.workingFiles.join('\n')}</p></div>)}
    {t.criteria && <div><h3>Acceptance criteria</h3><p>{t.criteria}</p></div>}
    {[
      ['Parent',tasks.filter((a:any)=>a.id===t.parent)],
      ['Depends on',tasks.filter((a:any)=>t.depends?.includes(a.id))],
      ['Subtasks',tasks.filter((a:any)=>a.parent===t.id)],
    ].map(([label,links])=>links.length>0 && <div key={label} className="stack">
      <h3>{label}</h3>
      {links.map((a:any)=><button key={a.id} onClick={()=>select(a.id)}>
        <span style={{color:tone(a.status)}}>{a.status}</span><span className="truncate">{a.title}</span><ChevronRight/>
      </button>)}
    </div>)}
    <button onClick={()=>edit({parent:t.id})}><CirclePlus/>Add subtask</button>
    {!!runs.length && <div><h3>Run history</h3>{runs.map((r:any)=><RunRow key={r.id} run={r}/>)}</div>}
  </motion.div>
}

function Workspace({edit,deploy}:{edit:(s:EditState)=>void,deploy:(d:DeployState)=>void}){
  const {b,selected,select,setView,notify}=useOrbit()
  const task=b.tasks.find((t:any)=>t.id===selected)
  const last=useRef<string>(null)
  useEffect(()=>{
    if(task){
      last.current=task.id
      if(matchMedia('(max-width: 930px)').matches)document.getElementById('inspector')?.scrollIntoView()
    }
  },[task?.id])
  const openChat=()=>{
    if(planningOnly(b)){setView('settings');return}
    select(null)
    requestAnimationFrame(()=>document.getElementById('message')?.focus())
  }
  return <>
    <div className="map-column">
      <MapBar/>
      <MissionMap onChat={openChat} onSettings={()=>setView('agents')}
        onNew={profile=>edit({profile})} onDeploy={(id,profile)=>planningOnly(b)?notify(verificationHint(b)):deploy({id,profile})}/>
      <LiveFeed/>
    </div>
    <aside id="inspector">
      <div className="inspector-tabs row">
        <button aria-pressed={!task} onClick={openChat}><MessageSquare/>Coordinator</button>
        <button aria-pressed={!!task} disabled={!b.tasks.length} onClick={()=>select(b.tasks.find((t:any)=>t.id===last.current)?.id || b.tasks[0]?.id)}><FileText/>Task details</button>
      </div>
      <div className={'chat-area'+(task?' concealed':'')}><Chat/></div>
      {task && <Details task={task} edit={edit} deploy={deploy}/>}
    </aside>
  </>
}

function Shell(){
  const {view,b}=useOrbit()
  const [draft,edit]=useState<EditState|null>(null)
  const [deployment,deploy]=useState<DeployState|null>(null)
  useEffect(()=>{edit(null);deploy(null)},[b.name])
  return <div className="orbit">
    <Topbar onNew={()=>edit({})}/>
    <Rail/>
    <RepositoryImport/>
    <main key={b.name} className={view==='map'?'workspace':'extras'}>
      {view==='map'?<Workspace edit={edit} deploy={deploy}/>:<Extras/>}
    </main>
    {draft && <Editor draft={draft} close={()=>edit(null)}/>}
    {deployment && <Deployment draft={deployment} close={()=>deploy(null)}/>}
  </div>
}
createRoot(document.getElementById('root')!).render(<MotionConfig reducedMotion="user"><Provider><Shell/></Provider></MotionConfig>)
