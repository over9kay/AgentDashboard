import assert from 'node:assert/strict'
import {EventEmitter} from 'node:events'
import {PassThrough} from 'node:stream'
import test from 'node:test'
import {setImmediate} from 'node:timers/promises'
import {runAgent, type RuntimeEvent, type RuntimeOptions} from './engine/providers/runtime.ts'
import {classifyFailure} from './engine/coordinator/failure-class.ts'

// Simulate the two line protocols without launching processes or spending quota.
function fixture(settings: Partial<RuntimeOptions> = {}, badInit = false, busy = false, reported: object = {}) {
 const events: RuntimeEvent[] = [],
  launches: string[][] = [],
  requests: any[] = []
 const opts: RuntimeOptions = {
  cwd: process.cwd(),
  model: 'test-model',
  prompt: 'test',
  write: true,
  backend: 'auto',
  effort: 'low',
  onEvent: e => events.push(e),
  ...settings
 }
 let push: (packet: unknown) => void, end: () => void
 const agent = runAgent(opts, (_cwd, args) => {
  launches.push(args)
  const stdin = new PassThrough(),
   stdout = new PassThrough(),
   stderr = new PassThrough()
  const child = Object.assign(new EventEmitter(), {stdin, stdout, stderr})
  push = packet => stdout.write(JSON.stringify(packet) + '\n')
  end = () => {
   stdout.end()
   child.emit('exit', 0)
   child.emit('close', 0)
  }
  if (args[0] === 'exec') return child as any
  stdin.on('finish', end)
  stdin.on('data', data => {
   const request = JSON.parse(String(data))
   const {id, method, params} = request
   requests.push(request)
   switch (method) {
    case 'initialize':
     return push(badInit ? {id, error: {message: 'unavailable'}} : {id, result: {}})
    case 'account/rateLimits/read':
     return push({id, result: {rateLimits: {primary: {usedPercent: 20, windowDurationMins: 300}}}})
    case 'thread/resume':
    case 'thread/start':
     if (method === 'thread/resume' && busy) return push({id, error: {message: 'thread ' + params.threadId + ' already has an active writer'}})
     if (method === 'thread/resume')
      push({method: 'thread/tokenUsage/updated', params: {threadId: 'thread', turnId: 'old', tokenUsage: {total: {totalTokens: 100}, last: {totalTokens: 30}}}})
     return push({
      id,
      result: {
       ...params,
       ...reported,
       thread: {id: 'thread'},
       sandbox: opts.write
        ? {type: 'workspaceWrite', networkAccess: false, writableRoots: [], excludeTmpdirEnvVar: true, excludeSlashTmp: true}
        : {type: 'readOnly', networkAccess: false}
      }
     })
    case 'turn/start':
     return push({id, result: {turn: {id: 'turn'}}})
    case 'turn/steer':
     return push({id, result: {}})
    case 'turn/interrupt':
     push({id, result: {}})
     push({method: 'turn/completed', params: {threadId: 'thread', turn: {id: 'turn', status: 'interrupted'}}})
   }
  })
  return child as any
 })
 const notify = (method: string, values: object = {}, id?: string | number) => push({method, id, params: {threadId: 'thread', turnId: 'turn', ...values}})
 const done = () => notify('turn/completed', {turn: {id: 'turn', status: 'completed'}})
 return {agent, requests, events, launches, notify, done, push: (p: unknown) => push(p), end: () => end()}
}

test('resume preserves role policy, streams scoped events and counts only this turn', async () => {
 const {agent, requests, events, notify, done} = fixture({threadId: 'thread', write: false})
 await setImmediate()
 const resume = requests.find(r => r.method === 'thread/resume').params
 assert.equal(resume.sandbox, 'read-only')
 assert.equal(resume.approvalPolicy, 'never')
 const turn = requests.find(r => r.method === 'turn/start').params
 assert.equal(turn.model, 'test-model')
 assert.equal(turn.effort, 'low')
 assert.deepEqual(turn.sandboxPolicy, {type: 'readOnly', networkAccess: false})
 await agent.steer('check again')
 assert.equal(requests.at(-1).params.expectedTurnId, 'turn')
 notify('item/agentMessage/delta', {itemId: 'm', delta: 'reply'})
 notify('item/completed', {item: {type: 'reasoning', text: 'hidden'}})
 notify('item/completed', {item: {type: 'agentMessage', id: 'm', phase: 'final_answer', text: 'reply'}})
 notify('item/completed', {threadId: 'another', item: {type: 'agentMessage', text: 'wrong thread'}})
 notify('thread/tokenUsage/updated', {tokenUsage: {total: {totalTokens: 155}, last: {totalTokens: 20}}})
 notify('turn/diff/updated', {diff: 'patch'})
 notify('turn/plan/updated', {plan: [{status: 'completed', step: 'step'}]})
 notify('item/commandExecution/requestApproval', {command: 'blocked'}, 'read')
 done()
 assert.deepEqual(await agent.result, {threadId: 'thread', tokens: 55, text: 'reply', backend: 'app-server'})
 assert(events.some(e => e.type === 'limits' && e.text === '5h 20% used'))
 assert(events.some(e => e.type === 'plan' && e.data?.plan.length === 1))
 assert(events.some(e => e.type === 'diff' && e.text === 'patch'))
 assert(events.some(e => e.type === 'delta' && e.text === 'reply'))
 assert(!events.some(e => e.type === 'approval' || e.text === 'hidden'))
 assert.deepEqual(requests.at(-1), {id: 'read', result: {decision: 'decline'}})
})

test('busy coordinator resumes in a new read-only session before submitting exactly one turn', async () => {
 const {agent, requests, notify, done} = fixture({threadId: 'busy', write: false, coordinator: true, prompt: 'saved board'}, false, true)
 await setImmediate()
 const methods = requests.map(r => r.method).filter(m => /^(thread|turn)\//.test(m))
 assert.deepEqual(methods, ['thread/resume', 'thread/start', 'turn/start'])
 const start = requests.find(r => r.method === 'thread/start').params
 assert.equal(start.threadId, undefined)
 assert.equal(start.sandbox, 'read-only')
 assert.equal(start.approvalPolicy, 'never')
 const turn = requests.find(r => r.method === 'turn/start').params
 assert.equal(turn.threadId, 'thread')
 assert.equal(turn.input[0].text, 'saved board')
 notify('item/completed', {item: {type: 'agentMessage', text: 'ok'}})
 done()
 assert.equal((await agent.result).threadId, 'thread')
})

test('busy workers never silently lose session context', async () => {
 for (const settings of [
  {write: true, coordinator: true},
  {write: false, coordinator: false}
 ]) {
  const {agent, requests} = fixture({...settings, threadId: 'busy'}, false, true)
  await assert.rejects(agent.result, /active writer/)
  assert.ok(!requests.some(r => r.method === 'thread/start' || r.method === 'turn/start'))
 }
})

test('only explicit one-time approvals pass, unanswered requests expire, stop interrupts', async t => {
 t.mock.timers.enable({apis: ['setTimeout']})
 const {agent, requests, events, notify} = fixture()
 await setImmediate()
 notify('item/commandExecution/requestApproval', {command: 'example'}, 1)
 assert(events.some(e => e.type === 'approval' && e.data?.id === '1' && e.text.includes('example')))
 await agent.approve('1', true)
 assert.deepEqual(requests.at(-1), {id: 1, result: {decision: 'accept'}})
 await assert.rejects(agent.approve('1', true))
 notify('item/permissions/requestApproval', {permissions: {network: {enabled: true}}}, 2)
 assert.deepEqual(requests.at(-1).result.permissions, {})
 notify('item/fileChange/requestApproval', {grantRoot: 'other'}, 3)
 assert.deepEqual(requests.at(-1).result, {decision: 'decline'})
 notify('item/commandExecution/requestApproval', {command: 'other example'}, 4)
 t.mock.timers.tick(5 * 60_000)
 assert.deepEqual(requests.at(-1), {id: 4, result: {decision: 'decline'}})
 assert.equal(events.filter(e => e.type === 'resolved').length, 2)
 agent.stop()
 await assert.rejects(agent.result, /Stopped by user/)
 assert.equal(requests.at(-1).method, 'turn/interrupt')
})

test('an unanswered request waits as long as the owner allows', async t => {
 t.mock.timers.enable({apis: ['setTimeout', 'Date'], now: 1000})
 const wait = 30 * 60_000
 const {agent, requests, events, notify, done} = fixture({approvalWaitMs: wait})
 await setImmediate()
 notify('item/commandExecution/requestApproval', {itemId: 'command', command: 'npm install', cwd: 'C:\\Sample', reason: 'Needs a library'}, 'late')
 await setImmediate()
 assert.deepEqual(events.find(e => e.type === 'approval')?.data, {
  id: 'late',
  expiresAt: 1000 + wait,
  patch: false,
  reason: 'Needs a library',
  folder: 'C:\\Sample',
  action: 'npm install'
 })
 t.mock.timers.tick(wait - 1)
 await setImmediate()
 assert.equal(
  requests.some(r => r.id === 'late'),
  false
 )
 t.mock.timers.tick(1)
 await setImmediate()
 assert.deepEqual(requests.find(r => r.id === 'late')?.result, {decision: 'decline'})
 notify('item/completed', {item: {type: 'agentMessage', phase: 'final_answer', text: 'done'}})
 done()
 await agent.result
})

test('a request to change files names each of them, with the new name of a moved one', async () => {
 const {agent, events, notify} = fixture()
 await setImmediate()
 const changes = [
  {path: 'src/a.ts', kind: {type: 'update', move_path: null}, diff: '+a'},
  {path: 'notes.txt', kind: {type: 'update', move_path: '.env'}, diff: '+b'},
  {path: 'new.txt', kind: {type: 'add'}, diff: '+c'}
 ]
 notify('item/started', {item: {type: 'fileChange', id: 'patch', changes}})
 notify('item/fileChange/requestApproval', {itemId: 'patch'}, 5)
 agent.stop()
 await assert.rejects(agent.result, /Stopped by user/)
 const event = events.find(e => e.type === 'approval')
 assert.deepEqual(event?.data?.files, ['src/a.ts', 'notes.txt', '.env', 'new.txt'])
 assert.deepEqual([event.data.patch, event.data.action, event.data.reason, event.data.folder], [true, JSON.stringify(changes, null, 2), '', ''])
 assert(event.text.endsWith(event.data.action))
})

test('only a text can be a command, and anything else a worker says about it is left out', async () => {
 const {agent, requests, events, notify} = fixture()
 await setImmediate()
 for (const command of [['npm', 'test'], {}, 7, '', null]) {
  notify('item/commandExecution/requestApproval', {command}, 'odd')
  assert.deepEqual(requests.at(-1), {id: 'odd', result: {decision: 'decline'}}, JSON.stringify(command))
 }
 assert(!events.some(e => e.type === 'approval'))
 notify('item/commandExecution/requestApproval', {command: 'npm test', reason: ['a'], cwd: {}}, 'text')
 agent.stop()
 await assert.rejects(agent.result, /Stopped by user/)
 const event = events.find(e => e.type === 'approval')
 assert.deepEqual([event?.data?.reason, event?.data?.folder], ['', ''])
 assert.equal(event?.text, 'Allow a one-time sandbox exception for this command?\nnpm test')
})

test('startup failure can fall back to sandboxed CLI, preserving thread and result', async () => {
 const {agent, launches, push, end} = fixture({threadId: 'thread', previousTokens: 10}, true)
 await setImmediate()
 assert.equal(launches[1][0], 'exec')
 for (const args of launches) assert(args.includes('mcp_servers.nexus={command="node",enabled=false}'))
 assert(launches[1].includes('workspace-write'))
 assert.deepEqual(launches[1].slice(-3), ['resume', 'thread', '-'])
 assert(!launches[1].includes('--no-subagents'))
 await assert.rejects(agent.steer('test'), /requires the app server/)
 push({type: 'thread.started', thread_id: 'thread'})
 push({type: 'item.completed', item: {type: 'agent_message', text: 'ok'}})
 push({type: 'turn.completed', usage: {input_tokens: 10, output_tokens: 4}})
 end()
 assert.deepEqual(await agent.result, {threadId: 'thread', tokens: 4, text: 'ok', backend: 'cli'})
})

test('a disconnect after starting a turn never replays work through the CLI', async () => {
 const {agent, launches, end} = fixture()
 await setImmediate()
 end()
 await assert.rejects(agent.result, /disconnected/)
 assert.equal(launches.length, 1)
})

test('the app server reported model is passed on, a thread default effort is never attributed to the turn', async () => {
 const {agent, requests, events, notify, done} = fixture({write: false}, false, false, {reasoningEffort: 'medium'})
 await setImmediate()
 // Only the model is provider evidence. The requested effort stays the run's effort.
 assert.deepEqual(
  events.filter(e => e.type === 'model'),
  [{type: 'model', text: 'Codex model', data: {model: 'test-model'}}]
 )
 assert.ok(!events.some(e => e.type === 'model' && (e.data as any)?.effort !== undefined))
 // The contradiction is surfaced rather than silently accepted, and the turn still requests the configured effort.
 assert.ok(events.some(e => e.type === 'info' && /default effort differs/.test(e.text)))
 assert.equal(requests.find(r => r.method === 'turn/start').params.effort, 'low')
 notify('item/completed', {item: {type: 'agentMessage', text: 'ok'}})
 done()
 assert.equal((await agent.result).text, 'ok')
})

test('a matching thread default effort raises no notice', async () => {
 const {agent, events, notify, done} = fixture({write: false}, false, false, {reasoningEffort: 'low'})
 await setImmediate()
 assert.ok(!events.some(e => e.type === 'info' && /default effort/.test(e.text)))
 assert.deepEqual(
  events.filter(e => e.type === 'model').map(e => e.data),
  [{model: 'test-model'}]
 )
 notify('item/completed', {item: {type: 'agentMessage', text: 'ok'}})
 done()
 assert.equal((await agent.result).text, 'ok')
})

test('a different reported model fails before any turn and never falls back to the CLI', async () => {
 const {agent, requests, launches, events} = fixture({}, false, false, {model: 'other-model'})
 const error = await agent.result.then(
  () => assert.fail('resolved'),
  (e: Error) => e
 )
 assert.match(error.message, /never falls back to another model/)
 assert.ok(!requests.some(r => r.method === 'turn/start'))
 assert.equal(launches.length, 1)
 assert.ok(!events.some(e => e.type === 'model'))
 // The mismatch is a provider failure that is never retried automatically.
 const failure = classifyFailure({status: 'Failed', error: error.message, now: 1, stallMs: 0, attempts: 1})
 assert.equal(failure?.kind, 'provider')
 assert.match(failure!.summary, /model is unavailable/)
 assert.ok(failure!.recovery.every(x => !x.automatic))
})

test('the CLI reports no model, so nothing claims a provider-reported value', async () => {
 const {agent, events, push, end} = fixture({backend: 'cli'})
 await setImmediate()
 push({type: 'thread.started', thread_id: 'thread'})
 push({type: 'item.completed', item: {type: 'agent_message', text: 'ok'}})
 end()
 assert.equal((await agent.result).backend, 'cli')
 assert.ok(!events.some(e => e.type === 'model'))
})

test('an unfinished commentary message cannot pass as a final answer', async () => {
 const {agent, notify, done} = fixture()
 await setImmediate()
 notify('item/completed', {item: {type: 'agentMessage', phase: 'commentary', text: 'working'}})
 done()
 await assert.rejects(agent.result, /no final answer/)
})
