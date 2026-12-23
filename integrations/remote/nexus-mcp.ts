// Nexus 3.7. Both transports enter here after assigning the client themselves.
// The RPC body is untrusted. Never pass it, its metadata or a raw tool argument
// object to the engine. Approval and access management are local UI actions only.
import {createHash, randomUUID} from 'node:crypto'

type Client = 'chatgpt' | 'claude' | 'local'
type Proposal = {
 id: string
 client: Client
 connectionId?: string
 title: string
 detail: string
 created: number
 updated: number
 status: 'pending' | 'approved' | 'starting' | 'started' | 'rejected' | 'revoked' | 'failed'
 approval?: string
 task?: string
 run?: string
}
type State = {
 access: Partial<Record<Client, boolean>>
 proposals: Proposal[]
 audit: {at: number; client: Client; action: string; id?: string}[]
}
const validClient = (c: unknown): c is Client => c === 'local' || c === 'chatgpt' || c === 'claude'
// The Worker generates a fresh UUID for each owner consent. Never derive it
// from a tool argument or client-supplied JSON-RPC metadata. Local clients
// share the stdio permission and cannot claim a web grant.
const validConnection = (c: Client, id: unknown) =>
 c === 'local' ? id === undefined : typeof id === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(id)
const owns = (p: Proposal, c: Client, id?: string) => p.client === c && p.connectionId === id
const object = (o: any) => o !== null && typeof o === 'object' && !Array.isArray(o)
const only = (o: any, keys: string[]) => object(o) && Object.keys(o).every(k => keys.includes(k))
const validName = (s: any) =>
 typeof s === 'string' &&
 s.trim() === s &&
 s.length > 0 &&
 s.length <= 80 &&
 !/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\\/:*?"<>|@%=#]|\b(?:github_pat_|gh[pousr]_|bearer\s|www\.|github\.com\b)/iu.test(s)
const verified = (b: any) => b.mode === 'verified' && typeof b.check === 'string' && !!b.check.trim()
const enabled = (b: any, c: Client) => validClient(c) && b.nexus?.access?.[c] === true
const member = (store: any, b: any) =>
 store.db.boards.includes(b) && validName(b.name) && store.db.boards.filter((o: any) => o.name.toLowerCase() === b.name.toLowerCase()).length === 1
function audit(store: any, s: State, c: Client, action: string, p?: Proposal) {
 const at = Date.now()
 if (p) p.updated = at
 s.audit.unshift({at, client: c, action, id: p?.id})
 s.audit.length = Math.min(100, s.audit.length)
 store.flush()
}
// A reviewed grant is invalid if the target, instructions or execution policy change.
function binding(b: any, p: Proposal) {
 return createHash('sha256')
  .update(
   JSON.stringify([
    b.name,
    b.root,
    b.mode,
    b.check,
    b.setup,
    b.publishing,
    b.team?.model,
    b.team?.effort,
    b.team?.profiles,
    p.id,
    p.client,
    p.connectionId,
    p.title,
    p.detail
   ])
  )
  .digest('hex')
}
const builder = (b: any) => b.team?.profiles?.find((p: any) => p.name === 'Developer')?.role === 'Builder'
const revocable = (p: Proposal) => ['pending', 'approved', 'starting', 'started'].includes(p.status)
function revoke(p: Proposal) {
 p.updated = Date.now()
 p.status = 'revoked'
 delete p.approval
}

// Only the local controller may route here. No MCP tool exposes this function.
export function nexusAdmin(store: any, b: any, d: any) {
 if (!member(store, b) || d?.op !== 'nexus' || d.board !== b.name) throw Error('Choose a valid Nexus project.')
 if (d.action === 'access') {
  const client: unknown = d.client
  if (!only(d, ['op', 'board', 'action', 'client', 'enabled']) || !validClient(client) || typeof d.enabled !== 'boolean')
   throw Error('Choose a connector and an access setting.')
  b.nexus ??= {access: {}, proposals: [], audit: []}
  const s: State = b.nexus
  s.access[client] = d.enabled
  if (!d.enabled) for (const p of s.proposals) if (p.client === d.client && revocable(p)) revoke(p)
  audit(store, s, d.client, d.enabled ? 'enabled' : 'disabled')
  return {}
 }
 const s: State = b.nexus
 const p = s?.proposals.find(v => v.id === d.id)
 if (!only(d, ['op', 'board', 'action', 'id']) || !p || !enabled(b, p.client)) throw Error('Proposal unavailable.')
 if (d.action === 'approve' && p.status === 'pending') {
  if (!validConnection(p.client, p.connectionId)) throw Error('Request a new proposal from this connection.')
  if (!verified(b) || !builder(b)) throw Error('Configure verified merging and a Developer builder first.')
  p.status = 'approved'
  p.approval = binding(b, p)
 } else if (d.action === 'reject' && p.status === 'pending') p.status = 'rejected'
 else if (d.action === 'revoke' && revocable(p)) revoke(p)
 else throw Error('This approval is no longer available.')
 audit(store, s, p.client, p.status, p)
 return {}
}

const str = (maxLength: number, description: string) => ({type: 'string', minLength: 1, maxLength, description})
const project = str(80, 'Exact project name from nexus_projects.')
const proposalId = str(36, 'Proposal ID returned by Nexus for this project and connector.')
function tool(name: string, title: string, description: string, properties: Record<string, ReturnType<typeof str>>, readOnlyHint = false) {
 return {
  name,
  title,
  description,
  inputSchema: {type: 'object', properties, required: Object.keys(properties), additionalProperties: false},
  annotations: {
   title,
   readOnlyHint,
   destructiveHint: name === 'nexus_start' || name === 'nexus_guide',
   idempotentHint: readOnlyHint,
   openWorldHint: !readOnlyHint
  }
 }
}
const tools = [
 tool('nexus_projects', 'List enabled projects', 'List the projects shared with this connector and their current activity counts.', {}, true),
 tool(
  'nexus_status',
  'Check a project',
  'Get task counts, active phases and this connector’s proposal IDs and states. No task text or file paths.',
  {project},
  true
 ),
 tool('nexus_propose', 'Propose a task', 'Submit one proposal for owner review in Nexus. This does not schedule or execute any work.', {
  project,
  title: str(160, 'Short single-line title.'),
  detail: str(4000, 'Exact instructions for one Developer task. Do not include secrets.')
 }),
 tool(
  'nexus_start',
  'Start approved work',
  'Start an owner-approved Developer proposal once. Existing project checks, review and publishing rules apply. Check nexus_status after uncertainty.',
  {project, proposalId}
 ),
 tool('nexus_guide', 'Guide a running builder', 'Send guidance within this connector’s approved task to an active builder supporting live steering.', {
  project,
  proposalId,
  text: str(1600, 'Plain text clarification limited to the approved task.')
 })
]
const allowedText = (s: any, max: number) =>
 typeof s === 'string' && s.length <= max && !!s.trim() && !/(?![\t\n\r])\p{Cc}|[\u202a-\u202e\u2066-\u2069]/u.test(s)
function validArgs(schema: (typeof tools)[number]['inputSchema'], args: any) {
 return (
  only(args, schema.required) &&
  schema.required.every(k => Object.hasOwn(args, k) && allowedText(args[k], schema.properties[k].maxLength)) &&
  (!Object.hasOwn(args, 'title') || !/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(args.title))
 )
}

const statuses = new Set([
 'Running',
 'Succeeded',
 'Failed',
 'Blocked',
 'Stopped',
 'Interrupted',
 'Needs review',
 'Awaiting approval',
 'Retrying',
 'Planned',
 'Declined'
])
const safeStatus = (value: any) => (statuses.has(value) ? value : 'Other')
const roles = new Set(['Developer', 'Builder', 'Researcher', 'Reviewer', 'Coordinator', 'Verification'])
const phases = new Set([
 'Starting',
 'Creating worktree',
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
 'Awaiting approval',
 'Publishing verified merge'
])
function summary(b: any) {
 const tasks: Record<string, number> = {}
 for (const t of b.tasks) {
  if (t.archivedAt || (t.kind && t.kind !== 'task')) continue
  const label = safeStatus(t.status)
  tasks[label] = (tasks[label] || 0) + 1
 }
 return {project: b.name, verified: verified(b), paused: !!b.paused, running: b.runs.filter((r: any) => r.live).length, tasks}
}
function status(b: any, c: Client, connectionId?: string) {
 const live = b.runs.filter((r: any) => r.live).slice(0, 32)
 const proposals: Proposal[] = b.nexus.proposals
 return {
  ...summary(b),
  active: live.map((r: any) => ({
   role: roles.has(r.role) ? r.role : 'Agent',
   phase: phases.has(r.phase) ? r.phase : 'Active'
  })),
  proposals: proposals
   .filter(p => owns(p, c, connectionId))
   .map(p => {
    const run = p.run && b.runs.find((r: any) => r.id === p.run && r.task === p.task)
    return {proposalId: p.id, status: p.status, updated: p.updated, runStatus: run ? safeStatus(run.status) : undefined}
   })
 }
}
class Declined extends Error {}
const deny = (message: string): never => {
 throw new Declined(message)
}
function propose(store: any, b: any, c: Client, args: any, connectionId?: string) {
 const s: State = b.nexus
 const title = args.title.trim(),
  detail = args.detail.trim()
 const open = (p: Proposal) =>
  ['pending', 'approved', 'starting'].includes(p.status) || (p.status === 'started' && b.runs.some((r: any) => r.id === p.run && r.live))
 const mine = s.proposals.filter(p => owns(p, c, connectionId) && open(p))
 const same = mine.find(p => p.title === title && p.detail === detail)
 if (same) return {proposalId: same.id, status: same.status}
 if (mine.length >= 20) deny('Too many open proposals. Review the inbox in Nexus.')
 if (s.proposals.length >= 60) {
  const i = s.proposals.findLastIndex(p => !open(p))
  if (i < 0) deny('Proposal inbox full. Review the inbox in Nexus.')
  s.proposals.splice(i, 1)
 }
 const now = Date.now()
 const p: Proposal = {id: randomUUID(), client: c, ...(connectionId ? {connectionId} : {}), title, detail, created: now, updated: now, status: 'pending'}
 s.proposals.unshift(p)
 audit(store, s, c, 'proposed', p)
 return {proposalId: p.id, status: p.status}
}
function ready(store: any, engine: any, b: any) {
 const running = (o: any) => o.runs.filter((r: any) => r.live && !r.parentRun && !r.conversationTurn).length
 const globalCount = store.db.boards.reduce((n: number, o: any) => n + running(o), 0)
 return (
  verified(b) &&
  builder(b) &&
  !b.paused &&
  !engine.verifications?.has(b) &&
  !b.runs.some((r: any) => r.live && r.role === 'Verification') &&
  (!b.budget || b.used < b.budget) &&
  running(b) < b.slots &&
  globalCount < store.db.slots
 )
}
async function start(store: any, engine: any, b: any, p: Proposal) {
 const c = p.client,
  s: State = b.nexus,
  board = b.name
 if (p.status !== 'approved') deny('Review the proposal in Nexus before starting it.')
 if (p.approval !== binding(b, p)) {
  p.status = 'pending'
  delete p.approval
  audit(store, s, c, 'approval expired after project changes', p)
  deny('Project settings changed. Review the proposal again in Nexus.')
 }
 if (!ready(store, engine, b)) deny('Project paused, busy or missing verification. Check Nexus before retrying.')
 // Consume the grant and persist before yielding. Concurrent calls or a restart
 // cannot launch it twice, even if a transport loses the response.
 p.status = 'starting'
 audit(store, s, c, 'starting', p)
 let created: any
 try {
  const result = await engine.handle({op: 'add', board, profile: 'Developer', title: p.title, detail: p.detail}, true)
  created = b.tasks.find((t: any) => t.id === result.id)
  if (
   !created ||
   !member(store, b) ||
   !enabled(b, c) ||
   s !== b.nexus ||
   p.status !== 'starting' ||
   p.approval !== binding(b, p) ||
   !ready(store, engine, b) ||
   created.status !== 'Planned' ||
   created.archivedAt ||
   created.profile !== 'Developer' ||
   created.title !== p.title ||
   created.detail !== p.detail ||
   created.parent ||
   created.depends.length ||
   created.scope ||
   created.criteria ||
   created.model ||
   created.effort ||
   (created.kind && created.kind !== 'task')
  )
   throw Error()
  p.task = result.id
  const run = await engine.handle({op: 'deploy', board, id: p.task, profile: 'Developer'}, true)
  if (!run?.id) throw Error()
  p.run = run.id
  delete p.approval
  if (p.status === 'starting' && enabled(b, c)) p.status = 'started'
  audit(store, s, c, 'started', p)
  return {proposalId: p.id, status: p.status}
 } catch {
  // Preserve evidence if the engine already started. Otherwise leave no
  // runnable task for a later "Run all" following a partially failed launch.
  if (created?.status === 'Planned' && !b.runs.some((r: any) => r.task === created.id)) created.status = 'Blocked'
  if (p.status === 'starting') p.status = 'failed'
  delete p.approval
  audit(store, s, c, 'launch not confirmed', p)
  return deny('Launch not confirmed. Inspect the project in Nexus before proposing again.')
 }
}
async function guide(store: any, engine: any, b: any, p: Proposal, text: string) {
 const r = b.runs.find((r: any) => r.id === p.run && r.task === p.task)
 if (
  p.status !== 'started' ||
  !verified(b) ||
  !r?.live ||
  !r.main ||
  r.parentRun ||
  r.role !== 'Builder' ||
  r.profile !== 'Developer' ||
  r.mode !== 'verified' ||
  r.stop ||
  r.phase !== 'Implementing' ||
  r.attempt !== 1
 )
  deny('No eligible live builder for this proposal.')
 if (r.backend !== 'app-server') deny('Live guidance requires a Codex app-server builder. This run cannot accept it.')
 try {
  await engine.handle({op: 'steer', board: b.name, id: r.id, text: 'Nexus ' + p.client + ' guidance within the approved task only:\n' + text.trim()}, true)
 } catch {
  return deny('Live guidance was not confirmed. Check this run in Nexus.')
 }
 audit(store, b.nexus, p.client, 'guided', p)
 return {proposalId: p.id, guided: true}
}
async function call(store: any, engine: any, c: Client, allowed: any[], name: string, a: any, connectionId?: string) {
 // Bind to the actual paired objects rather than any client-supplied route.
 const boards = allowed.filter(b => member(store, b) && enabled(b, c))
 if (name === 'nexus_projects') return {projects: boards.map(summary)}
 const b = boards.find(b => b.name === a.project)
 if (!b) deny('Project unavailable. Check connector access in Nexus.')
 if (name === 'nexus_status') return status(b, c, connectionId)
 if (name === 'nexus_propose') return propose(store, b, c, a, connectionId)
 const p = b.nexus.proposals.find((v: Proposal) => v.id === a.proposalId && owns(v, c, connectionId))
 if (!p) deny('Proposal unavailable.')
 if (name === 'nexus_start') return start(store, engine, b, p)
 if (name === 'nexus_guide') return guide(store, engine, b, p, a.text)
 return deny('Unknown tool.')
}

const legacy = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05']
const modern = '2026-07-28'
const supported = [modern, ...legacy]
const serverInfo = {name: 'Nexus', version: '3.8.0'}
const capabilities = {tools: {}}
function toolError(text: string) {
 return {content: [{type: 'text', text}], isError: true}
}

// Stateless MCP JSON-RPC. Hosts authenticate the connection separately and
// choose the client. A notification never runs a tool, even with method tools/call.
export async function nexusRpc(store: any, engine: any, client: Client, rpc: any, allowed: any[], connectionId?: string): Promise<object | null> {
 const jsonrpc = '2.0'
 const validId = Number.isSafeInteger(rpc?.id) || (typeof rpc?.id === 'string' && rpc.id.length <= 256)
 const id = validId ? rpc.id : null
 const error = (code: number, message: string, data?: any) => ({jsonrpc, id, error: {code, message, ...(data ? {data} : {})}})
 if (
  !validClient(client) ||
  !validConnection(client, connectionId) ||
  !only(rpc, ['jsonrpc', 'id', 'method', 'params']) ||
  rpc.jsonrpc !== jsonrpc ||
  typeof rpc.method !== 'string' ||
  !rpc.method ||
  (Object.hasOwn(rpc, 'id') && !validId)
 )
  return error(-32600, 'Invalid request')
 if (!validId) return null
 if (Buffer.byteLength(JSON.stringify(rpc)) > 32768) return error(-32600, 'Request too large')
 const params = rpc.params === undefined ? {} : rpc.params
 if (!object(params)) return error(-32602, 'Invalid params')
 const version = params._meta?.['io.modelcontextprotocol/protocolVersion']
 if (version !== undefined && version !== modern)
  return error(-32022, 'Unsupported protocol version', {supported, requested: typeof version === 'string' ? version.slice(0, 20) : ''})
 const result = (data: any) => ({
  jsonrpc,
  id,
  result:
   version === modern || rpc.method === 'server/discover' ? {...data, resultType: 'complete', _meta: {'io.modelcontextprotocol/serverInfo': serverInfo}} : data
 })
 switch (rpc.method) {
  case 'initialize':
   if (typeof params.protocolVersion !== 'string') return error(-32602, 'Missing protocol version')
   return result({protocolVersion: legacy.includes(params.protocolVersion) ? params.protocolVersion : legacy[0], capabilities, serverInfo})
  case 'server/discover':
   return result({supportedVersions: supported, capabilities})
  case 'ping':
   return result({})
  case 'tools/list':
   return result({tools})
  case 'tools/call': {
   const definition = tools.find(t => t.name === params.name)
   if (!definition || !only(params, ['name', 'arguments', '_meta'])) return error(-32602, 'Unknown tool or invalid params')
   const args = params.arguments === undefined ? {} : params.arguments
   if (!validArgs(definition.inputSchema, args)) return result(toolError('Invalid tool arguments. Check the input schema.'))
   try {
    const value = await call(store, engine, client, allowed, definition.name, args, connectionId)
    return result({content: [{type: 'text', text: JSON.stringify(value)}], isError: false})
   } catch (e) {
    return result(toolError(e instanceof Declined ? e.message : 'Request not confirmed. Check Nexus before retrying.'))
   }
  }
  default:
   return error(-32601, 'Method not found')
 }
}
