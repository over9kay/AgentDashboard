import test from 'node:test'
import assert from 'node:assert/strict'
import {
 ALL,
 BAR_HEIGHT,
 DEFAULT_HEIGHT,
 PROFILE_DRAG_TYPE,
 ROW_CAP,
 attentionDetail,
 attentionRuns,
 barLabel,
 barSegments,
 buildAgentRows,
 buildRunRows,
 buildTraceRows,
 clampHeight,
 defaultState,
 eligibleTasks,
 elapsedLabel,
 filterRows,
 formatCount,
 hasPathLike,
 keyHeight,
 loadState,
 maxHeight,
 outlookText,
 pathLike,
 quickAction,
 saveState,
 slotsLabel,
 statusOptions,
 summarize,
 windowRows
} from '../src/features/mission-map/activity-drawer.ts'

const T = 1_800_000_000_000

function fixture() {
 return {
  name: 'demo',
  slots: 4,
  feedSince: T - 60_000,
  team: {
   profiles: [
    {name: 'Coordinator', role: 'Coordinator'},
    {name: 'Frontend', role: 'Builder', prompt: 'Edit C:\\Users\\someone\\secret'},
    {name: 'Reviewer', role: 'Reviewer'},
    {name: 'Researcher', role: 'Researcher'}
   ]
  },
  tasks: [
   {id: 't1', title: 'Build drawer', status: 'Running', profile: 'Frontend'},
   {id: 't2', title: 'Review drawer', status: 'Reviewing', profile: 'Reviewer'},
   {id: 't3', title: 'Fix login', status: 'Failed', profile: 'Frontend'},
   {id: 't4', title: 'Blocked work', status: 'Blocked'},
   {id: 't5', title: 'Approve deploy', status: 'Running'},
   {id: 't6', title: 'Shipped', status: 'Succeeded', profile: 'Frontend'},
   {id: 'n1', title: 'A note', kind: 'note', status: 'Planned'},
   {id: 't7', title: 'Old task', status: 'Planned', archivedAt: T}
  ],
  runs: [
   {
    id: 'r1',
    task: 't1',
    role: 'Builder',
    profile: 'Frontend',
    live: true,
    status: 'Running',
    phase: 'Implementing',
    model: 'claude-opus-5-5',
    effort: 'high',
    time: T - 90_000,
    workingFiles: ['C:\\Users\\someone\\repo\\src\\app.ts'],
    fileStats: [{path: '/home/someone/repo/app.ts', added: 1, removed: 0}],
    cwd: 'C:\\Users\\someone\\repo'
   },
   {id: 'r1b', task: 't1', role: 'Reviewer', profile: 'Reviewer', live: true, status: 'Running', parentRun: 'r1', time: T - 30_000},
   {id: 'r2', task: 't5', role: 'Builder', profile: 'Frontend', live: true, status: 'Running', approvals: [{id: 'a1'}], time: T - 10_000},
   {id: 'chat', role: 'Coordinator', live: true, status: 'Running', conversationTurn: true, time: T - 5_000},
   {
    id: 'r3',
    task: 't3',
    role: 'Builder',
    profile: 'Frontend',
    status: 'Failed',
    time: T - 500_000,
    finished: T - 400_000,
    failure: {kind: 'Tests failed', summary: 'npm test failed in C:\\Users\\someone\\repo\\app.test.ts', recovery: [{id: 'retry', label: 'Retry'}]}
   },
   {id: 'r3old', task: 't3', role: 'Builder', profile: 'Frontend', status: 'Failed', time: T - 900_000, finished: T - 800_000},
   {id: 'r4', task: 't4', role: 'Builder', profile: 'Frontend', status: 'Blocked', time: T - 700_000, finished: T - 650_000},
   {id: 'r5', task: 't6', role: 'Builder', profile: 'Frontend', status: 'Succeeded', time: T - 990_000, finished: T - 950_000},
   {id: 'r6', task: 't3', role: 'Builder', status: 'Failed', dismissed: true, time: T - 999_000}
  ],
  events: [
   {seq: 5, time: T - 1_000, type: 'state', title: 'Frontend', msg: 'Editing /home/someone/repo/src/app.ts', run: 'r1'},
   {seq: 4, time: T - 2_000, type: 'info', title: 'Queue', msg: 'Started Build drawer', task: 't1'},
   {seq: 6, time: T - 500, type: 'task', title: 'Fix login', msg: 'Failed at ./scripts/run.mjs:12', task: 't3'},
   {seq: 3, time: T - 3_000, type: 'info', title: 'Gone', msg: 'Removed task', task: 'missing'},
   {seq: 2, time: T - 120_000, type: 'info', title: 'Too old', msg: 'Before feed start'}
  ]
 }
}

test('summary counts come from the fixture board exactly as the board reports them', () => {
 const s = summarize(fixture())
 assert.equal(s.known, true)
 assert.equal(s.active, 4) // every live run
 assert.equal(s.slotsUsed, 2) // review child and conversation turn share or skip slots
 assert.equal(s.slotsTotal, 4)
 assert.equal(slotsLabel(s), '2 / 4')
 // Newest Failed run per task+role, the Blocked run and the approval; dismissed and older runs are excluded.
 assert.equal(s.attention, 3)
 assert.equal(s.approvals, 1)
 assert.equal(s.failures, 1)
 assert.equal(s.blocked, 1)
})

test('unknown slots and an unknown board render as em dashes, never invented numbers', () => {
 const board = fixture() as any
 delete board.slots
 const s = summarize(board)
 assert.equal(s.slotsTotal, null)
 assert.equal(slotsLabel(s), '2 / —')
 assert.equal(slotsLabel(summarize({...board, slots: 'four'})), '2 / —')
 const loading = summarize(undefined)
 assert.equal(loading.known, false)
 assert.equal(formatCount(loading.active), '—')
 assert.equal(formatCount(loading.attention), '—')
 assert.equal(slotsLabel(loading), '—')
 assert.equal(summarize({}).known, false)
})

test('the collapsed bar leaves out zero counts and keeps the em dash only for unknown slots', () => {
 const idle = summarize({slots: 4, tasks: [], runs: []})
 assert.equal(idle.known, true)
 assert.equal(idle.active, 0)
 assert.equal(idle.attention, 0)
 assert.equal(idle.slotsUsed, 0)
 assert.deepEqual(barSegments(idle), [])
 assert.equal(attentionDetail(idle), '')
 assert.equal(barLabel(idle, false), 'Activity · no active runs')
 // Every reason with a count is shown; zero reasons are not.
 const busy = summarize(fixture())
 assert.deepEqual(
  barSegments(busy).map(s => [s.key, s.value, s.label]),
  [
   ['active', '4', 'active'],
   ['attention', '3', 'need attention'],
   ['slots', '2 / 4', 'slots']
  ]
 )
 assert.equal(barSegments(busy)[1].detail, '1 approval · 1 failed · 1 blocked')
 assert.equal(barLabel(busy, false), 'Activity · 4 active runs · 3 need attention (1 approval · 1 failed · 1 blocked) · 2 / 4 worker slots used')
 const failedOnly = summarize({slots: 2, tasks: [{id: 'a', title: 'A', status: 'Failed'}], runs: [{id: 'x', task: 'a', role: 'Builder', status: 'Failed'}]})
 assert.deepEqual(
  barSegments(failedOnly).map(s => s.key),
  ['attention']
 )
 assert.equal(barSegments(failedOnly)[0].label, 'needs attention')
 assert.equal(barSegments(failedOnly)[0].detail, '1 failed')
 assert.equal(barLabel(failedOnly, false), 'Activity · 1 needs attention (1 failed)')
 assert.ok(!barSegments(failedOnly).some(s => s.value === '0' || /\b0\b/.test(s.detail)))
 // Unknown slot total with workers in use keeps its em dash; unknown with nothing in use is zero.
 const noTotal = fixture() as any
 delete noTotal.slots
 assert.equal(barSegments(summarize(noTotal)).find(s => s.key === 'slots')?.value, '2 / —')
 assert.deepEqual(barSegments(summarize({slots: 'four', tasks: [], runs: []})), [])
 // A board without a run list does not report slots at all: an em dash, never an invented number.
 assert.deepEqual(
  barSegments(summarize({slots: 4})).map(s => [s.key, s.value]),
  [['slots', '—']]
 )
 assert.equal(barLabel(summarize({slots: 4}), false), 'Activity · worker slots not reported')
 assert.equal(barLabel(summarize(undefined), true), 'Activity · loading')
})

test('the attempts of several models need attention once, when the owner can choose', () => {
 const attempt = (n: number, status: string, fields: object = {}) => ({
  id: 'run-' + n,
  task: 'login',
  role: 'Builder',
  profile: 'Frontend',
  contest: 'login-a' + n,
  status,
  ...fields
 })
 const board = (status: string, runs: object[], states: string[]) => ({
  slots: 3,
  tasks: [{id: 'login', title: 'Fix login', status, contest: {models: [], attempts: states.map((status, i) => ({id: 'login-a' + (i + 1), status}))}}],
  runs
 })
 const count = (value: object) => {
  const {attention, failures} = summarize(value)
  return [attention, failures]
 }
 // One attempt has failed, but another one still works.
 const working = [attempt(2, 'Running', {live: true}), attempt(1, 'Failed')]
 assert.deepEqual(count(board('Running', working, ['Failed', 'Running'])), [0, 0])
 // A permission is needed at once, whoever asks for it.
 const asking = [attempt(2, 'Running', {live: true, approvals: [{id: 'a'}]}), attempt(1, 'Failed')]
 assert.deepEqual(count(board('Running', asking, ['Failed', 'Running'])), [1, 0])
 const comparison = {id: 'compare', task: 'login', role: 'Reviewer', comparison: true, status: 'Failed'}
 const done = [comparison, attempt(2, 'Awaiting approval'), attempt(1, 'Failed')]
 assert.deepEqual(count(board('Awaiting approval', done, ['Failed', 'Awaiting approval'])), [1, 0])
 assert.deepEqual(
  buildRunRows(board('Running', working, ['Failed', 'Running'])).map(row => row.profile),
  ['Attempt 2 · Frontend', 'Attempt 1 · Frontend']
 )
})

test('after the pick the chosen attempt stands for its step, whatever becomes of it', () => {
 const models = [
  {model: 'claude-opus', effort: 'high'},
  {model: 'gpt-6.3-astra', effort: 'medium'}
 ]
 const attempt = (id: string, contest: string, fields: object) => ({id, task: 'login', role: 'Builder', profile: 'Frontend', contest, ...fields})
 // The attempt nobody picked is the newer run of the two.
 const other = attempt('run-2', 'login-a2', {main: false, dismissed: true, status: 'Declined'})
 const listed = (status: string, runs: object[], attempts?: object[]) =>
  attentionRuns({tasks: [{id: 'login', title: 'Fix login', status, contest: {models, attempts}}], runs}).map(r => r.id)
 for (const status of ['Needs review', 'Failed', 'Interrupted', 'Awaiting approval', 'Stopped'])
  assert.deepEqual(listed(status, [other, attempt('run-1', 'login-a1', {main: true, status})]), ['run-1'], status)
 assert.deepEqual(listed('Succeeded', [other, attempt('run-1', 'login-a1', {main: true, status: 'Succeeded'})]), [])
 // While the models try again, their attempts are the newest work at the step and the old pick asks nothing.
 const again = [1, 2].map(n => ({id: 'login-2-a' + n, status: 'Running'}))
 const working = again.map(({id}, i) => attempt('run-' + (4 - i), id, {main: false, live: true, status: 'Running'}))
 assert.deepEqual(listed('Running', [...working, other, attempt('run-1', 'login-a1', {main: true, status: 'Needs review'})], again), [])
})

test('worker slots count each run once and never add reviewer children to their builder', () => {
 const board = {
  slots: 3,
  tasks: [
   {id: 'a', title: 'A', status: 'Running'},
   {id: 'b', title: 'B', status: 'Reviewing'}
  ],
  runs: [
   {id: 'build-a', task: 'a', role: 'Builder', profile: 'Frontend', live: true, status: 'Running'},
   {id: 'review-a', task: 'a', role: 'Reviewer', profile: 'Reviewer', live: true, status: 'Running', parentRun: 'build-a'},
   {id: 'qa-a', task: 'a', role: 'Reviewer', profile: 'QA Engineer', live: true, status: 'Running', parentRun: 'build-a'},
   {id: 'review-b', task: 'b', role: 'Reviewer', profile: 'Reviewer', live: true, status: 'Running'},
   {id: 'plan', role: 'Coordinator', live: true, status: 'Running', conversationTurn: true},
   {id: 'old-review', task: 'b', role: 'Reviewer', profile: 'Reviewer', status: 'Succeeded', parentRun: 'build-b'}
  ]
 }
 const s = summarize(board)
 assert.equal(s.active, 5) // every live run is active
 assert.equal(s.slotsUsed, 2) // build-a once (its two reviews share it) and the standalone review-b once
 assert.equal(slotsLabel(s), '2 / 3')
 assert.equal(barSegments(s).find(x => x.key === 'slots')?.value, '2 / 3')
 assert.match(barLabel(s, false), /2 \/ 3 worker slots used$/)
})

test('quick-action row data follows the former role shelf: new task without executable tasks, else assign', () => {
 const board = fixture()
 assert.deepEqual(quickAction(board, 't3', 'Frontend'), {mode: 'assign', taskId: 't3', taskTitle: 'Fix login', label: 'Assign Frontend to Fix login'})
 assert.deepEqual(quickAction(board, null, 'Frontend'), {mode: 'assign', taskId: '', taskTitle: '', label: 'Assign Frontend to a task'})
 // A selected note or an unknown id is not an executable task: the Assign dialog asks for one.
 assert.equal(quickAction(board, 'n1', 'Frontend').taskId, '')
 assert.equal(quickAction(board, 'missing', 'Frontend').taskId, '')
 const notesOnly = {
  tasks: [
   {id: 'n', kind: 'note', title: 'Idea'},
   {id: 'm', kind: 'milestone', title: 'Ship'}
  ],
  runs: []
 }
 assert.deepEqual(quickAction(notesOnly, 'n', 'Reviewer'), {mode: 'new', taskId: '', taskTitle: '', label: 'New task for Reviewer'})
 assert.equal(quickAction({}, null, 'Reviewer').mode, 'new')
 assert.equal(quickAction(undefined, null, 'Reviewer').mode, 'new')
 // The role tooltip shows the same routing as the shelf: profile override, else team default (or Mixed).
 assert.deepEqual(
  buildAgentRows(board).map(r => r.route.source),
  ['team', 'team', 'team']
 )
 const routed = {
  ...board,
  team: {
   model: 'gpt-6.3-astra',
   effort: 'low',
   coordinator: {model: 'gpt-6.3-astra', effort: 'low', mixed: true},
   profiles: [
    {name: 'Coordinator', role: 'Coordinator'},
    {name: 'Frontend', role: 'Builder'},
    {name: 'Reviewer', role: 'Reviewer', model: 'claude-opus', effort: 'high'}
   ]
  }
 }
 assert.deepEqual(
  buildAgentRows(routed).map(r => [r.name, r.route]),
  [
   ['Frontend', {model: 'gpt-6.3-astra', effort: 'low', source: 'mixed'}],
   ['Reviewer', {model: 'claude-opus', effort: 'high', source: 'override'}]
  ]
 )
 const plain = {...routed, team: {...routed.team, coordinator: {mixed: false}}}
 assert.equal(buildAgentRows(plain)[0].route.source, 'team')
})

test('run rows show live runs first with recorded model, effort, phase and failure chip text', () => {
 const rows = buildRunRows(fixture())
 assert.deepEqual(
  rows.slice(0, 4).map(r => r.id),
  ['r1', 'r1b', 'r2', 'chat']
 )
 const r1 = rows[0]
 assert.equal(r1.title, 'Build drawer')
 assert.equal(r1.profile, 'Frontend')
 assert.equal(r1.model, 'claude-opus-5-5')
 assert.equal(r1.effort, 'high')
 assert.equal(r1.phase, 'Implementing')
 assert.equal(r1.group, 'Live')
 assert.equal(rows.find(r => r.id === 'r2')?.status, 'Permission requested')
 assert.equal(rows.find(r => r.id === 'chat')?.title, 'Project plan')
 assert.equal(rows.find(r => r.id === 'chat')?.taskId, '')
 const failed = rows.find(r => r.id === 'r3')
 assert.ok(failed)
 assert.equal(failed.group, 'Needs attention')
 assert.ok(failed.failure)
 assert.deepEqual(Object.keys(failed.failure).sort(), ['kind', 'summary'])
 assert.equal(failed.failure.kind, 'Tests failed')
 assert.ok(failed.failure.summary.startsWith('npm test failed in'))
 assert.equal(elapsedLabel(failed.start, failed.end, T), '1m 40s')
 assert.equal(elapsedLabel(null, null, T), '—')
})

test('trace rows are newest first and keep the existing feed window', () => {
 const rows = buildTraceRows(fixture())
 assert.deepEqual(
  rows.map(r => r.seq),
  [6, 5, 4]
 )
 assert.equal(rows[1].taskId, 't1') // run event resolves to its task
 assert.equal(rows[0].group, 'Task')
})

test('agent rows list worker profiles with live load and eligible tasks for quick assignment', () => {
 const board = fixture()
 const agents = buildAgentRows(board)
 assert.deepEqual(
  agents.map(a => a.name),
  ['Frontend', 'Reviewer', 'Researcher']
 )
 const frontend = agents[0]
 assert.equal(frontend.load, 2)
 assert.equal(frontend.assigned, 2)
 assert.equal(frontend.currentTaskId, 't1')
 assert.equal(frontend.group, 'Busy')
 assert.equal(agents[2].group, 'Idle')
 // Notes, archived tasks and tasks with a live run are not offered.
 assert.deepEqual(
  eligibleTasks(board).map(t => t.id),
  ['t2', 't3', 't4', 't6']
 )
 assert.deepEqual(buildAgentRows({runs: [], tasks: []}), [])
 assert.equal(PROFILE_DRAG_TYPE, 'application/x-orbit-profile')
})

test('search and status filter report how many rows they hide', () => {
 const rows = buildRunRows(fixture())
 const all = filterRows(rows, '', ALL)
 assert.equal(all.hidden, 0)
 const live = filterRows(rows, '', `Live`)
 assert.equal(live.rows.length, 4)
 assert.equal(live.hidden, rows.length - 4)
 const search = filterRows(rows, '  LOGIN  tests ', '')
 assert.deepEqual(
  search.rows.map(r => r.id),
  ['r3']
 )
 assert.equal(search.hidden, rows.length - 1)
 const both = filterRows(rows, 'drawer', 'Recent')
 assert.equal(both.rows.length, 0)
 assert.equal(both.hidden, rows.length)
 assert.deepEqual(statusOptions(rows), [ALL, 'Live', 'Needs attention', 'Recent'])
 assert.ok(statusOptions(rows, 'Archived').includes('Archived'))
})

test('the trace renders at most 300 rows and pages toward older events', () => {
 const events = Array.from({length: 745}, (_, i) => ({seq: i, time: T + i, type: 'info', title: 'Event ' + i, msg: 'ok'}))
 const rows = buildTraceRows({tasks: [], runs: [], events})
 assert.equal(rows.length, 745)
 const first = windowRows(rows, 0)
 assert.equal(first.rows.length, ROW_CAP)
 assert.equal(first.rows[0].seq, 744)
 assert.equal(first.older, 445)
 assert.equal(first.newer, 0)
 const second = windowRows(rows, ROW_CAP)
 assert.equal(second.rows.length, ROW_CAP)
 assert.equal(second.older, 145)
 const last = windowRows(rows, 99_999)
 assert.equal(last.start, 600)
 assert.equal(last.rows.length, 145)
 assert.equal(last.older, 0)
 assert.equal(windowRows([], 300).rows.length, 0)
})

test('height is clamped between the bar and 70% of the parent, by pointer value and by keyboard', () => {
 assert.equal(maxHeight(1000), 700)
 assert.equal(clampHeight(10, 1000), BAR_HEIGHT)
 assert.equal(clampHeight(5000, 1000), 700)
 assert.equal(clampHeight(320.4, 1000), 320)
 assert.equal(clampHeight(NaN, 1000), DEFAULT_HEIGHT)
 assert.equal(clampHeight(500, 0), 500) // parent not measured yet
 assert.equal(clampHeight(500, 40), BAR_HEIGHT)
 assert.equal(keyHeight('ArrowUp', 300, 1000), 316)
 assert.equal(keyHeight('ArrowDown', 300, 1000, true), 236)
 assert.equal(keyHeight('Home', 300, 1000), BAR_HEIGHT)
 assert.equal(keyHeight('End', 300, 1000), 700)
 assert.equal(keyHeight('ArrowUp', 700, 1000), 700)
 assert.equal(keyHeight('Tab', 300, 1000), null)
})

test('state persists per storage key and survives denied storage through the memory fallback', () => {
 const store = new Map<string, string>()
 const storage = {
  getItem: (k: string) => store.get(k) ?? null,
  setItem: (k: string, v: string) => {
   store.set(k, v)
  }
 }
 assert.deepEqual(loadState(storage, 'drawer:a'), defaultState())
 assert.equal(loadState(storage, 'drawer:a').open, false) // collapsed by default
 assert.equal(saveState(storage, 'drawer:a', {open: true, height: 410, tab: 'trace', filters: {runs: 'Live', trace: 'Task', agents: ALL}}), true)
 assert.deepEqual(loadState(storage, 'drawer:a'), {open: true, height: 410, tab: 'trace', filters: {runs: 'Live', trace: 'Task', agents: ALL}})
 assert.equal(loadState(storage, 'drawer:b').open, false)
 const denied = {
  getItem: () => {
   throw new Error('SecurityError')
  },
  setItem: () => {
   throw new Error('SecurityError')
  }
 }
 assert.doesNotThrow(() => loadState(denied, 'drawer:denied'))
 assert.deepEqual(loadState(denied, 'drawer:denied'), defaultState())
 assert.equal(saveState(denied, 'drawer:denied', {...defaultState(), open: true, tab: 'agents'}), false)
 const kept = loadState(denied, 'drawer:denied')
 assert.equal(kept.open, true)
 assert.equal(kept.tab, 'agents')
 assert.equal(saveState(null, 'drawer:none', {...defaultState(), height: 200}), false)
 assert.equal(loadState(null, 'drawer:none').height, 200)
 store.set('drawer:bad', '{not json')
 assert.deepEqual(loadState(storage, 'drawer:bad'), defaultState())
 store.set('drawer:odd', JSON.stringify({open: 'yes', height: -5, tab: 'files', filters: {runs: 7}}))
 assert.deepEqual(loadState(storage, 'drawer:odd'), {...defaultState(), height: BAR_HEIGHT})
})

test('built rows contain no path-like fields or values', () => {
 assert.ok(pathLike('C:\\Users\\someone'))
 assert.ok(pathLike('/home/someone/repo'))
 assert.ok(pathLike('./scripts/run.mjs:12'))
 assert.ok(pathLike('src\\app.ts'))
 assert.ok(pathLike('src/app.ts'))
 assert.ok(pathLike('"~/repo"'))
 assert.ok(!pathLike('and/or'))
 assert.ok(!pathLike('12/22/2026'))
 assert.ok(!pathLike('https://example.com/a/b'))
 assert.ok(!pathLike('claude-opus-5-5'))
 const board = fixture()
 const rows = [...buildRunRows(board), ...buildTraceRows(board), ...buildAgentRows(board), ...eligibleTasks(board)]
 const forbidden = /^(path|paths|file|files|fileStats|workingFiles|cwd|dir|root|worktree|merge|prompt)$/i
 const visit = (value: any, where: string) => {
  if (typeof value === 'string') {
   assert.ok(!hasPathLike(value), where + ' = ' + value)
   return
  }
  if (value && typeof value === 'object')
   for (const [key, inner] of Object.entries(value)) {
    assert.ok(!forbidden.test(key), where + '.' + key)
    visit(inner, where + '.' + key)
   }
 }
 rows.forEach((row, i) => {
  visit(row, 'row' + i)
 })
 const text = JSON.stringify(rows)
 for (const secret of ['someone', 'Users', 'home/', 'recovery']) assert.ok(!text.includes(secret), secret)
})

const MIN = 60_000
type Fields = Record<string, unknown>

// Ten finished builder runs with the same stage times, enough history for a fair estimate:
// 15 min of work, then 5 min queued, 4 min testing, 6 min in review and 1 min publishing.
function builderHistory(): Fields[] {
 return Array.from({length: 10}, (_, index) => {
  const finished = T - (index + 1) * 60 * MIN
  const start = finished - 31 * MIN
  const spans = [
   {stage: 'active', start, end: start + 15 * MIN, attempt: 1},
   {stage: 'queue', start: start + 15 * MIN, end: start + 20 * MIN, attempt: 1},
   {stage: 'test', start: start + 20 * MIN, end: start + 24 * MIN, attempt: 1},
   {stage: 'review', start: start + 24 * MIN, end: start + 30 * MIN, attempt: 1},
   {stage: 'publish', start: start + 30 * MIN, end: finished, attempt: 1}
  ]
  return {id: 'h' + index, task: 'done' + index, role: 'Builder', profile: 'Developer', status: 'Succeeded', time: start, finished, timings: {spans}}
 })
}
// A builder that worked for 12 minutes and has been in the integration queue for 3.
const queuedTimings = () => ({
 spans: [
  {stage: 'active', start: T - 15 * MIN, end: T - 3 * MIN, attempt: 1},
  {stage: 'queue', start: T - 3 * MIN, attempt: 1}
 ]
})
function deliveryBoard(run: Fields, others: Fields[] = builderHistory(), status = 'Running') {
 return {
  slots: 3,
  tasks: [{id: 't', title: 'Build queue', status, profile: 'Developer'}],
  runs: [{id: 'live', task: 't', role: 'Builder', profile: 'Developer', live: true, status: 'Running', time: T - 15 * MIN, ...run}, ...others]
 }
}

test('a live run with timings and a wait record yields its outlook in shared wording', () => {
 const wait = {reason: 'integration-queue', since: T - 3 * MIN, position: 2, of: 5}
 const rows = buildRunRows(deliveryBoard({timings: queuedTimings(), wait}), T)
 const outlook = rows[0].outlook
 assert.deepEqual(outlook, {
  stage: 'Waiting for integration',
  stageStart: T - 3 * MIN,
  queue: '2 of 5',
  blocking: 'Waiting for integration',
  estimate: 'Est. 13 min',
  next: 'One run integrates before this one'
 })
 assert.ok(outlook)
 assert.equal(outlookText(outlook, T), 'Waiting for integration 3m 0s · 2 of 5 · Est. 13 min · One run integrates before this one')
 assert.equal(rows[0].route, null)
 // Finished runs that need no attention keep neither, even with timings.
 assert.ok(rows.slice(1).every(row => row.outlook === null && row.route === null))
 assert.deepEqual(
  filterRows(rows, 'waiting integration', ALL).rows.map(row => row.id),
  ['live']
 )
 // Missing parts are left out: no queue position and no history for an estimate.
 const review = {spans: [{stage: 'review', start: T - MIN, attempt: 1}]}
 const slot = buildRunRows(deliveryBoard({timings: review, wait: {reason: 'review-slot', since: T - MIN}}, []), T)[0].outlook
 assert.ok(slot)
 assert.deepEqual([slot.queue, slot.estimate], ['', ''])
 assert.equal(outlookText(slot, T), 'In independent review 1m 0s · Waiting for a review slot · Independent review starts when a review slot is free')
 // A wait record alone still names the stage, without an elapsed time.
 const untimed = buildRunRows(deliveryBoard({phase: 'Waiting for integration', wait}, []), T)[0].outlook
 assert.ok(untimed)
 assert.equal(untimed.stageStart, null)
 assert.equal(outlookText(untimed, T), 'Waiting for integration · 2 of 5 · One run integrates before this one')
})

test('runs without delivery fields yield no outlook and no route', () => {
 assert.ok(buildRunRows(fixture(), T).every(row => row.outlook === null && row.route === null))
 const empty = buildRunRows(deliveryBoard({timings: {spans: []}}), T)[0]
 assert.equal(empty.outlook, null)
 assert.equal(empty.route, null)
})

test("only a task's newest attention run shows an outlook", () => {
 const spans = [
  {stage: 'active', start: T - 20 * MIN, end: T - 10 * MIN, attempt: 1},
  {stage: 'queue', start: T - 10 * MIN, end: T - 5 * MIN, attempt: 1}
 ]
 const failed = {live: false, status: 'Failed', finished: T - 5 * MIN, timings: {spans}}
 const older = {id: 'older', task: 't', role: 'Reviewer', profile: 'Reviewer', status: 'Failed', time: T - 90 * MIN, finished: T - 80 * MIN, timings: {spans}}
 const rows = buildRunRows(deliveryBoard(failed, [older], 'Failed'), T)
 assert.deepEqual(
  rows.map(row => [row.id, row.group]),
  [
   ['live', 'Needs attention'],
   ['older', 'Needs attention']
  ]
 )
 assert.deepEqual(rows[0].outlook, {
  stage: 'Needs attention',
  stageStart: null,
  queue: '',
  blocking: 'Failed',
  estimate: '',
  next: 'Inspect the run and retry the merge'
 })
 assert.equal(rows[1].outlook, null)
})

test('a route record yields its label, detail and mismatch flag', () => {
 const route = {rule: 'implementation', source: 'adaptive', effort: 'high'}
 const plain = buildRunRows(deliveryBoard({route}), T)
 assert.deepEqual(plain[0].route, {label: 'High · implementation · adaptive', detail: 'Adaptive table value for implementation', mismatch: false})
 assert.equal(plain[0].outlook, null)
 assert.deepEqual(
  filterRows(plain, 'adaptive', ALL).rows.map(row => row.id),
  ['live']
 )
 const mismatch = {wanted: 'max', used: 'high', why: 'not-offered'}
 assert.deepEqual(buildRunRows(deliveryBoard({route: {...route, mismatch}}), T)[0].route, {
  label: 'High · implementation · adaptive',
  detail: 'Adaptive table value for implementation. Max wanted, but the model does not offer it, so High was used',
  mismatch: true
 })
})

test('unknown ids and path-like strings in delivery fields never reach a row', () => {
 const path = 'C:\\Users\\someone\\repo\\src\\app.ts'
 const home = '/home/someone/repo/app.ts'
 const cases: Fields[] = [
  {timings: queuedTimings(), wait: {reason: path, since: T}, route: {rule: home, source: 'adaptive', effort: 'high'}},
  {timings: {spans: [{stage: home, start: T, attempt: 1}]}, wait: {reason: 'someone-else', since: T}, route: {rule: 'qa', source: 'team', effort: path}},
  {
   timings: {...queuedTimings(), note: path},
   wait: {reason: 'integration-queue', since: T, position: 1, of: 2, file: home},
   route: {rule: 'qa', source: 'team', effort: 'high', reason: path}
  },
  {wait: {reason: 'integration-queue', since: T, position: path, of: 2}, route: {rule: 'qa', source: 'team', effort: 'high', sensitive: [home]}}
 ]
 const rows = cases.map(run => buildRunRows(deliveryBoard(run), T)[0])
 assert.equal(rows[0].outlook?.stage, 'Waiting for integration')
 assert.equal(rows[0].outlook?.blocking, '')
 assert.equal(rows[0].route, null)
 assert.deepEqual([rows[1].outlook, rows[1].route], [null, null])
 assert.equal(rows[2].outlook?.queue, '1 of 2')
 assert.equal(rows[2].route?.label, 'High · QA · team')
 assert.deepEqual([rows[3].outlook, rows[3].route], [null, null])
 const text = JSON.stringify(rows)
 for (const secret of ['someone', 'Users', 'home', 'app.ts']) assert.ok(!text.includes(secret), secret)
})

// The row of one live run that asked for model. Its provider reported another id, or nothing when reported is left out.
function modelRow(model: string, reported?: string, modelSource = 'provider') {
 const actual = reported === undefined ? {} : {actual: {model: reported, effort: 'high', modelSource, effortSource: 'requested'}}
 return buildRunRows(deliveryBoard({model, effort: 'high', ...actual}, []), T)[0]
}

test('a run row keeps the requested model and adds what the provider reported about it', () => {
 const exact = modelRow('claude-opus-5-6', 'claude-opus-5-6')
 assert.equal(exact.model, 'claude-opus-5-6')
 assert.deepEqual(exact.evidence, {kind: 'exact', text: 'Exact version confirmed'})
 const snapshot = modelRow('claude-opus-5-6', 'claude-opus-5-6-20261101')
 assert.equal(snapshot.model, 'claude-opus-5-6')
 assert.deepEqual(snapshot.evidence, {kind: 'snapshot', text: 'Exact version confirmed · snapshot 20261101'})
 const family = modelRow('claude-opus', 'claude-opus-5-6')
 assert.equal(family.model, 'claude-opus')
 assert.deepEqual(family.evidence, {kind: 'family', text: 'Followed Claude Code · ran as Claude Opus 5.6'})
 const mismatch = modelRow('claude-opus-5-6', 'claude-opus-5-5')
 assert.equal(mismatch.model, 'claude-opus-5-6')
 assert.deepEqual(mismatch.evidence, {kind: 'mismatch', text: 'Requested Claude Opus 5.6 · provider reported Claude Opus 5.5'})
 // The evidence is searchable like the rest of the row.
 assert.equal(filterRows([exact, snapshot, family, mismatch], 'snapshot 20261101', ALL).rows[0], snapshot)
 assert.equal(filterRows([exact, snapshot, family, mismatch], 'provider reported', ALL).rows.length, 1)
})

test('a run without a provider-reported model, or with nothing to add, yields no evidence', () => {
 const plain = modelRow('claude-opus-5-6')
 assert.equal(plain.model, 'claude-opus-5-6')
 assert.equal(plain.evidence, null)
 assert.equal(modelRow('claude-opus-5-6', 'claude-opus-5-6', 'requested').evidence, null)
 assert.equal(modelRow('gpt-6.3-astra', 'gpt-6.3-astra').evidence, null)
 assert.ok(buildRunRows(fixture(), T).every(row => row.evidence === null))
})

test('path-like strings in the requested or reported model never reach a row', () => {
 const path = 'C:\\Users\\someone\\repo\\src\\app.ts'
 const home = '/home/someone/repo/app.ts'
 const rows = [
  modelRow(path, 'claude-opus-5-6'),
  modelRow(home, home),
  modelRow('claude-opus-5-6', path),
  modelRow('claude-opus', home),
  modelRow('claude-opus', 'file:someone')
 ]
 assert.deepEqual(
  rows.map(row => row.evidence),
  [null, null, null, null, {kind: 'mismatch', text: 'Requested Claude Opus · provider reported …'}]
 )
 const text = JSON.stringify(rows)
 for (const secret of ['someone', 'Users', 'home', 'app.ts']) assert.ok(!text.includes(secret), secret)
})

test('the bar gains the queue and estimate segments only when the board carries delivery data', () => {
 const wait = {reason: 'integration-queue', since: T - 3 * MIN, position: 1, of: 1}
 const busy = summarize(deliveryBoard({timings: queuedTimings(), wait}), T)
 assert.equal(busy.waiting, 1)
 assert.equal(busy.estimate, 'Est. 13 min')
 assert.deepEqual(
  barSegments(busy).map(s => [s.key, s.value, s.label]),
  [
   ['active', '1', 'active'],
   ['slots', '1 / 3', 'slots'],
   ['queue', '1', 'waiting to integrate'],
   ['estimate', 'Est. 13 min', '']
  ]
 )
 assert.equal(barLabel(busy, false), 'Activity · 1 active run · 1 / 3 worker slots used · 1 waiting to integrate · Est. 13 min')
 // Timings without a wait or enough history: nothing waits and there is no estimate to show.
 const working = summarize(deliveryBoard({timings: {spans: [{stage: 'active', start: T - MIN, attempt: 1}]}}, []), T)
 assert.equal(working.waiting, 0)
 assert.equal(working.estimate, '')
 assert.equal(barLabel(working, false), 'Activity · 1 active run · 1 / 3 worker slots used')
 // Without delivery fields the count is unknown, even when a phase label names the queue.
 const plain = summarize(deliveryBoard({phase: 'Waiting for integration'}, []), T)
 assert.equal(plain.waiting, null)
 assert.equal(plain.estimate, '')
 assert.deepEqual(
  barSegments(plain).map(s => s.key),
  ['active', 'slots']
 )
 assert.equal(summarize(fixture(), T).waiting, null)
 assert.equal(summarize(undefined, T).waiting, null)
})
