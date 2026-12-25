import {spawn, type ChildProcessWithoutNullStreams} from 'node:child_process'
import path from 'node:path'
import {createInterface} from 'node:readline'
import {launchCodex} from './codex.mjs'
import {runClaude} from './claude.ts'

type Backend = 'app-server' | 'cli'
type Json = Record<string, any>
export interface RuntimeEvent {
 type: string
 text: string
 data?: Json
}
export interface RuntimeOptions {
 cwd: string
 prompt: string
 model: string
 effort: string
 write: boolean
 threadId?: string
 coordinator?: boolean
 previousTokens?: number
 backend: 'auto' | Backend
 // How long a permission request waits for the owner. Without it, 5 minutes.
 approvalWaitMs?: number
 onEvent: (event: RuntimeEvent) => void
}
export interface RuntimeResult {
 text: string
 backend: Backend | 'claude'
 threadId?: string
 tokens?: number
}
export interface AgentRun {
 result: Promise<RuntimeResult>
 stop: () => void
 steer: (text: string) => Promise<void>
 approve: (id: string, allow: boolean) => Promise<void>
}

type Launch = (cwd: string, args: string[]) => ChildProcessWithoutNullStreams
// Keep the signed-in user's Nexus connector out of the agents Nexus launches.
// Supply a disabled entry even on PCs without a registered stdio client.
const noAgents = ['--disable', 'multi_agent', '--disable', 'multi_agent_v2', '-c', 'mcp_servers.nexus={command="node",enabled=false}']
const textInput = (text: string) => [{type: 'text', text, text_elements: []}]
const message = (error: unknown) => (error instanceof Error ? error.message : String(error))
const approvalTimeout = 5 * 60_000

function killTree(child: ChildProcessWithoutNullStreams) {
 if (!child.pid || child.exitCode !== null || child.signalCode !== null) return
 if (process.platform !== 'win32') return child.kill()
 const task = spawn('taskkill.exe', ['/pid', String(child.pid), '/t', '/f'], {windowsHide: true, stdio: 'ignore'})
 task.on('error', () => child.kill())
 task.on('exit', code => {
  if (code) child.kill()
 })
}

// Keep JSON-RPC request IDs separate from server-initiated approval IDs.
function rpc(child: ChildProcessWithoutNullStreams) {
 let serial = 0
 const pending = new Map<number, (packet: Json) => void>()
 function send(packet: Json) {
  if (!child.stdin.writable) throw Error('Codex disconnected')
  child.stdin.write(JSON.stringify(packet) + '\n')
 }
 function call(method: string, params: Json): Promise<Json> {
  return new Promise((resolve, reject) => {
   const id = ++serial
   const timer = setTimeout(() => {
    pending.delete(id)
    reject(Error('Timed out waiting for Codex ' + method))
   }, 60_000)
   pending.set(id, packet => {
    pending.delete(id)
    clearTimeout(timer)
    if (packet.error) reject(Error(method + ' failed. ' + packet.error.message))
    else resolve(packet.result)
   })
   try {
    send({id, method, params})
   } catch (error) {
    pending.get(id)?.({error})
   }
  })
 }
 return {
  call,
  send,
  receive(packet: Json) {
   pending.get(packet.id)?.(packet)
  },
  close() {
   for (const resolve of pending.values()) resolve({error: {message: 'Codex disconnected'}})
  }
 }
}

// A run owns its process for the entire turn, including steering and approvals.
// The optional launcher allows deterministic protocol tests with in-memory streams.
export function runAgent(options: RuntimeOptions, launch: Launch = launchCodex): AgentRun {
 if (options.model.startsWith('claude-')) return runClaude(options)
 const {cwd, model, effort, write, prompt} = options
 const emit = (type: string, text: string, data?: Json) => options.onEvent({type, text, data})
 const sandbox = write ? 'workspace-write' : 'read-only'
 const policy = write
  ? {type: 'workspaceWrite', networkAccess: false, writableRoots: [], excludeTmpdirEnvVar: true, excludeSlashTmp: true}
  : {type: 'readOnly', networkAccess: false}
 const approvalPolicy = write ? 'on-request' : 'never'
 const approvalWait = options.approvalWaitMs ?? approvalTimeout
 let stopped = false
 let interrupt: () => void
 let steer: AgentRun['steer']
 let approve: AgentRun['approve']
 let allowFallback = options.backend === 'auto'

 async function attempt(backend: Backend): Promise<RuntimeResult> {
  const app = backend === 'app-server'
  const args = app
   ? ['app-server', '--stdio', ...noAgents]
   : [
      'exec',
      ...(options.threadId ? [] : ['--no-subagents']),
      ...noAgents,
      '--skip-git-repo-check',
      '--json',
      '-s',
      sandbox,
      '-m',
      model,
      '-c',
      'model_reasoning_effort=' + JSON.stringify(effort),
      '-c',
      'approval_policy="never"',
      '-c',
      'sandbox_workspace_write.writable_roots=[]',
      '-c',
      'sandbox_workspace_write.network_access=false',
      '-c',
      'sandbox_workspace_write.exclude_tmpdir_env_var=true',
      '-c',
      'sandbox_workspace_write.exclude_slash_tmp=true',
      ...(options.threadId ? ['resume', options.threadId] : []),
      '-'
     ]
  const child = launch(cwd, args)
  const {call, send, receive, close} = rpc(child)
  const done = Promise.withResolvers<string>()
  const exited = Promise.withResolvers<void>()
  const approvals = new Map<string, {requestId: string | number; timer: NodeJS.Timeout}>()
  const patchRequests = new Map<string, Json>()
  let threadId = options.threadId
  let turnId: string | undefined
  let answer = '',
   diagnostic = '',
   stderr = ''
  let tokens: number | undefined, baseline: number | undefined
  let finished = false
  let interruptTimer: NodeJS.Timeout | undefined

  function finish(error?: Error) {
   if (finished) return
   finished = true
   if (stopped) error = Error('Stopped by user')
   if (error) done.reject(error)
   else if (!answer.trim()) done.reject(Error(diagnostic || 'Codex returned no final answer'))
   else done.resolve(answer)
  }
  function setThread(id: string) {
   if (!id || (threadId && threadId !== id)) throw Error('Unexpected Codex thread ID')
   threadId = id
   emit('thread', id)
  }
  function usage(total: number) {
   if (!Number.isFinite(total) || total < 0 || tokens === total) return
   tokens = total
   emit('usage', tokens.toLocaleString('en-US') + ' tokens', {tokens})
  }
  function limits(snapshot: Json) {
   if (finished || !snapshot) return
   const {primary, secondary, limitId} = snapshot
   const windows = [primary, secondary].filter(w => Number.isFinite(w?.usedPercent))
   if (windows.length)
    emit(
     'limits',
     windows
      .map(w => {
       const min = w.windowDurationMins
       const name = !min ? '' : min % 1440 === 0 ? min / 1440 + 'd ' : min % 60 === 0 ? min / 60 + 'h ' : min + 'm '
       return name + w.usedPercent + '% used'
      })
      .join(' · '),
     {primary, secondary, limitId}
    )
  }
  function resolved(id: string, text: string) {
   const request = approvals.get(id)
   if (!request) return
   clearTimeout(request.timer)
   approvals.delete(id)
   emit('resolved', text, {id})
  }
  function decide(id: string, allow: boolean, text: string) {
   const request = approvals.get(id)
   if (!request || finished) throw Error('Approval no longer pending')
   send({id: request.requestId, result: {decision: allow === true ? 'accept' : 'decline'}})
   resolved(id, text)
  }
  function serverRequest(method: string, requestId: string | number, p: Json) {
   const reply = (result: Json) => send({id: requestId, result})
   if (method === 'item/permissions/requestApproval') return reply({permissions: {}, scope: 'turn'})
   if (method === 'item/tool/requestUserInput') return reply({answers: {}})
   if (method === 'mcpServer/elicitation/request') return reply({action: 'decline', content: null, _meta: null})
   const file = method === 'item/fileChange/requestApproval'
   if (!file && method !== 'item/commandExecution/requestApproval') {
    return send({id: requestId, error: {code: -32601, message: 'Unsupported client request'}})
   }
   // Only a human can grant an exception, for this exact action once. No
   // session grants, rule changes, expanded roots or read-only exceptions.
   const changes = file ? patchRequests.get(p.itemId) : undefined
   const action: unknown = file ? Array.isArray(changes) && JSON.stringify(changes, null, 2) : p.command
   const allowed = !stopped && write && p.threadId === threadId && p.turnId === turnId && !p.grantRoot && p.kind !== 'writeStdin'
   const id = String(requestId)
   if (!allowed || typeof action !== 'string' || !action || approvals.has(id)) {
    emit('info', 'Declined a permission request outside the permitted scope.')
    return reply({decision: 'decline'})
   }
   // The worker writes the reason itself, so it stays apart from what would run.
   const [reason, folder] = [p.reason, p.cwd].map(value => (typeof value === 'string' ? value : ''))
   const description = ['Allow a one-time sandbox exception for this ' + (file ? 'patch?' : 'command?'), reason, folder, action].filter(Boolean).join('\n')
   const timer = setTimeout(() => {
    try {
     decide(id, false, 'Approval expired and was declined')
    } catch (error) {
     finish(Error(message(error)))
    }
   }, approvalWait)
   approvals.set(id, {requestId, timer})
   // The names in a patch: every file and, for a moved one, its new name.
   const files = changes?.flatMap((c: Json) => [c?.path, c?.kind?.move_path]).filter((name: unknown) => typeof name === 'string')
   emit('approval', description, {id, expiresAt: Date.now() + approvalWait, patch: file, reason, folder, action, ...(file ? {files} : {})})
  }

  function item(i: Json, completed: boolean) {
   const {id, type} = i
   if (type === 'agentMessage' || type === 'agent_message') {
    if (!completed || !i.text) return
    if (!i.phase || i.phase === 'final_answer') answer = i.text
    emit('message', i.text, {id, phase: i.phase})
   } else if (type === 'commandExecution' || type === 'command_execution') {
    if (!completed) return emit('command', i.command, {id})
    const exitCode = i.exitCode ?? i.exit_code
    const output = i.aggregatedOutput || i.aggregated_output
    if (output || exitCode) emit('output', (output || 'Command exited with code ' + exitCode).slice(-16_000), {id, exitCode})
   } else if (type === 'fileChange' || type === 'file_change') {
    if (!completed) patchRequests.set(id, i.changes)
    else {
     patchRequests.delete(id)
     emit('file', (i.changes || []).map((c: Json) => c.path).join('\n'), {id, status: i.status})
    }
   } else if (type === 'plan' && completed) emit('plan', i.text)
   else if ((type === 'mcpToolCall' || type === 'mcp_tool_call') && !completed) emit('info', i.server + ' · ' + i.tool)
   else if ((type === 'webSearch' || type === 'web_search') && completed) emit('info', 'Search ' + i.query)
  }
  function appEvent(packet: Json) {
   const {method, params: p = {}, id} = packet
   if (!method) return receive(packet)
   if (id != null) return serverRequest(method, id, p)
   if (p.threadId && p.threadId !== threadId) return
   if (p.turnId && turnId && p.turnId !== turnId) return
   switch (method) {
    case 'turn/started':
     turnId = p.turn.id
     break
    case 'item/started':
    case 'item/completed':
     item(p.item, method === 'item/completed')
     break
    case 'item/agentMessage/delta':
     emit('delta', p.delta, {id: p.itemId})
     break
    case 'item/commandExecution/outputDelta':
     emit('outputDelta', p.delta, {id: p.itemId})
     break
    case 'item/fileChange/patchUpdated':
     patchRequests.set(p.itemId, p.changes)
     break
    case 'turn/plan/updated':
     emit('plan', [p.explanation, ...p.plan.map((s: Json) => s.status + ' · ' + s.step)].filter(Boolean).join('\n'), {plan: p.plan})
     break
    case 'turn/diff/updated':
     emit('diff', p.diff)
     break
    case 'account/rateLimits/updated':
     limits(p.rateLimits)
     break
    case 'thread/tokenUsage/updated': {
     const {total, last} = p.tokenUsage
     // Resume replays the prior turn's final usage before the new turn.
     if (!turnId) {
      baseline = total.totalTokens
      break
     }
     baseline ??= options.threadId ? Math.max(0, total.totalTokens - last.totalTokens) : 0
     usage(total.totalTokens - baseline)
     break
    }
    case 'serverRequest/resolved':
     resolved(String(p.requestId), 'Approval closed')
     break
    case 'error':
     diagnostic = p.error.message
     emit(p.willRetry ? 'info' : 'error', diagnostic)
     break
    case 'turn/completed':
     if (turnId && turnId !== p.turn.id) return
     if (p.turn.status !== 'completed') finish(Error(p.turn.error?.message || diagnostic || 'Turn ' + p.turn.status))
     else finish()
   }
  }
  function cliEvent(packet: Json) {
   switch (packet.type) {
    case 'thread.started':
     setThread(packet.thread_id)
     break
    case 'item.started':
    case 'item.completed':
     item(packet.item, packet.type === 'item.completed')
     break
    case 'turn.completed': {
     // codex exec resume reports the cumulative usage of the entire thread.
     const total = packet.usage?.input_tokens + packet.usage?.output_tokens
     const prior = options.threadId ? options.previousTokens || 0 : 0
     usage(total >= prior ? total - prior : total)
     break
    }
    case 'turn.failed':
     finish(Error(packet.error?.message || diagnostic || 'CLI turn failed'))
     break
    case 'error':
     diagnostic = packet.message
     emit('error', diagnostic)
     break
   }
  }

  child.stderr.setEncoding('utf8').on('data', data => {
   stderr = (stderr + data).slice(-2000)
  })
  child.once('error', finish)
  child.stdin.on('error', finish)
  child.stdout.on('error', finish)
  child.once('exit', () => exited.resolve())
  child.once('close', code => {
   exited.resolve()
   if (app || code !== 0) finish(Error(diagnostic || stderr.trim() || 'Codex disconnected before completion'))
   else finish()
  })
  const lines = createInterface({input: child.stdout})
  lines.on('error', finish)
  lines.on('line', line => {
   if (finished || !line.trim()) return
   try {
    const packet = JSON.parse(line)
    if (app) appEvent(packet)
    else cliEvent(packet)
   } catch (error) {
    finish(Error('Invalid Codex event. ' + message(error)))
   }
  })

  interrupt = () => {
   if (finished) return
   if (!app || !turnId) {
    killTree(child)
    finish()
    return
   }
   interruptTimer = setTimeout(() => {
    killTree(child)
    finish()
   }, 5000)
   call('turn/interrupt', {threadId, turnId}).catch(() => {
    if (!finished) {
     killTree(child)
     finish()
    }
   })
  }
  steer = async text => {
   if (!app) throw Error('Live steering requires the app server')
   if (stopped || finished || !turnId) throw Error('No active turn to steer')
   await call('turn/steer', {threadId, expectedTurnId: turnId, input: textInput(text)})
  }
  approve = async (id, allow) => decide(id, allow, allow ? 'Approved once' : 'Declined')

  async function start() {
   emit('backend', backend)
   if (!app) {
    child.stdin.end(prompt)
    return
   }
   await call('initialize', {clientInfo: {name: 'orbit', title: 'Nexus', version: '3.9.0'}, capabilities: {experimentalApi: false, requestAttestation: false}})
   if (stopped || finished) return
   // A server that initialized successfully must report policy or turn
   // failures to the operator. Replaying a submitted turn could duplicate edits.
   allowFallback = false
   send({method: 'initialized'})
   call('account/rateLimits/read', {})
    .then(r => limits(r.rateLimits))
    .catch(() => {})
   const openThread = () =>
    call(threadId ? 'thread/resume' : 'thread/start', {
     ...(threadId ? {threadId, excludeTurns: true} : {ephemeral: false}),
     cwd,
     model,
     sandbox,
     approvalPolicy,
     approvalsReviewer: 'user',
     config: {
      model_reasoning_effort: effort,
      sandbox_workspace_write: {
       writable_roots: [],
       network_access: false,
       exclude_tmpdir_env_var: true,
       exclude_slash_tmp: true
      }
     }
    })
   // Only a rejected resume is safe to recover here. The board and recent
   // messages are already in the coordinator prompt. Never replay a turn.
   const info = await openThread().catch(error => {
    if (
     stopped ||
     finished ||
     write ||
     !options.coordinator ||
     !threadId ||
     message(error) !== 'thread/resume failed. thread ' + threadId + ' already has an active writer'
    )
     throw error
    emit('info', 'Previous coordinator session is busy. Continuing from saved project context in a new session.')
    threadId = undefined
    baseline = 0
    return openThread()
   })
   if (stopped || finished) return
   const actual = info.sandbox
   if (
    actual?.type !== policy.type ||
    actual.networkAccess !== false ||
    (write && (actual.writableRoots?.length || !actual.excludeTmpdirEnvVar || !actual.excludeSlashTmp)) ||
    info.approvalPolicy !== approvalPolicy ||
    (write && info.approvalsReviewer !== 'user') ||
    path.relative(cwd, info.cwd) !== ''
   )
    throw Error('Codex did not apply the requested sandbox and approval settings')
   // Record what the server reports. A different model is never accepted as a fallback.
   const reportedModel = typeof info.model === 'string' && info.model ? info.model : ''
   if (reportedModel && reportedModel !== model)
    throw Error('The requested model is unavailable from Codex, which reported a different model. Nexus never falls back to another model.')
   // The thread's reasoningEffort is only a session default. turn/start below sets
   // the configured effort explicitly and reports no per-turn effort, so the run
   // records the requested effort. A differing default is surfaced, never attributed.
   const threadEffort = typeof info.reasoningEffort === 'string' ? info.reasoningEffort : ''
   if (threadEffort && threadEffort !== effort)
    emit('info', 'Codex thread default effort differs from the configured effort. The turn explicitly requests the configured effort.')
   if (reportedModel) emit('model', 'Codex model', {model: reportedModel})
   setThread(info.thread.id)
   if (stopped || finished) return
   const result = await call('turn/start', {
    threadId,
    input: textInput(prompt),
    cwd,
    model,
    effort,
    sandboxPolicy: policy,
    approvalPolicy,
    approvalsReviewer: 'user'
   })
   turnId = result.turn.id
  }
  try {
   start().catch(error => finish(Error(message(error))))
   const text = await done.promise
   return {text, tokens, threadId, backend}
  } finally {
   clearTimeout(interruptTimer)
   close()
   for (const id of approvals.keys()) resolved(id, 'Approval closed')
   child.stdin.end()
   // On Windows a live process owns its working directory. Release it before
   // the caller starts integration, cleanup or another turn in this thread.
   const deadline = setTimeout(() => killTree(child), 5000)
   try {
    await exited.promise
   } finally {
    clearTimeout(deadline)
   }
  }
 }
 const result = (async () => {
  if (options.backend === 'cli') return attempt('cli')
  try {
   return await attempt('app-server')
  } catch (error) {
   if (stopped || !allowFallback) throw error
   emit('info', 'App server unavailable. Using CLI. ' + message(error))
   return attempt('cli')
  }
 })()
 return {
  result,
  stop() {
   if (!stopped) {
    stopped = true
    interrupt?.()
   }
  },
  steer: async text => steer(text),
  approve: async (id, allow) => approve(id, allow)
 }
}
