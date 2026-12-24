// Several models on one step, through the real controller and real Git. Only the agents are simulated.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import test, {type TestContext} from 'node:test'
import {fixture, until, windows, type Runner} from './wiring.ts'

const routes = [
 {model: 'gpt-6.3-astra', effort: 'low'},
 {model: 'claude-opus', effort: 'high'},
 {model: 'claude-fable', effort: 'high'}
]
const choices = routes.map(({model}) => ({name: model, levels: ['low', 'high']}))
type Options = {count?: number; board?: object; step?: object; runner?: Runner}

// A project with one step that two models are to try.
async function contest(t: TestContext, {count = 2, board = {}, step: fields = {}, runner = async () => 'OK'}: Options = {}) {
 const f = fixture(t, {choices, runner})
 const {b, c, send, jobs, git} = f
 Object.assign(b, board)
 const {id} = await send('add', {title: 'Fix the login', ...fields})
 await send('contest', {id, models: routes.slice(0, count)})
 const step = () => b.tasks.find((s: any) => s.id === id)
 const attempts = () => b.tasks.filter((s: any) => s.kind === 'attempt')
 const runOf = (n: number) => b.runs.find((r: any) => r.task === id + '-a' + n && r.main)
 const jobOf = (n: number) => jobs.findLast(j => j.options.write && j.options.cwd === runOf(n)?.dir)
 const judges = () => jobs.filter(j => !j.options.write)
 const started = (n: number) => until(() => jobOf(n), 'attempt ' + n + ' to start')
 async function run() {
  await send('queue', {parallel: true})
  for (let n = 1; n <= count; n++) await started(n)
 }
 // Ends an attempt and waits for its result.
 async function finish(n: number, text = 'DONE') {
  const run = runOf(n)
  jobOf(n)?.finish(text)
  await until(() => !run.live, 'attempt ' + n + ' to end')
  return run
 }
 // Ends the comparison of the attempts with this answer.
 async function judge(answer = JSON.stringify({pick: 1, reasons: 'It is the simplest.'})) {
  const count = judges().length
  await until(() => b.runs.some((r: any) => r.comparison && r.live) && judges().length, 'the comparison to start')
  judges()[count - 1 < 0 ? 0 : count - 1].finish(answer)
  await until(() => !b.runs.some((r: any) => r.comparison && r.live), 'the comparison to end')
 }
 const choose = (n: number, fields: object = {}) => send('choose', {id, attempt: id + '-a' + n, candidate: runOf(n)?.candidate, ...fields})
 // Every attempt is ready and the reviewer has recommended the first one.
 async function ready() {
  await run()
  for (let n = 1; n <= count; n++) await finish(n)
  await judge()
  assert.equal(step().status, 'Awaiting approval')
 }
 const settled = () => until(() => !c.active.size && !c.busy, 'the work to end')
 return {...f, id, step, attempts, runOf, jobOf, judges, run, finish, judge, choose, ready, settled, commits: () => Number(git('rev-list', '--count', 'main'))}
}
const statuses = (steps: {status: string}[]) => steps.map(s => s.status)

test('the queue starts one attempt per model and keeps the step running', windows, async t => {
 const {b, id, run, send, step, attempts} = await contest(t)
 await run()
 assert.deepEqual(b.runs.map((r: any) => [r.task, r.model, r.effort, r.mode, r.main, r.attempt]).reverse(), [
  [id + '-a1', 'gpt-6.3-astra', 'low', 'manual', true, 1],
  [id + '-a2', 'claude-opus', 'high', 'manual', true, 1]
 ])
 assert.deepEqual([step().status, ...statuses(attempts())], ['Running', 'Running', 'Running'])
 // Another look at the queue starts nothing twice.
 await send('queue', {parallel: true})
 assert.deepEqual([b.tasks.length, b.runs.length, b.auto], [3, 2, []])
})

test('no attempt is merged before the owner has picked one', windows, async t => {
 const checks: string[] = []
 const f = await contest(t, {board: {mode: 'verified', check: 'npm test'}, runner: async (_cwd, command) => String(checks.push(command))})
 await f.run()
 const first = await f.finish(1)
 assert.deepEqual([first.status, first.checkStatus, first.reviewStatus, f.step().status], ['Awaiting approval', 'passed', undefined, 'Running'])
 const second = await f.finish(2)
 assert.deepEqual([second.status, second.checkStatus, checks], ['Awaiting approval', 'passed', ['npm test', 'npm test']])
 await f.judge()
 assert.deepEqual([f.step().status, f.commits()], ['Awaiting approval', 1])
 await assert.rejects(f.send('approve', {id: first.id, candidate: first.candidate}), /Choose/)
 await assert.rejects(f.send('decline', {id: first.id}), /Choose/)
 for (const op of ['edit', 'assign', 'done', 'reset', 'remove', 'deploy', 'move'])
  await assert.rejects(f.send(op, {id: f.id + '-a1', target: f.id, profile: 'Developer'}))
 // A second integration of an attempt ends at the same place.
 await f.send('retryMerge', {id: first.id})
 await until(() => !first.live, 'the attempt to be ready again')
 assert.deepEqual([first.status, f.commits()], ['Awaiting approval', 1])
})

test('the pick goes through the review and the merge of the project, and the others are thrown away', windows, async t => {
 const f = await contest(t, {board: {mode: 'verified', check: 'npm test'}})
 const {id: later} = await f.send('add', {title: 'Later', depends: [f.id]})
 await f.ready()
 const [one, two] = [f.runOf(1), f.runOf(2)]
 assert.equal(
  f.b.runs.some((r: any) => r.task === later),
  false
 )
 await f.choose(2)
 assert.deepEqual([f.step().status, two.task, two.main, two.mode, f.attempts()], ['Running', f.id, true, 'verified', []])
 assert.deepEqual([one.task, one.main, one.status, one.contest], [f.id, false, 'Declined', f.id + '-a1'])
 await until(() => f.judges().length === 2, 'the review of the pick')
 f.judges()[1].finish('Checked\nAPPROVE')
 await until(() => !two.live, 'the merge')
 assert.deepEqual([two.status, two.reviewStatus, f.step().status, f.commits()], ['Succeeded', 'passed', 'Succeeded', 3])
 assert.ok(f.step().completedAt)
 // The folder of the other attempt is gone, its branch is still there.
 await until(() => one.cleaned, 'the other folder to be removed')
 assert.equal(fs.existsSync(one.dir), false)
 assert.equal(f.git('branch', '--list', one.branch).trim(), one.branch)
 // Only now the step behind it may start.
 await until(() => f.jobs.filter(j => j.options.write).length === 3, 'the next step')
 assert.equal(f.b.runs.find((r: any) => r.task === later).live, true)
})

test('a pick that the reviewer rejects stays with the step and can be repaired there', windows, async t => {
 const f = await contest(t, {board: {mode: 'verified', check: 'npm test', autoRepair: true, retries: 2}})
 await f.ready()
 const picked = f.runOf(1)
 await f.choose(1)
 await until(() => f.judges().length === 2, 'the review of the pick')
 f.judges()[1].finish('It breaks the logout.\nCHANGES_REQUESTED')
 await until(() => !picked.live, 'the review to end')
 assert.deepEqual([picked.reviewStatus, f.step().status, f.step().retryRun, f.commits()], ['failed', 'Retrying', picked.id, 1])
 assert.deepEqual(f.attempts(), [])
})

test('in a project with manual merges the pick is the approval', windows, async t => {
 const f = await contest(t, {board: {mode: 'manual'}})
 await f.ready()
 const picked = f.runOf(2)
 await f.choose(2)
 await until(() => !picked.live, 'the merge')
 assert.deepEqual([picked.status, f.step().status, f.commits()], ['Succeeded', 'Succeeded', 3])
})

test('a pick on a branch that has moved on is shown again before a manual merge', windows, async t => {
 const f = await contest(t, {board: {mode: 'manual'}})
 await f.ready()
 f.git('commit', '--allow-empty', '-qm', 'Meanwhile')
 const picked = f.runOf(2)
 await f.choose(2)
 await until(() => !picked.live, 'the merge to stop')
 assert.deepEqual([picked.status, f.step().status, f.attempts(), f.commits()], ['Awaiting approval', 'Awaiting approval', [], 2])
 await f.send('approve', {id: picked.id, candidate: picked.candidate})
 await until(() => !picked.live, 'the merge')
 assert.equal(f.step().status, 'Succeeded')
})

test('only a finished and unchanged attempt can be picked, and a refusal changes nothing', windows, async t => {
 const f = await contest(t, {count: 3})
 await f.run()
 await f.finish(1)
 await assert.rejects(f.choose(1), /still/)
 await f.finish(2, 'It cannot be done.\nBLOCKED')
 await f.finish(3)
 await f.judge()
 await assert.rejects(f.choose(1, {candidate: 'f'.repeat(40)}), /changed/)
 await assert.rejects(f.choose(1, {candidate: undefined}), /changed/)
 await assert.rejects(f.choose(2), /changed|ready/)
 await assert.rejects(f.choose(4), /attempt/)
 await assert.rejects(f.send('choose', {id: 'other', attempt: f.id + '-a1', candidate: f.runOf(1).candidate}))
 assert.deepEqual([f.step().status, statuses(f.attempts()), f.commits()], ['Awaiting approval', ['Awaiting approval', 'Blocked', 'Awaiting approval'], 1])
 await f.choose(1)
 await until(() => f.step().status === 'Succeeded', 'the merge')
})

test('the reviewer compares the attempts and recommends one', windows, async t => {
 const f = await contest(t, {board: {mode: 'verified', check: 'npm test'}, step: {detail: 'The button does nothing', criteria: 'It signs in'}})
 await f.run()
 await f.finish(1)
 await f.finish(2)
 await until(() => f.judges().length, 'the comparison')
 const run = f.b.runs.find((r: any) => r.comparison)
 assert.deepEqual([run.role, run.task, run.main, run.live, f.step().status], ['Reviewer', f.id, false, true, 'Running'])
 const {prompt, cwd, write} = f.judges()[0].options
 assert.deepEqual([cwd, !!write], [f.b.root, false])
 for (const part of ['The button does nothing', 'It signs in', 'Attempt 1', 'Attempt 2', f.runOf(1).id + '.txt', f.runOf(2).id + '.txt', 'passed'])
  assert(prompt.includes(part), part)
 assert.doesNotMatch(prompt, /claude-opus|gpt-6/)
 await f.judge(JSON.stringify({pick: 2, reasons: 'It also covers the logout.'}))
 assert.deepEqual(f.step().contest.recommendation, {attempt: f.id + '-a2', reasons: 'It also covers the logout.'})
 assert.deepEqual([run.status, f.step().status], ['Succeeded', 'Awaiting approval'])
 // It is asked once.
 f.c.monitor()
 await f.settled()
 assert.equal(f.judges().length, 1)
})

test('without a usable answer the owner still picks, and the reviewer is not asked again', windows, async t => {
 const f = await contest(t)
 await f.run()
 await f.finish(1)
 await f.finish(2)
 await f.judge('Both are fine.')
 f.c.monitor()
 await f.settled()
 assert.deepEqual([f.step().status, f.step().contest.recommendation, f.judges().length], ['Awaiting approval', undefined, 1])
 await f.choose(2)
 await until(() => f.step().status === 'Succeeded', 'the merge')
})

test('a pick during the comparison ends it', windows, async t => {
 const f = await contest(t)
 await f.run()
 await f.finish(1)
 await f.finish(2)
 await until(() => f.judges().length, 'the comparison')
 const run = f.b.runs.find((r: any) => r.comparison)
 await f.choose(1)
 assert.equal(run.live, false)
 await until(() => f.step().status === 'Succeeded', 'the merge')
 assert.equal(run.status, 'Stopped')
})

test('a failed check takes an attempt out of the choice, and a single one left needs no comparison', windows, async t => {
 const f = await contest(t, {
  board: {mode: 'verified', check: 'npm test', verification: {selected: 'node', status: 'passed'}},
  runner: async cwd => {
   if (fs.existsSync(cwd + '/' + f.runOf(1).id + '.txt')) throw Object.assign(Error('Check failed'), {output: '1 failing'})
   return 'ℹ tests 1\nℹ pass 1\nℹ fail 0'
  }
 })
 // This test is about the attempts, not about the suite.
 f.b.verification.selected = ''
 await f.run()
 const failed = await f.finish(1)
 assert.deepEqual([failed.status, failed.checkStatus, failed.attempt], ['Needs review', 'failed', 1])
 await f.finish(2)
 await until(() => f.step().status === 'Awaiting approval', 'the step to wait')
 assert.deepEqual([f.step().contest.recommendation?.attempt, f.judges().length], [f.id + '-a2', 0])
 await assert.rejects(f.choose(1), /changed|ready/)
})

test('a step fails when no attempt passes, without retries, and a reset lets the models try again', windows, async t => {
 const f = await contest(t, {
  board: {mode: 'verified', check: 'npm test', autoRepair: true, retries: 3},
  runner: async () => {
   throw Error('Check failed')
  }
 })
 await f.run()
 const first = await f.finish(1)
 f.jobOf(2)?.fail('network timeout')
 await until(() => f.step().status === 'Failed', 'the step to fail')
 assert.deepEqual([first.status, f.runOf(2).status, f.b.auto], ['Needs review', 'Failed', []])
 await f.send('reset', {id: f.id})
 assert.deepEqual([f.step().status, f.attempts(), f.step().contest], ['Planned', [], {models: routes.slice(0, 2)}])
 assert.deepEqual([first.task, first.main, first.contest], [f.id, false, f.id + '-a1'])
 await f.send('queue', {parallel: true})
 await until(() => f.jobs.length === 4, 'new attempts')
 assert.notEqual(f.runOf(1), first)
})

test('stopping the step stops its attempts, and a finished one can still be picked', windows, async t => {
 const f = await contest(t, {count: 3, board: {slots: 2}})
 await f.send('queue', {parallel: true})
 await until(() => f.jobOf(1) && f.jobOf(2), 'two attempts')
 assert.deepEqual([statuses(f.attempts()), f.b.auto], [['Running', 'Running', 'Planned'], [f.id + '-a3']])
 const first = await f.finish(1)
 await until(() => f.jobOf(3), 'the waiting attempt')
 await f.send('stop', {id: f.id})
 await until(() => f.step().status === 'Awaiting approval', 'the step to wait')
 assert.deepEqual([statuses(f.attempts()), f.judges().length], [['Awaiting approval', 'Stopped', 'Stopped'], 0])
 await f.choose(1)
 await until(() => !first.live, 'the merge')
 assert.equal(f.step().status, 'Succeeded')
})

test('a stopped step without a finished attempt is stopped, also with one in the queue', windows, async t => {
 const f = await contest(t, {board: {slots: 1}})
 await f.send('queue', {parallel: true})
 await until(() => f.jobOf(1), 'the first attempt')
 await f.send('stop', {id: f.id})
 await until(() => f.step().status === 'Stopped', 'the step to stop')
 assert.deepEqual([statuses(f.attempts()), f.b.auto, f.jobs.length], [['Stopped', 'Stopped'], [], 1])
 await assert.rejects(f.send('stop', {id: f.id}), /active/)
})

test('the owner can turn down every attempt', windows, async t => {
 const f = await contest(t)
 await f.ready()
 const [one, two] = [f.runOf(1), f.runOf(2)]
 await f.send('decline', {id: f.id})
 assert.deepEqual([f.step().status, f.attempts(), one.status, two.status], ['Stopped', [], 'Declined', 'Declined'])
 await until(() => one.cleaned && two.cleaned, 'both folders to be removed')
 assert.equal(f.commits(), 1)
 await assert.rejects(f.send('decline', {id: f.id}))
})
