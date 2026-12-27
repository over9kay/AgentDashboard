import test from 'node:test'
import assert from 'node:assert/strict'
import {needs, type Need, type NeedBoard, type NeedMessage, type NeedRun} from '../src/shared/needs.ts'
import type {LineTask} from '../src/shared/task-line.ts'
import {overview, projectWord} from '../src/features/lazy/overview.ts'

const now = 1_000_000_000_000
const min = 60000
const step = (id: string, status: string, more: Partial<LineTask> = {}): LineTask => ({id, title: 'Task ' + id, status, depends: [], ...more})
const run = (task: string, more: Partial<NeedRun> = {}): NeedRun => ({
 id: 'r-' + task,
 task,
 main: true,
 time: now - 12 * min,
 finished: now - 2 * min,
 ...more
})
type Board = NeedBoard & {tasks: readonly LineTask[]}
const board = (more: Partial<Board> = {}): Board => ({tasks: [], runs: [], auto: [], chat: [], mode: 'verified', check: 'npm test', ...more})
const kinds = (b: NeedBoard) => needs(b, now).map(need => need.kind)
const asks = (deeds: {do: string; tasks: string[]}[], more: Partial<NeedMessage> = {}): NeedMessage => ({
 who: 'Coordinator',
 time: now - min,
 offer: {deeds, asked: 'Shall I start these 4 tasks:\n- One\n- Two\n\nI ask you before a change is added.\n\nJust say yes or no.'},
 ...more
})
const models = [
 {model: 'claude-opus', effort: 'high'},
 {model: 'claude-sonnet', effort: 'high'}
]

test('nothing is asked for in a project where everything goes its way', () => {
 const tasks = [step('a', 'Running'), step('b', 'Planned'), step('c', 'Succeeded'), step('d', 'Retrying'), step('n', 'Planned', {kind: 'note'})]
 assert.deepEqual(needs(board({tasks, runs: [run('a', {live: true}), run('c', {status: 'Succeeded'})]}), now), [])
})

test('the open points come in one fixed order', () => {
 const tasks = [
  step('stuck', 'Failed'),
  step('several', 'Awaiting approval', {contest: {models, attempts: [{id: 'several-a1', status: 'Awaiting approval'}]}}),
  step('ready', 'Awaiting approval'),
  step('asks', 'Running'),
  step('new', 'Planned')
 ]
 const runs = [
  run('stuck'),
  run('several', {main: false, contest: 'several-a1'}),
  run('ready', {candidate: 'c1'}),
  run('asks', {live: true, approvals: [{id: 'q', expiresAt: now + min}]})
 ]
 const b = board({
  tasks,
  runs,
  chat: [asks([{do: 'start', tasks: ['new']}])],
  auto: ['new'],
  paused: true,
  pausedBy: 'restart',
  browser: {state: 'suggested'},
  cloudAlert: 'main build failed'
 })
 assert.deepEqual(kinds(b), ['permission', 'question', 'finished', 'attempts', 'stuck', 'paused', 'elsewhere', 'elsewhere'])
 const list = needs(b, now)
 assert.equal(new Set(list.map(need => need.key)).size, list.length)
 assert.deepEqual(
  list.flatMap(need => need.about),
  ['asks', 'new', 'ready', 'several', 'stuck']
 )
})

test('the permission that ends first is asked for first, and a new request has a new key', () => {
 const at = (expiresAt: number, id = 'q') => run('a', {id: 'r' + expiresAt, live: true, approvals: [{id, expiresAt}]})
 const list = needs(board({tasks: [step('a', 'Running')], runs: [at(now + 5 * min), at(0), at(now + min)]}), now)
 assert.deepEqual(
  list.map(need => need.kind === 'permission' && need.expiresAt),
  [now + min, now + 5 * min, 0]
 )
 const key = (r: NeedRun) => needs(board({tasks: [step('a', 'Running')], runs: [r]}), now)[0].key
 const r = at(now + min)
 assert.notEqual(key(r), key({...r, approvals: [{id: 'q', expiresAt: now + 2 * min}]}))
 assert.notEqual(key(r), key({...r, approvals: [{id: 'other', expiresAt: now + min}]}))
 // Two requests of one agent are two points.
 assert.equal(needs(board({runs: [{...r, approvals: [{id: 'q'}, {id: 'p'}]}]}), now).length, 2)
})

test('a question counts while it is the last message, less than a day old and still about something', () => {
 const tasks = [step('a', 'Planned')]
 const start = asks([{do: 'start', tasks: ['a']}])
 const of = (chat: NeedMessage[], more: Partial<Board> = {}) => kinds(board({tasks, chat, ...more}))
 assert.deepEqual(of([start]), ['question'])
 assert.deepEqual(of([start, {who: 'You', time: now}]), [])
 assert.deepEqual(of([{...start, time: now - 86400000}]), [])
 assert.deepEqual(of([{...start, who: 'You'}]), [])
 // Started with a button in the meantime.
 assert.deepEqual(of([start], {tasks: [step('a', 'Running')]}), [])
 assert.deepEqual(of([asks([{do: 'pause', tasks: []}])]), ['question'])
})

test('a question carries its card, and an older one is taken apart', () => {
 const read = (message: NeedMessage) => {
  const [need] = needs(board({tasks: [step('a', 'Planned')], chat: [message]}), now)
  return need.kind === 'question' ? need.card : null
 }
 const old = asks([{do: 'start', tasks: ['a']}])
 assert.deepEqual(read(old), {title: 'Shall I start these 4 tasks:', items: ['One', 'Two'], note: 'I ask you before a change is added.'})
 const card = {title: 'Shall I start this?', items: [], note: ''}
 assert.deepEqual(read({...old, offer: {deeds: [{do: 'start', tasks: ['a']}], asked: 'x', card}}), card)
})

test('a task that the open question wants to try again is not asked for twice', () => {
 const tasks = [step('a', 'Failed'), step('b', 'Blocked')]
 const runs = [run('a'), run('b')]
 const list = needs(board({tasks, runs, chat: [asks([{do: 'retry', tasks: ['a']}])]}), now)
 assert.deepEqual(
  list.map(need => [need.kind, ...need.about]),
  [
   ['question', 'a'],
   ['stuck', 'b']
  ]
 )
 // Once the question is over, the task stands for itself.
 assert.deepEqual(kinds(board({tasks, runs, chat: [asks([{do: 'retry', tasks: ['a']}]), {who: 'You', time: now}]})), ['stuck', 'stuck'])
})

test('a finished change is asked for with exactly its candidate', () => {
 const of = (more: Partial<NeedRun>) => needs(board({tasks: [step('a', 'Awaiting approval')], runs: [run('a', more)]}), now)[0]
 const first = of({candidate: 'c1'})
 assert.equal(first.kind === 'finished' && first.candidate, 'c1')
 assert.notEqual(first.key, of({candidate: 'c2'}).key)
 assert.equal('undoes' in first, false)
 const undo = of({candidate: 'c1', undoes: 'Old change'})
 assert.equal(undo.kind === 'finished' && undo.undoes, 'Old change')
})

test('what the owner stopped, left or threw away does not come back', () => {
 const of = (status: string, more: Partial<NeedRun> = {}) => kinds(board({tasks: [step('a', status)], runs: [run('a', more)]}))
 assert.deepEqual(of('Stopped', {stop: 'Stopped by operator'}), [])
 assert.deepEqual(of('Stopped', {stop: 'Verification cancelled'}), [])
 assert.deepEqual(of('Stopped', {stop: 'Runtime limit reached'}), ['stuck'])
 assert.deepEqual(of('Interrupted', {stop: 'Server shutting down'}), ['stuck'])
 assert.deepEqual(of('Failed', {dismissed: true}), [])
 assert.deepEqual(of('Declined'), [])
})

test('every way to get stuck says why, also without a run', () => {
 const why = (status: string, runs: NeedRun[]) => {
  const [need] = needs(board({tasks: [step('a', status)], runs}), now)
  return need.kind === 'stuck' ? need.why : need.kind
 }
 assert.equal(why('Needs review', [run('a', {checkStatus: 'failed'})]), 'Did not pass its test')
 assert.equal(why('Blocked', [run('a')]), 'Got stuck and needs your help')
 assert.equal(why('Interrupted', []), 'Was interrupted')
 // A second look by another agent is not the work at the step.
 assert.equal(why('Failed', [run('a', {id: 'x', main: false, checkStatus: 'failed'}), run('a')]), 'Did not work out')
})

test('several attempts are one point, whatever each of them did', () => {
 const contest = {
  models,
  attempts: [
   {id: 'a-a1', status: 'Failed'},
   {id: 'a-a2', status: 'Awaiting approval'}
  ]
 }
 const runs = [run('a', {id: 'x2', main: false, contest: 'a-a2'}), run('a', {id: 'x1', main: false, contest: 'a-a1'})]
 const of = (status: string, first: Partial<NeedRun> = {}) => kinds(board({tasks: [step('a', status, {contest})], runs: [{...runs[0], ...first}, runs[1]]}))
 assert.deepEqual(of('Awaiting approval'), ['attempts'])
 assert.deepEqual(of('Failed'), ['attempts'])
 assert.deepEqual(of('Running'), [])
 assert.deepEqual(of('Failed', {dismissed: true}), [])
 assert.deepEqual(of('Stopped', {stop: 'Stopped by operator'}), [])
})

test('a pause is a point only if Nexus paused the project and something waits', () => {
 const of = (more: Partial<Board>) => kinds(board({paused: true, auto: ['a'], ...more}))
 assert.deepEqual(of({pausedBy: 'restart'}), ['paused'])
 assert.deepEqual(of({pausedBy: 'scheduler'}), ['paused'])
 assert.deepEqual(of({pausedBy: 'operator'}), [])
 assert.deepEqual(of({pausedBy: 'restart', auto: []}), [])
 assert.deepEqual(of({pausedBy: 'budget', budget: 5, used: 5}), ['elsewhere'])
})

test('what only the full view can settle comes last', () => {
 const what = (more: Partial<Board>) => needs(board(more), now).map((need: Need) => need.kind === 'elsewhere' && need.what)
 assert.deepEqual(what({budget: 10, used: 10}), ['limit'])
 assert.deepEqual(what({budget: 0, used: 10}), [])
 assert.deepEqual(what({check: ' '}), ['test'])
 assert.deepEqual(what({check: '', verification: {status: 'scanning'}}), [])
 assert.deepEqual(what({check: '', mode: 'manual'}), [])
 assert.deepEqual(what({browser: {state: 'suggested'}}), ['browser'])
 assert.deepEqual(what({browser: {state: 'on'}}), [])
 assert.deepEqual(what({cloudAlert: 'main build failed'}), ['website'])
})

test('the list shows what needs the owner, then the work, then what comes next, then what rests', () => {
 const tasks = [
  step('next', 'Planned'),
  step('again', 'Retrying', {retryAt: now + 3 * min}),
  step('stopped', 'Stopped'),
  step('works', 'Running'),
  step('old', 'Succeeded'),
  step('failed', 'Failed'),
  step('new', 'Succeeded'),
  step('note', 'Planned', {kind: 'note'})
 ]
 const runs = [
  run('works', {live: true}),
  run('stopped', {stop: 'Stopped by operator'}),
  run('failed'),
  run('new', {finished: now - min}),
  run('old', {finished: now - 60 * min})
 ]
 const b = board({tasks, runs})
 const {open, done, sentence} = overview(b, needs(b, now), now)
 assert.deepEqual(
  open.map(row => [row.id, row.look, row.time]),
  [
   ['failed', 'owner', '2 min ago'],
   ['works', 'work', 'for 12 min'],
   ['again', 'work', ''],
   ['next', 'next', ''],
   ['stopped', 'rest', '']
  ]
 )
 assert.deepEqual(
  done.map(row => [row.id, row.time]),
  [
   ['new', '1 min ago'],
   ['old', '1 hour ago']
  ]
 )
 assert.equal(sentence, 'One agent is working, and one thing needs you.')
})

test('one sentence says how things stand', () => {
 const say = (more: Partial<Board>, needed: Need[] = []) => overview(board(more), needed, now).sentence
 const works = (n: number) => ({
  tasks: Array.from({length: n}, (_, i) => step('t' + i, 'Running')),
  runs: Array.from({length: n}, (_, i) => run('t' + i, {live: true}))
 })
 const two: Need[] = [1, 2].map(n => ({kind: 'elsewhere', key: 'k' + n, about: [], what: 'limit', text: ''}))
 assert.equal(say({}), 'Nothing here yet. Say what you want to have done.')
 assert.equal(say({tasks: [step('a', 'Succeeded')]}), 'Everything is done.')
 assert.equal(say({tasks: [step('a', 'Planned')]}), 'Nothing is running right now.')
 assert.equal(say({tasks: [step('a', 'Stopped')]}), 'Nothing is running, and nothing needs you.')
 assert.equal(say(works(1)), 'One agent is working.')
 assert.equal(say(works(12)), '12 agents are working.')
 assert.equal(say(works(2), two), 'Two agents are working, and two things need you.')
 assert.equal(say({}, two), 'Two things need you.')
 assert.equal(say({paused: true}), 'Paused.')
 assert.equal(say({...works(1), paused: true}), 'Paused, but one agent is still finishing.')
 assert.equal(say({...works(2), paused: true}, two), 'Paused, but two agents are still finishing, and two things need you.')
})

test('one word for each project', () => {
 assert.deepEqual(projectWord(1, 2, false), {text: 'Needs you', look: 'owner'})
 assert.equal(projectWord(3, 0, true).text, 'Needs you, 3 things')
 assert.deepEqual(projectWord(0, 2, true), {text: '2 working', look: 'work'})
 assert.equal(projectWord(0, 0, true).text, 'Paused')
 assert.equal(projectWord(0, 0, false).text, 'Quiet')
})
