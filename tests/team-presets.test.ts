import assert from 'node:assert/strict'
import test from 'node:test'
import {migrate, profiles, project} from '../engine/coordinator/core.ts'
import {ensureTeams, IMPORT_RESERVE, MAX_REQUEST, presetAction, presetSize, teamFor} from '../engine/coordinator/team-presets.ts'

const A = 'gpt-6.3-astra',
 O = 'claude-opus',
 F = 'claude-fable'
const choices = [
 {name: A, levels: ['low', 'medium', 'high', 'xhigh', 'max', 'ultra']},
 {name: 'claude-sonnet', levels: ['low', 'medium', 'high', 'xhigh', 'max']},
 {name: O, levels: ['low', 'medium', 'high', 'xhigh', 'max']},
 {name: F, levels: ['low', 'medium', 'high', 'xhigh', 'max']}
]
// Team records, typed by the fields these tests read. Import payloads may omit optional profile settings.
type Profile = {name: string; role: string; prompt: string; model?: string; effort?: string; scope?: string; enforce?: boolean; minutes?: number}
type Preset = {id: string; name: string; builtin: boolean; profiles: Profile[]}
// [id, name, coordinator, worker default, mixed, Reviewer]
const matrix: any[] = [
 ['quick-fixes', 'Quick fixes', [A, 'medium'], [A, 'low'], false, [A, 'medium']],
 ['feature-development', 'Feature development', [A, 'ultra'], [A, 'medium'], false, [O, 'high']],
 ['complex-engineering', 'Complex engineering', [F, 'max'], [A, 'high'], false, [F, 'high']],
 ['ui-design', 'UI & design', [O, 'max'], [O, 'high'], false, [A, 'high']],
 ['game-development', 'Game development', [F, 'max'], [A, 'medium'], true, [O, 'high']],
 ['debugging', 'Debugging', [A, 'ultra'], [A, 'high'], false, [F, 'high']],
 ['research-planning', 'Research & planning', [F, 'max'], [A, 'high'], true, [A, 'ultra']],
 ['maximum-quality', 'Maximum quality', [F, 'max'], [A, 'max'], true, [F, 'max']],
 ['economy', 'Economy', [A, 'medium'], [A, 'low'], false, [A, 'low']]
]

function fixture() {
 const list: any[] = profiles()
 const developer = list.find(p => p.name === 'Developer')
 Object.assign(developer, {prompt: 'Follow our house style. Never edit vendor folders.', scope: 'src', enforce: true, minutes: 30})
 Object.assign(
  list.find(p => p.name === 'Frontend'),
  {model: A, effort: 'high'}
 )
 list.push({
  name: 'Security Auditor',
  role: 'Reviewer',
  prompt: 'Audit authentication flows. Never read secrets.',
  model: O,
  effort: 'high',
  scope: 'src/auth',
  enforce: true,
  minutes: 20
 })
 const db: any = migrate(
  {
   model: A,
   effort: 'medium',
   coordinator: {model: O, effort: 'max', mixed: true},
   profiles: list,
   boards: [project('Alpha', 'in-memory'), project('Beta', 'in-memory')]
  },
  ''
 )
 const [alpha, beta] = db.boards
 alpha.tasks.push({id: 't1', title: 'Keep me'})
 alpha.memory = 'Project notes'
 const original = {
  id: 'default',
  name: 'Default',
  builtin: true,
  model: A,
  effort: 'medium',
  coordinator: {model: O, effort: 'max', mixed: true},
  profiles: structuredClone(db.profiles)
 }
 return {db, alpha, beta, original}
}
const act = (db: any, b: any, d: any, list: any[] = choices): any => presetAction(db, b, d, list)
function rejects(db: any, b: any, d: any, reason: RegExp, list: unknown[] | null = choices) {
 const before = structuredClone(db)
 // Null model choices are invalid input supplied on purpose across the runtime boundary, so only that call is made dynamically.
 assert.throws(() => (list === null ? Reflect.apply(presetAction, undefined, [db, b, d, null]) : act(db, b, d, list)), reason)
 assert.deepEqual(db, before, 'a rejected team action must not change any data')
}

test('migration snapshots the original setup exactly once and is idempotent', () => {
 const {db, original} = fixture()
 const first = ensureTeams(db)
 assert.equal(first.length, 10)
 assert.deepEqual(first[0], original)
 assert.notEqual(first[0].profiles, db.profiles)
 const copy = structuredClone(first)
 db.profiles.find((p: Profile) => p.name === 'Developer').prompt = 'Edited later'
 db.profiles.push({name: 'Later', role: 'Builder', prompt: 'x', model: '', effort: '', scope: '', minutes: 0})
 Object.assign(db, {model: O, effort: 'high'})
 db.coordinator.mixed = false
 const second = ensureTeams(db)
 assert.equal(second, first)
 assert.deepEqual(second, copy)
 assert.deepEqual(second[0], original)
 assert.throws(() => {
  second[0].profiles[1].prompt = 'tamper'
 }, TypeError)
 assert.throws(() => {
  second[1].model = O
 }, TypeError)
 // A persisted Default survives reloads even after the live settings changed.
 const reloaded = JSON.parse(JSON.stringify(db))
 reloaded.profiles = profiles()
 reloaded.model = O
 assert.deepEqual(ensureTeams(reloaded), copy)
 assert.deepEqual(ensureTeams(reloaded), copy)
})

test('migration restores tampered built-ins and keeps custom presets after them', () => {
 const {db, original} = fixture()
 const custom = {id: 'custom-1', name: 'Mine', builtin: true, model: A, effort: 'low', coordinator: {model: A, effort: 'low', mixed: false}, profiles: []}
 db.presets = [custom, {id: 'quick-fixes', name: 'Quick fixes', builtin: true, model: O, effort: 'max'}]
 const presets = ensureTeams(db)
 assert.deepEqual(
  presets.map(p => p.id),
  ['default', ...matrix.map(m => m[0]), 'custom-1']
 )
 assert.deepEqual(presets[0], original)
 assert.equal(presets[1].model, A)
 assert.equal(presets[10], custom)
 assert.equal(custom.builtin, false)
})

test('built-ins follow the specified order and routing matrix while preserving personal settings', () => {
 const {db, original} = fixture()
 const presets = ensureTeams(db)
 assert.deepEqual(
  presets.map(p => p.name),
  ['Default', ...matrix.map(m => m[1])]
 )
 assert.ok(presets.every(p => p.builtin === true))
 matrix.forEach(([id, name, coordinator, worker, mixed, reviewer], i) => {
  const p = presets[i + 1]
  assert.equal(p.id, id)
  assert.equal(p.name, name)
  assert.deepEqual(p.coordinator, {model: coordinator[0], effort: coordinator[1], mixed})
  assert.deepEqual([p.model, p.effort], worker)
  const byName = (n: string) => p.profiles.find((a: Profile) => a.name === n)
  assert.deepEqual([byName('Reviewer').model, byName('Reviewer').effort], reviewer)
  assert.deepEqual([byName('Coordinator').model, byName('Coordinator').effort], coordinator)
  assert.equal(p.profiles.length, original.profiles.length)
  for (const profile of p.profiles) {
   const source = original.profiles.find((a: Profile) => a.name === profile.name)
   assert.equal(profile.role, source.role)
   assert.equal(profile.scope, source.scope)
   assert.equal(profile.enforce, source.enforce)
   assert.equal(profile.minutes, source.minutes)
   assert.ok(profile.prompt.startsWith(source.prompt), 'personal prompt preserved for ' + profile.name)
   assert.ok(profile.prompt.includes(name + ' focus: '), 'scheme instruction for ' + profile.name)
   if (profile.role !== 'Coordinator' && profile.name !== 'Reviewer') assert.deepEqual([profile.model, profile.effort], ['', ''])
  }
  if (mixed) assert.ok(p.profiles.filter((a: Profile) => a.role === 'Builder').every((a: Profile) => !a.model && !a.effort))
 })
 const focus = new Set(presets.slice(1).map(p => p.profiles.find((a: Profile) => a.name === 'Developer').prompt))
 assert.equal(focus.size, 9, 'every scheme has distinct builder instructions')
})

test('working copies start from Default and are deeply isolated', () => {
 const {db, alpha, beta, original} = fixture()
 const a = teamFor(db, alpha),
  b = teamFor(db, beta)
 assert.equal(teamFor(db, alpha), a)
 assert.deepEqual(a, original)
 assert.deepEqual(b, original)
 assert.notEqual(a, db.presets[0])
 assert.notEqual(a.profiles, b.profiles)
 assert.notEqual(a.coordinator, db.presets[0].coordinator)
 a.profiles[1].prompt = 'Alpha only'
 a.coordinator.model = A
 a.profiles.push({name: 'Extra'})
 assert.deepEqual(db.presets[0], original)
 assert.deepEqual(b, original)
 db.profiles[1].prompt = 'Settings edit'
 assert.deepEqual(db.presets[0], original)
 // Aliased preset data is replaced with an independent copy.
 beta.team = {...structuredClone(original), profiles: db.presets[3].profiles}
 const repaired = teamFor(db, beta)
 assert.notEqual(repaired.profiles, db.presets[3].profiles)
 repaired.profiles[0].prompt = 'safe'
 assert.notEqual(db.presets[3].profiles[0].prompt, 'safe')
})

test('apply, reset, save, rename and delete work on independent copies', () => {
 const {db, alpha, beta, original} = fixture()
 teamFor(db, beta)
 const betaBefore = structuredClone(beta)
 for (const preset of ensureTeams(db)) {
  const {team} = act(db, alpha, {action: 'apply', presetId: preset.id})
  assert.equal(alpha.team, team)
  assert.deepEqual(team, preset)
  assert.notEqual(team.profiles, preset.profiles)
  assert.notEqual(team.profiles[0], preset.profiles[0])
 }
 alpha.team.profiles[0].prompt = 'changed'
 alpha.team.effort = 'high'
 assert.deepEqual(act(db, alpha, {action: 'reset'}).team, original)
 alpha.team.effort = 'high'
 const created = act(db, alpha, {action: 'save', name: '  My team '}).preset
 const saved = db.presets[10]
 assert.equal(db.presets.length, 11)
 assert.match(created.id, /^custom-/)
 assert.deepEqual(created, {id: saved.id, name: 'My team', builtin: false}, 'only safe metadata is returned')
 assert.equal(saved.name, 'My team')
 assert.equal(saved.builtin, false)
 assert.equal(saved.effort, 'high')
 assert.deepEqual(Object.keys(saved.profiles[0]).sort(), ['effort', 'enforce', 'minutes', 'model', 'name', 'prompt', 'role', 'scope'])
 assert.deepEqual([alpha.team.id, alpha.team.name, alpha.team.builtin], [saved.id, 'My team', false])
 alpha.team.profiles[0].prompt = 'after save'
 assert.notEqual(saved.profiles[0].prompt, 'after save')
 alpha.team.model = O
 alpha.team.effort = 'max'
 act(db, alpha, {action: 'save', presetId: saved.id})
 assert.deepEqual([db.presets[10].id, db.presets[10].name, db.presets[10].model, db.presets[10].effort], [saved.id, 'My team', O, 'max'])
 act(db, alpha, {action: 'save', presetId: saved.id, name: 'Team B'})
 assert.equal(db.presets[10].name, 'Team B')
 act(db, alpha, {action: 'rename', presetId: saved.id, name: 'Team C'})
 assert.equal(db.presets[10].name, 'Team C')
 assert.equal(alpha.team.name, 'Team C', 'the working copy of the renaming project follows the name')
 act(db, alpha, {action: 'apply', presetId: saved.id})
 assert.deepEqual(alpha.team, db.presets[10])
 assert.notEqual(alpha.team, db.presets[10])
 assert.deepEqual(act(db, alpha, {action: 'delete', presetId: saved.id}), {deleted: saved.id})
 assert.equal(db.presets.length, 10)
 assert.equal(alpha.team.id, saved.id, 'the working copy outlives its deleted preset')
 assert.deepEqual(db.presets[0], original)
 assert.deepEqual(alpha.tasks, [{id: 't1', title: 'Keep me'}])
 assert.equal(alpha.memory, 'Project notes')
 assert.deepEqual(beta, betaBefore)
})

test('invalid actions are rejected before any mutation', () => {
 const {db, alpha} = fixture()
 teamFor(db, alpha)
 teamFor(db, db.boards[1])
 act(db, alpha, {action: 'save', name: 'Custom'})
 const customId = db.presets[10].id
 rejects(db, alpha, null, /Invalid team request/)
 rejects(db, alpha, {action: 'explode'}, /Unsupported team action/)
 rejects(db, alpha, {action: 'reset'}, /Model choices/, null)
 rejects(db, alpha, {action: 'apply', presetId: 'missing'}, /Unknown team preset/)
 rejects(db, alpha, {action: 'apply'}, /Choose a team preset/)
 rejects(
  db,
  alpha,
  {action: 'apply', presetId: 'complex-engineering'},
  /Unsupported model or effort/,
  choices.filter(c => c.name !== F)
 )
 rejects(db, alpha, {action: 'save', presetId: 'economy', name: 'Economy'}, /Built-in/)
 rejects(db, alpha, {action: 'save', presetId: 'default'}, /Built-in/)
 rejects(db, alpha, {action: 'save', name: ' quick FIXES '}, /already exists/)
 rejects(db, alpha, {action: 'save', name: 'custom'}, /already exists/)
 rejects(db, alpha, {action: 'save', name: 'x'.repeat(61)}, /up to 60/)
 rejects(db, alpha, {action: 'save', name: '   '}, /valid text/)
 rejects(db, alpha, {action: 'rename', presetId: 'default', name: 'Mine'}, /Built-in/)
 rejects(db, alpha, {action: 'rename', presetId: customId, name: 'Default'}, /already exists/)
 rejects(db, alpha, {action: 'delete', presetId: 'quick-fixes'}, /Built-in/)
 rejects(db, alpha, {action: 'delete', presetId: 'default'}, /Built-in/)
 // Look the profile up after each reset because reset replaces the working copy.
 const developer = () => alpha.team.profiles.find((p: Profile) => p.name === 'Developer')
 const invalid: [() => void, RegExp][] = [
  [
   () => {
    developer().role = 'Wizard'
   },
   /Invalid role/
  ],
  [
   () => {
    developer().role = 'Coordinator'
   },
   /Only the Coordinator/
  ],
  [
   () => {
    developer().prompt = 'x'.repeat(10001)
   },
   /up to 10000/
  ],
  [
   () => {
    developer().scope = '../outside'
   },
   /project-relative/
  ],
  [
   () => {
    developer().scope = 'src/*'
   },
   /project-relative/
  ],
  [
   () => {
    developer().scope = '/etc'
   },
   /project-relative/
  ],
  [
   () => {
    developer().minutes = 5000
   },
   /number from 0 to 1440/
  ],
  [
   () => {
    developer().enforce = 'yes'
   },
   /scope enforcement/
  ],
  [
   () => {
    Object.assign(developer(), {model: O, effort: 'ultra'})
   },
   /Unsupported model or effort for Developer/
  ],
  [
   () => {
    alpha.team.effort = 'extreme'
   },
   /Unsupported model or effort/
  ],
  [
   () => {
    alpha.team.coordinator.mixed = 'yes'
   },
   /mixed worker models/
  ],
  [
   () => {
    alpha.team.profiles.push({...structuredClone(developer()), name: 'developer'})
   },
   /Duplicate profile/
  ],
  [
   () => {
    alpha.team.profiles = alpha.team.profiles.filter((p: Profile) => p.name !== 'Reviewer')
   },
   /needs a Reviewer/
  ],
  [
   () => {
    alpha.team.profiles = Array.from({length: 41}, (_, i) => ({name: 'P' + i, role: 'Builder', prompt: 'x'}))
   },
   /1 to 40 profiles/
  ]
 ]
 for (const [mutate, reason] of invalid) {
  // Some mutations leave an unusual enforced scope behind, so restoring Default needs confirmation.
  act(db, alpha, {action: 'reset', confirm: true})
  mutate()
  rejects(db, alpha, {action: 'save', name: 'Broken'}, reason)
  rejects(db, alpha, {action: 'save', presetId: customId}, reason)
 }
 act(db, alpha, {action: 'reset', confirm: true})
 rejects(db, alpha, {action: 'import'}, /Choose a team to import/)
 rejects(db, alpha, {action: 'import', team: {...structuredClone(db.presets[1]), model: 'gpt-unknown'}}, /Unsupported model/)
 rejects(db, alpha, {action: 'import', team: {...structuredClone(db.presets[1]), name: 'y'.repeat(61)}}, /up to 60/)
})

// A small valid team for import payloads that does not depend on the library.
const team = (extra: any = {}) => ({
 name: 'Partner team',
 model: A,
 effort: 'high',
 coordinator: {model: F, effort: 'max', mixed: false},
 profiles: [
  {name: 'Coordinator', role: 'Coordinator', prompt: 'Lead.'},
  {name: 'Developer', role: 'Builder', prompt: 'Build.', scope: 'src', enforce: true, minutes: 10},
  {name: 'Reviewer', role: 'Reviewer', prompt: 'Review.', model: O, effort: 'high'}
 ],
 ...extra
})

test('imports and duplicates only append fresh sanitized custom presets to the library', () => {
 const {db, alpha, original} = fixture()
 teamFor(db, alpha)
 const gamma = project('Gamma', 'in-memory')
 db.boards.push(gamma)
 const presetsBefore = structuredClone(db.presets),
  boardsBefore = structuredClone(db.boards)
 const others = () => {
  const {presets, ...rest} = structuredClone(db)
  return rest
 }
 const settingsBefore = others()
 const raw = JSON.parse(
  JSON.stringify({
   name: ' Partner team ',
   id: 'default',
   builtin: true,
   apiKey: 'sk-secret',
   token: 'ghp_token',
   credentials: {password: 'hunter2'},
   allowClaude: true,
   providers: {claude: {enabled: true}},
   consent: {claude: true},
   model: A,
   effort: 'high',
   coordinator: {model: F, effort: 'max', mixed: true, secret: 'x', provider: 'claude'},
   profiles: [
    {name: 'Coordinator', role: 'Coordinator', prompt: 'Lead carefully.', model: A, effort: 'low', apiKey: 'k'},
    {name: 'Developer', role: 'Builder', prompt: 'Build it.', scope: 'src/ui', enforce: true, minutes: 10, env: {TOKEN: 'x'}, allowClaude: true},
    {name: 'Reviewer', role: 'Reviewer', prompt: 'Review it.', model: O, effort: 'high', password: 'p'}
   ]
  }).replace('{"name":" Partner team "', '{"__proto__":{"polluted":true},"name":" Partner team "')
 )
 const response = act(db, alpha, {action: 'import', team: raw})
 assert.equal(db.presets.length, 11)
 const stored = db.presets[10]
 assert.match(stored.id, /^custom-[0-9a-f-]{36}$/)
 assert.deepEqual(stored, {
  id: stored.id,
  name: 'Partner team',
  builtin: false,
  model: A,
  effort: 'high',
  coordinator: {model: F, effort: 'max', mixed: true},
  profiles: [
   {name: 'Coordinator', role: 'Coordinator', prompt: 'Lead carefully.', model: F, effort: 'max', scope: '', enforce: false, minutes: 0},
   {name: 'Developer', role: 'Builder', prompt: 'Build it.', model: '', effort: '', scope: 'src/ui', enforce: true, minutes: 10},
   {name: 'Reviewer', role: 'Reviewer', prompt: 'Review it.', model: O, effort: 'high', scope: '', enforce: false, minutes: 0}
  ]
 })
 // The response carries only identity metadata, never the imported settings.
 assert.deepEqual(response, {preset: {id: stored.id, name: 'Partner team', builtin: false}})
 assert.equal(Object.getPrototypeOf(stored), Object.prototype)
 assert.doesNotMatch(JSON.stringify([stored, response]), /secret|ghp_|hunter2|TOKEN|apiKey|password|polluted|allowClaude|providers|consent|provider/)
 // Provider neutrality: importing a Claude-routed team changes nothing outside the library.
 assert.deepEqual(others(), settingsBefore)
 assert.equal(({} as any).polluted, undefined)
 raw.profiles[1].prompt = 'mutated source'
 raw.coordinator.model = O
 assert.equal(stored.profiles[1].prompt, 'Build it.')
 assert.equal(stored.coordinator.model, F)
 // The supplied identity is ignored: Default and the built-ins are untouched and nothing is activated.
 assert.deepEqual(db.presets.slice(0, 10), presetsBefore)
 assert.deepEqual(db.presets[0], original)
 assert.deepEqual(db.boards, boardsBefore)
 assert.equal(alpha.team.id, 'default')

 // Duplicating any preset through import yields an independent custom copy with a new permanent id.
 const ids = new Set(db.presets.map((p: Preset) => p.id))
 const sources: [any, string][] = [
  [db.presets[0], 'Default copy'],
  [db.presets[3], 'Complex copy'],
  [stored, 'Partner copy'],
  [db.presets[3], 'complex copy 2']
 ]
 for (const [source, name] of sources) {
  const before = db.presets.length
  const copy = act(db, gamma, {action: 'import', team: {...structuredClone(source), name}}).preset
  assert.equal(db.presets.length, before + 1)
  const added = db.presets.at(-1)
  assert.deepEqual(copy, {id: added.id, name, builtin: false})
  assert.ok(!ids.has(added.id), 'fresh id for ' + name)
  ids.add(added.id)
  assert.match(added.id, /^custom-/)
  assert.equal(added.name, name)
  assert.equal(added.builtin, false)
  assert.equal(Object.isFrozen(added), false)
  assert.deepEqual([added.model, added.effort, added.coordinator], [source.model, source.effort, source.coordinator])
  const shape = (list: any[]) => list.map(p => [p.name, p.role, p.prompt, p.scope, p.enforce === true, p.minutes])
  assert.deepEqual(shape(added.profiles), shape(source.profiles))
  assert.notEqual(added.profiles, source.profiles)
  assert.notEqual(added.coordinator, source.coordinator)
  added.profiles[1].prompt = 'edited copy'
  assert.notEqual(source.profiles[1].prompt, 'edited copy')
 }
 assert.equal(db.presets.length, 15)
 // Ids are permanent: renaming keeps them.
 const renamed = act(db, gamma, {action: 'rename', presetId: stored.id, name: 'Partner renamed'}).preset
 assert.equal(renamed.id, stored.id)
 assert.deepEqual(db.presets.slice(0, 10), presetsBefore)
 assert.deepEqual(db.boards, boardsBefore, 'imports and duplicates never touch any working team')
 assert.equal('team' in gamma, false)
})

test('rejected imports keep presets and projects unchanged and capacity is enforced', () => {
 const {db, alpha, original} = fixture()
 // Nothing exists yet. A rejected request must not even create the library or a working team.
 assert.equal(db.presets, undefined)
 assert.equal(alpha.team, undefined)
 rejects(db, alpha, {action: 'explode'}, /Unsupported team action/)
 rejects(db, alpha, {action: 'apply', presetId: 'missing'}, /Unknown team preset/)
 rejects(db, alpha, {action: 'rename', presetId: 'default', name: 'Mine'}, /Built-in/)
 rejects(db, alpha, {action: 'save', presetId: 'economy'}, /Built-in/)
 rejects(db, null, {action: 'import', team: team()}, /Choose a project/)
 const developer = (changes: any) => team({profiles: team().profiles.map((p: Profile) => (p.name === 'Developer' ? {...p, ...changes} : p))})
 const invalid: [any, RegExp][] = [
  [undefined, /Choose a team to import/],
  ['text', /Choose a team to import/],
  [[team()], /Choose a team to import/],
  [team({name: undefined}), /valid text up to 60/],
  [team({name: '   '}), /valid text up to 60/],
  [team({name: 42}), /valid text up to 60/],
  [team({name: 'n'.repeat(61)}), /up to 60/],
  [team({name: ' default '}), /already exists/],
  [team({name: 'QUICK fixes'}), /already exists/],
  [team({model: 'gpt-unknown'}), /Unsupported model or effort for the worker default/],
  [team({model: O, effort: 'ultra'}), /Unsupported model or effort for the worker default/],
  [team({coordinator: {model: F, effort: 'ultra', mixed: false}}), /Unsupported model or effort for the coordinator/],
  [team({coordinator: {model: F, effort: 'max', mixed: 'yes'}}), /mixed worker models/],
  [team({coordinator: null}), /Invalid coordinator/],
  [team({profiles: []}), /1 to 40 profiles/],
  [team({profiles: [...team().profiles, ...Array.from({length: 38}, (_, i) => ({name: 'P' + i, role: 'Builder', prompt: 'x'}))]}), /1 to 40 profiles/],
  [team({profiles: [...team().profiles, null]}), /Invalid profile/],
  [team({profiles: team().profiles.filter((p: Profile) => p.name !=='Developer')}), /needs a Developer/],
  [team({profiles: team().profiles.filter((p: Profile) => p.name !=='Coordinator')}), /needs a Coordinator/],
  [team({profiles: team().profiles.filter((p: Profile) => p.name !=='Reviewer')}), /needs a Reviewer/],
  [developer({role: 'Reviewer'}), /needs a Developer/],
  [developer({role: 'Coordinator'}), /Only the Coordinator/],
  [developer({role: 'Wizard'}), /Invalid role/],
  [developer({name: 'reviewer'}), /Duplicate profile/],
  [developer({prompt: ''}), /valid text up to 10000/],
  [developer({prompt: 'x'.repeat(10001)}), /up to 10000/],
  [developer({minutes: 1441}), /number from 0 to 1440/],
  [developer({minutes: -1}), /number from 0 to 1440/],
  [developer({minutes: '5'}), /number from 0 to 1440/],
  [developer({scope: ''}), /project-relative/],
  [developer({scope: '../outside'}), /project-relative/],
  [developer({scope: 'src/**'}), /project-relative/],
  [developer({scope: 'C:\\code'}), /project-relative/],
  [developer({scope: '\\\\server\\share'}), /project-relative/],
  [developer({enforce: 'true'}), /scope enforcement/],
  [developer({model: O, effort: 'ultra'}), /Unsupported model or effort for Developer/],
  [developer({model: O}), /Unsupported model or effort for Developer/],
  [developer({model: 'mystery', effort: 'low'}), /Unsupported model or effort for Developer/]
 ]
 for (const [raw, reason] of invalid) rejects(db, alpha, {action: 'import', team: raw}, reason)
 assert.equal(db.presets, undefined)
 assert.equal(alpha.team, undefined)

 // The first valid import creates the library without activating anything.
 act(db, alpha, {action: 'import', team: team()})
 assert.equal(db.presets.length, 11)
 assert.deepEqual(db.presets[0], original)
 assert.equal(alpha.team, undefined)
 rejects(db, alpha, {action: 'import', team: team({name: 'PARTNER TEAM'})}, /already exists/)
 rejects(db, alpha, {action: 'import', team: {...structuredClone(db.presets[10]), name: ' partner team '}}, /already exists/)
 for (let i = 1; i < 50; i++) act(db, alpha, {action: 'import', team: team({name: 'Team ' + i})})
 assert.equal(db.presets.length, 60)
 assert.equal(new Set(db.presets.map((p: Preset) => p.id)).size, 60)
 rejects(db, alpha, {action: 'import', team: team({name: 'One too many'})}, /Delete a custom team preset first/)
 rejects(db, alpha, {action: 'save', name: 'One too many'}, /Delete a custom team preset first/)
 assert.equal(alpha.team, undefined)
 const removed = db.presets[10].id
 act(db, alpha, {action: 'delete', presetId: removed})
 act(db, alpha, {action: 'import', team: team({name: 'One too many'})})
 assert.equal(db.presets.length, 60)
 assert.notEqual(db.presets[59].id, removed)
 assert.equal(alpha.team, undefined)
})

test('imported presets activate only by explicit apply, which guards enforced scopes', () => {
 const {db, alpha, beta, original} = fixture()
 teamFor(db, alpha)
 const variant = (name: string, change: (list: any[]) => any[]) => {
  const t = structuredClone(db.presets[0])
  t.name = name
  t.profiles = change(t.profiles)
  return t
 }
 const edit = (profile: string, changes: object) => (list: any[]) => list.map(p => (p.name === profile ? {...p, ...changes} : p))
 const variants: Record<string, any> = {
  narrower: variant('Narrower', edit('Developer', {scope: './src/ui/'})),
  disabled: variant('Disabled', edit('Developer', {enforce: false})),
  wider: variant('Wider', edit('Developer', {scope: 'src, lib'})),
  parent: variant('Parent', edit('Security Auditor', {scope: 'src'})),
  sibling: variant('Sibling', edit('Security Auditor', {scope: 'src/authz'})),
  missing: variant('Missing', list => list.filter(p => p.name !== 'Security Auditor'))
 }
 const boardsBefore = structuredClone(db.boards)
 const id: Record<string, string> = {}
 // Even weakened teams can be stored for preview without confirmation because nothing is activated.
 for (const [key, t] of Object.entries(variants)) id[key] = act(db, beta, {action: 'import', team: t}).preset.id
 assert.equal(db.presets.length, 16)
 assert.deepEqual(db.boards, boardsBefore)
 assert.equal(beta.team, undefined)

 const weaker: [string, RegExp][] = [
  ['disabled', /for Developer\./],
  ['wider', /for Developer\./],
  ['parent', /for Security Auditor\./],
  ['sibling', /for Security Auditor\./],
  ['missing', /for Security Auditor\./]
 ]
 for (const [key, reason] of weaker) {
  rejects(db, alpha, {action: 'apply', presetId: id[key]}, reason)
  rejects(db, alpha, {action: 'apply', presetId: id[key], confirm: false}, /weaken protections/)
  for (const confirm of ['true', 1, 'yes', {}, [true]]) rejects(db, alpha, {action: 'apply', presetId: id[key], confirm}, /Confirm with true or false/)
 }
 assert.deepEqual(db.boards, boardsBefore)

 // A narrower scope needs no confirmation and the applied team is an independent copy.
 const narrowed = act(db, alpha, {action: 'apply', presetId: id.narrower}).team
 const stored = db.presets.find((p: Preset) => p.id === id.narrower)
 assert.equal(alpha.team, narrowed)
 assert.deepEqual(narrowed, stored)
 assert.notEqual(narrowed.profiles, stored.profiles)
 assert.equal(narrowed.profiles.find((p: Profile) => p.name === 'Developer').scope, './src/ui/')
 assert.deepEqual(beta, boardsBefore[1])
 // Going back to a wider scope is weakening relative to the current team, for apply and reset alike.
 rejects(db, alpha, {action: 'apply', presetId: 'quick-fixes'}, /weaken protections for Developer/)
 rejects(db, alpha, {action: 'reset'}, /weaken protections for Developer/)
 rejects(db, alpha, {action: 'reset', confirm: 'true'}, /Confirm with true or false/)
 rejects(db, alpha, {action: 'reset', confirm: 1}, /Confirm with true or false/)
 const restored = act(db, alpha, {action: 'reset', confirm: true}).team
 assert.deepEqual(restored, original)
 assert.deepEqual(db.presets[0], original)
 assert.notEqual(restored.profiles, db.presets[0].profiles)
 assert.equal(Object.isFrozen(restored), false)

 // Confirmed apply removes the protected profile; resetting afterwards restores it without confirmation.
 act(db, alpha, {action: 'apply', presetId: id.missing, confirm: true})
 assert.deepEqual(
  alpha.team,
  db.presets.find((p: Preset) => p.id === id.missing)
 )
 assert.equal(
  alpha.team.profiles.some((p: Profile) => p.name === 'Security Auditor'),
  false
 )
 assert.deepEqual(act(db, alpha, {action: 'reset'}).team, original)
 act(db, alpha, {action: 'apply', presetId: id.disabled, confirm: true})
 assert.equal(alpha.team.profiles.find((p: Profile) => p.name === 'Developer').enforce, false)
 assert.deepEqual(act(db, alpha, {action: 'reset'}).team, original)

 // Reset also guards dropped, disabled and widened restrictions of the working team.
 const working: [(t: any) => void, RegExp][] = [
  [
   t => {
    t.profiles.push({name: 'Mobile', role: 'Builder', prompt: 'Ship apps.', model: '', effort: '', scope: 'apps/mobile', enforce: true, minutes: 0})
   },
   /for Mobile\./
  ],
  [
   t => {
    Object.assign(
     t.profiles.find((p: Profile) => p.name === 'Frontend'),
     {scope: 'web', enforce: true}
    )
   },
   /for Frontend\./
  ],
  [
   t => {
    t.profiles.find((p: Profile) => p.name === 'Security Auditor').scope = 'src/auth/login'
   },
   /for Security Auditor\./
  ]
 ]
 for (const [change, reason] of working) {
  change(alpha.team)
  rejects(db, alpha, {action: 'reset'}, reason)
  rejects(db, alpha, {action: 'reset', confirm: false}, reason)
  const reset = act(db, alpha, {action: 'reset', confirm: true}).team
  assert.deepEqual(reset, original)
  assert.equal(alpha.team, reset)
 }
 assert.deepEqual(db.presets[0], original)
 assert.deepEqual(beta, boardsBefore[1])
 assert.deepEqual(alpha.tasks, [{id: 't1', title: 'Keep me'}])
 assert.equal(alpha.memory, 'Project notes')
})

test('missing protected profiles and new write access need strict confirmation, and Default is fully restorable', () => {
 const {db, alpha, beta, original} = fixture()
 // A persisted legacy Default without Developer. Built-ins add the required profile back.
 const legacy = {...structuredClone(original), profiles: original.profiles.filter((p: Profile) => p.name !== 'Developer')}
 db.presets = [legacy]
 assert.deepEqual(ensureTeams(db)[0], legacy)
 teamFor(db, alpha)
 act(db, alpha, {action: 'apply', presetId: 'economy'})
 assert.ok(alpha.team.profiles.some((p: Profile) => p.name === 'Developer' && p.role === 'Builder'))
 const before = structuredClone(alpha.team)
 rejects(db, alpha, {action: 'reset'}, /weaken protections for Developer\./)
 rejects(db, alpha, {action: 'reset', confirm: false}, /weaken protections for Developer\./)
 for (const confirm of ['true', 1, 'yes', {}, [true]]) rejects(db, alpha, {action: 'reset', confirm}, /Confirm with true or false/)
 assert.deepEqual(alpha.team, before)
 const restored = act(db, alpha, {action: 'reset', confirm: true}).team
 assert.deepEqual(restored, legacy)
 assert.deepEqual(db.presets[0], legacy)
 assert.notEqual(restored.profiles, db.presets[0].profiles)
 assert.equal(Object.isFrozen(restored), false)

 // Read-only profiles that would gain write access are a weakened restriction too.
 const fresh = fixture()
 teamFor(fresh.db, fresh.alpha)
 const variant = (name: string, profile: string, changes: object) => {
  const t = structuredClone(fresh.db.presets[0])
  t.name = name
  t.profiles = t.profiles.map((p: Profile) => (p.name === profile ? {...p, ...changes} : p))
  return t
 }
 const auditor = act(fresh.db, fresh.beta, {action: 'import', team: variant('Auditor writes', 'Security Auditor', {role: 'Builder'})}).preset.id
 const architect = act(fresh.db, fresh.beta, {action: 'import', team: variant('Architect writes', 'Architect', {role: 'Builder'})}).preset.id
 const calmer = act(fresh.db, fresh.beta, {action: 'import', team: variant('Frontend reads', 'Frontend', {role: 'Researcher'})}).preset.id
 rejects(fresh.db, fresh.alpha, {action: 'apply', presetId: auditor}, /weaken protections for Security Auditor\./)
 rejects(fresh.db, fresh.alpha, {action: 'apply', presetId: architect}, /weaken protections for Architect\./)
 rejects(fresh.db, fresh.alpha, {action: 'apply', presetId: architect, confirm: 'true'}, /Confirm with true or false/)
 // Removing write access is not weakening and needs no confirmation.
 act(fresh.db, fresh.alpha, {action: 'apply', presetId: calmer})
 assert.equal(fresh.alpha.team.profiles.find((p: Profile) => p.name ==='Frontend').role, 'Researcher')
 act(fresh.db, fresh.alpha, {action: 'apply', presetId: architect, confirm: true})
 assert.equal(fresh.alpha.team.profiles.find((p: Profile) => p.name ==='Architect').role, 'Builder')
 // Going back to Default removes write access again and restores Default exactly without confirmation.
 assert.deepEqual(act(fresh.db, fresh.alpha, {action: 'reset'}).team, fresh.original)
 assert.equal(fresh.beta.team, undefined)
 assert.equal(beta.team, undefined)
})

test('fresh ids skip library ids and ids still referenced by working teams, and deletion keeps working copies', t => {
 const {db, alpha, beta} = fixture()
 const first = act(db, alpha, {action: 'import', team: team({name: 'First'})}).preset.id
 // The import team drops the enforced Security Auditor, so applying it needs the restriction confirmation.
 act(db, alpha, {action: 'apply', presetId: first, confirm: true})
 act(db, beta, {action: 'apply', presetId: first, confirm: true})
 alpha.team.effort = 'low'
 const alphaBefore = structuredClone(alpha.team),
  betaBefore = structuredClone(beta)
 assert.deepEqual(act(db, alpha, {action: 'delete', presetId: first}), {deleted: first})
 assert.equal(
  db.presets.some((p: Preset) => p.id === first),
  false
 )
 assert.deepEqual(alpha.team, alphaBefore, 'the working copy keeps its settings and its old id')
 assert.deepEqual(beta, betaBefore, 'other projects are untouched')
 // The deleted preset cannot be updated, renamed or deleted again, so it is never recreated by accident.
 rejects(db, alpha, {action: 'save', presetId: first}, /Unknown team preset/)
 rejects(db, alpha, {action: 'rename', presetId: first, name: 'Again'}, /Unknown team preset/)
 rejects(db, alpha, {action: 'delete', presetId: first}, /Unknown team preset/)
 rejects(db, alpha, {action: 'apply', presetId: first}, /Unknown team preset/)

 const second = act(db, beta, {action: 'import', team: team({name: 'Second', id: first})}).preset.id
 assert.notEqual(second, first, 'a supplied id is ignored')
 // Force collisions: the generator first returns the id of the deleted preset that working teams
 // still reference, then an id already in the library, then a fresh one.
 const uuid: any = t.mock.method(globalThis.crypto, 'randomUUID', (() => '') as any)
 const queue: string[] = [first.slice(7), second.slice(7), '00000000-0000-4000-8000-000000000001']
 uuid.mock.mockImplementation(() => queue.shift() ?? '00000000-0000-4000-8000-000000000002')
 const third = act(db, beta, {action: 'import', team: team({name: 'Third'})}).preset
 assert.equal(third.id, 'custom-00000000-0000-4000-8000-000000000001')
 assert.equal(queue.length, 0)
 assert.equal(new Set(db.presets.map((p: Preset) => p.id)).size, db.presets.length)
 // A generator that only produces taken ids fails before anything changes.
 uuid.mock.mockImplementation(() => second.slice(7))
 rejects(db, beta, {action: 'import', team: team({name: 'Fourth'})}, /unique team preset id/)
 rejects(db, alpha, {action: 'save', name: 'Fifth'}, /unique team preset id/)
 assert.deepEqual(alpha.team, alphaBefore)
})

test('rename keeps ids and only renames the current project working copy', () => {
 const {db, alpha, beta} = fixture()
 const {preset} = act(db, alpha, {action: 'import', team: team()})
 act(db, alpha, {action: 'apply', presetId: preset.id, confirm: true})
 act(db, beta, {action: 'apply', presetId: preset.id, confirm: true})
 // Project overrides stay exactly as they are.
 alpha.team.profiles.find((p: Profile) => p.name === 'Reviewer').prompt = 'Alpha override'
 alpha.team.effort = 'low'
 const alphaBefore = structuredClone(alpha.team),
  betaBefore = structuredClone(beta)
 assert.deepEqual(act(db, alpha, {action: 'rename', presetId: preset.id, name: ' Partner v2 '}), {preset: {id: preset.id, name: 'Partner v2', builtin: false}})
 assert.deepEqual(alpha.team, {...alphaBefore, name: 'Partner v2'})
 assert.deepEqual(beta, betaBefore, 'other projects keep their working-team name and settings')
 const stored = db.presets.find((p: Preset) => p.id === preset.id)
 assert.equal(stored.name, 'Partner v2')
 assert.equal(stored.profiles.find((p: Profile) => p.name === 'Reviewer').prompt, 'Review.')
 // Renaming from a project that uses another team leaves that team alone.
 act(db, beta, {action: 'apply', presetId: 'quick-fixes', confirm: true})
 const betaTeam = structuredClone(beta.team)
 act(db, beta, {action: 'rename', presetId: preset.id, name: 'Partner v3'})
 assert.deepEqual(beta.team, betaTeam)
 assert.equal(alpha.team.name, 'Partner v2')
 rejects(db, alpha, {action: 'rename', presetId: preset.id, name: 'Bad\u0007name'}, /control characters/)
 rejects(db, alpha, {action: 'import', team: team({name: 'Tab\tname'})}, /control characters/)
})

test('requests and stored presets fit the wrapped 128000-character server limit', () => {
 const {db, alpha} = fixture()
 assert.equal(MAX_REQUEST, 128000)
 // The reserve covers a 60-character preset name that is fully JSON-escaped and an 80-character project name.
 assert.ok(IMPORT_RESERVE >= JSON.stringify('"'.repeat(60)).length - 2 + 80)
 // The browser sends {...data,board,op}. server.mjs rejects bodies over 128000 characters.
 const wrapped = (d: any, b: any) => JSON.stringify({...d, board: b.name, op: 'preset'}).length
 const base = {action: 'apply', presetId: 'quick-fixes', note: ''}
 const pad = MAX_REQUEST - wrapped(base, alpha)
 const exact = {...base, note: 'x'.repeat(pad)}
 assert.equal(wrapped(exact, alpha), MAX_REQUEST)
 rejects(db, alpha, {...base, note: 'x'.repeat(pad + 1)}, /too large \(128001 of 128000 characters\)/)
 // The project name is part of the wrapper.
 const longer = project('Alpha 2', 'in-memory')
 db.boards.push(longer)
 rejects(db, longer, exact, /too large \(128002 of 128000 characters\)/)
 // A request that already carries board and op is measured the same way.
 act(db, alpha, {...exact, board: 'Alpha', op: 'preset'})
 assert.equal(alpha.team.id, 'quick-fixes')

 // Stored presets must be importable again from any project with any valid name.
 const big = (tail: number) =>
  team({
   name: 'Large',
   profiles: [
    {name: 'Coordinator', role: 'Coordinator', prompt: 'Lead.', model: F, effort: 'max', scope: '', enforce: false, minutes: 0},
    {name: 'Developer', role: 'Builder', prompt: 'Build.', model: '', effort: '', scope: 'src', enforce: true, minutes: 10},
    {name: 'Reviewer', role: 'Reviewer', prompt: 'Review.', model: O, effort: 'high', scope: '', enforce: false, minutes: 0},
    ...Array.from({length: 12}, (_, i) => ({
     name: 'Analyst ' + i,
     role: 'Researcher',
     prompt: 'x'.repeat(10000),
     model: '',
     effort: '',
     scope: '',
     enforce: false,
     minutes: 0
    })),
    {name: 'Tail', role: 'Researcher', prompt: 'y'.repeat(tail), model: '', effort: '', scope: '', enforce: false, minutes: 0}
   ]
  })
 const body = (t: any) => {
  const {id, name, builtin, ...rest} = t
  return rest
 }
 const measured = (t: any) => JSON.stringify({action: 'import', team: {name: '', ...body(t)}, board: '', op: 'preset'}).length + IMPORT_RESERVE
 const tail = 1 + MAX_REQUEST - measured(big(1))
 assert.ok(tail > 1 && tail <= 10000)
 const fitting = big(tail),
  over = big(tail + 1)
 assert.equal(measured(fitting), MAX_REQUEST)
 assert.equal(presetSize(body(fitting)), MAX_REQUEST)
 assert.ok(wrapped({action: 'import', team: over}, alpha) < MAX_REQUEST, 'the oversized team itself passes the raw request cap')
 rejects(db, alpha, {action: 'import', team: over}, /too large to export and import again \(128001 of 128000 characters/)
 const {preset} = act(db, alpha, {action: 'import', team: fitting})
 const stored = db.presets.find((p: Preset) => p.id === preset.id)
 assert.equal(presetSize(body(stored)), MAX_REQUEST)
 // Export round trip: the worst-case name in the longest project name fits exactly.
 const far: any = project('P'.repeat(80), 'in-memory')
 db.boards.push(far)
 const reimport = {action: 'import', team: {name: '"'.repeat(60), ...body(stored)}}
 assert.equal(wrapped(reimport, far), MAX_REQUEST)
 const again = act(db, far, reimport).preset
 assert.deepEqual(body(db.presets.find((p: Preset) => p.id === again.id)), body(stored))
 assert.equal(far.team, undefined)
 // Saving a working team applies the same limit.
 act(db, alpha, {action: 'apply', presetId: preset.id, confirm: true})
 const last = () => alpha.team.profiles.at(-1)
 last().prompt += 'z'
 rejects(db, alpha, {action: 'save', name: 'Too big'}, /too large to export and import again \(128001 of 128000/)
 last().prompt = last().prompt.slice(0, -1)
 act(db, alpha, {action: 'save', name: 'Just fits'})
 assert.equal(presetSize(body(db.presets.at(-1))), MAX_REQUEST)
})
