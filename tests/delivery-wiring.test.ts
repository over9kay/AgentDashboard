import test, {type TestContext} from 'node:test'
import assert from 'node:assert/strict'
import {execFileSync} from 'node:child_process'
import {setTimeout as delay} from 'node:timers/promises'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {controller} from '../engine/coordinator/control.ts'
import {migrate, project} from '../engine/coordinator/core.ts'
import {QUEUE_LIMIT} from '../engine/coordinator/run-limits.ts'
import type {RuntimeOptions, RuntimeResult} from '../engine/providers/runtime.ts'

// Real Git in a disposable repository. Only the agents are simulated.
const windows = {skip: process.platform !== 'win32', timeout: 240000}
const board = 'wiring'
const timeouts = {queueMinutes: 5, reviewMinutes: 30}
type Job = {options: RuntimeOptions; finish: (text: string) => void}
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
 // A builder writes one file named after its run, so no two builders conflict. Every agent answers when the test says so.
 const launch = (options: RuntimeOptions) => {
  if (options.write) {
   fs.mkdirSync(path.join(options.cwd, folder), {recursive: true})
   fs.writeFileSync(path.join(options.cwd, folder, path.basename(options.cwd) + '.txt'), 'change\n')
  }
  const task = Promise.withResolvers<RuntimeResult>()
  jobs.push({options, finish: text => task.resolve({text, backend: 'app-server'})})
  return {result: task.promise, stop: () => task.reject(Error('Stopped'))}
 }
 const c = controller({db, log() {}, flush() {}, choices: choices ?? [{name: db.model, levels: ['low']}]}, launch, undefined, runner)
 t.after(async () => {
  try {
   c.shutdown()
   await until(() => !c.active.size, 'the runs to end')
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
 return {b, c, git, jobs, send, openMerge, enqueue, build, place, merged, names, step}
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
   prompt: job.options.prompt,
   commit: commitOf(job.options.cwd),
   approve: () => answer('Checked\nAPPROVE'),
   reject: () => answer('Broken\nCHANGES_REQUESTED')
  }
 }
 // The open review of a builder's own change. Reviews in past belong to an earlier candidate.
 const review = (run: any, past: string[] = []) => pending(run, false, past)
 const batchReview = (run: any) => pending(run, true, [])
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

test('without the settings the second review starts only after the first merge finished',windows, async t => {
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
