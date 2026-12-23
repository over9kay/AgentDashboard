import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
 createPlan,
 localClaudeVersions,
 migrate,
 migrateTeams,
 mixedModels,
 models,
 offeredModels,
 profiles,
 project,
 routingChoices
} from '../engine/coordinator/core.ts'
import {claudeModels, claudeVersions} from '../engine/providers/claude.ts'
import {presetAction} from '../engine/coordinator/team-presets.ts'
import {CLAUDE_VERSIONS, isClaudeVersion} from '../src/shared/claude-models.ts'
import {MODELS, compatibilityStatus, describeEngine, describeLocal, validateDescriptor} from '../src/shared/contract.ts'

type Profile = {name: string; role: string; prompt: string; model: string; effort: string; scope: string; minutes: number}
type Choice = {name: string; levels: string[]}

const A = 'gpt-6.3-astra'
const claude = ['low', 'medium', 'high', 'xhigh', 'max']
const families: Choice[] = [{name: A, levels: [...claude, 'ultra']}, ...claudeModels()]
const offered: Choice[] = [...families, ...claudeVersions()]

// Runs with the listed environment variables replaced and restores every one of them afterwards.
function withEnv(values: Record<string, string | undefined>, run: () => void) {
 const saved = Object.fromEntries(Object.keys(values).map(key => [key, process.env[key]]))
 try {
  for (const [key, value] of Object.entries(values)) {
   if (value === undefined) delete process.env[key]
   else process.env[key] = value
  }
  run()
 } finally {
  for (const [key, value] of Object.entries(saved)) {
   if (value === undefined) delete process.env[key]
   else process.env[key] = value
  }
 }
}
// A temporary folder owned by one test. Only this folder is removed.
function withFolder(run: (dir: string) => void) {
 const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nexus-claude-routing-'))
 try {
  run(dir)
 } finally {
  fs.rmSync(dir, {recursive: true, force: true})
 }
}
// A home folder without a Codex cache, so models() offers exactly the built-in default and the families.
const isolated = (run: (dir: string) => void) => withFolder(dir => withEnv({HOME: dir, USERPROFILE: dir, ORBIT_CLAUDE_MODELS: undefined}, () => run(dir)))

const workspace = (): any =>
 migrateTeams(
  migrate(
   {
    model: A,
    effort: 'medium',
    coordinator: {model: 'claude-opus', effort: 'high', mixed: false},
    profiles: profiles(),
    boards: [project('Alpha', 'in-memory')]
   },
   ''
  )
 )
// The 3.7 rule: the worker default plus the canonical families, limited to the offered choices.
const legacyRouting = (team: any, choices: Choice[]) => choices.filter(m => m.name === team.model || mixedModels.includes(m.name))

test('offeredModels keeps models() first and appends the exact versions', () => {
 isolated(() => {
  assert.deepEqual(models(), families)
  assert.ok(!models().some(m => isClaudeVersion(m.name)))
  assert.deepEqual(offeredModels([]), [...models(), ...claudeVersions()])
  assert.deepEqual(offeredModels([]), offered)
  assert.deepEqual(offeredModels(['claude-opus-5-7', 'claude-opus-5-6', 'claude-opus-5.8', 'opus', 'claude-opus-5-7']), [
   ...offered,
   {name: 'claude-opus-5-7', levels: claude}
  ])
  assert.deepEqual(offeredModels('claude-opus-5-7'), offered)
 })
})

test('localClaudeVersions reads only a small regular JSON file and never throws', () => {
 withFolder(dir => {
  const file = (name: string, text: string) => {
   const target = path.join(dir, name)
   fs.writeFileSync(target, text)
   return target
  }
  assert.deepEqual(localClaudeVersions(path.join(dir, 'missing.json')), [])
  assert.deepEqual(localClaudeVersions(dir), [])
  assert.deepEqual(localClaudeVersions(file('invalid.json', '["claude-opus-5-7"')), [])
  assert.deepEqual(localClaudeVersions(file('object.json', '{"models":["claude-opus-5-7"]}')), [])
  assert.deepEqual(localClaudeVersions(file('text.json', '"claude-opus-5-7"')), [])
  assert.deepEqual(localClaudeVersions(file('empty.json', '')), [])
  const list = '["claude-opus-5-7"]'
  assert.deepEqual(localClaudeVersions(file('limit.json', list + ' '.repeat(16384 - list.length))), ['claude-opus-5-7'])
  assert.deepEqual(localClaudeVersions(file('oversized.json', list + ' '.repeat(16385 - list.length))), [])
  const content = JSON.stringify(['claude-opus-5-7', 'opus', 5, null, 'claude-opus-5-7', 'claude-sonnet-6 ', 'claude-fable-6', 'claude-opus-5-6'])
  const mixed = file('mixed.json', content)
  assert.deepEqual(localClaudeVersions(mixed), ['claude-opus-5-7', 'claude-fable-6', 'claude-opus-5-6'])
  assert.equal(fs.readFileSync(mixed, 'utf8'), content, 'the file is never written')
  // ORBIT_CLAUDE_MODELS names the file, and offeredModels() reads it by default.
  withEnv({ORBIT_CLAUDE_MODELS: mixed, HOME: dir, USERPROFILE: dir}, () => {
   assert.deepEqual(localClaudeVersions(), ['claude-opus-5-7', 'claude-fable-6', 'claude-opus-5-6'])
   assert.deepEqual(
    offeredModels().map(m => m.name),
    [...offered.map(m => m.name), 'claude-opus-5-7', 'claude-fable-6']
   )
  })
  withEnv({ORBIT_CLAUDE_MODELS: path.join(dir, 'missing.json')}, () => assert.deepEqual(localClaudeVersions(), []))
  // Without the variable the file sits in the Orbit folder under LOCALAPPDATA.
  fs.mkdirSync(path.join(dir, 'Orbit'))
  fs.writeFileSync(path.join(dir, 'Orbit', 'claude-models.json'), '["claude-sonnet-5-7"]')
  withEnv({ORBIT_CLAUDE_MODELS: undefined, LOCALAPPDATA: dir}, () => assert.deepEqual(localClaudeVersions(), ['claude-sonnet-5-7']))
 })
})

test('routingChoices offers an exact version only when the team itself names it', () => {
 const db = workspace()
 const team = db.boards[0].team
 const plain = routingChoices(team, offered)
 assert.deepEqual(plain, legacyRouting(team, offered))
 assert.deepEqual(
  plain.map(m => m.name),
  [A, 'claude-sonnet', 'claude-opus', 'claude-fable']
 )
 assert.deepEqual(routingChoices(team, families), legacyRouting(team, families))
 const names = (t: any) => routingChoices(t, offered).map(m => m.name)
 const base = [A, 'claude-sonnet', 'claude-opus', 'claude-fable']
 assert.deepEqual(names({...team, model: 'claude-opus-5-6'}), [...base, 'claude-opus-5-6'])
 assert.deepEqual(names({...team, coordinator: {...team.coordinator, model: 'claude-fable-5-2'}}), [...base, 'claude-fable-5-2'])
 const pinned = structuredClone(team)
 pinned.profiles.find((p: Profile) => p.name === 'Reviewer').model = 'claude-sonnet-5-5'
 assert.deepEqual(names(pinned), [...base, 'claude-sonnet-5-5'])
 // A version the team names but the engine does not offer is never added.
 assert.deepEqual(routingChoices(pinned, families), legacyRouting(pinned, families))
 assert.deepEqual(names({...team, coordinator: null, profiles: null}), base)
})

test('Mixed plans may route to a version the team uses and nothing else', () => {
 const db = workspace()
 const b = db.boards[0]
 b.team.coordinator = {model: 'claude-fable-5-2', effort: 'max', mixed: true}
 const step = (model: unknown, effort: unknown) => ({title: 'Step', profile: 'Developer', model, effort})
 const plan = (...steps: unknown[]) => JSON.stringify({reply: 'ok', steps})
 const {added} = createPlan(db, b, plan(step('claude-fable-5-2', 'max')), offered)
 assert.deepEqual([added[0].model, added[0].effort], ['claude-fable-5-2', 'max'])
 const before = b.tasks.length
 for (const bad of [
  plan(step('claude-fable-5', 'max'), step('claude-fable-5-2', 'high')),
  plan(step('claude-fable-5-2', 'high'), step('claude-opus-5-6', 'high')),
  plan(step('claude-fable-5-2', 'ultra')),
  plan(step('claude-opus-5-7', 'high'))
 ]) {
  assert.throws(() => createPlan(db, b, bad, offeredModels(['claude-opus-5-7'])), /Unsupported model or effort/)
  assert.equal(b.tasks.length, before)
 }
})

test('a team that pins a version is saved and applied only when the choices offer it', () => {
 const db = workspace()
 const b = db.boards[0]
 b.team.profiles.find((p: Profile) => p.name === 'Reviewer').model = 'claude-opus-5-6'
 b.team.profiles.find((p: Profile) => p.name === 'Reviewer').effort = 'high'
 assert.throws(() => presetAction(db, b, {action: 'save', name: 'Exact'}, families), /Unsupported model or effort/)
 const saved: any = presetAction(db, b, {action: 'save', name: 'Exact'}, offered)
 const id = saved.preset.id
 assert.equal(db.presets.find((p: any) => p.id === id).profiles.find((p: Profile) => p.name === 'Reviewer').model, 'claude-opus-5-6')
 presetAction(db, b, {action: 'apply', presetId: 'default'}, offered)
 assert.throws(() => presetAction(db, b, {action: 'apply', presetId: id}, families), /Unsupported model or effort/)
 assert.notEqual(b.team.id, id)
 const applied: any = presetAction(db, b, {action: 'apply', presetId: id}, offered)
 assert.equal(applied.team.profiles.find((p: Profile) => p.name === 'Reviewer').model, 'claude-opus-5-6')
 assert.equal(b.team.id, id)
})

test('the offered ids fit the capability contract and leave the canonical lists unchanged', () => {
 isolated(() => {
  const list = offeredModels(['claude-opus-5-7'])
  assert.equal(list.at(-1)?.name, 'claude-opus-5-7')
  for (const m of list) {
   assert.ok(m.name.length <= 64, m.name)
   assert.match(m.name, /^[a-z0-9][a-z0-9.-]*$/)
  }
  const engine = describeEngine(list)
  assert.deepEqual(validateDescriptor(engine), {ok: true, descriptor: engine})
  assert.deepEqual(
   engine.models,
   list.map(m => m.name)
  )
  const status = compatibilityStatus(describeLocal(), engine)
  assert.equal(status.level, 'match')
  assert.deepEqual(status.unknownModels, [])
  assert.deepEqual(status.unknownEfforts, [])
 })
 assert.deepEqual([...MODELS], ['gpt-6.3-astra', 'claude-sonnet', 'claude-opus', 'claude-fable'])
 assert.deepEqual(mixedModels, ['gpt-6.3-astra', 'claude-sonnet', 'claude-opus', 'claude-fable'])
 assert.equal(CLAUDE_VERSIONS.length, 8)
})
