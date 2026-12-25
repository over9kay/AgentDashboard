import test from 'node:test'
import assert from 'node:assert/strict'
import {allowQuestion, approvalBlock, checkFacts, decisionsFor, readable, timeLeft} from '../src/features/review/remote-review.ts'

const none = {approve: false, decline: false, choose: false, retry: false, resume: false}
const waiting = {id: 'run', task: 'step', role: 'Builder', main: true, mode: 'manual', status: 'Awaiting approval'}
const tasks = [{id: 'step', status: 'Awaiting approval'}]
const offered = (run: object, others: object[] = []) => {
 const shown = {...waiting, ...run}
 return decisionsFor(shown, {tasks, runs: [shown, ...others.map(other => ({...waiting, id: 'other', ...other}))]})
}

test('a change that waits in manual mode can be approved, declined or sent back', () => {
 // An approval prepares it again by itself when the project has moved on, so there is nothing to retry.
 assert.deepEqual(offered({}), {...none, approve: true, decline: true, resume: true})
 // An automatic merge that got stuck has nobody to approve it, because no one read it.
 for (const mode of ['verified', 'direct']) assert.deepEqual(offered({mode, status: 'Needs review'}), {...none, decline: true, retry: true, resume: true})
 assert.deepEqual(offered({status: 'Needs review'}), {...none, decline: true, retry: true, resume: true})
})

test('a worker that ended without a change can only be sent back', () => {
 for (const status of ['Failed', 'Blocked', 'Interrupted', 'Stopped', 'Declined']) assert.deepEqual(offered({status}), {...none, resume: true}, status)
 assert.deepEqual(offered({role: 'Researcher', status: 'Failed'}), {...none, resume: true})
 assert.deepEqual(offered({role: 'Researcher', status: 'Needs review'}), {...none, resume: true})
})

test('nothing is offered that the PC would refuse', () => {
 for (const run of [
  {live: true},
  {merge: 'abc1234567'},
  {parentRun: 'builder'},
  {status: 'Succeeded'},
  {status: 'Running'},
  {main: false},
  {task: 'archived'},
  {task: ''}
 ])
  assert.deepEqual(offered(run), none, JSON.stringify(run))
 for (const role of ['Coordinator', 'Verification']) assert.deepEqual(offered({role, status: 'Failed'}), none, role)
 assert.deepEqual(offered({}, [{live: true, main: false}]), none, 'someone still works on this step')
 // The board lists the newest run first.
 const [older, newer] = [waiting, {...waiting, id: 'newer', status: 'Failed'}]
 assert.deepEqual(decisionsFor(older, {tasks, runs: [newer, older]}), none, 'a newer run of the same step replaced it')
 assert.deepEqual(decisionsFor(older, {tasks, runs: [{...newer, task: 'elsewhere'}, older]}), offered({}))
})

test('one of several attempts is chosen instead of approved', () => {
 // The attempts of one step, of which the first is asked about. The board lists the newest run first.
 const attempt = (run: object, other = 'Failed', newer: object[] = []) => {
  const shown = {...waiting, main: false, contest: 'step-a1', ...run}
  const rival = {...waiting, id: 'rival', main: false, contest: 'step-a2', status: other, live: other === 'Running'}
  const attempts = [shown, rival].map(({contest: id, status}) => ({id, status}))
  const step = {id: 'step', status: 'Awaiting approval', contest: {models: [], attempts}}
  return decisionsFor(shown, {tasks: [step], runs: [...newer.map(later => ({...shown, id: 'later', ...later})), rival, shown]})
 }
 assert.deepEqual(attempt({}), {...none, choose: true, resume: true})
 assert.deepEqual(attempt({}, 'Awaiting approval'), {...none, choose: true, resume: true})
 // The others may still turn out better. A worker can be sent back whatever they do.
 assert.deepEqual(attempt({}, 'Running'), {...none, resume: true})
 assert.deepEqual(attempt({status: 'Needs review'}), {...none, retry: true, resume: true})
 assert.deepEqual(attempt({status: 'Failed'}, 'Awaiting approval'), {...none, resume: true})
 assert.deepEqual(attempt({status: 'Running', live: true}), none)
 assert.deepEqual(attempt({}, 'Failed', [{status: 'Failed'}]), none, 'the same attempt was started again')
 // Once one of them was picked, it is the work of the step and the others are thrown away.
 const picked = {...waiting, contest: 'step-a1', status: 'Needs review'}
 const thrown = {...waiting, id: 'thrown', contest: 'step-a2', main: false, status: 'Declined'}
 const closed = {tasks: [{id: 'step', status: 'Needs review', contest: {models: []}}], runs: [thrown, picked]}
 assert.deepEqual([decisionsFor(picked, closed), decisionsFor(thrown, closed)], [{...none, decline: true, retry: true, resume: true}, none])
})

test('an approval is blocked with the reason, unless the whole change was shown', () => {
 const whole = {patch: 'diff --git a/a.txt b/a.txt\n', truncated: false, hidden: [], unreadable: []}
 assert.equal(approvalBlock(whole), '')
 assert.match(approvalBlock({...whole, truncated: true}), /cannot show it here completely/)
 assert.match(approvalBlock({...whole, hidden: ['.env']}), /look private: \.env\./)
 assert.match(approvalBlock({...whole, hidden: ['.env', 'a.pem', 'b.pem']}), /: \.env, a\.pem, b\.pem\./)
 assert.match(approvalBlock({...whole, hidden: ['.env', 'a.pem', 'b.pem', 'c.pem']}), /: \.env, a\.pem, b\.pem and others\./)
 assert.match(approvalBlock({...whole, patch: ''}), /no file changes/)
 // Private files explain more than the cut that comes with them.
 assert.match(approvalBlock({...whole, patch: '', truncated: true, hidden: ['.env'], unreadable: ['logo.png']}), /look private/)
 // Pictures, sounds and other files without a text.
 assert.match(approvalBlock({...whole, unreadable: ['logo.png']}), /not text.*: logo\.png\./)
 assert.match(approvalBlock({...whole, truncated: true, unreadable: ['a.png', 'b.png', 'c.png', 'd.png']}), /not text.*: a\.png, b\.png, c\.png and others\./)
})

test('the question before a yes repeats what is allowed, because the cards can move under a finger', () => {
 const asked = {patch: false, action: 'npm install howler\nnpm test', folder: 'C:\\Games\\Northstar'}
 assert.equal(allowQuestion(asked), 'Let the worker run this command once?\n\nnpm install howler\nnpm test\n\nFolder: C:\\Games\\Northstar')
 assert.equal(allowQuestion({...asked, patch: true, action: '[]', folder: ''}), 'Let the worker make these file changes once?\n\n[]')
 // A small window shows only so much. What is missing is counted, so a long command cannot pass for a short one.
 const long = allowQuestion({...asked, action: 'x'.repeat(301) + '\n; npm publish', folder: ''})
 assert.equal(long, 'Let the worker run this command once?\n\n' + 'x'.repeat(300) + ' … and 15 more characters')
 assert(!allowQuestion({...asked, action: 'x'.repeat(300)}).includes('…'))
})

test('the time left reads like a clock', () => {
 const at = 1_798_156_800_000
 const cases: [number, string][] = [
  [30 * 60_000, '30:00 left'],
  [29 * 60_000 + 41_000, '29:41 left'],
  [9_000, '0:09 left'],
  [1, '0:01 left'],
  [2 * 3_600_000 - 19_000, '1:59:41 left'],
  [3_600_000, '1:00:00 left'],
  [0, 'Time is up'],
  [-5_000, 'Time is up']
 ]
 for (const [ms, text] of cases) assert.equal(timeLeft(at + ms, at), text)
 // A request without an end has no clock.
 assert.equal(timeLeft(0, at), '')
})

const rows = (...lines: string[]) =>
 lines.map(text => ({kind: text.startsWith('+') ? 'plus' : text.startsWith('-') ? 'minus' : text.startsWith('\\') ? 'meta' : 'context', text}))

test('characters that hide or turn text around are written out in a change', () => {
 const show = readable([])
 assert.equal(show('+const admin = false'), '+const admin = false')
 assert.equal(show('+\tif (a\u202e) // \u2066check'), '+\tif (a\\u202e) // \\u2066check')
 assert.equal(show('+pass\u200bword\u00a0x\u0007'), '+pass\\u200bword\\u00a0x\\u0007')
 // A whole emoji needs its invisible parts. The same parts elsewhere are written out.
 assert.equal(show('+done ✅ ⚠️ 👩‍💻 x\ufe0f a\u200db'), '+done ✅ ⚠️ 👩‍💻 x\\ufe0f a\\u200db')
 assert.equal(show('+äöü ß 漢字 é'), '+äöü ß 漢字 é')
})

test('Windows line ends stay out of sight unless a change mixes them', () => {
 const windows = rows(' a\r', '-b\r', '+c\r')
 assert.deepEqual(
  windows.map(row => readable(windows)(row.text)),
  [' a', '-b', '+c']
 )
 const changed = rows(' a', '-b', '+b\r')
 assert.deepEqual(
  changed.map(row => readable(changed)(row.text)),
  [' a', '-b', '+b\\u000d']
 )
 // The last line of a file may have no end at all.
 const last = [...rows(' a\r', '-b\r', '+c'), {kind: 'meta', text: '\\ No newline at end of file'}]
 assert.equal(readable(last)(' a\r'), ' a')
 assert.equal(readable(last)('+c'), '+c')
 // Only the end of a line is hidden, never a return inside it.
 assert.equal(readable(windows)('+x\ry\r'), '+x\\u000dy')
})

test('the report names every check that ran, and only the last try of each one the worker ran itself', () => {
 const run = {mode: 'verified', checkStatus: '', browserStatus: '', reviewStatus: '', selfChecks: []}
 assert.deepEqual(checkFacts(run), [])
 assert.deepEqual(checkFacts({...run, checkStatus: 'passed', browserStatus: 'passed', reviewStatus: 'running'}), [
  {text: 'Project check passed', ok: true},
  {text: 'Browser tests passed', ok: true},
  {text: 'Independent review is running', ok: null}
 ])
 assert.deepEqual(checkFacts({...run, reviewStatus: 'timeout'}), [{text: 'Independent review took too long', ok: false}])
 assert.deepEqual(checkFacts({...run, checkStatus: 'failed', browserStatus: 'skipped'}), [{text: 'Project check failed', ok: false}])
 const selfChecks = [
  {name: 'lint', ok: false, seconds: 9, at: 1},
  {name: 'test', ok: true, seconds: 75, at: 2},
  {name: 'lint', ok: true, seconds: 12, at: 3}
 ]
 assert.deepEqual(checkFacts({...run, selfChecks}), [
  {text: 'The worker ran test, passed in 1 min 15 s', ok: true},
  {text: 'The worker ran lint, passed in 12 s', ok: true}
 ])
})
