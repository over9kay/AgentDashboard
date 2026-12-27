import {installRoot} from '../root.ts'
import {activeBoard, type Board, type Run} from './graph.ts'
import {DatabaseSync} from 'node:sqlite'
import fs from 'node:fs'
import {migrate, migrateTeams, offeredModels, teamOf} from '../coordinator/core.ts'
import {performanceSampler} from '../system/performance.ts'
import {savePace} from './save-pace.ts'
import {describeEngine} from '../../src/shared/contract.ts'
import {needs} from '../../src/shared/needs.ts'

// The workspace document, typed by the only field read here. Every other saved field passes through unchanged.
type Workspace = {boards: Board[]}
// Saved workspace document. Team presets, each project's team and the snapshots
// held by retained runs persist with it. Events live in their own table.
export function serialize(db: Workspace): string {
 return JSON.stringify({...db, boards: db.boards.map(b => ({...b, events: []}))})
}
// Reload path. Migration is idempotent, keeps persisted teams and initializes missing ones.
export function restore(doc: string | null, base: string) {
 return migrateTeams(migrate(doc == null ? null : JSON.parse(doc), base))
}
// Owner SSE payload for This PC only. It carries the preset library and every project's
// effective team. Long evidence is fetched per run to keep broadcasts bounded.
export function ownerPayload(db: Workspace, choices: unknown[], resources: unknown, backupStatus?: unknown): string {
 // Projects added since the last load receive their Default working copy before they are shown.
 for (const b of db.boards) teamOf(db, b)
 const boards = db.boards.map(activeBoard).map(b => ({
  ...b,
  events: b.events.slice(0, 100),
  needs: needs(b, Date.now()),
  runs: b.runs.map(({prompt, checkOutput, result, action, diffText, report, message, setupLog, ...r}) => ({
   ...r,
   action: action?.slice(-500),
   result: result?.slice(0, 600)
  }))
 }))
 // engineContract is this engine's capability descriptor for the browser's compatibility check:
 // versions, the offered model ids and efforts, and feature names only.
 return JSON.stringify({
  ...db,
  boards,
  models: choices,
  resources,
  backupStatus,
  nexusPath: installRoot + '/nexus-stdio.mjs',
  engineContract: describeEngine(choices)
 })
}

// One entry of the activity log. Entries that change the board carry a frame of it, for the replay. An attempt is named by its step.
export function eventRecord(b: Board, title: string, msg: string, r: Pick<Run, 'id' | 'task'> | null | undefined, type: string, task?: string) {
 const id = task || r?.task
 const step = b.tasks.find(t => t.id === id)
 const frame = ['state', 'task', 'queue', 'merge'].includes(type)
  ? {frame: b.tasks.filter(t => t.kind !== 'attempt').map(t => [t.id, t.title, t.status, t.depends])}
  : {}
 return {time: Date.now(), title, msg: String(msg).slice(-6000), task: step?.kind === 'attempt' ? step.parent : id, run: r?.id, type, ...frame}
}

export function openStore(base: string, backupStatus?: () => any) {
 // Hold the lock on a separate DB so the WAL remains readable for local diagnostics.
 const owner = new DatabaseSync('.state-orbit-owner.sqlite')
 try {
  owner.exec('BEGIN EXCLUSIVE')
 } catch {
  owner.close()
  throw Error('This Nexus workspace already has an active server.')
 }
 const sql = new DatabaseSync('.state-orbit.sqlite')
 sql.exec(
  'PRAGMA journal_mode=WAL; PRAGMA busy_timeout=3000; CREATE TABLE IF NOT EXISTS workspace(id INTEGER PRIMARY KEY,doc TEXT NOT NULL); CREATE TABLE IF NOT EXISTS events(seq INTEGER PRIMARY KEY,board TEXT NOT NULL,doc TEXT NOT NULL); CREATE INDEX IF NOT EXISTS board_events ON events(board,seq)'
 )
 const row: any = sql.prepare('SELECT doc FROM workspace WHERE id=1').get()
 const db = restore(row ? row.doc : fs.existsSync('.state.json') ? fs.readFileSync('.state.json', 'utf8') : null, base)
 const insert = sql.prepare('INSERT INTO events(board,doc) VALUES(?,?)')
 const save = sql.prepare('INSERT OR REPLACE INTO workspace VALUES(1,?)')
 const listeners = new Set<() => void>()
 const choices = offeredModels()
 const performance = performanceSampler()
 const {flush, soon} = savePace(
  () => save.run(serialize(db)),
  () => {
   for (const send of listeners) send()
  }
 )
 function history(b: any, before = Number.MAX_SAFE_INTEGER, count = 250) {
  return sql
   .prepare('SELECT seq,doc FROM events WHERE board=? AND seq<? ORDER BY seq DESC LIMIT ?')
   .all(b.name, before, count)
   .map((row: any) => ({...JSON.parse(row.doc), seq: row.seq}))
 }
 // `chatter` marks what a worker reports while it works. Its line is stored at once like any other, only the workspace waits.
 function log(b: Board, title: string, msg: string, r?: Run | null, type = 'info', task?: string, chatter = false) {
  const ev: any = eventRecord(b, title, msg, r, type, task)
  ev.seq = Number(insert.run(b.name, JSON.stringify(ev)).lastInsertRowid)
  const {frame, ...compact} = ev
  b.events.unshift(compact)
  b.events.length = Math.min(300, b.events.length)
  if (['state', 'merge', 'task', 'queue'].includes(type)) flush()
  else soon(chatter)
 }
 for (const b of db.boards) {
  if (!row) for (const e of [...b.events].reverse()) insert.run(b.name, JSON.stringify(e))
  b.events = history(b, undefined, 300).map(({frame, ...e}: any) => e)
 }
 flush()
 function payload() {
  return ownerPayload(db, choices, resources(), backupStatus?.())
 }
 /** The load of this PC. The website asks for it every two seconds and needs nothing else of the payload. */
 function resources() {
  return performance.snapshot()
 }
 const tick = setInterval(() => {
  performance.sample(listeners.size > 0)
  if (listeners.size) for (const fn of listeners) fn()
 }, 2000)
 tick.unref()
 return {
  db,
  state: base,
  choices,
  log,
  listeners,
  flush,
  soon,
  history,
  payload,
  resources,
  close() {
   clearInterval(tick)
   performance.close()
   flush()
   sql.close()
   owner.close()
  }
 }
}
