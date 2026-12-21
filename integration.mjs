import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {spawn,execFileSync} from 'node:child_process'
import {randomUUID} from 'node:crypto'
import assert from 'node:assert/strict'
import {setTimeout as wait} from 'node:timers/promises'
import {prepare,integrate} from './worktrees.mjs'
const gitOnly=process.argv.includes('--git-only')
const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'orbit-test-'))
console.log(tmp)
const root=path.join(tmp,'Kugelbrause'),app=path.join(tmp,'AgentDashboard')
fs.mkdirSync(root);fs.mkdirSync(app)
fs.symlinkSync(path.resolve('node_modules'),path.join(app,'node_modules'),'junction')
function git(...args){return execFileSync('git.exe',args,{cwd:root,windowsHide:true,encoding:'utf8'}).trim()}
git('init','-b','main')
const names=['alpha','beta']
const suffix=gitOnly?'verified':randomUUID().slice(0,8)
for(const x of [...names,'conflict'])fs.writeFileSync(path.join(root,x+'.txt'),'initial-'+suffix+'\n')
git('add','.');git('commit','-m','Fixture')
for(const file of ['server.mjs','worktrees.mjs','codex.mjs','index.html','app.js','style.css'])
 fs.copyFileSync(file,path.join(app,file))
const server=spawn(process.execPath,['server.mjs'],{cwd:app,env:{...process.env,ORBIT_PORT:'14782'},windowsHide:true,stdio:['ignore','pipe','inherit']})
const origin='http://127.0.0.1:14782'
const board=()=>JSON.parse(fs.readFileSync(path.join(app,'.state.json'))).boards[0]
let browser
try{
 await new Promise((ok,fail)=>{server.stdout.once('data',ok);server.once('exit',()=>fail(Error('Server unavailable')))})
 if(gitOnly){
 const runs=['alpha','beta'].map(x=>{
 const r={id:randomUUID()}
 fs.writeFileSync(path.join(prepare(root,r),x+'.txt'),x+'-verified\n')
 return r
 })
 for(const r of runs){integrate(root,r);assert(r.merge&&r.cleaned)}
 }else{
 const {chromium}=await import('playwright-core')
 browser=await chromium.launch({channel:'msedge',headless:true})
 const page=await browser.newPage({viewport:{width:1440,height:940}})
 page.setDefaultTimeout(15000)
 page.on('pageerror',console.error)
 await page.goto(origin)
 await page.waitForSelector('.hub')
 assert.equal(await page.inputValue('#model'),'gpt-6.3-astra')
 assert.equal(await page.inputValue('#effort'),'low')
 for(const x of names){
  await page.click('header [data-op=new]')
  await page.fill('#title','Edit '+x+'.txt')
  await page.fill('#detail','Read '+x+'.txt in this worktree. Replace only the word initial with '+x+'. Preserve the hyphen and unique suffix. For this concurrency test, after saving wait 15 seconds with Start-Sleep, then verify by reading the changed file. Edit no other files. Do not commit.')
  await page.click('#editor .primary')
  await page.locator('#modal').waitFor({state:'hidden'})
 }
 page.once('dialog',d=>d.message().startsWith('Run independent')?d.accept():d.dismiss())
 await page.getByRole('button',{name:'Run parallel'}).click()
 await page.waitForFunction(()=>document.querySelectorAll('#runs .run').length===2)
 const runs=board().runs
 assert.equal(runs.length,2);assert(runs.every(r=>r.live&&r.effort==='low'&&r.model==='gpt-6.3-astra'))
 assert.notEqual(runs[0].dir,runs[1].dir);assert.equal(runs[0].base,runs[1].base)
 console.log('Concurrent builders',runs.map(r=>r.branch))
 let simultaneous=false
 for(let i=0;i<1200;i++){
  const state=board()
  if(!state.runs.some(r=>r.live))break
  if(!simultaneous&&state.runs.every(r=>r.live)){
   const edited=state.runs.every(r=>{
    const filename=state.tasks.find(t=>t.id===r.task).title.slice(5)
    try{return fs.readFileSync(path.join(r.dir,filename),'utf8').trim()===filename.split('.')[0]+'-'+suffix}
    catch(e){if(['ENOENT','EBUSY'].includes(e.code))return false;throw e}
   })
   if(edited&&board().runs.every(r=>r.live)){
    simultaneous=true
    console.log(new Date().toISOString(),'Both edited worktrees observed while both builders were active')
    await page.screenshot({path:'.state-parallel.png',fullPage:true})
   }
  }
  await wait(250)
 }
 const state=board()
 for(const r of state.runs)console.log(r.status,r.result||r.action)
 assert(state.runs.every(r=>r.status==='Succeeded'&&r.merge&&r.cleaned))
 assert(simultaneous,'No concurrent edits observed before the first merge')
 assert(Math.min(...state.runs.map(r=>r.finished))>Math.max(...state.runs.map(r=>r.time)))
 assert.deepEqual(state.runs.map(r=>r.files).sort(),['alpha.txt','beta.txt'])
 for(const r of state.runs){
  assert.equal(git('rev-parse',r.commit+'^'),r.base)
  assert.equal(git('rev-parse',r.merge+'^2'),r.commit)
  assert(!fs.existsSync(r.dir))
 }
 await page.waitForFunction(()=>document.querySelector('#stats').textContent==='2 / 2 completed')
 await page.screenshot({path:'.state-merged.png',fullPage:true})
 }
 for(const x of names)assert.equal(fs.readFileSync(path.join(root,x+'.txt'),'utf8').trim(),x+'-'+suffix)
 assert.equal(git('rev-list','--count','--merges','HEAD'),'2')
 assert.equal(git('status','--porcelain'),'')
 console.log(git('log','--graph','--oneline'))
 const a={id:randomUUID()},b={id:randomUUID()}
 for(const r of [a,b])fs.writeFileSync(path.join(prepare(root,r),'conflict.txt'),r.id+'\n')
 integrate(root,a)
 const before=git('rev-parse','HEAD')
 assert.throws(()=>integrate(root,b),/CONFLICT/)
 assert.equal(before,git('rev-parse','HEAD'));assert.equal(git('status','--porcelain'),'')
 assert.equal(fs.readFileSync(path.join(b.dir,'conflict.txt'),'utf8').trim(),b.id)
 git('worktree','remove',b.dir)
 console.log('Conflict isolated, original clean. PASS')
}finally{await browser?.close();server.kill()}
