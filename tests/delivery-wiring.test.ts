import test, {type TestContext} from 'node:test'
import assert from 'node:assert/strict'
import {execFileSync} from 'node:child_process'
import {setImmediate, setTimeout as delay} from 'node:timers/promises'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {controller} from '../engine/coordinator/control.ts'
import {migrate, project} from '../engine/coordinator/core.ts'
import {QUEUE_LIMIT} from '../engine/coordinator/run-limits.ts'
import type {RuntimeOptions, RuntimeResult} from '../engine/providers/runtime.ts'
import {ci} from '../engine/verification/verification-detect.ts'
import {PHASES} from '../src/shared/delivery.ts'

// Real Git in a disposable repository. Only the agents are simulated.
const windows = {skip: process.platform !== 'win32', timeout: 240000}
const board = 'wiring'
const timeouts = {queueMinutes: 5, reviewMinutes: 30}
// files lists the working directory of an agent at its start.
type Job = {options: RuntimeOptions; files: string[]; finish: (text: string) => void; fail: (message: string) => void}
type Runner = (cwd: string, command: string, signal?: AbortSignal) => Promise<string>
type Fixture = {folder?: string; choices?: {name: string; levels: string[]}[]; runner?: Runner}
const commitOf = (cwd: string) => execFileSync('git.exe', ['rev-parse', 'HEAD'], {cwd, windowsHide: true, encoding: 'utf8'}).trim()

async function until(ready: () => unknown, what: string) {
 const end = Date.now() + 90000
 while (!ready()) {
  assert(Date.now() < end, 'Timed out waiting for ' + what)
  await delay(20)
 }
}

// folder is where builders write their file. choices replaces the single model with one level. runner replaces the sandboxed check.
function fixture(t: TestContext, {folder = '', choices, runner}: Fixture = {}) {
 const parent = fs.realpathSync(process.env.LOCALAPPDATA || os.tmpdir())
 const base = fs.mkdtempSync(path.join(parent, 'orbit-wiring-'))
 const previous = process.env.ORBIT_WORKTREES
 process.env.ORBIT_WORKTREES = path.join(base, 'worktrees')
 const root = path.join(base, 'sample')
 fs.mkdirSync(root)
 const db = migrate({boards: [project(board, root)]}, base)
 const b = db.boards[0]
 b.mode = 'direct'
 const jobs: Job[] = []
 const logs: string[] = []
 // A builder writes one file named after its run, so no two builders conflict. Every agent answers when the test says so.
 const launch = (options: RuntimeOptions) => {
  if (options.write) {
   fs.mkdirSync(path.join(options.cwd, folder), {recursive: true})
   fs.writeFileSync(path.join(options.cwd, folder, path.basename(options.cwd) + '.txt'), 'change\n')
  }
  const task = Promise.withResolvers<RuntimeResult>()
  const files = fs.readdirSync(options.cwd)
  jobs.push({options, files, finish: text => task.resolve({text, backend: 'app-server'}), fail: message => task.reject(Error(message))})
  return {result: task.promise, stop: () => task.reject(Error('Stopped'))}
 }
 const engines: ReturnType<typeof controller>[] = []
 function engine(workspace: any) {
  const log = (_b: unknown, title: string, msg: string) => logs.push(title + ' · ' + msg)
  const next = controller({db: workspace, log, flush() {}, choices: choices ?? [{name: db.model, levels: ['low']}]}, launch, undefined, runner)
  engines.push(next)
  return next
 }
 const c = engine(db)
 const idle = () => engines.every(item => !item.active.size && !item.busy)
 // Starts Nexus again on the workspace as it is saved now, with its runs still live, as after a crash. change edits that copy first.
 // The first engine only ends so that nothing of it still works in the repository. during runs while the new one compares with Git.
 async function crash(change: (saved: any) => void = () => {}, during: (b: any, c: ReturnType<typeof controller>) => unknown = () => {}) {
  const saved = structuredClone(db)
  c.shutdown()
  await until(idle, 'the first engine to end')
  change(saved.boards[0])
  const workspace = migrate(saved, base)
  const next = engine(workspace)
  await during(workspace.boards[0], next)
  await until(() => !next.busy, 'the comparison with Git')
  return {b: workspace.boards[0], c: next}
 }
 t.after(async () => {
  try {
   for (const item of engines) item.shutdown()
   await until(idle, 'the runs to end')
  } finally {
   if (previous === undefined) delete process.env.ORBIT_WORKTREES
   else process.env.ORBIT_WORKTREES = previous
   assert.equal(fs.realpathSync(base), base)
   assert.equal(path.dirname(base), parent)
   assert.match(path.basename(base), /^orbit-wiring-[\w-]{6}$/)
   fs.rmSync(base, {recursive: true, maxRetries: 5})
  }
 })
 const git = (...args: string[]) => execFileSync('git.exe', args, {cwd: root, windowsHide: true, stdio: 'pipe', encoding: 'utf8'}).trim()
 git('init', '-q', '-b', 'main')
 git('config', 'user.name', 'Nexus fixture')
 git('config', 'user.email', 'fixture@example.invalid')
 git('config', 'commit.gpgSign', 'false')
 git('config', 'core.hooksPath', path.join(base, 'no-hooks'))
 fs.writeFileSync(path.join(root, 'item.txt'), 'initial\n')
 git('add', 'item.txt')
 git('commit', '-qm', 'Initial')

 const send = async (op: string, fields: object = {}) => c.handle({board, op, ...fields}) as Promise<any>
 const find = (id: string) => b.runs.find((r: any) => r.id === id)
 // Starts a builder on a new step and returns once its agent is running.
 async function build(title: string, fields: object = {}) {
  const {id: task} = await send('add', {title, ...fields})
  const run = find((await send('deploy', {id: task, profile: 'Developer'})).id)
  const launched = () => jobs.find(j => j.options.write && j.options.cwd === run.dir)
  await until(launched, title + ' to start')
  const job = launched()
  assert.ok(job)
  return {run, job}
 }
 // The first merge holds the repository until the reader of its worktree answers.
 async function openMerge() {
  const {run, job} = await build('first')
  const {id} = await send('deploy', {id: run.task, profile: 'Researcher'})
  const reading = () => jobs.find(j => !j.options.write)
  await until(reading, 'the reader to start')
  const reader = jobs.find(j => !j.options.write)
  assert.ok(reader)
  assert.equal(find(id).reading, run.id)
  job.finish('DONE')
  await until(() => run.phase === 'Waiting for integration', 'the first merge to open')
  return {run, reader}
 }
 // Finishes a new builder while another merge holds the repository.
 async function enqueue(title: string) {
  const {run, job} = await build(title)
  job.finish('DONE')
  await until(() => run.wait, title + ' to queue')
  return run
 }
 const place = (run: any) => [run.wait?.reason, run.wait?.position, run.wait?.of]
 // The merged runs in the order the target branch received them.
 const merged = () => git('log', '--first-parent', '--merges', '--reverse', '--format=%s').split('\n').filter(Boolean)
 const names = (...runs: any[]) => runs.map(run => 'Merge orbit/' + run.id)
 const step = (run: any) => b.tasks.find((s: any) => s.id === run.task)
 return {b, c, git, jobs, logs, send, openMerge, enqueue, build, place, merged, names, step, crash}
}

test('a waiting merge reports its place, and without a timeouts section a stop takes effect at its turn', windows, async t => {
 const {send, openMerge, enqueue, merged, names} = fixture(t)
 const {run: first, reader} = await openMerge()
 assert.equal('wait' in first, false, 'the run holding the repository is not waiting for it')
 const second = await enqueue('second')
 assert.equal(typeof second.wait.since, 'number')
 assert.deepEqual(second.wait, {reason: 'integration-queue', since: second.wait.since, position: 1, of: 1})
 await send('stop', {id: second.id})
 await delay(200)
 assert.equal(second.live, true)
 assert.equal(second.status, 'Running')
 assert.equal(first.live, true)
 reader.finish('Findings')
 await until(() => !first.live && !second.live, 'both merges to end')
 assert.equal(first.status, 'Succeeded', first.result)
 assert.equal(second.status, 'Stopped')
 assert.match(second.result, /Stopped by operator$/)
 assert.equal('wait' in second, false)
 assert.equal('failure' in second, false)
 assert.deepEqual(merged(), names(first))
})

test('with a timeouts section a stopped waiter leaves at once and later merges stay serialized', windows, async t => {
 const {send, git, openMerge, enqueue, place, merged, names, step} = fixture(t)
 await send('delivery', {settings: {timeouts}})
 const {run: first, reader} = await openMerge()
 const second = await enqueue('second')
 assert.deepEqual(place(second), ['integration-queue', 1, 1])
 await send('stop', {id: second.id})
 await until(() => !second.live, 'the stopped waiter to leave')
 assert.equal(second.status, 'Stopped')
 assert.match(second.result, /Stopped by operator$/)
 assert.equal('wait' in second, false)
 assert.equal('failure' in second, false)
 assert.equal(step(second).status, 'Stopped')
 // Integration commits the builder's work first, so a missing commit shows that it never began.
 assert.equal(second.commit, undefined)
 assert.ok(fs.existsSync(second.dir))
 assert.equal(first.live, true)
 assert.equal(first.merge, undefined)
 // The third builder queues behind the cancelled one and must still wait for the first.
 const third = await enqueue('third')
 assert.deepEqual(place(third), ['integration-queue', 1, 1])
 await delay(300)
 assert.equal(third.live, true)
 assert.equal(third.commit, undefined)
 assert.deepEqual(merged(), [])
 reader.finish('Findings')
 await until(() => !first.live && !third.live, 'the remaining merges to end')
 assert.equal(first.status, 'Succeeded', first.result)
 assert.equal(third.status, 'Succeeded', third.result)
 assert.equal('wait' in third, false)
 assert.deepEqual(merged(), names(first, third))
 assert.equal(git('rev-parse', third.merge + '^1'), first.merge)
})

test('an expired queue bound keeps the work for a later merge and moves the next waiter up', windows, async t => {
 const {b, c, git, send, openMerge, enqueue, place, merged, names, step} = fixture(t)
 b.retries = 3
 await send('delivery', {settings: {timeouts}})
 const {run: first, reader} = await openMerge()
 const second = await enqueue('second')
 const third = await enqueue('third')
 assert.deepEqual(place(second), ['integration-queue', 1, 2])
 assert.deepEqual(place(third), ['integration-queue', 2, 2])
 const span = second.timings.spans.at(-1)
 assert.equal(span.stage, 'queue')
 span.start -= 60_000 * (timeouts.queueMinutes + 1)
 c.monitor()
 await until(() => !second.live, 'the queue bound to end the wait')
 assert.equal(second.status, 'Needs review')
 assert.match(second.result, /Integration queue wait limit reached\. The work is preserved\. Retry the merge when the queue is clear\.$/)
 assert.equal(second.stop, QUEUE_LIMIT)
 assert.ok(fs.existsSync(path.join(second.dir, second.id + '.txt')))
 assert.equal(step(second).status, 'Needs review')
 assert.ok(!step(second).retryAt && !b.auto.includes(second.task))
 assert.equal(first.live, true)
 assert.deepEqual(place(third), ['integration-queue', 1, 1])
 reader.finish('Findings')
 await until(() => !first.live && !third.live, 'the remaining merges to end')
 assert.deepEqual(merged(), names(first, third))
 await send('retryMerge', {id: second.id})
 await until(() => !second.live, 'the retried merge to end')
 assert.equal(second.status, 'Succeeded', second.result)
 assert.deepEqual(merged(), names(first, third, second))
 assert.equal(git('show', 'HEAD:' + second.id + '.txt'), 'change')
})

test('without a schedule section a queued builder starts although another run waits to integrate', windows, async t => {
 const {b, jobs, send, openMerge, enqueue, merged, names} = fixture(t)
 const {run: first, reader} = await openMerge()
 const second = await enqueue('second')
 const {id: task} = await send('add', {title: 'third'})
 await send('queue', {parallel: true})
 const third = b.runs.find((r: any) => r.task === task)
 assert.ok(third, 'the builder starts at once')
 assert.equal('hold' in b, false)
 const launched = () => jobs.find(j => j.options.write && j.options.cwd === third.dir)
 await until(launched, 'the third builder to start')
 assert.equal(second.wait.reason, 'integration-queue')
 launched()?.finish('DONE')
 await until(() => third.wait, 'the third builder to queue')
 reader.finish('Findings')
 await until(() => ![first, second, third].some(run => run.live), 'the merges to end')
 assert.deepEqual(merged(), names(first, second, third))
})

test('backpressure holds a new builder until the waiting run has its turn, and never a retry', windows, async t => {
 const {b, c, jobs, send, openMerge, enqueue, build, merged, names, step} = fixture(t)
 await send('delivery', {settings: {schedule: {unlockFirst: true, backpressure: 1}}})
 const {run: first, reader} = await openMerge()
 const second = await enqueue('second')
 const {run: again, job} = await build('again')
 job.finish('BLOCKED')
 await until(() => !again.live, 'the first attempt to end')
 Object.assign(step(again), {status: 'Retrying', retryAt: Date.now() - 1, retryRun: again.id})
 // The new builder has the higher priority, so the retry starts only if a hold leaves it alone.
 const {id: task} = await send('add', {title: 'third', priority: 5})
 const third = () => b.runs.find((r: any) => r.task === task)
 await send('queue', {parallel: true})
 assert.equal(third(), undefined)
 assert.equal(again.live, true)
 assert.equal(again.attempt, 2)
 const {since} = b.hold
 assert.deepEqual(b.hold, {reason: 'backpressure', since})
 const attempts = () => jobs.filter(j => j.options.write && j.options.cwd === again.dir)
 await until(() => attempts().length === 2, 'the retry to start')
 attempts()[1].finish('BLOCKED')
 await until(() => !again.live, 'the retry to end')
 // A slot is free again, so only the hold keeps the builder back.
 c.monitor()
 assert.equal(third(), undefined)
 assert.equal(b.paused, false)
 assert.deepEqual(b.hold, {reason: 'backpressure', since})
 reader.finish('Findings')
 await until(third, 'the held builder to start')
 const run = third()
 const queued = second.timings.spans.find((s: any) => s.stage === 'queue')
 assert.ok(run.created >= queued.end, 'the builder starts after the waiting run got the repository')
 assert.equal('hold' in b, false)
 const launched = () => jobs.find(j => j.options.write && j.options.cwd === run.dir)
 await until(launched, 'the third builder to run')
 launched()?.finish('DONE')
 await until(() => ![first, second, run].some(item => item.live), 'the merges to end')
 assert.equal(run.status, 'Succeeded', run.result)
 assert.deepEqual(merged(), names(first, second, run))
})

const levels = ['low', 'medium', 'high', 'xhigh', 'max']
const effort = {
 enabled: true,
 table: {'routine-review': 'medium', implementation: 'high', qa: 'high', architecture: 'max', 'sensitive-review': 'max'},
 sensitivePaths: ['büro']
}
const astra = 'gpt-6.3-astra'
const sol = 'gpt-6.3-sol'

// Merges in verified mode and returns helpers for the reviews of a builder run.
function reviewed(f: ReturnType<typeof fixture>) {
 Object.assign(f.b, {mode: 'verified', check: 'echo OK', autoRepair: true, retries: 3})
 const agents = () => f.jobs.filter(j => !j.options.write)
 const children = (run: any) => f.b.runs.filter((r: any) => r.parentRun === run.id)
 // Waits for the only review of the run and returns its agent and record.
 async function review(run: any) {
  await until(() => agents().length || !run.live, 'the review')
  assert.equal(run.live, true, run.result)
  assert.equal(agents().length, 1)
  assert.equal(children(run).length, 1)
  return {agent: agents()[0], child: children(run)[0]}
 }
 return {agents, children, review}
}

// Review runs only after a real configured check, so the cases below need the Windows sandbox.
test('nested sandbox: a change under a configured sensitive path raises a lower pinned Reviewer', windows, async t => {
 // Git lists this folder name with octal escapes.
 const f = fixture(t, {folder: 'büro', choices: [{name: astra, levels}]})
 const {send, build, merged, names} = f
 const {review} = reviewed(f)
 await send('delivery', {settings: {effort}})
 await send('workerModel', {profile: 'Reviewer', model: astra, effort: 'low'})
 const {run, job} = await build('change')
 assert.equal(job.options.effort, 'high')
 assert.deepEqual(run.route, {rule: 'implementation', source: 'adaptive', effort: 'high'})
 job.finish('DONE')
 const {agent, child} = await review(run)
 assert.deepEqual([agent.options.model, agent.options.effort], [astra, 'max'])
 assert.deepEqual(child.route, {rule: 'sensitive-review', source: 'pin', effort: 'max', floor: 'max', sensitive: ['configured']})
 assert.equal(child.teamId, run.teamId)
 agent.finish('Checked\nAPPROVE')
 await until(() => !run.live, 'the merge to end')
 assert.equal(run.status, 'Succeeded', run.result)
 assert.equal(run.reviewStatus, 'passed')
 assert.deepEqual(merged(), names(run))
})

test('nested sandbox: a task review level raises a routine change', windows, async t => {
 const f = fixture(t, {choices: [{name: astra, levels}]})
 const {send, build, merged, names} = f
 const {review} = reviewed(f)
 await send('delivery', {settings: {effort}})
 const {run, job} = await build('change', {review: 'max'})
 job.finish('DONE')
 const {agent, child} = await review(run)
 assert.equal(agent.options.effort, 'max')
 assert.deepEqual(child.route, {rule: 'routine-review', source: 'adaptive', effort: 'max', floor: 'max'})
 agent.finish('Checked\nAPPROVE')
 await until(() => !run.live, 'the merge to end')
 assert.equal(run.status, 'Succeeded', run.result)
 assert.deepEqual(merged(), names(run))
})

test('nested sandbox: an unmet review level blocks without a reviewer until the current team offers one', windows, async t => {
 const f = fixture(t, {
  choices: [
   {name: astra, levels: ['low', 'medium', 'high']},
   {name: sol, levels}
  ]
 })
 const {b, c, git, send, build, merged, names, step} = f
 const {agents, children, review} = reviewed(f)
 await send('delivery', {settings: {effort}})
 const initial = git('rev-parse', 'HEAD')
 const {run, job} = await build('change', {sensitive: true})
 job.finish('DONE')
 await until(() => !run.live, 'the merge to stop')
 assert.equal(run.status, 'Needs review')
 assert.equal(run.checkStatus, 'passed')
 assert.equal(run.reviewStatus, 'blocked')
 assert.match(run.result, /needs an independent review at max effort or higher, but no Reviewer .* offers it\. Sensitive areas: configured\./)
 assert.equal(step(run).status, 'Needs review')
 assert.ok(!step(run).retryAt && !b.auto.includes(run.task))
 c.monitor()
 assert.equal(run.live, false, 'the builder is not sent back')
 assert.equal(agents().length, 0)
 assert.equal(children(run).length, 0)
 assert.equal(git('rev-parse', 'HEAD'), initial)
 // Only the team the builder did not start with has a Reviewer that can take the change.
 await send('workerModel', {profile: 'Reviewer', model: sol, effort: 'low'})
 await send('retryMerge', {id: run.id})
 const {agent, child} = await review(run)
 assert.deepEqual([agent.options.model, agent.options.effort], [sol, 'max'])
 assert.deepEqual(child.route, {rule: 'sensitive-review', source: 'pin', effort: 'max', floor: 'max', sensitive: ['configured']})
 assert.notEqual(child.teamId, run.teamId)
 agent.finish('Checked\nAPPROVE')
 await until(() => !run.live, 'the retried merge to end')
 assert.equal(run.status, 'Succeeded', run.result)
 assert.deepEqual(merged(), names(run))
})

test('nested sandbox: without adaptive effort the Reviewer of the original team reviews at its own effort', windows, async t => {
 const f = fixture(t, {
  choices: [
   {name: astra, levels},
   {name: sol, levels}
  ]
 })
 const {send, build, merged, names} = f
 const {review} = reviewed(f)
 await send('workerModel', {profile: 'Reviewer', model: astra, effort: 'medium'})
 const {run, job} = await build('change', {review: 'max', sensitive: true})
 await send('workerModel', {profile: 'Reviewer', model: sol, effort: 'high'})
 job.finish('DONE')
 const {agent, child} = await review(run)
 assert.deepEqual([agent.options.model, agent.options.effort], [astra, 'medium'])
 assert.equal(child.teamId, run.teamId)
 for (const item of [run, child]) assert.equal('route' in item, false)
 agent.finish('Checked\nAPPROVE')
 await until(() => !run.live, 'the merge to end')
 assert.equal(run.status, 'Succeeded', run.result)
 assert.deepEqual(merged(), names(run))
})

test('nested sandbox: a timed-out review is not a rejection and Retry merge requests a new one', windows, async t => {
 const {b, c, git, jobs, send, build, merged, names, step} = fixture(t)
 Object.assign(b, {mode: 'verified', check: 'echo OK', autoRepair: true, retries: 3})
 await send('delivery', {settings: {timeouts}})
 const initial = git('rev-parse', 'HEAD')
 const {run, job} = await build('change')
 const reviewers = () => jobs.filter(j => !j.options.write)
 job.finish('DONE')
 await until(() => reviewers().length === 1 || !run.live, 'the first review')
 assert.equal(run.live, true, run.result)
 const child = b.runs.find((r: any) => r.parentRun === run.id)
 child.time -= 60_000 * (timeouts.reviewMinutes + 1)
 c.monitor()
 await until(() => !run.live, 'the review bound to end the merge')
 assert.equal(child.status, 'Blocked')
 assert.equal(run.status, 'Needs review')
 assert.equal(run.checkStatus, 'passed')
 assert.equal(run.reviewStatus, 'timeout')
 assert.match(run.result, /Review time limit reached\. Retry the merge to request a new review\.$/)
 assert.equal(step(run).status, 'Needs review')
 assert.ok(!step(run).retryAt && !b.auto.includes(run.task))
 assert.equal(git('rev-parse', 'HEAD'), initial)
 await send('retryMerge', {id: run.id})
 await until(() => reviewers().length === 2 || !run.live, 'the second review')
 assert.equal(run.live, true, run.result)
 reviewers()[1].finish('Checked\nAPPROVE')
 await until(() => !run.live, 'the approved merge to end')
 assert.equal(run.status, 'Succeeded', run.result)
 assert.equal(run.reviewStatus, 'passed')
 assert.deepEqual(merged(), names(run))
})

// Verified merging with these delivery settings. A fake check records the commits it ran on, so only a case with sandbox set
// needs the real one. verdict replaces the passing result of the fake check.
async function verified(t: TestContext, settings: object, {sandbox = false, verdict}: {sandbox?: boolean; verdict?: Runner} = {}) {
 const checks: string[] = []
 const runner: Runner = async (cwd, command, signal) => {
  checks.push(commitOf(cwd))
  return verdict ? verdict(cwd, command, signal) : 'OK'
 }
 const f = fixture(t, sandbox ? {} : {runner})
 const {b, git, jobs, send, build, enqueue, place} = f
 Object.assign(b, {mode: 'verified', check: 'echo OK', autoRepair: false})
 await send('delivery', {settings})
 const head = () => git('rev-parse', 'HEAD')
 const whole = (job: Job) => job.options.prompt.includes('combines the changes of several builders')
 // Every review so far with its run, and those that still wait for an answer. A review works in a worktree of its own.
 const reviews = () => jobs.filter(j => !j.options.write).map(job => ({job, child: b.runs.find((r: any) => r.dir === job.options.cwd)}))
 const open = () => reviews().filter(({child}) => child.live)
 async function pending(run: any, batch: boolean, past: string[]) {
  const found = () => open().find(({job, child}) => child.parentRun === run.id && whole(job) === batch && !past.includes(child.id))
  await until(() => found() || !run.live, 'a review')
  const item = found()
  assert.ok(item, run.result)
  const {job, child} = item
  const answer = async (text: string) => {
   job.finish(text)
   await until(() => !child.live, 'the review to end')
  }
  return {
   child,
   job,
   prompt: job.options.prompt,
   commit: commitOf(job.options.cwd),
   approve: () => answer('Checked\nAPPROVE'),
   reject: () => answer('Broken\nCHANGES_REQUESTED')
  }
 }
 // The open review of a builder's own change. Reviews in past belong to an earlier candidate.
 const review = (run: any, past: string[] = []) => pending(run, false, past)
 const batchReview = (run: any, past: string[] = []) => pending(run, true, past)
 // A first builder in review keeps the train busy until all the others are queued.
 async function lead() {
  const {run, job} = await build('lead')
  job.finish('DONE')
  await review(run)
  return run
 }
 // Stopping that first builder then starts one round with all the others, in queue order.
 async function lineup(...titles: string[]) {
  const first = await lead()
  const runs: any[] = []
  for (const title of titles) runs.push(await enqueue(title))
  assert.deepEqual(
   runs.map(run => place(run)),
   runs.map((_, index) => ['integration-queue', index + 1, runs.length])
  )
  checks.length = 0
  await send('stop', {id: first.id})
  await until(() => !first.live, 'the first builder to leave')
  assert.equal(first.status, 'Stopped')
  return runs
 }
 const ended = (runs: any[]) => until(() => !runs.some(run => run.live), 'the merges to end')
 return {...f, checks, head, reviews, open, review, batchReview, lead, lineup, ended}
}

test('parallel reviews run together and land in queue order on exactly the reviewed commits', windows, async t => {
 const {b, git, checks, head, open, review, lineup, ended, merged, names} = await verified(t, {review: {parallel: 3}})
 const base = head()
 const runs = await lineup('first', 'second', 'third')
 const items = await Promise.all(runs.map(run => review(run)))
 assert.equal(open().length, 3)
 assert.equal(head(), base)
 const seen = items.map(item => item.commit)
 for (const item of items.toReversed()) {
  assert.equal(head(), base, 'nothing lands before the first builder is approved')
  await item.approve()
  await delay(100)
 }
 await ended(runs)
 for (const run of runs) {
  assert.equal(run.status, 'Succeeded', run.result)
  assert.deepEqual([run.checkStatus, run.reviewStatus], ['passed', 'passed'])
  assert.equal('wait' in run, false)
 }
 assert.deepEqual(merged(), names(...runs))
 assert.deepEqual(
  runs.map(run => run.merge),
  seen
 )
 assert.deepEqual(
  seen.map(commit => git('rev-parse', commit + '^1')),
  [base, seen[0], seen[1]]
 )
 assert.equal(head(), seen[2])
 assert.deepEqual(checks.toSorted(), seen.toSorted())
 const record = b.batches.at(-1)
 assert.deepEqual([record.mode, record.status, record.base, record.tip], ['each', 'advanced', base, seen[2]])
 assert.deepEqual(
  record.runs,
  runs.map(run => run.id)
 )
 for (const run of runs) assert.equal(run.batch, record.id)
 // The round of the stopped first builder ended without landing anything.
 assert.equal(b.batches[0].status, 'stale')
})

test('a batch lands with one check, a review per member, one batch review and one publication', windows, async t => {
 const f = await verified(t, {review: {parallel: 3}, batch: {enabled: true, max: 4}})
 const {b, git, checks, head, reviews, review, batchReview, lineup, ended, merged, names} = f
 // The repository has no remote, so the push fails before it could reach a network.
 b.publishing = {url: 'https://github.com/example/sample', branch: 'main', enabled: true, deploy: false}
 const base = head()
 const runs = await lineup('first change', 'second change', 'third change')
 const items = await Promise.all(runs.map(run => review(run)))
 const tip = items[2].commit
 assert.deepEqual(checks, [tip])
 for (const item of items) await item.approve()
 const combined = await batchReview(runs[2])
 assert.equal(head(), base, 'nothing lands before the batch review')
 assert.equal(combined.commit, tip)
 assert.ok(combined.prompt.includes('git diff ' + base + ' HEAD'))
 for (const title of ['first change', 'second change', 'third change']) assert.ok(combined.prompt.includes(title))
 await combined.approve()
 await ended(runs)
 for (const run of runs) assert.equal(run.status, 'Succeeded', run.result)
 assert.deepEqual(merged(), names(...runs))
 assert.deepEqual(
  runs.map(run => run.merge),
  items.map(item => item.commit)
 )
 assert.equal(head(), tip)
 assert.equal(git('reflog', 'show', '--format=%H', 'main').split('\n').length, 2, 'the branch moved once')
 assert.deepEqual(checks, [tip])
 // One review belongs to the stopped first builder.
 assert.equal(reviews().length, 5)
 assert.equal(b.publications.length, 1)
 const [{at, ...publication}] = b.publications
 assert.equal(typeof at, 'number')
 assert.deepEqual(publication, {tip, base, branch: 'main', push: 'failed', release: 'skipped'})
 assert.match(b.publishStatus, /could not be confirmed/)
 const record = b.batches.at(-1)
 assert.deepEqual([record.mode, record.status, record.base, record.tip], ['tip', 'advanced', base, tip])
})

test('a commit made on the target during review is kept and the candidates are built and reviewed again', windows, async t => {
 const {b, git, checks, head, review, lineup, ended, merged, names} = await verified(t, {review: {parallel: 2}})
 const root = b.root
 const runs = await lineup('first', 'second')
 const old = await Promise.all(runs.map(run => review(run)))
 fs.writeFileSync(path.join(root, 'direct.txt'), 'direct\n')
 git('add', 'direct.txt')
 git('commit', '-qm', 'Direct')
 const direct = head()
 await old[0].approve()
 const past = old.map(item => item.child.id)
 const items = await Promise.all(runs.map(run => review(run, past)))
 assert.equal(head(), direct, 'the old approval does not move the branch')
 // The review of the second candidate was withdrawn. That is not a failure of the reviewer.
 assert.equal(old[1].child.status, 'Stopped')
 assert.equal('failure' in old[1].child, false)
 const seen = items.map(item => item.commit)
 for (const item of old) assert.ok(!seen.includes(item.commit))
 for (const commit of seen) assert.ok(checks.includes(commit), 'each new candidate is checked again')
 for (const item of items) await item.approve()
 await ended(runs)
 for (const run of runs) assert.equal(run.status, 'Succeeded', run.result)
 assert.deepEqual(
  runs.map(run => run.merge),
  seen
 )
 assert.equal(git('rev-parse', seen[0] + '^1'), direct)
 assert.equal(git('show', 'HEAD:direct.txt'), 'direct')
 assert.deepEqual(merged(), names(...runs))
})

test('a rejected member needs review and never lands while the others do', windows, async t => {
 const {b, git, review, lineup, ended, merged, names, step} = await verified(t, {review: {parallel: 3}})
 const runs = await lineup('first', 'second', 'third')
 const [first, second, third] = runs
 const items = await Promise.all(runs.map(run => review(run)))
 await items[1].reject()
 await until(() => !second.live, 'the rejected builder to leave')
 assert.equal(second.status, 'Needs review')
 assert.deepEqual([second.checkStatus, second.reviewStatus], ['passed', 'failed'])
 assert.match(second.result, /Reviewer requested changes\./)
 assert.equal(second.failure.kind, 'verification')
 assert.equal(step(second).status, 'Needs review')
 assert.ok(!step(second).retryAt && !b.auto.includes(second.task))
 await items[0].approve()
 // The third candidate contained the rejected change, so it is built and reviewed again without it.
 const again = await review(third, [items[2].child.id])
 assert.notEqual(again.commit, items[2].commit)
 await again.approve()
 await ended(runs)
 for (const run of [first, third]) assert.equal(run.status, 'Succeeded', run.result)
 assert.equal(first.merge, items[0].commit)
 assert.equal(third.merge, again.commit)
 assert.equal(git('rev-parse', third.merge + '^1'), first.merge)
 assert.deepEqual(merged(), names(first, third))
 const files = git('ls-tree', '--name-only', 'HEAD').split('\n')
 assert.deepEqual(files.toSorted(), ['item.txt', first.id + '.txt', third.id + '.txt'].toSorted())
 assert.ok(fs.existsSync(path.join(second.dir, second.id + '.txt')))
})

// The Reviewer's own wording must not decide how its verdict is recorded.
const objection = {
 answer: 'The new message says permission denied after a rate limit, and a timeout is never reported.\nCHANGES_REQUESTED',
 kind: 'verification',
 summary: 'Verification failed: The independent review requested changes.',
 recovery: ['rerun-checks', 'inspect']
}
const denial = {
 error: 'Claude Code was denied a required permission. Review the assignment locally.',
 kind: 'permission',
 summary: 'A sandbox or permission check blocked a required action.',
 recovery: ['request-approval', 'inspect']
}
const train = {review: {parallel: 2}}
type ReviewEnd = {title: string; settings: object; answer?: string; error?: string; declined?: boolean; kind: string; summary: string; recovery: string[]}
const reviewEnds: ReviewEnd[] = [
 {title: 'requested changes in a single merge', settings: {}, ...objection},
 {title: 'requested changes in the train', settings: train, ...objection},
 {title: 'requested changes after a declined permission request', settings: {}, declined: true, ...objection},
 {title: 'was denied a permission in a single merge', settings: {}, ...denial},
 {title: 'was denied a permission in the train', settings: train, ...denial},
 {
  title: 'reached the provider rate limit',
  settings: {},
  error: 'API Error: 429 rate limit reached',
  kind: 'provider',
  summary: 'The provider rate limit was reached before the run could finish.',
  recovery: ['retry', 'inspect']
 },
 {
  title: 'failed for an unknown reason',
  settings: {},
  error: 'Agent returned no report',
  kind: 'unknown',
  summary: 'The run failed for a reason that could not be classified.',
  recovery: ['inspect', 'retry']
 }
]
for (const {title, settings, answer, error, declined, kind, summary, recovery: options} of reviewEnds)
 test('the review run records why it ended and the builder is repaired as before: ' + title, windows, async t => {
  const {b, head, build, review, merged, step} = await verified(t, settings)
  Object.assign(b, {autoRepair: true, retries: 3})
  const base = head()
  const {run, job} = await build('change')
  job.finish('DONE')
  const {child, job: reviewer} = await review(run)
  if (declined) reviewer.options.onEvent({type: 'info', text: 'Declined a permission request outside the project.'})
  if (answer) reviewer.finish(answer)
  else reviewer.fail(error ?? '')
  // Only the train asks once more, and only when there was no answer. The second failure is final.
  const repeated = settings === train && !answer
  if (repeated) (await review(run, [child.id])).job.fail(error ?? '')
  await until(() => !run.live, 'the merge to end')
  assert.equal(b.runs.filter((r: any) => r.parentRun === run.id).length, repeated ? 2 : 1)
  const result = answer ? 'Reviewer requested changes.\n' + answer : error
  assert.deepEqual([child.live, child.status, child.result], [false, 'Blocked', result])
  assert.deepEqual([child.failure.kind, child.failure.summary], [kind, summary])
  assert.deepEqual(
   child.failure.recovery.map((x: any) => [x.id, x.automatic]),
   options.map(id => [id, false])
  )
  assert.equal('reviewStatus' in child, false)
  // The builder run, its task and the automatic repair do not depend on why the review ended.
  assert.deepEqual([run.status, run.checkStatus, run.reviewStatus], ['Needs review', 'passed', 'failed'])
  assert.equal(run.result, 'DONE\n' + result)
  assert.deepEqual([run.failure.kind, run.failure.summary], ['verification', objection.summary])
  assert.deepEqual([step(run).status, step(run).retryRun], ['Retrying', run.id])
  assert.ok(step(run).retryAt && b.auto.includes(run.task))
  assert.equal(head(), base)
  assert.deepEqual(merged(), [])
 })

// Merges a project with one locked dependency. The fake install writes it into the worktree it runs in and records that folder.
// The project does not ignore node_modules. outcome receives the number of installs so far and can replace the passing result.
const dependency = path.join('node_modules', 'ms', 'index.js')
type Install = (count: number, signal?: AbortSignal) => Promise<string>
async function dependent(t: TestContext, settings: object, outcome: Install = async () => 'installed') {
 const installs: string[] = []
 const verdict: Runner = async (cwd, command, signal) => {
  if (command !== ci) return 'OK'
  installs.push(cwd)
  fs.mkdirSync(path.join(cwd, path.dirname(dependency)), {recursive: true})
  fs.writeFileSync(path.join(cwd, dependency), 'module.exports = 1\n')
  return outcome(installs.length, signal)
 }
 const f = await verified(t, settings, {verdict})
 const {b, git, jobs} = f
 const manifest = {name: 'sample', version: '1.0.0', dependencies: {ms: '2.1.3'}}
 const packages = {'': manifest, 'node_modules/ms': {version: '2.1.3', resolved: 'https://registry.npmjs.org/ms/-/ms-2.1.3.tgz'}}
 fs.writeFileSync(path.join(b.root, 'package.json'), JSON.stringify(manifest))
 fs.writeFileSync(path.join(b.root, 'package-lock.json'), JSON.stringify({name: 'sample', version: '1.0.0', lockfileVersion: 3, packages}))
 git('add', 'package.json', 'package-lock.json')
 git('commit', '-qm', 'Dependency')
 b.setup = ci
 const children = (run: any) => b.runs.filter((r: any) => r.parentRun === run.id)
 // Whether an open review had the dependencies in its own working directory when its agent started.
 const prepared = ({job}: {job: Job}) => job.files.includes('node_modules') && fs.existsSync(path.join(job.options.cwd, dependency))
 const worktrees = () => git('worktree', 'list', '--porcelain').match(/^worktree /gm)?.length
 const checkouts = () => jobs.filter(j => !j.options.write && fs.existsSync(j.options.cwd))
 return {...f, installs, children, prepared, worktrees, checkouts}
}

test('every review of the train starts with the prepared dependencies and leaves nothing of them behind', windows, async t => {
 const f = await dependent(t, {review: {parallel: 3}, batch: {enabled: true, max: 4}})
 const {build, review, batchReview, lineup, ended, children, prepared, worktrees, checkouts, merged, names} = f
 const runs = await lineup('first', 'second')
 const items = await Promise.all(runs.map(run => review(run)))
 for (const item of items) assert.ok(prepared(item), 'a member review')
 const {install} = runs[0]
 assert.equal(install.source, 'npm')
 for (const item of items) await item.approve()
 const combined = await batchReview(runs[1])
 assert.ok(prepared(combined), 'the batch review')
 await combined.approve()
 await ended(runs)
 const {run: single, job} = await build('single')
 job.finish('DONE')
 const item = await review(single)
 assert.ok(prepared(item), 'the review of a single member')
 await item.approve()
 await ended([single])
 for (const run of [...runs, single]) {
  assert.equal(run.status, 'Succeeded', run.result)
  assert.equal(run.warning, undefined)
 }
 // The members share the record of their combined check. A review checkout neither replaces it nor has one of its own.
 for (const run of runs) assert.equal(run.install, install)
 for (const child of [...runs, single].flatMap(children)) assert.equal('install' in child, false)
 assert.deepEqual(merged(), names(...runs, single))
 assert.deepEqual(checkouts(), [])
 assert.equal(worktrees(), 2, 'the project and the builder that was stopped first')
})

test('a review that failed once without a verdict is repeated and the change lands after the new run approves', windows, async t => {
 const {head, build, review, children, prepared, worktrees, checkouts, merged, names} = await dependent(t, {review: {parallel: 2}})
 const base = head()
 const {run, job} = await build('change')
 job.finish('DONE')
 const first = await review(run)
 first.job.fail(denial.error)
 const second = await review(run, [first.child.id])
 assert.equal(second.commit, first.commit)
 assert.notEqual(second.job.options.cwd, first.job.options.cwd)
 assert.equal(fs.existsSync(first.job.options.cwd), false)
 assert.ok(prepared(second))
 assert.equal(run.reviewStatus, 'running')
 assert.equal(head(), base, 'nothing lands before the new run approves')
 await second.approve()
 await until(() => !run.live, 'the merge to end')
 assert.equal(run.status, 'Succeeded', run.result)
 assert.equal(run.merge, second.commit)
 assert.deepEqual(
  children(run).map((r: any) => [r.id, r.status]),
  [
   [second.child.id, 'Succeeded'],
   [first.child.id, 'Blocked']
  ]
 )
 assert.equal(first.child.result, denial.error)
 assert.deepEqual(merged(), names(run))
 assert.deepEqual(checkouts(), [])
 assert.equal(worktrees(), 1)
})

test('a repeated review keeps its slot, for a member and for the whole batch', windows, async t => {
 // Without a review section the reviews run one at a time.
 const {open, review, batchReview, lineup, ended, merged, names} = await verified(t, {batch: {enabled: true, max: 2}})
 const runs = await lineup('first', 'second')
 const item = await review(runs[0])
 item.job.fail(denial.error)
 const again = await review(runs[0], [item.child.id])
 assert.deepEqual(
  open().map(({child}) => child.id),
  [again.child.id]
 )
 assert.equal(runs[1].wait?.reason, 'review-slot')
 await again.approve()
 await (await review(runs[1])).approve()
 const combined = await batchReview(runs[1])
 combined.job.fail(denial.error)
 const repeated = await batchReview(runs[1], [combined.child.id])
 assert.equal(repeated.prompt, combined.prompt)
 await repeated.approve()
 await ended(runs)
 for (const run of runs) assert.equal(run.status, 'Succeeded', run.result)
 assert.deepEqual(merged(), names(...runs))
})

test('a failed preparation ends the review without a verdict and leaves nothing behind', windows, async t => {
 // The builder and the configured check install first. The third install belongs to the review.
 const outcome: Install = async count => {
  if (count === 3) throw Error('The install is broken')
  return 'installed'
 }
 const {b, build, reviews, review, children, prepared, worktrees, merged, names} = await dependent(t, {review: {parallel: 2}}, outcome)
 const {run, job} = await build('change')
 job.finish('DONE')
 const item = await review(run)
 assert.ok(prepared(item))
 assert.equal(reviews().length, 1, 'no reviewer starts without its dependencies')
 const [latest, failed] = children(run)
 assert.equal(latest.id, item.child.id)
 assert.deepEqual([failed.status, failed.result], ['Blocked', 'The install is broken'])
 assert.equal(fs.existsSync(failed.dir), false)
 await item.approve()
 await until(() => !run.live, 'the merge to end')
 assert.equal(run.status, 'Succeeded', run.result)
 assert.equal(run.warning, undefined)
 assert.equal(b.runs.length, 3)
 assert.deepEqual(merged(), names(run))
 assert.equal(worktrees(), 1)
})

test('a withdrawn review is not repeated and leaves no worktree behind', windows, async t => {
 const f = await dependent(t, {review: {parallel: 2}})
 const {review, lineup, ended, children, worktrees, checkouts, merged, names} = f
 const runs = await lineup('first', 'second')
 const [first, second] = runs
 const [rejected, old] = await Promise.all(runs.map(run => review(run)))
 // The second candidate contains the rejected change, so its review is no longer needed.
 await rejected.reject()
 const next = await review(second, [old.child.id])
 assert.notEqual(next.commit, old.commit)
 await next.approve()
 await ended(runs)
 assert.equal(second.status, 'Succeeded', second.result)
 assert.deepEqual(
  children(second).map((r: any) => [r.id, r.status]),
  [
   [next.child.id, 'Succeeded'],
   [old.child.id, 'Stopped']
  ]
 )
 assert.equal(children(first).length, 1)
 assert.deepEqual(merged(), names(second))
 assert.deepEqual(checkouts(), [])
 assert.equal(worktrees(), 3, 'the project, the rejected builder and the one that was stopped first')
})

test('stopping a member also stops the preparation of its review and leaves no worktree behind', windows, async t => {
 let ended = false
 const outcome: Install = async (count, signal) => {
  if (count < 3) return 'installed'
  await new Promise<void>(resolve => signal?.addEventListener('abort', () => resolve(), {once: true}))
  // A real install also needs some time to end after it was cancelled.
  await delay(200)
  ended = true
  throw Error('Check cancelled')
 }
 const {installs, send, build, reviews, children, worktrees, merged} = await dependent(t, {review: {parallel: 2}}, outcome)
 const {run, job} = await build('change')
 job.finish('DONE')
 await until(() => installs.length === 3 || !run.live, 'the preparation')
 assert.equal(run.live, true, run.result)
 await send('stop', {id: run.id})
 await until(() => !run.live, 'the builder to leave')
 assert.equal(ended, true, 'the run waits for the preparation')
 assert.equal(run.status, 'Stopped')
 assert.equal(run.warning, undefined)
 assert.equal(installs.length, 3)
 assert.equal(reviews().length, 0, 'no reviewer starts')
 assert.equal(children(run).length, 1)
 assert.equal(children(run)[0].live, false)
 assert.equal(fs.existsSync(installs[2]), false)
 assert.equal(worktrees(), 2, 'the project and the builder')
 assert.deepEqual(merged(), [])
})

type Reviewing = {f: Verified; item: Awaited<ReturnType<Verified['review']>>}
for (const [what, status, end] of [
 [
  'reached its time limit',
  'timeout',
  ({f, item}) => {
   item.child.time -= 60_000 * (timeouts.reviewMinutes + 1)
   f.c.monitor()
  }
 ],
 [
  'failed when the token limit of the project was reached',
  'failed',
  ({f, item}) => {
   Object.assign(f.b, {budget: 1, used: 1})
   item.job.fail(denial.error)
  }
 ]
] satisfies [string, string, (reviewing: Reviewing) => void][])
 test('a review of the train is not repeated after it ' + what, windows, async t => {
  const f = await verified(t, {review: {parallel: 2}, timeouts})
  const {run, job} = await f.build('change')
  job.finish('DONE')
  const item = await f.review(run)
  end({f, item})
  await until(() => !run.live, 'the merge to end')
  assert.deepEqual([run.status, run.reviewStatus, item.child.status], ['Needs review', status, 'Blocked'])
  assert.equal(f.reviews().length, 1)
  assert.equal(f.b.runs.length, 2)
  assert.deepEqual(f.merged(), [])
 })

test('without the settings one reviewer works in the checked candidate and is not repeated', windows, async t => {
 const {b, installs, build, reviews, review, children, prepared, checkouts, merged} = await dependent(t, {})
 assert.equal('delivery' in b, false)
 const {run, job} = await build('change')
 job.finish('DONE')
 const item = await review(run)
 assert.ok(prepared(item))
 // One install is for the builder and one for the candidate.
 assert.equal(installs.length, 2)
 assert.equal(item.job.options.cwd, installs[1])
 item.job.fail(denial.error)
 await until(() => !run.live, 'the merge to end')
 assert.deepEqual([run.status, run.checkStatus, run.reviewStatus], ['Needs review', 'passed', 'failed'])
 assert.equal(reviews().length, 1)
 assert.equal(children(run).length, 1)
 assert.equal(installs.length, 2)
 assert.deepEqual(checkouts(), [])
 assert.deepEqual(merged(), [])
})

test('a stopped member leaves the train at once and the next one moves up', windows, async t => {
 const {send, enqueue, review, lead, ended, merged, names, place, step} = await verified(t, {review: {parallel: 2}})
 const first = await lead()
 const second = await enqueue('second')
 const third = await enqueue('third')
 assert.deepEqual(place(third), ['integration-queue', 2, 2])
 await send('stop', {id: second.id})
 await until(() => !second.live, 'the stopped builder to leave')
 assert.equal(second.status, 'Stopped')
 assert.match(second.result, /Stopped by operator$/)
 assert.equal('failure' in second, false)
 assert.equal('wait' in second, false)
 assert.equal(step(second).status, 'Stopped')
 // Staging commits the builder's work first, so a missing commit shows that it never began.
 assert.equal(second.commit, undefined)
 assert.equal(first.live, true)
 assert.deepEqual(place(third), ['integration-queue', 1, 1])
 await (await review(first)).approve()
 await (await review(third)).approve()
 await ended([first, third])
 assert.deepEqual(merged(), names(first, third))
})

test('a failed combined check splits the batch, so only the change that breaks it needs review', windows, async t => {
 // Each builder adds one file beside the initial one. The check fails as soon as two of them come together.
 const verdict: Runner = async cwd => {
  if (fs.readdirSync(cwd).filter(name => name.endsWith('.txt')).length > 2) throw Error('Two changes do not work together')
  return 'OK'
 }
 const f = await verified(t, {batch: {enabled: true, max: 2}}, {verdict})
 const {b, checks, head, reviews, review, lineup, ended, merged, names} = f
 const runs = await lineup('first', 'second')
 const [first, second] = runs
 const item = await review(first)
 assert.equal(checks.length, 2, 'the combined check and the check of the first half')
 await item.approve()
 await ended(runs)
 assert.equal(first.status, 'Succeeded', first.result)
 assert.equal(first.merge, item.commit)
 assert.equal(second.status, 'Needs review')
 assert.equal(second.checkStatus, 'failed')
 assert.match(second.result, /Two changes do not work together/)
 assert.equal(checks.length, 3)
 // The other review belongs to the stopped first builder. Nothing that failed its check was reviewed.
 assert.equal(reviews().length, 2)
 assert.equal(head(), first.merge)
 assert.deepEqual(merged(), names(first))
 assert.deepEqual(
  b.batches.map((record: any) => record.status),
  ['stale', 'split', 'advanced', 'rejected']
 )
})

test('a shutdown keeps a run active until its check has ended and its candidate worktree is gone', windows, async t => {
 let ended = false
 // A real check also needs some time to end after it was cancelled.
 const verdict: Runner = async (_cwd, _command, signal) => {
  await new Promise<void>(resolve => signal?.addEventListener('abort', () => resolve(), {once: true}))
  await delay(500)
  ended = true
  throw Error('Check cancelled')
 }
 const {c, git, checks, head, build} = await verified(t, {review: {parallel: 2}}, {verdict})
 const base = head()
 const worktrees = () => git('worktree', 'list', '--porcelain').match(/^worktree /gm)?.length
 const {run, job} = await build('change')
 job.finish('DONE')
 await until(() => checks.length || !run.live, 'the check to start')
 assert.equal(run.live, true, run.result)
 assert.equal(worktrees(), 3, 'the project, the builder and the candidate')
 c.shutdown()
 assert.equal(c.active.size, 1)
 await until(() => !c.active.size, 'the run to end')
 assert.equal(ended, true, 'the run waits for its check')
 assert.equal(worktrees(), 2, 'the candidate worktree is removed')
 assert.equal(run.status, 'Stopped')
 assert.match(run.result, /Server shutting down$/)
 assert.ok(fs.existsSync(path.join(run.dir, run.id + '.txt')))
 assert.equal(head(), base)
})

test('a merge that cannot be staged does not repeat the failure of an earlier attempt', windows, async t => {
 let broken = true
 const verdict: Runner = async () => {
  if (broken) throw Error('The change is broken')
  return 'OK'
 }
 const {b, checks, head, send, build, review, merged, names, step} = await verified(t, {review: {parallel: 2}}, {verdict})
 const {run, job} = await build('change')
 job.finish('DONE')
 await until(() => !run.live, 'the check to fail')
 assert.equal(run.status, 'Needs review')
 assert.equal(run.checkStatus, 'failed')
 assert.match(run.result, /The change is broken/)
 broken = false
 // From here on a failed check would send the builder back.
 Object.assign(b, {autoRepair: true, retries: 3})
 const marker = path.join(b.root, '.git', 'MERGE_HEAD')
 fs.writeFileSync(marker, head() + '\n')
 await send('retryMerge', {id: run.id})
 await until(() => !run.live, 'the second attempt to end')
 assert.equal(run.status, 'Needs review')
 assert.match(run.result, /Finish the current Git operation first/)
 assert.doesNotMatch(run.result, /The change is broken/)
 for (const key of ['checkStatus', 'checkOutput', 'reviewStatus', 'conflicts']) assert.equal(key in run, false, key)
 assert.equal(step(run).status, 'Needs review')
 assert.ok(!step(run).retryAt && !b.auto.includes(run.task))
 assert.equal(checks.length, 1)
 fs.rmSync(marker)
 await send('retryMerge', {id: run.id})
 await (await review(run)).approve()
 await until(() => !run.live, 'the third attempt to end')
 assert.equal(run.status, 'Succeeded', run.result)
 assert.deepEqual(merged(), names(run))
})

test('without the settings the second review starts only after the first merge finished', windows, async t => {
 const {b, git, head, reviews, review, lead, enqueue, ended, merged, names} = await verified(t, {})
 const first = await lead()
 const second = await enqueue('second')
 await delay(200)
 assert.equal(reviews().length, 1)
 assert.equal(second.commit, undefined)
 await (await review(first)).approve()
 const next = await review(second)
 assert.equal(first.status, 'Succeeded', first.result)
 assert.equal(head(), first.merge)
 assert.equal(git('rev-parse', next.commit + '^1'), first.merge)
 await next.approve()
 await ended([second])
 assert.equal(second.status, 'Succeeded', second.result)
 assert.deepEqual(merged(), names(first, second))
 for (const key of ['batches', 'publications']) assert.equal(key in b, false, key)
 for (const run of [first, second]) assert.equal('batch' in run, false)
})

test('manual mode waits for approval although the settings are on', windows, async t => {
 const {b, checks, head, reviews, send, build, merged, names} = await verified(t, {review: {parallel: 3}, batch: {enabled: true, max: 4}})
 b.mode = 'manual'
 const base = head()
 const {run, job} = await build('change')
 job.finish('DONE')
 await until(() => !run.live, 'the candidate')
 assert.equal(run.status, 'Awaiting approval', run.result)
 assert.equal(head(), base)
 assert.equal(checks.length, 0)
 await send('approve', {id: run.id, candidate: run.candidate})
 await until(() => !run.live, 'the approved merge to end')
 assert.equal(run.status, 'Succeeded', run.result)
 assert.deepEqual(checks, [run.merge])
 assert.equal(reviews().length, 0)
 assert.equal('batches' in b, false)
 assert.deepEqual(merged(), names(run))
})

const recovery = {recovery: {resumeInterrupted: true}}
const publishing = {url: 'https://github.com/example/sample', branch: 'main', enabled: true, deploy: false}
type Verified = Awaited<ReturnType<typeof verified>>
type Change = (run: any, f: Verified, saved: any) => unknown

// Restarts Nexus while the change of a builder is under review. change edits the saved run and its board before the restart.
async function interruptReview(t: TestContext, change: Change = () => {}, settings: object = recovery) {
 const f = await verified(t, settings)
 const {run: old, job} = await f.build('change')
 job.finish('DONE')
 const {child} = await f.review(old)
 const base = f.head()
 const candidate: string = old.candidate
 const same = (r: any) => r.id === old.id
 const {b, c} = await f.crash(saved => change(saved.runs.find(same), f, saved))
 const reviewers = () => f.jobs.filter(j => !j.options.write)
 return {...f, b, c, base, candidate, reviewers, first: child.id, run: b.runs.find(same), task: b.tasks.find((s: any) => s.id === old.task)}
}
// What the branch looks like when Nexus stopped right after it moved.
const land: Change = (run, f) => f.git('merge', '-q', '--ff-only', run.candidate)
const manualOnly = (run: any) => run.failure.recovery.every((x: any) => x.automatic === false)

for (const [when, change] of [
 ['before it was recorded', land],
 [
  'and was recorded without finishing',
  (run, f, saved) => {
   land(run, f, saved)
   run.merge = run.candidate
  }
 ]
] satisfies [string, Change][]) {
 test('after a restart a merge that landed ' + when + ' completes its run and is not repeated', windows, async t => {
  const {b, c, jobs, head, merged, names, run, task, candidate} = await interruptReview(t, change)
  assert.equal(run.status, 'Succeeded', run.result)
  assert.equal(run.phase, 'Succeeded')
  assert.equal(run.merge, candidate)
  assert.equal(run.cleaned, true, run.warning)
  assert.equal(fs.existsSync(run.dir), false)
  assert.equal('failure' in run, false)
  assert.ok(run.result.endsWith('Recovered after restart: ' + candidate.slice(0, 10) + ' was already merged.'))
  assert.equal(task.status, 'Succeeded')
  c.monitor()
  assert.equal(head(), candidate)
  assert.deepEqual(merged(), names(run))
  assert.equal(jobs.length, 2, 'neither a builder nor a reviewer starts')
  // Nothing was scheduled, so the queue still waits for its owner.
  assert.deepEqual([b.paused, b.pausedBy], [true, 'restart'])
  assert.equal('publications' in b, false)
 })
}

test('after a restart an approved merge that landed is published once from its first parent', windows, async t => {
 const {b, run, base, candidate} = await interruptReview(t, (saved, f, board) => {
  land(saved, f, board)
  board.publishing = publishing
  // Nexus saves the approval with the reviewer's run before it notes it on the builder's.
  const child = board.runs.find((r: any) => r.parentRun === saved.id)
  Object.assign(child, {live: false, status: 'Succeeded'})
 })
 assert.equal(run.status, 'Succeeded', run.result)
 assert.equal(b.publications.length, 1)
 const [{at, ...publication}] = b.publications
 assert.equal(typeof at, 'number')
 // The repository has no remote, so the push fails before it could reach a network.
 assert.deepEqual(publication, {tip: candidate, base, branch: 'main', push: 'failed', release: 'skipped'})
})

test('after a restart a landed change without a recorded approval is not published', windows, async t => {
 const {b, run} = await interruptReview(t, (saved, f, board) => {
  land(saved, f, board)
  board.publishing = publishing
 })
 assert.equal(run.status, 'Succeeded', run.result)
 assert.equal('publications' in b, false)
 assert.match(b.publishStatus, /was not published/)
})

test('after a restart an approved merge behind the branch tip is not published and says why', windows, async t => {
 const {b, git, head, logs, run, candidate} = await interruptReview(t, (saved, f, board) => {
  land(saved, f, board)
  f.git('commit', '-q', '--allow-empty', '-m', 'Later')
  // With the configured origin only the moved branch keeps Nexus from publishing, and it does so before any network access.
  f.git('remote', 'add', 'origin', publishing.url)
  board.publishing = publishing
  saved.reviewStatus = 'passed'
 })
 assert.equal(run.status, 'Succeeded', run.result)
 assert.equal(run.merge, candidate)
 assert.equal(git('rev-parse', head() + '^1'), candidate)
 assert.equal('publications' in b, false)
 assert.ok(b.publishStatus.startsWith('Merged ' + candidate.slice(0, 10) + ' before the restart. The branch has moved on since'), b.publishStatus)
 assert.match(b.publishStatus, /The next verified merge or a release by you will include it\.$/)
 assert.equal(logs.filter(line => line === 'Git · ' + b.publishStatus).length, 1)
 assert.ok(!logs.some(line => line.includes('GitHub origin')))
})

test('after a restart members that landed together are recorded and published as one range', windows, async t => {
 const f = await verified(t, {review: {parallel: 2}, ...recovery})
 const {git, head, review, lineup, merged, names} = f
 const runs = await lineup('first', 'second')
 await Promise.all(runs.map(run => review(run)))
 const base = head()
 const candidates: string[] = runs.map(run => run.candidate)
 const [, tip] = candidates
 const members = (board: any) => runs.map(run => board.runs.find((r: any) => r.id === run.id))
 const {b} = await f.crash(saved => {
  git('merge', '-q', '--ff-only', tip)
  saved.publishing = publishing
  for (const run of members(saved)) run.reviewStatus = 'passed'
 })
 for (const run of members(b)) assert.equal(run.status, 'Succeeded', run.result)
 assert.deepEqual(
  members(b).map(run => run.merge),
  candidates
 )
 assert.equal(head(), tip)
 assert.deepEqual(merged(), names(...runs))
 assert.deepEqual(
  b.publications.map((p: any) => [p.tip, p.base]),
  [[tip, base]]
 )
})

test('after a restart committed work is integrated again with a new candidate and a new review', windows, async t => {
 const f = await interruptReview(t)
 const {b, c, jobs, checks, head, merged, names, reviewers, first, base, candidate, run, task} = f
 assert.equal(run.status, 'Interrupted')
 assert.deepEqual([task.status, task.retryRun, task.retryMerge], ['Retrying', run.id, true])
 assert.ok(task.retryAt > run.finished)
 for (const key of ['candidate', 'candidateBase', 'pending', 'checkStatus', 'checkOutput', 'reviewStatus']) assert.equal(key in run, false, key)
 assert.equal(b.paused, false)
 assert.equal('pausedBy' in b, false)
 assert.equal(jobs.length, 2)
 // Git stores whole seconds, so an equal candidate could otherwise be made again within the same one.
 await delay(1100)
 task.retryAt = Date.now() - 1
 c.monitor()
 assert.equal(run.live, true)
 assert.equal('retryMerge' in task, false)
 await until(() => reviewers().length === 2 || !run.live, 'the new review')
 assert.equal(run.live, true, run.result)
 const agent = reviewers()[1]
 const commit = commitOf(agent.options.cwd)
 assert.notEqual(commit, candidate)
 assert.deepEqual(checks, [candidate, commit])
 const child = b.runs.find((r: any) => r.parentRun === run.id && r.live)
 assert.notEqual(child.id, first)
 assert.equal(head(), base, 'nothing lands before the new review')
 agent.finish('Checked\nAPPROVE')
 await until(() => !run.live, 'the merge to end')
 assert.equal(run.status, 'Succeeded', run.result)
 assert.equal(run.merge, commit)
 assert.equal(head(), commit)
 assert.deepEqual(merged(), names(run))
 assert.equal(jobs.filter(j => j.options.write).length, 1, 'the builder gets no new turn')
 assert.deepEqual([task.status, task.attempts], ['Succeeded', 2])
})

test('a due retry of retained work waits for a live reader on its step without pausing the queue', windows, async t => {
 const {b, c, checks, logs, head, merged, names, reviewers, base, run, task} = await interruptReview(t)
 const send = async (op: string, fields: object) => c.handle({board, op, ...fields}) as Promise<any>
 const waiting = () => {
  assert.deepEqual([b.paused, 'pausedBy' in b], [false, false])
  assert.deepEqual([run.live, task.status, task.retryMerge, b.auto.includes(task.id)], [false, 'Retrying', true, true])
  assert.ok(!logs.some(line => line.startsWith('Scheduler')))
 }
 const {id} = await send('deploy', {id: task.id, profile: 'Researcher'})
 await until(() => reviewers().length === 2, 'the reader to start')
 const reader = b.runs.find((r: any) => r.id === id)
 assert.equal(reader.live, true)
 task.retryAt = Date.now() - 1
 c.monitor()
 waiting()
 await assert.rejects(send('retryMerge', {id: run.id}), /Task still active/)
 // The retry comes first in the queue, so the other step starts only if the retry is passed over.
 const {id: other} = await send('add', {title: 'other', profile: 'Researcher'})
 b.auto.push(other)
 c.monitor()
 await until(() => reviewers().length === 3, 'the other step to start')
 const step = b.tasks.find((s: any) => s.id === other)
 assert.equal(step.status, 'Running')
 waiting()
 reviewers()[2].finish('Findings')
 await until(() => step.status === 'Succeeded', 'the other step to end')
 c.monitor()
 waiting()
 assert.equal(reader.live, true)
 reviewers()[1].finish('Findings')
 await until(() => reviewers().length === 4, 'the new review')
 assert.equal(reader.live, false)
 assert.equal('retryMerge' in task, false)
 assert.equal(head(), base)
 reviewers()[3].finish('Checked\nAPPROVE')
 await until(() => !run.live, 'the merge to end')
 c.monitor()
 assert.equal(run.status, 'Succeeded', run.result)
 assert.equal(head(), run.merge)
 assert.deepEqual(merged(), names(run))
 assert.equal(checks.length, 2)
 assert.equal(reviewers().length, 4)
 assert.deepEqual([task.status, task.attempts, b.paused, 'pausedBy' in b], ['Succeeded', 2, false, false])
 assert.ok(!logs.some(line => line.startsWith('Scheduler')))
})

test('a due retry of retained work that is no longer available still pauses the queue', windows, async t => {
 const {b, c, logs, run, task} = await interruptReview(t)
 run.cleaned = true
 task.retryAt = Date.now() - 1
 c.monitor()
 assert.deepEqual([b.paused, b.pausedBy, run.live], [true, 'scheduler', false])
 assert.ok(logs.includes('Scheduler · No retained builder'))
})

test('the owner cannot resume a run while Nexus compares it with Git', windows, async t => {
 const {jobs, build, crash} = await verified(t, recovery)
 const {run: old} = await build('change')
 const same = (r: any) => r.id === old.id
 const {b} = await crash(undefined, async (restored, next) => {
  const examined = restored.runs.find(same)
  while (examined.phase !== PHASES.reconciling) {
   assert.ok(next.busy, 'the comparison ended unseen')
   await setImmediate()
  }
  await assert.rejects(next.handle({board, op: 'resume', id: old.id, text: 'Continue'}), /Nexus is still comparing this run with Git/)
  assert.equal(examined.live, false)
 })
 const run = b.runs.find(same)
 assert.equal(run.status, 'Interrupted')
 assert.equal(b.tasks.find((s: any) => s.id === old.task).status, 'Retrying', 'the comparison continues as usual')
 assert.equal(jobs.length, 1)
})

test('after a restart unfinished work continues in the same worktree', windows, async t => {
 const f = await verified(t, recovery)
 const {jobs, build, crash, head} = f
 const base = head()
 const {run: old} = await build('change')
 const {b, c} = await crash()
 const run = b.runs.find((r: any) => r.id === old.id)
 const task = b.tasks.find((s: any) => s.id === old.task)
 assert.deepEqual([task.status, task.retryRun, 'retryMerge' in task], ['Retrying', run.id, false])
 assert.equal(b.paused, false)
 task.retryAt = Date.now() - 1
 c.monitor()
 await until(() => jobs.length === 2 || !run.live, 'the resumed turn')
 assert.equal(run.live, true, run.result)
 assert.equal(jobs[1].options.write, true)
 assert.equal(jobs[1].options.cwd, old.dir)
 assert.match(jobs[1].options.prompt, /Nexus restarted while this assignment was running/)
 assert.equal(b.runs.length, 1)
 jobs[1].finish('BLOCKED')
 await until(() => !run.live, 'the resumed turn to end')
 assert.equal(run.status, 'Blocked')
 assert.equal(task.attempts, 2)
 assert.equal(head(), base)
})

test('after a restart a builder that was sent back continues instead of integrating its earlier commit', windows, async t => {
 const {task} = await interruptReview(t, run => {
  run.timings = {spans: [{stage: 'active', start: run.time, attempt: run.attempt}]}
 })
 assert.deepEqual([task.status, 'retryMerge' in task], ['Retrying', false])
})

for (const [what, change] of [
 ['a failed check', run => Object.assign(run, {checkStatus: 'failed'})],
 ['a rejected review', run => Object.assign(run, {reviewStatus: 'failed'})],
 ['a recorded conflict', run => Object.assign(run, {conflicts: ['item.txt']})],
 ['a missing worktree', (run, f) => f.git('worktree', 'remove', '--force', run.dir)],
 ['a worktree that left its branch', (run, f) => f.git('-C', run.dir, 'checkout', '-q', '--detach')],
 ['an operator stop', run => Object.assign(run, {stop: 'Stopped by operator'})]
] satisfies [string, Change][]) {
 test('after a restart an interrupted builder with ' + what + ' waits for inspection', windows, async t => {
  const {b, c, jobs, head, base, candidate, run, task} = await interruptReview(t, change)
  c.monitor()
  assert.deepEqual([run.status, task.status], ['Interrupted', 'Interrupted'])
  assert.ok(!task.retryAt && !b.auto.includes(task.id))
  assert.ok(manualOnly(run))
  assert.equal(run.phase, 'Independent review')
  assert.equal(run.candidate, candidate, 'the evidence stays for the owner')
  assert.deepEqual([b.paused, b.pausedBy], [true, 'restart'])
  assert.equal(jobs.length, 2)
  assert.equal(head(), base)
 })
}

test('without the recovery setting a restart leaves landed and unfinished work for inspection', windows, async t => {
 const {b, c, jobs, merged, names, run, task, candidate} = await interruptReview(t, land, {})
 c.monitor()
 assert.deepEqual([run.status, task.status, b.paused], ['Interrupted', 'Interrupted', true])
 assert.equal('merge' in run, false)
 assert.equal(run.candidate, candidate)
 assert.ok(fs.existsSync(run.dir))
 assert.ok(manualOnly(run))
 assert.equal(jobs.length, 2)
 assert.deepEqual(merged(), names(run))
})

test('nested sandbox: a batch passes its combined check in the real sandbox and lands', windows, async t => {
 const {head, review, batchReview, lineup, ended, merged, names} = await verified(t, {batch: {enabled: true, max: 2}}, {sandbox: true})
 const runs = await lineup('first', 'second')
 // Without a review section the reviews run one at a time.
 for (const run of runs) await (await review(run)).approve()
 const combined = await batchReview(runs[1])
 await combined.approve()
 await ended(runs)
 for (const run of runs) {
  assert.equal(run.status, 'Succeeded', run.result)
  assert.match(run.checkOutput, /OK/)
 }
 assert.equal(head(), combined.commit)
 assert.deepEqual(merged(), names(...runs))
})
