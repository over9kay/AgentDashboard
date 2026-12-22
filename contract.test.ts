import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import {CONTRACT_VERSION,LEGACY_CONTRACT,MODELS,EFFORTS,FEATURES,describeLocal,validateDescriptor,compatible,
 peerStatus,supports,featuresAt} from './contract.ts'
import {mixedModels} from './core.ts'
import {claudeModels} from './claude.ts'

const local=describeLocal()
const older={...local,contract:CONTRACT_VERSION-1,features:featuresAt(CONTRACT_VERSION-1)}

test('canonical models and efforts equal the lists the existing code accepts',()=>{
 assert.deepEqual([...MODELS],mixedModels)
 for(const m of claudeModels()){
  assert.ok(MODELS.includes(m.name),m.name)
  for(const level of m.levels)assert.ok(EFFORTS.includes(level),level)
 }
 // core.ts models() filters Codex reasoning levels with this literal list.
 const core=fs.readFileSync(new URL('./core.ts',import.meta.url),'utf8')
 const accepted=/\.filter\(e=>\[([^\]]+)\]\.includes\(e\)\)/.exec(core)?.[1]
 assert.ok(accepted)
 assert.deepEqual(accepted.split(',').map(s=>s.trim().replace(/^'|'$/g,'')),[...EFFORTS])
 // client.tsx labels exactly these effort levels.
 const client=fs.readFileSync(new URL('./client.tsx',import.meta.url),'utf8')
 const labels=/const effortLabels:Record<string,string>=\{([^}]*)\}/.exec(client)?.[1]
 assert.ok(labels)
 assert.deepEqual(labels.split(',').map(s=>s.split(':')[0].trim()),[...EFFORTS])
 // Built-in team presets route only canonical pairs.
 const presets=fs.readFileSync(new URL('./team-presets.ts',import.meta.url),'utf8')
 const pairs=[...presets.matchAll(/\[(ASTRA|OPUS|FABLE),'(\w+)'\]/g)]
 assert.ok(pairs.length>0)
 const ids:Record<string,string>={ASTRA:'gpt-6.3-astra',OPUS:'claude-opus',FABLE:'claude-fable'}
 for(const [,model,effort] of pairs){
  assert.ok(MODELS.includes(ids[model]),model)
  assert.ok(EFFORTS.includes(effort),effort)
 }
})

test('the local descriptor is valid, versioned and free of paths or identity data',()=>{
 assert.ok(Number.isSafeInteger(CONTRACT_VERSION)&&CONTRACT_VERSION>LEGACY_CONTRACT)
 assert.deepEqual(Object.keys(local),['contract','app','models','efforts','features'])
 assert.equal(local.contract,CONTRACT_VERSION)
 assert.deepEqual(local.features,[...FEATURES])
 assert.deepEqual(validateDescriptor(local),{ok:true,descriptor:local})
 for(const value of [local.app,...local.models,...local.efforts,...local.features])assert.match(value,/^[\w.-]+$/)
 assert.doesNotMatch(JSON.stringify(local),/[\\/]|Users|AIProjects|@/)
 // Every call returns an independent copy.
 describeLocal().models.push('changed')
 assert.deepEqual(describeLocal().models,[...MODELS])
})

const cases:[string,unknown,string,string[]][]=[
 ['equal contract',local,'match',[]],
 ['older peer within one version',older,'degraded',featuresAt(CONTRACT_VERSION).filter(f=>!older.features.includes(f))],
 ['legacy peer without descriptor',undefined,'degraded',featuresAt(CONTRACT_VERSION).filter(f=>!featuresAt(LEGACY_CONTRACT).includes(f))],
 ['legacy peer sending null',null,'degraded',featuresAt(CONTRACT_VERSION).filter(f=>!featuresAt(LEGACY_CONTRACT).includes(f))],
 ['newer peer',{...local,contract:CONTRACT_VERSION+1},'incompatible',[]],
 ['much newer peer',{...local,contract:CONTRACT_VERSION+5},'incompatible',[]],
 ['different application',{...local,app:'other-app'},'incompatible',[]],
 ['malformed descriptor',{...local,contract:'1'},'incompatible',[]],
 ['oversized descriptor',{...local,models:Array.from({length:65},(_,i)=>'m'+i)},'incompatible',[]]
]
for(const [name,remote,level,missing] of cases){
 test('compatibility: '+name,()=>{
  const result=compatible(local,remote)
  assert.equal(result.level,level)
  assert.equal(result.ok,level!=='incompatible')
  if(level!=='incompatible')assert.deepEqual(result.missingFeatures,missing)
  assert.ok(Array.isArray(result.reasons))
  if(level!=='match')assert.ok(result.reasons.length>0)
 })
}

test('an older peer is degraded with named missing features',()=>{
 const result=compatible(local,older)
 assert.equal(result.level,'degraded')
 assert.ok(result.missingFeatures.includes('capabilityContract'))
 assert.ok(result.reasons.some(r=>r.includes('capabilityContract')))
 const status=peerStatus(undefined)
 assert.deepEqual([status.level,status.legacy,status.peerContract],['degraded',true,LEGACY_CONTRACT])
 assert.equal(supports(status,'tasks'),true)
 assert.equal(supports(status,'capabilityContract'),false)
 assert.equal(supports(compatible(local,{...local,contract:99}),'state'),false)
})

test('a peer two versions older is incompatible',()=>{
 const local2={...local,contract:CONTRACT_VERSION+1}
 const result=compatible(local2,{...local,contract:CONTRACT_VERSION-1})
 assert.equal(result.level,'incompatible')
 assert.match(result.reasons[0],/more than one version older/)
})

test('a peer without a descriptor stays degraded with legacy features after future version bumps',()=>{
 for(const bump of [1,2,5]){
  const future={...local,contract:CONTRACT_VERSION+bump,features:[...local.features,'futureFeature'+bump]}
  for(const remote of [undefined,null]){
   const result=compatible(future,remote)
   assert.deepEqual([result.ok,result.level],[true,'degraded'],String(bump))
   assert.deepEqual(result.missingFeatures,future.features.filter(f=>!featuresAt(LEGACY_CONTRACT).includes(f)))
   for(const f of featuresAt(LEGACY_CONTRACT))assert.equal(supports(result,f),true,f)
   assert.equal(supports(result,'futureFeature'+bump),false)
  }
  // An explicit descriptor that old is still incompatible.
  assert.equal(compatible(future,{...local,contract:LEGACY_CONTRACT,features:featuresAt(LEGACY_CONTRACT)}).level,'incompatible')
 }
})

test('unknown models and efforts are reported and never substituted',()=>{
 const remote={...local,models:[...local.models,'gpt-9-mystery'],efforts:[...local.efforts,'turbo']}
 const parsed=validateDescriptor(remote)
 assert.equal(parsed.ok,true)
 // Validation keeps the unknown id verbatim instead of replacing it.
 assert.deepEqual(parsed.ok&&parsed.descriptor.models,remote.models)
 const result=compatible(local,remote)
 assert.equal(result.level,'match')
 assert.ok(result.reasons.some(r=>r.includes('gpt-9-mystery')&&/never replaced/.test(r)))
 assert.ok(result.reasons.some(r=>r.includes('turbo')))
 assert.deepEqual(Object.keys(result).sort(),['level','missingFeatures','ok','reasons'])
 for(const m of MODELS)assert.ok(!result.reasons.some(r=>r.includes(m)),'no canonical model is offered instead: '+m)
})

const hostile=new Proxy({},{ownKeys(){throw Error('trap')}})
const throwing={...local}
Object.defineProperty(throwing,'models',{enumerable:true,get(){throw Error('getter')}})
const invalid:[string,unknown][]=[
 ['null',null],['string','descriptor'],['number',1],['array',[local]],['class instance',new Date()],
 ['missing field',{contract:1,app:'nexus',models:[],efforts:[]}],
 ['extra field',{...local,root:'C:\\AIProjects\\Kugelbrause'}],
 ['fractional contract',{...local,contract:1.5}],['negative contract',{...local,contract:-1}],
 ['path as app',{...local,app:'C:\\Users\\owner'}],['path as model',{...local,models:['../secret']}],
 ['account as effort',{...local,efforts:['owner@example.com']}],['path as feature',{...local,features:['a/b']}],
 ['duplicate model',{...local,models:['claude-opus','claude-opus']}],['non-text model',{...local,models:[1]}],
 ['oversized list',{...local,features:Array.from({length:65},(_,i)=>'f'+i)}],
 ['oversized entry',{...local,models:['m'+'x'.repeat(64)]}],
 ['too many fields',Object.fromEntries(Array.from({length:100},(_,i)=>['k'+i,i]))],
 ['oversized total',{...local,models:Array.from({length:64},(_,i)=>'m'.repeat(60)+i),efforts:Array.from({length:64},(_,i)=>'e'.repeat(60)+i)}],
 ['proxy trap',hostile],['throwing getter',throwing]
]
for(const [name,value] of invalid){
 test('validateDescriptor rejects '+name+' without throwing',()=>{
  const result=validateDescriptor(value)
  assert.equal(result.ok,false)
  assert.equal(typeof (result as any).reason,'string')
  assert.equal(compatible(local,value).level,value===null?'degraded':'incompatible')
 })
}
