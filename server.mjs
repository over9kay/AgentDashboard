import http from 'node:http'
import fs from 'node:fs'
import path from 'node:path'
import {WebSocketServer} from 'ws'
import {openStore} from './engine/workspace/store.ts'
import {controller} from './engine/coordinator/control.ts'
import {startRemote} from './integrations/remote/remote-bridge.mjs'
import {createTickets} from './engine/system/desktop-proof.mjs'
import {startLocalSync} from './sync.ts'
import {nexusAdmin, nexusRpc} from './integrations/remote/nexus-mcp.ts'

process.chdir(import.meta.dirname)
const port = Number(process.env.ORBIT_PORT || 4782)
const host = '127.0.0.1:' + port
const same = req => req.headers.host === host && req.headers.origin === 'http://' + host
const sockets = new WebSocketServer({noServer: true, maxPayload: 128000})
let store, engine, stopSync, remote
const installed = port === 4782 && process.cwd().toLowerCase() === 'c:\\aiprojects\\agentdashboard'
let backupManager,
 restoring = false
function maintenance() {
 if (
  engine.active.size ||
  engine.imports.size ||
  engine.verifications.size ||
  engine.busy ||
  store.maintenance ||
  store.db.boards.some(b => b.auto?.length || b.runs.some(r => r.live))
 )
  throw Error('Wait for all projects, queues and checks to be idle before restoring.')
 store.flush()
 store.maintenance = true
 return () => {
  if (!restoring) store.maintenance = false
 }
}
function cutover(apply) {
 if (!store.maintenance || engine.active.size || engine.imports.size || engine.verifications.size || engine.busy || store.syncBusy?.())
  throw Error('Nexus is busy. Check running work before restoring.')
 restoring = true
 // From here the supervisor must reopen the store, including on SQLite rollback.
 try {
  remote?.stop()
  stopSync?.()
  engine.shutdown()
  store.close()
  apply()
 } finally {
  setTimeout(() => process.exit(0), 450)
 }
}
if (installed) {
 const {backups} = await import('./backup/dashboard.mjs')
 backupManager = backups({
  base: import.meta.dirname,
  home: path.join(process.env.LOCALAPPDATA, 'NexusBackup'),
  maintenance,
  cutover,
  canRestart: () => process.connected === true
 })
}
const server = http.createServer(async (req, res) => {
 res.setHeader('X-Content-Type-Options', 'nosniff')
 res.setHeader('Cache-Control', 'no-store')
 res.setHeader(
  'Content-Security-Policy',
  "default-src 'self'; connect-src 'self' ws://" +
   host +
   "; img-src 'self' data:; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'; object-src 'none'"
 )
 try {
  if (req.headers.host !== host || !engine) throw Error('Use http://' + host)
  if (restoring || (store.maintenance && req.method === 'POST')) throw Error('Nexus is restoring the workspace.')
  if (req.method === 'GET' && req.url === '/health') {
   res.setHeader('Content-Type', 'application/json')
   return res.end(
    JSON.stringify({
     version: 3,
     active: engine.active.size,
     imports: engine.imports.size,
     verifications: engine.verifications.size,
     pid: process.pid,
     remote: remote?.online() ?? false
    })
   )
  }
  if (req.method === 'GET' && req.url === '/events') {
   res.writeHead(200, {'Content-Type': 'text/event-stream', 'Cross-Origin-Resource-Policy': 'same-origin'})
   const send = () => {
    if (res.writableLength < 1000000) res.write('data: ' + store.payload() + '\n\n')
   }
   store.listeners.add(send)
   res.on('close', () => store.listeners.delete(send))
   send()
   return
  }
  if (req.url === '/nexus-local') {
   // Only the local stdio transport. Browser requests, including preflights, are denied.
   if (
    req.method !== 'POST' ||
    req.headers.origin !== undefined ||
    req.headers.cookie !== undefined ||
    req.headers['sec-fetch-site'] !== undefined ||
    req.headers['x-nexus-transport'] !== 'stdio' ||
    req.headers['content-type'] !== 'application/json'
   ) {
    res.writeHead(403)
    return res.end()
   }
   let body = ''
   req.setEncoding('utf8')
   for await (const part of req) {
    body += part
    if (Buffer.byteLength(body) > 40000) throw Error('Request too large')
   }
   let rpc
   if (store.maintenance) throw Error('Nexus is restoring the workspace.')
   try {
    rpc = JSON.parse(body)
   } catch {
    res.writeHead(400, {'Content-Type': 'application/json'})
    return res.end(JSON.stringify({jsonrpc: '2.0', id: null, error: {code: -32700, message: 'Parse error'}}))
   }
   const reply = await nexusRpc(store, engine, 'local', rpc, store.db.boards).catch(() => ({
    jsonrpc: '2.0',
    id: null,
    error: {code: -32603, message: 'Request failed'}
   }))
   if (reply === null) {
    res.writeHead(202)
    return res.end()
   }
   res.writeHead(200, {'Content-Type': 'application/json'})
   return res.end(JSON.stringify(reply))
  }
  if (
   req.method === 'POST' &&
   ['/api', '/desktop/challenge', '/desktop/claim'].includes(req.url) &&
   same(req) &&
   req.headers['content-type'] === 'application/json'
  ) {
   let body = ''
   req.setEncoding('utf8')
   for await (const part of req) {
    body += part
    if (body.length > 128000) throw Error('Request too large')
   }
   res.setHeader('Content-Type', 'application/json')
   if (req.url === '/desktop/challenge') return res.end(JSON.stringify({challenge: store.desktop.challenges.issue()}))
   if (req.url === '/desktop/claim') {
    const {grant, challenge} = JSON.parse(body)
    const ok = store.desktop.grants.consume(grant, challenge)
    if (!ok) res.statusCode = 403
    return res.end(JSON.stringify({ok}))
   }
   const request = JSON.parse(body)
   if (store.maintenance) throw Error('Nexus is restoring the workspace.')
   if (request.op === 'backup') {
    if (!backupManager) {
     if (request.action === 'list') return res.end(JSON.stringify({available: false, items: [], warnings: []}))
     throw Error('Backups are managed on the installed PC.')
    }
    return res.end(JSON.stringify(await backupManager.handle(request)))
   }
   if (request.op === 'nexus') {
    const board = store.db.boards.find(b => b.name === request.board)
    if (!board) throw Error('Unknown project')
    return res.end(JSON.stringify(await nexusAdmin(store, board, request)))
   }
   const result = await engine.handle(request)
   return res.end(JSON.stringify(result))
  }
  const route = req.url.split('?')[0]
  const desktop = req.url === '/desktop'
  if (req.method !== 'GET' || !(desktop || route === '/' || /^\/assets\/[\w.-]+\.(js|css|woff2|svg)$/.test(route))) throw Error('Unknown route')
  if (desktop)
   res.setHeader(
    'Content-Security-Policy',
    res.getHeader('Content-Security-Policy').replace("frame-ancestors 'none'", 'frame-ancestors https://stats.liquidbrain.games')
   )
  const file = path.join('dist', desktop || route === '/' ? 'index.html' : route)
  const data = await fs.promises.readFile(file)
  if (desktop && !data.includes('data-orbit-desktop="1"')) throw Error('Rebuild Nexus before connecting to Studio.')
  res.setHeader(
   'Content-Type',
   {
    '.html': 'text/html;charset=utf-8',
    '.js': 'text/javascript;charset=utf-8',
    '.css': 'text/css;charset=utf-8',
    '.woff2': 'font/woff2',
    '.svg': 'image/svg+xml'
   }[path.extname(file)]
  )
  res.end(data)
 } catch (e) {
  if (!res.headersSent) res.writeHead(400, {'Content-Type': 'application/json'})
  res.end(JSON.stringify({error: e.message}))
 }
})
server.on('upgrade', (req, socket, head) => {
 if (!same(req) || req.url !== '/control') return socket.destroy()
 sockets.handleUpgrade(req, socket, head, ws => {
  ws.on('error', () => ws.close())
  ws.on('message', async data => {
   let key
   try {
    const msg = JSON.parse(data.toString())
    key = msg.key
    if (!['steer', 'stop', 'permit'].includes(msg.request?.op)) throw Error('Unknown control')
    const result = await engine.handle(msg.request)
    ws.send(JSON.stringify({key, result}))
   } catch (e) {
    ws.send(JSON.stringify({key, error: e.message}))
   }
  })
 })
})
server.listen(port, '127.0.0.1', () => {
 store = openStore(import.meta.dirname, backupManager?.status)
 store.backups = backupManager
 store.desktop = {challenges: createTickets(), grants: createTickets()}
 stopSync = startLocalSync(store)
 engine = controller(store)
 if (installed) remote = startRemote(store, engine)
 console.log('http://' + host)
})
async function shutdown() {
 if (restoring) return
 server.close()
 remote?.stop()
 stopSync?.()
 engine?.shutdown()
 for (const ws of sockets.clients) ws.close()
 const deadline = Date.now() + 12000
 while ((engine?.active.size || engine?.imports.size || engine?.verifications.size) && Date.now() < deadline) await new Promise(ok => setTimeout(ok, 150))
 store?.close()
 process.exit()
}
process.once('SIGINT', shutdown)
process.once('SIGTERM', shutdown)
if (process.send)
 process.on('message', message => {
  if (message?.type === 'shutdown') void shutdown()
 })
