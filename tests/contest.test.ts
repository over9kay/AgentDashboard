import test from 'node:test'
import assert from 'node:assert/strict'
import {attemptTasks, beginContest, changeSize, closeContest, comparePrompt, contestStatus, foldAttempts, parsePick} from '../engine/coordinator/contest.ts'
import {makeTask} from '../engine/coordinator/core.ts'
import {attemptNumber, parseRoutes, readContest} from '../src/shared/contest.ts'

const fable = {model: 'claude-fable-5-2', effort: 'high'}
const astra = {model: 'gpt-6.3-astra', effort: 'medium'}
const parent = (fields: object = {}) => ({
 ...makeTask('Fix the login'),
 id: 'login',
 detail: 'The button does nothing',
 criteria: 'It signs in',
 scope: 'src/login',
 depends: ['setup'],
 profile: 'Frontend',
 priority: 3,
 parent: 'group',
 sessionId: 'talk',
 contest: {models: [fable, astra]},
 ...fields
})

test('two or three different routes are read and copied', () => {
 const input = [{...fable}, {...astra}]
 const parsed = parseRoutes(input)
 assert.deepEqual(parsed, {ok: true, models: [fable, astra]})
 assert(parsed.ok && parsed.models[0] !== input[0])
 assert.equal(parseRoutes([fable, astra, {...fable, effort: 'low'}]).ok, true)
 assert.deepEqual(parseRoutes([]), {ok: true, models: []})
})
test('any other list of routes is refused with a reason', () => {
 const four = ['low', 'medium', 'high', 'max'].map(effort => ({...fable, effort}))
 const cases: [unknown, RegExp][] = [
  [undefined, /two or three/],
  [{0: fable, 1: astra, length: 2}, /two or three/],
  [[fable], /two or three/],
  [four, /two or three/],
  [[fable, null], /model and effort/],
  [[fable, {model: 'gpt-6.3-astra'}], /model and effort/],
  [[fable, {...astra, effort: 3}], /model and effort/],
  [[fable, {...astra, note: 'x'}], /model and effort/],
  [[fable, {...fable}], /different/]
 ]
 for (const [input, reason] of cases) {
  const parsed = parseRoutes(input)
  assert(!parsed.ok, JSON.stringify(input))
  assert.match(parsed.reason, reason)
 }
})

test('attemptTasks yields one task per route with its model and no retries', () => {
 const t = parent({attempts: 4, retryAt: 99, verificationSetup: 'test_x.py', status: 'Running'})
 const steps = attemptTasks(t, t.contest.models)
 assert.deepEqual(
  steps.map(s => [s.id, s.kind, s.parent, s.model, s.effort, s.status, s.attempts]),
  [
   ['login-a1', 'attempt', 'login', fable.model, 'high', 'Planned', 0],
   ['login-a2', 'attempt', 'login', astra.model, 'medium', 'Planned', 0]
  ]
 )
 for (const s of steps) {
  const {title, detail, criteria, scope, profile, priority, depends, sessionId, verificationSetup} = s
  assert.deepEqual(
   {title, detail, criteria, scope, profile, priority, depends, sessionId, verificationSetup},
   {
    title: t.title,
    detail: t.detail,
    criteria: t.criteria,
    scope: t.scope,
    profile: 'Frontend',
    priority: 3,
    depends: ['setup'],
    sessionId: 'talk',
    verificationSetup: 'test_x.py'
   }
  )
  assert.equal('retryAt' in s || 'contest' in s, false)
  assert.notEqual(s.depends, t.depends)
 }
 assert.deepEqual(
  steps.map(s => attemptNumber(s.id)),
  [1, 2]
 )
})

test('the status of a step follows its attempts', () => {
 const cases: [string[], string][] = [
  [['Planned', 'Planned'], 'Running'],
  [['Running', 'Awaiting approval'], 'Running'],
  [['Retrying', 'Failed'], 'Running'],
  [['Planned', 'Awaiting approval', 'Failed'], 'Running'],
  [['Awaiting approval', 'Awaiting approval'], 'Awaiting approval'],
  [['Failed', 'Awaiting approval', 'Interrupted'], 'Awaiting approval'],
  [['Stopped', 'Awaiting approval'], 'Awaiting approval'],
  [['Failed', 'Needs review'], 'Failed'],
  [['Blocked', 'Succeeded'], 'Failed'],
  [['Succeeded', 'Succeeded'], 'Succeeded'],
  [['Failed', 'Interrupted', 'Stopped'], 'Interrupted'],
  [['Failed', 'Stopped'], 'Stopped'],
  [[], 'Failed']
 ]
 for (const [statuses, expected] of cases) assert.equal(contestStatus(statuses), expected, statuses.join(', '))
})

test('a contest begins with waiting attempts right behind its step', () => {
 const t = parent()
 const b = {tasks: [t, makeTask('Later')], runs: [], auto: ['login', 'other']}
 Object.assign(t.contest, {attempts: ['old'], recommendation: {attempt: 'old', reasons: 'x'}, compared: true})
 const steps = beginContest(b, t)
 assert.deepEqual(
  b.tasks.map(a => a.id),
  ['login', 'login-a1', 'login-a2', b.tasks[3].id]
 )
 assert.equal(b.tasks[3].title, 'Later')
 assert.deepEqual(b.auto, ['other', 'login-a1', 'login-a2'])
 assert.equal(t.status, 'Running')
 assert.deepEqual(t.contest, {models: [fable, astra], attempts: ['login-a1', 'login-a2']})
 assert.deepEqual(
  steps.map(s => s.id),
  ['login-a1', 'login-a2']
 )
})

test('a closed contest leaves one main run and the others as declined side runs', () => {
 const t = parent()
 const other = {id: 'r0', task: 'other', main: true, status: 'Awaiting approval'}
 const b = {tasks: [t], runs: [other] as {id: string; task: string; main?: boolean; status?: string}[], auto: ['login']}
 const [one, two] = beginContest(b, t)
 const picked = {id: 'r2', task: two.id, main: true, status: 'Awaiting approval'}
 const parked = {id: 'r1', task: one.id, main: true, status: 'Awaiting approval'}
 b.runs.unshift(picked, parked)
 const left = closeContest(b, t.id, [one.id, two.id], picked)
 assert.deepEqual(left, [parked])
 assert.deepEqual(picked, {id: 'r2', task: 'login', main: true, status: 'Awaiting approval', contest: 'login-a2'})
 assert.deepEqual(parked, {id: 'r1', task: 'login', main: false, status: 'Declined', phase: 'Declined', dismissed: true, contest: 'login-a1'})
 assert.deepEqual(other, {id: 'r0', task: 'other', main: true, status: 'Awaiting approval'})
 assert.deepEqual(
  b.tasks.map(a => a.id),
  ['login']
 )
 assert.deepEqual(b.auto, [])
 assert.deepEqual(t.contest, {models: [fable, astra]})
})
test('a failed attempt keeps its own end when the contest closes', () => {
 const t = parent()
 const b = {tasks: [t], runs: [] as {id: string; task: string; main?: boolean; status?: string}[], auto: []}
 const [one, two] = beginContest(b, t)
 const failed = {id: 'r1', task: one.id, main: true, status: 'Failed', phase: 'Failed'}
 b.runs.unshift(failed)
 assert.deepEqual(closeContest(b, t.id, [one.id, two.id]), [failed])
 assert.deepEqual(failed, {id: 'r1', task: 'login', main: false, status: 'Failed', phase: 'Failed', dismissed: true, contest: 'login-a1'})
})

test('the attempts of another try get ids of their own, so no earlier run is taken for one of them', () => {
 const t = parent({id: '0f3e1c2d-a1b2-4c3d-a4e5-123456789012'})
 const b = {tasks: [t], runs: [] as {id: string; task: string; main?: boolean; status?: string}[], auto: []}
 const ids = () => beginContest(b, t).map(step => step.id)
 const again = (used: string[]) => {
  b.runs.unshift(...used.map(task => ({id: 'r', task, main: true, status: 'Failed'})))
  closeContest(b, t.id, used)
  return ids()
 }
 const first = ids()
 const second = again(first)
 const third = again(second)
 assert.deepEqual(
  [first, second, third],
  [
   [t.id + '-a1', t.id + '-a2'],
   [t.id + '-2-a1', t.id + '-2-a2'],
   [t.id + '-3-a1', t.id + '-3-a2']
  ]
 )
 for (const round of [first, second, third]) assert.deepEqual(round.map(attemptNumber), [1, 2])
 // The tries of another step do not count.
 const other = parent({id: 'other'})
 b.tasks.push(other)
 assert.equal(beginContest(b, other)[0].id, 'other-a1')
})

const candidate = (attempt: string, patch: string) => ({attempt, check: 'passed', files: 2, added: 10, removed: 3, patch})
test('the comparison names the attempts by number and never by model', () => {
 const prompt = comparePrompt(parent(), [candidate('login-a1', 'PATCH ONE'), candidate('login-a3', 'PATCH THREE')])
 for (const part of ['Fix the login', 'The button does nothing', 'It signs in', 'Attempt 1', 'Attempt 3', 'PATCH ONE', 'PATCH THREE', '10', 'passed'])
  assert(prompt.includes(part), part)
 assert(!/claude|gpt|login-a\d/.test(prompt), prompt)
 // A change that only removes lines says so, and one that Git could not count says nothing about lines.
 const sized = (fields: object) => comparePrompt(parent(), [{...candidate('login-a1', ''), ...fields}])
 assert.match(sized({added: 0, removed: 4}), /files: 2 · lines added: 0 · lines removed: 4\n/)
 assert.match(sized({added: undefined, removed: undefined}), /files: 2\n/)
})
test('a long patch is cut in the comparison and says so', () => {
 const prompt = comparePrompt(parent(), [candidate('login-a1', 'x'.repeat(60000)), candidate('login-a2', 'y'.repeat(60001))])
 assert.equal(prompt.match(/x{100,}/)?.[0].length, 60000)
 assert.equal(prompt.match(/y{100,}/)?.[0].length, 60000)
 assert.equal(prompt.match(/was cut/g)?.length, 1)
})

test('parsePick reads the recommended attempt and its reasons', () => {
 const ids = ['login-a1', 'login-a3']
 assert.deepEqual(parsePick('{"pick": 3, "reasons": " Smallest change. "}', ids), {attempt: 'login-a3', reasons: 'Smallest change.'})
 assert.deepEqual(parsePick('```json\n{"pick": "1", "reasons": "Safe.", "confidence": 1}\n```', ids), {attempt: 'login-a1', reasons: 'Safe.'})
 assert.deepEqual(parsePick('My answer: {"pick": 1, "reasons": "Uses {braces}."}', ids), {attempt: 'login-a1', reasons: 'Uses {braces}.'})
 assert.equal(parsePick(JSON.stringify({pick: 1, reasons: 'r'.repeat(1300)}), ids)?.reasons.length, 1200)
})
test('parsePick refuses an unknown attempt and everything that is no answer', () => {
 const ids = ['login-a1', 'login-a3']
 const bad = ['', 'Attempt 1', 'null', '[]', '"1"', '{', '{"pick": 2, "reasons": "x"}', '{"pick": "login-a1", "reasons": "x"}', '{"pick": 1}']
 for (const reply of [...bad, '{"pick": 1, "reasons": "  "}', '{"pick": 1, "reasons": 5}', '{"pick": [1], "reasons": "x"}', '{"reasons": "x"}'])
  assert.equal(parsePick(reply, ids), null, reply)
})

test('outside the engine an attempt is a run of its step', () => {
 const t = parent()
 const other = makeTask('Other')
 const b: any = {name: 'x', tasks: [t, other], runs: [{id: 'r0', task: other.id, main: true}, {id: 'chat'}], auto: ['login', other.id]}
 assert.equal(foldAttempts(b), b)
 const [one, two] = beginContest(b, t)
 one.status = 'Running'
 b.runs.unshift({id: 'r1', task: one.id, main: true, live: true})
 const before = structuredClone(b)
 const shown = foldAttempts(b)
 assert.deepEqual(shown.tasks, [
  {
   ...t,
   contest: {
    models: [fable, astra],
    attempts: [
     {id: one.id, status: 'Running'},
     {id: two.id, status: 'Planned'}
    ]
   }
  },
  other
 ])
 assert.deepEqual(shown.runs, [{id: 'r1', task: 'login', main: false, live: true, contest: one.id, size: {files: 0}}, b.runs[1], b.runs[2]])
 // The second attempt still waits in the queue, so its step does.
 assert.deepEqual([b.auto, shown.auto, shown.name], [[other.id, one.id, two.id], [other.id, 'login'], 'x'])
 assert.deepEqual(b, before)
 // An attempt that is gone can no longer be waited for.
 b.tasks = b.tasks.filter((a: {id: string}) => a.id !== two.id)
 assert.deepEqual((foldAttempts(b).tasks[0] as any).contest.attempts[1], {id: two.id, status: 'Failed'})
})

test('a step is in the queue for everyone else as long as one of its attempts waits there', () => {
 const t = parent()
 const other = makeTask('Other')
 const b: any = {tasks: [t, other], runs: [], auto: ['login', other.id]}
 const [one, two] = beginContest(b, t)
 const queue = (...ids: string[]) => foldAttempts({...b, auto: ids}).auto
 // It is named once, at the place of its first attempt, however many of them wait.
 assert.deepEqual(queue(one.id, other.id, two.id), ['login', other.id])
 assert.deepEqual(queue(other.id, two.id), [other.id, 'login'])
 assert.deepEqual(queue(other.id), [other.id])
 two.status = 'Retrying'
 assert.deepEqual(queue(two.id), ['login'])
 // An attempt that has started or ended waits for nothing, whatever the queue still holds of it.
 for (const status of ['Running', 'Awaiting approval', 'Failed', 'Interrupted']) {
  two.status = status
  assert.deepEqual(queue(other.id, two.id), [other.id], status)
 }
 // An attempt without a step stands for nothing.
 one.parent = ''
 assert.deepEqual(queue(one.id, other.id), [other.id])
})

test('the size of a change counts its files, and its lines when Git could count them', () => {
 const lines = (path: string, added: number | null, removed: number | null) => ({path, added, removed})
 assert.deepEqual(changeSize({}), {files: 0})
 assert.deepEqual(changeSize({files: 'a.ts'}), {files: 1})
 assert.deepEqual(changeSize({files: 'a.ts\nb.png\n', fileStats: [lines('a.ts', 3, 1), lines('b.png', null, null)]}), {files: 2, added: 3, removed: 1})
 // Work in progress has no final list yet.
 assert.deepEqual(changeSize({fileStats: [lines('a.ts', 2, 0)]}), {files: 1, added: 2, removed: 0})
})

test('a saved contest is read as it was written, without what is damaged', () => {
 const models = [fable, astra]
 const open = {models, attempts: ['login-a1', 'login-a2'], compared: true, recommendation: {attempt: 'login-a2', reasons: 'It is complete.'}}
 for (const saved of [{models}, {models, attempts: ['login-a1', 'login-a2']}, open]) assert.deepEqual(readContest(saved), saved)
 const damaged = [null, 'models', [], {}, {models: [fable]}, {models: []}]
 for (const saved of damaged) assert.equal(readContest(saved), undefined, JSON.stringify(saved))
 const parts = [
  {attempts: 'login-a1'},
  {attempts: ['login-a1', 2]},
  {recommendation: 'login-a1'},
  {recommendation: {attempt: 'login-a1'}},
  {recommendation: {reasons: 'It is complete.'}},
  {compared: 'yes'}
 ]
 for (const part of parts) assert.deepEqual(readContest({models, ...part}), {models}, JSON.stringify(part))
})
