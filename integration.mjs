import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {spawn,execFileSync} from 'node:child_process'
import {randomUUID} from 'node:crypto'
import assert from 'node:assert/strict'
import {setTimeout as wait} from 'node:timers/promises'
import {prepare,integrate} from './worktrees.mjs'
const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'orbit-test-'))
console.log(tmp)
const root=path.join(tmp,'Kugelbrause'),app=path.join(tmp,'AgentDashboard')
fs.mkdirSync(root);fs.mkdirSync(app)
fs.symlinkSync(path.resolve('node_modules'),path.join(app,'node_modules'),'junction')
function git(...args){return execFileSync('git.exe',args,{cwd:root,windowsHide:true,encoding:'utf8'}).trim()}
git('init','-b','main')
for(const x of ['alpha','beta','conflict'])fs.writeFileSync(path.join(root,x+'.txt'),'initial\n')
git('add','.');git('commit','-m','Fixture')
fs.copyFileSync('worktrees.mjs',path.join(app,'worktrees.mjs'))
fs.writeFileSync(path.join(app,'server.mjs'),fs.readFileSync('server.mjs','utf8').replace('port=4782','port=14782'))
const server=spawn(process.execPath,['server.mjs'],{cwd:app,windowsHide:true,stdio:['ignore','pipe','inherit']})
const origin='http://127.0.0.1:14782'
async function post(data){
 const res=await fetch(origin+'/api',{method:'POST',headers:{origin,'content-type':'application/json'},body:JSON.stringify({board:'Kugelbrause',...data})})
 assert.equal(await res.text(),'ok')
}
const board=()=>JSON.parse(fs.readFileSync(path.join(app,'.state.json'))).boards[0]
try{
 await new Promise((ok,fail)=>{server.stdout.once('data',ok);server.once('exit',()=>fail(Error('Server unavailable')))})
 if(process.argv.includes('--git-only')){
 const runs=['alpha','beta'].map(x=>{
 const r={id:randomUUID()}
 fs.writeFileSync(path.join(prepare(root,r),x+'.txt'),x+'-verified\n')
 return r
 })
 for(const r of runs){integrate(root,r);assert(r.merge&&r.cleaned)}
 }else{
 for(const x of ['alpha','beta'])await post({op:'add',title:'Edit '+x+'.txt',detail:'Replace the only line of '+x+'.txt with exactly '+x+'-verified and a newline. Verify by reading it. Edit no other files. Do not commit.'})
 await post({op:'queue',parallel:true})
 const runs=board().runs
 assert.equal(runs.length,2);assert(runs.every(r=>r.live&&r.effort==='low'&&r.model==='gpt-6.3-astra'))
 assert.notEqual(runs[0].dir,runs[1].dir);assert.equal(runs[0].base,runs[1].base)
 console.log('Concurrent builders',runs.map(r=>r.branch))
 for(let i=0;i<240&&board().runs.some(r=>r.live);i++)await wait(1000)
 for(const r of board().runs){console.log(r.status,r.result);assert(r.merge&&r.cleaned)}
 }
 for(const x of ['alpha','beta'])assert.equal(fs.readFileSync(path.join(root,x+'.txt'),'utf8').trim(),x+'-verified')
 assert.equal(git('rev-list','--count','--merges','HEAD'),'2')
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
}finally{server.kill()}
