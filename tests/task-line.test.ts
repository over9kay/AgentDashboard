import test from 'node:test'
import assert from 'node:assert/strict'
import {PHASES} from '../src/shared/delivery.ts'
import {span, taskLine, type LineBoard, type LineRun, type LineTask} from '../src/shared/task-line.ts'

const now = 1_000_000_000_000
const step = (id: string, status: string, more: Partial<LineTask> = {}): LineTask => ({id, title: 'Task ' + id, status, depends: [], ...more})
const run = (task: string, more: Partial<LineRun> = {}): LineRun => ({task, main: true, live: true, time: now - 12 * 60000, ...more})
const board = (tasks: LineTask[], runs: LineRun[] = [], more: Partial<LineBoard> = {}): LineBoard => ({tasks, runs, auto: [], ...more})
const text = (b: LineBoard) => taskLine(b.tasks[0], b, now).text

test('a task that has not started says what it waits for', () => {
 assert.equal(text(board([step('a', 'Planned')])), 'Not started yet')
 assert.equal(text(board([step('a', 'Planned')], [], {auto: ['a']})), 'Starts as soon as an agent is free')
 assert.equal(text(board([step('a', 'Planned')], [], {auto: ['a'], paused: true})), 'Waits until you resume the queue')
 const waiting = (...depends: string[]) => [
  step('a', 'Planned', {depends}),
  step('b', 'Running'),
  step('c', 'Planned'),
  step('d', 'Failed'),
  step('e', 'Succeeded')
 ]
 assert.equal(text(board(waiting('b'), [], {auto: ['a']})), 'Waiting for Task b')
 assert.equal(text(board(waiting('b', 'c'))), 'Waiting for Task b and 1 more')
 assert.equal(text(board(waiting('b', 'c', 'd'))), 'Waiting for Task b and 2 more')
 assert.equal(text(board(waiting('e'))), 'Not started yet')
})

test('a running task says in plain words what happens right now', () => {
 const at = (phase: string, more: Partial<LineRun> = {}) => text(board([step('a', 'Running')], [run('a', {phase, ...more})]))
 assert.equal(at('Creating worktree'), 'Getting ready')
 assert.equal(at('Installing npm dependencies'), 'Getting ready')
 assert.equal(at('Implementing'), 'Working on it')
 assert.equal(at('Implementing', {fileStats: [{path: 'x'}]}), 'Working on it, 1 file changed so far')
 assert.equal(at('Implementing', {workingFiles: ['x', 'y']}), 'Working on it, 2 files changed so far')
 assert.equal(at('Inspecting'), 'Reading the project')
 assert.equal(at('Running configured check abc'), 'Being tested')
 assert.equal(at(PHASES.browserTests), 'Being tested')
 assert.equal(at(PHASES.pictures), 'Taking pictures of the pages')
 assert.equal(at('Independent review'), 'A second agent checks the work')
 assert.equal(at(PHASES.reviewSlot), 'Waiting for a second agent to check the work')
 assert.equal(at(PHASES.queued), 'Done. Waiting for its turn to be added')
 assert.equal(at(PHASES.publishing), 'Being added to the project')
 assert.equal(at('Something new'), 'Working on it')
 assert.equal(text(board([step('a', 'Running')])), 'Working on it')
})

test('every known phase has words of its own', () => {
 for (const phase of Object.values(PHASES)) assert.notEqual(text(board([step('a', 'Running')], [run('a', {phase})])), 'Working on it', phase)
})

test('a question of the worker comes before everything else', () => {
 const ask = (more: Partial<LineRun>) => taskLine(step('a', 'Running'), board([step('a', 'Running')], [run('a', {phase: 'Implementing', ...more})]), now)
 assert.deepEqual(ask({approvals: [{}]}), {text: 'Asks for your permission', tone: 'owner', time: '12 min'})
 // Remote gets the number only.
 assert.equal(ask({approvals: [], approvalCount: 2}).text, 'Asks for your permission')
 // A reviewer can ask as well.
 const b = board([step('a', 'Running')], [run('a', {phase: 'Independent review'}), run('a', {main: false, approvals: [{}]})])
 assert.equal(text(b), 'Asks for your permission')
})

test('a task that needs the owner says why', () => {
 const why = (status: string, more: Partial<LineRun> = {}) => text(board([step('a', status)], [run('a', {live: false, finished: now - 7200000, ...more})]))
 assert.equal(why('Awaiting approval'), 'Ready. Waiting for your okay')
 assert.equal(why('Needs review', {checkStatus: 'failed'}), 'Did not pass its test')
 assert.equal(why('Needs review', {checkStatus: 'passed', reviewStatus: 'failed'}), 'The second agent found a problem')
 assert.equal(why('Needs review', {reviewStatus: 'timeout'}), 'The check by a second agent did not finish')
 assert.equal(why('Needs review'), 'Needs a look from you')
 assert.equal(why('Blocked'), 'Got stuck and needs your help')
 assert.equal(why('Blocked', {failure: {kind: 'provider'}}), 'Stopped by a problem with the AI service')
 assert.equal(why('Failed', {failure: {kind: 'stall'}}), 'Stopped, because nothing happened for a while')
 assert.equal(why('Failed', {failure: {kind: 'permission'}}), 'Stopped, because something was not allowed')
 assert.equal(why('Failed', {failure: {kind: 'unknown'}}), 'Did not work out')
 assert.equal(why('Stopped'), 'Was stopped')
 assert.equal(why('Interrupted', {failure: {kind: 'interrupted'}}), 'Was interrupted')
})

test('a second try and the attempts of several models', () => {
 const b = board([step('a', 'Retrying', {retryAt: now + 5 * 60000})])
 assert.equal(text(b), 'Tries again in 5 min')
 assert.equal(text(board([step('a', 'Retrying', {retryAt: now - 1000})])), 'Tries again in a moment')
 assert.equal(text(board([step('a', 'Retrying')])), 'Tries again in a moment')
 const contest = {
  models: [
   {model: 'x', effort: 'low'},
   {model: 'y', effort: 'low'}
  ],
  attempts: [
   {id: 'a-a1', status: 'Succeeded'},
   {id: 'a-a2', status: 'Running'}
  ]
 }
 assert.equal(text(board([step('a', 'Running', {contest})])), '1 of 2 attempts done')
 assert.equal(text(board([step('a', 'Awaiting approval', {contest})])), 'Choose an attempt')
 // Before they start, what the task waits for is still worth knowing.
 const planned = {models: contest.models}
 assert.equal(text(board([step('a', 'Planned', {contest: planned})])), 'Tries 2 models')
 assert.equal(text(board([step('a', 'Planned', {contest: planned, depends: ['b']}), step('b', 'Running')])), 'Waiting for Task b')
})

test('finished work only says when, and notes say what they are', () => {
 const done = board([step('a', 'Succeeded')], [run('a', {live: false, finished: now - 2 * 3600000})])
 assert.deepEqual(taskLine(done.tasks[0], done, now), {text: 'Done', tone: 'done', time: '2 hours ago'})
 assert.deepEqual(taskLine(step('a', 'Succeeded'), board([]), now), {text: 'Done', tone: 'done', time: ''})
 assert.equal(text(board([step('n', 'Planned', {kind: 'note'})])), 'Note')
 assert.equal(text(board([step('n', 'Planned', {kind: 'milestone'})])), 'Milestone')
})

test('an attempt that was not picked never speaks for its task', () => {
 const b = board([step('a', 'Running')], [run('a', {main: false, contest: 'a-a1', phase: 'Independent review'})])
 assert.equal(text(b), 'Working on it')
})

test('lengths of time are short', () => {
 assert.equal(span(-5), 'just now')
 assert.equal(span(30_000), 'just now')
 assert.equal(span(60_000), '1 min')
 assert.equal(span(59 * 60_000), '59 min')
 assert.equal(span(3600_000), '1 hour')
 assert.equal(span(47 * 3600_000), '47 hours')
 assert.equal(span(48 * 3600_000), '2 days')
})
