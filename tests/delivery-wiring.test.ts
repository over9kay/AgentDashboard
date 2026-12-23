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

async function until(ready: () => unknown, what: string) {
 const end = Date.now() + 90000
 while (!ready()) {
  assert(Date.now() < end, 'Timed out waiting for ' + what)
  await delay(20)
 }
}

// folder is where builders write their file. choices replaces the single model with one level.
function fixture(t: TestContext, {folder = '', choices}: {folder?: string; choices?: {name: string; levels: string[]}[]} = {}) {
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
 const c = controller({db, log() {}, flush() {}, choices: choices ?? [{name: db.model, levels: ['low']}]}, (options: RuntimeOptions) => {
  if (options.write) {
   fs.mkdirSync(path.join(options.cwd, folder), {recursive: true})
   fs.writeFileSync(path.join(options.cwd, folder, path.basename(options.cwd) + '.txt'), 'change\n')
  }
  const task = Promise.withResolvers<RuntimeResult>()
  jobs.push({options, finish: text => task.resolve({text, backend: 'app-server'})})
  return {result: task.promise, stop: () => task.reject(Error('Stopped'))}
 })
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
