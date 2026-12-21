import {execFileSync} from 'node:child_process'
import {existsSync} from 'node:fs'
import {join,resolve} from 'node:path'
import WebSocket from 'ws'

const endpoint='wss://stats.liquidbrain.games/orbit/device'
const projects=new Map([
 ['Kugelbrause','C:\\AIProjects\\Kugelbrause'],
 ['AgentDashboard','C:\\AIProjects\\AgentDashboard']
])
const clip=(s,n)=>String(s??'').slice(0,n)
const field=(s,n)=>typeof s==='string'&&s.trim()&&s.length<=n
const paired=b=>projects.has(b.name)&&resolve(b.root).toLowerCase()===resolve(projects.get(b.name)).toLowerCase()

// Exclude settings, logs, project memory and patches. Task/chat text remains private owner data.
export async function remoteRequest(store,engine,msg){
 const {db}=store
 const allowed=db.boards.filter(b=>paired(b)&&db.boards.filter(a=>a.name===b.name).length===1)
 if(!msg||typeof msg!=='object')return {error:'invalid'}
 const {op,board,id,profile}=msg
 const b=op==='state'&&!board?allowed[0]:allowed.find(a=>a.name===board)
 if(!b)return {error:'project'}
 const profiles=db.profiles.filter(p=>p.role!=='Coordinator').map(p=>p.name)
 if(op==='state'){
  const {total,history}=JSON.parse(store.payload()).resources
  return {state:{boards:allowed.map(a=>a.name),board:b.name,profiles,mode:b.mode,paused:b.paused,
   model:db.model,effort:db.effort,resources:{total,history:history.map(({at,cpu,gpu,ram})=>({at,cpu,gpu,ram}))},
   tasks:b.tasks.map(t=>({id:t.id,title:clip(t.title,240),detail:clip(t.detail,320),status:t.status,profile:t.profile,depends:t.depends})),
   runs:b.runs.filter((r,i)=>r.live||i<24).map(r=>({id:r.id,task:r.task,profile:r.profile,status:r.status,live:!!r.live,phase:clip(r.phase,140)})),
   chat:b.chat.slice(-12).map(m=>({who:m.who,text:clip(m.text,2400)}))}}
 }
 const request={op,board:b.name}
 // Do not pass incoming objects to the controller. An operation must opt in here.
 if(!['pause','stop'].includes(op)&&(b.mode!=='verified'||!b.check?.trim()))return {error:'verification'}
 switch(op){
  case 'chat':
   if(!field(msg.text,6000))return {error:'invalid'}
   request.text=msg.text;request.auto=msg.auto===true;break
  case 'add':
   if(!field(msg.title,240)||!profiles.includes(profile))return {error:'invalid'}
   request.title=msg.title;request.profile=profile;break
  case 'deploy':
   if(!profiles.includes(profile)||!b.tasks.some(t=>t.id===id))return {error:'invalid'}
   request.id=id;request.profile=profile;break
  case 'queue':request.parallel=true;break
  case 'pause':case 'resumeQueue':break
  case 'stop':
   if(!b.runs.some(r=>r.id===id&&r.live))return {error:'invalid'}
   request.id=id;break
  default:return {error:'invalid'}
 }
 try{
  await engine.handle(request)
  return {ok:true}
 }catch{return {error:'declined'}}
}

function deviceCredential(){
 if(process.platform!=='win32'||!process.env.LOCALAPPDATA||
    !existsSync(join(process.env.LOCALAPPDATA,'ORBIT','stats-device.dpapi')))return
 const command=[
  "$ErrorActionPreference='Stop'",
  'Add-Type -AssemblyName System.Security',
  "$bytes=[IO.File]::ReadAllBytes((Join-Path $env:LOCALAPPDATA 'ORBIT\\stats-device.dpapi'))",
  '[Console]::Write([Convert]::ToBase64String([Security.Cryptography.ProtectedData]::Unprotect($bytes,$null,[Security.Cryptography.DataProtectionScope]::CurrentUser)))'
 ].join(';')
 const key=execFileSync(join(process.env.SystemRoot,'System32','WindowsPowerShell','v1.0','powershell.exe'),
  ['-NoProfile','-NonInteractive','-Command',command],{windowsHide:true,encoding:'utf8',timeout:6000,stdio:['ignore','pipe','ignore']})
 if(/^[A-Za-z0-9+/]{43}=$/.test(key))return key
}

export function startRemote(store,engine){
 let key
 try{key=deviceCredential()}catch{console.warn('ORBIT remote pairing is unavailable for this account.')}
 if(!key)return
 let socket,timer,pulse,stopped=false,delay=1500,lastPong=0,connected=false
 function connect(){
  const ws=socket=new WebSocket(endpoint,{headers:{Authorization:'Bearer '+key},followRedirects:false,
   perMessageDeflate:false,handshakeTimeout:10000,maxPayload:48000})
  const seen=new Set()
  ws.on('error',()=>{})
  ws.on('open',()=>{
   lastPong=Date.now()
   pulse=setInterval(()=>{
    if(Date.now()-lastPong>65000)return ws.terminate()
    if(ws.readyState===WebSocket.OPEN)ws.ping()
   },25000)
  })
  ws.on('pong',()=>{lastPong=Date.now()})
  ws.on('message',async(raw,binary)=>{
   if(binary||stopped)return
   try{
    const {id,request}=JSON.parse(raw.toString())
    if(typeof id!=='string'||id.length!==36||seen.has(id))return
    if(seen.size>512)seen.delete(seen.values().next().value)
    seen.add(id)
    if(request?.op==='ready'){connected=true;delay=1500;return}
    const result=request?.op==='hello'?{ok:true}:await remoteRequest(store,engine,request)
    if(ws.readyState===WebSocket.OPEN)ws.send(JSON.stringify({id,result}))
   }catch{/* Drop malformed requests without exposing local error details. */}
  })
  ws.on('close',()=>{
   clearInterval(pulse);connected=false
   if(!stopped){timer=setTimeout(connect,delay);delay=Math.min(60000,delay*2)}
  })
 }
 connect()
 return {online:()=>connected&&Date.now()-lastPong<65000,stop(){stopped=true;clearTimeout(timer);clearInterval(pulse);socket.terminate()}}
}
