// ORBIT Windows background engine supervisor (Node 24, ESM). Lives next to server.mjs; started hidden by wscript
// at logon or manually. Only ever spawns `node server.mjs`: no shell, no other commands, never kills foreign processes.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';

const DIR = import.meta.dirname, LOG = path.join(DIR, '.state-server.log');
const PIPE = '\\\\.\\pipe\\orbit-engine-supervisor'; // \\.\pipe\ names are machine-wide => one supervisor per PC
const HOST = '127.0.0.1', PORT = 4782, PORT_POLL_MS = 5_000;
const BASE_DELAY_MS = 1_000, MAX_DELAY_MS = 60_000, STABLE_MS = 60_000; // 1s,2s,4s..60s; reset after 60s up
const GRACE_MS = 15_000; // on shutdown, server.mjs gets this long to exit on its own before it is terminated
let child = null, startedAt = 0, failures = 0, timer = null, stopping = false, waiting = false;

function log(msg) {
  const line = `${new Date().toISOString()} [supervisor ${process.pid}] ${msg}\n`;
  try { fs.appendFileSync(LOG, line); } catch { /* logging must never take the supervisor down */ }
  try { if (process.stdout.isTTY) fs.writeSync(1, line); } catch { /* console may be gone */ }
}

// Probes resolve '' if the port is free, else a reason. They only bind/connect briefly and never touch the owner.
const probeBind = () => new Promise((resolve) => {
  const s = net.createServer((c) => c.resetAndDestroy()).once('error', (e) => resolve(`bind ${e.code}`));
  s.listen({ host: HOST, port: PORT }, () => s.close(() => resolve('')));
});
const probeConnect = () => new Promise((resolve) => { // also detects 0.0.0.0/:: listeners Windows would let us bind over
  const s = net.connect({ host: HOST, port: PORT, timeout: 5_000 });
  const done = (reason) => { s.destroy(); resolve(reason); };
  s.once('connect', () => done('a listener answered')).once('error', () => done(''));
  s.once('timeout', () => done('connect probe timed out'));
});

async function launch() {
  timer = null;
  const busy = (await probeBind()) || (await probeConnect());
  if (stopping) return;
  if (busy) {
    if (!waiting) log(`${HOST}:${PORT} is occupied (${busy}); waiting for it to free up`);
    waiting = true;
    timer = setTimeout(launch, PORT_POLL_MS);
    return;
  }
  if (waiting) log(`${HOST}:${PORT} is free again`);
  waiting = false;
  let out = 'ignore', c;
  try { out = fs.openSync(LOG, 'a'); } catch (e) { log(`cannot open log (${e.code}); server output dropped`); }
  const opts = { cwd: DIR, env: { ...process.env, ORBIT_PORT: String(PORT) }, windowsHide: true, stdio: ['ignore', out, out, 'ipc'] }; // stdout+stderr append to LOG
  try { c = child = spawn(process.execPath, ['server.mjs'], opts); }
  catch (e) { return scheduleRestart(0, `spawn failed: ${e.message}`); }
  finally { if (typeof out === 'number') fs.closeSync(out); } // the child keeps its own duplicate of the handle
  startedAt = Date.now();
  c.on('exit', (code, signal) => onExit(c, code, signal));
  c.on('error', (e) => { log(`server.mjs error: ${e.message}`); if (c.pid === undefined) onExit(c, null, null); });
  if (c.pid !== undefined) log(`server.mjs started (pid ${c.pid})`);
}

function onExit(c, code, signal) {
  if (child !== c) return; // 'error' and 'exit' may both fire for the same child
  child = null;
  if (stopping) { log(`server.mjs stopped (${code ?? signal}); supervisor exiting`); process.exit(); }
  scheduleRestart(Date.now() - startedAt, `server.mjs exited unexpectedly (${code ?? signal ?? 'spawn error'})`);
}

function scheduleRestart(ranMs, why) {
  if (ranMs >= STABLE_MS) failures = 0; // it ran healthy for a while: start the backoff over
  const delay = Math.min(MAX_DELAY_MS, BASE_DELAY_MS * 2 ** failures++);
  log(`${why}; restarting in ${delay / 1000}s (consecutive failure ${failures})`);
  timer = setTimeout(launch, delay);
}

function shutdown(reason, code = 0) {
  if (stopping) return;
  stopping = true;
  process.exitCode = code;
  clearTimeout(timer);
  log(`shutting down: ${reason}`);
  const c = child;
  if (!c) return process.exit();
  // Ask nicely over IPC (server.mjs may handle message {type:'shutdown'} or 'disconnect'); force only our own child.
  if (c.connected) c.send({ type: 'shutdown' }, () => c.connected && c.disconnect());
  setTimeout(() => { log(`server.mjs still running after ${GRACE_MS / 1000}s; terminating it`); c.kill(); }, GRACE_MS);
  setTimeout(() => process.exit(), GRACE_MS + 2_000); // never hang on the way out
}

for (const sig of ['SIGINT', 'SIGTERM', 'SIGBREAK', 'SIGHUP']) process.on(sig, () => shutdown(sig));
const fatal = (e) => { log(`fatal: ${e?.stack ?? e}`); shutdown('fatal error', 1); };
process.on('uncaughtException', fatal).on('unhandledRejection', fatal);

// Single supervisor per PC. The OS frees the pipe even if this process is killed, so a stale lock is impossible.
const lock = net.createServer((conn) => conn.destroy()); // accepts no commands: every connection is dropped
lock.on('error', (e) => {
  if (lock.listening) return log(`lock pipe error: ${e.message}`);
  log(e.code === 'EADDRINUSE' ? 'another ORBIT supervisor is running; exiting' : `lock pipe failed: ${e.message}`);
  process.exit(e.code === 'EADDRINUSE' ? 0 : 1);
});
lock.listen(PIPE, () => { log(`supervisor started (node ${process.version}, ${DIR})`); launch(); });
