import {useEffect,useState} from 'react'
import {Bot,Plus,FolderGit2,ShieldCheck,ArrowUpRight,Save} from 'lucide-react'
import {Heading,useOrbit,modelName,effortName,confirmWorker,ImportButton,planningHelp} from './client'
import {GitHub} from './GitHub.tsx'

function field(label:string,name:string,value:any,min=0,max=1440){
 return <label>{label}<input type="number" required name={name} defaultValue={value} min={min} max={max}/></label>
}
function profileLabel(db:any,p:any){
 const choice=p.role==='Coordinator'?db.coordinator:p
 const model=choice?.model||db.model
 return modelName(model)+' / '+effortName(model,choice?.effort||db.effort)
}
export function Profiles(){
 const {db,b,send,notify}=useOrbit()
 const [selected,choose]=useState('Developer')
 const p=db.profiles.find(a=>a.name===selected)||{name:'',model:'',role:'Builder'}
 const [model,override]=useState(p.model||'')
 const coordinator=p.role==='Coordinator'
 const models=(db.models||[]).filter(m=>m.levels?.length)
 const levels=models.find(m=>m.name===model)?.levels||[]
 const switchTo=(name:string)=>{choose(name);override(db.profiles.find(p=>p.name===name)?.model||'')}
 async function save(e:any){
  e.preventDefault()
  const data=Object.fromEntries(new FormData(e.target))
  if(!coordinator&&model&&!levels.includes(data.effort))return notify('Choose a supported model and effort.')
  const choice=coordinator?{}:{model,effort:model?data.effort:''}
  if(await send('profile',{...data,name:p.name||data.name,minutes:Number(data.minutes),enforce:!!data.enforce,...choice})){
   notify('Profile saved');choose(p.name||data.name)
  }
 }
 return <><Heading caption="Profiles apply across projects. Drag a worker from the mission map onto a task to deploy it.">Agent profiles</Heading>
 <div className="settings-grid">
  <div className="stack">{db.profiles.map(a=><button className="role-line" aria-pressed={a.name===selected} key={a.name} onClick={()=>switchTo(a.name)}><Bot/><span>{a.name}<small>{a.role} · {profileLabel(db,a)}</small></span><i>{b.runs.filter(r=>r.live&&r.profile===a.name).length||''}</i></button>)}
   <button onClick={()=>switchTo('')}><Plus/>New profile</button></div>
  <form className="panel stack" key={selected} onSubmit={save}>
   <h2>{p.name||'New profile'}</h2>
   {!p.name&&<><label>Name<input name="name" required maxLength={60}/></label><label>Role<select name="role"><option>Builder</option><option>Reviewer</option><option>Researcher</option></select></label></>}
   <p>{p.role==='Builder'?'Workspace writes within an isolated Git worktree.':'Read-only access. Reviewers inspect the assigned worktree.'}</p>
   {coordinator?<p>{profileLabel(db,p)} · Change the model and effort in the Coordinator pane on the mission map.</p>:
   <div className="pair"><label>Model<select value={model} onChange={e=>{
    if(confirmWorker(model||db.model,e.target.value||db.model))override(e.target.value)
   }}><option value="">Use header defaults</option>{models.map(m=><option key={m.name} value={m.name}>{modelName(m.name)}</option>)}</select></label>
    <label>Effort<select key={model} name="effort" disabled={!model} defaultValue={levels.includes(p.effort)?p.effort:levels[0]}>
     {model?levels.map(l=><option key={l} value={l}>{effortName(model,l)}</option>):<option>{effortName(db.model,db.effort)}</option>}
    </select></label></div>}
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
const starterSuites=[
 {id:'bootstrap-node',label:'Node built-in tests',reason:'Use the Node test runner for the first JavaScript tests.'},
 {id:'bootstrap-python',label:'Python unittest',reason:'Use unittest discovery for the first Python tests.'}
]
const statusLabels={scanning:'Detecting tests',none:'No suite detected',configured:'Configured',checking:'Testing',passed:'Passed',failed:'Failed',stale:'Needs review'}

export function Verification(){
 const {b,online,send}=useOrbit()
 const [draft,pick]=useState('')
 const [pending,setPending]=useState('')
 const [error,setError]=useState('')
 const {status,selected='',options=[],message}=b.verification||{}
 const custom=!selected&&(b.mode==='verified'||b.hasCustomCheck||!!b.check||!!b.setup)
 const approved=custom&&b.mode==='verified'&&(b.canRun===true||!!b.check?.trim())
 const starters=status==='none'&&b.mode==='manual'&&!custom&&!options.some(option=>!option.id.startsWith('bootstrap-'))
 const suites=options.filter(option=>!option.id.startsWith('bootstrap-')||option.id===selected||starters)
 if(starters)for(const suite of starterSuites){
  if(!suites.some(option=>option.id===suite.id))suites.push(suite)
 }
 const applied=suites.find(option=>option.id===selected)||starterSuites.find(option=>option.id===selected)
 const current=applied?.label||selected||(custom?'Custom settings':'No test suite')
 const choice=suites.find(option=>option.id===draft)||suites.find(option=>option.id===selected)
 const bootstrap=choice?.id.startsWith('bootstrap-')
 const setupTask=selected.startsWith('coordinator-')&&b.tasks.find(t=>t.id===b.verification?.taskId&&t.profile==='Developer'&&t.status==='Planned')
 const busy=!!pending||status==='scanning'||status==='checking'
 const disabled=busy||!online
 useEffect(()=>{pick('');setError('')},[selected,b.name])
 async function request(action:'select'|'scan'|'test'|'assist'|'create'){
  if(disabled)return
  if(action==='select'){
   if(!choice)return
   if((custom||selected||b.mode==='direct')&&!confirm('Replace the current merge and test settings for '+b.name+' with verified automatic merges using '+choice.label+'?'))return
  }
  setError('')
  setPending(action)
  const result=action==='create'?await send('deploy',{id:setupTask.id,profile:'Developer'}):await send('verification',action==='select'?{action,id:choice.id}:{action})
  setPending('')
  if(!result)setError('Could not confirm the request. Check the latest test status before retrying.')
  else if(action==='scan')pick('')
 }
 return <section className="panel stack" id="verification" aria-label="Project verification" aria-busy={busy}>
  <div className="row spread">
   <h2 className="row"><ShieldCheck/>Project verification</h2>
   <span id="verification-status" role="status" className={status==='passed'?'green':status==='failed'?'red':'gold'}>
    {pending?'Sending request…':statusLabels[status]||(custom?'Custom':'Not scanned')}
   </span>
  </div>
  <div className="verify-grid">
   <div className="stack">
    <b>{current}</b>
    <p>{message||(custom?'Your custom settings stay in place until you apply a replacement.':'ORBIT scans tracked files without running project code. When no checks are configured, it applies the recommended suite.')}</p>
    <div className="row verify-actions">
     {starters&&<button className="primary" id="verification-assist" disabled={disabled} onClick={()=>request('assist')}>Ask coordinator</button>}
     {setupTask&&<button className="primary" id="verification-create" disabled={disabled} onClick={()=>request('create')}>Create &amp; verify tests</button>}
     <button id="verification-scan" disabled={disabled} onClick={()=>request('scan')}>Detect tests</button>
     <button id="verification-test" disabled={disabled||(!selected&&!approved)||status==='stale'} onClick={()=>request('test')}>Test now</button>
    </div>
    <small>Test now runs the {approved?'approved custom check':'applied ORBIT suite'} in a sandbox. ORBIT prepares supported public npm packages and Python wheels automatically in isolated environments. Private registries, native builds and missing runtimes may require setup on the PC.</small>
    {starters&&<small>Ask coordinator uses your coordinator model to plan a test task. You choose when to start it.</small>}
   </div>
   <div className="stack">
    {suites.length>0?<><div className="row verify-choice">
     <label className="space">Test suite<select id="verification-choice" disabled={disabled} value={choice?.id||''} onChange={e=>pick(e.target.value)}>
      <option value="" disabled>Choose a suite</option>
      {suites.map(option=><option key={option.id} value={option.id}>{option.label}</option>)}
     </select></label>
     <button className="primary" id="verification-apply" disabled={disabled||!choice||(choice.id===selected&&status!=='stale')} onClick={()=>request('select')}>Apply</button>
    </div>
    {choice?.reason&&<small>{choice.reason}</small>}
    {(bootstrap||starters)&&<p>Choose a test runner, apply it, then ask the coordinator to write the first tests. At least one test must run and the suite must pass before merging.</p>}
    <small>Applying a suite enables automatic merges after tests and independent review pass.</small></>:
    <p>{custom?'Detect tests to see available ORBIT suites. Applying one replaces your custom configuration.':'Verified merges require passing tests and independent review. Detect tests to find a suite or choose a runner for your first tests.'}</p>}
   </div>
  </div>
  {!online&&<small className="gold">Waiting for the PC to reconnect…</small>}
  {error&&<small className="red" role="alert">{error}</small>}
 </section>
}

export function Publishing(){
 const {b,send,notify,setView,view}=useOrbit()
 const [busy,setBusy]=useState(false)
 const cfg=b.publishing
 const locked=busy||b.mode!=='verified'||b.runs.some(r=>r.live)
 async function change(enabled:boolean,deploy=false){
  setBusy(true)
  try{
   if(!enabled){await send('publishing',{action:'off'});return}
   const info=await send('publishing',{action:'inspect'})
   if(!info)return
   if(!info.target)return notify('Use a checked-out GitHub branch with one matching fetch and push origin.')
   const {url,branch}=info.target
   if(!confirm('Publish future verified merges for '+b.name+' to '+url+' on '+branch+'? '+(deploy?'ORBIT will also update orbit-deploy for release changes. Configured Cloudflare targets will go live.':'ORBIT will only push the project branch. Existing automation on that branch may deploy.')))return
   await send('publishing',{action:'enable',url,branch,deploy})
  }finally{setBusy(false)}
 }
 return <section className="panel stack" aria-label="Automatic publishing">
  <h2 className="row"><FolderGit2/>Automatic publishing</h2>
  <small>{b.name} · {cfg?.enabled?cfg.url+' · '+cfg.branch:'Off'}</small>
  <label className="row"><input id="publish-push" type="checkbox" checked={!!cfg?.enabled} disabled={cfg?.enabled?busy:locked} onChange={e=>change(e.target.checked)}/>Push verified merges to GitHub</label>
  <label className="row"><input id="publish-deploy" type="checkbox" checked={!!cfg?.deploy} disabled={!cfg?.enabled||locked} onChange={e=>change(true,e.target.checked)}/>Trigger deployment when needed</label>
  {cfg?.enabled&&['https://github.com/over9kay/SuperFunkyBall','https://github.com/over9kay/AgentDashboard'].includes(cfg.url)?
   <p>Cloudflare builds every update to <code>orbit-deploy</code> for {cfg.url.endsWith('/SuperFunkyBall')?'Super Funky Ball production':'owner-only stats dashboard'}. Your PC can go offline after the push. ORBIT skips recognized tests and docs. Direct pushes to that branch always trigger a build.</p>:
  <p>Point your host or workflow at <code>orbit-deploy</code>. ORBIT updates it after a successful push and skips changes limited to recognized tests and docs. Hosting rules on other branches still apply.</p>}
  {locked&&!busy&&<small>Enable verified merging and finish active runs to turn publishing on.</small>}
  {b.publishStatus&&<strong role="status">{b.publishStatus}</strong>}
  {view==='settings'&&<button onClick={()=>setView('deployments')}>Manage deployments <ArrowUpRight/></button>}
 </section>
}

export function Settings(){
 const {db,b,send,notify}=useOrbit()
 const [mode,choose]=useState(b.mode)
 useEffect(()=>choose(b.mode),[b.mode])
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
 <Verification/>
 <Publishing key={b.name}/>
 {b.localSync&&<LocalSync key={b.name}/>}
 <div className="settings-grid flip">
 <form className="panel stack" id="execution" onSubmit={save}>
  <h2><ShieldCheck/> Integration policy</h2>
  <label>Merge mode<select name="mode" value={mode} onChange={e=>choose(e.target.value)}>
   <option value="manual">Manual approval</option><option value="verified">Verified automatic</option><option value="direct">Direct automatic</option></select></label>
  <p>{mode==='manual'?'Review the proposed diff before merging. Configured tests run on approval.':mode==='verified'?'A combined build must pass the test command and a separate read-only review.':'Merge after Git checks only. Tests and independent review are skipped.'}</p>
  <label>Setup command<input name="setup" key={'setup:'+b.setup} defaultValue={b.setup} placeholder="Optional · local dependency setup"/></label>
  <label>Combined test command<input name="check" key={'check:'+b.check} defaultValue={b.check} required={mode==='verified'} placeholder="Example · npm test"/></label>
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
  <ImportButton/>
  <GitHub/>
  <form className="panel stack" onSubmit={add}><h2>Add local project</h2>
   <small>New projects automatically appear in the owner’s Studio dashboard. {planningHelp}</small>
   <label>Project folder<input name="root" placeholder="Absolute folder path" required/></label>
   <label>Display name<input name="name" placeholder="Defaults to folder name"/></label>
   <label className="row"><input type="checkbox" name="init"/>Initialize Git if needed</label>
   <p>Commit selected files before starting work. Only tracked files appear in a new worktree.</p>
   <button><Plus/>Add project</button>
  </form>
  <div className="panel stack"><h2>Coordinator session</h2><p>Starting fresh saves this conversation to History and keeps your tasks and run reports.</p>
   <button onClick={()=>confirm('Save this chat to History and start a new one?')&&send('fresh')}>New conversation</button></div>
 </div></div></>
}
