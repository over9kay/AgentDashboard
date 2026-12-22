import {execFileSync} from 'node:child_process'
import {existsSync} from 'node:fs'
import {join, resolve} from 'node:path'
import WebSocket from 'ws'
import {parseGitHub} from '../github/import-github.ts'
import {displayName} from '../../engine/workspace/projects.ts'
import {activeBoard} from '../../engine/workspace/graph.ts'
import {validWorkspaceAction} from '../../src/shared/orbit-actions.js'
import {validAction} from '../../engine/verification/verification.ts'
import {teamFor} from '../../engine/coordinator/team-presets.ts'
import {nexusRpc} from './nexus-mcp.ts'
import {describeLocal, describeEngine, peerStatus, supports} from '../../src/shared/contract.ts'
import {redactSummary} from '../../engine/coordinator/failure-class.ts'

const endpoint = 'wss://stats.liquidbrain.games/orbit/device'
const projects = new Map([
 ['Kugelbrause', 'C:\\AIProjects\\Kugelbrause'],
 ['AgentDashboard', 'C:\\AIProjects\\AgentDashboard']
])
const clip = (s, n) => String(s ?? '').slice(0, n)
const field = (s, n) => typeof s === 'string' && s.trim() && s.length <= n
const paired = b => {
 const binding = b.ownerProject
 const expected = binding ? binding.name === b.name && binding.root : projects.get(b.name)
 return !!expected && resolve(b.root).toLowerCase() === resolve(expected).toLowerCase()
}
const canRun = b => b.mode === 'verified' && !!b.check?.trim()
// Remote clients see only the active team label and the effective routing metadata they need.
// The preset library, prompts, scopes, enforcement and timeouts stay on This PC.
const teamLabel = team => clean(team?.name, 60).trim() || 'Custom team'

const num = value => (Number.isFinite(value) ? value : 0)
const shortHash = value => (typeof value === 'string' && /^[a-f0-9]{7,64}$/i.test(value) ? value.slice(0, 12) : '')
const identifier = value => (typeof value === 'string' && /^[\w.-]{1,80}$/.test(value) ? value : '')
const clean = (value, n = 100) =>
 typeof value === 'string'
  ? value
     .slice(0, n)
     .replace(/(?:file:\/\/\/|\b[a-z]:[\\/]|\\\\|(?<![\w/:])(?:~|\.\.?)?\/)[^\r\n"<>]*/gi, '[path]')
     .replace(/(?<![\w./\\-])(?:\.\.?\\|[\w.-]+[\\/])[\w.\\/-]+/g, '[path]')
  : ''
// A run's failure reaches Remote as its kind and a redacted summary only: no recovery list, attempts or times.
const failureKinds = new Set(['stall', 'provider', 'permission', 'verification', 'interrupted', 'unknown'])
function remoteFailure(f) {
 if (!f || typeof f !== 'object') return
 return {kind: failureKinds.has(f.kind) ? f.kind : 'unknown', summary: clean(redactSummary(typeof f.summary === 'string' ? f.summary : ''), 240)}
}
// The recorded model and effort, and whether the provider reported them or they are the resolved request.
function remoteActual(a) {
 if (!a || typeof a !== 'object') return
 const source = s => (s === 'provider' ? 'provider' : 'requested')
 return {model: identifier(a.model), effort: identifier(a.effort), modelSource: source(a.modelSource), effortSource: source(a.effortSource)}
}
const phases = new Set([
 'Starting',
 'Creating worktree',
 'Installing npm dependencies',
 'Waiting for npm installer',
 'Retrying npm after a Windows file lock',
 'Resolving public npm dependencies',
 'Downloading missing npm packages',
 'Preparing Python dependencies',
 'Preparing worktree',
 'Implementing',
 'Planning',
 'Inspecting',
 'Waiting for integration',
 'Preparing combined revision',
 'Preparing test environment',
 'Testing combined revision',
 'Independent review',
 'Configured check passed',
 'Awaiting approval'
])
const eventLabels = new Map(
 Object.entries({
  state: 'Run updated',
  phase: 'Phase changed',
  queue: 'Queue updated',
  task: 'Task updated',
  merge: 'Integration updated',
  file: 'Working files updated',
  guidance: 'Guidance received',
  plan: 'Plan updated',
  message: 'Agent replied',
  approval: 'Permission requested',
  resolved: 'Permission resolved',
  error: 'Agent reported an error',
  command: 'Command activity'
 })
)
// The event stream contains raw agent output. Only interpret known lifecycle markers.
function trace(b, runs, tasks) {
 return b.events
  .filter(e => eventLabels.has(e.type))
  .slice(0, 80)
  .map(e => {
   const run = runs.get(e.run),
    task = tasks.get(e.task || run?.task)
   let msg = eventLabels.get(e.type)
   if (e.type === 'phase' && phases.has(e.msg)) msg = e.msg
   if (e.type === 'state' || e.type === 'task' || e.type === 'queue') {
    const marker = /^(Started|Succeeded|Failed|Blocked|Stopped|Needs review|Awaiting approval|Retry scheduled|pause|resumeQueue|queue|add|edit)(?: · |$)/.exec(
     e.msg
    )?.[1]
    if (marker) msg = {pause: 'Queue paused', resumeQueue: 'Queue resumed', queue: 'Tasks queued', add: 'Task added', edit: 'Task edited'}[marker] || marker
   }
   if (e.title === 'Local Git sync') msg = /^Both local branches are at [a-f0-9]{10}\.$/.test(e.msg) ? e.msg : 'Local sync status updated'
   if (e.title === 'Coordinator' && /^All \d+ assigned steps completed\.$/.test(e.msg)) msg = e.msg
   if (e.type === 'merge') msg = /^(Merged [a-f0-9]{10}|No changes|Awaiting approval)(?: · |$)/.exec(e.msg)?.[1] || msg
   const label = ['Git', 'Local Git sync', 'Operator', 'Coordinator', 'Scheduler', 'Budget'].includes(e.title) ? e.title : run?.profile || 'Nexus'
   return {
    seq: num(e.seq),
    time: num(e.time),
    run: run?.id,
    task: task?.id,
    type: e.type,
    title: label,
    msg: task ? msg + ' · ' + task.title.slice(0, 100) : msg
   }
  })
}
function dashboard(store, allowed, selected) {
 const {db} = store
 const s = JSON.parse(store.payload()).resources
 const sample = p => ({at: num(p.at), cpu: Number.isFinite(p.cpu) ? p.cpu : null, gpu: Number.isFinite(p.gpu) ? p.gpu : null, ram: num(p.ram)})
 const team = teamFor(db, selected)
 const model = clean(team.model),
  effort = clean(team.effort)
 const profiles = team.profiles.slice(0, 64).map(p => ({name: clean(p.name), role: identifier(p.role), model: clean(p.model), effort: clean(p.effort)}))
 const boards = allowed.map(b => {
  const board = {
   name: b.name,
   canRun: canRun(b),
   root: '',
   memory: '',
   memoryLog: [],
   mode: identifier(b.mode),
   paused: !!b.paused,
   slots: num(b.slots),
   feedSince: num(b.feedSince),
   used: num(b.used),
   budget: num(b.budget),
   parallel: !!b.parallel,
   tasks: [],
   events: [],
   chat: [],
   auto: [],
   runs: b.runs
    .filter(r => r.live && !r.conversationTurn)
    .slice(0, 64)
    .map(r => ({live: true, parentRun: identifier(r.parentRun)}))
  }
  if (b !== selected) return board
  b = activeBoard(b)
  if (b.cloudAlert) board.cloudAlert = clean(b.cloudAlert, 250)
  if (b.releases) board.releases = b.releases.slice(0, 20).map(({id, at, sha, status, branch}) => ({id, at, sha, status, branch}))
  if (b.publishing?.enabled) {
   const {url, branch, deploy} = b.publishing
   board.publishing = {enabled: true, url: clip(url, 170), branch: clip(branch, 120), deploy: deploy === true}
   board.publishStatus = clean(b.publishStatus, 220)
  }
  board.layout = b.layout
  board.pins = b.pins.slice(0, 80)
  board.autoArchiveDays = num(b.autoArchiveDays)
  board.archiveCount = b.archiveCount
  board.conversationCount = b.conversationCount
  board.sessionId = identifier(b.sessionId)
  if (b.verification) {
   const {status, selected: choice, options, message} = b.verification
   board.verification = {
    status: identifier(status),
    taskId: identifier(b.verification.taskId),
    selected: identifier(choice),
    message: clean(message, 360),
    options: options.slice(0, 24).map(o => ({id: identifier(o.id), label: clean(o.label), reason: clean(o.reason, 200)}))
   }
  }
  board.hasCustomCheck = !!(b.check || b.setup) && !b.verification?.selected
  // Keep the newest tasks and messages within a shared per-section text budget.
  let remaining = 240000
  function bounded(text, max) {
   const result = clean(text, Math.min(max, remaining))
   remaining = Math.max(0, remaining - result.length)
   return result
  }
  board.tasks = b.tasks
   .slice(-250)
   .reverse()
   .map(t => ({
    id: identifier(t.id),
    kind: identifier(t.kind) || 'task',
    due: identifier(t.due),
    created: num(t.created),
    title: clean(t.title, 360),
    detail: bounded(t.detail, 12000),
    criteria: bounded(t.criteria, 4000),
    scope: '',
    status: clean(t.status, 40),
    profile: clean(t.profile),
    model: clean(t.model),
    effort: clean(t.effort),
    priority: num(t.priority),
    attempts: num(t.attempts),
    parent: identifier(t.parent),
    depends: t.depends.slice(0, 64).map(identifier).filter(Boolean),
    retryAt: num(t.retryAt)
   }))
   .reverse()
  board.auto = b.auto.slice(0, 250).map(identifier).filter(Boolean)
  board.runs = b.runs
   .filter((r, i) => i < 100 || r.live)
   .slice(0, 164)
   .map(r => ({
    id: identifier(r.id),
    task: identifier(r.task),
    parentRun: identifier(r.parentRun),
    profile: clean(r.profile),
    role: identifier(r.role),
    conversationTurn: !!r.conversationTurn,
    status: clean(r.status, 40),
    live: !!r.live,
    phase: phases.has(r.phase) ? r.phase : clean(r.status, 40),
    main: !!r.main,
    time: num(r.time),
    last: num(r.last),
    finished: num(r.finished),
    tokens: num(r.tokens),
    attempt: num(r.attempt),
    model: clean(r.model),
    effort: clean(r.effort),
    mode: identifier(r.mode),
    merge: shortHash(r.merge),
    checkStatus: identifier(r.checkStatus),
    reviewStatus: identifier(r.reviewStatus),
    dismissed: !!r.dismissed,
    approvalCount: Array.isArray(r.approvals) ? r.approvals.length : 0,
    approvals: [],
    ...(r.failure ? {failure: remoteFailure(r.failure)} : {}),
    ...(r.actual ? {actual: remoteActual(r.actual)} : {})
   }))
  board.events = trace(b, new Map(board.runs.map(r => [r.id, r])), new Map(board.tasks.map(t => [t.id, t])))
  remaining = 120000
  for (const m of b.chat.slice(-60).reverse()) {
   if (!remaining) break
   const entry = {who: m.who === 'You' ? 'You' : 'Coordinator', text: bounded(m.text, 12000)}
   if (m.time) entry.time = num(m.time)
   if (m.run) entry.run = identifier(m.run)
   if (Array.isArray(m.planIds)) entry.planIds = m.planIds.slice(0, 24).map(identifier).filter(Boolean)
   if (Array.isArray(m.receipts))
    entry.receipts = m.receipts.slice(0, 16).map(r => ({
     run: identifier(r.run),
     task: identifier(r.task),
     profile: clean(r.profile, 80),
     reason: bounded(r.reason, 160),
     status: ['sent', 'queued', 'unsupported'].includes(r.status) ? r.status : 'failed'
    }))
   board.chat.unshift(entry)
  }
  const sync = b.localSync
  if (sync) {
   const state = ['synced', 'checking'].includes(sync.state) ? sync.state : 'blocked'
   board.localSync = {
    state,
    checked: num(sync.checked),
    head: shortHash(sync.head),
    peerHead: shortHash(sync.peerHead),
    message: {synced: 'Local branches are synced.', checking: 'Checking local branches.', blocked: 'Review local Git sync on the host.'}[state]
   }
  }
  return board
 })
 const models = (store.choices || [{name: model, levels: [effort]}])
  .slice(0, 64)
  .map(m => ({name: identifier(m.name), levels: m.levels.slice(0, 12).map(identifier).filter(Boolean)}))
  .filter(m => m.name && m.levels.length)
 const coordinator = {
  model: identifier(team.coordinator?.model) || model,
  effort: identifier(team.coordinator?.effort) || effort,
  mixed: team.coordinator?.mixed === true
 }
 const imports = (db.imports || []).slice(0, 8).map(job => ({
  id: identifier(job.id),
  name: clip(job.name, 80),
  status: identifier(job.status),
  error: clean(job.error, 360)
 }))
 return {
  board: selected.name,
  boards,
  team: teamLabel(team),
  profiles,
  model,
  effort,
  models,
  coordinator,
  imports,
  slots: num(db.slots),
  backups: store.backups?.remote(),
  resources: {...sample(s), total: num(s.total), history: s.history.slice(-31).map(sample)},
  // The engine's descriptor, built only from the redacted model list above, so the Remote bundle can
  // check compatibility without the relay hello. Versions, model ids, efforts and feature names only.
  engineContract: describeEngine(models)
 }
}

// Each remote operation needs one contract feature from the handshaken peer.
const opFeatures = new Map(
 Object.entries({
  add: 'tasks',
  deploy: 'tasks',
  queue: 'tasks',
  pause: 'tasks',
  resumeQueue: 'tasks',
  stop: 'tasks',
  chat: 'chat',
  coordinator: 'modelRouting',
  workerModel: 'modelRouting',
  verification: 'verification',
  publishing: 'publishing',
  cloud: 'workspace',
  graph: 'workspace',
  files: 'workspace',
  roadmap: 'workspace',
  archive: 'workspace',
  importGitHub: 'importGitHub',
  nexusMcp: 'nexusMcp',
  desktop: 'desktopProof'
 })
)
// Read access never depends on the peer's contract. Cloud detect/history/logs/inspect and publishing
// inspect only read (inspect configures nothing). Cloud advice starts a Coordinator model run and
// cloud health persists the project's cloud alert, so both are operations. Verification actions all
// change its state.
const readActions = new Map([
 ['archive', ['list', 'detail']],
 ['roadmap', ['page', 'tasks', 'commit']],
 ['files', ['view', 'search']],
 ['graph', ['templates']],
 ['cloud', ['history', 'logs', 'detect', 'inspect']],
 ['publishing', ['inspect']]
])
const reads = msg => msg.op === 'state' || msg.op === 'dashboard' || !!readActions.get(msg.op)?.includes(msg.action)
// Requests without a handshake keep their existing behavior. Otherwise refuse only what the peer cannot support.
function unsupported(peer, msg) {
 if (!peer || !msg || typeof msg !== 'object' || reads(msg)) return false
 if (peer.level === 'incompatible') return true
 const feature = opFeatures.get(msg.op)
 return !!feature && !supports(peer, feature)
}
// The relay opens a connection with hello. Capabilities hold only versions, model ids, efforts and
// feature names. A peer that sends none is a legacy, degraded peer rather than an error.
const helloReply = status => ({
 ok: true,
 capabilities: describeLocal(),
 compatibility: {level: status.level, legacy: status.legacy, missingFeatures: [...status.missingFeatures]}
})
export function handshake(request) {
 const status = peerStatus(request?.capabilities)
 return {status, reply: helloReply(status)}
}
// The most restrictive of two statuses on one connection. A later hello may tighten a status but never
// lift a refusal: an incompatible peer stays incompatible and a missing feature stays missing.
const rank = {match: 0, degraded: 1, incompatible: 2}
function stricter(prev, next) {
 if (!prev || (next.level === 'incompatible' && prev.level !== 'incompatible')) return next
 if (prev.level === 'incompatible') return prev
 const missingFeatures = [...new Set([...next.missingFeatures, ...prev.missingFeatures])]
 const level = rank[prev.level] > rank[next.level] ? prev.level : next.level
 if (level === next.level && missingFeatures.length === next.missingFeatures.length) return next
 if (level === prev.level && missingFeatures.length === prev.missingFeatures.length) return prev
 return {...next, level, reasons: [...new Set([...prev.reasons, ...next.reasons])], missingFeatures}
}

// One relay connection. Its handshake status starts empty, so requests before hello keep their
// existing behavior. contract() is the small UI status of the peer, or null before its handshake.
// Every later hello keeps the most restrictive status seen on this connection, so a peer evaluated as
// incompatible stays restricted until the connection closes. A new connection starts a new session.
export function remoteSession(store, engine) {
 let peer
 return {
  async handle(request) {
   if (request?.op !== 'hello') return remoteRequest(store, engine, request, peer)
   peer = stricter(peer, handshake(request).status)
   return helloReply(peer)
  },
  contract: () => (peer ? structuredClone(peer) : null)
 }
}

// Exclude settings, logs, project memory and patches. Task/chat text remains private owner data.
// peer is the handshake status of the connection, when there is one.
export async function remoteRequest(store, engine, msg, peer) {
 if (store.maintenance) return {error: 'declined'}
 if (unsupported(peer, msg)) return {error: 'unsupported'}
 if (msg?.op === 'desktop') {
  if (!store.desktop?.challenges.consume(msg.challenge)) return {error: 'declined'}
  return {grant: store.desktop.grants.issue(msg.challenge)}
 }
 const {db} = store
 const allowed = db.boards.filter(b => paired(b) && db.boards.filter(a => a.name.toLowerCase() === b.name.toLowerCase()).length === 1)
 if (!msg || typeof msg !== 'object') return {error: 'invalid'}
 const {op, board, id, profile} = msg
 if (op === 'nexusMcp') {
  if (!['chatgpt', 'claude'].includes(msg.client) || !Object.hasOwn(msg, 'rpc')) return {error: 'invalid'}
  try {
   return {rpc: await nexusRpc(store, engine, msg.client, msg.rpc, allowed, msg.connectionId)}
  } catch {
   return {error: 'invalid'}
  }
 }
 const b = (op === 'state' || op === 'dashboard') && !board ? allowed[0] : allowed.find(a => a.name === board)
 if (!b) return {error: 'project'}
 if (op === 'dashboard') return {dashboard: dashboard(store, allowed, b)}
 // Team presets are managed only on This PC. Never forward any part of such a request.
 if (op === 'preset') return {error: 'invalid'}
 const team = teamFor(db, b)
 const profiles = team.profiles.filter(p => p.role !== 'Coordinator').map(p => p.name)
 if (op === 'state') {
  const {total, history} = JSON.parse(store.payload()).resources
  return {
   state: {
    boards: allowed.map(a => a.name),
    board: b.name,
    profiles,
    mode: b.mode,
    paused: b.paused,
    team: teamLabel(team),
    model: clean(team.model),
    effort: clean(team.effort),
    resources: {total, history: history.map(({at, cpu, gpu, ram}) => ({at, cpu, gpu, ram}))},
    tasks: b.tasks
     .filter(t => !t.archivedAt)
     .map(t => ({id: t.id, title: clip(t.title, 240), detail: clip(t.detail, 320), status: t.status, profile: t.profile, depends: t.depends})),
    runs: b.runs
     .filter((r, i) => r.live || i < 24)
     .map(r => ({id: r.id, task: r.task, profile: r.profile, status: r.status, live: !!r.live, phase: clip(r.phase, 140)})),
    chat: b.chat.slice(-12).map(m => ({who: m.who, text: clip(m.text, 2400)}))
   }
  }
 }
 if (op === 'publishing') {
  const action = {op, board}
  const valid = input => {
   if (Object.keys(input).some(k => !['op', 'board', 'action', 'deploy', 'url', 'branch'].includes(k))) return
   if (['inspect', 'off'].includes(input.action) && Object.keys(input).length === 3) return {...action, action: input.action}
   if (
    input.action === 'enable' &&
    typeof input.deploy === 'boolean' &&
    typeof input.url === 'string' &&
    input.url.length <= 170 &&
    typeof input.branch === 'string' &&
    input.branch.length <= 120
   )
    return {...action, action: 'enable', url: input.url, branch: input.branch, deploy: input.deploy}
   return
  }
  const request = valid(msg)
  if (!request) return {error: 'invalid'}
  try {
   return {ok: true, data: await engine.handle(request, true)}
  } catch {
   return {error: 'declined'}
  }
 }
 if (['cloud', 'graph', 'files', 'roadmap', 'archive'].includes(op)) {
  if (!validWorkspaceAction(msg)) return {error: 'invalid'}
  if (op === 'graph' && msg.action === 'verify' && !canRun(b)) return {error: 'verification'}
  try {
   const data = await engine.handle(msg, true)
   return {ok: true, data}
  } catch {
   return {error: 'declined'}
  }
 }
 const request = {op, board: b.name}
 const knownTask = value => typeof value === 'string' && b.tasks.some(t => !t.archivedAt && t.id === value)
 // Do not pass incoming objects to the controller. An operation must opt in here.
 if (!['pause', 'stop', 'add', 'importGitHub', 'verification'].includes(op) && !canRun(b)) return {error: 'verification'}
 switch (op) {
  case 'verification':
   if (!validAction(msg)) return {error: 'invalid'}
   request.action = msg.action
   if (msg.action === 'select') request.id = id
   break
  case 'importGitHub': {
   try {
    parseGitHub(msg.url)
    request.url = msg.url
    request.name = displayName(msg.name === undefined ? '' : msg.name)
   } catch {
    return {error: 'invalid'}
   }
   break
  }
  case 'coordinator':
  case 'workerModel': {
   const {model, effort, mixed} = msg
   const reset = op === 'workerModel' && profiles.includes(profile) && model === '' && effort === ''
   if (!reset && !store.choices?.some(m => m.name === model && m.levels.includes(effort))) return {error: 'invalid'}
   if (op === 'coordinator') {
    if (typeof mixed !== 'boolean') return {error: 'invalid'}
    request.mixed = mixed
   } else {
    if (profile !== '' && !profiles.includes(profile)) return {error: 'invalid'}
    request.profile = profile
   }
   request.model = model
   request.effort = effort
   break
  }
  case 'chat':
   if (!field(msg.text, 6000)) return {error: 'invalid'}
   request.text = msg.text
   request.auto = msg.auto === true
   break
  case 'add':
   if (!field(msg.title, 240) || !profiles.includes(profile)) return {error: 'invalid'}
   for (const k of ['detail', 'scope', 'criteria']) {
    if (msg[k] === undefined) continue
    if (typeof msg[k] !== 'string' || msg[k].length > 12000) return {error: 'invalid'}
    request[k] = msg[k]
   }
   if (msg.parent !== undefined) {
    if (msg.parent !== '' && !knownTask(msg.parent)) return {error: 'invalid'}
    request.parent = msg.parent
   }
   if (msg.depends !== undefined) {
    if (!Array.isArray(msg.depends) || msg.depends.length > 250 || !msg.depends.every(knownTask)) return {error: 'invalid'}
    request.depends = [...new Set(msg.depends)]
   }
   if (msg.priority !== undefined) {
    if (typeof msg.priority !== 'number' && !field(msg.priority, 5)) return {error: 'invalid'}
    const n = Number(msg.priority)
    if (!Number.isInteger(n) || n < -10 || n > 100) return {error: 'invalid'}
    request.priority = n
   }
   request.title = msg.title
   request.profile = profile
   break
  case 'deploy':
   if (!profiles.includes(profile) || !knownTask(id)) return {error: 'invalid'}
   if (msg.text !== undefined) {
    if (typeof msg.text !== 'string' || msg.text.length > 12000) return {error: 'invalid'}
    request.text = msg.text
   }
   request.id = id
   request.profile = profile
   break
  case 'queue':
   request.parallel = msg.parallel !== false
   break
  case 'pause':
  case 'resumeQueue':
   break
  case 'stop':
   if (!b.runs.some(r => r.id === id && r.live)) return {error: 'invalid'}
   request.id = id
   break
  default:
   return {error: 'invalid'}
 }
 try {
  const result = await engine.handle(request)
  if ((op === 'add' || op === 'importGitHub') && identifier(result?.id)) return {ok: true, id: result.id}
  return {ok: true}
 } catch (e) {
  if (op === 'importGitHub') {
   if (e.message === 'This GitHub repository is already in Nexus') return {error: 'alreadyImported'}
   if (e.message?.startsWith('Project name already')) return {error: 'nameTaken'}
   if (e.message?.startsWith('Two imports')) return {error: 'importBusy'}
  }
  return {error: 'declined'}
 }
}

function deviceCredential() {
 if (process.platform !== 'win32' || !process.env.LOCALAPPDATA || !existsSync(join(process.env.LOCALAPPDATA, 'ORBIT', 'stats-device.dpapi'))) return
 const command = [
  "$ErrorActionPreference='Stop'",
  'Add-Type -AssemblyName System.Security',
  "$bytes=[IO.File]::ReadAllBytes((Join-Path $env:LOCALAPPDATA 'ORBIT\\stats-device.dpapi'))",
  '[Console]::Write([Convert]::ToBase64String([Security.Cryptography.ProtectedData]::Unprotect($bytes,$null,[Security.Cryptography.DataProtectionScope]::CurrentUser)))'
 ].join(';')
 const key = execFileSync(
  join(process.env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'),
  ['-NoProfile', '-NonInteractive', '-Command', command],
  {windowsHide: true, encoding: 'utf8', timeout: 6000, stdio: ['ignore', 'pipe', 'ignore']}
 )
 if (/^[A-Za-z0-9+/]{43}=$/.test(key)) return key
}

export function startRemote(store, engine) {
 let key
 try {
  key = deviceCredential()
 } catch {
  console.warn('Nexus remote pairing is unavailable for this account.')
 }
 if (!key) return
 // Only the paired production server installs this hook. The registration
 // payload comes from the confirmed setup, never directly from a browser.
 store.registerMonitor = async ({worker, repo, tag, domain, autoRollback, private: restricted}) => {
  const res = await fetch('https://stats.liquidbrain.games/orbit/device-monitor', {
   method: 'POST',
   redirect: 'error',
   signal: AbortSignal.timeout(16000),
   headers: {Authorization: 'Bearer ' + key, 'Content-Type': 'application/json'},
   body: JSON.stringify({worker, repo, tag, domain, autoRollback, private: restricted})
  })
  return res.ok && (await res.json()).ok === true
 }
 let socket,
  timer,
  pulse,
  stopped = false,
  delay = 1500,
  lastPong = 0,
  connected = false,
  session
 // Like registerMonitor, this hook lets This PC read the current relay's contract status.
 const contract = () => session?.contract() ?? null
 store.remoteContract = contract
 function connect() {
  const current = (session = remoteSession(store, engine))
  const ws = (socket = new WebSocket(endpoint, {
   headers: {Authorization: 'Bearer ' + key},
   followRedirects: false,
   perMessageDeflate: false,
   handshakeTimeout: 10000,
   maxPayload: 48000
  }))
  const seen = new Set()
  ws.on('error', () => {})
  ws.on('open', () => {
   lastPong = Date.now()
   pulse = setInterval(() => {
    if (Date.now() - lastPong > 65000) return ws.terminate()
    if (ws.readyState === WebSocket.OPEN) ws.ping()
   }, 25000)
  })
  ws.on('pong', () => {
   lastPong = Date.now()
  })
  ws.on('message', async (raw, binary) => {
   if (binary || stopped) return
   try {
    const {id, request} = JSON.parse(raw.toString())
    if (typeof id !== 'string' || id.length !== 36 || seen.has(id)) return
    if (seen.size > 512) seen.delete(seen.values().next().value)
    seen.add(id)
    if (request?.op === 'ready') {
     connected = true
     delay = 1500
     return
    }
    const result = await current.handle(request)
    if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({id, result}))
   } catch {
    /* Drop malformed requests without exposing local error details. */
   }
  })
  ws.on('close', () => {
   clearInterval(pulse)
   connected = false
   if (session === current) session = undefined
   if (!stopped) {
    timer = setTimeout(connect, delay)
    delay = Math.min(60000, delay * 2)
   }
  })
 }
 connect()
 // contract() is the UI status of the current peer, or null before its handshake.
 return {
  online: () => connected && Date.now() - lastPong < 65000,
  contract,
  stop() {
   stopped = true
   clearTimeout(timer)
   clearInterval(pulse)
   socket.terminate()
  }
 }
}
