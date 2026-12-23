import assert from 'node:assert/strict'
import test from 'node:test'
import {
 LIMITS,
 buildFiles,
 buildFlow,
 buildTimeline,
 chordLayout,
 describeLink,
 describeNode,
 describeRow,
 describeTile,
 formatDuration,
 normalizeBoard,
 phaseKind,
 relativePath,
 remotePhase,
 REMOTE_WITHHELD,
 resolveScope,
 roleGroup,
 scrub,
 squarify,
 strandAnchors,
 timeTicks
} from '../src/features/visualizers/activity.ts'

const T = 1_800_000_000_000
const task = (id: string, extra: any = {}) => ({id, title: 'Task ' + id, status: 'Planned', profile: 'Developer', depends: [], parent: '', ...extra})
const ev = (time: number, type: string, msg: string, run: string, seq: number) => ({time, type, msg, run, seq, title: 'x'})

function fixture() {
 return {
  root: 'C:\\Users\\Someone\\Project',
  tasks: [
   task('a', {status: 'Succeeded'}),
   task('b', {depends: ['a'], status: 'Running'}),
   task('c', {parent: 'b'}),
   task('d'),
   task('g', {kind: 'group', title: 'Group'}),
   task('old', {archivedAt: 1, status: 'Succeeded'})
  ],
  runs: [
   {id: 'rev', task: 'b', role: 'Reviewer', profile: 'Reviewer', parentRun: 'rb', live: true, status: 'Running', time: T + 60_000, phase: 'Inspecting'},
   {
    id: 'rb',
    task: 'b',
    role: 'Builder',
    profile: 'Frontend',
    main: true,
    live: true,
    status: 'Running',
    time: T + 20_000,
    phase: 'Independent review',
    workingFiles: ['src/shared.ts', 'C:\\Users\\Someone\\secret.txt', 'src/b.ts']
   },
   {id: 'insp', task: 'b', role: 'Researcher', profile: 'Researcher', reading: 'rb', status: 'Succeeded', time: T + 25_000, finished: T + 40_000},
   {
    id: 'ra',
    task: 'a',
    role: 'Builder',
    profile: 'Developer',
    main: true,
    status: 'Succeeded',
    time: T,
    finished: T + 30_000,
    fileStats: [
     {path: 'src/shared.ts', added: 10, removed: 2},
     {path: 'src/zero.ts', added: 0, removed: 0},
     {path: 'src/unknown.ts', added: null, removed: null},
     {path: '/etc/passwd', added: 1, removed: 1}
    ]
   },
   {
    id: 'rd',
    task: 'd',
    role: 'Builder',
    profile: 'Developer',
    status: 'Succeeded',
    time: T + 100_000,
    finished: T + 110_000,
    files: 'src/d.ts\n..\\escape.ts'
   },
   {id: 'plan', role: 'Coordinator', profile: 'Coordinator', status: 'Succeeded', time: T - 50_000, finished: T - 40_000},
   {id: 'rold', task: 'old', role: 'Builder', profile: 'Developer', status: 'Succeeded', time: T - 90_000, finished: T - 80_000, files: 'src/b.ts'}
  ],
  events: [
   ev(T + 70_000, 'phase', 'Independent review', 'rb', 9),
   ev(T + 60_000, 'state', 'Started · Task b', 'rev', 8),
   ev(T + 50_000, 'phase', 'Waiting for integration', 'rb', 7),
   ev(T + 30_000, 'phase', 'Implementing', 'rb', 6),
   ev(T + 20_000, 'state', 'Started · Task b', 'rb', 5),
   ev(T + 20_000, 'phase', 'Creating worktree', 'rb', 4),
   ev(T + 10_000, 'phase', 'Implementing', 'ra', 3),
   ev(T - 1, 'phase', 'Implementing', 'rb', 2),
   ev(T, 'state', 'Started · Task a', 'ra', 1)
  ]
 }
}

test('role groups and scope mapping', () => {
 assert.deepEqual(['Builder', 'Researcher', 'Reviewer', 'Coordinator', 'Verification', 'x', null].map(roleGroup), [
  'build',
  'research',
  'review',
  'coord',
  'coord',
  'other',
  'other'
 ])
 const m = normalizeBoard(fixture())
 assert.equal(resolveScope(m, []).all, true)
 assert.equal(resolveScope(m, undefined).all, true)
 assert.equal(resolveScope(m, ['  ', 7, null]).all, true)
 const s = resolveScope(m, ['b', 'rd', 'missing', 'b'])
 assert.equal(s.all, false)
 assert.deepEqual([...s.focus].sort(), ['b', 'd'])
 assert.deepEqual(s.missing, ['missing'])
 // Prerequisite a, child c are context. Shared src/shared.ts also links a. Groups and archived tasks are not threads.
 assert.deepEqual([...s.context].sort(), ['a', 'c'])
 const only = resolveScope(m, ['c'])
 assert.deepEqual([...only.context], ['b'])
})

test('thread flow keys strands only to observed relationship types', () => {
 const m = normalizeBoard(fixture())
 const flow = buildFlow(m, resolveScope(m, []))
 const types = Object.fromEntries(flow.links.map(l => [l.type + ':' + l.source + '>' + l.target, l]))
 assert.ok(types['dependency:a|build>b|build'])
 assert.ok(types['parent:b|build>c|other'])
 assert.ok(types['review:b|build>b|review'])
 assert.ok(types['inspection:b|build>b|research'])
 assert.ok(types['shared:a|build>b|build'])
 assert.equal(flow.links.length, 5)
 // Coordinator activity and unrelated task d have no implied communication.
 assert.ok(flow.nodes.some(n => n.key === 'project|coord'))
 assert.ok(!flow.links.some(l => [l.source, l.target].includes('project|coord') || [l.source, l.target].includes('d|build')))
 // Archived tasks are excluded from the all-threads view.
 assert.ok(!flow.nodes.some(n => n.task === 'old'))
 assert.equal(types['review:b|build>b|review'].live, true)
 assert.equal(types['inspection:b|build>b|research'].live, false)
 // Shared path: only one side is live, so no live traffic is implied.
 assert.equal(types['shared:a|build>b|build'].live, false)
 assert.deepEqual(types['shared:a|build>b|build'].paths, ['src/shared.ts'])
 assert.equal(types['dependency:a|build>b|build'].live, false)
 const node = flow.nodes.find(n => n.key === 'c|other')
 assert.ok(node)
 assert.equal(node.noRuns, true)
 assert.match(describeNode(m, flow, node).who, /not started/)
 assert.match(describeLink(flow, types['dependency:a|build>b|build'], false).what, /waits for/)
 // Focused scope keeps connected context and drops unrelated threads.
 const focus = buildFlow(m, resolveScope(m, ['c']))
 assert.deepEqual(focus.nodes.map(n => n.key).sort(), ['b|build', 'c|other'])
 assert.equal(focus.nodes.find(n => n.key === 'b|build')?.focus, false)
 const layout = chordLayout(flow.nodes)
 assert.equal(layout.segments.size, flow.nodes.length)
 for (const s of layout.segments.values()) assert.ok(s.a1 > s.a0)
 const anchors = strandAnchors(flow.links, layout.segments)
 for (const l of flow.links) {
  const a = anchors.get(l.key),
   src = layout.segments.get(l.source),
   dst = layout.segments.get(l.target)
  assert.ok(a && src && dst)
  assert.ok(a.s > src.a0 && a.s < src.a1 && a.t > dst.a0 && a.t < dst.a1)
 }
})

test('live shared paths require both sides to be editing now', () => {
 const b = {
  tasks: [task('x'), task('y')],
  runs: [
   {id: 'x1', task: 'x', role: 'Builder', live: true, time: T, workingFiles: ['a.ts']},
   {id: 'y1', task: 'y', role: 'Builder', live: true, time: T, workingFiles: ['a.ts']}
  ]
 }
 const m = normalizeBoard(b)
 assert.equal(buildFlow(m, resolveScope(m, [])).links[0].live, true)
})

test('missing and malformed data never throws or invents values', () => {
 for (const b of [
  null,
  undefined,
  42,
  'x',
  [],
  {tasks: 'no', runs: {}, events: 7},
  {
   tasks: [null, 1, {id: ''}, {id: 't', depends: 'a'}],
   runs: [null, {}, {id: 5}, {id: 'r', time: 'soon', finished: NaN, live: 'yes'}],
   events: [null, 'e', {time: -1}]
  }
 ]) {
  const m = normalizeBoard(b)
  const s = resolveScope(m, [])
  const flow = buildFlow(m, s),
   timeline = buildTimeline(m, s, T),
   files = buildFiles(m, s)
  assert.ok(Array.isArray(flow.nodes) && Array.isArray(timeline.rows) && Array.isArray(files.tiles))
 }
 const m = normalizeBoard({
  tasks: [{id: 't', depends: 'a'}],
  runs: [{id: 'r', task: 't', time: 'soon', finished: NaN, live: 'yes', role: 'Builder'}],
  events: [{time: -1}]
 })
 assert.deepEqual(m.tasks[0].depends, [])
 assert.equal(m.tasks[0].title, 'Untitled task')
 assert.equal(m.runs[0].live, false)
 assert.equal(m.runs[0].start, null)
 const row = buildTimeline(m, resolveScope(m, []), T).rows[0]
 assert.equal(row.endState, 'untimed')
 assert.equal(row.segments.length, 0)
 assert.equal(buildTimeline(m, resolveScope(m, []), T).untimed, 1)
 assert.match(describeRow(row, [row]).what, /timing unavailable/)
})

test('timeline segments follow recorded phase boundaries without fabrication', () => {
 const m = normalizeBoard(fixture())
 const now = T + 90_000
 const t = buildTimeline(m, resolveScope(m, []), now)
 const rb = t.rows.find(r => r.key === 'rb')
 assert.ok(rb)
 assert.equal(rb.endState, 'live')
 assert.equal(rb.end, now)
 // The phase event before this attempt started is ignored. Equal timestamps keep the later event.
 assert.deepEqual(
  rb.segments.map(s => [s.label, s.start, s.end, s.kind]),
  [
   ['Creating worktree', T + 20_000, T + 30_000, 'work'],
   ['Implementing', T + 30_000, T + 50_000, 'work'],
   ['Waiting for integration', T + 50_000, T + 70_000, 'wait'],
   ['Independent review', T + 70_000, now, 'review']
  ]
 )
 assert.equal(rb.segments.at(-1)?.current, true)
 const ra = t.rows.find(r => r.key === 'ra')
 assert.ok(ra)
 assert.deepEqual(
  ra.segments.map(s => [s.kind, s.start, s.end]),
  [
   ['start', T, T + 10_000],
   ['work', T + 10_000, T + 30_000]
  ]
 )
 // No phase events: the bar is labelled as unrecorded rather than invented.
 const rd = t.rows.find(r => r.key === 'rd')
 assert.ok(rd)
 assert.deepEqual(
  rd.segments.map(s => s.kind),
  ['unrecorded']
 )
 const rev = t.rows.find(r => r.key === 'rev')
 assert.ok(rev)
 assert.equal(rev.depth, 1)
 assert.equal(rev.handoff, 'rb')
 assert.deepEqual(
  t.handoffs.find(h => h.to === 'rev'),
  {key: 'rb>rev', from: 'rb', to: 'rev', time: T + 60_000, type: 'review'}
 )
 assert.equal(t.handoffs.find(h => h.to === 'insp')?.type, 'inspection')
 assert.ok(t.t0 <= T - 50_000 && t.t1 >= now)
 assert.equal(t.open, true)
 assert.equal(phaseKind('Testing combined revision'), 'test')
 assert.equal(phaseKind('Awaiting approval'), 'wait')
})

test('timing boundaries: unknown ends, inconsistent stamps, logged ends and current waits', () => {
 const b = {
  tasks: [task('t', {status: 'Retrying', retryRun: 'retry', retryAt: T + 500_000})],
  runs: [
   {id: 'open', task: 't', role: 'Builder', status: 'Stopped', time: T},
   {id: 'bad', task: 't', role: 'Builder', status: 'Failed', time: T + 10_000, finished: T + 5_000},
   {id: 'logged', task: 't', role: 'Builder', status: 'Failed', time: T + 20_000},
   {id: 'await', task: 't', role: 'Builder', status: 'Awaiting approval', time: T + 30_000, finished: T + 40_000},
   {id: 'retry', task: 't', role: 'Builder', status: 'Failed', time: T + 50_000, finished: T + 60_000},
   {id: 'perm', task: 't', role: 'Builder', status: 'Running', live: true, time: T + 70_000, approvals: [{id: '1'}]}
  ],
  events: [ev(T + 25_000, 'state', 'Failed · t', 'logged', 1)]
 }
 const m = normalizeBoard(b)
 const now = T + 100_000
 const rows = Object.fromEntries(buildTimeline(m, resolveScope(m, []), now).rows.map(r => [r.key, r]))
 assert.equal(rows.open.endState, 'unknown')
 assert.equal(rows.open.end, null)
 assert.equal(rows.open.segments.length, 0)
 assert.equal(rows.bad.endState, 'unknown')
 assert.ok(rows.bad.notes.some(n => /precedes start/.test(n)))
 assert.equal(rows.logged.end, T + 25_000)
 assert.equal(rows.await.waiting, 'Awaiting approval')
 assert.deepEqual(rows.await.segments.at(-1), {key: 'await:wait', kind: 'wait', label: 'Awaiting approval', start: T + 40_000, end: now, current: true})
 assert.equal(rows.await.activeEnd, T + 40_000)
 assert.equal(rows.retry.waiting, 'Waiting to retry')
 assert.equal(rows.perm.waiting, 'Permission requested')
 assert.deepEqual([0, 999, 59_999, 60_000, 61_000, 3_599_999, 3_600_000, 86_399_999, 86_400_000, 90_000_000, -1, null].map(formatDuration), [
  '0s',
  '0s',
  '59s',
  '1m',
  '1m 1s',
  '59m 59s',
  '1h',
  '23h 59m',
  '1d',
  '1d 1h',
  '—',
  '—'
 ])
 assert.deepEqual(
  timeTicks(0, 60_000, 6).map(t => t.label),
  ['0', '+10s', '+20s', '+30s', '+40s', '+50s', '+1m']
 )
 assert.deepEqual(
  timeTicks(0, 61_000, 6).map(t => t.label),
  ['0', '+15s', '+30s', '+45s', '+1m']
 )
 assert.deepEqual(
  timeTicks(5, 5).map(t => t.t),
  [5]
 )
})

test('overlapping intervals are counted; touching and unknown intervals are not', () => {
 const b = {
  tasks: [task('t')],
  runs: [
   {id: 'a', task: 't', role: 'Builder', status: 'Succeeded', time: T, finished: T + 100},
   {id: 'b', task: 't', role: 'Builder', status: 'Succeeded', time: T + 50, finished: T + 150},
   {id: 'c', task: 't', role: 'Builder', status: 'Succeeded', time: T + 150, finished: T + 200},
   {id: 'd', task: 't', role: 'Builder', status: 'Stopped', time: T + 10}
  ]
 }
 const m = normalizeBoard(b)
 const rows = Object.fromEntries(buildTimeline(m, resolveScope(m, []), T + 1000).rows.map(r => [r.key, r]))
 assert.equal(rows.a.overlaps, 1)
 assert.equal(rows.b.overlaps, 1)
 assert.equal(rows.c.overlaps, 0)
 assert.equal(rows.d.overlaps, 0)
 assert.equal(rows.d.end, null)
})

test('file activity: shared paths, unknown counts versus zero, neutral weights', () => {
 const m = normalizeBoard(fixture())
 const files = buildFiles(m, resolveScope(m, []))
 const tiles = Object.fromEntries(files.tiles.map(t => [t.key, t]))
 assert.equal(tiles['src/shared.ts'].shared, true)
 assert.equal(tiles['src/shared.ts'].worktrees, 2)
 assert.equal(tiles['src/shared.ts'].measure, 'partial')
 assert.equal(tiles['src/shared.ts'].added, 10)
 assert.deepEqual(tiles['src/shared.ts'].contributors.map(c => c.profile).sort(), ['Developer', 'Frontend'])
 assert.equal(tiles['src/zero.ts'].measure, 'measured')
 assert.equal(tiles['src/zero.ts'].added, 0)
 assert.ok(tiles['src/zero.ts'].weight > 0)
 assert.match(describeTile(tiles['src/zero.ts'], false).what, /\+0 −0 \(no line changes\)/)
 assert.equal(tiles['src/unknown.ts'].measure, 'unknown')
 assert.equal(tiles['src/unknown.ts'].added, null)
 assert.match(describeTile(tiles['src/unknown.ts'], false).what, /Line counts unknown/)
 // Unknown measurements use the median measured weight, here 12.
 assert.equal(files.neutral, 12)
 assert.equal(tiles['src/unknown.ts'].weight, 12)
 assert.equal(tiles['src/b.ts'].shared, false)
 // Archived task runs stay out of the all-threads view.
 assert.equal(tiles['src/b.ts'].contributorCount, 1)
 assert.equal(tiles['src/d.ts'].contributors[0].source, 'files')
 // Focused scope lists files of focused runs with their actual contributors.
 const focused = buildFiles(m, resolveScope(m, ['a']))
 assert.deepEqual(focused.tiles.map(t => t.key).sort(), ['src/shared.ts', 'src/unknown.ts', 'src/zero.ts'])
 assert.equal(focused.tiles.find(t => t.key === 'src/shared.ts')?.contributorCount, 2)
 const none = normalizeBoard({tasks: [task('x')], runs: [{id: 'r', task: 'x', role: 'Builder', files: 'a.ts\nb.ts'}]})
 const equal = buildFiles(none, resolveScope(none, []))
 assert.deepEqual(
  equal.tiles.map(t => t.weight),
  [1, 1]
 )
})

test('bounded aggregation and rendering limits', () => {
 const runs = [],
  tasks = []
 for (let i = 0; i < 300; i++) {
  tasks.push(task('t' + i, {depends: i ? ['t' + (i - 1)] : []}))
  runs.push({
   id: 'r' + i,
   task: 't' + i,
   role: ['Builder', 'Reviewer', 'Researcher'][i % 3],
   status: 'Succeeded',
   time: T + i * 1000,
   finished: T + i * 1000 + 500,
   fileStats: Array.from({length: 5}, (_, k) => ({path: 'dir/file' + ((i * 5 + k) % 400) + '.ts', added: k, removed: 1}))
  })
 }
 const m = normalizeBoard({tasks, runs, events: Array.from({length: 900}, (_, i) => ev(T + i, 'phase', 'Implementing', 'r' + (i % 300), i))})
 assert.equal(m.runs.length, LIMITS.runs)
 assert.equal(m.truncated.runs, 60)
 assert.equal(m.events.length, LIMITS.events)
 const s = resolveScope(m, [])
 const flow = buildFlow(m, s)
 assert.ok(flow.nodes.length <= LIMITS.nodes)
 assert.ok(flow.links.length <= LIMITS.links)
 assert.ok(flow.omittedNodes > 0)
 const keys = new Set(flow.nodes.map(n => n.key))
 assert.ok(flow.links.every(l => keys.has(l.source) && keys.has(l.target)))
 const t = buildTimeline(m, s, T + 1e6)
 assert.equal(t.rows.length, LIMITS.rows)
 assert.equal(t.omitted, LIMITS.runs - LIMITS.rows)
 const files = buildFiles(m, s)
 assert.equal(files.tiles.length, LIMITS.tiles)
 assert.equal(files.tiles.at(-1)?.measure, 'aggregate')
 assert.ok(files.omitted > 0)
 const rects = squarify(files.tiles, {x: 0, y: 0, w: 690, h: 420})
 const area = rects.reduce((n, r) => n + r.rect.w * r.rect.h, 0)
 assert.ok(Math.abs(area - 690 * 420) < 1)
 for (const r of rects)
  assert.ok(r.rect.x >= -1e-6 && r.rect.y >= -1e-6 && r.rect.x + r.rect.w <= 690 + 1e-6 && r.rect.y + r.rect.h <= 420 + 1e-6 && r.rect.w >= 0 && r.rect.h >= 0)
 assert.deepEqual(squarify([{weight: 0}, {weight: NaN}], {x: 0, y: 0, w: 10, h: 10}), [])
 assert.deepEqual(squarify([{weight: 1}], {x: 0, y: 0, w: 0, h: 10}), [])
})

test('privacy: local absolute paths never leave the transformation and Remote never reconstructs files', () => {
 assert.equal(relativePath('C:\\Users\\Someone\\a.ts'), null)
 assert.equal(relativePath('/home/someone/a.ts'), null)
 assert.equal(relativePath('\\\\server\\share\\a.ts'), null)
 assert.equal(relativePath('file:///C:/a.ts'), null)
 assert.equal(relativePath('~/a.ts'), null)
 assert.equal(relativePath('../a.ts'), null)
 assert.equal(relativePath('src/../../a.ts'), null)
 assert.equal(relativePath('[private file]'), null)
 assert.equal(relativePath('.\\src\\a.ts'), 'src/a.ts')
 assert.equal(relativePath('old.ts -> "src/new name.ts"'), 'src/new name.ts')
 assert.equal(scrub('Testing C:\\Users\\Someone\\repo now'), 'Testing [path] now')
 assert.equal(scrub('Moved /home/someone/x'), 'Moved [path]')
 const m = normalizeBoard(fixture())
 assert.equal(m.hiddenPaths, 3)
 const s = resolveScope(m, [])
 const out = JSON.stringify([m.runs, buildFlow(m, s), buildTimeline(m, s, T + 1e5), buildFiles(m, s)])
 for (const secret of ['Someone', 'passwd', 'escape.ts', 'C:\\', 'secret.txt']) assert.ok(!out.includes(secret), secret)
 // Studio Remote: even if file fields were present, only sanitized file-update events are counted.
 const remote = fixture() as any
 remote.events.push(
  ev(T + 1, 'file', 'Working files updated', 'rb', 20),
  ev(T + 2, 'file', 'Working files updated', 'rb', 21),
  ev(T + 3, 'file', 'Working files updated', 'ra', 22)
 )
 const rm = normalizeBoard(remote, true)
 assert.ok(rm.runs.every(r => r.files.length === 0))
 const rs = resolveScope(rm, [])
 const rf = buildFiles(rm, rs)
 assert.equal(rf.remote, true)
 assert.deepEqual(
  rf.tiles.map(t => [t.key, t.events, t.path, t.added]),
  [
   ['run:rb', 2, '', null],
   ['run:ra', 1, '', null]
  ]
 )
 assert.match(describeTile(rf.tiles[0], true).what, /available on This PC/)
 const remoteOut = JSON.stringify([rm.runs, buildFlow(rm, rs), rf])
 for (const secret of ['src/', 'shared.ts', 'Someone']) assert.ok(!remoteOut.includes(secret), secret)
 assert.ok(!buildFlow(rm, rs).links.some(l => l.type === 'shared'))
 const phase = normalizeBoard({runs: [{id: 'r', time: T, finished: T + 10}], events: [ev(T + 1, 'phase', 'Phase changed', 'r', 1)]}, true)
 const lastSegment = buildTimeline(phase, resolveScope(phase, []), T + 20).rows[0].segments.at(-1)
 assert.ok(lastSegment)
 assert.match(lastSegment.label, /This PC/)
 // Hidden-path notes count only the runs in the current scope.
 assert.equal(buildFiles(m, s).hidden, 3)
 assert.equal(buildFiles(m, resolveScope(m, ['a'])).hidden, 1)
 assert.equal(buildFiles(m, resolveScope(m, ['d'])).hidden, 1)
 assert.equal(buildFiles(m, resolveScope(m, ['c'])).hidden, 0)
 assert.equal(rf.hidden, 0)
})

test('Studio Remote phases bound to a task are read from the label only, never the task title', () => {
 // remote-bridge appends " · <task title>" to every event tied to a task.
 const pe = (time: number, msg: string, run: string, task: string, seq: number) => ({time, type: 'phase', msg, run, task, seq, title: 'Frontend'})
 const board = {
  tasks: [task('t', {title: 'Fix review panel'}), task('u', {title: 'Add check step · Verification'})],
  runs: [
   {id: 'r', task: 't', role: 'Builder', profile: 'Frontend', status: 'Succeeded', time: T, finished: T + 100},
   {id: 's', task: 'u', role: 'Builder', profile: 'Developer', status: 'Succeeded', time: T, finished: T + 100}
  ],
  events: [
   pe(T + 60, 'Phase changed · Add check step · Verification', 's', 'u', 6),
   pe(T + 50, 'Phase changed · Fix review panel', 'r', 't', 5),
   pe(T + 30, 'Testing combined revision · Add check step · Verification', 's', 'u', 4),
   pe(T + 20, 'Implementing · Fix review panel', 'r', 't', 3),
   {time: T + 10, type: 'state', msg: 'Started · Fix review panel', run: 'r', task: 't', seq: 2, title: 'Frontend'}
  ]
 }
 const m = normalizeBoard(board, true)
 const rows = Object.fromEntries(buildTimeline(m, resolveScope(m, []), T + 200).rows.map(r => [r.key, r]))
 assert.deepEqual(
  rows.r.segments.map(x => [x.label, x.kind, x.start, x.end]),
  [
   ['Started', 'start', T, T + 20],
   ['Implementing', 'work', T + 20, T + 50],
   [REMOTE_WITHHELD, 'phase', T + 50, T + 100]
  ]
 )
 assert.deepEqual(
  rows.s.segments.map(x => [x.label, x.kind]),
  [
   ['Started', 'start'],
   ['Testing combined revision', 'test'],
   [REMOTE_WITHHELD, 'phase']
  ]
 )
 const out = JSON.stringify(Object.values(rows).map(r => r.segments))
 for (const title of ['Fix review panel', 'Add check step']) assert.ok(!out.includes(title), title)
 assert.match(describeRow(rows.r, [rows.r]).what, /Phase changed \(details on This PC\)/)
 assert.deepEqual(
  ['Independent review · Fix review panel', 'Implementing', 'Fix review panel', 'Phase changed · Add check step', '', null, 'Planning · x · y'].map(
   remotePhase
  ),
  ['Independent review', 'Implementing', REMOTE_WITHHELD, REMOTE_WITHHELD, REMOTE_WITHHELD, REMOTE_WITHHELD, 'Planning']
 )
 assert.equal(phaseKind(REMOTE_WITHHELD), 'phase')
 // This PC keeps the full engine phase text.
 const local = normalizeBoard(board)
 assert.equal(buildTimeline(local, resolveScope(local, []), T + 200).rows.find(r => r.key === 'r')?.segments[1].label, 'Implementing · Fix review panel')
})

test('Studio Remote forwards the 3.8 delivery phases and still withholds unknown labels', () => {
 const labels = [
  'Waiting for integration',
  'Waiting for a review slot',
  'Preparing combined revision',
  'Testing combined batch',
  'Reviewing combined batch',
  'Rebuilding candidate on a new base',
  'Splitting batch',
  'Publishing verified merge',
  'Reconciling after restart'
 ]
 for (const label of labels) {
  assert.equal(remotePhase(label), label)
  assert.equal(remotePhase(label + ' · Private task title'), label)
 }
 for (const msg of [
  'Publishing verified merge abcdef1234',
  'Publishing verified merge C:\\Users\\private-user\\repo',
  'Splitting batch /home/private-user/x',
  'Splitting batches',
  'Merging candidate',
  'Publishing'
 ])
  assert.equal(remotePhase(msg), REMOTE_WITHHELD, msg)
})

test('phaseKind classifies the delivery phases, checking waits before reviews', () => {
 assert.deepEqual(
  [
   'Waiting for integration',
   'Waiting for a review slot',
   'Rebuilding candidate on a new base',
   'Splitting batch',
   'Testing combined batch',
   'Reviewing combined batch'
  ].map(phaseKind),
  ['wait', 'wait', 'wait', 'wait', 'test', 'review']
 )
 // Existing labels keep their kinds.
 assert.deepEqual(['Independent review', 'Testing combined revision', 'Awaiting approval', 'Implementing', 'Starting'].map(phaseKind), [
  'review',
  'test',
  'wait',
  'work',
  'start'
 ])
})

test('task limit keeps the newest tasks and reports truncation', () => {
 const m = normalizeBoard({tasks: [task('t0'), task('t1'), task('t2')], runs: [{id: 'r', task: 't0', role: 'Builder', time: T}]}, false, {...LIMITS, tasks: 2})
 assert.deepEqual(
  m.tasks.map(t => t.id),
  ['t1', 't2']
 )
 assert.equal(m.truncated.tasks, 1)
 assert.deepEqual(normalizeBoard({tasks: [task('a')]}, false, {...LIMITS, tasks: 0}).tasks, [])
})

test('nested handoffs keep grandchildren, cycles are broken and untimed parents do not hide children', () => {
 const run = (id: string, time: number | undefined, extra: any = {}) => ({
  id,
  task: 't',
  role: 'Builder',
  profile: id,
  status: 'Succeeded',
  time,
  finished: time == null ? undefined : time + 5,
  ...extra
 })
 const runs = [
  run('a', T),
  run('b', T + 10, {role: 'Reviewer', parentRun: 'a'}),
  run('c', T + 20, {role: 'Reviewer', parentRun: 'b'}),
  run('d', T + 30, {role: 'Researcher', reading: 'c'}),
  run('p', undefined),
  run('q', T + 5, {parentRun: 'p'}),
  run('x', T + 60, {parentRun: 'y'}),
  run('y', T + 70, {parentRun: 'x'})
 ]
 const m = normalizeBoard({tasks: [task('t')], runs})
 const s = resolveScope(m, [])
 const t = buildTimeline(m, s, T + 1000)
 assert.deepEqual(
  t.rows.map(r => [r.key, r.depth, r.handoff]),
  [
   ['a', 0, ''],
   ['b', 1, 'a'],
   ['c', 2, 'b'],
   ['d', 3, 'c'],
   ['q', 0, ''],
   ['x', 0, ''],
   ['y', 1, 'x'],
   ['p', 0, '']
  ]
 )
 assert.equal(t.omitted, 0)
 assert.deepEqual(
  t.handoffs.map(h => [h.from, h.to, h.type]),
  [
   ['a', 'b', 'review'],
   ['b', 'c', 'review'],
   ['c', 'd', 'inspection'],
   ['x', 'y', 'review']
  ]
 )
 // Bounded rows keep whole recent families first and never orphan a child.
 const few = buildTimeline(m, s, T + 1000, {...LIMITS, rows: 3})
 assert.deepEqual(
  few.rows.map(r => r.key),
  ['q', 'x', 'y']
 )
 assert.equal(few.omitted, 5)
 const tree = normalizeBoard({tasks: [task('t')], runs: runs.slice(0, 4)})
 const part = buildTimeline(tree, resolveScope(tree, []), T + 1000, {...LIMITS, rows: 3})
 assert.deepEqual(
  part.rows.map(r => [r.key, r.depth]),
  [
   ['a', 0],
   ['b', 1],
   ['c', 2]
  ]
 )
 assert.ok(part.handoffs.every(h => part.rows.some(r => r.key === h.from) && part.rows.some(r => r.key === h.to)))
})
