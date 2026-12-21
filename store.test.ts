import assert from 'node:assert/strict'
import test from 'node:test'
import {migrate,migrateTeams,pinTeam,profiles,project} from './core.ts'
import {presetAction,teamFor} from './team-presets.ts'
import {ownerPayload,restore,serialize} from './store.ts'

// These checks exercise the exact document and payload formats used by the store without
// opening a database, so no workspace state or system sampler is touched.
const A='gpt-6.3-astra'
const claude=['low','medium','high','xhigh','max']
const choices=[{name:A,levels:[...claude,'ultra']},{name:'claude-sonnet',levels:claude},{name:'claude-opus',levels:claude},{name:'claude-fable',levels:claude}]

function workspace(){
  return migrateTeams(migrate({model:A,effort:'low',profiles:profiles(),boards:[project('Alpha','in-memory'),project('Beta','in-memory')]},''))
}

test('presets, project teams and run snapshots persist and reload unchanged',()=>{
  const db:any=workspace()
  const [alpha,beta]=db.boards
  presetAction(db,alpha,{action:'apply',presetId:'complex-engineering'},choices)
  presetAction(db,beta,{action:'save',name:'Beta team'},choices)
  alpha.runs.push({id:'r',teamId:pinTeam(alpha,alpha.team)})
  alpha.events.push({msg:'event rows are stored separately'})
  const doc=serialize(db)
  assert.deepEqual(JSON.parse(doc).boards[0].events,[])
  const reloaded:any=restore(doc,'')
  assert.deepEqual(reloaded.presets,db.presets)
  assert.equal(reloaded.presets.at(-1).name,'Beta team')
  assert.deepEqual(reloaded.boards[0].team,alpha.team)
  assert.deepEqual(reloaded.boards[1].team,beta.team)
  assert.deepEqual(reloaded.boards[0].snapshots,alpha.snapshots)
  assert.equal(reloaded.boards[0].runs[0].teamId,alpha.runs[0].teamId)
  // Reloading again is idempotent.
  assert.equal(serialize(restore(serialize(reloaded),'')),serialize(reloaded))
})

test('a legacy document without teams migrates once and new boards receive Default',()=>{
  const legacy=JSON.stringify({model:'claude-opus',effort:'high',coordinator:{model:'claude-fable',effort:'max',mixed:true},
    profiles:profiles(),boards:[{name:'Old',root:'in-memory',tasks:[],runs:[],chat:[],auto:[],events:[]}]})
  const db:any=restore(legacy,'')
  assert.equal(db.presets[0].id,'default')
  assert.deepEqual([db.presets[0].model,db.presets[0].effort],['claude-opus','high'])
  assert.deepEqual(db.presets[0].coordinator,{model:'claude-fable',effort:'max',mixed:true})
  assert.deepEqual(db.boards[0].team,db.presets[0])
  const added:any=project('New','in-memory')
  db.boards.push(added)
  const reloaded:any=restore(serialize(db),'')
  assert.deepEqual(reloaded.boards[1].team,db.presets[0])
  assert.equal(restore(null,'').presets.length,10)
})

test('the owner payload carries presets and effective teams but omits internal execution records',()=>{
  const db:any=workspace()
  const [alpha]=db.boards
  presetAction(db,alpha,{action:'apply',presetId:'maximum-quality'},choices)
  alpha.runs.push({id:'r',teamId:pinTeam(alpha,alpha.team),prompt:'raw prompt',result:'x'.repeat(900)})
  alpha.threadTeams=[['thread','key']]
  db.boards.push(project('Gamma','in-memory'))
  const payload=JSON.parse(ownerPayload(db,choices,{total:1}))
  assert.equal(payload.presets.length,10)
  assert.deepEqual(payload.boards[2].team,JSON.parse(JSON.stringify(db.presets[0])),'new projects appear with their Default copy')
  assert.deepEqual(payload.boards[0].team,alpha.team)
  assert.deepEqual(payload.boards[1].team,teamFor(db,db.boards[1]))
  assert.equal(payload.boards[0].snapshots,undefined)
  assert.equal(payload.boards[0].threadTeams,undefined)
  assert.equal(payload.boards[0].runs[0].prompt,undefined)
  assert.equal(payload.boards[0].runs[0].result.length,600)
  assert.deepEqual(payload.models,choices)
})
