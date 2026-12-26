// Scheduled jobs through the real controller, with a clock the test moves and agents that answer when told to.
// The runner gives each test file its own process, so the time zone set here stays in this file.
process.env.TZ = 'Europe/Vienna'

import assert from 'node:assert/strict'
import test, {type TestContext} from 'node:test'
import {setImmediate} from 'node:timers/promises'
import {controller} from '../engine/coordinator/control.ts'
import {migrate, project} from '../engine/coordinator/core.ts'
import type {Job, JobInput} from '../engine/coordinator/schedule.ts'
import type {AgentRun, RuntimeOptions, RuntimeResult} from '../engine/providers/runtime.ts'

type Saved = {
 name: string
 paused: boolean
 pausedBy?: string
 budget: number
 used: number
 minutes: number
 stall: number
 retries: number
 auto: string[]
 tasks: {id: string; title: string; status: string}[]
 runs: {id: string; role: string; job?: string}[]
 chat: {who: string; text: string; job?: string; offer?: object}[]
 jobs?: Job[]
}

type Agent = AgentRun & {options: RuntimeOptions; complete: (text?: string) => Promise<void>; fail: (reason: string) => Promise<void>}

const at = (iso: string) => Date.parse(iso)
const plan = (...titles: string[]) => JSON.stringify({reply: 'Planned.', steps: titles.map(title => ({title, profile: 'Researcher'}))})
const answer = JSON.stringify({reply: 'Nothing to do.', steps: []})

// Opens Nexus on a fresh project, or on the saved state of an earlier one as after a restart.
function fixture(t: TestContext, now: string, saved?: object) {
 t.mock.timers.reset()
 t.mock.timers.enable({apis: ['Date'], now: at(now)})
 const db = migrate(saved ? JSON.parse(JSON.stringify(saved)) : {boards: [project('fixture', process.cwd())]}, process.cwd())
 const b: Saved = db.boards[0]
 // The clock jumps by hours and days here, which must not look like a stalled worker.
 b.minutes = b.stall = 1_000_000
 b.retries = 0
 const agents: Agent[] = []
 const launch = (options: RuntimeOptions) => {
  const turn = Promise.withResolvers<RuntimeResult>()
  const agent: Agent = {
   options,
   result: turn.promise,
   async complete(text = 'ok') {
    turn.resolve({text, tokens: 0, backend: 'app-server'})
    await setImmediate()
   },
   async fail(reason: string) {
    turn.reject(Error(reason))
    await setImmediate()
   },
   stop: () => turn.reject(Error('Stopped')),
   steer: async () => {},
   approve: async () => {}
  }
  agents.push(agent)
  return agent
 }
 const choices = [{name: db.model, levels: ['low', 'medium', 'high', 'xhigh', 'max', 'ultra']}]
 const store = {db, choices, maintenance: false, flush() {}, log() {}}
 const c = controller(store, launch)
 t.after(() => c.shutdown())
 const send = (op: string, fields: object = {}) => c.handle({board: b.name, op, ...fields})
 const save = async (fields: Partial<JobInput> = {}, id?: string) => {
  const job = {name: 'Morning check', prompt: 'Look for failing tests.', schedule: {kind: 'daily', time: '09:00'}, active: true, start: 'auto', ...fields}
  await send('job', {action: 'save', job, ...(id ? {id} : {})})
 }
 const job = (index = 0) => {
  const found = b.jobs?.[index]
  assert.ok(found, 'job ' + index)
  return found
 }
 return {
  b,
  c,
  db,
  agents,
  store,
  send,
  save,
  job,
  history: (index = 0) => job(index).history.map(entry => (entry.reason ? [entry.status, entry.reason] : [entry.status])),
  next: (index = 0) => {
   const time = job(index).next
   return time === undefined ? undefined : new Date(time).toISOString()
  },
  // Moves the clock and lets Nexus look, as it does by itself every few seconds.
  async clock(iso: string) {
   t.mock.timers.setTime(at(iso))
   c.monitor()
   await setImmediate()
  }
 }
}

test('a due job calls chat once with the auto flag', async t => {
 const {b, agents, clock, save, history, next} = fixture(t, '2027-01-04T08:00:00+01:00')
 await save()
 assert.equal(next(), '2027-01-04T08:00:00.000Z')
 await clock('2027-01-04T08:59:59+01:00')
 assert.equal(agents.length, 0)
 await clock('2027-01-04T09:00:30+01:00')
 await clock('2027-01-04T09:01:30+01:00')
 assert.equal(agents.length, 1)
 assert.match(agents[0].options.prompt, /Latest request:\nLook for failing tests\./)
 assert.deepEqual(
  b.chat.map(m => [m.who, m.text, m.job]),
  [['You', 'Look for failing tests.', 'Morning check']]
 )
 assert.deepEqual(history(), [['started']])
 assert.equal(next(), '2027-01-05T08:00:00.000Z')
 await agents[0].complete(plan('Inspect'))
 // Its step was queued at once, so a worker has it already.
 assert.deepEqual(
  b.tasks.map(task => task.status),
  ['Running']
 )
})

test('the text of a job never answers a question or stops anything', async t => {
 for (const prompt of ['Yes', 'Start', 'Stop everything', 'Pause']) {
  const {b, agents, clock, save, send} = fixture(t, '2027-01-04T08:00:00+01:00')
  await send('add', {title: 'Waiting', profile: 'Researcher'})
  await send('add', {title: 'Busy', profile: 'Researcher'})
  await send('deploy', {id: b.tasks[1].id, profile: 'Researcher'})
  await send('chat', {text: 'start'})
  assert.ok(b.chat.at(-1)?.offer)
  await save({prompt})
  await clock('2027-01-04T09:00:30+01:00')
  // The coordinator reads it like any other request.
  assert.equal(agents.length, 2)
  assert.ok(agents[1].options.coordinator)
  assert.equal(b.paused, false)
  assert.deepEqual(
   b.tasks.map(task => task.status),
   ['Planned', 'Running']
  )
  t.mock.timers.reset()
 }
})

test('a job that proposes leaves its tasks to the owner and waits for them', async t => {
 const {b, agents, clock, save, send, history} = fixture(t, '2027-01-04T08:00:00+01:00')
 await save({start: 'propose'})
 await clock('2027-01-04T09:00:30+01:00')
 await agents[0].complete(plan('Inspect', 'Report'))
 assert.deepEqual([b.tasks.map(task => task.status), b.auto], [['Planned', 'Planned'], []])
 await clock('2027-01-04T09:01:30+01:00')
 assert.deepEqual(history(), [['done', '2 tasks wait for you.']])
 await clock('2027-01-05T09:00:30+01:00')
 assert.deepEqual(history().at(-1), ['skipped', 'The previous run is waiting for you.'])
 await send('queue', {parallel: true})
 await agents[1].complete()
 await agents[2].complete()
 await clock('2027-01-06T09:00:30+01:00')
 assert.deepEqual(history().at(-1), ['started'])
})

test('a job is skipped when paused, over budget or still working, with the reason recorded', async t => {
 const {b, agents, clock, save, send, history} = fixture(t, '2027-01-04T08:00:00+01:00')
 await save()
 await send('pause')
 await clock('2027-01-04T09:00:30+01:00')
 await send('resumeQueue')
 b.budget = b.used = 10
 await clock('2027-01-05T09:00:30+01:00')
 b.budget = 0
 await clock('2027-01-06T09:00:30+01:00')
 // The coordinator is still reading it, then one of its tasks is still running.
 await clock('2027-01-07T09:00:30+01:00')
 await agents[0].complete(plan('Inspect'))
 await clock('2027-01-08T09:00:30+01:00')
 assert.deepEqual(history(), [
  ['skipped', 'The project is paused.'],
  ['skipped', 'The budget is used up.'],
  ['started'],
  ['skipped', 'The previous run is still working.'],
  ['skipped', 'The previous run is still working.']
 ])
 assert.equal(agents.length, 2)
})

test('a project that its budget has paused says so', async t => {
 const {b, clock, save, history} = fixture(t, '2027-01-04T08:00:00+01:00')
 await save()
 Object.assign(b, {paused: true, pausedBy: 'budget', budget: 10, used: 10})
 await clock('2027-01-04T09:00:30+01:00')
 assert.deepEqual(history(), [['skipped', 'The budget is used up.']])
})

test('after seven missed days there is one skipped entry and one run', async t => {
 const before = fixture(t, '2027-01-04T08:00:00+01:00')
 await before.save()
 before.c.shutdown()
 const {agents, clock, history, next} = fixture(t, '2027-01-11T08:30:00+01:00', before.db)
 await clock('2027-01-11T08:30:02+01:00')
 assert.deepEqual(history(), [['skipped', 'Nexus was not running (7 runs missed).'], ['started']])
 assert.equal(agents.length, 1)
 assert.equal(next(), '2027-01-11T08:00:00.000Z')
})

test('a one-time job runs once and switches itself off', async t => {
 const {agents, clock, save, job, history} = fixture(t, '2027-01-04T08:00:00+01:00')
 await save({schedule: {kind: 'once', at: at('2027-01-04T09:00:00+01:00')}})
 await clock('2027-01-04T09:00:30+01:00')
 assert.deepEqual([agents.length, job().active, job().next], [1, false, undefined])
 await agents[0].complete(answer)
 await clock('2027-01-05T09:00:30+01:00')
 assert.equal(agents.length, 1)
 assert.deepEqual(history(), [['done']])
})

test('a one-time job waits while the project is paused and says so once', async t => {
 const {agents, clock, save, send, job, history} = fixture(t, '2027-01-04T08:00:00+01:00')
 await save({schedule: {kind: 'once', at: at('2027-01-04T09:00:00+01:00')}})
 await send('pause')
 for (const time of ['09:00:30', '09:01:30', '18:00:00']) await clock(`2027-01-04T${time}+01:00`)
 assert.deepEqual([agents.length, job().active, history()], [0, true, [['skipped', 'The project is paused.']]])
 await send('resumeQueue')
 await clock('2027-01-05T07:00:00+01:00')
 assert.deepEqual([agents.length, job().active, history().at(-1)], [1, false, ['started']])
})

test('a one-time job gives up after seven days', async t => {
 const {agents, clock, save, send, job, history} = fixture(t, '2027-01-04T08:00:00+01:00')
 await save({schedule: {kind: 'once', at: at('2027-01-04T09:00:00+01:00')}})
 await send('pause')
 await clock('2027-01-04T09:00:30+01:00')
 await send('resumeQueue')
 await clock('2027-01-11T09:00:30+01:00')
 assert.deepEqual([agents.length, job().active], [0, false])
 assert.deepEqual(history(), [
  ['skipped', 'The project is paused.'],
  ['skipped', 'More than seven days late.']
 ])
})

test('history keeps 30 entries and never drops the run that is still open', async t => {
 const {agents, clock, save, history} = fixture(t, '2027-01-04T08:30:00+01:00')
 await save({schedule: {kind: 'hourly', minute: 0}})
 const start = at('2027-01-04T09:00:30+01:00')
 for (let hour = 0; hour < 40; hour++) await clock(new Date(start + hour * 3_600_000).toISOString())
 assert.equal(history().length, 30)
 assert.deepEqual([history()[0], history()[1]], [['started'], ['skipped', 'The previous run is still working.']])
 await agents[0].complete(answer)
 await clock(new Date(start + 40 * 3_600_000).toISOString())
 assert.deepEqual([history().length, history().filter(([status]) => status === 'started').length], [30, 1])
})

test('the 21st job is refused and an existing one can still be edited', async t => {
 const {b, save, job} = fixture(t, '2027-01-04T08:00:00+01:00')
 for (let n = 1; n <= 20; n++) await save({name: 'Job ' + n})
 await assert.rejects(save({name: 'Job 21'}), /20 jobs/)
 await save({name: 'Renamed'}, job(3).id)
 assert.deepEqual([b.jobs?.length, job(3).name], [20, 'Renamed'])
})

test('a reply without steps is done at once', async t => {
 const {agents, clock, save, history} = fixture(t, '2027-01-04T08:00:00+01:00')
 await save()
 await clock('2027-01-04T09:00:30+01:00')
 await agents[0].complete(answer)
 // The next look, not the next half minute.
 await clock('2027-01-04T09:00:32+01:00')
 assert.deepEqual(history(), [['done']])
})

test('a run is done when all its tasks succeeded and names the one that did not', async t => {
 const {agents, clock, save, history} = fixture(t, '2027-01-04T08:00:00+01:00')
 await save()
 await clock('2027-01-04T09:00:30+01:00')
 await agents[0].complete(plan('Inspect', 'Report'))
 await agents[1].complete()
 await clock('2027-01-04T09:10:00+01:00')
 assert.deepEqual(history(), [['started']])
 await agents[2].complete()
 await clock('2027-01-04T09:20:00+01:00')
 assert.deepEqual(history(), [['done']])
 await clock('2027-01-05T09:00:30+01:00')
 await agents[3].complete(plan('Inspect again'))
 await agents[4].complete('No access.\nBLOCKED')
 await clock('2027-01-05T09:10:00+01:00')
 assert.deepEqual(history(), [['done'], ['failed', 'Needs attention: Inspect again (Blocked)']])
})

test('a task behind a failed one does not keep the job from its next run', async t => {
 const {b, agents, clock, save, history} = fixture(t, '2027-01-04T08:00:00+01:00')
 await save()
 await clock('2027-01-04T09:00:30+01:00')
 const steps = [
  {title: 'Inspect', profile: 'Researcher'},
  {title: 'Report', profile: 'Researcher', depends: [1]}
 ]
 await agents[0].complete(JSON.stringify({reply: 'Planned.', steps}))
 await agents[1].complete('No access.\nBLOCKED')
 await clock('2027-01-05T09:00:30+01:00')
 assert.deepEqual(
  b.tasks.map(task => task.status),
  ['Blocked', 'Planned']
 )
 assert.deepEqual(history(), [['failed', 'Needs attention: Inspect (Blocked)'], ['started']])
})

for (const [first, state] of ['running', 'queued'].entries())
 test(`a step that waits for a ${state} task of the owner is still at work`, async t => {
  const {b, agents, clock, save, send, history} = fixture(t, '2027-01-04T08:00:00+01:00')
  await save()
  await send('add', {title: 'First', profile: 'Researcher'})
  await send('add', {title: 'Second', profile: 'Researcher'})
  await send('queue', {parallel: false})
  await clock('2027-01-04T09:00:30+01:00')
  const steps = [{title: 'Report', profile: 'Researcher', depends: [b.tasks[first].id]}]
  await agents[1].complete(JSON.stringify({reply: 'Planned.', steps}))
  await clock('2027-01-05T09:00:30+01:00')
  assert.deepEqual(
   b.tasks.map(task => task.status),
   ['Running', 'Planned', 'Planned']
  )
  assert.deepEqual(history(), [['started'], ['skipped', 'The previous run is still working.']])
 })

test('a change that waits for approval keeps its run open and holds the next one', async t => {
 const {b, agents, clock, save, history} = fixture(t, '2027-01-04T08:00:00+01:00')
 await save()
 await clock('2027-01-04T09:00:30+01:00')
 await agents[0].complete(plan('Change it', 'Report'))
 await agents[2].complete()
 // A project in manual mode stops here until the owner has looked at the change.
 b.tasks[0].status = 'Awaiting approval'
 await clock('2027-01-05T09:00:30+01:00')
 assert.deepEqual(history(), [['started'], ['skipped', 'The previous run is waiting for you.']])
 b.tasks[0].status = 'Succeeded'
 await clock('2027-01-05T09:00:32+01:00')
 assert.deepEqual(history()[0], ['done'])
})

test('a run that made no plan forgets the steps of the run before', async t => {
 const {agents, clock, save, job, history} = fixture(t, '2027-01-04T08:00:00+01:00')
 await save()
 await clock('2027-01-04T09:00:30+01:00')
 await agents[0].complete(plan('Inspect'))
 await agents[1].complete('No access.\nBLOCKED')
 await save({prompt: '/guide Researcher Use the new tests.'}, job().id)
 await clock('2027-01-05T09:00:30+01:00')
 assert.deepEqual([history().length, job().tasks], [2, undefined])
})

test('a milestone is no work, so its run is done', async t => {
 const {agents, clock, save, history} = fixture(t, '2027-01-04T08:00:00+01:00')
 await save()
 await clock('2027-01-04T09:00:30+01:00')
 await agents[0].complete(JSON.stringify({reply: 'Noted.', steps: [{title: 'Release', kind: 'milestone'}]}))
 await clock('2027-01-04T09:01:30+01:00')
 assert.deepEqual(history(), [['done']])
})

test('a run whose coordinator fails is recorded as failed with the reason', async t => {
 const {agents, clock, save, history} = fixture(t, '2027-01-04T08:00:00+01:00')
 await save()
 await clock('2027-01-04T09:00:30+01:00')
 await agents[0].fail('The usage limit is reached. See C:\\Users\\owner\\log.txt')
 await clock('2027-01-04T09:01:30+01:00')
 assert.deepEqual(history(), [['failed', 'The usage limit is reached. See [path]']])
})

test('a run that cannot start is recorded and the next one is still planned', async t => {
 const {agents, store, clock, save, history, next} = fixture(t, '2027-01-04T08:00:00+01:00')
 await save()
 store.choices.length = 0
 await clock('2027-01-04T09:00:30+01:00')
 assert.equal(agents.length, 0)
 assert.deepEqual(history(), [['failed', 'Unsupported model or effort']])
 assert.equal(next(), '2027-01-05T08:00:00.000Z')
})

test('a busy coordinator delays a due job and is no reason to skip it', async t => {
 const {agents, clock, save, send, history} = fixture(t, '2027-01-04T08:30:00+01:00')
 await save({schedule: {kind: 'hourly', minute: 0}})
 await send('chat', {text: 'Explain the tests.'})
 await clock('2027-01-04T09:00:30+01:00')
 assert.deepEqual([agents.length, history()], [1, []])
 await clock('2027-01-04T10:00:30+01:00')
 await clock('2027-01-04T11:00:30+01:00')
 await agents[0].complete(answer)
 await clock('2027-01-04T11:01:30+01:00')
 assert.equal(agents.length, 2)
 assert.deepEqual(history(), [['skipped', 'Nexus was busy with this project (3 runs missed).'], ['started']])
})

test('a job waits while the project is verified or a backup is restored', async t => {
 const {b, agents, store, clock, save, history} = fixture(t, '2027-01-04T08:00:00+01:00')
 await save()
 const check = {id: 'check', role: 'Verification', live: true}
 b.runs.push(check)
 await clock('2027-01-04T09:00:30+01:00')
 check.live = false
 store.maintenance = true
 await clock('2027-01-04T09:01:30+01:00')
 assert.deepEqual([agents.length, history()], [0, []])
 store.maintenance = false
 await clock('2027-01-04T09:02:30+01:00')
 assert.deepEqual([agents.length, history()], [1, [['started']]])
})

test('two jobs for the same time run one after the other', async t => {
 const {b, agents, clock, save} = fixture(t, '2027-01-04T08:00:00+01:00')
 await save()
 await save({name: 'Tidy up', prompt: 'Remove unused files.'})
 await clock('2027-01-04T09:00:30+01:00')
 assert.equal(agents.length, 1)
 await agents[0].complete(answer)
 await clock('2027-01-04T09:01:30+01:00')
 assert.deepEqual(
  b.chat.filter(m => m.who === 'You').map(m => m.job),
  ['Morning check', 'Tidy up']
 )
})

test('Run now starts a job at any time and leaves its schedule alone', async t => {
 const {b, agents, save, send, job, history, next} = fixture(t, '2027-01-04T10:00:00+01:00')
 await save()
 await send('job', {action: 'run', id: job().id})
 assert.deepEqual([agents.length, history(), next()], [1, [['started']], '2027-01-05T08:00:00.000Z'])
 await assert.rejects(send('job', {action: 'run', id: job().id}), /The previous run is still working\./)
 assert.deepEqual(history(), [['started'], ['skipped', 'The previous run is still working.']])
 await agents[0].complete(answer)
 // Pressed before Nexus has looked at the finished run.
 await send('job', {action: 'run', id: job().id})
 assert.deepEqual(history(), [['done'], ['skipped', 'The previous run is still working.'], ['started']])
 await agents[1].complete(answer)
 await send('pause')
 await assert.rejects(send('job', {action: 'run', id: job().id}), /The project is paused\./)
 assert.equal(b.runs.length, 2)
})

test('Run now works for a job that is switched off and says when the coordinator is busy', async t => {
 const {agents, save, send, job, history} = fixture(t, '2027-01-04T10:00:00+01:00')
 await save({active: false})
 await send('chat', {text: 'Explain the tests.'})
 await assert.rejects(send('job', {action: 'run', id: job().id}), /The coordinator is busy\./)
 await agents[0].complete(answer)
 await send('job', {action: 'run', id: job().id})
 assert.deepEqual([agents.length, job().active, job().next], [2, false, undefined])
 assert.deepEqual(history(), [['skipped', 'The coordinator is busy.'], ['started']])
})

test('Run now on a one-time job that is already due counts as its run', async t => {
 const {agents, clock, save, send, job} = fixture(t, '2027-01-04T08:00:00+01:00')
 await save({schedule: {kind: 'once', at: at('2027-01-04T09:00:00+01:00')}})
 await send('pause')
 await clock('2027-01-04T09:00:30+01:00')
 await send('resumeQueue')
 await send('job', {action: 'run', id: job().id})
 assert.deepEqual([agents.length, job().active, job().next], [1, false, undefined])
})

test('switching a job off clears its next run and switching it on sets it again', async t => {
 const {agents, clock, save, send, job, next} = fixture(t, '2027-01-04T08:00:00+01:00')
 await save()
 await send('job', {action: 'toggle', id: job().id, active: false})
 assert.deepEqual([job().active, next()], [false, undefined])
 await clock('2027-01-05T09:00:30+01:00')
 assert.equal(agents.length, 0)
 await send('job', {action: 'toggle', id: job().id, active: true})
 assert.deepEqual([job().active, next()], [true, '2027-01-06T08:00:00.000Z'])
 await assert.rejects(send('job', {action: 'toggle', id: job().id, active: 'yes'}), /on or off/)
})

test('a one-time job in the past can be kept but not switched on', async t => {
 const {b, save, send, job} = fixture(t, '2027-01-04T10:00:00+01:00')
 const past = {schedule: {kind: 'once', at: at('2027-01-04T09:00:00+01:00')}} as const
 await assert.rejects(save(past), /future/)
 assert.equal(b.jobs?.length ?? 0, 0)
 await save({...past, active: false})
 await assert.rejects(send('job', {action: 'toggle', id: job().id, active: true}), /future/)
 assert.equal(job().active, false)
})

test('an edit keeps the id, the history and an unchanged time', async t => {
 const {agents, clock, save, job, history, next} = fixture(t, '2027-01-04T08:00:00+01:00')
 await save()
 const id = job().id
 await clock('2027-01-04T09:00:30+01:00')
 await agents[0].complete(answer)
 await clock('2027-01-04T09:01:30+01:00')
 await save({name: 'Daily check', prompt: 'Look for slow tests.', schedule: {kind: 'daily', time: '10:00'}}, id)
 assert.deepEqual([job().id, job().name, job().prompt, history()], [id, 'Daily check', 'Look for slow tests.', [['done']]])
 assert.equal(next(), '2027-01-04T09:00:00.000Z')
})

test('a job that is due keeps its time when only its text is edited', async t => {
 const {agents, clock, save, send, job} = fixture(t, '2027-01-04T08:00:00+01:00')
 await save()
 await send('chat', {text: 'Explain the tests.'})
 await clock('2027-01-04T09:00:30+01:00')
 await save({prompt: 'Look for slow tests.'}, job().id)
 await agents[0].complete(answer)
 await clock('2027-01-04T09:01:30+01:00')
 assert.match(agents[1].options.prompt, /Latest request:\nLook for slow tests\./)
})

test('unknown jobs, unknown actions and invalid jobs are refused', async t => {
 const {b, save, send, job} = fixture(t, '2027-01-04T08:00:00+01:00')
 await assert.rejects(save({name: ''}), /name/)
 await assert.rejects(save({}, 'missing'), /Unknown job/)
 assert.equal(b.jobs?.length ?? 0, 0)
 await save()
 for (const action of ['remove', 'toggle', 'run']) await assert.rejects(send('job', {action, id: 'missing', active: true}), /Unknown job/)
 await assert.rejects(send('job', {action: 'start', id: job().id}), /Unknown job action/)
 await send('job', {action: 'remove', id: job().id})
 assert.equal(b.jobs?.length ?? 0, 0)
})

test('a restart during a run closes it and never starts it twice', async t => {
 const before = fixture(t, '2027-01-04T08:00:00+01:00')
 await before.save()
 await before.clock('2027-01-04T09:00:30+01:00')
 // The power fails, so the run is saved as live.
 const {agents, clock, history} = fixture(t, '2027-01-04T09:20:00+01:00', before.db)
 await clock('2027-01-04T09:20:02+01:00')
 assert.deepEqual([agents.length, history()], [0, [['failed', 'Nexus restarted during this run.']]])
})

// Nexus ends while a step waits in the queue behind work that needs the owner, and is started again at the given time. It
// finds the queue and pauses the project by itself, until the owner presses Resume.
async function restarted(t: TestContext, back: string) {
 const before = fixture(t, '2027-01-04T08:00:00+01:00')
 await before.save()
 const {id: first} = await before.send('add', {title: 'Needs the owner', profile: 'Researcher'})
 const {id: second} = await before.send('add', {title: 'Behind it', profile: 'Researcher', depends: [first]})
 const step = before.b.tasks.find(task => task.id === first)
 assert.ok(step)
 step.status = 'Awaiting approval'
 before.b.auto.push(second)
 before.c.shutdown()
 const after = fixture(t, back, before.db)
 assert.deepEqual([after.b.paused, after.b.pausedBy], [true, 'restart'])
 return after
}
const waiting = ['skipped', 'The project is paused.']

test('a job that came due while the PC was off waits when Nexus has paused the project on its way back', async t => {
 const {agents, clock, send, history, next} = await restarted(t, '2027-01-04T10:00:00+01:00')
 for (const time of ['10:00:02', '10:00:40', '10:30:00']) await clock(`2027-01-04T${time}+01:00`)
 assert.deepEqual([agents.length, history(), next()], [0, [waiting], '2027-01-04T08:00:00.000Z'])
 await send('resumeQueue')
 await clock('2027-01-04T10:31:00+01:00')
 await clock('2027-01-04T10:32:00+01:00')
 assert.deepEqual([agents.length, history(), next()], [1, [waiting, ['started']], '2027-01-05T08:00:00.000Z'])
})

test('however long that pause lasts, the job says so once and then runs once', async t => {
 const {agents, clock, send, history, next} = await restarted(t, '2027-01-04T10:00:00+01:00')
 // Nobody presses Resume for two days, so two more of its times pass.
 for (const time of ['04T10:00:02', '04T18:00:00', '05T09:00:30', '05T09:01:00', '06T09:00:30', '06T12:00:00']) await clock(`2027-01-${time}+01:00`)
 assert.deepEqual([agents.length, history(), next()], [0, [waiting], '2027-01-04T08:00:00.000Z'])
 await send('resumeQueue')
 await clock('2027-01-06T12:01:00+01:00')
 await clock('2027-01-06T12:02:00+01:00')
 assert.deepEqual(history(), [waiting, ['skipped', 'The project was paused (3 runs missed).'], ['started']])
 assert.deepEqual([agents.length, next()], [1, '2027-01-07T08:00:00.000Z'])
})

test('after days without the PC and such a pause, the missed days are named once the job runs', async t => {
 const {agents, clock, send, history} = await restarted(t, '2027-01-07T08:30:00+01:00')
 await clock('2027-01-07T08:30:02+01:00')
 await clock('2027-01-07T08:31:00+01:00')
 assert.deepEqual([agents.length, history()], [0, [waiting]])
 await send('resumeQueue')
 await clock('2027-01-07T08:32:00+01:00')
 assert.deepEqual([agents.length, history()], [1, [waiting, ['skipped', 'Nexus was not running (3 runs missed).'], ['started']]])
})

test('a one-time job whose time passed before a restore is switched off', async t => {
 const before = fixture(t, '2027-01-04T08:00:00+01:00')
 await before.save({schedule: {kind: 'once', at: at('2027-01-04T09:00:00+01:00')}})
 delete before.job().next
 const {agents, clock, job} = fixture(t, '2027-01-04T10:00:00+01:00', before.db)
 await clock('2027-01-04T10:00:02+01:00')
 assert.deepEqual([agents.length, job().active, job().next], [0, false, undefined])
})

test('a damaged job in the saved state is left out and the others still run', async t => {
 const before = fixture(t, '2027-01-04T08:00:00+01:00')
 await before.save()
 const [good] = before.b.jobs ?? []
 const saved = JSON.parse(JSON.stringify(before.db))
 saved.boards[0].jobs = [null, {...good, id: 'no-history', history: undefined}, {...good, schedule: {kind: 'daily', time: '25:00'}}, good]
 const {agents, b, clock} = fixture(t, '2027-01-04T08:00:00+01:00', saved)
 assert.deepEqual(
  b.jobs?.map(job => [job.id, job.history]),
  [
   ['no-history', []],
   [good.id, []]
  ]
 )
 await clock('2027-01-04T09:00:30+01:00')
 assert.equal(agents.length, 1)
})

test('a project without jobs is saved as before', t => {
 const {b} = fixture(t, '2027-01-04T08:00:00+01:00')
 assert.equal('jobs' in b, false)
})

test('a run time that no longer fits the clock is corrected', async t => {
 const {clock, save, job, next} = fixture(t, '2027-01-04T08:00:00+01:00')
 await save()
 job().next = at('2031-01-04T09:00:00+01:00')
 await clock('2027-01-04T08:10:00+01:00')
 assert.equal(next(), '2027-01-04T08:00:00.000Z')
})

test('jobs keep running after the clock was set back', async t => {
 const {agents, clock, save} = fixture(t, '2031-01-04T08:00:00+01:00')
 await clock('2031-01-04T08:01:00+01:00')
 await clock('2027-01-04T08:00:00+01:00')
 await save()
 await clock('2027-01-04T09:00:30+01:00')
 assert.equal(agents.length, 1)
})

test('a typed message cannot pass itself off as a job', async t => {
 const {b, send} = fixture(t, '2027-01-04T08:00:00+01:00')
 await send('chat', {text: 'Explain the tests.', job: 'Morning check'})
 assert.deepEqual([b.chat[0].text, b.chat[0].job, b.runs[0].job], ['Explain the tests.', undefined, undefined])
})
