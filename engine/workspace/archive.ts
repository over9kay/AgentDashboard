import {randomUUID} from 'node:crypto'
import {editTask, requireThat} from '../coordinator/core.ts'
import {foldAttempts} from '../coordinator/contest.ts'
import type {Board, Message, Run, Session, Task} from './graph.ts'

// Global settings, read only as the coordinator fallback for projects without a working team.
type Settings = {model?: string; coordinator?: {model?: string}}
type HistoryStore = {log(b: Board, title: string, msg: string, r: Run | undefined, type: string, task?: string): void}
// requireThat throws unless ok is truthy. This signature lets the checker narrow after each call.
const check: (ok: unknown, message?: string) => asserts ok = requireThat
const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object'
const days = [0, 1, 7, 30]
const tabs = ['conversations', 'tasks', 'runs', 'changes']
const identifier = (s: unknown) => (typeof s === 'string' && /^[\w.-]{1,80}$/.test(s) ? s : '')
const num = (n: unknown) => (typeof n === 'number' && Number.isFinite(n) ? n : 0)
const hash = (s: unknown) => (typeof s === 'string' && /^[\da-f]{7,64}$/i.test(s) ? s : '')
const firstPrompt = (chat: Message[]) => chat.find(m => m.who === 'You')?.text || chat[0]?.text || 'Conversation'

export function validArchive(d: unknown): boolean {
 if (!isRecord(d)) return false
 switch (d.action) {
  case 'list':
  case 'detail':
   return (
    typeof d.tab === 'string' &&
    tabs.includes(d.tab) &&
    (d.action === 'list' || !!identifier(d.id)) &&
    (d.q === undefined || (typeof d.q === 'string' && d.q.length <= 200)) &&
    (d.offset === undefined || (typeof d.offset === 'number' && Number.isSafeInteger(d.offset) && d.offset >= 0))
   )
  case 'fresh':
  case 'completed':
   return true
  case 'archiveTask':
  case 'restoreTask':
  case 'duplicateTask':
  case 'continue':
   return !!identifier(d.id)
  case 'auto':
   return typeof d.days === 'number' && days.includes(d.days)
  case 'delete':
   return !!identifier(d.id) && typeof d.tab === 'string' && ['tasks', 'conversations'].includes(d.tab) && d.confirm === 'DELETE'
  default:
   return false
 }
}

// Studio can inspect task and conversation text. Never forward worker output,
// credentials, local paths, command arguments, provider handles or event logs.
export function cleanHistoryText(value: unknown, n = 100) {
 return typeof value === 'string'
  ? value
     .slice(0, n)
     .replace(/(?:file:\/\/\/|\b[a-z]:[\\/]|\\\\|(?<![\w/:])(?:~|\.\.?)?\/)[^\r\n"<>]*/gi, '[path]')
     .replace(/(?<![\w./\\-])(?:\.\.?\\|[\w.-]+[\\/])[\w.\\/-]+/g, '[path]')
  : ''
}

export function historySummary(b: Board) {
 const conversations = (b.sessions || []).slice(0, 4).map(s => ({id: s.id, request: firstPrompt(s.chat).slice(0, 240)}))
 const tasks = b.tasks
  .filter((t): t is Task & {archivedAt: number} => !!t.archivedAt)
  .sort((a, b) => b.archivedAt - a.archivedAt)
  .slice(0, 8)
  .map(t => ({id: t.id, title: t.title.slice(0, 120), status: t.status}))
 return JSON.stringify({conversations, tasks})
}

// The coordinator model of the project's effective team. Read without repairing or storing
// a team, so switching conversations never changes settings. Legacy projects without a
// working team keep the global coordinator setting.
function coordinatorModel(db: Settings, b: Board) {
 const team = b?.team
 const own = isRecord(team) && Array.isArray(team.profiles) && isRecord(team.coordinator) ? team.coordinator.model : ''
 return typeof own === 'string' && own ? own : db.coordinator?.model || db.model
}

function switchConversation(db: Settings, b: Board, id?: string) {
 check(!b.runs.some(r => r.role === 'Coordinator' && r.live), 'Wait for the coordinator to finish before switching conversations')
 const sessions = b.sessions || []
 const incoming = id ? sessions.find(s => s.id === id) : undefined
 check(!id || incoming, 'Saved conversation unavailable')
 const model = coordinatorModel(db, b)
 const outgoing =
  b.chat.length || b.coordinatorThread
   ? [
      {
       id: b.sessionId || randomUUID(),
       title: firstPrompt(b.chat).slice(0, 160),
       chat: b.chat,
       coordinatorThread: b.coordinatorThread,
       model,
       archivedAt: Date.now()
      }
     ]
   : []
 // One state transition, persisted by the caller. Keep the prior chat and
 // provider handle together. A different model starts from the saved text.
 b.sessions = [...outgoing, ...sessions.filter(s => s !== incoming)]
 b.sessionId = incoming?.id || randomUUID()
 b.feedSince = Date.now()
 b.chat = incoming?.chat || []
 // Team binding is checked again by threadFor before a handle is used.
 b.coordinatorThread = model && incoming?.model === model ? incoming.coordinatorThread || null : null
}

// The attempts of several models are left out. They come and go with their step.
function taskIndex(b: Board) {
 const tasks = b.tasks.filter(t => t.kind !== 'attempt')
 const taskById = new Map<string, Task>(tasks.map(t => [t.id, t]))
 const needed = new Set<string>()
 const pinned = new Set((b.pins || []).filter(p => p.kind === 'task').map(p => p.id))
 const busy = new Set<string | undefined>(b.auto)
 const finished = new Map<string | undefined, number>()
 for (const t of tasks) {
  for (const id of t.depends) needed.add(id)
  if (t.parent) needed.add(t.parent)
  if (['Running', 'Retrying', 'Awaiting approval', 'Queued'].includes(t.status)) busy.add(t.id)
 }
 for (const r of b.runs) {
  if (r.live || r.status === 'Awaiting approval' || r.approvals?.length) busy.add(r.task)
  if (r.main !== false && r.status === 'Succeeded' && r.finished) finished.set(r.task, Math.max(finished.get(r.task) || 0, r.finished))
 }
 function reason(t: Task) {
  if (busy.has(t.id)) return 'Finish running work, clear the queue or resolve approvals first.'
  if (t.status !== 'Succeeded' && (needed.has(t.id) || t.verificationSetup)) return 'Other work still needs this task.'
  if (t.depends.some(id => taskById.get(id)?.status !== 'Succeeded')) return 'Finish this task’s prerequisites first.'
  return ''
 }
 const completion = (t: Task) => Math.max(t.completedAt || 0, finished.get(t.id) || 0, t.created || 0, t.restoredAt || 0)
 return {taskById, needed, reason, completion, pinned}
}

function archivedParents(task: Task, taskById: Map<string, Task>) {
 const ancestors = []
 const seen = new Set([task.id])
 for (let parent = taskById.get(task.parent); parent && !seen.has(parent.id); parent = taskById.get(parent.parent)) {
  if (parent.archivedAt) ancestors.push(parent)
  seen.add(parent.id)
 }
 return ancestors
}

function completed(b: Board, now: number, age: number) {
 const {taskById, reason, completion, pinned} = taskIndex(b)
 let count = 0
 for (const t of taskById.values()) {
  if (t.archivedAt || pinned.has(t.id) || t.status !== 'Succeeded' || reason(t)) continue
  if (age && (!completion(t) || completion(t) > now - age * 86400000)) continue
  t.archivedAt = now
  count++
 }
 return count
}

// The scheduler persists a single update if this reports any changes.
export function autoArchive(b: Board, now = Date.now()) {
 return b.autoArchiveDays && days.includes(b.autoArchiveDays) ? completed(b, now, b.autoArchiveDays) : 0
}

function page<T>(rows: T[], offset = 0, size = 20) {
 const start = Math.min(offset, Math.max(0, Math.floor((rows.length - 1) / size) * size))
 return {
  items: rows.slice(start, start + size),
  offset: start,
  total: rows.length,
  next: start + size < rows.length ? start + size : null,
  previous: start > 0 ? Math.max(0, start - size) : null
 }
}

function readHistory(board: any, d: any, remote: boolean) {
 const b = foldAttempts(board)
 const {tab, id} = d
 const q = (d.q || '').trim().toLowerCase()
 const {taskById, reason, needed, pinned} = taskIndex(b)
 const text = (s: unknown, n = 12000) => (remote ? cleanHistoryText(s, n) : typeof s === 'string' ? s : '')
 const matches = (s: string) => s.toLowerCase().includes(q)
 const sessions = [...(b.sessions || [])]
 if (b.chat.length) sessions.unshift({id: b.sessionId || 'current', chat: b.chat})
 const message = (m: Message) => ({
  who: m.who === 'You' ? 'You' : 'Coordinator',
  text: text(m.text),
  time: num(m.time),
  run: identifier(m.run),
  ...(m.job ? {job: text(m.job)} : {})
 })
 function summary(kind: string, item: any) {
  const id = identifier(item.id)
  const archived = !!item.archivedAt
  if (kind === 'conversations') {
   const at = num(item.archivedAt || item.chat.at(-1)?.time)
   return {
    id,
    archived,
    at,
    title: text(firstPrompt(item.chat), 180).slice(0, 180),
    status: archived ? 'Saved' : 'Current',
    meta: item.chat.length + (item.chat.length === 1 ? ' message' : ' messages')
   }
  }
  if (kind === 'tasks')
   return {
    id,
    archived,
    bookmarked: pinned.has(id),
    at: num(item.archivedAt || item.completedAt || item.created),
    title: text(item.title, 360).slice(0, 360),
    status: text(item.status, 40),
    meta: text(item.profile, 80)
   }
  const merge = hash(item.merge)
  return {
   id,
   at: num(item.finished || item.time || item.created),
   status: merge ? 'Merged' : text(item.status, 40),
   title: text(taskById.get(item.task)?.title, 360).slice(0, 360) || (item.role === 'Coordinator' ? 'Project plan' : text(item.profile, 80)),
   meta: [text(item.profile, 80), text(item.model, 80), merge.slice(0, 12)].filter(Boolean).join(' · ')
  }
 }
 const rows =
  tab === 'conversations'
   ? sessions
   : tab === 'tasks'
     ? b.tasks
     : tab === 'runs'
       ? b.runs
       : b.runs.filter((r: Run) => r.role === 'Builder' && (r.commit || r.merge || r.candidate || r.files || r.diffText || r.workingFiles?.length))
 const taskFields = (t: Task) => [text(t.title), text(t.detail), text(t.criteria), ...(remote ? [] : [t.scope])]
 // Use the same projection for search and display. Remote search must not
 // disclose the existence of text confined to a local report or path.
 if (d.action === 'list') {
  const results = []
  for (const item of rows) {
   const row = summary(tab, item)
   if (!row.id) continue
   let hit = '',
    offset = 0
   if (q) {
    if (tab === 'conversations') {
     const index = item.chat.findIndex((m: Message) => matches(text(m.text)))
     if (index >= 0) {
      hit = text(item.chat[index].text)
      offset = Math.floor(index / 8) * 8
     }
    } else {
     const fields =
      tab === 'tasks'
       ? taskFields(item)
       : [
          hash(item.merge),
          hash(item.commit),
          hash(item.candidate),
          text(item.role, 60),
          text(item.checkStatus, 40),
          text(item.reviewStatus, 40),
          ...(remote ? [] : [item.files, item.prompt, item.report, item.result, item.branch, item.target])
         ]
     hit = fields.find(s => typeof s === 'string' && matches(s)) || ''
    }
    if (!hit && ![row.id, row.title, row.status, row.meta, row.archived ? 'Archived' : '', row.bookmarked ? 'Bookmarked' : ''].some(matches)) continue
   }
   const start = Math.max(0, hit.toLowerCase().indexOf(q) - 40)
   results.push({...row, offset, snippet: hit.slice(start, start + 180)})
  }
  const pin = (r: {bookmarked?: boolean; archived?: boolean}) => (r.bookmarked || (tab === 'conversations' && !r.archived) ? 1 : 0)
  results.sort((a, b) => pin(b) - pin(a) || b.at - a.at)
  return {...page(results, d.offset), days: b.autoArchiveDays || 0}
 }
 const item = rows.find((a: Session | Task | Run) => a.id === id)
 check(item, 'History entry unavailable')
 const row = summary(tab, item)
 if (tab === 'conversations') {
  const batch = page<Message>(item.chat, d.offset, 8)
  return {detail: row, ...batch, items: batch.items.map(message)}
 }
 const session = identifier(item.sessionId)
 const conversation = sessions.find(a => a.id === session || (tab !== 'tasks' && a.chat.some((m: Message) => m.run === id)))
 const conversationId = identifier(conversation?.id)
 if (tab === 'tasks') {
  const runs = page(
   b.runs.filter((r: Run) => r.task === id),
   d.offset
  )
  const blocked = reason(item)
  return {
   detail: {
    ...row,
    title: text(item.title),
    detail: text(item.detail),
    criteria: text(item.criteria),
    scope: remote ? '' : item.scope,
    created: num(item.created),
    blocked,
    conversationId,
    parentId: identifier(taskById.get(item.parent)?.id),
    restoreParents: archivedParents(item, taskById).length,
    canDelete: !remote && row.archived && !blocked && !needed.has(id) && !b.supervised?.includes(id) && b.verification?.taskId !== id
   },
   ...runs,
   items: runs.items.map(r => summary('runs', r))
  }
 }
 return {
  detail: {
   ...row,
   taskId: identifier(taskById.get(item.task)?.id),
   conversationId,
   merge: hash(item.merge),
   commit: hash(item.commit),
   candidate: hash(item.candidate),
   checks: identifier(item.checkStatus),
   review: identifier(item.reviewStatus),
   tokens: num(item.tokens),
   ...(remote ? {} : {prompt: item.prompt, report: item.report, result: item.result, files: item.files})
  }
 }
}

export function archiveAction(db: any, b: Board, d: any, store: HistoryStore, remote = false): any {
 check(validArchive(d), 'Invalid history action')
 if (d.action === 'list' || d.action === 'detail') return readHistory(b, d, remote)
 let result: {id?: string; count?: number} = {}
 let taskId: string | undefined
 // Task actions, shared by task deletion and the default branch.
 function taskAction() {
  const {taskById, reason, needed} = taskIndex(b)
  const task = taskById.get(d.id)
  check(task, 'Unknown task')
  taskId = task.id
  if (d.action === 'duplicateTask') {
   const {title, detail, criteria, scope, priority, profile} = task
   const copy = editTask(db, b, {title, detail, criteria, scope, priority, profile})
   taskId = copy.id
   result.id = copy.id
  } else if (d.action === 'restoreTask') {
   check(task.archivedAt, 'Task already on board')
   const now = Date.now()
   for (const t of [task, ...archivedParents(task, taskById)]) {
    delete t.archivedAt
    t.restoredAt = now
   }
  } else {
   const blocked = reason(task)
   check(!blocked, blocked)
   if (d.action === 'delete') {
    check(task.archivedAt, 'Archive this task before deleting it')
    check(!needed.has(task.id) && !b.supervised?.includes(task.id) && b.verification?.taskId !== task.id, 'Remove task references first')
    b.tasks = b.tasks.filter(t => t !== task)
   } else {
    check(!task.archivedAt, 'Task already archived')
    task.archivedAt = Date.now()
    if (b.pins) b.pins = b.pins.filter(p => p.kind !== 'task' || p.id !== task.id)
   }
  }
 }
 switch (d.action) {
  case 'fresh':
  case 'continue':
   switchConversation(db, b, d.action === 'continue' ? d.id : undefined)
   break
  case 'completed':
   result.count = completed(b, Date.now(), 0)
   break
  case 'auto':
   b.autoArchiveDays = d.days
   break
  case 'delete':
   check(!remote, 'Delete saved history on the PC')
   if (d.tab === 'conversations') {
    const sessions = b.sessions || []
    check(
     sessions.some(s => s.id === d.id),
     'Only saved conversations can be deleted'
    )
    b.sessions = sessions.filter(s => s.id !== d.id)
    break
   }
   // Task deletion also requires the same idle checks as archiving.
   taskAction()
   break
  default:
   taskAction()
 }
 store.log(b, 'History', d.action, undefined, 'task', taskId)
 return result
}
