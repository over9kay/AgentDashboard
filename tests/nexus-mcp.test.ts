import test from 'node:test'
import assert from 'node:assert/strict'
import {Readable, Writable} from 'node:stream'
import {nexusAdmin, nexusRpc} from '../integrations/remote/nexus-mcp.ts'
import {serve} from '../nexus-stdio.mjs'
import {migrate} from '../engine/coordinator/core.ts'

const secret = 'PRIVATE_MARKER'
const grantA = '11111111-1111-4111-8111-111111111111'
const grantB = '11111111-1111-4111-8111-111111111112'
// The fields these tests read from Nexus replies and saved proposals.
type Tool = {name: string; annotations: {readOnlyHint: boolean}; inputSchema: {additionalProperties: boolean}}
type Listed = {project: string}
type StatusReply = {proposals: {proposalId: string}[]}
type SavedProposal = {
 id: string
 status: 'pending' | 'approved' | 'starting' | 'started' | 'rejected' | 'revoked' | 'failed'
 detail: string
 connectionId?: string
}
// The project fields a fail-closed case changes after approval.
type ApprovedBoard = {
 mode: string
 check: string
 paused: boolean
 slots: number
 root: string
 publishing?: {enabled: boolean; deploy: boolean}
 team: {model: string}
 runs: {live: boolean; role: string}[]
 nexus: {proposals: SavedProposal[]}
}
// A line the stdio transport writes.
type StdioReply = {id: string | number | null; result?: {tools?: unknown[]}; error?: {code: number}}
// A web host hands nexusRpc the connection value it received, and nexusRpc must refuse each invalid one. null is
// outside the declared parameter type. Method parameters are compared bivariantly, so this view accepts nexusRpc.
type WebHost = {
 nexusRpc(store: object, engine: object, client: 'chatgpt' | 'claude', rpc: object, allowed: object[], connectionId?: string | null): Promise<object | null>
}
function fixture() {
 const board = (name: string) => ({
  name,
  root: 'C:/' + secret + '/' + name,
  mode: 'verified',
  check: 'test ' + secret,
  setup: secret,
  team: {model: 'model', profiles: [{name: 'Developer', role: 'Builder', prompt: secret}]},
  tasks: [],
  runs: [],
  slots: 4,
  paused: false,
  auto: [],
  chat: [{text: secret}],
  events: [{msg: secret}]
 })
 const b: any = board('Open'),
  other: any = board('Other')
 const store = {
  db: {boards: [b, other], slots: 8},
  saved: [] as any[],
  flush() {
   this.saved.push(structuredClone(b.nexus))
  }
 }
 const calls: any[] = []
 const engine = {
  async handle(d: any, remote: boolean) {
   assert.equal(remote, true)
   calls.push(d)
   if (d.op === 'add') {
    b.tasks.push({...d, status: 'Planned', depends: [], id: 'task'})
    return {id: 'task'}
   }
   if (d.op === 'deploy') {
    b.tasks[0].status = 'Running'
    b.runs.push({
     id: 'job',
     role: 'Builder',
     phase: 'Implementing',
     live: true,
     main: true,
     task: d.id,
     profile: d.profile,
     backend: 'app-server',
     mode: 'verified',
     attempt: 1,
     status: 'Running'
    })
    return {id: 'job'}
   }
   if (d.op !== 'steer') throw Error('Unexpected engine operation')
   return {}
  }
 }
 function admin(data: any, target = b) {
  return nexusAdmin(store, target, {op: 'nexus', board: target.name, ...data})
 }
 function access(client = 'local', enabled = true, target = b) {
  admin({action: 'access', client, enabled}, target)
 }
 async function rpc(
  method: string,
  params: any = {},
  client: any = 'local',
  boards = [b, other],
  connectionId = client === 'local' ? undefined : grantA
 ): Promise<any> {
  return nexusRpc(store, engine, client, {jsonrpc: '2.0', id: 10, method, params}, boards, connectionId)
 }
 async function call(name: string, args: any = {}, client = 'local', boards = [b, other], connectionId?: string) {
  const msg = await rpc('tools/call', {name, arguments: args}, client, boards, connectionId)
  assert.equal(msg.error, undefined)
  return msg.result
 }
 const submit = {project: 'Open', title: 'Repair the menu', detail: 'Keep keyboard controls enabled.'}
 async function pending(client = 'local') {
  access(client)
  const result = await call('nexus_propose', submit, client)
  assert.equal(result.isError, false)
  const {proposalId} = JSON.parse(result.content[0].text)
  return {project: 'Open', proposalId}
 }
 async function approved(client = 'local') {
  const a = await pending(client)
  admin({action: 'approve', id: a.proposalId})
  return a
 }
 return {b, other, store, engine, calls, admin, access, rpc, call, submit, pending, approved}
}

test('Nexus advertises only the five supported tools, handles both protocol eras and drops notifications', async () => {
 const {rpc, call, engine, store, b} = fixture()
 const legacy = await rpc('initialize', {protocolVersion: '2025-11-25'})
 assert.equal(legacy.result.serverInfo.name, 'Nexus')
 assert.equal(legacy.result.protocolVersion, '2025-11-25')
 const key = 'io.modelcontextprotocol/protocolVersion'
 const modern = await rpc('server/discover', {_meta: {[key]: '2026-07-28'}})
 assert.equal(modern.result.resultType, 'complete')
 assert.ok(modern.result.supportedVersions.includes('2026-07-28'))
 assert.equal((await rpc('server/discover', {_meta: {[key]: '2030-01-01'}})).error.code, -32022)
 assert.deepEqual((await rpc('ping')).result, {})
 const tools: Tool[] = (await rpc('tools/list')).result.tools
 assert.deepEqual(
  tools.map(t => t.name),
  ['nexus_projects', 'nexus_status', 'nexus_propose', 'nexus_start', 'nexus_guide']
 )
 assert.deepEqual(
  tools.map(t => t.annotations.readOnlyHint),
  [true, true, false, false, false]
 )
 assert.ok(tools.every(t => t.inputSchema.additionalProperties === false))
 for (const method of ['notifications/initialized', 'tools/call']) {
  assert.equal(await nexusRpc(store, engine, 'local', {jsonrpc: '2.0', method, params: {name: 'nexus_start'}}, [b]), null)
 }
 assert.deepEqual(JSON.parse((await call('nexus_projects')).content[0].text), {projects: []})
 assert.equal((await rpc('shutdown')).error.code, -32601)
 assert.equal((await rpc('tools/call', {name: 'permit'})).error.code, -32602)
 assert.equal((await rpc('tools/call', {name: 'nexus_projects', op: 'steer'})).error.code, -32602)
 assert.equal((await rpc('ping', {}, 'constructor')).error.code, -32600)
 assert.equal((await rpc('ping', {payload: 'x'.repeat(32768)})).error.code, -32600)
 assert.equal(b.nexus, undefined)
})

test('Only uniquely registered, explicitly enabled and paired project objects are visible to each client', async () => {
 const {access, admin, b, other, store, call, submit} = fixture()
 for (const client of ['local', 'chatgpt', 'claude']) {
  assert.ok((await call('nexus_propose', submit, client)).isError)
 }
 assert.throws(() => access('constructor'))
 assert.throws(() => admin({action: 'access', client: 'local', enabled: true, shell: true}))
 assert.throws(() => admin({action: 'access', client: 'local', enabled: true, board: 'Other'}))
 access('chatgpt')
 access('chatgpt', true, other)
 const list = async (boards: any[]) => JSON.parse((await call('nexus_projects', {}, 'chatgpt', boards)).content[0].text).projects.map((p: Listed) => p.project)
 assert.deepEqual(await list([b]), ['Open'])
 assert.deepEqual(await list([structuredClone(b)]), [])
 assert.ok((await call('nexus_status', {project: 'Other'}, 'chatgpt', [b])).isError)
 assert.ok((await call('nexus_status', {project: 'Open'}, 'local')).isError)
 store.db.boards.push({...b, name: 'open'})
 assert.deepEqual(await list([b, other]), ['Other'])
})

test('Status returns aggregate counts and safe phases only, with no free text or other connector proposals', async () => {
 const {access, b, call, pending} = fixture()
 const a = await pending('claude')
 access('chatgpt')
 b.tasks = [{id: 'one', title: secret, detail: secret, status: 'Succeeded'}, {status: secret}, {status: 'Running', archivedAt: 1}]
 b.runs = [{id: secret, role: secret, phase: secret, live: true, workingFiles: [secret], report: secret}]
 const visible = await call('nexus_status', {project: 'Open'}, 'claude')
 const data = JSON.parse(visible.content[0].text)
 assert.equal(data.proposals[0].proposalId, a.proposalId)
 assert.deepEqual(data.tasks, {Succeeded: 1, Other: 1})
 assert.deepEqual(data.active, [{role: 'Agent', phase: 'Active'}])
 assert.ok(!JSON.stringify(visible).includes(secret))
 assert.ok(!JSON.stringify(visible).includes('Repair the menu'))
 const hidden = await call('nexus_status', {project: 'Open'}, 'chatgpt')
 assert.ok(!JSON.stringify(hidden).includes(a.proposalId))
 assert.ok(!JSON.stringify(await call('nexus_projects', {}, 'chatgpt')).includes(secret))
})

test('Only server-supplied web consent IDs can select a proposal and local clients cannot claim them', async () => {
 const {store, engine, b, admin, access, pending} = fixture()
 const host: WebHost = {nexusRpc}
 const a = await pending('chatgpt')
 access('local')
 const rpc = {jsonrpc: '2.0', id: 17, method: 'tools/call', params: {name: 'nexus_start', arguments: a, _meta: {connectionId: grantA}}}
 for (const client of ['chatgpt', 'claude'] as const) {
  for (const id of [undefined, null, '', 'invalid', grantA.slice(0, 8), grantA + '0', grantA.replace('-4', '-1')]) {
   const result: any = await host.nexusRpc(store, engine, client, rpc, [b], id)
   assert.equal(result.error.code, -32600)
  }
 }
 const forged: any = await nexusRpc(store, engine, 'local', rpc, [b], grantA)
 assert.equal(forged.error.code, -32600)
 delete b.nexus.proposals[0].connectionId
 assert.throws(() => admin({action: 'approve', id: a.proposalId}))
 admin({action: 'reject', id: a.proposalId})
})

test('Two grants for the same provider cannot list, deduplicate, start or guide each other’s work', async () => {
 for (const client of ['chatgpt', 'claude']) {
  const {b, approved, call, rpc, submit, calls, access} = fixture()
  const a = await approved(client)
  const second = (name: string, args: any) => call(name, args, client, [b], grantB)
  const status = async (): Promise<StatusReply> => JSON.parse((await second('nexus_status', {project: 'Open'})).content[0].text)
  assert.deepEqual((await status()).proposals, [])
  const secondProposal = JSON.parse((await second('nexus_propose', submit)).content[0].text)
  assert.equal(secondProposal.status, 'pending')
  assert.notEqual(secondProposal.proposalId, a.proposalId)
  assert.equal(b.nexus.proposals[0].connectionId, grantB)
  assert.equal(b.nexus.proposals[1].connectionId, grantA)
  assert.deepEqual(
   (await status()).proposals.map(p => p.proposalId),
   [secondProposal.proposalId]
  )
  assert.ok(!JSON.stringify(await status()).includes(grantB))
  assert.ok((await second('nexus_start', a)).isError)
  assert.ok((await second('nexus_start', {...a, connectionId: grantA})).isError)
  const fake = await rpc('tools/call', {name: 'nexus_start', arguments: a, _meta: {connectionId: grantA}}, client, [b], grantB)
  assert.ok(fake.result.isError)
  assert.equal(calls.length, 0)
  assert.equal((await call('nexus_start', a, client)).isError, false)
  assert.ok((await second('nexus_guide', {...a, text: 'Change the task'})).isError)
  assert.equal((await call('nexus_guide', {...a, text: 'Clarify'}, client)).isError, false)
  assert.deepEqual(
   calls.map(c => c.op),
   ['add', 'deploy', 'steer']
  )
  access(client, false)
  assert.ok(b.nexus.proposals.every((p: SavedProposal) => p.status === 'revoked'))
 }
})

test('Open proposal quota and the approval binding are specific to a connection', async () => {
 const {b, approved, call, submit, calls} = fixture()
 const a = await approved('chatgpt')
 for (let i = 1; i < 20; i++) assert.equal((await call('nexus_propose', {...submit, title: 'Test ' + i}, 'chatgpt')).isError, false)
 const extra = {...submit, title: 'Overflow'}
 assert.ok((await call('nexus_propose', extra, 'chatgpt')).isError)
 assert.equal((await call('nexus_propose', extra, 'chatgpt', [b], grantB)).isError, false)
 b.nexus.proposals.find((p: SavedProposal) => p.id === a.proposalId).connectionId = grantB
 assert.ok((await call('nexus_start', a, 'chatgpt', [b], grantB)).isError)
 assert.equal(calls.length, 0)
})

test('Proposals are separate, bounded and do not accept executable parameters', async () => {
 const {admin, access, submit, call, calls, b} = fixture()
 access()
 for (const patch of [
  {title: ' '},
  {title: 'two\nlines'},
  {detail: 'x'.repeat(4001)},
  {profile: 'Integrator'},
  {op: 'queue'},
  {approved: true},
  {text: 'other'},
  {client: 'chatgpt'},
  {model: 'anything'}
 ]) {
  assert.ok((await call('nexus_propose', {...submit, ...patch})).isError)
 }
 for (let i = 0; i < 20; i++) assert.equal((await call('nexus_propose', {...submit, title: 'Test ' + i})).isError, false)
 assert.ok((await call('nexus_propose', submit)).isError)
 assert.equal((await call('nexus_propose', {...submit, title: 'Test 1'})).isError, false)
 assert.equal(b.nexus.proposals.length, 20)
 assert.equal(b.tasks.length, 0)
 assert.deepEqual(calls, [])
 const p = b.nexus.proposals[0]
 admin({action: 'reject', id: p.id})
 assert.throws(() => admin({action: 'approve', id: p.id}))
 for (let i = 0; i < 65; i++) {
  const result = await call('nexus_propose', submit)
  assert.equal(result.isError, false)
  admin({action: 'reject', id: JSON.parse(result.content[0].text).proposalId})
 }
 assert.equal(b.nexus.proposals.length, 60)
 assert.equal(b.nexus.audit.length, 100)
 assert.equal(b.nexus.proposals.filter((p: SavedProposal) => p.status === 'pending').length, 19)
})

test('Approval is local, immutable, project and connector specific and consumed before dispatch', async () => {
 const {b, admin, access, pending, submit, call, calls, store} = fixture()
 const a = await pending('chatgpt')
 access('claude')
 assert.ok((await call('nexus_start', a, 'chatgpt')).isError)
 assert.throws(() => admin({action: 'approve', id: a.proposalId, detail: 'override'}))
 admin({action: 'approve', id: a.proposalId})
 for (const extra of [{text: 'replace'}, {approved: true}, {op: 'approve'}, {profile: 'Reviewer'}, {model: 'any'}]) {
  assert.ok((await call('nexus_start', {...a, ...extra}, 'chatgpt')).isError)
 }
 assert.ok((await call('nexus_start', a, 'claude')).isError)
 assert.equal(calls.length, 0)
 const results = await Promise.all([call('nexus_start', a, 'chatgpt'), call('nexus_start', a, 'chatgpt')])
 assert.equal(results.filter(r => !r.isError).length, 1)
 assert.equal((await call('nexus_start', a, 'chatgpt')).isError, true)
 assert.equal(store.saved.at(-2).proposals[0].status, 'starting')
 assert.equal(store.saved.at(-1).proposals[0].status, 'started')
 assert.equal(b.nexus.proposals[0].run, 'job')
 assert.deepEqual(calls, [
  {op: 'add', board: 'Open', title: submit.title, detail: submit.detail, profile: 'Developer'},
  {op: 'deploy', board: 'Open', id: 'task', profile: 'Developer'}
 ])
})

test('A changed team returns an approved proposal to the inbox for a fresh decision', async () => {
 const {b, admin, approved, call, calls} = fixture()
 const a = await approved()
 b.team.effort = 'high'
 assert.ok((await call('nexus_start', a)).isError)
 assert.equal(calls.length, 0)
 assert.equal(b.nexus.proposals[0].status, 'pending')
 assert.equal(b.nexus.proposals[0].approval, undefined)
 admin({action: 'approve', id: a.proposalId})
 assert.equal((await call('nexus_start', a)).isError, false)
})

test('Reloading an interrupted launch keeps its approval consumed and clears the inbox', async () => {
 const {b, admin, pending, store} = fixture()
 const a = await pending()
 admin({action: 'approve', id: a.proposalId})
 b.nexus.proposals[0].status = 'starting'
 const db = migrate(structuredClone(store.db), import.meta.dirname)
 const state = db.boards[0].nexus
 assert.equal(state.proposals[0].status, 'failed')
 assert.equal(state.proposals[0].approval, undefined)
 assert.equal(state.audit[0].action, 'launch interrupted')
 assert.deepEqual(migrate(db, import.meta.dirname).boards[0].nexus, state)
})

test('Changed approval content, project policy, disabled access or unavailable execution fail closed', async () => {
 const patches: ((b: ApprovedBoard) => void)[] = [
  b => (b.mode = 'direct'),
  b => (b.check = ''),
  b => (b.paused = true),
  b => (b.slots = 0),
  b => (b.nexus.proposals[0].detail = 'Replacement'),
  b => (b.team.model = 'changed'),
  b => (b.publishing = {enabled: true, deploy: true}),
  b => (b.root += '2'),
  b => b.runs.push({live: true, role: 'Verification'})
 ]
 for (const patch of patches) {
  const {b, approved, calls, call} = fixture()
  const a = await approved()
  patch(b)
  assert.ok((await call('nexus_start', a)).isError)
  assert.equal(calls.length, 0)
 }
 const {b, admin, access, pending, call} = fixture()
 const a = await pending()
 b.mode = 'manual'
 assert.throws(() => admin({action: 'approve', id: a.proposalId}))
 b.mode = 'verified'
 admin({action: 'approve', id: a.proposalId})
 access('local', false)
 access()
 assert.equal(b.nexus.proposals[0].status, 'revoked')
 assert.ok((await call('nexus_start', a)).isError)
})

test('Revocation during creation or an engine failure leaves no runnable orphan and does not leak error text', async () => {
 for (const revoke of [true, false]) {
  const {b, engine, approved, call, calls, access} = fixture()
  const a = await approved()
  const handle = engine.handle
  engine.handle = async (d, r) => {
   if (d.op === 'deploy') throw Error('Failure in ' + secret)
   const task = await handle(d, r)
   if (revoke) access('local', false)
   return task
  }
  const reply = await call('nexus_start', a)
  assert.equal(reply.isError, true)
  assert.ok(!JSON.stringify(reply).includes(secret))
  assert.equal(calls.length, 1)
  assert.equal(b.tasks[0].status, 'Blocked')
  assert.equal(b.nexus.proposals[0].status, revoke ? 'revoked' : 'failed')
  access()
  assert.ok((await call('nexus_start', a)).isError)
 }
})

test('Only the originating connector can guide its active, approved builder, and revocation immediately stops guidance', async () => {
 const {b, approved, admin, access, call, calls} = fixture()
 const a = await approved('claude')
 access('chatgpt')
 const send = (extra = {}, client = 'claude') => call('nexus_guide', {...a, text: 'Check alignment', ...extra}, client)
 assert.ok((await send()).isError)
 assert.equal((await call('nexus_start', a, 'claude')).isError, false)
 assert.ok((await send({}, 'chatgpt')).isError)
 assert.ok((await send({id: 'job'})).isError)
 const original = b.runs[0]
 for (const extra of [
  {backend: 'claude'},
  {attempt: 2},
  {live: false},
  {phase: 'Independent review'},
  {main: false},
  {stop: 'stopped'},
  {mode: 'manual'},
  {profile: 'Other'},
  {task: 'other'},
  {role: 'Reviewer'}
 ]) {
  b.runs[0] = {...original, ...extra}
  assert.ok((await send()).isError)
 }
 b.runs[0] = original
 assert.equal((await send()).isError, false)
 assert.equal(calls.length, 3)
 assert.deepEqual(calls.at(-1), {op: 'steer', board: 'Open', id: 'job', text: 'Nexus claude guidance within the approved task only:\nCheck alignment'})
 admin({action: 'revoke', id: a.proposalId})
 assert.ok((await send()).isError)
 assert.equal(calls.length, 3)
 assert.equal(original.live, true)
})

test('stdio frames split UTF-8 data, discards oversized lines and limits requests to the fixed loopback transport', async () => {
 const {store, engine, b} = fixture()
 const sent = [],
  out: StdioReply[] = []
 const request = async (url: string, options: any) => {
  assert.equal(url, 'http://127.0.0.1:4782/nexus-local')
  assert.equal(options.method, 'POST')
  assert.equal(options.headers['X-Nexus-Transport'], 'stdio')
  assert.equal(options.redirect, 'error')
  assert.equal(options.headers.Origin, undefined)
  const rpc = JSON.parse(options.body)
  sent.push(rpc)
  if (rpc.id === 3) throw Error(secret)
  const v = await nexusRpc(store, engine, 'local', rpc, [b])
  return v ? Response.json(v) : new Response(null, {status: 202})
 }
 const line = (id: any, method: string) => JSON.stringify({jsonrpc: '2.0', id, method}) + '\n'
 const bytes = Buffer.from(
  'bad\n' + 'X'.repeat(33000) + '\n' + line('café', 'ping') + line(undefined, 'notifications/initialized') + line(2, 'tools/list') + line(3, 'ping')
 )
 const split = bytes.indexOf('é') + 1
 const stream = Readable.from([bytes.subarray(0, 20000), bytes.subarray(20000, split), bytes.subarray(split)])
 const target = new Writable({
  write(chunk, _encoding, cb) {
   out.push(JSON.parse(chunk.toString()))
   cb()
  }
 })
 await serve(stream, target, request)
 assert.equal(sent.length, 4)
 assert.deepEqual(
  out.map(r => r.id),
  [null, null, 'café', 2, 3]
 )
 assert.deepEqual(
  out.map(r => r.error?.code),
  [-32700, -32600, undefined, undefined, -32000]
 )
 assert.equal(out[3].result?.tools?.length, 5)
 assert.ok(!JSON.stringify(out).includes(secret))
})
