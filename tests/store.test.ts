import assert from 'node:assert/strict'
import test from 'node:test'
import {migrate, migrateTeams, pinTeam, profiles, project} from '../engine/coordinator/core.ts'
import {presetAction, teamFor} from '../engine/coordinator/team-presets.ts'
import {eventRecord, ownerPayload, restore, serialize} from '../engine/workspace/store.ts'
import {CONTRACT_VERSION, compatibilityStatus, describeLocal, validateDescriptor} from '../src/shared/contract.ts'

// These checks exercise the exact document and payload formats used by the store without
// opening a database, so no workspace state or system sampler is touched.
const A = 'gpt-6.3-astra'
const claude = ['low', 'medium', 'high', 'xhigh', 'max']
const choices = [
 {name: A, levels: [...claude, 'ultra']},
 {name: 'claude-sonnet', levels: claude},
 {name: 'claude-opus', levels: claude},
 {name: 'claude-fable', levels: claude}
]

function workspace() {
 return migrateTeams(migrate({model: A, effort: 'low', profiles: profiles(), boards: [project('Alpha', 'in-memory'), project('Beta', 'in-memory')]}, ''))
}

test('presets, project teams and run snapshots persist and reload unchanged', () => {
 const db: any = workspace()
 const [alpha, beta] = db.boards
 presetAction(db, alpha, {action: 'apply', presetId: 'complex-engineering'}, choices)
 presetAction(db, beta, {action: 'save', name: 'Beta team'}, choices)
 alpha.runs.push({id: 'r', teamId: pinTeam(alpha, alpha.team)})
 alpha.events.push({msg: 'event rows are stored separately'})
 const doc = serialize(db)
 assert.deepEqual(JSON.parse(doc).boards[0].events, [])
 const reloaded: any = restore(doc, '')
 assert.deepEqual(reloaded.presets, db.presets)
 assert.equal(reloaded.presets.at(-1).name, 'Beta team')
 assert.deepEqual(reloaded.boards[0].team, alpha.team)
 assert.deepEqual(reloaded.boards[1].team, beta.team)
 assert.deepEqual(reloaded.boards[0].snapshots, alpha.snapshots)
 assert.equal(reloaded.boards[0].runs[0].teamId, alpha.runs[0].teamId)
 // Reloading again is idempotent.
 assert.equal(serialize(restore(serialize(reloaded), '')), serialize(reloaded))
})

test('the chat style survives a restart and reaches This PC', () => {
 const db: any = workspace()
 for (const chatStyle of ['technical', 'simple']) {
  db.chatStyle = chatStyle
  const reloaded: any = restore(serialize(db), '')
  assert.equal(reloaded.chatStyle, chatStyle)
  assert.equal(JSON.parse(ownerPayload(reloaded, choices, {total: 1})).chatStyle, chatStyle)
 }
 for (const chatStyle of [undefined, null, 'Simple', 7, ['simple']]) {
  assert.equal(Object.hasOwn(restore(JSON.stringify({...JSON.parse(serialize(db)), chatStyle}), ''), 'chatStyle'), false)
 }
})

test('the last opened project survives a restart and reaches This PC', () => {
 const db: any = workspace()
 db.lastOpened = 'Beta'
 const reloaded: any = restore(serialize(db), '')
 assert.equal(reloaded.lastOpened, 'Beta')
 assert.equal(JSON.parse(ownerPayload(reloaded, choices, {total: 1})).lastOpened, 'Beta')
 // A document from before 3.9 has no such field, and a damaged one is not carried on.
 for (const lastOpened of [undefined, null, 7, ['Beta']]) {
  assert.equal(Object.hasOwn(restore(JSON.stringify({...JSON.parse(serialize(db)), lastOpened}), ''), 'lastOpened'), false)
 }
})

test('a legacy document without teams migrates once and new boards receive Default', () => {
 const legacy = JSON.stringify({
  model: 'claude-opus',
  effort: 'high',
  coordinator: {model: 'claude-fable', effort: 'max', mixed: true},
  profiles: profiles(),
  boards: [{name: 'Old', root: 'in-memory', tasks: [], runs: [], chat: [], auto: [], events: []}]
 })
 const db: any = restore(legacy, '')
 assert.equal(db.presets[0].id, 'default')
 assert.deepEqual([db.presets[0].model, db.presets[0].effort], ['claude-opus', 'high'])
 assert.deepEqual(db.presets[0].coordinator, {model: 'claude-fable', effort: 'max', mixed: true})
 assert.deepEqual(db.boards[0].team, db.presets[0])
 const added: any = project('New', 'in-memory')
 db.boards.push(added)
 const reloaded: any = restore(serialize(db), '')
 assert.deepEqual(reloaded.boards[1].team, db.presets[0])
 assert.equal(restore(null, '').presets.length, 10)
})

test('the owner payload carries presets and effective teams but omits internal execution records', () => {
 const db: any = workspace()
 const [alpha] = db.boards
 presetAction(db, alpha, {action: 'apply', presetId: 'maximum-quality'}, choices)
 alpha.runs.push({id: 'r', teamId: pinTeam(alpha, alpha.team), prompt: 'raw prompt', result: 'x'.repeat(900)})
 alpha.threadTeams = [['thread', 'key']]
 db.boards.push(project('Gamma', 'in-memory'))
 const payload = JSON.parse(ownerPayload(db, choices, {total: 1}))
 assert.equal(payload.presets.length, 10)
 assert.deepEqual(payload.boards[2].team, JSON.parse(JSON.stringify(db.presets[0])), 'new projects appear with their Default copy')
 assert.deepEqual(payload.boards[0].team, alpha.team)
 assert.deepEqual(payload.boards[1].team, teamFor(db, db.boards[1]))
 assert.equal(payload.boards[0].snapshots, undefined)
 assert.equal(payload.boards[0].threadTeams, undefined)
 assert.equal(payload.boards[0].runs[0].prompt, undefined)
 assert.equal(payload.boards[0].runs[0].result.length, 600)
 assert.deepEqual(payload.models, choices)
})

test('the owner payload carries one path-free engine descriptor built from the models the engine offers', () => {
 const db: any = workspace()
 db.boards[0].root = 'C:\\Users\\owner\\AIProjects\\Alpha'
 const payload = JSON.parse(ownerPayload(db, choices, {total: 1}))
 const d = payload.engineContract
 assert.deepEqual(validateDescriptor(d), {ok: true, descriptor: d})
 assert.deepEqual(Object.keys(d), ['contract', 'app', 'models', 'efforts', 'features'])
 assert.equal(d.contract, CONTRACT_VERSION)
 // Exactly the ids and efforts passed as the engine's runtime choices (openStore passes core.ts models()).
 assert.deepEqual(
  d.models,
  choices.map(m => m.name)
 )
 assert.deepEqual(d.efforts, [...new Set(choices.flatMap(m => m.levels))])
 assert.doesNotMatch(JSON.stringify(d), /[\\/@]|Users|owner|AIProjects|Alpha|Beta|in-memory|nexus-stdio/)
 // A wider runtime offer, such as a cached Codex model, is reported in full and still matches this bundle.
 const wider = [{name: 'gpt-6.4-sol', levels: ['low', 'high', 'ultra']}, ...choices]
 const offered = JSON.parse(ownerPayload(db, wider, {total: 1})).engineContract
 assert.deepEqual(
  offered.models,
  wider.map(m => m.name)
 )
 const status = compatibilityStatus(describeLocal(), offered)
 assert.deepEqual([status.level, status.unknownModels, status.unknownEfforts], ['match', [], []])
 // The descriptor is the only addition; every other field is what it was.
 const {engineContract, ...rest} = payload
 assert.deepEqual(Object.keys(rest), Object.keys(JSON.parse(JSON.stringify({...db, boards: [], models: choices, resources: {total: 1}, nexusPath: ''}))))
})

test('events and their frames name the step of an attempt, never the attempt itself', () => {
 const b: any = {
  tasks: [
   {id: 'step', title: 'Fix', status: 'Running', depends: []},
   {id: 'step-a1', title: 'Fix', status: 'Running', kind: 'attempt', parent: 'step', depends: []}
  ]
 }
 const run = {id: 'r', task: 'step-a1'}
 const {time, ...event} = eventRecord(b, 'Developer', 'Started', run, 'state')
 assert.deepEqual(event, {title: 'Developer', msg: 'Started', task: 'step', run: 'r', type: 'state', frame: [['step', 'Fix', 'Running', []]]})
 assert.ok(time)
 assert.equal(eventRecord(b, 'Coordinator', 'Ready', undefined, 'info', 'step').task, 'step')
 assert.equal(eventRecord(b, 'Coordinator', 'Ready', null, 'info').task, undefined)
 assert.equal('frame' in eventRecord(b, 'Coordinator', 'Ready', null, 'info'), false)
 assert.equal(eventRecord(b, 'x', 'y'.repeat(7000), null, 'info').msg.length, 6000)
})
