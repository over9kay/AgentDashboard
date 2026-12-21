const $=id=>document.getElementById(id)
const esc=x=>String(x??'').replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;')
const colors={Planned:'#9db6ed',Running:'#ffce85',Succeeded:'#68f1ce'}
const tone=s=>colors[s]||'#ff8296'
const button=(op,label,id='')=>'<button data-op="'+op+'" data-id="'+id+'">'+label+'</button>'
const options=(id,list,value)=>{
 const html=list.map(x=>'<option value="'+esc(x)+'">'+esc(x==='low'?'Lite (low)':x)+'</option>').join('')
 if($(id).innerHTML!==html)$(id).innerHTML=html
 $(id).value=value
}
let db,b,selected,editing,drag,timer,last='',project=localStorage.board||'Kugelbrause'
const stream=new EventSource('/events')
stream.onerror=()=>{$('live').textContent='Disconnected';$('live').className='gold'}
stream.onmessage=e=>{
 db=JSON.parse(e.data)
 $('live').textContent='● Live';$('live').className='green'
 render()
}
async function send(op,data={}){
 try{
 const res=await fetch('/api',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({board:project,op,...data})})
 if(!res.ok)throw Error(await res.text())
 return true
 }catch(e){$('toast').hidden=false;$('toast').textContent=e.message;clearTimeout(timer);timer=setTimeout(()=>$('toast').hidden=true,5000)}
}
function orb(){
 let s='<svg class="orb" viewBox="-110 -110 220 220"><defs><radialGradient id="glow" cx=".35" cy=".28" r=".75"><stop stop-color="#bafff4"/><stop offset=".25" stop-color="#18bba7"/><stop offset=".72" stop-color="#093743"/><stop offset="1" stop-color="#58ffdc"/></radialGradient></defs><circle r="49" fill="url(#glow)"/>'
 for(let i=0;i<42;i++)s+='<ellipse rx="'+(62+10*Math.sin(i*.48))+'" ry="'+(43+7*Math.cos(i*.38))+'" transform="rotate('+i*4.3+')" fill="none" stroke="'+(i%4?'#6cffe2':'#ffce85')+'" stroke-width=".58" opacity=".58"/>'
 return s+'<circle r="85" stroke="#83efd8" stroke-dasharray=".8 4" fill="none"/><circle r="101" stroke="#79d3c644" fill="none"/><circle cx="85" r="3" fill="#ffce85"/></svg>'
}
function map(tasks){
 const nodes=tasks.length?tasks:[{title:'Plan with coordinator',status:'Describe your goal',op:'focus'},{title:'Create a task',status:'Define a step manually',op:'new'},{title:'Choose agent settings',status:db.model+' / '+db.effort,op:'settings'}]
 const field=$('field')
 field.style.minHeight=nodes.length*88+30+'px'
 const h=field.clientHeight
 const origin=h/2-27
 let lines='',cards=''
 nodes.forEach((t,i)=>{
 const y=h/2+(i-(nodes.length-1)/2)*88,c=t.op?['#68f1ce','#9db6ed','#ffce85'][i]:tone(t.status)
 const n=b.runs.filter(r=>r.task===t.id&&t.id&&r.live).length
 lines+='<path d="M210 '+origin+' C390 '+origin+' 370 '+y+' 530 '+y+'" fill="none" stroke="'+c+'" opacity=".65" vector-effect="non-scaling-stroke" class="'+(n?'flow':'')+'"/>'
 if(n)b.runs.filter(r=>r.task===t.id&&r.live).forEach((r,j)=>{
 const x=385+j*37,cy=origin+(y-origin)*(.66+j*.09)
 lines+='<g><title>'+r.role+'</title><circle cx="'+x+'" cy="'+cy+'" r="13" fill="#15242c" stroke="#ffce85"/><text x="'+x+'" y="'+(cy+4)+'" text-anchor="middle" fill="#ffce85" font-size="12">'+r.role.slice(0,2)+'</text></g>'
 })
 cards+='<button draggable="'+!!t.id+'" data-op="'+(t.op||'select')+'" data-id="'+(t.id||'')+'" class="node '+(selected&&selected===t.id?'active':'')+'" style="top:'+(y-34)+'px;--tone:'+c+'"><em>'+String(i+1).padStart(2,'0')+'</em><span><b>'+esc(t.title)+'</b><small>'+esc(t.status)+(n?' / '+n+' active':'')+'</small></span></button>'
 })
 field.innerHTML='<svg viewBox="0 0 1000 '+h+'" preserveAspectRatio="none">'+lines+'</svg><button class="hub" data-op="home">'+orb()+'<b>Coordinator</b><small>'+ (b.runs.some(r=>r.live&&r.role==='Coordinator')?'Planning':'Standby')+'</small></button>'+cards
}
function render(){
 b=db.boards.find(x=>x.name===project)
 options('project',db.boards.map(x=>x.name),project)
 options('model',db.models.map(x=>x.name),db.model)
 options('effort',db.models.find(x=>x.name===db.model).levels,db.effort)
 const tasks=b.tasks,t=tasks.find(x=>x.id===selected),done=tasks.filter(x=>x.status==='Succeeded').length
 $('stats').textContent=done+' / '+tasks.length+' completed'
 $('queue').textContent=b.auto.length?'Pause queue':'Run in order'
 $('parallel').hidden=!!b.auto.length
 $('parallel').disabled=!tasks.some(x=>x.status==='Planned')
 $('queue').disabled=!b.auto.length&&!tasks.some(x=>x.status==='Planned')
 $('legend').innerHTML=Object.entries({...colors,Attention:'#ff8296'}).map(([s,c])=>'<small><i style="background:'+c+'"></i>'+s+'</small>').join('')+'<span class="space"></span><small>Drag to reorder</small>'
 if(!drag)map(tasks)
 $('home').className=t?'':'active';$('inspect').className=t?'active':'';$('inspect').disabled=!tasks.length
 $('chat').hidden=!!t
 const key=JSON.stringify([project,t,t?b.runs.filter(r=>r.task===t.id).map(r=>[r.id,r.status]):[b.chat,done,tasks.length,b.runs.some(r=>r.live&&r.role==='Coordinator')]])
 if(last!==key){
 last=key
 const d=$('details')
 if(t){
 d.innerHTML='<small style="color:'+tone(t.status)+'">'+t.status+'</small><h1>'+esc(t.title)+'</h1><p>'+esc(t.detail)+'</p><div class="actions">'+button('edit','Edit')+button(t.status==='Succeeded'?'reset':'done',t.status==='Succeeded'?'Reopen':'Mark done')+button('remove','Remove')+'</div><hr><h2>Deploy agent</h2><p>Builder can edit files. Reviewers and researchers have read-only access.</p><select id="role"><option>Builder</option><option>Reviewer</option><option>Researcher</option></select><textarea id="focus" placeholder="Optional focus for read-only agents"></textarea>'+button('deploy','+ Deploy agent')+'<p>Builder completion is agent-reported.</p>'+b.runs.filter(r=>r.task===t.id).map(run).join('')
 }else{
 d.innerHTML='<small class="green">'+esc(project)+'</small><h1>'+ (tasks.length?done+' of '+tasks.length+' steps complete':'What should we build?')+'</h1><div class="meter"><div style="width:'+(100*done/(tasks.length||1))+'%"></div></div>'+(b.chat.length?b.chat.map(m=>'<div class="entry"><small class="green">'+m.who+'</small><p>'+esc(m.text)+'</p></div>').join(''):'<p>Describe the outcome you want. I’ll break it into steps you can review, reorder and run.</p><p>Select a step to assign a builder or bring in more reviewers.</p>')+(b.runs.some(r=>r.live&&r.role==='Coordinator')?'<p class="gold">Coordinator working…</p>':'')
 d.scrollTop=d.scrollHeight
 }
 }
 $('trace').innerHTML=b.events.map(e=>'<div><time>'+new Date(e.time).toTimeString().slice(0,8)+'</time><b>'+e.title+'</b><span>'+esc(e.msg)+'</span></div>').join('')||'<p>Commands, updates and results will appear here.</p>'
 $('count').textContent=db.boards.flatMap(x=>x.runs).filter(r=>r.live).length+' / 4 slots in use'
 $('runs').innerHTML=b.runs.map(run).join('')||'<p>No agents deployed on this project yet.</p>'
}
function run(r){
 return '<button class="run" data-op="report" data-id="'+r.id+'"><span style="color:'+tone(r.status)+'">'+r.status+'</span>'+r.role+' · '+r.model+' / '+r.effort+'<br>'+esc(b.tasks.find(t=>t.id===r.task)?.title||new Date(r.time).toLocaleString())+'</button>'+(r.live?button('stop','Stop '+r.role,r.id):'')
}
$('project').onchange=e=>{localStorage.board=project=e.target.value;selected=null;$('message').value='';render()}
for(const id of ['model','effort'])$(id).onchange=()=>send('settings',{model:$('model').value,effort:$('effort').value})
$('queue').insertAdjacentHTML('beforebegin','<button id="parallel" class="primary">Run parallel</button>')
$('parallel').onclick=()=>{if(confirm('Run independent planned tasks in separate Git worktrees? Up to four builders run at once. Successful changes merge automatically into '+project+'. Conflicts stay on separate branches for review.'))send('queue',{parallel:true})}
$('queue').onclick=()=>{if(b.auto.length)send('pause');else if(confirm('Run planned tasks in order and merge successful changes into '+project+'?'))send('queue')}
$('chat').onsubmit=async e=>{e.preventDefault();if(await send('chat',{text:$('message').value}))$('message').value=''}
$('editor').onsubmit=async e=>{e.preventDefault();if(await send(editing?'edit':'add',{id:editing,title:$('title').value,detail:$('detail').value}))$('modal').close()}
document.onclick=async e=>{
 const el=e.target.closest('[data-op]');if(!el||!db)return
 const {op,id}=el.dataset,t=b.tasks.find(x=>x.id===selected)
 if(op==='close')return el.closest('dialog').close()
 if(op==='new'||op==='edit'){
 editing=op==='edit'?selected:null
 $('heading').textContent=editing?'Edit and replan':'New task'
 $('title').value=editing?t.title:'';$('detail').value=editing?t.detail:''
 return $('modal').showModal()
 }
 if(op==='settings'){ $('model').focus();return $('model').showPicker?.() }
 if(op==='report'){
 const r=b.runs.find(x=>x.id===id)
 $('output').textContent=r.result||r.action||'Starting…';return $('report').showModal()
 }
 if(op==='stop')return send(op,{id})
 if(op==='deploy'){
 if($('role').value==='Builder'&&!confirm('Start an isolated builder and automatically merge successful changes into '+project+'?'))return
 return send(op,{id:selected,role:$('role').value,text:$('focus').value})
 }
 if(['done','remove','reset'].includes(op)){
 if(op==='remove'&&!confirm('Remove this step from the plan?'))return
 return send(op,{id:selected})
 }
 selected=op==='select'?id:op==='inspect'?b.tasks[0]?.id:null;render()
 if(op==='focus')$('message').focus()
}
$('field').ondragstart=e=>{drag=e.target.dataset.id;e.dataTransfer.setData('text/plain',drag)}
$('field').ondragover=e=>e.preventDefault()
$('field').ondrop=e=>{e.preventDefault();const target=e.target.closest('.node')?.dataset.id;if(target&&drag)send('move',{id:drag,target})}
$('field').ondragend=()=>{drag=null;render()}
window.onresize=()=>b&&map(b.tasks)
