import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import test, {type TestContext} from 'node:test'
import {CHECK_LIMIT, checkDesk, requestedChecks, type SelfCheck} from '../engine/coordinator/worker-checks.ts'
import type {ApprovedCommand} from '../engine/verification/commands.ts'
import {chatRequest} from '../src/shared/chat-request.ts'
import {fixture, until, windows, type Job, type Runner} from './wiring.ts'

const approved: ApprovedCommand[] = [
 {name: 'check', command: 'npm.cmd test', minutes: 10},
 {name: 'lint', command: 'npm.cmd run lint', minutes: 5}
]
const pass = async () => ({ok: true, output: 'fine', seconds: 1})

// The results are one JSON line in the text for the next turn.
const resultsIn = (text: string) => JSON.parse(text.split('\n').find(line => line.startsWith('[')) ?? 'null')

test('only the closing CHECK lines of an answer count as requests', () => {
 for (const [answer, names] of [
  ['CHECK lint', ['lint']],
  ['I renamed the helper.\nCHECK lint', ['lint']],
  ['Done so far.\r\nCHECK lint\r\nCHECK check', ['lint', 'check']],
  ['CHECK lint\n\nCHECK lint\n  CHECK check  ', ['lint', 'check']],
  ['CHECK lint\nEverything is ready.\nDONE', []],
  ['CHECK lint\nthen CHECK check', []],
  ['Please run CHECK lint', []],
  ['CHECK', []],
  ['CHECKS lint', []],
  ['', []]
 ] as const)
  assert.deepEqual(requestedChecks(answer), names, JSON.stringify(answer))
})

test('without approved checks a worker is told that it cannot run commands, and asking does nothing', async () => {
 const desk = checkDesk([], () => assert.fail('nothing may run'))
 assert.equal(
  desk.rules,
  '\nUse only permitted project file tools. You cannot run commands. Nexus handles configured checks and Git. Never claim to have run a test you did not run. Return the required output without surrounding markdown.'
 )
 assert.equal(await desk.serve('CHECK lint'), '')
})

test('the rules name the approved checks and nothing of their commands', () => {
 const {rules} = checkDesk(approved, pass)
 assert.match(rules, /approved checks for you: check, lint\./)
 assert.match(rules, /CHECK <name>/)
 assert.match(rules, /You cannot run any other command\. Nexus handles Git\. Never claim a check passed unless Nexus reported it\./)
 assert.doesNotMatch(rules, /npm/)
})

test('suggested checks are read from the committed package.json, also while work is running, and approve nothing', windows, async t => {
 const {b, git, send, build} = fixture(t)
 const {root} = b
 const save = (scripts: object) => fs.writeFileSync(path.join(root, 'package.json'), JSON.stringify({scripts}))
 b.root = path.join(root, 'missing')
 assert.deepEqual(await send('commands', {action: 'suggest'}), {suggestions: []})
 b.root = root
 save({lint: 'x', test: 'x'})
 git('add', 'package.json')
 git('commit', '-qm', 'Add scripts')
 await build('first')
 save({build: 'x'})
 const {suggestions} = await send('commands', {action: 'suggest'})
 assert.deepEqual(
  suggestions.map((s: ApprovedCommand) => [s.name, s.command]),
  [
   ['lint', 'npm.cmd run lint'],
   ['test', 'npm.cmd run test']
  ]
 )
 assert.equal('commands' in b, false)
})

test('requested checks run one after another and their results are for the next turn', async () => {
 const events: string[] = []
 const desk = checkDesk(approved, async ({name, command, minutes}) => {
  events.push('start ' + name)
  await Promise.resolve()
  events.push('end ' + name)
  return {ok: name === 'lint', output: command + ' for ' + minutes, seconds: 3}
 })
 const text = await desk.serve('Renamed the helper.\nCHECK lint\nCHECK check')
 assert.deepEqual(events, ['start lint', 'end lint', 'start check', 'end check'])
 assert.deepEqual(resultsIn(text), [
  {check: 'lint', passed: true, seconds: 3, output: 'npm.cmd run lint for 5'},
  {check: 'check', passed: false, seconds: 3, output: 'npm.cmd test for 10'}
 ])
 assert.match(text, /Checks left in this run: 10\b/)
 assert.equal(await desk.serve('All good.\nDONE'), '')
})

test('a name outside the approved list runs nothing and is answered with the list', async () => {
 const desk = checkDesk(approved, () => assert.fail('nothing may run'))
 for (const name of ['test', 'lint --fix', 'lint & del *', 'LINT', 'npm.cmd run lint', 'constructor'])
  assert.deepEqual(
   resultsIn(await desk.serve('CHECK ' + name)),
   [{check: name, passed: false, output: 'That check is not approved for this project. Approved: check, lint'}],
   name
  )
 const [long] = resultsIn(await desk.serve('CHECK ' + 'x'.repeat(5000)))
 assert.equal(long.check, 'x'.repeat(80))
})

test('output is cut to its end, and shorter for a check that passed', async () => {
 const output = 'a'.repeat(15000) + 'z'
 const desk = checkDesk(approved, async ({name}) => ({ok: name === 'lint', output, seconds: 1}))
 const [lint, check] = resultsIn(await desk.serve('CHECK lint\nCHECK check'))
 assert.equal(lint.output, 'a'.repeat(1999) + 'z')
 assert.equal(check.output, 'a'.repeat(11999) + 'z')
})

test('a run has a fixed number of checks, whether they were approved or not', async () => {
 let ran = 0
 const desk = checkDesk(approved, async () => {
  ran++
  return pass()
 })
 await desk.serve('CHECK unknown')
 for (let turn = 2; turn < CHECK_LIMIT; turn++)
  assert.match(await desk.serve('CHECK lint'), new RegExp('Checks left in this run: ' + (CHECK_LIMIT - turn) + '\\b'))
 const last = await desk.serve('CHECK lint\nCHECK check')
 assert.deepEqual(
  resultsIn(last).map((r: {check: string}) => r.check),
  ['lint']
 )
 assert.match(last, /No checks are left in this run\. The others you asked for did not run\./)
 assert.equal(ran, CHECK_LIMIT - 1)
 assert.equal(await desk.serve('CHECK lint'), '')
 assert.equal(ran, CHECK_LIMIT - 1)
})

// From here on real builder runs in a disposable repository. Only the agents and the sandboxed command are simulated.
const lint = {name: 'lint', command: 'npm.cmd run lint', minutes: 5}
const choices = [
 {name: 'claude-sonnet', levels: ['low']},
 {name: 'gpt-6.3-astra', levels: ['low']}
]
// A project whose developers and researchers run on Claude.
async function claudeProject(t: TestContext, runner: Runner) {
 const project = fixture(t, {choices, runner})
 for (const profile of ['Developer', 'Researcher']) await project.send('workerModel', {profile, model: 'claude-sonnet', effort: 'low'})
 return project
}
// The turns of a run so far, in order.
const turnsOf = (jobs: Job[], run: {dir: string}) => jobs.filter(job => job.options.write && job.options.cwd === run.dir)
async function turn(jobs: Job[], run: {dir: string; live: boolean; result: string}, number: number) {
 await until(() => turnsOf(jobs, run).length >= number || !run.live, 'turn ' + number)
 const job = turnsOf(jobs, run)[number - 1]
 assert.ok(job, 'The run ended before turn ' + number + ': ' + run.result)
 return job
}

test('a Claude builder gets the result of its check in the next turn, and only the outcome is kept', windows, async t => {
 const calls: unknown[] = []
 const runner: Runner = async (cwd, command, signal, minutes, options) => {
  calls.push([cwd, command, minutes, signal?.aborted, options])
  if (calls.length > 1) return 'secret-output of a pass'
  throw Object.assign(Error('Configured check failed (1)\ntail'), {output: 'secret-output: line 3 has no semicolon'})
 }
 const {b, jobs, logs, build} = await claudeProject(t, runner)
 b.commands = [lint]
 const {run, job} = await build('first')
 assert.match(job.options.prompt, /approved checks for you: lint\./)
 job.finish('I renamed the helper.\nCHECK lint')
 const second = await turn(jobs, run, 2)
 assert.deepEqual(calls, [[run.dir, 'npm.cmd run lint', 5, false, {offline: true}]])
 assert.match(second.options.prompt, /"check":"lint","passed":false/)
 assert.match(second.options.prompt, /line 3 has no semicolon\\nConfigured check failed \(1\)"/)
 assert.match(second.options.prompt, /I renamed the helper\./)
 assert.equal(run.phase, 'Implementing')
 second.finish('Added it.\nCHECK lint')
 const third = await turn(jobs, run, 3)
 assert.match(third.options.prompt, /"check":"lint","passed":true/)
 assert.doesNotMatch(third.options.prompt, /line 3 has no semicolon/)
 third.finish('Ready.\nDONE')
 await until(() => !run.live, 'the run to end')
 assert.equal(run.status, 'Succeeded', run.result)
 assert.deepEqual(
  run.selfChecks.map((c: SelfCheck) => [c.name, c.ok, Number.isInteger(c.seconds), Number.isInteger(c.at)]),
  [
   ['lint', false, true, true],
   ['lint', true, true, true]
  ]
 )
 assert.doesNotMatch(JSON.stringify(b) + logs.join('\n'), /secret-output/)
})

test('new files that a check leaves behind are removed and named, and nothing outside the worktree is touched', windows, async t => {
 let outside = ''
 const runner: Runner = async cwd => {
  outside = path.join(path.dirname(cwd), 'outside')
  fs.mkdirSync(outside)
  fs.writeFileSync(path.join(outside, 'keep.txt'), 'mine')
  fs.symlinkSync(outside, path.join(cwd, 'linked'), 'junction')
  fs.mkdirSync(path.join(cwd, 'coverage'))
  fs.writeFileSync(path.join(cwd, 'coverage', 'report page.html'), 'x')
  fs.writeFileSync(path.join(cwd, 'item.txt'), 'formatted\n')
  return 'fine'
 }
 const {b, git, jobs, logs, build} = await claudeProject(t, runner)
 b.commands = [lint]
 const {run, job} = await build('first')
 const own = run.id + '.txt'
 job.finish('CHECK lint')
 const second = await turn(jobs, run, 2)
 assert.match(second.options.prompt, /"passed":true/)
 assert.match(second.options.prompt, /"removedFiles":\["coverage\/report page\.html"\]/)
 assert.equal(fs.existsSync(path.join(run.dir, 'coverage', 'report page.html')), false)
 assert.equal(fs.readFileSync(path.join(outside, 'keep.txt'), 'utf8'), 'mine')
 assert.equal(fs.readFileSync(path.join(run.dir, own), 'utf8'), 'change\n')
 assert.ok(logs.some(text => /Removed 1 new file that approved check lint left behind/.test(text)))
 assert.doesNotMatch(logs.join('\n'), /report page/)
 fs.rmdirSync(path.join(run.dir, 'linked'))
 second.finish('DONE')
 await until(() => !run.live, 'the run to end')
 assert.equal(run.status, 'Succeeded', run.result)
 assert.deepEqual(git('ls-tree', '-r', '--name-only', 'HEAD').split('\n').sort(), [own, 'item.txt'].sort())
})

test('a check line from anyone but a Claude builder runs nothing', windows, async t => {
 const {b, jobs, send, build} = await claudeProject(t, async () => assert.fail('nothing may run'))
 b.commands = [lint]
 await send('workerModel', {profile: 'Developer', model: 'gpt-6.3-astra', effort: 'low'})
 const {run, job} = await build('codex')
 assert.doesNotMatch(job.options.prompt, /CHECK/)
 job.finish('CHECK lint')
 await until(() => !run.live, 'the Codex builder to end')
 assert.equal(run.status, 'Blocked')
 const {id} = await send('add', {title: 'read', profile: 'Researcher'})
 await send('deploy', {id, profile: 'Researcher'})
 await until(() => jobs.length === 2, 'the reader to start')
 assert.match(jobs[1].options.prompt, /You cannot run commands\. Nexus handles configured checks and Git\./)
 jobs[1].finish('CHECK lint')
 await until(() => b.runs[0].status === 'Succeeded', 'the reader to end')
 assert.equal(jobs.length, 2)
})

test('stopping a worker ends its running check, and guidance sent during a check waits for the next turn', windows, async t => {
 const checks: ReturnType<typeof Promise.withResolvers<string>>[] = []
 const runner: Runner = (_cwd, _command, signal) => {
  const check = Promise.withResolvers<string>()
  signal?.addEventListener('abort', () => check.reject(Error('Check cancelled')), {once: true})
  checks.push(check)
  return check.promise
 }
 const {b, jobs, send, build} = await claudeProject(t, runner)
 b.commands = [lint]
 const {run, job} = await build('first')
 job.finish('CHECK lint')
 await until(() => checks.length === 1, 'the first check')
 await send('chat', {text: chatRequest('Keep the old name.', [{run: run.id, attempt: run.attempt}])})
 checks[0].resolve('fine')
 const second = await turn(jobs, run, 2)
 assert.match(second.options.prompt, /Keep the old name\./)
 assert.match(second.options.prompt, /"check":"lint","passed":true/)
 second.finish('CHECK lint')
 await until(() => checks.length === 2, 'the second check')
 await send('stop', {id: run.id})
 await until(() => !run.live, 'the run to stop')
 assert.equal(run.status, 'Stopped')
 assert.equal(run.selfChecks.length, 1)
 assert.equal(turnsOf(jobs, run).length, 2)
})

test('a worker that asks on after its last check ends as blocked, with the reason', windows, async t => {
 const {b, jobs, build} = await claudeProject(t, async () => assert.fail('nothing may run'))
 b.commands = [lint]
 const {run, job} = await build('first')
 job.finish(Array.from({length: CHECK_LIMIT}, (_, index) => 'CHECK unknown-' + index).join('\n'))
 const second = await turn(jobs, run, 2)
 second.finish('Still open: the parser.\nCHECK lint')
 await until(() => !run.live, 'the run to end')
 assert.equal(run.status, 'Blocked')
 assert.match(run.result, /Still open: the parser\./)
 assert.match(run.result, /Nexus ran no further check, because this run has used all 12\.$/)
})

test('before the owner has saved a list a Claude builder works as in 3.8, also with a test command', windows, async t => {
 const {b, jobs, build} = await claudeProject(t, async () => assert.fail('nothing may run'))
 b.check = 'node --test'
 const {run, job} = await build('first')
 assert.match(job.options.prompt, /You cannot run commands\. Nexus handles configured checks and Git\./)
 assert.doesNotMatch(job.options.prompt, /CHECK/)
 job.finish('CHECK check')
 await until(() => !run.live, 'the run to end')
 assert.equal(run.status, 'Blocked')
 assert.equal(turnsOf(jobs, run).length, 1)
 assert.equal('selfChecks' in run, false)
})

test('the project test command counts as passed only with a passing test', windows, async t => {
 const {b, jobs, build} = await claudeProject(t, async () => 'ℹ pass 0')
 b.check = 'node --test'
 b.commands = []
 b.verification = {selected: 'node-test'}
 const {run, job} = await build('first')
 assert.match(job.options.prompt, /approved checks for you: check\./)
 job.finish('CHECK check')
 const second = await turn(jobs, run, 2)
 assert.match(second.options.prompt, /"check":"check","passed":false/)
 assert.match(second.options.prompt, /No passing tests/)
 assert.equal(run.selfChecks[0].ok, false)
})

test('a failed preparation is answered like a failed check and does not end the run', windows, async t => {
 const {b, git, jobs, build} = await claudeProject(t, async () => assert.fail('nothing may run'))
 fs.writeFileSync(path.join(b.root, 'requirements.txt'), 'private @ https://example.invalid/private.whl\n')
 git('add', 'requirements.txt')
 git('commit', '-qm', 'Require a private package')
 b.commands = [lint]
 b.verification = {selected: 'python-unittest'}
 const {run, job} = await build('first')
 job.finish('CHECK lint')
 const second = await turn(jobs, run, 2)
 assert.match(second.options.prompt, /"check":"lint","passed":false,"seconds":\d+,"output":"\\nUse public package names/)
 assert.equal(run.selfChecks[0].ok, false)
})

// The interpreter Nexus stages for Python projects. Without it the preparation cannot run.
const python = ['312', '313', '314', '311'].some(version =>
 fs.existsSync(path.join(process.env.LOCALAPPDATA ?? '', 'Programs', 'Python', 'Python' + version, 'python.exe'))
)
test('a Python project gets its environment for a builder check, and it is removed with the run', {
 ...windows,
 skip: windows.skip || (!python && 'Python for this Windows user is missing')
}, async t => {
 const commands: string[] = []
 const {b, jobs, build} = await claudeProject(t, async (_cwd, command) => {
  commands.push(command)
  return 'fine'
 })
 b.commands = [lint]
 b.verification = {selected: 'python-unittest'}
 const {run, job} = await build('first')
 assert.deepEqual(commands, [])
 job.finish('CHECK lint')
 const second = await turn(jobs, run, 2)
 assert.match(second.options.prompt, /"check":"lint","passed":true/)
 assert.equal(commands.length, 1)
 const [, packages] = /^set PYTHONNOUSERSITE=1&& .*set PYTHONPATH=(.*?)&& npm\.cmd run lint$/.exec(commands[0]) ?? []
 assert.ok(packages, commands[0])
 const folder = path.resolve(packages, '..', '..', '..')
 assert.match(path.basename(folder), /^orbit-python-/)
 assert.ok(fs.existsSync(folder))
 second.finish('CHECK lint')
 const third = await turn(jobs, run, 3)
 assert.equal(commands[1], commands[0])
 third.finish('DONE')
 await until(() => !run.live, 'the run to end')
 assert.equal(fs.existsSync(folder), false)
})
