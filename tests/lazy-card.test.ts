import test from 'node:test'
import assert from 'node:assert/strict'
import {STUCK, TRY_AGAIN, type Need} from '../src/shared/needs.ts'
import {chatOrder, parseOrder} from '../src/shared/chat-request.ts'
import {finishedText, pausedText, stuckNote, stuckTitle} from '../src/features/lazy/card-text.ts'
import {type Here, tryAgain} from '../src/features/lazy/again.ts'
import {placeOf} from '../src/features/lazy/turn.ts'

const stuck = (key: string): Need => ({kind: 'stuck', key, about: ['t'], task: 't', title: 'T', run: 'r', why: 'Blocked'})

test('the card never says that a finished change passed its test, because the test runs after the yes', () => {
 const tested = finishedText({title: 'New page'}, true)
 const untested = finishedText({title: 'New page'}, false)
 assert.equal(tested.title, '“New page” is finished')
 assert.match(tested.note, /tests it after you press Add it, and adds it only if the test passes/)
 assert.match(untested.note, /has no test, so Nexus adds it just as it is/)
 assert.deepEqual([tested.add, tested.drop], ['Add it', 'Throw it away'])
})

test('taking a change out again is asked for in its own words', () => {
 const undo = finishedText({title: 'Undo “New page”', undoes: 'New page'}, true)
 assert.equal(undo.title, 'Undoing “New page” is ready')
 assert.match(undo.note, /takes it out of the project again.*only if the test passes/)
 assert.doesNotMatch(finishedText({title: 'x', undoes: 'New page'}, false).note, /test/)
 assert.deepEqual([undo.add, undo.drop], ['Undo it', 'Keep it as it is'])
})

test('a problem reads as one sentence about the task', () => {
 assert.equal(stuckTitle('New page', 'Stopped by its time limit'), '“New page”: Stopped by its time limit')
 assert.equal(stuckTitle('New page', 'The test failed'), '“New page”: The test failed')
 assert.equal(stuckTitle('New page', 'Needs a decision'), '“New page” needs a decision')
 assert.match(stuckNote('provider'), /passes by itself/)
 assert.match(stuckNote('permission'), /another way/)
 assert.match(stuckNote(undefined), /what went wrong/)
})

test('a paused project says how much waits', () => {
 assert.equal(pausedText(1).note, 'One task waits to go on.')
 assert.equal(pausedText(3).note, 'Three tasks wait to go on.')
})

test('the card keeps its point until that one is over, and then begins at the front', () => {
 const needs = [stuck('new'), stuck('shown'), stuck('last')]
 assert.equal(placeOf(needs, 'shown'), 1, 'something more urgent does not push it away')
 assert.equal(placeOf(needs, 'gone'), 0)
 assert.equal(placeOf([], 'gone'), 0)
})

test('a new try goes on where the work stopped, or begins from the start when its folder is gone', () => {
 const pc: Here = {website: false, review: false, canRun: false}
 const task = {id: 't', status: 'Failed', profile: 'Builder'}
 const goOn = {op: 'resume', data: {id: 'r', text: TRY_AGAIN}}
 const begin = {op: 'deploy', data: {id: 't', profile: 'Builder'}}
 assert.deepEqual(tryAgain(task, {id: 'r'}, pc), goOn)
 assert.deepEqual(tryAgain(task, undefined, pc), begin)
 assert.deepEqual(tryAgain(task, {id: 'r', cleaned: true}, pc), begin)
 assert.deepEqual(tryAgain(task, {id: 'r', merge: 'abc'}, pc), begin)
 for (const status of STUCK) assert.ok(tryAgain({...task, status}, {id: 'r'}, pc), status)
 for (const status of ['Running', 'Succeeded', 'Awaiting approval', 'Planned']) assert.equal(tryAgain({...task, status}, {id: 'r'}, pc), undefined, status)
 assert.equal(tryAgain({...task, contest: {attempts: []}}, {id: 'r'}, pc), undefined, 'several models have a page of their own')
 assert.equal(tryAgain(undefined, undefined, pc), undefined)
})

test('the website offers a new try only where the PC would accept it', () => {
 const task = {id: 't', status: 'Failed'}
 const may = (here: Omit<Here, 'website'>, run?: {id: string; mode?: string}) => !!tryAgain(task, run, {website: true, ...here})
 const manual = {id: 'r', mode: 'manual'}
 const verified = {id: 'r', mode: 'verified'}
 assert.equal(may({review: true, canRun: false}, manual), true)
 assert.equal(may({review: false, canRun: true}, manual), false)
 assert.equal(may({review: true, canRun: false}, verified), false)
 assert.equal(may({review: true, canRun: true}, verified), true)
 assert.equal(may({review: true, canRun: false}), false)
 assert.equal(may({review: false, canRun: true}), true)
})

const waiting = '0f8fad5b-d9cb-469f-a165-70867728950e'
test('orders about a message or a request are read exactly as they are written, and nothing else is one', () => {
 for (const order of [
  {do: 'send', id: waiting},
  {do: 'delete', id: waiting},
  {do: 'explain', run: 'r-1', request: 'q_2'}
 ] as const)
  assert.deepEqual(parseOrder(chatOrder(order)), order)
 for (const text of [
  '/explain',
  '/explain r-1',
  '/explain r-1 q 2',
  '/explain r-1 q_2 now',
  'please /explain r-1 q_2',
  '/send',
  '/send w-1',

  '/remove w-1',
  'explain it to me'
 ])
  assert.equal(parseOrder(text), null, text)
})
