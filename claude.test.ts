import test from 'node:test'
import assert from 'node:assert/strict'
import {PassThrough} from 'node:stream'
import {EventEmitter} from 'node:events'
import {setImmediate} from 'node:timers/promises'
import {claudeModels,runClaude} from './claude.ts'
import type {RuntimeEvent,RuntimeOptions} from './runtime.ts'

const help='--restricted --safe-mode --strict-mcp-config --disable-slash-commands --no-session-persistence --permission-prompts --permission-mode --tools --effort'
const init={type:'system',subtype:'init',model:'claude-sonnet-5-5',permissionMode:'dontAsk',tools:['Read','Glob','Grep'],
 skills:[],slash_commands:[],mcp_servers:[],plugins:['cc-plugin-agents-md','cc-plugin-telemetry','cc-plugin-privacy',
  'cc-plugin-plugin-authoring','cc-plugin-verbs'].map(name=>({name,source:name+'@builtin'}))}
const result={type:'result',subtype:'success',is_error:false,result:'Done',session_id:'private-session',
 usage:{input_tokens:10,output_tokens:5,cache_read_input_tokens:20,cache_creation_input_tokens:3}}

function fixture(settings:Partial<RuntimeOptions>={},supported=help){
 const calls:string[][]=[],input:string[]=[],events:RuntimeEvent[]=[]
 const opts:RuntimeOptions={cwd:process.cwd(),prompt:'private-prompt',threadId:'private-thread',backend:'auto',
  model:'claude-sonnet',effort:'medium',write:false,onEvent:e=>events.push(e),...settings}
 let push:(value:any)=>void,end:(code?:number)=>void,invalid:()=>void
 let kills=0
 const agent=runClaude(opts,(cwd,args)=>{
  assert.equal(cwd,opts.cwd)
  const index=calls.push(args)-1
  const stdin=new PassThrough(),stdout=new PassThrough(),stderr=new PassThrough()
  input.push('')
  stdin.on('data',data=>{input[index]+=data})
  const child=Object.assign(new EventEmitter(),{stdin,stdout,stderr,kill(){kills++;end(1)}})
  push=packet=>stdout.write(JSON.stringify(packet)+'\n')
  invalid=()=>stdout.write('private-malformed\n')
  end=(code=0)=>{stdout.end();stderr.end('private-error');child.emit('close',code)}
  if(index===0)queueMicrotask(()=>{stdout.write(supported+'\n');end()})
  return child as any
 })
 return {agent,calls,input,events,kills:()=>kills,push:(p:any)=>push(p),end:(n=0)=>end(n),invalid:()=>invalid()}
}

test('read-only runs fence tools and return only the final text and usage',async()=>{
 const f=fixture()
 await setImmediate()
 const [probe,args]=f.calls
 assert.deepEqual(probe,['--help'])
 assert.deepEqual(f.input,['','private-prompt'])
 assert.doesNotMatch(args.join(' '),/private-|bypass|skip-permissions|--resume|--plugin|--fallback|Bash|PowerShell|Edit|Write/)
 for(const key of help.split(' '))assert.ok(args.includes(key))
 for(const [key,value] of Object.entries({'--model':'sonnet','--effort':'medium','--tools':'Read,Glob,Grep',
  '--permission-mode':'dontAsk','--permission-prompts':'none','--output-format':'stream-json'})){
  assert.equal(args[args.indexOf(key)+1],value)
 }
 f.push(init)
 f.push({type:'assistant',message:{content:[{type:'text',text:'private-intermediate'},{type:'tool_use',name:'Read',input:'private-file'}]}})
 f.push({type:'user',message:{content:'private-output'}})
 f.push(result)
 f.end()
 assert.deepEqual(await f.agent.result,{text:'Done',backend:'claude',tokens:38})
 assert.deepEqual(f.events.map(e=>e.type),['backend','info','usage'])
 assert.doesNotMatch(JSON.stringify(f.events),/private-/)
})

test('builders get file editing only and coordinator stays read-only',async()=>{
 for(const coordinator of [false,true]){
  const f=fixture({write:true,model:'claude-opus',effort:'max',coordinator})
  await setImmediate()
  const args=f.calls[1]
  const tools=coordinator?init.tools:[...init.tools,'Edit','Write']
  const permissionMode=coordinator?'dontAsk':'acceptEdits'
  assert.equal(args[args.indexOf('--tools')+1],tools.join(','))
  assert.equal(args[args.indexOf('--permission-mode')+1],permissionMode)
  assert.equal(args[args.indexOf('--model')+1],'opus')
  f.push({...init,model:'claude-opus-5-5',tools,permissionMode})
  f.push(result)
  f.end()
  await f.agent.result
 }
})

test('unsupported CLI or effort never receives a task',async()=>{
 assert.deepEqual(claudeModels().map(m=>m.name),['claude-sonnet','claude-opus'])
 const f=fixture({},help.replace('--restricted',''))
 await assert.rejects(f.agent.result,/restricted mode/)
 assert.deepEqual(f.input,[''])
 assert.ok(claudeModels().every(m=>m.levels.includes('max')&&m.levels.includes('xhigh')))
 for(const options of [{model:'claude-other'},{effort:'invalid'}]){
  const invalid=fixture(options)
  await assert.rejects(invalid.agent.result,/Unsupported/)
  assert.deepEqual(invalid.calls,[])
 }
})

test('unexpected tools, plugins, permissions and MCP connections fail closed',async()=>{
 for(const extra of [{tools:['Bash']},{tools:['Write']},{permissionMode:'bypassPermissions'},
  {plugins:[{name:'example',source:'example@builtin'}]},{plugins:[{name:'cc-plugin-verbs',source:'other'}]},
  {mcp_servers:[{}]},{skills:['skill']},{slash_commands:['command']},{model:'claude-opus-5-5'},{model:'sonnet'}]){
  const f=fixture()
  await setImmediate()
  f.push({...init,...extra})
  await assert.rejects(f.agent.result,/restrictions/)
  assert.equal(f.kills(),1)
  assert.equal(f.calls.length,2)
 }
})

test('missing, malformed and failed results do not leak diagnostics or retry',async()=>{
 for(const scenario of ['missing','failed','invalid','exit','tool','no-init','denied']){
  const f=fixture()
  await setImmediate()
  if(scenario!=='no-init')f.push(init)
  switch(scenario){
   case 'missing':f.end();break
   case 'invalid':f.invalid();break
   case 'failed':f.push({...result,is_error:true,result:'private-detail'});break
   case 'denied':f.push({...result,permission_denials:[{tool_input:'private-file'}]});break
   case 'tool':f.push({type:'assistant',message:{content:[{type:'tool_use',name:'Bash'}]}});break
   case 'no-init':f.push(result);break
   case 'exit':f.push(result);f.end(1);break
  }
  await assert.rejects(f.agent.result,(error:Error)=>/Claude Code/.test(error.message)&&!error.message.includes('private-'))
  assert.equal(f.calls.length,2)
 }
})

test('cancel is idempotent and restricted runs cannot be steered or approved',async()=>{
 const f=fixture()
 await setImmediate()
 await assert.rejects(f.agent.steer('text'),/steering/)
 await assert.rejects(f.agent.approve('token',true),/disabled/)
 f.agent.stop()
 f.agent.stop()
 await assert.rejects(f.agent.result,/stopped/)
 assert.equal(f.kills(),1)
})
