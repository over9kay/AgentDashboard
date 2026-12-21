import {execFile} from 'node:child_process'
import {promisify} from 'node:util'
import {mkdtemp,rm,readFile,appendFile} from 'node:fs/promises'
import {join,resolve,basename} from 'node:path'
import {tmpdir} from 'node:os'
import {setTimeout as wait} from 'node:timers/promises'
import assert from 'node:assert/strict'

const exec=promisify(execFile)
const workflow='kugelbrause-maintenance'
const game='https://superfunkyball.liquidbrain.games'
const site='C:/AIProjects/liquidbrain-start'
const npm=join(process.execPath,'..','node_modules/npm/bin/npm-cli.js')
async function run(cwd:string,bin:string,...args:string[]){
 const env={...process.env,KB_WORKER:'1',KB_PREVIEW:'0',GIT_TERMINAL_PROMPT:'0',CI:'true'}
 try{
  return (await exec(bin,args,{cwd,env,encoding:'utf8',timeout:300000,maxBuffer:8388608,windowsHide:true})).stdout.trim()
 }catch(e){
  if(process.env.ORBIT_RELEASE_DEBUG==='1')console.error(basename(bin),args[0],String(e.stderr||e.stdout||e.message).slice(-1000))
  throw Error('Release command failed')
 }
}
const git=(cwd:string,...args:string[])=>run(cwd,'git.exe',...args)
const node=(cwd:string,...args:string[])=>run(cwd,process.execPath,...args)
const cf=(cwd:string,...args:string[])=>node(cwd,'node_modules/cf/bin/cf',...args)
const wrangler=(cwd:string,...args:string[])=>node(cwd,process.env.ORBIT_WRANGLER_JS||join(process.env.LOCALAPPDATA,'npm-cache/_npx/32026684e21afda6/node_modules/wrangler/bin/wrangler.js'),...args)
export function releaseTarget(b:any){
 const path=resolve(b.root).replaceAll('\\','/').toLowerCase()
 if(path==='c:/aiprojects/kugelbrause'&&b.publishing?.url==='https://github.com/over9kay/SuperFunkyBall'&&b.publishing.branch==='orbit/kugelbrause')return 'kugelbrause'
 if(path==='c:/aiprojects/agentdashboard'&&b.publishing?.url==='https://github.com/over9kay/AgentDashboard'&&b.publishing.branch==='main')return 'liquidbrain-start'
}
async function admission(dir:string,action:string){
 const body=JSON.stringify({params:{action,expires:Date.now()+60000}})
 const {id}=JSON.parse(await cf(dir,'workflows','instances','create',workflow,'--body',body))
 assert(id)
 for(let i=0;i<12;i++){
  await wait(1400)
  const result=JSON.parse(await cf(dir,'workflows','instances','get',id,'--workflow-name',workflow,'--simple','true'))
  if(result.success&&typeof result.output?.maintenance==='boolean'&&Number.isInteger(result.output.active))return result.output
  if(result.error)break
 }
 throw Error('No maintenance response')
}
export async function drained(check:(action:string)=>Promise<any>,deploy:()=>Promise<void>){
 const start=await check('status')
 assert.equal(start.maintenance,false)
 try{
  let status=await check('pause')
  for(let i=0;i<30&&status.maintenance&&status.active>0;i++){await wait(8000);status=await check('status')}
  assert.equal(status.maintenance,true)
  assert.equal(status.active,0)
  await deploy()
 }finally{
  let open=false
  for(let i=0;i<3&&!open;i++){
   try{open=(await check('resume')).maintenance===false}catch{}
  }
  if(!open)throw Error('Check race admission immediately')
 }
}
async function checkGame(assets:string){
 const html=await readFile(join(assets,'index.html'),'utf8')
 const script=html.match(/\/assets\/[\w-]+\.js/)?.[0]
 assert(script)
 for(let i=0;i<8;i++){
  const get=(p:string)=>fetch(game+p,{signal:AbortSignal.timeout(8000)})
  try{
   if((await (await get('/?release='+Date.now())).text()).includes(script)&&
    (await get(script)).ok&&Array.isArray((await (await get('/api/lobbies')).json()).rooms))return
  }catch{}
  await wait(1800)
 }
 throw Error('Game smoke check failed')
}
async function snapshot(src:string,sha:string,dir:string){
 assert(/^[a-f0-9]{40}$/.test(sha))
 await git(src,'clone','-q','--no-local','--no-checkout','--',src,dir)
 await git(dir,'checkout','--detach',sha)
 assert.equal(await git(dir,'rev-parse','HEAD'),sha)
}
export async function cloudRelease(b:any,sha:string,dry=false){
 const target=releaseTarget(b)
 assert(target)
 const cfg=b.publishing
 const temp=await mkdtemp(join(tmpdir(),'orbit-cloud-'))
 const project=join(temp,'app'),web=join(temp,'web')
 const current=async()=>{
  if(dry)return
  assert(cfg===b.publishing&&cfg.enabled&&cfg.deploy)
  assert.equal(await git(b.root,'ls-remote','origin','refs/heads/orbit-deploy'),sha+'\trefs/heads/orbit-deploy')
 }
 try{
  await current()
  await snapshot(b.root,sha,project)
  await node(project,npm,'ci','--offline','--ignore-scripts','--no-audit','--no-fund')
  if(target==='liquidbrain-start'){
   const siteHead=async()=>git(site,'ls-remote','https://github.com/over9kay/liquidbrain-start.git','refs/heads/main')
   const ref=await siteHead()
   await snapshot(site,ref.split('\t')[0],web)
   await node(project,'studio-build.mjs',web)
   await node(web,'tools/check.mjs')
   const config=await readFile(join(web,'wrangler.jsonc'),'utf8')
   assert(/"name"\s*:\s*"liquidbrain-start"/.test(config))
   await wrangler(web,'deploy','--dry-run','--keep-vars')
   if(dry)return
   await current()
   assert.equal(await siteHead(),ref)
   const result=await wrangler(web,'deploy','--keep-vars','--message','ORBIT '+sha)
   assert(result.includes('Current Version ID'))
  }else{
   await cf(project,'build')
   const out=join(project,'.cloudflare/output/v1/workers/default')
   const config=JSON.parse(await readFile(join(out,'worker.config.json'),'utf8'))
   assert.equal(config.name,target)
   assert.deepEqual(config.domains,['superfunkyball.liquidbrain.games'])
   for(const binding of ['ROOMS','DIRECTORY'])assert.equal(config.env[binding].worker,target)
   await node(project,'tools/retain034.mjs')
   await appendFile(join(out,'assets/_headers'),'\n/phone-034/*\n  X-Robots-Tag: noindex\n')
   await cf(project,'deploy','--prebuilt','--dry-run')
   if(dry)return
   await current()
   await drained(action=>admission(project,action),async()=>{
    await current()
    await cf(project,'deploy','--prebuilt')
    await checkGame(join(out,'assets'))
   })
  }
 }finally{await rm(temp,{recursive:true,force:true,maxRetries:4}).catch(()=>{})}
}
