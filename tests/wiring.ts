import type {TestContext} from 'node:test'
import assert from 'node:assert/strict'
import {execFileSync} from 'node:child_process'
import {setTimeout as delay} from 'node:timers/promises'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {controller} from '../engine/coordinator/control.ts'
import {migrate, project} from '../engine/coordinator/core.ts'
import type {CheckOptions} from '../engine/git/git2.ts'
import type {takePictures} from '../engine/verification/pictures.ts'
import type {RuntimeOptions, RuntimeResult} from '../engine/providers/runtime.ts'

// Real Git in a disposable repository. Only the agents are simulated.
export const windows = {skip: process.platform !== 'win32', timeout: 240000}
export const board = 'wiring'
export const timeouts = {queueMinutes: 5, reviewMinutes: 30}
// files lists the working directory of an agent at its start.
export type Job = {options: RuntimeOptions; files: string[]; finish: (text: string) => void; fail: (message: string) => void}
export type Runner = (cwd: string, command: string, signal?: AbortSignal, minutes?: number, options?: CheckOptions) => Promise<string>
export type Fixture = {folder?: string; choices?: {name: string; levels: string[]}[]; runner?: Runner; camera?: typeof takePictures}
export const commitOf = (cwd: string) => execFileSync('git.exe', ['rev-parse', 'HEAD'], {cwd, windowsHide: true, encoding: 'utf8'}).trim()

export async function until(ready: () => unknown, what: string) {
 const end = Date.now() + 90000
 while (!ready()) {
  assert(Date.now() < end, 'Timed out waiting for ' + what)
  await delay(20)
 }
}

// folder is where builders write their file. choices replaces the single model with one level. runner replaces the sandboxed check and
// camera the browser that photographs pages.
export function fixture(t: TestContext, {folder = '', choices, runner, camera}: Fixture = {}) {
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
  const store = {db: workspace, state: base, log, flush() {}, choices: choices ?? [{name: db.model, levels: ['low']}]}
  const next = controller(store, launch, undefined, runner, camera)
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
 return {b, c, db, git, jobs, logs, send, openMerge, enqueue, build, place, merged, names, step, crash}
}
