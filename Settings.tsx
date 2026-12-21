import {useState} from 'react'
import {Bot,Plus,FolderGit2,ShieldCheck,ArrowUpRight,Save} from 'lucide-react'
import {Heading,useOrbit} from './client'
import {GitHub} from './GitHub.tsx'

function field(label:string,name:string,value:any,min=0,max=1440){
 return <label>{label}<input type="number" required name={name} defaultValue={value} min={min} max={max}/></label>
}
export function Profiles(){
 const {db,b,send,notify}=useOrbit()
 const [selected,choose]=useState('Developer')
 const p=db.profiles.find(a=>a.name===selected)||{name:'',model:'',role:'Builder'}
 const [model,override]=useState(p.model)
 const switchTo=(name:string)=>{choose(name);override(db.profiles.find(p=>p.name===name)?.model||'')}
 async function save(e:any){
  e.preventDefault()
  const data=Object.fromEntries(new FormData(e.target))
  if(await send('profile',{...data,name:p.name||data.name,minutes:Number(data.minutes),enforce:!!data.enforce,model,effort:model?data.effort:''})){
   notify('Profile saved');choose(p.name||data.name)
  }
 }
 return <><Heading caption="Profiles apply across projects. Drag a worker from the mission map onto a task to deploy it.">Agent profiles</Heading>
 <div className="settings-grid">
  <div className="stack">{db.profiles.map(a=><button className="role-line" aria-pressed={a.name===selected} key={a.name} onClick={()=>switchTo(a.name)}><Bot/><span>{a.name}<small>{a.role} · {a.model||db.model} / {a.effort||db.effort}</small></span><i>{b.runs.filter(r=>r.live&&r.profile===a.name).length||''}</i></button>)}
   <button onClick={()=>switchTo('')}><Plus/>New profile</button></div>
  <form className="panel stack" key={selected} onSubmit={save}>
   <h2>{p.name||'New profile'}</h2>
   {!p.name&&<><label>Name<input name="name" required maxLength={60}/></label><label>Role<select name="role"><option>Builder</option><option>Reviewer</option><option>Researcher</option></select></label></>}
   <p>{p.role==='Builder'?'Workspace writes within an isolated Git worktree.':'Read-only access. Reviewers inspect the assigned worktree.'}</p>
   <div className="pair"><label>Model<select value={model} onChange={e=>override(e.target.value)}><option value="">Use header defaults</option>{db.models.map(m=><option key={m.name}>{m.name}</option>)}</select></label>
    <label>Effort<select key={model} name="effort" disabled={!model} defaultValue={p.effort||'low'}>{model?db.models.find(m=>m.name===model)?.levels.map(l=><option key={l} value={l}>{l==='low'?'Lite':l}</option>):<option>{db.effort}</option>}</select></label></div>
   <label>Instructions<textarea name="prompt" defaultValue={p.prompt} rows={6} required maxLength={10000}/></label>
   <label>Default file scope<input name="scope" defaultValue={p.scope} placeholder="src/ui, tests/ui"/></label>
   <small>Relative file or folder paths for scheduling. This does not restrict filesystem access.</small>
   {(!p.name||p.role==='Builder')&&<label className="row"><input type="checkbox" name="enforce" defaultChecked={p.enforce}/>Block merges outside the profile scope</label>}
   {field('Runtime in minutes · 0 inherits project','minutes',p.minutes||0)}
   <button className="primary"><Save/>Save profile</button>
  </form>
 </div></>
}
function LocalSync(){
 const {b,send}=useOrbit()
 const sync=b.localSync
 const [busy,setBusy]=useState(false)
 async function syncNow(){
  setBusy(true)
  try{await send('syncNow')}finally{setBusy(false)}
 }
 return <section className="panel stack local-pair">
  <div className="row">
   <h2><FolderGit2/>Local Git sync</h2>
   <strong className="local-sync" data-state={sync.state}>{sync.state}</strong>
   <div className="space"/>
   <button onClick={syncNow} disabled={busy||sync.state==='checking'}>{busy?'Syncing…':'Sync now'}</button>
  </div>
  <div className="pair">
   <div>Current project · <code>{sync.branch} {sync.head?.slice(0,8)}</code></div>
   <div>Paired project · <code>{sync.peerBranch} {sync.peerHead?.slice(0,8)}</code><small>{sync.peer}</small></div>
  </div>
  <p role="status">{sync.message}</p>
  <small>Only commits sync between these branches. Commit your local edits to share them.{sync.checked>0&&' Last checked '+new Date(sync.checked).toLocaleString()}</small>
 </section>
}
export function Settings(){
 const {db,b,send,notify}=useOrbit()
 const [mode,choose]=useState(b.mode)
 async function save(e:any){
  e.preventDefault()
  const d:any=Object.fromEntries(new FormData(e.target))
  for(const name of ['slots','globalSlots','budget','stall','minutes','retries'])d[name]=Number(d[name])
  d.autoRepair=!!d.autoRepair
  if((d.setup!==b.setup||d.check!==b.check)&&!confirm('Trust these local commands? They run in a workspace-write sandbox and can execute project code.'))return
  if(await send('config',d))notify('Execution settings saved')
 }
 async function add(e:any){
  e.preventDefault()
  const data=Object.fromEntries(new FormData(e.target))
  if(data.init&&!confirm('If Git is absent, create a local repository and an empty initial commit? No files will be staged.'))return
  const result=await send('project',{...data,init:!!data.init})
  if(result)send('switch',{name:result.name})
 }
 return <><Heading caption="Configure execution rules for this workspace. Changes apply to new work.">Project settings</Heading>
 {b.localSync&&<LocalSync key={b.name}/>}
 <div className="settings-grid flip">
 <form className="panel stack" id="execution" onSubmit={save}>
  <h2><ShieldCheck/> Integration policy</h2>
  <label>Merge mode<select name="mode" value={mode} onChange={e=>choose(e.target.value)}>
   <option value="manual">Manual approval</option><option value="verified">Verified automatic</option><option value="direct">Direct automatic</option></select></label>
  <p>{mode==='manual'?'Review the proposed diff before merging. Configured tests run on approval.':mode==='verified'?'A combined build must pass the test command and a separate read-only review.':'Merge after Git checks only. Tests and independent review are skipped.'}</p>
  <label>Setup command<input name="setup" defaultValue={b.setup} placeholder="Optional · local dependency setup"/></label>
  <label>Combined test command<input name="check" defaultValue={b.check} required={mode==='verified'} placeholder="Example · npm test"/></label>
  <small>Use trusted, noninteractive, sandbox-compatible commands. Never start a desktop game. Setup runs per worktree.</small>
  <h2>Scheduling</h2>
  <div className="pair">
   {field('Project slots','slots',b.slots,1,16)}{field('Global slots','globalSlots',db.slots,1,16)}
   {field('Runtime · min','minutes',b.minutes,1)}{field('Stall timeout · min','stall',b.stall,1)}
   {field('Maximum retries','retries',b.retries,0,5)}{field('Token limit · 0 unlimited','budget',b.budget,0,1e10)}
  </div>
  <label className="row"><input type="checkbox" name="autoRepair" defaultChecked={b.autoRepair}/>Return failed checks to the builder for repair</label>
  <label>Runtime across projects<select name="backend" defaultValue={db.backend}>
   <option value="auto">Automatic · App Server with CLI fallback</option><option value="app-server">Persistent App Server</option><option value="cli">Codex CLI</option>
  </select></label>
  <button className="primary"><Save/>Save execution settings</button>
 </form>
 <div className="stack">
  <div className="panel stack"><h2><FolderGit2/> {b.name}</h2><code>{b.root}</code>
  </div>
  <GitHub/>
  <form className="panel stack" onSubmit={add}><h2>Add local project</h2>
   <label>Project folder<input name="root" placeholder="Absolute folder path" required/></label>
   <label>Display name<input name="name" placeholder="Defaults to folder name"/></label>
   <label className="row"><input type="checkbox" name="init"/>Initialize Git if needed</label>
   <p>Commit selected files before starting work. Only tracked files appear in a new worktree.</p>
   <button><Plus/>Add project</button>
  </form>
  <div className="panel stack"><h2>Coordinator session</h2><p>Start fresh without changing your tasks or saved run reports.</p>
   <button onClick={()=>confirm('Clear chat and begin a new thread?')&&send('fresh')}>New conversation</button></div>
 </div></div></>
}
