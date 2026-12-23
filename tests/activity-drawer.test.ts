import test from 'node:test'
import assert from 'node:assert/strict'
import {
 ALL,
 BAR_HEIGHT,
 DEFAULT_HEIGHT,
 PROFILE_DRAG_TYPE,
 ROW_CAP,
 attentionDetail,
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
