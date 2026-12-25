import test from 'node:test'
import assert from 'node:assert/strict'
import {
 attemptEntry,
 attemptRows,
 comparedViews,
 contestChange,
 contestHint,
 contestOf,
 contestPaused,
 contestText,
 discarded,
 notPicked,
 pickNote,
 startNote,
 suggestRoutes,
 usageText,
 workerOf
} from '../src/shared/contest.ts'

const models = [
 {model: 'claude-opus', effort: 'high'},
 {model: 'gpt-6.3-astra', effort: 'medium'},
 {model: 'claude-sonnet', effort: 'high'}
]
/** A step whose attempts have these states, as the screens get it. */
const step = (status: string, ...states: string[]) => ({
 id: 'login',
 status,
 contest: {models, attempts: states.map((status, i) => ({id: 'login-a' + (i + 1), status}))}
})
type Fields = {id?: string; status?: string; live?: boolean; phase?: string; checkStatus?: string; browserStatus?: string; dismissed?: boolean}
const run = (attempt: number, fields: Fields = {}) => ({
 id: 'run-' + attempt,
 task: 'login',
 contest: 'login-a' + attempt,
 status: 'Awaiting approval',
 ...fields
})

test('a step with attempts has one row per attempt, with its model and its newest run', () => {
 const runs = [run(2, {status: 'Running', live: true, phase: 'Implementing'}), run(1, {id: 'again'}), run(1), {id: 'other', task: 'other', status: 'Succeeded'}]
 const rows = attemptRows(step('Running', 'Awaiting approval', 'Running', 'Planned'), runs)
 assert.deepEqual(
  rows.map(r => [r.id, r.number, r.route, r.run?.id, r.state]),
  [
   ['login-a1', 1, models[0], 'again', {label: 'Ready', tone: 'succeeded'}],
   ['login-a2', 2, models[1], 'run-2', {label: 'Implementing', tone: 'running'}],
   ['login-a3', 3, models[2], undefined, {label: 'Waiting', tone: 'waiting'}]
  ]
 )
 assert.deepEqual(attemptRows({status: 'Planned', contest: {models}}, runs), [])
 assert.deepEqual(attemptRows({status: 'Planned'}, runs), [])
})

test('a row says how its attempt ended', () => {
 const cases: [string, Fields, string, string][] = [
  ['Needs review', {status: 'Needs review', checkStatus: 'failed'}, 'Check failed', 'failed'],
  ['Needs review', {status: 'Needs review', checkStatus: 'passed', browserStatus: 'failed'}, 'Browser tests failed', 'failed'],
  ['Needs review', {status: 'Needs review'}, 'Needs review', 'failed'],
  ['Failed', {status: 'Failed'}, 'Failed', 'failed'],
  ['Succeeded', {status: 'Succeeded'}, 'Nothing changed', 'planned'],
  ['Stopped', {status: 'Stopped'}, 'Stopped', 'attention'],
  ['Interrupted', {status: 'Interrupted'}, 'Interrupted', 'attention'],
  ['Retrying', {status: 'Interrupted'}, 'Waiting', 'waiting'],
  ['Running', {status: 'Running', live: true}, 'Working', 'running']
 ]
 for (const [status, fields, label, tone] of cases) {
  const [row] = attemptRows(step('Running', status, 'Planned'), [run(1, fields)])
  assert.deepEqual(row.state, {label, tone})
 }
})

test('an attempt can be chosen once none of them works or waits any more', () => {
 const ready = (...states: string[]) => attemptRows(step('Running', ...states), []).map(row => row.ready)
 assert.deepEqual(ready('Awaiting approval', 'Needs review', 'Awaiting approval'), [true, false, true])
 for (const busy of ['Planned', 'Running', 'Retrying']) assert.deepEqual(ready('Awaiting approval', busy), [false, false])
})

test('the row that the reviewer recommends is marked', () => {
 const t = step('Awaiting approval', 'Awaiting approval', 'Awaiting approval')
 const advised = {...t, contest: {...t.contest, recommendation: {attempt: 'login-a2', reasons: 'It covers every case.'}}}
 assert.deepEqual(
  attemptRows(advised, []).map(row => row.recommended),
  [false, true]
 )
 assert.deepEqual(
  attemptRows(t, []).map(row => row.recommended),
  [false, false]
 )
})

test('the lists and the map say how far the attempts are', () => {
 assert.equal(contestText({status: 'Running'}), '')
 assert.equal(contestText({status: 'Planned', contest: {models}}), 'Tries 3 models')
 assert.equal(contestText({status: 'Succeeded', contest: {models}}), '')
 assert.equal(contestText(step('Running', 'Awaiting approval', 'Running', 'Needs review')), '2 of 3 attempts done')
 assert.equal(contestText(step('Running', 'Planned', 'Retrying')), '0 of 2 attempts done')
 assert.equal(contestText(step('Running', 'Awaiting approval', 'Awaiting approval')), 'Comparing the attempts')
 assert.equal(contestText(step('Awaiting approval', 'Awaiting approval', 'Needs review')), 'Choose an attempt')
 assert.equal(contestText(step('Failed', 'Needs review', 'Failed')), 'No attempt can be merged')
 assert.equal(contestText(step('Stopped', 'Stopped', 'Failed')), 'The attempts were stopped')
 assert.equal(contestText(step('Interrupted', 'Interrupted', 'Failed')), 'The attempts were interrupted')
})

test('the owner reads what happens next while there is no recommendation', () => {
 const ready = step('Awaiting approval', 'Awaiting approval', 'Awaiting approval')
 assert.match(contestHint(step('Running', 'Awaiting approval', 'Running')), /When all attempts are done, a reviewer compares them/)
 assert.match(contestHint({...ready, status: 'Running'}), /or choose now/)
 assert.match(contestHint(ready), /no recommendation\. Compare the attempts yourself/)
 for (const status of ['Failed', 'Stopped', 'Interrupted']) assert.match(contestHint(step(status, 'Failed', status)), /start the step again/)
 const recommendation = {attempt: 'login-a2', reasons: 'It covers every case.'}
 assert.equal(contestHint({...ready, contest: {...ready.contest, recommendation}}), '')
})

test('attempts that wait for a paused queue say so, and how to go on', () => {
 const waiting = step('Running', 'Awaiting approval', 'Planned')
 assert.equal(contestPaused(waiting, true), true)
 assert.equal(contestText(waiting, true), 'Queue paused, 1 of 2 attempts done')
 assert.equal(contestHint(waiting, true), 'Resume the queue to let the waiting attempt start.')
 const two = step('Running', 'Interrupted', 'Retrying', 'Planned')
 assert.equal(contestText(two, true), 'Queue paused, 1 of 3 attempts done')
 assert.equal(contestHint(two, true), 'Resume the queue to let the 2 waiting attempts start.')
 // An attempt that works goes on during a pause. Without a pause the others start by themselves, and attempts that are all done wait for nothing.
 const moving: [ReturnType<typeof step>, boolean | undefined][] = [
  [step('Running', 'Running', 'Planned'), true],
  [waiting, false],
  [waiting, undefined],
  [step('Running', 'Awaiting approval', 'Awaiting approval'), true],
  [step('Awaiting approval', 'Awaiting approval', 'Failed'), true]
 ]
 for (const [shown, paused] of moving) {
  assert.equal(contestPaused(shown, paused), false)
  assert.deepEqual([contestText(shown, paused), contestHint(shown, paused)], [contestText(shown), contestHint(shown)])
 }
 assert.equal(contestPaused({status: 'Running'}, true), false)
})

test('a task form sends its models only where they can be chosen, and only when they changed', () => {
 const [one, two] = models
 const saved = [one, two]
 // On Remote, or with a Nexus that knows no attempts, the form has no say: the task keeps the models it has.
 assert.equal(contestChange(saved, [], false), undefined)
 assert.equal(contestChange([], [], false), undefined)
 // On This PC the form sends a new choice, and takes the models from a task that no longer gets any.
 assert.deepEqual(contestChange(saved, [two, one], true), [two, one])
 assert.deepEqual(contestChange([], saved, true), saved)
 assert.deepEqual(contestChange(saved, [], true), [])
 assert.equal(
  contestChange(
   saved,
   saved.map(route => ({...route})),
   true
  ),
  undefined
 )
 assert.equal(contestChange([], [], true), undefined)
})

test('the pick says honestly what follows in the project', () => {
 assert.match(pickNote('verified'), /check, review and merge/)
 assert.match(pickNote('manual'), /approves its merge/)
 assert.match(pickNote('direct'), /merged after Git checks/)
 for (const mode of ['verified', 'manual', 'direct']) assert.match(pickNote(mode), /The others are thrown away\.$/)
})

test('an attempt is set aside for good once its step is closed without it', () => {
 const open = step('Awaiting approval', 'Awaiting approval', 'Failed')
 const closed = {...open, contest: {models}}
 // While the attempts are open the owner can still continue or pick each of them.
 assert.equal(discarded([open], {...run(2), main: false}), false)
 assert.equal(discarded([closed], {...run(2), main: false}), true)
 assert.equal(discarded([closed], {...run(1), main: true}), false)
 assert.equal(discarded([closed], {task: 'login'}), false)
})
test('a run of an attempt says which one it is', () => {
 assert.equal(workerOf({role: 'Builder', profile: 'Developer', contest: 'login-a2'}), 'Attempt 2 · Developer')
 assert.equal(workerOf({role: 'Builder', profile: 'Developer'}), 'Developer')
 assert.equal(workerOf({role: 'Coordinator'}), 'Coordinator')
})

test('a run belongs to a step with attempts only while they are open', () => {
 const open = step('Running', 'Running', 'Running')
 assert.equal(contestOf([{id: 'other', status: 'Running'}, open], run(2)), open)
 assert.equal(contestOf([open], {task: 'login'}), undefined)
 assert.equal(contestOf([open], run(3)), undefined)
 assert.equal(contestOf([{...open, contest: {models}}], run(2)), undefined)
})

test('attempts that need the owner are listed once, by their step', () => {
 const listed = (t: ReturnType<typeof step>, runs: ReturnType<typeof run>[]) => runs.filter(r => attemptEntry({tasks: [t], runs}, r)).map(r => r.id)
 const runs = [run(2, {status: 'Succeeded'}), run(1), run(3, {status: 'Needs review'})]
 assert.deepEqual(listed(step('Awaiting approval', 'Awaiting approval', 'Succeeded', 'Needs review'), runs), ['run-2'])
 assert.deepEqual(listed(step('Failed', 'Failed', 'Failed', 'Needs review'), runs), ['run-2'])
 assert.deepEqual(listed(step('Running', 'Running', 'Failed', 'Needs review'), runs), [])
 assert.deepEqual(listed(step('Failed', 'Failed', 'Failed'), [run(2, {dismissed: true}), run(1)]), [])
 // Any other run follows the usual rules, except the comparison, whose failure asks nothing of the owner.
 const t = step('Awaiting approval', 'Awaiting approval')
 assert.equal(attemptEntry({tasks: [t], runs: []}, {id: 'x', task: 'login', status: 'Failed'}), undefined)
 assert.equal(attemptEntry({tasks: [], runs: []}, {id: 'x', task: 'login', status: 'Failed', comparison: true}), false)
})

test('the expected usage is said before the start', () => {
 assert.equal(usageText(2), 'Uses about 2 times the usage of one attempt.')
 assert.equal(startNote([{status: 'Planned'}, {status: 'Succeeded', contest: {models}}]), '')
 assert.equal(
  startNote([{status: 'Planned', contest: {models}}, {status: 'Planned'}]),
  '1 task is tried with 3 models. It uses about 3 times the usage of one attempt.'
 )
 assert.equal(
  startNote([
   {status: 'Planned', contest: {models}},
   {status: 'Planned', contest: {models: models.slice(1)}}
  ]),
  '2 tasks are tried with several models. Together they use about as much as 5 attempts.'
 )
})

test('the form begins with the step’s own model and one of another provider', () => {
 const offered = [
  {name: 'gpt-6.3-astra', levels: ['low', 'medium', 'high']},
  {name: 'gpt-6.3-mini', levels: ['low', 'medium']},
  {name: 'claude-sonnet', levels: ['low', 'high']},
  {name: 'claude-opus', levels: ['low', 'medium', 'high']}
 ]
 const astra = {model: 'gpt-6.3-astra', effort: 'medium'}
 assert.deepEqual(suggestRoutes(offered, [astra]), [astra, {model: 'claude-sonnet', effort: 'high'}])
 assert.deepEqual(suggestRoutes(offered, [{model: 'claude-opus', effort: 'high'}]), [
  {model: 'claude-opus', effort: 'high'},
  {model: 'gpt-6.3-astra', effort: 'high'}
 ])
 // A third one is a model that is not in the list yet.
 const two = suggestRoutes(offered, [astra])
 assert.deepEqual(suggestRoutes(offered, two), [...two, {model: 'gpt-6.3-mini', effort: 'medium'}])
 // With one model only, another effort still makes a different attempt.
 assert.deepEqual(suggestRoutes(offered.slice(0, 1), [astra]), [astra, {model: 'gpt-6.3-astra', effort: 'high'}])
 const top = {model: 'gpt-6.3-astra', effort: 'high'}
 assert.deepEqual(suggestRoutes(offered.slice(0, 1), [top]), [top, {model: 'gpt-6.3-astra', effort: 'medium'}])
 assert.deepEqual(suggestRoutes([{name: 'solo', levels: ['high']}], [{model: 'solo', effort: 'high'}]), [{model: 'solo', effort: 'high'}])
 // An exact version counts as its provider's model too, and a model without levels cannot be tried.
 const exact = {model: 'claude-opus-5-6', effort: 'high'}
 assert.deepEqual(suggestRoutes([{name: exact.model, levels: ['high']}, {name: 'unknown'}, ...offered], [exact]), [
  exact,
  {model: 'gpt-6.3-astra', effort: 'high'}
 ])
 // Without the step's own effort it is the next higher one, not the highest.
 const steep = {name: 'claude-opus', levels: ['low', 'high', 'max']}
 assert.deepEqual(suggestRoutes([steep], [astra]), [astra, {model: 'claude-opus', effort: 'high'}])
 // The step's model may no longer be offered.
 assert.deepEqual(suggestRoutes(offered, [{model: 'gone', effort: 'high'}]).at(-1), {model: 'claude-sonnet', effort: 'high'})
})

test('the attempts are compared by the same view of the pages, the one that most of them changed', () => {
 const view = (page: string, width: number, fields: object = {}) => ({page, width, scheme: 'light', after: 'after-1.jpg', changed: false, ...fields})
 const wide = (fields?: object) => view('index.html', 1280, fields)
 const narrow = (fields?: object) => view('index.html', 390, fields)
 const changed = {changed: true}
 assert.deepEqual(
  comparedViews([
   [wide(changed), narrow(changed)],
   [wide(), narrow(changed)]
  ]),
  [narrow(changed), narrow(changed)]
 )
 // Equally many changed both, so the first one counts. An attempt without this view has no picture to compare.
 assert.deepEqual(comparedViews([[wide(changed), narrow(changed)], [narrow()], []]), [wide(changed), undefined, undefined])
 // A page that moves by itself always differs, which says nothing.
 assert.deepEqual(comparedViews([[wide({changed: true, moving: true}), narrow(changed)]]), [narrow(changed)])
 assert.deepEqual(comparedViews([[wide(), narrow()], [wide()]]), [wide(), wide()])
 // A view that could not be photographed after the change shows nothing.
 const lost = {after: undefined, changed: true}
 assert.deepEqual(comparedViews([[wide(lost), narrow()], [wide()]]), [narrow(), undefined])
 assert.deepEqual(comparedViews([[wide(lost)], []]), [undefined, undefined])
 // Day and night are different views.
 const night = view('index.html', 1280, {scheme: 'dark', changed: true})
 assert.deepEqual(comparedViews([[wide()], [night]]), [undefined, night])
})

test('an attempt stands for its step only once it was picked', () => {
 assert.equal(notPicked({contest: 'login-a1', main: false}), true)
 assert.equal(notPicked({contest: 'login-a1', main: true}), false)
 assert.equal(notPicked({main: false}), false)
 assert.equal(notPicked({}), false)
})
