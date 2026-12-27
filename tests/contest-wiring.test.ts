// Several models on one step, through the real controller and real Git. Only the agents are simulated.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import test, {type TestContext} from 'node:test'
import {foldAttempts} from '../engine/coordinator/contest.ts'
import {remoteRequest} from '../integrations/remote/remote-bridge.mjs'
import {attentionRuns} from '../src/features/mission-map/activity-drawer.ts'
import {contestHint, contestText} from '../src/shared/contest.ts'
import {board as name, fixture, until, windows, type Job, type Runner} from './wiring.ts'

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
 // The models of the step count, also when its worker has a fixed one.
 Object.assign(
  b.team.profiles.find((p: any) => p.name === 'Developer'),
  {model: 'claude-fable', effort: 'low'}
 )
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
 const f = await contest(t, {
  board: {mode: 'verified', check: 'npm test'},
  runner: async (_cwd, command, _signal, _minutes, options) => String(checks.push(command + (options?.offline ? ' offline' : '')))
 })
 await f.run()
 const first = await f.finish(1)
 assert.deepEqual([first.status, first.checkStatus, first.reviewStatus, f.step().status], ['Awaiting approval', 'passed', undefined, 'Running'])
 // Whoever opens the run sees it as an attempt at the step.
 const {run: shown} = await f.send('evidence', {id: first.id})
 assert.deepEqual([shown.id, shown.task, shown.main, shown.contest], [first.id, f.id, false, f.id + '-a1'])
 const second = await f.finish(2)
 assert.deepEqual([second.status, second.checkStatus, checks], ['Awaiting approval', 'passed', ['npm test offline', 'npm test offline']])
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

// The pick was reviewed and sent back. The attempt nobody picked is the newer run of the two.
async function rejectedPick(t: TestContext) {
 const f = await contest(t, {board: {mode: 'verified', check: 'npm test', autoRepair: false}})
 await f.ready()
 const [picked, other] = [f.runOf(1), f.runOf(2)]
 await f.choose(1)
 await until(() => f.judges().length === 2, 'the review of the pick')
 f.judges()[1].finish('It breaks the logout.\nCHANGES_REQUESTED')
 await until(() => !picked.live, 'the review to end')
 assert.deepEqual([f.step().status, picked.status], ['Needs review', 'Needs review'])
 return {...f, picked, other}
}

test('a rejected pick is what Attention shows for its step', windows, async t => {
 const f = await rejectedPick(t)
 assert.deepEqual(
  attentionRuns(foldAttempts(f.b)).map(r => r.id),
  [f.picked.id]
 )
})

test('a reader sent to the step after the pick reads the picked change', windows, async t => {
 const f = await rejectedPick(t)
 await until(() => f.other.cleaned, 'the other folder to be removed')
 const {id} = await f.send('deploy', {id: f.id, profile: 'Researcher'})
 await until(() => f.judges().length === 3, 'the reader')
 const reader = f.b.runs.find((r: any) => r.id === id)
 assert.deepEqual([reader.reading, f.judges()[2].options.cwd], [f.picked.id, f.picked.dir])
 f.judges()[2].finish('Read it')
 await f.settled()
})

test('an attempt nobody picked cannot be continued, also when its folder was kept', windows, async t => {
 const f = await contest(t, {board: {mode: 'manual'}, step: {scope: 'src'}})
 await f.run()
 await f.finish(1)
 const failed = f.runOf(2)
 f.jobOf(2)?.fail('The model gave up')
 await until(() => !failed.live && f.step().status === 'Awaiting approval', 'the choice')
 await f.choose(1)
 await until(() => f.step().status === 'Succeeded', 'the merge')
 await f.settled()
 // The failed attempt left unsaved work behind, so Nexus keeps its folder.
 assert.deepEqual([failed.main, failed.status, !!failed.cleaned, fs.existsSync(failed.dir)], [false, 'Failed', false, true])
 const count = f.jobs.length
 await assert.rejects(f.send('resume', {id: failed.id, text: 'Go on'}), /was not chosen/)
 assert.deepEqual([!!failed.live, failed.status, f.jobs.length], [false, 'Failed', count])
 // Nothing of it stands in the way of other work on the same files.
 const {id: later} = await f.send('add', {title: 'Same files', scope: 'src'})
 await f.send('deploy', {id: later, profile: 'Developer'})
 await until(() => f.jobs.length > count, 'the other step')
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
  board: {mode: 'verified', check: 'npm test', verification: {selected: '', status: 'passed'}},
  runner: async cwd => {
   if (fs.existsSync(cwd + '/' + f.runOf(1).id + '.txt')) throw Object.assign(Error('Check failed'), {output: '1 failing'})
   return 'ℹ tests 1\nℹ pass 1\nℹ fail 0'
  }
 })
 await f.run()
 // The project has a known test suite. It is named only here, because its packages would be installed for every worker.
 f.b.verification.selected = 'node'
 const failed = await f.finish(1)
 assert.deepEqual([failed.status, failed.checkStatus, failed.attempt], ['Needs review', 'failed', 1])
 // The project itself did not change, so its tests still count as passed.
 assert.deepEqual(f.b.verification, {selected: 'node', status: 'passed'})
 f.b.verification.selected = ''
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
 // Seen from outside the new attempts stand at the same step, so the runs of the first try must not be taken for theirs.
 assert.deepEqual(
  f.attempts().map((a: {id: string}) => a.id),
  [f.id + '-2-a1', f.id + '-2-a2']
 )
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
 await f.send('remoteControl', {review: true, approvals: false, confirm: 'signin', waitMinutes: 30})
 await f.c.handle({op: 'decline', board: name, id: f.id}, true)
 assert.deepEqual([f.step().status, f.attempts(), one.status, two.status], ['Stopped', [], 'Declined', 'Declined'])
 assert(f.logs.includes('Operator · Attempts declined from the website'))
 await until(() => one.cleaned && two.cleaned, 'both folders to be removed')
 assert.equal(f.commits(), 1)
 await assert.rejects(f.send('decline', {id: f.id}))
})

test('attempts never wait for each other, but other work on the same files waits for all of them', windows, async t => {
 const f = await contest(t, {step: {scope: 'src/login'}})
 const {id: other} = await f.send('add', {title: 'Other', scope: 'src'})
 await f.run()
 await f.finish(1)
 await f.finish(2)
 await f.judge()
 f.c.monitor()
 assert.deepEqual([f.b.auto, f.b.tasks.find((s: any) => s.id === other).status], [[other], 'Planned'])
 await f.choose(1)
 await until(() => f.b.runs.some((r: any) => r.task === other), 'the other step')
 assert.equal(f.step().status, 'Succeeded')
})

test('an attempt learns nothing of the others, and the work nobody picked is not handed on', windows, async t => {
 const f = await contest(t, {count: 3, board: {slots: 1, parallel: false}})
 await f.send('graph', {action: 'save', kind: 'note', title: 'Style', detail: 'Use the blue button', parent: f.id, profile: 'Developer'})
 const {id: later} = await f.send('add', {title: 'Later', depends: [f.id]})
 await f.send('queue', {parallel: false})
 for (const n of [1, 2, 3]) {
  await until(() => f.jobOf(n), 'attempt ' + n)
  await f.finish(n, 'Report of attempt ' + n + '\nDONE')
 }
 for (const n of [1, 2, 3]) assert.match(f.jobOf(n)?.options.prompt ?? '', /Use the blue button/)
 assert.doesNotMatch(f.jobOf(3)?.options.prompt ?? '', /Report of attempt/)
 await f.judge()
 await f.choose(2)
 await until(() => f.b.runs.some((r: any) => r.task === later && r.dir) && f.jobs.filter(j => j.options.write).length === 4, 'the next step')
 const prompt = f.jobs.findLast(j => j.options.write)?.options.prompt ?? ''
 assert.match(prompt, /Report of attempt 2/)
 assert.doesNotMatch(prompt, /Report of attempt [13]/)
})

test('a start by hand gives the text to every attempt and uses the free slots', windows, async t => {
 const f = await contest(t, {count: 3, board: {slots: 2, paused: true}})
 const {id: first} = await f.send('deploy', {id: f.id, profile: 'Frontend', text: 'Keep the old colours'})
 await until(() => f.jobOf(1) && f.jobOf(2), 'two attempts')
 assert.deepEqual([first, statuses(f.attempts()), f.b.auto], [f.runOf(1).id, ['Running', 'Running', 'Planned'], [f.id + '-a3']])
 await f.finish(1)
 await assert.rejects(f.send('deploy', {id: f.id, profile: 'Developer'}), /already running/)
 await f.finish(2)
 // The queue is paused, so the last one and the comparison wait for the owner.
 f.c.monitor()
 assert.deepEqual([f.step().status, f.jobs.length], ['Running', 2])
 await f.send('resumeQueue')
 await until(() => f.jobOf(3), 'the last attempt')
 for (const n of [1, 2, 3]) {
  assert.match(f.jobOf(n)?.options.prompt ?? '', /Keep the old colours/)
  assert.equal(f.runOf(n).profile, 'Frontend')
 }
})

test('a reader sent to a step starts none of its waiting attempts', windows, async t => {
 const f = await contest(t)
 await f.send('queue', {parallel: false})
 await until(() => f.jobOf(1), 'attempt 1')
 await f.send('deploy', {id: f.id, profile: 'Reviewer'})
 await until(() => f.judges().length, 'the reader')
 assert.deepEqual([statuses(f.attempts()), f.b.auto, f.runOf(2), f.judges().length], [['Running', 'Planned'], [f.id + '-a2'], undefined, 1])
 f.judges()[0].finish('Looks fine')
 await f.finish(1)
 // The second model still builds its own attempt.
 await until(() => f.jobOf(2), 'attempt 2')
 assert.equal(f.runOf(2).role, 'Builder')
})

test('the comparison waits while the project is paused, and the owner can pick without it', windows, async t => {
 const f = await contest(t)
 await f.run()
 await f.finish(1)
 await f.send('pause')
 await f.finish(2)
 f.c.monitor()
 await f.settled()
 assert.deepEqual([f.step().status, f.judges().length], ['Awaiting approval', 0])
 await assert.rejects(f.send('deploy', {id: f.id, profile: 'Developer'}), /Resolve/)
 await f.send('resumeQueue')
 await until(() => f.judges().length, 'the comparison')
 assert.equal(f.step().status, 'Running')
 await f.judge()
 assert.equal(f.step().contest.recommendation.attempt, f.id + '-a1')
})

test('an attempt the owner continues makes the comparison worthless', windows, async t => {
 const f = await contest(t)
 await f.ready()
 await f.send('resume', {id: f.runOf(2).id, text: 'Also fix the logout'})
 assert.deepEqual([f.step().status, f.step().contest.recommendation], ['Running', undefined])
 await until(() => f.jobs.filter(j => j.options.write).length === 3, 'the attempt to continue')
 await assert.rejects(f.choose(1), /still working/)
 await f.finish(2)
 await until(() => f.judges().length === 2, 'a new comparison')
})

// The owner continues attempt 2 while the reviewer compares. The reviewer's work ends in the given way, before attempt 2 is
// ready again or (late) only after it.
async function outlived(t: TestContext, end: (judge: Job) => void, late = false) {
 const f = await contest(t)
 await f.run()
 await f.finish(1)
 await f.finish(2)
 await until(() => f.judges().length === 1, 'the comparison')
 const reviewer = f.b.runs.find((r: any) => r.comparison && r.live)
 const two = f.runOf(2)
 const old = two.candidate
 await f.send('resume', {id: two.id, text: 'Use the other library'})
 // What the reviewer says now is about a change that attempt 2 no longer has.
 const answer = async () => {
  end(f.judges()[0])
  await until(() => !reviewer.live, 'the comparison to end')
  const {recommendation, compared} = f.step().contest
  assert.deepEqual([f.step().status, recommendation, compared], ['Running', undefined, undefined])
 }
 if (!late) await answer()
 await until(() => f.jobs.filter(j => j.options.write).length === 3, 'the attempt to continue')
 fs.writeFileSync(two.dir + '/more.txt', 'more\n')
 await f.finish(2)
 assert.notEqual(two.candidate, old)
 if (late) await answer()
 // Both are ready again, so the reviewer is asked about the changes as they are now.
 await until(() => f.judges().length === 2, 'a new comparison')
 await f.judge()
 assert.deepEqual([f.step().status, f.step().contest.recommendation.attempt], ['Awaiting approval', f.id + '-a1'])
}
const prefers2 = (judge: Job) => judge.finish(JSON.stringify({pick: 2, reasons: 'Attempt 2 is the simplest.'}))

test('a recommendation for a change that an attempt no longer has is not used', windows, t => outlived(t, prefers2))

test('a recommendation that comes after the attempt changed is not used either', windows, t => outlived(t, prefers2, true))

test('a comparison that fails after an attempt went on is asked again', windows, t => outlived(t, judge => judge.fail('The model gave up')))

test('while attempts are open the step itself cannot be changed or started again', windows, async t => {
 const f = await contest(t)
 await f.ready()
 for (const [op, fields] of Object.entries({
  edit: {title: 'x'},
  assign: {profile: 'Tester'},
  done: {},
  reset: {},
  remove: {},
  contest: {models: []},
  graph: {action: 'reopen'}
 }))
  await assert.rejects(f.send(op, {id: f.id, ...fields}), /attempts|finish/, op)
 assert.deepEqual([f.step().status, f.attempts().length], ['Awaiting approval', 2])
})

test('a removed step takes its failed attempts with it', windows, async t => {
 const f = await contest(t)
 await f.run()
 await f.finish(1, 'BLOCKED')
 await f.finish(2, 'BLOCKED')
 const runs = [f.runOf(1), f.runOf(2)]
 assert.equal(f.step().status, 'Failed')
 await f.send('remove', {id: f.id})
 assert.deepEqual(
  [f.b.tasks, f.b.auto, runs.map(r => [r.task, r.main])],
  [
   [],
   [],
   [
    [f.id, false],
    [f.id, false]
   ]
  ]
 )
 // The rest of the board can still be edited.
 await f.send('add', {title: 'Next'})
})

test('attempts that their step no longer knows are thrown away', windows, async t => {
 const f = await contest(t)
 await f.run()
 await f.finish(1)
 await f.finish(2, 'BLOCKED')
 await f.judge().catch(() => {})
 const run = f.runOf(1)
 // A damaged record is read without its attempts at the next start.
 delete f.step().contest.attempts
 await f.send('queue', {parallel: true})
 assert.deepEqual([f.attempts(), run.task, run.main, run.status], [[], f.id, false, 'Declined'])
 await until(() => run.cleaned, 'the folder to be removed')
})

test('an older run of the step cannot get ahead of its attempts', windows, async t => {
 const f = await contest(t, {board: {mode: 'direct', delivery: {recovery: {resumeInterrupted: true}}}})
 await f.send('contest', {id: f.id, models: []})
 const {id: old} = await f.send('deploy', {id: f.id, profile: 'Developer'})
 const run = f.b.runs.find((r: any) => r.id === old)
 await until(() => f.jobs.length === 1, 'the first run')
 f.jobs[0].finish('BLOCKED')
 await until(() => !run.live, 'the first run to end')
 await f.send('reset', {id: f.id})
 await f.send('contest', {id: f.id, models: routes.slice(0, 2)})
 await f.run()
 for (const n of [1, 2]) await f.finish(n, 'BLOCKED')
 assert.equal(f.step().status, 'Failed')
 run.status = 'Needs review'
 await assert.rejects(f.send('retryMerge', {id: old}), /attempts/)
 await assert.rejects(f.send('decline', {id: old}), /attempts/)
 await assert.rejects(f.send('resume', {id: old, text: 'Go on'}), /attempts/)
 // After a restart both the old run and the attempts count as interrupted. Only the attempts go on by themselves, and the old run
 // stays where it is even when they have used up their tries and wait for the owner.
 for (const [tries, state] of [
  [5, /Interrupted/],
  [1, /Retrying|Running/]
 ] as const) {
  const next = await f.crash(saved => {
   for (const r of saved.runs) Object.assign(r, {status: 'Interrupted', failure: undefined})
   for (const s of saved.tasks) Object.assign(s, {status: 'Interrupted'}, s.kind === 'attempt' ? {attempts: tries} : {})
  })
  const [step, ...attempts] = next.b.tasks
  assert.deepEqual([step.retryRun ?? null, next.b.auto.includes(step.id), attempts.length], [null, false, 2])
  for (const a of attempts) assert.match(a.status, state)
 }
})

test('after a restart the finished attempt can be picked and the interrupted one continued', windows, async t => {
 const f = await contest(t)
 await f.run()
 await f.finish(1)
 const {b, c} = await f.crash()
 c.monitor()
 const step = b.tasks.find((s: any) => s.id === f.id)
 const runs = [1, 2].map(n => b.runs.find((r: any) => r.task === f.id + '-a' + n))
 assert.deepEqual([step.status, ...runs.map(r => r.status), b.paused], ['Awaiting approval', 'Awaiting approval', 'Interrupted', true])
 const send = (op: string, fields: object = {}) => c.handle({board: b.name, op, ...fields})
 await send('resume', {id: runs[1].id, text: 'Go on'})
 assert.equal(step.status, 'Running')
 await until(() => f.jobs.filter(j => j.options.write).length === 3, 'the attempt to continue')
 f.jobs.at(-1)?.finish('DONE')
 await until(() => !runs[1].live, 'the attempt to end')
 await send('choose', {id: f.id, attempt: f.id + '-a1', candidate: runs[0].candidate})
 await until(() => step.status === 'Succeeded', 'the merge')
})

test('after a restart the step of an attempt that still waits is in the paused queue, and Resume starts it', windows, async t => {
 const f = await contest(t, {board: {slots: 1}})
 await f.send('queue', {parallel: false})
 await until(() => f.jobOf(1), 'attempt 1')
 await f.send('pause')
 await f.finish(1)
 const {b, c} = await f.crash()
 c.monitor()
 // What the screens get: the step is one entry in the queue, and its text says why nothing moves.
 const shown = () => foldAttempts(b)
 const step = () => shown().tasks.find((s: any) => s.id === f.id)
 assert.deepEqual([b.paused, step().status, shown().auto], [true, 'Running', [f.id]])
 assert.deepEqual(
  [contestText(step(), b.paused), contestHint(step(), b.paused)],
  ['Queue paused, 1 of 2 attempts done', 'Resume the queue to let the waiting attempt start.']
 )
 await c.handle({board: b.name, op: 'resumeQueue'})
 await until(() => f.jobs.filter(j => j.options.write).length === 2, 'attempt 2')
 assert.deepEqual([shown().auto, contestText(step(), b.paused)], [[], '1 of 2 attempts done'])
})

test('a comparison that a restart cut off is asked again', windows, async t => {
 const f = await contest(t)
 await f.run()
 await f.finish(1)
 await f.finish(2)
 await until(() => f.judges().length, 'the comparison')
 const {b, c} = await f.crash()
 const step = b.tasks.find((s: any) => s.id === f.id)
 c.monitor()
 assert.equal(step.status, 'Awaiting approval')
 await c.handle({board: b.name, op: 'resumeQueue'})
 await until(() => f.judges().length === 2, 'the second comparison')
 f.judges()[1].finish(JSON.stringify({pick: 2, reasons: 'It is complete.'}))
 await until(() => step.contest.recommendation, 'the recommendation')
 assert.equal(step.contest.recommendation.attempt, f.id + '-a2')
})

test('a shutdown during the comparison leaves it open for the next start', windows, async t => {
 const f = await contest(t)
 await f.run()
 await f.finish(1)
 await f.finish(2)
 await until(() => f.judges().length, 'the comparison')
 f.c.shutdown()
 await f.settled()
 assert.equal(f.step().contest.compared, false)
})

test('models can be chosen only on this PC, for a step that has not started and changes files', windows, async t => {
 const f = await contest(t)
 const set = (fields: object, remote = false) => f.c.handle({board: f.b.name, op: 'contest', id: f.id, models: routes, ...fields}, remote)
 await set({})
 assert.deepEqual(f.step().contest, {models: routes})
 await assert.rejects(set({}, true), /This PC/)
 await assert.rejects(set({models: [routes[0]]}), /two or three/)
 await assert.rejects(set({models: [routes[0], {model: 'unknown', effort: 'low'}]}), /Unsupported/)
 await assert.rejects(set({models: [routes[0], {...routes[1], effort: 'ultra'}]}), /Unsupported/)
 await assert.rejects(set({id: 'other'}), /Unknown step/)
 const {id: research} = await f.send('add', {title: 'Read', profile: 'Researcher'})
 await assert.rejects(set({id: research}), /changes files/)
 await set({id: research, models: []})
 const {id: group} = await f.send('graph', {action: 'save', kind: 'group', title: 'Group', profile: 'Developer'})
 await assert.rejects(set({id: group}), /not started/)
 assert.deepEqual(f.step().contest, {models: routes})
 await f.send('pause')
 f.b.auto = [f.id]
 await assert.rejects(set({}), /not started/)
 f.b.auto = []
 await set({models: []})
 assert.equal('contest' in f.step(), false)
 await f.send('done', {id: f.id})
 await assert.rejects(set({}), /not started/)
})

test('a model that is no longer offered stops the queue instead of being replaced', windows, async t => {
 const f = await contest(t)
 f.step().contest.models[1].model = 'retired'
 await f.send('queue', {parallel: true})
 assert.deepEqual([f.step().status, f.b.tasks.length, f.b.paused, f.b.pausedBy, f.b.runs.length], ['Planned', 1, true, 'scheduler', 0])
})

test('from the website only an attempt that was shown completely can be picked', windows, async t => {
 const f = await contest(t, {count: 3, board: {mode: 'manual'}})
 f.b.ownerProject = {name, root: f.b.root}
 const store = {db: f.db, resources: () => ({history: []}), log() {}, flush() {}}
 const web = (op: string, fields: object = {}): Promise<any> => remoteRequest(store, f.c, {op, board: name, ...fields})
 const pick = (n: number, fields: object = {}) => web('choose', {id: f.id, attempt: f.id + '-a' + n, candidate: f.runOf(n).candidate, ...fields})
 await f.run()
 // One zero byte, and Git says only that this file differs.
 fs.writeFileSync(f.runOf(3).dir + '/start.js', 'start() /* \0 */\n')
 for (const n of [1, 2, 3]) await f.finish(n)
 await f.judge()
 const run = f.runOf(2)
 await assert.rejects(f.c.handle({op: 'choose', board: name, id: f.id, attempt: f.id + '-a2', candidate: run.candidate}, true), /switched off/)
 await f.send('remoteControl', {review: true, approvals: false, confirm: 'signin', waitMinutes: 30})
 assert.deepEqual(await pick(2), {error: 'approveAtPc'})
 // Reading the other attempt opens only that one.
 await web('evidence', {id: f.runOf(1).id, diff: true})
 assert.deepEqual(await pick(2), {error: 'approveAtPc'})
 const {data} = await web('evidence', {id: run.id, diff: true})
 assert.deepEqual([data.run.task, data.run.candidate, data.truncated, data.hidden], [f.id, run.candidate, false, []])
 assert.deepEqual(await pick(2, {candidate: 'f'.repeat(40)}), {error: 'candidateChanged'})
 // An attempt with content that cannot be shown here is left to the PC, however often it is read.
 const odd = await web('evidence', {id: f.runOf(3).id, diff: true})
 assert.deepEqual(odd.data.unreadable, ['start.js'])
 assert.deepEqual(await pick(3), {error: 'approveAtPc'})
 // The two attempts are approved only by a pick at their step.
 assert.deepEqual(await web('approve', {id: run.id, candidate: run.candidate}), {error: 'declined'})
 assert.equal(f.step().status, 'Awaiting approval')
 assert.deepEqual(await pick(2), {ok: true})
 await until(() => f.step().status === 'Succeeded', 'the merge')
 assert.deepEqual([run.task, run.main, f.commits() > 1], [f.id, true, true])
 assert(f.logs.includes('Operator · Attempt chosen from the website'))
})
