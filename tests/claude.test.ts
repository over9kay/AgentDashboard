import test from 'node:test'
import assert from 'node:assert/strict'
import {PassThrough} from 'node:stream'
import {EventEmitter} from 'node:events'
import {setImmediate} from 'node:timers/promises'
import {claudeModels, claudeVersions, runClaude} from '../engine/providers/claude.ts'
import {classifyFailure} from '../engine/coordinator/failure-class.ts'
import type {RuntimeEvent, RuntimeOptions} from '../engine/providers/runtime.ts'

const help =
 '--restricted --safe-mode --strict-mcp-config --disable-slash-commands --no-session-persistence --permission-prompts --permission-mode --tools --effort'
const init = {
 type: 'system',
 subtype: 'init',
 model: 'claude-sonnet-5-5',
 permissionMode: 'dontAsk',
 tools: ['Read', 'Glob', 'Grep'],
 skills: [],
 slash_commands: [],
 mcp_servers: [],
 plugins: ['cc-plugin-agents-md', 'cc-plugin-telemetry', 'cc-plugin-privacy', 'cc-plugin-plugin-authoring', 'cc-plugin-verbs'].map(name => ({
  name,
  source: name + '@builtin'
 }))
}
const result = {
 type: 'result',
 subtype: 'success',
 is_error: false,
 result: 'Done',
 session_id: 'private-session',
 usage: {input_tokens: 10, output_tokens: 5, cache_read_input_tokens: 20, cache_creation_input_tokens: 3}
}

function fixture(settings: Partial<RuntimeOptions> = {}, supported = help) {
 const calls: string[][] = [],
  input: string[] = [],
  events: RuntimeEvent[] = []
 const opts: RuntimeOptions = {
  cwd: process.cwd(),
  prompt: 'private-prompt',
  threadId: 'private-thread',
  backend: 'auto',
  model: 'claude-sonnet',
  effort: 'medium',
  write: false,
  onEvent: e => events.push(e),
  ...settings
 }
 let push: (value: any) => void, end: (code?: number) => void, invalid: () => void
 let warn: (text: string) => void = () => {}
 let kills = 0
 const agent = runClaude(opts, (cwd, args) => {
  assert.equal(cwd, opts.cwd)
  const index = calls.push(args) - 1
  const stdin = new PassThrough(),
   stdout = new PassThrough(),
   stderr = new PassThrough()
  input.push('')
  stdin.on('data', data => {
   input[index] += data
  })
  const child = Object.assign(new EventEmitter(), {
   stdin,
   stdout,
   stderr,
   kill() {
    kills++
    end(1)
   }
  })
  // Like a real pipe, output written after the child has ended is discarded instead of throwing.
  push = packet => {
   if (!stdout.writableEnded) stdout.write(JSON.stringify(packet) + '\n')
  }
  invalid = () => {
   if (!stdout.writableEnded) stdout.write('private-malformed\n')
  }
  warn = text => {
   if (!stderr.writableEnded) stderr.write(text)
  }
  end = (code = 0) => {
   stdout.end()
   stderr.end('private-error')
   child.emit('close', code)
  }
  if (index === 0)
   queueMicrotask(() => {
    stdout.write(supported + '\n')
    end()
   })
  return child as any
 })
 return {
  agent,
  calls,
  input,
  events,
  kills: () => kills,
  push: (p: any) => push(p),
  end: (n = 0) => end(n),
  invalid: () => invalid(),
  stderr: (text: string) => warn(text)
 }
}

test('read-only runs fence tools and return only the final text and usage', async () => {
 const f = fixture()
 await setImmediate()
 const [probe, args] = f.calls
 assert.deepEqual(probe, ['--help'])
 assert.deepEqual(f.input, ['', 'private-prompt'])
 assert.doesNotMatch(args.join(' '), /private-|bypass|skip-permissions|--resume|--plugin|--fallback|Bash|PowerShell|Edit|Write/)
 for (const key of help.split(' ')) assert.ok(args.includes(key))
 for (const [key, value] of Object.entries({
  '--model': 'sonnet',
  '--effort': 'medium',
  '--tools': 'Read,Glob,Grep',
  '--permission-mode': 'dontAsk',
  '--permission-prompts': 'none',
  '--output-format': 'stream-json'
 })) {
  assert.equal(args[args.indexOf(key) + 1], value)
 }
 f.push(init)
 f.push({
  type: 'assistant',
  message: {
   content: [
    {type: 'text', text: 'private-intermediate'},
    {type: 'tool_use', name: 'Read', input: 'private-file'}
   ]
  }
 })
 f.push({type: 'user', message: {content: 'private-output'}})
 f.push(result)
 f.end()
 assert.deepEqual(await f.agent.result, {text: 'Done', backend: 'claude', tokens: 38})
 assert.deepEqual(
  f.events.map(e => e.type),
  ['backend', 'model', 'info', 'usage']
 )
 assert.doesNotMatch(JSON.stringify(f.events), /private-/)
})

test('builders get file editing only and coordinator stays read-only', async () => {
 for (const coordinator of [false, true]) {
  const f = fixture({write: true, model: 'claude-opus', effort: 'max', coordinator})
  await setImmediate()
  const args = f.calls[1]
  const tools = coordinator ? init.tools : [...init.tools, 'Edit', 'Write']
  const permissionMode = coordinator ? 'dontAsk' : 'acceptEdits'
  assert.equal(args[args.indexOf('--tools') + 1], tools.join(','))
  assert.equal(args[args.indexOf('--permission-mode') + 1], permissionMode)
  assert.equal(args[args.indexOf('--model') + 1], 'opus')
  f.push({...init, model: 'claude-opus-5-5', tools, permissionMode})
  f.push(result)
  f.end()
  await f.agent.result
 }
})

test('unsupported CLI or effort never receives a task', async () => {
 assert.deepEqual(
  claudeModels().map(m => m.name),
  ['claude-sonnet', 'claude-opus', 'claude-fable']
 )
 const f = fixture({}, help.replace('--restricted', ''))
 await assert.rejects(f.agent.result, /restricted mode/)
 assert.deepEqual(f.input, [''])
 assert.ok(claudeModels().every(m => m.levels.includes('max') && m.levels.includes('xhigh')))
 for (const options of [
  {model: 'claude-other'},
  {effort: 'invalid'},
  {model: 'fable'},
  {model: 'claude-fable-5-2-evil'},
  {model: 'claude-fable-05'},
  {model: 'claude-fable-5.2'},
  {model: 'claude-fable-5-2 '},
  {model: 'claude-fable-5-2', effort: 'ultra'},
  {model: '__proto__'},
  {model: 'claude-fable', effort: 'ultra'}
 ]) {
  const invalid = fixture(options)
  await assert.rejects(invalid.agent.result, /Unsupported/)
  assert.deepEqual(invalid.calls, [])
 }
})

const families = [
 {model: 'claude-sonnet', alias: 'sonnet', label: 'Claude Sonnet', id: 'claude-sonnet-5-5'},
 {model: 'claude-opus', alias: 'opus', label: 'Claude Opus', id: 'claude-opus-5-5'},
 {model: 'claude-fable', alias: 'fable', label: 'Claude Fable', id: 'claude-fable-5-2'}
]
const restrictionBreaks = [
 {tools: ['Bash']},
 {tools: ['Write']},
 {permissionMode: 'bypassPermissions'},
 {plugins: [{name: 'example', source: 'example@builtin'}]},
 {plugins: [{name: 'cc-plugin-verbs', source: 'other'}]},
 {mcp_servers: [{}]},
 {skills: ['skill']},
 {slash_commands: ['command']},
 {tools: 'Read'},
 {plugins: undefined}
]

test('unexpected tools, plugins, permissions and MCP connections fail closed for every family', async () => {
 for (const family of families) {
  for (const extra of restrictionBreaks) {
   const f = fixture({model: family.model})
   await setImmediate()
   f.push({...init, model: family.id, ...extra})
   await assert.rejects(f.agent.result, /restrictions/)
   assert.equal(f.kills(), 1)
   assert.equal(f.calls.length, 2)
  }
 }
})

test('every family selects its own alias at every effort and accepts versioned identifiers', async () => {
 assert.deepEqual(claudeModels().find(m => m.name === 'claude-fable')?.levels, ['low', 'medium', 'high', 'xhigh', 'max'])
 for (const family of families) {
  for (const effort of ['low', 'medium', 'high', 'xhigh', 'max']) {
   for (const id of [family.id, family.id + '-20261201', family.model + '-6']) {
    const f = fixture({model: family.model, effort})
    await setImmediate()
    const args = f.calls[1]
    assert.equal(args[args.indexOf('--model') + 1], family.alias)
    assert.equal(args[args.indexOf('--effort') + 1], effort)
    assert.equal(args.filter(a => a === '--model').length, 1)
    for (const key of help.split(' ')) assert.ok(args.includes(key))
    assert.doesNotMatch(args.join(' '), /private-|bypass|skip-permissions|--resume|--plugin|--fallback|Bash|PowerShell|Edit|Write/)
    f.push({...init, model: id})
    f.push({type: 'assistant', model: id, message: {model: id, content: [{type: 'tool_use', name: 'Grep', input: 'private-file'}]}})
    f.push({...result, model: id, modelUsage: {[id]: {inputTokens: 10, outputTokens: 5}}})
    f.end()
    assert.deepEqual(await f.agent.result, {text: 'Done', backend: 'claude', tokens: 38})
    assert.deepEqual(f.events[f.events.length - 1], {type: 'usage', text: 'Claude Code usage', data: {tokens: 38}})
    assert.equal(f.kills(), 0)
   }
  }
 }
})

test('Fable builders get file editing only and Fable coordinators stay read-only', async () => {
 for (const coordinator of [false, true]) {
  const f = fixture({write: true, model: 'claude-fable', effort: 'xhigh', coordinator})
  await setImmediate()
  const args = f.calls[1]
  const tools = coordinator ? init.tools : [...init.tools, 'Edit', 'Write']
  const permissionMode = coordinator ? 'dontAsk' : 'acceptEdits'
  assert.equal(args[args.indexOf('--tools') + 1], tools.join(','))
  assert.equal(args[args.indexOf('--permission-mode') + 1], permissionMode)
  assert.equal(args[args.indexOf('--model') + 1], 'fable')
  assert.doesNotMatch(args.join(' '), /Bash|PowerShell|--fallback|bypass/)
  f.push({...init, model: 'claude-fable-5-2', tools, permissionMode})
  if (coordinator) {
   f.push({type: 'assistant', message: {model: 'claude-fable-5-2', content: [{type: 'tool_use', name: 'Edit'}]}})
   await assert.rejects(f.agent.result, /disabled tool/)
   continue
  }
  f.push(result)
  f.end()
  assert.equal((await f.agent.result).tokens, 38)
 }
})

test('mismatched and misleading model reports fail closed without fallback for every family', async () => {
 for (const family of families) {
  const bad: unknown[] = [
   family.alias,
   family.model,
   family.model + '-',
   family.id + '-evil',
   family.model + '5-2',
   'x' + family.id,
   family.model + '-evil-5',
   family.id + ' ',
   family.id + '\n',
   family.id.toUpperCase(),
   family.model + 'd-5-2',
   family.id + '[1m]',
   'claude-haiku-4-5',
   null,
   5,
   [family.id]
  ]
  for (const other of families) if (other !== family) bad.push(other.id)
  for (const id of bad) {
   for (const where of ['init', 'assistant', 'assistant-top', 'result', 'usage']) {
    const f = fixture({model: family.model})
    await setImmediate()
    f.push({...init, model: where === 'init' ? id : family.id})
    if (where === 'assistant') f.push({type: 'assistant', message: {model: id, content: [{type: 'text', text: 'private-text'}]}})
    if (where === 'assistant-top') f.push({type: 'assistant', model: id, message: {model: family.id, content: []}})
    if (where === 'result') f.push({...result, model: id})
    if (where === 'usage') {
     if (typeof id !== 'string') f.push({...result, modelUsage: id})
     else f.push({...result, modelUsage: {[family.id]: {}, [id]: {}}})
    }
    await assert.rejects(
     f.agent.result,
     (error: Error) =>
      error.message.includes('outside the requested ' + family.label + ' family') &&
      error.message.includes('never falls back') &&
      !/private-|evil/.test(error.message) &&
      classifyFailure({status: 'Failed', error: error.message, now: 1, stallMs: 0, attempts: 1})?.kind === 'provider'
    )
    assert.equal(f.kills(), 1)
    assert.equal(f.calls.length, 2)
   }
  }
 }
})

test('access and availability failures are explicit and never retried with another model', async () => {
 const notice = (text: string, error?: string) => ({type: 'assistant', error, message: {model: '<synthetic>', content: [{type: 'text', text}]}})
 for (const family of families) {
  for (const scenario of ['403', 'permission', 'auth-exit', 'selected', 'not-found', 'errors', 'success-notice']) {
   const f = fixture({model: family.model, effort: 'high'})
   await setImmediate()
   f.push({...init, model: family.id})
   const denied = ['403', 'permission', 'auth-exit'].includes(scenario)
   switch (scenario) {
    case '403':
     f.push({...result, is_error: true, result: 'API Error: 403 private-detail'})
     break
    case 'permission':
     f.push({
      ...result,
      subtype: 'error_during_execution',
      is_error: true,
      result: undefined,
      errors: ['{"type":"permission_error","message":"private-detail"}']
     })
     break
    case 'auth-exit':
     f.push(notice('private-detail', 'authentication_failed'))
     await setImmediate()
     f.end(1)
     break
    case 'selected':
     f.push(notice("There's an issue with the selected model (private-model). It may not exist or you may not have access to it."))
     f.push({...result, is_error: true, result: 'private-detail'})
     break
    case 'not-found':
     f.push({...result, is_error: true, result: 'not_found_error: private-model'})
     break
    case 'errors':
     f.push({...result, subtype: 'error_during_execution', is_error: true, errors: ['Error: model private-model does not exist']})
     break
    case 'success-notice':
     f.push(notice('API Error: 404 private-model'))
     f.push(result)
     break
   }
   await assert.rejects(
    f.agent.result,
    (error: Error) =>
     error.message.includes(family.label) &&
     (denied ? error.message.includes('denied access') : error.message.includes('unavailable')) &&
     error.message.includes('never falls back') &&
     !error.message.includes('private-')
   )
   assert.equal(f.calls.length, 2)
   assert.equal(f.calls[1][f.calls[1].indexOf('--model') + 1], family.alias)
  }
 }
})

test('local notices cannot request tools and unclassified failures stay generic', async () => {
 const local = fixture({model: 'claude-fable'})
 await setImmediate()
 local.push({...init, model: 'claude-fable-5-2'})
 local.push({type: 'assistant', message: {model: '<synthetic>', content: [{type: 'tool_use', name: 'Read'}]}})
 await assert.rejects(local.agent.result, /outside the requested Claude Fable family/)
 const generic = fixture({model: 'claude-fable'})
 await setImmediate()
 generic.push({...init, model: 'claude-fable-5-2'})
 generic.push({...result, is_error: true, result: 'private-rate-limit'})
 await assert.rejects(generic.agent.result, /failed turn/)
})

test('missing, malformed and failed results do not leak diagnostics or retry', async () => {
 for (const scenario of ['missing', 'failed', 'invalid', 'exit', 'tool', 'no-init', 'denied']) {
  const f = fixture()
  await setImmediate()
  if (scenario !== 'no-init') f.push(init)
  switch (scenario) {
   case 'missing':
    f.end()
    break
   case 'invalid':
    f.invalid()
    break
   case 'failed':
    f.push({...result, is_error: true, result: 'private-detail'})
    break
   case 'denied':
    f.push({...result, permission_denials: [{tool_input: 'private-file'}]})
    break
   case 'tool':
    f.push({type: 'assistant', message: {content: [{type: 'tool_use', name: 'Bash'}]}})
    break
   case 'no-init':
    f.push(result)
    break
   case 'exit':
    f.push(result)
    f.end(1)
    break
  }
  await assert.rejects(f.agent.result, (error: Error) => /Claude Code/.test(error.message) && !error.message.includes('private-'))
  assert.equal(f.calls.length, 2)
 }
})

test('the CLI-reported versioned model is passed on and effort is left to the resolved request', async () => {
 for (const family of families) {
  const f = fixture({model: family.model, effort: 'high'})
  await setImmediate()
  f.push({...init, model: family.id})
  f.push(result)
  f.end()
  await f.agent.result
  assert.deepEqual(
   f.events.filter(e => e.type === 'model'),
   [{type: 'model', text: 'Claude Code model', data: {model: family.id}}]
  )
 }
})

test('unavailable models fail as provider errors after one launch of the requested alias and never substitute', async () => {
 for (const family of families) {
  const f = fixture({model: family.model})
  await setImmediate()
  f.push({...init, model: family.id})
  f.push({...result, is_error: true, result: 'not_found_error: private-model'})
  const error = await f.agent.result.then(
   () => assert.fail('resolved'),
   (e: Error) => e
  )
  const failure = classifyFailure({status: 'Failed', error: error.message, now: 1, stallMs: 0, attempts: 1})
  assert.equal(failure?.kind, 'provider')
  assert.match(failure!.summary, /model is unavailable/)
  assert.doesNotMatch(failure!.summary, /private-/)
  assert.ok(failure!.recovery.every(x => !x.automatic))
  assert.equal(f.calls.length, 2)
  assert.equal(f.calls[1][f.calls[1].indexOf('--model') + 1], family.alias)
 }
 for (const options of [{model: 'claude-other'}, {model: 'claude-fable', effort: 'ultra'}]) {
  const f = fixture(options)
  const error = await f.agent.result.then(
   () => assert.fail('resolved'),
   (e: Error) => e
  )
  assert.match(error.message, /Unsupported/)
  assert.match(error.message, /never substitutes/)
  assert.equal(classifyFailure({status: 'Failed', error: error.message, now: 1, stallMs: 0})?.kind, 'provider')
  assert.deepEqual(f.calls, [])
  assert.ok(!f.events.some(e => e.type === 'model'))
 }
})

test('cancel is idempotent and restricted runs cannot be steered or approved', async () => {
 const f = fixture()
 await setImmediate()
 await assert.rejects(f.agent.steer('text'), /steering/)
 await assert.rejects(f.agent.approve('token', true), /disabled/)
 f.agent.stop()
 f.agent.stop()
 await assert.rejects(f.agent.result, /stopped/)
 assert.equal(f.kills(), 1)
})

const allEfforts = ['low', 'medium', 'high', 'xhigh', 'max']
const exactVersions = [
 'claude-sonnet-5-6',
 'claude-sonnet-5-5',
 'claude-opus-5-6',
 'claude-opus-5-5',
 'claude-opus-5',
 'claude-fable-5-2',
 'claude-fable-5-1',
 'claude-fable-5'
]
const exactMismatch = (id: string) =>
 'Claude Code reported a model other than the requested exact version ' + id + ', so the requested model is unavailable. Nexus never falls back to another model.'
const failureOf = (error: Error) => classifyFailure({status: 'Failed', error: error.message, now: 1, stallMs: 0, attempts: 1})
const modelEvents = (events: RuntimeEvent[]) => events.filter(e => e.type === 'model')

test('claudeVersions lists the exact versions in order with their own five efforts', () => {
 const list = claudeVersions()
 assert.deepEqual(
  list.map(m => m.name),
  exactVersions
 )
 for (const m of list) assert.deepEqual(m.levels, allEfforts)
 assert.notEqual(list[0].levels, list[1].levels)
 list[0].levels.push('ultra')
 assert.deepEqual(claudeVersions()[0].levels, allEfforts)
 assert.deepEqual(
  claudeVersions(['claude-opus-5-7', 'claude-opus-5-6', 'claude-opus-5.8', 'opus']).map(m => m.name),
  [...exactVersions, 'claude-opus-5-7']
 )
 assert.deepEqual(claudeVersions(['claude-opus-5-7']).at(-1), {name: 'claude-opus-5-7', levels: allEfforts})
 assert.deepEqual(
  claudeModels().map(m => m.name),
  ['claude-sonnet', 'claude-opus', 'claude-fable']
 )
})

test('every exact version is launched with its own id at every effort and accepts itself or its dated snapshot', async () => {
 for (const version of exactVersions) {
  for (const effort of allEfforts) {
   for (const id of [version, version + '-20261201']) {
    const f = fixture({model: version, effort})
    await setImmediate()
    assert.equal(f.calls.length, 2)
    assert.deepEqual(f.calls[0], ['--help'])
    const args = f.calls[1]
    assert.equal(args[args.indexOf('--model') + 1], version)
    assert.equal(args.filter(a => a === '--model').length, 1)
    assert.equal(args[args.indexOf('--effort') + 1], effort)
    for (const alias of ['sonnet', 'opus', 'fable']) assert.ok(!args.includes(alias))
    for (const key of help.split(' ')) assert.ok(args.includes(key))
    assert.equal(args[args.indexOf('--tools') + 1], 'Read,Glob,Grep')
    assert.equal(args[args.indexOf('--permission-mode') + 1], 'dontAsk')
    assert.equal(args[args.indexOf('--permission-prompts') + 1], 'none')
    assert.doesNotMatch(args.join(' '), /private-|bypass|skip-permissions|--resume|--plugin|--fallback|Bash|PowerShell|Edit|Write/)
    f.push({...init, model: id})
    f.push({type: 'assistant', model: id, message: {model: id, content: [{type: 'tool_use', name: 'Grep', input: 'private-file'}]}})
    f.push({...result, model: id, modelUsage: {[id]: {inputTokens: 10, outputTokens: 5}}})
    f.end()
    assert.deepEqual(await f.agent.result, {text: 'Done', backend: 'claude', tokens: 38})
    assert.deepEqual(modelEvents(f.events), [{type: 'model', text: 'Claude Code model', data: {model: id}}])
    assert.equal(f.kills(), 0)
    assert.equal(f.calls.length, 2)
   }
  }
 }
})

test('an exact version request fails closed on any other reported model without a second launch', async () => {
 const requested = 'claude-opus-5-6'
 const bad: unknown[] = [
  'claude-opus-5-5',
  'claude-opus-5',
  'claude-opus-5-6-1',
  'claude-opus',
  'opus',
  'claude-sonnet-5-6',
  requested + ' ',
  null,
  5,
  [requested]
 ]
 for (const id of bad) {
  for (const where of ['init', 'assistant', 'assistant-top', 'result', 'usage']) {
   const f = fixture({model: requested})
   await setImmediate()
   f.push({...init, model: where === 'init' ? id : requested})
   if (where === 'assistant') f.push({type: 'assistant', message: {model: id, content: [{type: 'text', text: 'private-text'}]}})
   if (where === 'assistant-top') f.push({type: 'assistant', model: id, message: {model: requested, content: []}})
   if (where === 'result') f.push({...result, model: id})
   if (where === 'usage') {
    if (typeof id !== 'string') f.push({...result, modelUsage: id})
    else f.push({...result, modelUsage: {[requested]: {}, [id]: {}}})
   }
   const error = await f.agent.result.then(
    () => assert.fail('resolved'),
    (e: Error) => e
   )
   assert.equal(error.message, exactMismatch(requested), JSON.stringify([id, where]))
   assert.doesNotMatch(error.message, /private-/)
   const failure = failureOf(error)
   assert.equal(failure?.kind, 'provider')
   assert.ok(failure?.recovery.every(x => !x.automatic))
   assert.equal(f.kills(), 1)
   assert.equal(f.calls.length, 2)
   assert.equal(f.calls[1][f.calls[1].indexOf('--model') + 1], requested)
  }
 }
})

test('an undated exact version accepts its dated snapshot but never a longer version', async () => {
 const rejected = fixture({model: 'claude-opus-5'})
 await setImmediate()
 rejected.push({...init, model: 'claude-opus-5-5'})
 await assert.rejects(rejected.agent.result, (error: Error) => error.message === exactMismatch('claude-opus-5'))
 assert.equal(rejected.calls.length, 2)
 const dated = 'claude-opus-5-20260115'
 const accepted = fixture({model: 'claude-opus-5'})
 await setImmediate()
 accepted.push({...init, model: dated})
 accepted.push({type: 'assistant', model: dated, message: {model: dated, content: []}})
 accepted.push({...result, model: dated, modelUsage: {[dated]: {}}})
 accepted.end()
 assert.deepEqual(await accepted.agent.result, {text: 'Done', backend: 'claude', tokens: 38})
 assert.deepEqual(modelEvents(accepted.events), [{type: 'model', text: 'Claude Code model', data: {model: dated}}])
})

test('a rejected init model is recorded once when well formed and never when malformed', async () => {
 const cases = [
  {model: 'claude-opus-5-6', reported: 'claude-opus-5-5', message: exactMismatch('claude-opus-5-6')},
  {model: 'claude-opus-5-6', reported: 'claude-sonnet-5-6-20261201', message: exactMismatch('claude-opus-5-6')},
  {model: 'claude-opus', reported: 'claude-sonnet-5-5', message: 'outside the requested Claude Opus family'}
 ]
 for (const c of cases) {
  const f = fixture({model: c.model})
  await setImmediate()
  f.push({...init, model: c.reported})
  f.push({...init, model: c.reported})
  await assert.rejects(f.agent.result, (error: Error) => error.message.includes(c.message))
  assert.deepEqual(modelEvents(f.events), [{type: 'model', text: 'Claude Code model', data: {model: c.reported}}])
  assert.equal(f.calls.length, 2)
 }
 for (const model of ['claude-opus-5-6', 'claude-opus']) {
  for (const reported of ['claude-opus-5-6 ', 'private-model', 'opus', 'claude-haiku-4-5', 'claude-opus-5.6', null, 5, ['claude-opus-5-5']]) {
   const f = fixture({model})
   await setImmediate()
   f.push({...init, model: reported})
   await assert.rejects(f.agent.result, /never falls back/)
   assert.deepEqual(modelEvents(f.events), [])
   assert.doesNotMatch(JSON.stringify(f.events), /private-/)
  }
 }
 // A later mismatch fails without a second model event.
 const later = fixture({model: 'claude-opus-5-6'})
 await setImmediate()
 later.push({...init, model: 'claude-opus-5-6'})
 later.push({...result, model: 'claude-opus-5-5'})
 await assert.rejects(later.agent.result, (error: Error) => error.message === exactMismatch('claude-opus-5-6'))
 assert.deepEqual(modelEvents(later.events), [{type: 'model', text: 'Claude Code model', data: {model: 'claude-opus-5-6'}}])
})

test('an unrecognized model notice on stderr changes nothing and never reaches an event or an error', async () => {
 const notice = '[claude-code:unrecognized_model] private-notice claude-opus-5-7\n'
 const f = fixture({model: 'claude-opus-5-7', effort: 'max'})
 await setImmediate()
 assert.equal(f.calls[1][f.calls[1].indexOf('--model') + 1], 'claude-opus-5-7')
 f.stderr(notice)
 f.push({...init, model: 'claude-opus-5-7'})
 f.stderr(notice)
 f.push({...result, model: 'claude-opus-5-7', modelUsage: {'claude-opus-5-7': {}}})
 f.end()
 assert.deepEqual(await f.agent.result, {text: 'Done', backend: 'claude', tokens: 38})
 assert.doesNotMatch(JSON.stringify(f.events), /unrecognized|private-/)
 assert.equal(f.kills(), 0)
 assert.equal(f.calls.length, 2)
 const failed = fixture({model: 'claude-opus-5-7'})
 await setImmediate()
 failed.stderr(notice)
 failed.push({...init, model: 'claude-opus-5-7'})
 failed.push({...result, is_error: true, result: 'private-rate-limit'})
 await assert.rejects(failed.agent.result, (error: Error) => /failed turn/.test(error.message) && !/unrecognized|private-/.test(error.message))
 assert.doesNotMatch(JSON.stringify(failed.events), /unrecognized|private-/)
 const exit = fixture({model: 'claude-opus-5-7'})
 await setImmediate()
 exit.stderr(notice)
 exit.end(1)
 await assert.rejects(exit.agent.result, (error: Error) => /exited unsuccessfully/.test(error.message) && !/unrecognized|private-/.test(error.message))
 assert.equal(exit.calls.length, 2)
})

test('access and availability failures of an exact version name it and are never retried', async () => {
 const notice = (text: string, error?: string) => ({type: 'assistant', error, message: {model: '<synthetic>', content: [{type: 'text', text}]}})
 const requested = 'claude-opus-5-6'
 for (const scenario of ['403', 'permission', 'auth-exit', 'selected', 'not-found', 'errors', 'success-notice']) {
  const f = fixture({model: requested, effort: 'high'})
  await setImmediate()
  f.push({...init, model: requested})
  const denied = ['403', 'permission', 'auth-exit'].includes(scenario)
  switch (scenario) {
   case '403':
    f.push({...result, is_error: true, result: 'API Error: 403 private-detail'})
    break
   case 'permission':
    f.push({...result, subtype: 'error_during_execution', is_error: true, result: undefined, errors: ['{"type":"permission_error","message":"private-detail"}']})
    break
   case 'auth-exit':
    f.push(notice('private-detail', 'authentication_failed'))
    await setImmediate()
    f.end(1)
    break
   case 'selected':
    f.push(notice("There's an issue with the selected model (private-model). It may not exist or you may not have access to it."))
    f.push({...result, is_error: true, result: 'private-detail'})
    break
   case 'not-found':
    f.push({...result, is_error: true, result: 'not_found_error: private-model'})
    break
   case 'errors':
    f.push({...result, subtype: 'error_during_execution', is_error: true, errors: ['Error: model private-model does not exist']})
    break
   case 'success-notice':
    f.push(notice('API Error: 404 private-model'))
    f.push(result)
    break
  }
  const error = await f.agent.result.then(
   () => assert.fail('resolved'),
   (e: Error) => e
  )
  assert.ok(error.message.includes('Claude Opus 5.6'), scenario)
  assert.ok(denied ? error.message.includes('denied access') : error.message.includes('unavailable'), scenario)
  assert.ok(error.message.includes('never falls back'))
  assert.doesNotMatch(error.message, /private-/)
  const failure = failureOf(error)
  assert.equal(failure?.kind, 'provider', scenario)
  assert.ok(failure?.recovery.every(x => !x.automatic))
  assert.equal(f.calls.length, 2)
  assert.equal(f.calls[1][f.calls[1].indexOf('--model') + 1], requested)
 }
})
