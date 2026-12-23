// Nexus Windows background engine supervisor (Node 26, ESM). Lives next to server.mjs; started hidden by wscript
// at logon or manually. Only ever spawns `node server.mjs`: no shell, no other commands, never kills foreign processes.
import {spawn} from 'node:child_process'
import fs from 'node:fs'
import net from 'node:net'
import path from 'node:path'

/** @import {ChildProcess, SpawnOptions} from 'node:child_process' */

const DIR = import.meta.dirname,
 LOG = path.join(DIR, '.state-server.log')
const PIPE = '\\\\.\\pipe\\orbit-engine-supervisor' // \\.\pipe\ names are machine-wide => one supervisor per PC
const HOST = '127.0.0.1',
 PORT = 4782,
 PORT_POLL_MS = 5_000
const BASE_DELAY_MS = 1_000,
 MAX_DELAY_MS = 60_000,
 STABLE_MS = 60_000 // 1s,2s,4s..60s; reset after 60s up
const GRACE_MS = 15_000 // on shutdown, server.mjs gets this long to exit on its own before it is terminated
/** @type {ChildProcess | null} */
let child = null
/** @type {NodeJS.Timeout | null} */
let timer = null
let startedAt = 0,
 failures = 0,
 stopping = false,
 waiting = false

/** @param {string} msg */
function log(msg) {
 const line = `${new Date().toISOString()} [supervisor ${process.pid}] ${msg}\n`
 try {
  fs.appendFileSync(LOG, line)
 } catch {
  /* logging must never take the supervisor down */
 }
 try {
  if (process.stdout.isTTY) fs.writeSync(1, line)
 } catch {
  /* console may be gone */
 }
}

// Thrown values are untrusted. Their fields are read as property access would, without assuming an Error.
/**
 * @param {unknown} e
 * @returns {e is object}
 */
const isObject = e => (typeof e === 'object' && e !== null) || typeof e === 'function'

// Probes resolve '' if the port is free, else a reason. They only bind/connect briefly and never touch the owner.
const probeBind = () =>
 new Promise(resolve => {
  const s = net.createServer(c => c.resetAndDestroy()).once('error', e => resolve(`bind ${'code' in e ? e.code : undefined}`))
  s.listen({host: HOST, port: PORT}, () => s.close(() => resolve('')))
 })
const probeConnect = () =>
 new Promise(resolve => {
  // also detects 0.0.0.0/:: listeners Windows would let us bind over
  const s = net.connect({host: HOST, port: PORT, timeout: 5_000})
  /** @param {string} reason */
  const done = reason => {
   s.destroy()
   resolve(reason)
  }
  s.once('connect', () => done('a listener answered')).once('error', () => done(''))
  s.once('timeout', () => done('connect probe timed out'))
 })

async function launch() {
 timer = null
 const busy = (await probeBind()) || (await probeConnect())
 if (stopping) return
 if (busy) {
  if (!waiting) log(`${HOST}:${PORT} is occupied (${busy}); waiting for it to free up`)
  waiting = true
  timer = setTimeout(launch, PORT_POLL_MS)
  return
 }
 if (waiting) log(`${HOST}:${PORT} is free again`)
 waiting = false
 /** @type {'ignore' | number} */
 let out = 'ignore'
 let c
 try {
  out = fs.openSync(LOG, 'a')
 } catch (e) {
  log(`cannot open log (${isObject(e) && 'code' in e ? e.code : undefined}); server output dropped`)
 }
 /** @type {SpawnOptions} */
 const opts = {cwd: DIR, env: {...process.env, ORBIT_PORT: String(PORT)}, windowsHide: true, stdio: ['ignore', out, out, 'ipc']} // stdout+stderr append to LOG
 try {
  c = child = spawn(process.execPath, ['server.mjs'], opts)
 } catch (e) {
  return scheduleRestart(0, `spawn failed: ${isObject(e) && 'message' in e ? e.message : undefined}`)
 } finally {
  if (typeof out === 'number') fs.closeSync(out)
 } // the child keeps its own duplicate of the handle
 startedAt = Date.now()
 c.on('exit', (code, signal) => onExit(c, code, signal))
 c.on('error', e => {
  log(`server.mjs error: ${e.message}`)
  if (c.pid === undefined) onExit(c, null, null)
 })
 if (c.pid !== undefined) log(`server.mjs started (pid ${c.pid})`)
}

/**
 * @param {ChildProcess} c
 * @param {number | null} code
 * @param {NodeJS.Signals | null} signal
 */
function onExit(c, code, signal) {
 if (child !== c) return // 'error' and 'exit' may both fire for the same child
 child = null
 if (stopping) {
  log(`server.mjs stopped (${code ?? signal}); supervisor exiting`)
  process.exit()
 }
 scheduleRestart(Date.now() - startedAt, `server.mjs exited unexpectedly (${code ?? signal ?? 'spawn error'})`)
}

/**
 * @param {number} ranMs
 * @param {string} why
 */
function scheduleRestart(ranMs, why) {
 if (ranMs >= STABLE_MS) failures = 0 // it ran healthy for a while: start the backoff over
 const delay = Math.min(MAX_DELAY_MS, BASE_DELAY_MS * 2 ** failures++)
 log(`${why}; restarting in ${delay / 1000}s (consecutive failure ${failures})`)
 timer = setTimeout(launch, delay)
}

/**
 * @param {string} reason
 * @param {number} [code]
 */
function shutdown(reason, code = 0) {
 if (stopping) return
 stopping = true
 process.exitCode = code
 if (timer) clearTimeout(timer)
 log(`shutting down: ${reason}`)
 const c = child
 if (!c) return process.exit()
 // Ask nicely over IPC (server.mjs may handle message {type:'shutdown'} or 'disconnect'); force only our own child.
 if (c.connected) c.send({type: 'shutdown'}, () => c.connected && c.disconnect())
 setTimeout(() => {
  log(`server.mjs still running after ${GRACE_MS / 1000}s; terminating it`)
  c.kill()
 }, GRACE_MS)
 setTimeout(() => process.exit(), GRACE_MS + 2_000) // never hang on the way out
}

for (const sig of ['SIGINT', 'SIGTERM', 'SIGBREAK', 'SIGHUP']) process.on(sig, () => shutdown(sig))
/** @param {unknown} e */
const fatal = e => {
 log(`fatal: ${(isObject(e) && 'stack' in e ? e.stack : undefined) ?? e}`)
 shutdown('fatal error', 1)
}
process.on('uncaughtException', fatal).on('unhandledRejection', fatal)

// Single supervisor per PC. The OS frees the pipe even if this process is killed, so a stale lock is impossible.
const lock = net.createServer(conn => conn.destroy()) // accepts no commands: every connection is dropped
lock.on('error', e => {
 if (lock.listening) return log(`lock pipe error: ${e.message}`)
 log('code' in e && e.code === 'EADDRINUSE' ? 'another ORBIT supervisor is running; exiting' : `lock pipe failed: ${e.message}`)
 process.exit('code' in e && e.code === 'EADDRINUSE' ? 0 : 1)
})
lock.listen(PIPE, () => {
 log(`supervisor started (node ${process.version}, ${DIR})`)
 launch()
})
