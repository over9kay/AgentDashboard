import {requireThat as check} from './core.ts'
import {detectVerification,bootstrapRecipe,type Recipe} from './verification-detect.ts'
import {runCheck,testSnapshot} from './git2.ts'

const scanning='Checking the committed project for supported tests…'
const none='No supported tests found. Choose a starter suite and ask the coordinator to add tests, or commit tests and detect again.'
const stale='The selected suite no longer matches the committed project. Detect tests again and choose a current suite.'
const noTests='No passing tests were reported. Add runnable tests before merging.'
const blocked='Wait for queued work, agent runs and verification to finish.'
const managed=(b:any)=>b.verification?.selected||''
const configured=(b:any)=>b.mode==='verified'&&!!b.check?.trim()
const item=({id,label,reason}:Recipe)=>({id,label,reason})
const blank=(b:any)=>b.mode==='manual'&&!b.setup&&!b.check
const optionsFor=(recipes:Recipe[],selected:string)=>{
 const options=recipes.map(item)
 const starter=bootstrapRecipe(selected)
 if(starter)options.push(item(starter))
 return options
}

export function validAction(data:any){
 if(!data||!['scan','select','test'].includes(data.action))return false
 const keys=['board','op','action']
 if(data.action==='select'){
  if(typeof data.id!=='string'||!/^[a-z0-9][a-z0-9-]{0,63}$/.test(data.id))return false
  keys.push('id')
 }
 return Object.keys(data).every(key=>keys.includes(key))
}

// Re-check the *candidate* before any managed setup or tests. A passing run on
// another revision, or a proposed change that drops the suite, cannot substitute.
export async function assertSuite(b:any,cwd:string){
 const id=managed(b)
 if(!id)return
 const recipes=await detectVerification(cwd)
 const starter=bootstrapRecipe(id)
 const recipe=starter||recipes.find(r=>r.id===id)
 if(!recipe||recipe.check!==b.check||recipe.setup!==b.setup)throw Error(stale)
 if(starter&&!recipes.some(r=>r.id===(id==='bootstrap-node'?'node-test':'python-unittest')))throw Error(noTests)
}

export function assertTestResults(b:any,output:string){
 const id=managed(b)
 if(!id)return
 const text=output.replace(/\x1b\[[\d;]*m/g,'')
 if(/(?:^|\n)(?:# |ℹ )?pass\s+0\b|(?:^|\n)\s*Ran 0 tests?\b|no tests (?:found|ran|collected)|Tests:\s+0 passed/im.test(text))throw Error(noTests)
 if(['bootstrap-node','node-test'].includes(id)&&!/(?:^|\n)(?:# |ℹ )?pass\s+[1-9]\d*\b/m.test(text))throw Error(noTests)
 if(['bootstrap-python','python-unittest'].includes(id)){
  const ran=Number(/Ran (\d+) tests?\b/.exec(text)?.[1]||0)
  const skipped=Number(/skipped=(\d+)/.exec(text)?.[1]||0)
  if(ran<=skipped||!/^\s*OK\b/m.test(text))throw Error(noTests)
 }
 if(id==='python-pytest'&&!/\b[1-9]\d* passed\b/.test(text))throw Error(noTests)
 if(id.startsWith('npm-')&&!/(?:^|\n)(?:# |ℹ )?pass\s+[1-9]\d*\b|\b[1-9]\d*\s+(?:tests?\s+)?(?:passed|passing)\b/im.test(text))throw Error(noTests)
 if(id==='go-test'&&!/^ok\s+(?!.*\[no tests to run\])/m.test(text))throw Error(noTests)
 if(id==='cargo-test'&&!/\b[1-9]\d* passed\b/.test(text))throw Error(noTests)
}

export function verificationManager(store:any){
 const {db,flush,log}=store
 const active=new Map<any,AbortController>()
 const busy=(b:any)=>active.has(b)||b.auto.length||b.runs.some(r=>r.live)
 const publish=(b:any,status:string,message:string)=>{
  Object.assign(b.verification,{status,message})
  log(b,'Verification',message,undefined,'state')
  flush()
 }
 const setRecipe=(b:any,recipe:Recipe,recipes:Recipe[])=>{
  Object.assign(b,{mode:'verified',check:recipe.check,setup:recipe.setup})
  b.verification={selected:recipe.id,options:optionsFor(recipes,recipe.id)}
  publish(b,'configured',bootstrapRecipe(recipe.id)?
   'Starter suite selected. Your first change must include runnable tests.':
   'Verified automatic merging is on. Every merge requires passing tests and independent review.')
 }
 async function scan(b:any,signal:AbortSignal,id?:string){
  const selected=managed(b)
  const recipes=await detectVerification(b.root)
  if(signal.aborted)return
  b.verification.options=optionsFor(recipes,selected)
  if(id){
   const starter=blank(b)&&!recipes.length&&bootstrapRecipe(id)
   const choice=starter||recipes.find(r=>r.id===id)
   if(!choice)return publish(b,'stale',stale)
   return setRecipe(b,choice,recipes)
  }
  if(blank(b)&&recipes.length)return setRecipe(b,recipes[0],recipes)
  if(selected&&!bootstrapRecipe(selected)&&!recipes.some(r=>r.id===selected&&r.check===b.check&&r.setup===b.setup)){
   return publish(b,'stale',stale)
  }
  if(blank(b))return publish(b,'none',none)
  publish(b,configured(b)?'configured':'none','Current settings preserved. '+(recipes.length?'Choose a suite to replace them.':'No other supported tests found.'))
 }
 async function test(b:any,signal:AbortSignal){
  let stage='checkout'
  try{
   const head=await testSnapshot(b.root,signal,async cwd=>{
    stage='suite'
    await assertSuite(b,cwd)
    if(b.setup){
     stage='setup'
     await runCheck(cwd,b.setup,signal)
    }
    stage='tests'
    const output=await runCheck(cwd,b.check,signal)
    assertTestResults(b,output)
    stage='cleanup'
   })
   if(!signal.aborted)publish(b,'passed','Checks passed on '+head.slice(0,10)+'. Each proposed merge is tested again.')
  }catch(e){
   if(signal.aborted)return
   const message=e.message===noTests?noTests:e.message===stale?stale:
    stage==='checkout'?'A clean Git branch with a commit is required to test the current project.':
    stage==='setup'?'Dependency setup failed. Check the lockfile, required tools and offline package cache.':
    stage==='cleanup'?'The checkout changed during tests. Inspect the worktree on the PC.':
    'Checks failed. Review the suite, installed tools and dependencies, or assign a repair task.'
   // Raw output can include credentials, full host paths and source excerpts.
   log(b,'Verification',String(e.message).slice(-2000),undefined,'info')
   publish(b,message===stale?'stale':'failed',message)
  }
 }
 function begin(b:any,request:any){
  check(validAction(request),'Invalid verification request')
  check(!busy(b),blocked)
  const {action,id}=request
  const testing=action==='test'
  if(testing)check(configured(b),'Select a test suite first')
  if(action==='select'){
   const shown=b.verification?.options?.some(o=>o.id===id)
   const starter=bootstrapRecipe(id)
   check(starter?blank(b)&&!b.verification?.options?.length:shown,'Choose a detected suite')
  }
  const task=new AbortController()
  active.set(b,task)
  b.verification??={selected:'',options:[]}
  Object.assign(b.verification,{status:testing?'checking':'scanning',message:testing?'Testing the current commit in an isolated worktree…':scanning})
  flush()
  const {signal}=task
  void (testing?test(b,signal):scan(b,signal,id)).catch(()=>{
   if(!signal.aborted)publish(b,'failed','Verification could not finish. Check the project and try again.')
  }).finally(()=>{active.delete(b);if(!signal.aborted)flush()})
  return {}
 }
 const register=(b:any)=>begin(b,{action:'scan'})
 for(const b of db.boards){
  if(b.verification?.status==='scanning'&&!busy(b))register(b)
  else if(['scanning','checking'].includes(b.verification?.status)){
   publish(b,'failed','Verification was interrupted. Retry from Settings.')
  }
 }
 return {active,begin,register,stop(){for(const task of active.values())task.abort()}}
}
