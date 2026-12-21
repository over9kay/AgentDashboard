import {stripVTControlCharacters} from 'node:util'
import {setTimeout as delay} from 'node:timers/promises'
import type {CF,Plan,Release} from './cloud-types.ts'

const production='orbit-deploy'
function identifier(value:string){
 if(typeof value!=='string'||!/^[-_a-zA-Z0-9]{1,128}$/.test(value))throw Error('Invalid Cloudflare identifier')
 return value
}

async function buildPath(cf:CF,p:Plan){
 const tag=p.tag||(await cf.request('/workers/services/'+identifier(p.worker))).default_environment?.script?.tag
 return '/builds/workers/'+identifier(tag)+'/builds'
}

async function builds(cf:CF,p:Plan):Promise<Release[]>{
 const rows=await cf.request(await buildPath(cf,p)+'?per_page=50')
 return rows.map((row:any):Release=>{
  const meta=row.build_trigger_metadata||{}
  const seconds=(Date.parse(row.stopped_on)-Date.parse(row.created_on))/1000
  return {id:identifier(row.build_uuid),status:row.build_outcome||row.status,
   at:row.created_on,sha:meta.commit_hash||'',branch:meta.branch,
   duration:seconds>=0?Math.round(seconds):undefined}
 }).sort((a:Release,b:Release)=>Date.parse(b.at)-Date.parse(a.at))
}

function cleanLogs(lines:any[]){
 const raw=stripVTControlCharacters(lines.map(row=>typeof row?.[1]==='string'?row[1]:'').join('\n'))
 return raw.replace(/-----BEGIN [^-]*PRIVATE KEY-----[\s\S]*?(?:-----END [^-]*PRIVATE KEY-----|$)/gi,'[redacted]')
  .replace(/[\x00-\x08\x0b-\x1f\x7f]/g,'')
  .replace(/^.*(?:authorization|cookie|password|passwd|secret|token|api[-_ ]?key|private[-_ ]?key|bearer\s|\b[A-Z_][A-Z_0-9]*=|:\/\/[^/\s]+@|https?:\/\/\S+\?).*$/gim,'[redacted]')
  .replace(/(?:gh[pousr]_|github_pat_|sk-|cfut_|eyJ)[\w.\-]+|[\w+\/-]{32,}={0,2}/g,'[redacted]')
  .slice(-32000)
}

async function buildLogs(cf:CF,id:string){
 const path='/builds/builds/'+id+'/logs'
 const lines:any[]=[]
 let cursor=''
 for(let page=0;page<5;page++){
  const result=await cf.request(path+(cursor?'?cursor='+encodeURIComponent(cursor):''))
  lines.push(...result.lines)
  if(!result.truncated)return cleanLogs(lines)
  if(!result.cursor||result.cursor===cursor)break
  cursor=result.cursor
 }
 return cleanLogs(lines)+'\n[Log truncated]'
}

async function addPreview(cf:CF,history:Release[]){
 const latest=history.find(b=>b.branch==='orbit-preview'&&b.status==='success')
 if(!latest)return
 const detail=await cf.request('/builds/builds/'+latest.id)
 if(/^https:\/\/[a-z0-9-]+\.[a-z0-9-]+\.workers\.dev\/?$/i.test(detail.preview_url))latest.url=detail.preview_url
}

async function publicUrl(cf:CF,p:Plan,script:string){
 if(p.private)return
 if(p.domain){
  if(!/^(?:[a-z0-9-]{1,63}\.)+[a-z]{2,63}$/i.test(p.domain))return
  const domains=await cf.request('/workers/domains?hostname='+p.domain)
  if(domains.some((d:any)=>d.hostname===p.domain&&d.service===p.worker&&d.enabled===true&&d.environment==='production'))return 'https://'+p.domain
  return
 }
 if(!(await cf.request(script+'/subdomain')).enabled)return
 const {subdomain}=await cf.request('/workers/subdomain')
 if(/^[a-z0-9-]{1,63}$/.test(subdomain||''))return 'https://'+p.worker+'.'+subdomain+'.workers.dev'
}

// CLI setups use a dedicated preview Worker. Only combine the two streams
// for display and log lookup, never for a production rollback decision.
async function releaseHistory(cf:CF,p:Plan,withLinks:boolean){
 if(!p.preview||p.private||!p.previewTag){
  const history=await builds(cf,p)
  if(withLinks&&p.preview&&!p.private)await addPreview(cf,history).catch(()=>undefined)
  return history
 }
 const preview={...p,tag:p.previewTag,worker:p.worker+'-preview',domain:''}
 const [history,other]=await Promise.all([builds(cf,p),builds(cf,preview)])
 const entries=other.filter(b=>b.branch==='orbit-preview')
 const latest=entries.find(b=>b.status==='success')
 if(withLinks&&latest)latest.url=await publicUrl(cf,preview,'/workers/scripts/'+identifier(preview.worker)).catch(()=>undefined)
 return history.concat(entries).sort((a,b)=>Date.parse(b.at)-Date.parse(a.at))
}

type Deployment={id:string,created_on:string,versions:{version_id:string,percentage:number}[]}
async function deployments(cf:CF,script:string):Promise<Deployment[]>{
 const data=await cf.request(script+'/deployments')
 return data.deployments.sort((a:Deployment,b:Deployment)=>Date.parse(b.created_on)-Date.parse(a.created_on))
}

async function rollback(cf:CF,script:string,current:Deployment,previous:Deployment){
 if(!current||!previous||[current,previous].some(d=>d.versions.length!==1||d.versions[0].percentage!==100)
  ||current.versions[0].version_id===previous.versions[0].version_id)throw Error('No distinct previous single-version deployment to restore')
 const latest=await deployments(cf,script)
 if(latest[0]?.id!==current.id||latest[1]?.id!==previous.id)throw Error('Deployment changed during rollback. Refresh history.')
 await cf.request(script+'/deployments','POST',{strategy:'percentage',versions:[{version_id:identifier(previous.versions[0].version_id),percentage:100}]})
 return {message:'Restored the previous Worker version.',rolledBack:true}
}

async function health(cf:CF,p:Plan,script:string,d:any){
 const url=await publicUrl(cf,p,script)
 if(!url)throw Error('No verified public Worker URL for a health check')
 const automatic=d.automatic===true&&p.autoRollback&&d.previousId&&d.id
 for(let attempt=0;attempt<3;attempt++){
  if(attempt)await delay(1500)
  let response:Response
  try{
   response=await fetch(url,{redirect:'manual',signal:AbortSignal.timeout(6000),cache:'no-store'})
   await response.body?.cancel()
  }catch{return {healthy:false,message:'Could not reach the Worker. Deployment unchanged.'}}
  if(response.ok)return {healthy:true,message:'Worker responded with HTTP '+response.status+'.'}
  if(!automatic||response.status<500)return {healthy:false,message:'HTTP '+response.status+'. Deployment unchanged.'}
 }
 // Only restore the exact baseline captured before this successful production build.
 const latest=(await builds(cf,p)).find(b=>b.branch===production)
 const [current,previous]=await deployments(cf,script)
 const elapsed=Date.parse(current?.created_on)-Date.parse(latest?.at)
 if(latest?.id!==d.id||latest.status!=='success'||previous?.id!==d.previousId||
  !(elapsed>=0&&elapsed<=(latest.duration+1)*1000)){
  return {healthy:false,message:'Repeated server errors. Could not match the live deployment to this build, so it was left unchanged.'}
 }
 return {healthy:false,...await rollback(cf,script,current,previous)}
}

export async function operations(cf:CF,p:Plan,d:any):Promise<any>{
 const script='/workers/scripts/'+identifier(p.worker)
 switch(d.action){
  case 'history':{
   const [history,list,keys,url]=await Promise.all([releaseHistory(cf,p,true),deployments(cf,script).catch(()=>[]),
    cf.request(script+'/secrets').catch(()=>[]),publicUrl(cf,p,script).catch(()=>undefined)])
   return {history,secrets:keys.map((key:any)=>key.name),url,deployment:list[0]?.id}
  }
  case 'logs':{
   const id=identifier(d.id)
   if(!(await releaseHistory(cf,p,false)).some(b=>b.id===id))throw Error('Build not found for this Worker')
   return {logs:await buildLogs(cf,id)}
  }
  case 'redeploy':{
   const build=await cf.request(await buildPath(cf,p),'POST',{branch:production})
   return {id:build.build_uuid,message:'Queued a production build from orbit-deploy.'}
  }
  case 'rollback':{
   const [current,previous]=await deployments(cf,script)
   return rollback(cf,script,current,previous)
  }
  case 'health':return health(cf,p,script,d)
  case 'secret':{
   if(typeof d.name!=='string'||!/^[_A-Za-z][_A-Za-z0-9]{0,127}$/.test(d.name)||typeof d.value!=='string'||!d.value)throw Error('Enter a valid secret name and a non-empty value')
   try{await cf.request(script+'/secrets','PUT',{name:d.name,type:'secret_text',text:d.value})}
   catch{throw Error('Cloudflare could not save the Worker secret')}
   return {message:'Worker secret saved.'}
  }
  default:throw Error('Unknown Worker operation')
 }
}
