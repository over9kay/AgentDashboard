import assert from 'node:assert/strict'
import test from 'node:test'
import {migrate,profiles,project} from './core.ts'
import {ensureTeams,presetAction,teamFor} from './team-presets.ts'

const A='gpt-6.3-astra',O='claude-opus',F='claude-fable'
const choices=[
  {name:A,levels:['low','medium','high','xhigh','max','ultra']},
  {name:'claude-sonnet',levels:['low','medium','high','xhigh','max']},
  {name:O,levels:['low','medium','high','xhigh','max']},
  {name:F,levels:['low','medium','high','xhigh','max']}
]
// [id, name, coordinator, worker default, mixed, Reviewer]
const matrix:any[]=[
  ['quick-fixes','Quick fixes',[A,'medium'],[A,'low'],false,[A,'medium']],
  ['feature-development','Feature development',[A,'ultra'],[A,'medium'],false,[O,'high']],
  ['complex-engineering','Complex engineering',[F,'max'],[A,'high'],false,[F,'high']],
  ['ui-design','UI & design',[O,'max'],[O,'high'],false,[A,'high']],
  ['game-development','Game development',[F,'max'],[A,'medium'],true,[O,'high']],
  ['debugging','Debugging',[A,'ultra'],[A,'high'],false,[F,'high']],
  ['research-planning','Research & planning',[F,'max'],[A,'high'],true,[A,'ultra']],
  ['maximum-quality','Maximum quality',[F,'max'],[A,'max'],true,[F,'max']],
  ['economy','Economy',[A,'medium'],[A,'low'],false,[A,'low']]
]

function fixture(){
  const list:any[]=profiles()
  const developer=list.find(p=>p.name==='Developer')
  Object.assign(developer,{prompt:'Follow our house style. Never edit vendor folders.',scope:'src',enforce:true,minutes:30})
  Object.assign(list.find(p=>p.name==='Frontend'),{model:A,effort:'high'})
  list.push({name:'Security Auditor',role:'Reviewer',prompt:'Audit authentication flows. Never read secrets.',
    model:O,effort:'high',scope:'src/auth',enforce:true,minutes:20})
  const db:any=migrate({model:A,effort:'medium',coordinator:{model:O,effort:'max',mixed:true},profiles:list,
    boards:[project('Alpha','in-memory'),project('Beta','in-memory')]},'')
  const [alpha,beta]=db.boards
  alpha.tasks.push({id:'t1',title:'Keep me'});alpha.memory='Project notes'
  const original={id:'default',name:'Default',builtin:true,model:A,effort:'medium',
    coordinator:{model:O,effort:'max',mixed:true},profiles:structuredClone(db.profiles)}
  return {db,alpha,beta,original}
}
const act=(db:any,b:any,d:any,list:any[]=choices):any=>presetAction(db,b,d,list)
function rejects(db:any,b:any,d:any,reason:RegExp,list:any[]=choices){
  const before=structuredClone(db)
  assert.throws(()=>act(db,b,d,list),reason)
  assert.deepEqual(db,before,'a rejected team action must not change any data')
}

test('migration snapshots the original setup exactly once and is idempotent',()=>{
  const {db,original}=fixture()
  const first=ensureTeams(db)
  assert.equal(first.length,10)
  assert.deepEqual(first[0],original)
  assert.notEqual(first[0].profiles,db.profiles)
  const copy=structuredClone(first)
  db.profiles.find(p=>p.name==='Developer').prompt='Edited later'
  db.profiles.push({name:'Later',role:'Builder',prompt:'x',model:'',effort:'',scope:'',minutes:0})
  Object.assign(db,{model:O,effort:'high'});db.coordinator.mixed=false
  const second=ensureTeams(db)
  assert.equal(second,first)
  assert.deepEqual(second,copy)
  assert.deepEqual(second[0],original)
  assert.throws(()=>{second[0].profiles[1].prompt='tamper'},TypeError)
  assert.throws(()=>{second[1].model=O},TypeError)
  // A persisted Default survives reloads even after the live settings changed.
  const reloaded=JSON.parse(JSON.stringify(db))
  reloaded.profiles=profiles();reloaded.model=O
  assert.deepEqual(ensureTeams(reloaded),copy)
  assert.deepEqual(ensureTeams(reloaded),copy)
})

test('migration restores tampered built-ins and keeps custom presets after them',()=>{
  const {db,original}=fixture()
  const custom={id:'custom-1',name:'Mine',builtin:true,model:A,effort:'low',coordinator:{model:A,effort:'low',mixed:false},profiles:[]}
  db.presets=[custom,{id:'quick-fixes',name:'Quick fixes',builtin:true,model:O,effort:'max'}]
  const presets=ensureTeams(db)
  assert.deepEqual(presets.map(p=>p.id),['default',...matrix.map(m=>m[0]),'custom-1'])
  assert.deepEqual(presets[0],original)
  assert.equal(presets[1].model,A)
  assert.equal(presets[10],custom)
  assert.equal(custom.builtin,false)
})

test('built-ins follow the specified order and routing matrix while preserving personal settings',()=>{
  const {db,original}=fixture()
  const presets=ensureTeams(db)
  assert.deepEqual(presets.map(p=>p.name),['Default',...matrix.map(m=>m[1])])
  assert.ok(presets.every(p=>p.builtin===true))
  matrix.forEach(([id,name,coordinator,worker,mixed,reviewer],i)=>{
    const p=presets[i+1]
    assert.equal(p.id,id);assert.equal(p.name,name)
    assert.deepEqual(p.coordinator,{model:coordinator[0],effort:coordinator[1],mixed})
    assert.deepEqual([p.model,p.effort],worker)
    const byName=(n:string)=>p.profiles.find(a=>a.name===n)
    assert.deepEqual([byName('Reviewer').model,byName('Reviewer').effort],reviewer)
    assert.deepEqual([byName('Coordinator').model,byName('Coordinator').effort],coordinator)
    assert.equal(p.profiles.length,original.profiles.length)
    for(const profile of p.profiles){
      const source=original.profiles.find(a=>a.name===profile.name)
      assert.equal(profile.role,source.role)
      assert.equal(profile.scope,source.scope)
      assert.equal(profile.enforce,source.enforce)
      assert.equal(profile.minutes,source.minutes)
      assert.ok(profile.prompt.startsWith(source.prompt),'personal prompt preserved for '+profile.name)
      assert.ok(profile.prompt.includes(name+' focus: '),'scheme instruction for '+profile.name)
      if(profile.role!=='Coordinator'&&profile.name!=='Reviewer')assert.deepEqual([profile.model,profile.effort],['',''])
    }
    if(mixed)assert.ok(p.profiles.filter(a=>a.role==='Builder').every(a=>!a.model&&!a.effort))
  })
  const focus=new Set(presets.slice(1).map(p=>p.profiles.find(a=>a.name==='Developer').prompt))
  assert.equal(focus.size,9,'every scheme has distinct builder instructions')
})

test('working copies start from Default and are deeply isolated',()=>{
  const {db,alpha,beta,original}=fixture()
  const a=teamFor(db,alpha),b=teamFor(db,beta)
  assert.equal(teamFor(db,alpha),a)
  assert.deepEqual(a,original);assert.deepEqual(b,original)
  assert.notEqual(a,db.presets[0]);assert.notEqual(a.profiles,b.profiles);assert.notEqual(a.coordinator,db.presets[0].coordinator)
  a.profiles[1].prompt='Alpha only';a.coordinator.model=A;a.profiles.push({name:'Extra'})
  assert.deepEqual(db.presets[0],original);assert.deepEqual(b,original)
  db.profiles[1].prompt='Settings edit'
  assert.deepEqual(db.presets[0],original)
  // Aliased preset data is replaced with an independent copy.
  beta.team={...structuredClone(original),profiles:db.presets[3].profiles}
  const repaired=teamFor(db,beta)
  assert.notEqual(repaired.profiles,db.presets[3].profiles)
  repaired.profiles[0].prompt='safe'
  assert.notEqual(db.presets[3].profiles[0].prompt,'safe')
})

test('apply, reset, save, rename and delete work on independent copies',()=>{
  const {db,alpha,beta,original}=fixture()
  teamFor(db,beta)
  const betaBefore=structuredClone(beta)
  for(const preset of ensureTeams(db)){
    const {team}=act(db,alpha,{action:'apply',presetId:preset.id})
    assert.equal(alpha.team,team);assert.deepEqual(team,preset)
    assert.notEqual(team.profiles,preset.profiles);assert.notEqual(team.profiles[0],preset.profiles[0])
  }
  alpha.team.profiles[0].prompt='changed';alpha.team.effort='high'
  assert.deepEqual(act(db,alpha,{action:'reset'}).team,original)
  alpha.team.effort='high'
  const created=act(db,alpha,{action:'save',name:'  My team '}).preset
  const saved=db.presets[10]
  assert.equal(db.presets.length,11)
  assert.match(created.id,/^custom-/)
  assert.deepEqual(created,saved)
  assert.equal(saved.name,'My team');assert.equal(saved.builtin,false);assert.equal(saved.effort,'high')
  assert.deepEqual(Object.keys(saved.profiles[0]).sort(),['effort','enforce','minutes','model','name','prompt','role','scope'])
  assert.deepEqual([alpha.team.id,alpha.team.name,alpha.team.builtin],[saved.id,'My team',false])
  alpha.team.profiles[0].prompt='after save'
  assert.notEqual(saved.profiles[0].prompt,'after save')
  alpha.team.model=O;alpha.team.effort='max'
  act(db,alpha,{action:'save',presetId:saved.id})
  assert.deepEqual([db.presets[10].id,db.presets[10].name,db.presets[10].model,db.presets[10].effort],[saved.id,'My team',O,'max'])
  act(db,alpha,{action:'save',presetId:saved.id,name:'Team B'})
  assert.equal(db.presets[10].name,'Team B')
  act(db,alpha,{action:'rename',presetId:saved.id,name:'Team C'})
  assert.equal(db.presets[10].name,'Team C')
  act(db,alpha,{action:'apply',presetId:saved.id})
  assert.deepEqual(alpha.team,db.presets[10]);assert.notEqual(alpha.team,db.presets[10])
  assert.deepEqual(act(db,alpha,{action:'delete',presetId:saved.id}),{deleted:saved.id})
  assert.equal(db.presets.length,10)
  assert.equal(alpha.team.id,saved.id,'the working copy outlives its deleted preset')
  assert.deepEqual(db.presets[0],original)
  assert.deepEqual(alpha.tasks,[{id:'t1',title:'Keep me'}]);assert.equal(alpha.memory,'Project notes')
  assert.deepEqual(beta,betaBefore)
})

test('invalid actions are rejected before any mutation',()=>{
  const {db,alpha}=fixture()
  teamFor(db,alpha);teamFor(db,db.boards[1])
  act(db,alpha,{action:'save',name:'Custom'})
  const customId=db.presets[10].id
  rejects(db,alpha,null,/Invalid team request/)
  rejects(db,alpha,{action:'explode'},/Unsupported team action/)
  rejects(db,alpha,{action:'reset'},/Model choices/,null)
  rejects(db,alpha,{action:'apply',presetId:'missing'},/Unknown team preset/)
  rejects(db,alpha,{action:'apply'},/Choose a team preset/)
  rejects(db,alpha,{action:'apply',presetId:'complex-engineering'},/Unsupported model or effort/,choices.filter(c=>c.name!==F))
  rejects(db,alpha,{action:'save',presetId:'economy',name:'Economy'},/Built-in/)
  rejects(db,alpha,{action:'save',presetId:'default'},/Built-in/)
  rejects(db,alpha,{action:'save',name:' quick FIXES '},/already exists/)
  rejects(db,alpha,{action:'save',name:'custom'},/already exists/)
  rejects(db,alpha,{action:'save',name:'x'.repeat(61)},/up to 60/)
  rejects(db,alpha,{action:'save',name:'   '},/valid text/)
  rejects(db,alpha,{action:'rename',presetId:'default',name:'Mine'},/Built-in/)
  rejects(db,alpha,{action:'rename',presetId:customId,name:'Default'},/already exists/)
  rejects(db,alpha,{action:'delete',presetId:'quick-fixes'},/Built-in/)
  rejects(db,alpha,{action:'delete',presetId:'default'},/Built-in/)
  // Look the profile up after each reset because reset replaces the working copy.
  const developer=()=>alpha.team.profiles.find(p=>p.name==='Developer')
  const invalid:[()=>void,RegExp][]=[
    [()=>{developer().role='Wizard'},/Invalid role/],
    [()=>{developer().role='Coordinator'},/Only the Coordinator/],
    [()=>{developer().prompt='x'.repeat(10001)},/up to 10000/],
    [()=>{developer().scope='../outside'},/project-relative/],
    [()=>{developer().scope='src/*'},/project-relative/],
    [()=>{developer().scope='/etc'},/project-relative/],
    [()=>{developer().minutes=5000},/number from 0 to 1440/],
    [()=>{developer().enforce='yes'},/scope enforcement/],
    [()=>{Object.assign(developer(),{model:O,effort:'ultra'})},/Unsupported model or effort for Developer/],
    [()=>{alpha.team.effort='extreme'},/Unsupported model or effort/],
    [()=>{alpha.team.coordinator.mixed='yes'},/mixed worker models/],
    [()=>{alpha.team.profiles.push({...structuredClone(developer()),name:'developer'})},/Duplicate profile/],
    [()=>{alpha.team.profiles=alpha.team.profiles.filter(p=>p.name!=='Reviewer')},/needs a Reviewer/],
    [()=>{alpha.team.profiles=Array.from({length:41},(_,i)=>({name:'P'+i,role:'Builder',prompt:'x'}))},/1 to 40 profiles/]
  ]
  for(const [mutate,reason] of invalid){
    act(db,alpha,{action:'reset'})
    mutate()
    rejects(db,alpha,{action:'save',name:'Broken'},reason)
    rejects(db,alpha,{action:'save',presetId:customId},reason)
  }
  act(db,alpha,{action:'reset'})
  rejects(db,alpha,{action:'import'},/Choose a team to import/)
  rejects(db,alpha,{action:'import',team:{...structuredClone(db.presets[1]),model:'gpt-unknown'}},/Unsupported model/)
  rejects(db,alpha,{action:'import',team:{...structuredClone(db.presets[1]),name:'y'.repeat(61)}},/up to 60/)
})

test('imports are whitelisted, cannot silently weaken scopes and leave other data untouched',()=>{
  const {db,alpha,beta}=fixture()
  teamFor(db,alpha);teamFor(db,beta)
  const raw=JSON.parse(JSON.stringify({name:'Partner team',id:'default',builtin:true,apiKey:'sk-secret',token:'ghp_token',credentials:{password:'hunter2'},
    model:A,effort:'high',coordinator:{model:F,effort:'max',mixed:true,secret:'x'},
    profiles:[
      {name:'Coordinator',role:'Coordinator',prompt:'Lead carefully.',model:A,effort:'low',apiKey:'k'},
      {name:'Developer',role:'Builder',prompt:'Build it.',scope:'src/ui',enforce:true,minutes:10,env:{TOKEN:'x'}},
      {name:'Reviewer',role:'Reviewer',prompt:'Review it.',model:O,effort:'high',password:'p'}
    ]}).replace('{"name":"Partner team"','{"__proto__":{"polluted":true},"name":"Partner team"'))
  const presetsBefore=structuredClone(db.presets),betaBefore=structuredClone(beta)
  const {team}=act(db,alpha,{action:'import',team:raw})
  assert.equal(alpha.team,team)
  assert.deepEqual(team,{id:'imported',name:'Partner team',builtin:false,model:A,effort:'high',coordinator:{model:F,effort:'max',mixed:true},profiles:[
    {name:'Coordinator',role:'Coordinator',prompt:'Lead carefully.',model:F,effort:'max',scope:'',enforce:false,minutes:0},
    {name:'Developer',role:'Builder',prompt:'Build it.',model:'',effort:'',scope:'src/ui',enforce:true,minutes:10},
    {name:'Reviewer',role:'Reviewer',prompt:'Review it.',model:O,effort:'high',scope:'',enforce:false,minutes:0}]})
  assert.doesNotMatch(JSON.stringify(team),/secret|ghp_|hunter2|TOKEN|apiKey|password|polluted/)
  assert.equal(({} as any).polluted,undefined)
  assert.notEqual(team.profiles,raw.profiles)
  raw.profiles[1].prompt='mutated source'
  assert.equal(team.profiles[1].prompt,'Build it.')
  assert.deepEqual(db.presets,presetsBefore);assert.deepEqual(beta,betaBefore)
  assert.deepEqual(alpha.tasks,[{id:'t1',title:'Keep me'}]);assert.equal(alpha.memory,'Project notes')
  assert.deepEqual(Object.keys(alpha).filter(k=>!(k in betaBefore)),[])

  // Weakening an enforced scope requires explicit confirmation.
  const imported=(developer:object)=>({...structuredClone(team),profiles:team.profiles.map(p=>p.name==='Developer'?{...p,...developer}:p)})
  rejects(db,alpha,{action:'import',team:imported({enforce:false})},/weaken scope protection for Developer/)
  rejects(db,alpha,{action:'import',team:imported({scope:'src'})},/weaken scope protection/)
  rejects(db,alpha,{action:'import',team:imported({scope:'src/ui,lib'})},/weaken scope protection/)
  act(db,alpha,{action:'import',team:imported({scope:'./src/ui/forms/'})})
  assert.equal(alpha.team.profiles[1].scope,'./src/ui/forms/')
  act(db,alpha,{action:'import',team:imported({enforce:false}),confirm:true})
  assert.equal(alpha.team.profiles[1].enforce,false)
  assert.deepEqual(db.presets,presetsBefore)
})
