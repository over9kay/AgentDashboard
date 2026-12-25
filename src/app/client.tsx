import React, {createContext, useContext, useState, useRef, useEffect, lazy, Suspense} from 'react'
import {createPortal} from 'react-dom'
import {AlertCircle, ArrowRight, CheckCircle2, Play, Pause, Plus, ChevronRight, Save, Bell} from 'lucide-react'
import {Contest} from '../features/review/Contest'
import {Requests} from '../features/review/Requests'
import {RemoteReview} from '../features/review/RemoteReview'
import {Review, RunDetail} from '../features/review/Review'
import {PictureBadge} from '../features/review/Pictures'
import '../styles/extras.css'
import {Fold} from '../components/Fold'
import {StateBlock} from '../components/ui-kit'
import Appearance from '../features/settings/Appearance'
import {BrowserQuestion} from '../features/settings/BrowserTests'
import ActiveRuns from '../features/agents/ActiveRuns'
import {Profiles, Settings, Verification, Publishing, TeamPresets, TeamSummary, VersionCompatibility} from '../features/settings/Settings'
import {studio, hosted, watchStudio, studioAction, toggleStudio} from '../../integrations/remote/studio'
import {monitorRequest, tellStudio} from '../../integrations/remote/desktop'
import type {RemoteApproval} from '../../integrations/remote/remote-control.ts'
import {claudeLabel} from '../shared/claude-models.ts'
import {attemptEntry, contestHint, contestOf, contestText, notPicked, workerOf, type ShownContest} from '../shared/contest.ts'
import {compatibilityStatus, describeLocal, supports, type CompatibilityStatus} from '../shared/contract.ts'
import {choiceNote, modelGroups, remoteRefusal} from '../shared/model-choice.ts'
import {startProject} from '../shared/start-project.ts'
// These only read, so the project shown is still right afterwards.
const READS = ['files', 'roadmap', 'evidence', 'picture', 'pairStart', 'permitStart']
// Third-party storage can be disabled when the local app runs in Studio.
function saved(key: string, value?: string) {
 try {
  if (value !== undefined) localStorage.setItem(key, value)
  return localStorage.getItem(key)
 } catch {
  return null
 }
}
const addressed = () => new URLSearchParams(location.search).get('board')
// An address opens its project until another one is chosen. Without this, a reload would go back to it.
function leaveAddress() {
 if (!addressed()) return
 const url = new URL(location.href)
 url.searchParams.delete('board')
 window.history.replaceState(window.history.state, '', url)
}
// Chosen once, from the first answer, because only that says which projects there are.
const firstProject = (payload: {boards: Board[]; lastOpened?: string}) =>
 startProject({url: addressed(), stored: saved('board'), remembered: payload.lastOpened ?? null, boards: payload.boards.map(board => board.name)})
const post = (request: object) => fetch('/api', {method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify(request)})

const Orbit = createContext<any>(null)
export const useOrbit = () => useContext(Orbit)

// Engine payload shapes, limited to the fields this file reads. They arrive as JSON from the engine on
// This PC or from the paired relay on Remote.
type Board = {name: string}
type Task = {
 id: string
 title: string
 status: string
 profile: string
 priority: number
 scope: string
 depends: string[]
 retryAt?: number | null
 contest?: ShownContest
}
type Run = {
 id: string
 task?: string
 contest?: string
 role?: string
 profile?: string
 status: string
 live?: boolean
 approvals?: RemoteApproval[]
 approvalCount?: number
 dismissed?: boolean
 parentRun?: string
 time: number
 finished?: number | null
 warning?: string
 lastError?: string
 result?: string
}
type BoardEvent = {seq: number; time: number; title: string; msg: string; run?: string}
type FrameTask = [id: string, title: string, status: string, depends: string[]]
type MemoryEntry = {time: number; text: string}
type ModelChoice = {name: string; levels?: string[]}
type WorkerProfile = {name: string; role: string}
// Where History opens. Every request raises revision, which remounts the History view.
type HistoryTarget = {tab: string; id?: string; q?: string; revision?: number}
type MissionStore = {board: string | undefined; current: Record<string, unknown>}
type StudioView = 'settings' | 'agents' | 'memory'

// The effective team of the selected project. This PC reads the project's working copy and the
// preset library. Remote dashboards only carry the selected project's sanitized label and routing.
export type EffectiveTeam = {
 id: string
 name: string
 builtin: boolean
 model: string
 effort: string
 coordinator: {model: string; effort: string; mixed: boolean}
 profiles: any[]
 linked: boolean
 modified: boolean
 remote: boolean
}
const str = (value: unknown) => (typeof value === 'string' ? value : '')
// Raw engine entries are read leniently. Anything that is not an object is skipped.
const isRecord = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object'
// Shared with Agent profiles (TeamPresets.tsx) so the map, team summary and preset panel always agree.
// Same normalization as the engine's scopePaths(). Paths stay case sensitive, like the engine's check.
export const scopeList = (scope: any) =>
 str(scope)
  .split(/[,;\n]/)
  .map(s => s.trim().replace(/\\/g, '/').replace(/^\.\//, '').replace(/\/+$/, ''))
  .filter(Boolean)
export const scopeKey = (scope: any) =>
 Array.from(new Set(scopeList(scope)))
  .sort()
  .join('\n')
// The canonical preset comparison. Labels are ignored, and the coordinator profile mirrors the
// coordinator routing, so only the routing is compared. Raw engine data is read leniently.
export function teamSignature(t: any) {
 const c = t?.coordinator && typeof t.coordinator === 'object' ? t.coordinator : {}
 const entries: unknown[] = Array.isArray(t?.profiles) ? t.profiles : []
 const profiles = entries
  .filter(isRecord)
  .map(p => {
   const lead = p.role === 'Coordinator',
    model = lead ? '' : str(p.model),
    minutes = Number(p.minutes)
   return [
    str(p.name).trim().toLowerCase(),
    str(p.role),
    str(p.prompt).trim(),
    model,
    model ? str(p.effort) : '',
    scopeKey(p.scope),
    Number.isFinite(minutes) ? minutes : 0,
    p.enforce === true
   ]
  })
  .sort((a, b) => String(a[0]).localeCompare(String(b[0])))
 return JSON.stringify([str(t?.model), str(t?.effort), str(c.model), str(c.effort), c.mixed === true, profiles])
}
// The preset a working team came from. Older engines name it presetId instead of id.
export const teamPresetId = (team: any) => (team && typeof team === 'object' ? str(team.id) || str(team.presetId) : '')
export function effectiveTeam(db: any, b: any): EffectiveTeam | null {
 if (!db || !b) return null
 if (studio) {
  const c = db.coordinator || {}
  return {
   id: '',
   name: str(db.team).trim() || 'Custom team',
   builtin: false,
   model: str(db.model),
   effort: str(db.effort),
   coordinator: {model: str(c.model) || str(db.model), effort: str(c.effort) || str(db.effort), mixed: c.mixed === true},
   profiles: Array.isArray(db.profiles) ? db.profiles.filter(isRecord) : [],
   linked: false,
   modified: false,
   remote: true
  }
 }
 // Same working-team detection and preset lookup as Agent profiles.
 const working = b.team && typeof b.team === 'object' ? b.team : null
 // Older engines without per-project teams still expose the global team.
 const source = working || {
  model: db.model,
  effort: db.effort,
  coordinator: db.coordinator || {model: db.model, effort: db.effort, mixed: false},
  profiles: db.profiles
 }
 const c = source.coordinator && typeof source.coordinator === 'object' ? source.coordinator : {}
 const id = working ? teamPresetId(working) : ''
 const preset = id && Array.isArray(db.presets) ? db.presets.find((p: unknown) => isRecord(p) && p.id === id) : null
 return {
  id,
  name: str(preset?.name).trim() || str(working?.name).trim() || (working ? 'Custom team' : 'Global settings'),
  builtin: preset?.builtin === true || id === 'default',
  model: str(source.model),
  effort: str(source.effort),
  coordinator: {model: str(c.model) || str(source.model), effort: str(c.effort) || str(source.effort), mixed: c.mixed === true},
  profiles: Array.isArray(source.profiles) ? source.profiles.filter(isRecord) : [],
  linked: !!preset,
  modified: !!working && (!preset || teamSignature(preset) !== teamSignature(working)),
  remote: false
 }
}
// Remote dashboards label only the selected project. Expose that label where the presets view reads it.
function labelRemote(value: any) {
 if (!value || !Array.isArray(value.boards)) return value
 const label = str(value.team).trim()
 return {...value, boards: value.boards.map((board: Board | null) => (board?.name === value.board ? {...board, preset: label} : board))}
}
// The engine's capability descriptor travels as engineContract inside the payload each surface
// already receives: the owner payload on This PC and the dashboard object on Remote.
export const engineCompatibility = (payload: any): CompatibilityStatus =>
 compatibilityStatus(describeLocal(), payload && typeof payload === 'object' ? payload.engineContract : undefined)
const contractKey = (payload: any) => {
 try {
  return JSON.stringify(payload?.engineContract ?? null)
 } catch {
  return ''
 }
}
// The status depends on the descriptor alone, so it is read back from its key and a memo on the key
// recomputes it only when the descriptor changes. An empty key (a descriptor that could not be serialized) stays unreadable.
const keyedCompatibility = (key: string): CompatibilityStatus => {
 let descriptor: unknown = key
 try {
  descriptor = JSON.parse(key)
 } catch {
  /* contractKey could not serialize this descriptor. */
 }
 return compatibilityStatus(describeLocal(), descriptor)
}
// Same status on both surfaces, recomputed only when the engine's descriptor changes.
export function useCompatibility(): CompatibilityStatus {
 const {db} = useOrbit()
 const key = contractKey(db)
 return React.useMemo(() => keyedCompatibility(key), [key])
}
// Only an incompatible engine is announced outside Settings. The notice can be hidden and blocks nothing.
function CompatibilityNotice({status}: {status: CompatibilityStatus}) {
 const [hidden, hide] = useState(false)
 if (hidden) return null
 return (
  <div role="status" className="compat-notice">
   <AlertCircle aria-hidden="true" />
   <p>
    <b>Version mismatch: {status.title}.</b> {status.detail} <strong>{status.action}</strong>
   </p>
   <button type="button" onClick={() => hide(true)}>
    Hide
   </button>
  </div>
 )
}
// Deferred views keep their loader. React.lazy caches a rejected import, so Try again replaces the
// lazy component of each view whose chunk failed, and its next render imports the chunk again.
const reloads = new Set<() => void>()
function lazyView(loader: () => Promise<{default: any}>) {
 let failed = false
 const load = () =>
  loader().catch(error => {
   failed = true
   throw error
  })
 let current = lazy(load)
 reloads.add(() => {
  if (failed) {
   failed = false
   current = lazy(load)
  }
 })
 function View(props: any) {
  const Current = current
  return <Current {...props} />
 }
 return View
}
// Shows a deferred view that failed to load or render. Nothing retries until the person asks.
class ViewBoundary extends React.Component<{children: any}, {failed: boolean; error: any}> {
 state = {failed: false, error: null}
 static getDerivedStateFromError(error: any) {
  return {failed: true, error}
 }
 retry = () => {
  reloads.forEach(reload => {
   reload()
  })
  this.setState({failed: false, error: null})
 }
 render() {
  if (!this.state.failed) return this.props.children
  return <StateBlock kind="error" title="Could not load this view." error={this.state.error} action={{label: 'Try again', run: this.retry}} />
 }
}
const HistoryView = lazyView(() => import('../features/timeline/History'))
const FilesView = lazyView(() => import('../features/projects/Files'))
const Roadmap = lazyView(() => import('../features/timeline/ProjectRoadmap'))
const Scheduled = lazyView(() => import('../features/schedule/Scheduled'))
const Resources = lazyView(() => import('../features/projects/Resources'))
const Deployments = lazyView(() => import('../features/deployment/Deployments'))
const Tutorial = lazyView(() => import('../features/settings/Tutorial'))
const CloudHealth = lazyView(() => import('../features/deployment/CloudHealth'))
const Connections = lazyView(() => import('../features/settings/Connections'))
const Backups = lazyView(() => import('../features/settings/Backups').then(m => ({default: m.Backups})))
const stamp = (time: number) => new Date(time).toLocaleString()
const titleOf = (b: any, r: any) => b.tasks.find((t: Task) => t.id === r.task)?.title || workerOf(r)
export function issues(b: any) {
 return b.runs.filter((r: Run, i: number) => {
  if (r.approvals?.length || r.approvalCount) return true
  const attempt = attemptEntry(b, r)
  if (attempt !== undefined) return attempt
  if (r.dismissed || !['Needs review', 'Blocked', 'Failed', 'Interrupted', 'Awaiting approval', 'Stopped'].includes(r.status)) return false
  if (r.parentRun) return false
  if (r.task && !b.tasks.some((t: Task) => t.id === r.task && t.status !== 'Succeeded')) return false
  return !b.runs.slice(0, i).some((n: Run) => r.task === n.task && n.role === r.role)
 })
}
function RunModal({id, close}: {id: string; close: () => void}) {
 const ref = useRef<HTMLDialogElement>(null)
 useEffect(() => {
  const dialog = ref.current
  if (!dialog) return
  dialog.showModal()
  return () => dialog.close()
 }, [])
 return (
  <dialog ref={ref} id="run-detail" className={studio ? 'review-dialog rr-dialog' : 'review-dialog'} onCancel={close}>
   {studio ? <RemoteReview id={id} close={close} /> : <RunDetail id={id} close={close} />}
  </dialog>
 )
}
export function Provider({children}: {children: React.ReactNode}) {
 const [db, update] = useState<any>(),
  [view, setView] = useState('map'),
  [online, connect] = useState(false)
 const [selected, select] = useState<string | null>(null),
  [project, setProject] = useState(() => (studio && (addressed() || saved('board'))) || '')
 // True once the first answer has settled which project opens.
 const settled = useRef(false)
 const [historyTarget, setHistoryTarget] = useState<HistoryTarget>({tab: 'tasks'})
 const [fileFocus, setFileFocus] = useState('')
 const showHistory = (tab = 'tasks', id = '', q = '') => {
  setHistoryTarget(previous => ({tab, id, q, revision: (previous.revision || 0) + 1}))
  setView('history')
 }
 const [importOpen, setImportOpen] = useState(false)
 const [waiting, notice] = useState('Connecting to Nexus…')
 const relay = useRef<ReturnType<typeof watchStudio>>(null)
 const [run, openRun] = useState(''),
  // The step whose attempts are compared.
  [contest, openContest] = useState(''),
  [toast, setToast] = useState('')
 const socket = useRef<WebSocket>(null),
  pendingCalls = useRef(new Map()),
  timer = useRef<any>(null)
 // Stable, so effects that report through it run only when their own inputs change.
 const notify = React.useCallback((message: string) => {
  clearTimeout(timer.current)
  setToast(message)
  timer.current = setTimeout(() => setToast(''), 5500)
 }, [])
 useEffect(() => {
  if (!hosted || !online) return
  const seen = new Map<string, number>()
  let closed = false
  async function checkIncidents() {
   if (document.hidden) return
   try {
    const response = await monitorRequest('?summary', {cache: 'no-store', signal: AbortSignal.timeout(9000)})
    if (!response.ok || closed) return
    const {events} = await response.json()
    const notices: string[] = []
    for (const event of events) {
     const last = seen.get(event.worker) ?? Date.now() - 60000
     if (event.at > last) notices.push(event.worker + ' · ' + event.message)
     seen.set(event.worker, event.at)
    }
    if (!closed && notices.length) notify(notices.join(' · '))
   } catch {
    /* The Deployments panel reports service errors. */
   }
  }
  void checkIncidents()
  const poll = setInterval(checkIncidents, 30000)
  return () => {
   closed = true
   clearInterval(poll)
  }
 }, [online, notify])
 useEffect(() => {
  if (!studio) return
  const show = (value: any) => {
   const name = settled.current ? value.board : firstProject(value)
   settled.current = true
   // Another project was open last time. Ask for that one instead of showing this one for a moment.
   if (name !== value.board) return setProject(name)
   update(labelRemote(value))
  }
  const report = (ready: boolean) => {
   // The website answers alike for a PC that is off and for a project the PC no longer has, so ask for any project.
   if (!ready && !settled.current) setProject('')
   connect(ready)
  }
  const channel = watchStudio(project, show, report, notice)
  relay.current = channel
  return () => channel.close()
 }, [project])
 useEffect(() => {
  if (studio) return
  const source = new EventSource('/events')
  let reconnect: any,
   closed = false
  source.onmessage = e => {
   const payload = JSON.parse(e.data)
   if (!settled.current) setProject(firstProject(payload))
   settled.current = true
   update(payload)
   connect(true)
  }
  source.onerror = () => connect(false)
  function start() {
   const ws = new WebSocket((location.protocol === 'https:' ? 'wss://' : 'ws://') + location.host + '/control')
   socket.current = ws
   ws.onmessage = e => {
    const {key, error, result} = JSON.parse(e.data),
     call = pendingCalls.current.get(key)
    if (!call) return
    clearTimeout(call.timer)
    pendingCalls.current.delete(key)
    if (error) call.reject(new Error(error))
    else call.resolve(result)
   }
   ws.onclose = () => {
    for (const c of pendingCalls.current.values()) {
     clearTimeout(c.timer)
     c.reject(new Error('Connection interrupted. Check the run before retrying.'))
    }
    pendingCalls.current.clear()
    if (!closed) reconnect = setTimeout(start, 2500)
   }
  }
  start()
  return () => {
   closed = true
   clearTimeout(reconnect)
   source.close()
   socket.current?.close()
  }
 }, [])
 const b = db?.boards.find((b: Board) => b.name === (studio ? db.board : project)) || db?.boards[0]
 const boardName: string | undefined = b?.name
 const team = React.useMemo(() => effectiveTeam(db, b), [db, b])
 const contract = contractKey(db)
 const compat = React.useMemo(() => keyedCompatibility(contract), [contract])
 async function send(op: string, data: any = {}): Promise<any> {
  try {
   if (op === 'switch') {
    saved('board', data.name)
    leaveAddress()
    if (studio) connect(false)
    // Only a convenience for the next load, so a failure is not worth a message.
    else void post({op: 'opened', board: data.name}).catch(() => {})
    setHistoryTarget({tab: 'tasks'})
    setFileFocus('')
    setProject(data.name)
    select(null)
    openRun('')
    openContest('')
    setView('map')
    return {}
   }
   // Every request names the project it was prepared for, so a write never lands on another project. The answer style
   // counts for all of them.
   const request = op === 'chatStyle' ? {...data, op} : {...data, board: b.name, op}
   if (op === 'preset') {
    if (studio) throw Error('Team presets are managed in Nexus on This PC.')
    if (!['apply', 'reset', 'save', 'rename', 'delete', 'import'].includes(data.action)) throw Error('Unsupported team preset action.')
   }
   if (studio) {
    if (op === 'history') return {events: data.before ? [] : b.events}
    if (!online) throw Error('Waiting for Nexus to reconnect.')
    const result = await studioAction(request)
    if (!READS.includes(op) && !['list', 'detail', 'templates'].includes(data.action)) void relay.current?.refresh()
    return result
   }
   const ws = socket.current
   if (['stop', 'steer', 'permit'].includes(op) && ws?.readyState === WebSocket.OPEN) {
    return await new Promise((resolve, reject) => {
     const key = crypto.randomUUID()
     const timer = setTimeout(() => {
      pendingCalls.current.delete(key)
      reject(new Error('No response. Check run status.'))
     }, 65000)
     pendingCalls.current.set(key, {resolve, reject, timer})
     ws.send(JSON.stringify({key, request}))
    })
   }
   const res = await post(request)
   const answer = await res.json()
   if (!res.ok) throw Error(answer.error || 'Request failed')
   return answer
  } catch (e) {
   // Only a failed Remote answer carries an HTTP status.
   const status = e instanceof Error && 'status' in e ? e.status : 0
   const message = remoteRefusal(op, data.model, status) || (e instanceof Error ? e.message : String(e))
   // These callers show the reason next to the control that failed.
   if (['importGitHub', 'project', 'connectGitHub', 'preset', 'backup', 'picture'].includes(op)) return {error: message}
   notify(message)
   return null
  }
 }
 // Keep map state in memory only for the selected project, never in the relay or browser storage.
 const mission = React.useMemo<MissionStore>(() => ({board: boardName, current: {}}), [boardName])
 const showFile = (file: string) => {
  const path = file.replaceAll('\\', '/')
  if (/^[a-z]:/i.test(path) || path.split('/').some(part => !part || part === '..' || part === '.')) return notify('Choose a project-relative file path.')
  setFileFocus(path)
  setView('files')
 }
 function inspectRun(r: any) {
  if (issues(b).some((item: Run) => item.id === r.id)) setView('attention')
  openRun(r.id)
 }
 const decisions = b ? [!!b.budget && b.used >= b.budget, b.paused, b.cloudAlert, b.browser?.state === 'suggested'].filter(Boolean).length : 0
 const pending = b ? issues(b).length + decisions : 0
 const prev = useRef<number>(null)
 // Read by the effect below when it runs, so board updates alone do not re-run it.
 const boardShown = useRef(false)
 React.useLayoutEffect(() => {
  boardShown.current = !!b
 })
 // Keyed on the project name, not the board object, which changes with every update.
 useEffect(() => {
  if (!boardShown.current) return
  if (
   !studio &&
   pending &&
   prev.current != null &&
   pending > prev.current &&
   document.hidden &&
   saved('alerts') === 'yes' &&
   window.Notification?.permission === 'granted'
  ) {
   new Notification('Nexus · ' + boardName, {body: pending + ' items need your attention', tag: 'orbit-' + boardName})
  }
  prev.current = pending
  document.title = (pending ? '(' + pending + ') ' : '') + boardName + ' · Nexus'
 }, [pending, boardName])
 if (studio && (!b || !online))
  return (
   <div className="studio-wait stack">
    <button className="brand row" aria-label="Open Studio navigation" onClick={toggleStudio}>
     Nexus
    </button>
    <p role="status">{waiting}</p>
    {waiting.startsWith('PC offline') && (
     <div className="stack">
      <a className="green" href="orbit-desktop://start" onClick={() => tellStudio('orbit:start')}>
       Start Nexus on this PC
      </a>
      <small>On the paired Windows PC you can also run Start Dashboard.cmd in the AgentDashboard folder. Cloud monitoring stays online.</small>
     </div>
    )}
    <button onClick={() => relay.current?.refresh()}>Reconnect</button>
    <ViewBoundary>
     <Suspense fallback={<small role="status">Loading cloud monitoring…</small>}>
      <CloudHealth standalone />
     </Suspense>
    </ViewBoundary>
   </div>
  )
 if (!b || !team) return <div style={{margin: 60, color: '#9fe9d9'}}>Connecting to Nexus…</div>
 // The website may read and decide only after the owner opened reviews on This PC.
 const reviewing = supports(compat, 'remoteReview') && db.remoteControl?.review === true && b.runs.some((r: Run) => r.id === run)
 const RunDialog = studio && !reviewing ? StudioRun : RunModal
 return (
  <Orbit.Provider
   value={{
    db,
    b,
    team,
    send,
    view,
    setView,
    selected,
    select,
    online,
    notify,
    openRun,
    openContest,
    pending,
    importOpen,
    setImportOpen,
    historyTarget,
    setHistoryTarget,
    showHistory,
    fileFocus,
    setFileFocus,
    showFile,
    inspectRun,
    mission
   }}>
   {children}
   {compat.level === 'incompatible' && <CompatibilityNotice key={compat.title + '·' + compat.engineVersion} status={compat} />}
   {run && <RunDialog key={run} id={run} close={() => openRun('')} />}
   {/* Behind an open run: messages appear in the first open dialog. */}
   {contest && <Contest key={contest} id={contest} close={() => openContest('')} />}
   {toast &&
    createPortal(
     <button role="alert" className="toast2" onClick={() => setToast('')}>
      {toast}
     </button>,
     document.querySelector('dialog[open]') || document.body
    )}
  </Orbit.Provider>
 )
}
function StudioRun({id, close}: {id: string; close: () => void}) {
 const {db, b, send} = useOrbit()
 const ref = useRef<HTMLDialogElement>(null)
 const r = b.runs.find((a: Run) => a.id === id)
 const opensReviews = supports(useCompatibility(), 'remoteReview') && !db.remoteControl?.review
 useEffect(() => {
  const dialog = ref.current
  if (!dialog) return
  dialog.showModal()
  return () => dialog.close()
 }, [])
 return (
  <dialog ref={ref} id="run-detail" className="orbit-modal" onCancel={close}>
   <div className="row spread modal-bar">
    <h2>
     {r ? workerOf(r) : 'Run'} · {r?.status || 'Archived'}
    </h2>
    <button onClick={close}>Close</button>
   </div>
   <div className="stack">
    {r && (
     <>
      <h3>{titleOf(b, r)}</h3>
      <p>
       {r.model ? modelName(r.model) + ' · ' + effortName(r.model, r.effort) + ' · ' : ''}
       {r.phase}
      </p>
     </>
    )}
    {r?.merge && (
     <p>
      Merge {r.merge} · Checks {r.checkStatus} · Review {r.reviewStatus}
     </p>
    )}
    {r?.live && (
     <button
      className="danger"
      onClick={() => {
       if (confirm('Stop this run?')) send('stop', {id})
      }}>
      Stop agent
     </button>
    )}
    {b.events
     .filter((e: BoardEvent) => e.run === id)
     .slice(0, 20)
     .map((e: BoardEvent) => (
      <p key={e.seq}>
       {stamp(e.time)} · {e.title} · {e.msg}
      </p>
     ))}
    <small>
     Full logs, changes and approval controls are available on the PC.
     {opensReviews && ' To read and decide here, switch on “Review and approve changes from the website” there, in Settings, Connections.'}
    </small>
   </div>
  </dialog>
 )
}
export const claude = (model: string) => typeof model === 'string' && model.startsWith('claude-')
const effortLabels: Record<string, string> = {low: 'Low', medium: 'Medium', high: 'High', xhigh: 'Extra high', max: 'Max', ultra: 'Ultra'}
export const effortName = (model: string, level: string) =>
 !level ? '—' : level === 'low' && !claude(model) ? 'Lite' : effortLabels[level] || level.charAt(0).toUpperCase() + level.slice(1)
export const modelName = (model: string) => claudeLabel(model) || model
export const disclosure = 'Claude sends prompts and project data, which may include source code, to Anthropic.'
// The options of every model select. Claude families and exact versions sit under their own group labels.
export function ModelOptions({models}: {models: unknown}) {
 return (
  <>
   {modelGroups(models).map(({key, label, items}) => {
    const options = items.map(({name}) => (
     <option key={name} value={name}>
      {modelName(name)}
     </option>
    ))
    return label ? (
     <optgroup key={key} label={label}>
      {options}
     </optgroup>
    ) : (
     <React.Fragment key={key}>{options}</React.Fragment>
    )
   })}
  </>
 )
}

export function confirmWorker(previous: string, next: string, project = 'this project') {
 return (
  !claude(next) ||
  claude(previous) ||
  confirm(disclosure + '\n\nUse ' + modelName(next) + ' for this worker setting in ' + project + '? Other projects keep their own teams.')
 )
}

export function useWorkerModel(profile?: any) {
 const {db, b, team, online, send, notify} = useOrbit()
 const [pending, setPending] = useState<{model: string; effort: string} | null>(null)
 const current = profile || team
 const model = pending?.model ?? current.model ?? ''
 const effort = pending?.effort ?? current.effort ?? ''
 const models = (db.models || []).filter((m: ModelChoice) => m.levels?.length)
 const levels = models.find((m: ModelChoice) => m.name === model)?.levels || []
 const confirmed = pending && pending.model === (current.model || '') && pending.effort === (current.effort || '')
 // A pending choice belongs to the project and team it was made for, so a switch drops it.
 const owner = useRef<{board: string; team: string}>({board: b.name, team: team.id})
 useEffect(() => {
  if (owner.current.board === b.name && owner.current.team === team.id) return
  owner.current = {board: b.name, team: team.id}
  setPending(null)
 }, [b.name, team.id])
 useEffect(() => {
  if (!pending) return
  if (confirmed) {
   setPending(null)
   return
  }
  const timer = setTimeout(() => {
   setPending(null)
   notify('Could not confirm the worker model. Check the current setting.')
  }, 20000)
  return () => clearTimeout(timer)
 }, [pending, confirmed, notify])
 async function change(name: string, level = effort) {
  const choices = models.find((m: ModelChoice) => m.name === name)?.levels
  if (pending || (!name && !profile) || (name && !choices)) return
  if (!confirmWorker(model || team.model, name || team.model, b.name)) return
  const next = {model: name, effort: name ? (choices.includes(level) ? level : choices[0]) : ''}
  setPending(next)
  const result = studio ? await send('workerModel', {profile: profile?.name || '', ...next}) : await send('settings', next)
  if (!result) setPending(value => (value === next ? null : value))
 }
 return {models, model, effort, levels, change, disabled: !!pending || !online || !models.length || (studio && b.canRun === false)}
}

function StudioWorker({profile}: {profile: WorkerProfile}) {
 const {b, team} = useOrbit()
 const {models, model, effort, levels, change, disabled} = useWorkerModel(profile)
 const note = choiceNote(model, b.runs)
 return (
  <div className="panel stack">
   <b>
    {profile.name} · {profile.role}
   </b>
   <div className="pair">
    <label>
     Model
     <select aria-label={profile.name + ' model'} disabled={disabled} value={model} onChange={e => change(e.target.value)}>
      <option value="">
       Team default ({modelName(team.model)}
       {team.coordinator.mixed ? ' or Mixed' : ''})
      </option>
      {model && !levels.length && (
       <option value={model} disabled>
        {modelName(model)} · unavailable
       </option>
      )}
      <ModelOptions models={models} />
     </select>
    </label>
    <label>
     Effort
     <select
      aria-label={profile.name + ' effort'}
      disabled={disabled || !levels.length}
      value={model ? effort : ''}
      onChange={e => change(model, e.target.value)}>
      {model ? (
       levels.map((l: string) => (
        <option key={l} value={l}>
         {effortName(model, l)}
        </option>
       ))
      ) : (
       <option value="">{effortName(team.model, team.effort)}</option>
      )}
     </select>
    </label>
   </div>
   {note && <small>{note}</small>}
  </div>
 )
}

export const planningHelp =
 'Nexus checks committed files without running project code. If no suite fits, your coordinator can use a model turn to plan tests. You decide when to run them.'
export function verificationHint(b: any) {
 const status = b.verification?.status
 if (status === 'scanning') return 'Looking for tests in tracked files…'
 if (status === 'checking') return 'Running the selected tests in the sandbox…'
 if (status === 'stale') return 'Project files changed. Detect tests again in Settings.'
 if (status === 'failed') return 'Review the failed check in Settings before running agents.'
 if (status === 'none') return 'Open Settings to ask the coordinator or choose a test runner.'
 return 'You can add tasks now. Set up verified merges in Settings to run agents.'
}
export function AddProjectButton() {
 const {setImportOpen} = useOrbit()
 return (
  <button type="button" className="import-button" onClick={() => setImportOpen(true)}>
   <Plus />
   Add project
  </button>
 )
}

function StudioInfo({view}: {view: StudioView}) {
 const {b, team} = useOrbit()
 const captions = {
  settings: ['Settings', 'Choose tests for this project and review its merge policy.'],
  agents: [
   'Agent profiles',
   'Worker models belong to the working team of ' + b.name + '. Change the coordinator on the mission map. Presets and prompts stay on This PC.'
  ],
  memory: ['Shared memory', 'Project notes and saved versions stay on the PC.']
 }
 const [heading, caption] = captions[view]
 const workers: WorkerProfile[] = team.profiles.filter((a: WorkerProfile) => a.role !== 'Coordinator')
 return (
  <>
   <Heading caption={caption}>{heading}</Heading>
   {view === 'settings' && (
    <>
     <Verification />
     <Publishing key={b.name} />
     <TeamSummary />
     <VersionCompatibility />
     <div className="panel stack">
      <b>
       {b.name} · {b.mode} merge
      </b>
      <p>
       {modelName(team.model)} · {effortName(team.model, team.effort)} · {b.slots} project slots
      </p>
      {b.localSync && (
       <p>
        Git {b.localSync.state} · {b.localSync.message}
       </p>
      )}
      <AddProjectButton />
     </div>
    </>
   )}
   {view === 'agents' && (
    <div className="stack">
     <TeamPresets />
     <Fold pref="profiles.roles" title="Role settings" count={workers.length} hint="Model and effort of each role">
      {workers.map(a => (
       <StudioWorker key={a.name} profile={a} />
      ))}
     </Fold>
    </div>
   )}
  </>
 )
}
export function Extras() {
 const {view, historyTarget} = useOrbit()
 if (studio && ['settings', 'memory', 'agents'].includes(view))
  return (
   <div className="views">
    <StudioInfo view={view} />
   </div>
  )
 const Contents = (
  {
   tasks: Tasks,
   agents: Profiles,
   active: ActiveRuns,
   attention: Attention,
   review: Review,
   merged: Review,
   timeline: RoadmapView,
   scheduled: Scheduled,
   execution: Execution,
   history: HistoryView,
   files: FilesView,
   resources: Resources,
   memory: Memory,
   settings: Settings,
   deployments: Deployments,
   backups: Backups,
   connections: Connections,
   appearance: Appearance,
   help: Tutorial
  } as any
 )[view]
 return (
  <div key={view === 'history' ? historyTarget.revision || 0 : view} className="views">
   <ViewBoundary>
    <Suspense fallback={<StateBlock kind="loading" title="Loading view…" />}>
     <Contents />
    </Suspense>
   </ViewBoundary>
  </div>
 )
}
export function Heading({children, caption}: {children: any; caption: string}) {
 const {b} = useOrbit()
 return (
  <div className="heading">
   <span className="eyebrow">{b.name} / Nexus 3.9</span>
   <h1>{children}</h1>
   <p>{caption}</p>
  </div>
 )
}
const hue = (status: string) =>
 status === 'Succeeded' ? 'green' : status === 'Planned' ? 'blue' : status === 'Running' || status === 'Retrying' ? 'gold' : 'red'
function Tasks() {
 const {b, setView, select, inspectRun, openContest, send, showHistory, notify, mission} = useOrbit()
 const [search, query] = useState(mission.current.boardQuery || '')
 useEffect(() => {
  mission.current.boardQuery = search
 }, [search, mission])
 const lanes = [['Planned'], ['Running', 'Retrying'], ['Awaiting approval', 'Needs review', 'Blocked', 'Stopped', 'Interrupted', 'Failed'], ['Succeeded']]
 return (
  <>
   <Heading caption="Choose a step to edit its prerequisites, assign workers or inspect a run. Drag planned tasks to reorder equal priorities.">
    Task board
   </Heading>
   <div className="row tools">
    <input placeholder="Filter by title or agent" value={search} onChange={e => query(e.target.value)} />
    <button onClick={() => showHistory('tasks')}>History ({b.archiveCount || 0} archived)</button>
    <button
     disabled={!b.tasks.some((t: Task) => t.status === 'Succeeded')}
     onClick={async () => {
      if (!confirm('Archive completed tasks? You can restore them in History.')) return
      const result = await send('archive', {action: 'completed'})
      if (result) notify('Archived ' + result.count + ' completed tasks')
     }}>
     Archive completed
    </button>
   </div>
   <div className="kanban">
    {lanes.map((states, i) => {
     const tasks = b.tasks.filter((t: Task) => states.includes(t.status) && (t.title + ' ' + t.profile).toLowerCase().includes(search.toLowerCase()))
     return (
      <div className="lane" key={states.join()}>
       <h3 className="row spread">
        {['Planned', 'In progress', 'Needs attention', 'Completed'][i]} <span>{tasks.length}</span>
       </h3>
       {tasks.map((t: Task) => {
        const run = b.runs.find((a: Run) => a.task === t.id && !notPicked(a))
        const blockers = b.tasks.filter((x: Task) => t.depends.includes(x.id) && x.status !== 'Succeeded')
        return (
         <div
          key={t.id}
          className="panel stack"
          draggable={!studio && i === 0}
          onDragStart={e => e.dataTransfer.setData('task', t.id)}
          onDragOver={e => e.preventDefault()}
          onDrop={e => {
           const id = e.dataTransfer.getData('task')
           if (id && i === 0) send('move', {id, target: t.id})
          }}>
          <small className={hue(t.status)}>
           {t.status} · P{t.priority}
          </small>
          <button
           className="card-title"
           onClick={() => {
            select(t.id)
            setView('chat')
           }}>
           {t.title}
          </button>
          {contestText(t) && <p>{contestText(t)}</p>}
          {blockers.length > 0 && <p>Waiting for {blockers.map((x: Task) => x.title).join(', ')}</p>}
          {t.status === 'Retrying' && <small>Next attempt {stamp(Number(t.retryAt))}</small>}
          {t.scope && <code>{t.scope}</code>}
          <div className="row spread">
           <span className="muted">{t.profile}</span>
           {t.contest?.attempts ? (
            <button onClick={() => openContest(t.id)}>
             Compare attempts <ChevronRight />
            </button>
           ) : (
            <span className="row">
             <PictureBadge task={t.id} />
             {run && (
              <button onClick={() => inspectRun(run)}>
               Run <ChevronRight />
              </button>
             )}
            </span>
           )}
          </div>
         </div>
        )
       })}
       {!tasks.length && <p className="empty">No tasks</p>}
      </div>
     )
    })}
   </div>
  </>
 )
}
function Attention() {
 const {b, openRun, openContest, setView, send, notify} = useOrbit()
 const list = issues(b)
 const [alerts, toggle] = useState(saved('alerts') === 'yes')
 return (
  <>
   <Heading caption="Review blocked work, permissions and changes ready for approval.">Attention center</Heading>
   {!studio && (
    <button
     onClick={async () => {
      if (!alerts && (!window.Notification || (await Notification.requestPermission()) !== 'granted'))
       return notify('Desktop notifications unavailable. Check browser permissions.')
      saved('alerts', alerts ? 'no' : 'yes')
      toggle(!alerts)
     }}>
     <Bell />
     {alerts ? 'Disable' : 'Enable'} background alerts
    </button>
   )}
   <div className="stack alert-list">
    {b.cloudAlert && (
     <button className="gold" style={{whiteSpace: 'normal'}} onClick={() => setView('deployments')}>
      Deployment · {b.cloudAlert} <ChevronRight />
     </button>
    )}
    {b.budget > 0 && b.used >= b.budget && (
     <button onClick={() => setView('resources')}>
      Token budget reached. Review usage <ChevronRight />
     </button>
    )}
    {b.paused && (
     <button disabled={studio && b.canRun === false} onClick={() => send('resumeQueue')}>
      Queue paused · Resume {b.auto.length} waiting tasks
     </button>
    )}
    <BrowserQuestion />
    {list.map((r: Run) => {
     // A finished attempt stands for its step with all its attempts.
     const step = r.live ? undefined : contestOf<Task>(b.tasks, r)
     return (
      <div key={r.id} className="panel stack">
       <div className="row spread">
        <h2>{titleOf(b, r)}</h2>
        <span className="gold">{r.approvals?.length || r.approvalCount ? 'Permission requested' : step ? contestText(step) : r.status}</span>
       </div>
       <p>
        {step ? step.profile : workerOf(r)} · {stamp(r.finished || r.time)}
       </p>
       {studio && (r.approvalCount ?? 0) > 0 && <Requests run={r} />}
       {!studio &&
        r.approvals?.map(req => (
         <div key={req.id} className="stack">
          <pre>{req.text}</pre>
          <div className="row">
           <button onClick={() => send('permit', {id: r.id, key: req.id, allow: false})}>Deny</button>
           <button
            className="danger"
            onClick={() =>
             confirm('Allow this one sandbox exception? Review the exact command and scope first.') && send('permit', {id: r.id, key: req.id, allow: true})
            }>
            Allow once
           </button>
          </div>
         </div>
        ))}
       <p>{step ? step.contest?.recommendation?.reasons || contestHint(step) : r.warning || r.lastError || r.result?.slice(-250)}</p>
       <div className="row">
        <button className={studio && r.approvalCount ? undefined : 'primary'} onClick={() => (step ? openContest(step.id) : openRun(r.id))}>
         {step ? 'Compare attempts' : 'Inspect run'} <ArrowRight />
        </button>
        {!studio && !r.live && (step ?? r).status !== 'Awaiting approval' && <button onClick={() => send('dismiss', {id: r.id})}>Dismiss</button>}
       </div>
      </div>
     )
    })}
    {!list.length && (
     <div className="panel row">
      <CheckCircle2 className="green" />
      No outstanding run decisions.
     </div>
    )}
   </div>
  </>
 )
}
function RoadmapView() {
 return (
  <>
   <Heading caption="Explore changes, milestones and upcoming work. Select a point to see its details.">Project roadmap</Heading>
   <Roadmap />
  </>
 )
}
// Each project gets its own timeline, so switching projects always starts from that project's newest page.
function Execution() {
 const {b} = useOrbit()
 return <ExecutionTimeline key={b.name} />
}
function ExecutionTimeline() {
 const {b, send, openRun} = useOrbit()
 const [events, setEvents] = useState<any[]>([]),
  [query, filter] = useState(''),
  [idx, jump] = useState(-1),
  [playing, play] = useState(false)
 const frames = events.filter(e => e.frame).reverse(),
  frame = frames[idx]
 async function load(before?: number, current = () => true) {
  const res = await send('history', {before})
  if (res && current()) {
   setEvents(old => (before ? [...old, ...res.events] : res.events))
   jump(-1)
   play(false)
  }
 }
 // Effects read the newest loader and checkpoint count, so neither change re-runs them.
 const latest = useRef({load, last: frames.length - 1})
 React.useLayoutEffect(() => {
  latest.current = {load, last: frames.length - 1}
 })
 // The newest page loads when the timeline mounts. A page that arrives after it closed is dropped.
 useEffect(() => {
  let active = true
  void latest.current.load(undefined, () => active)
  return () => {
   active = false
  }
 }, [])
 useEffect(() => {
  if (!playing) return
  if (idx >= latest.current.last) {
   play(false)
   return
  }
  const tick = setTimeout(() => jump(i => i + 1), 1100)
  return () => clearTimeout(tick)
 }, [idx, playing])
 const items = idx < 0 ? [...b.events.filter((e: BoardEvent) => e.seq > (events[0]?.seq || 0)), ...events] : events.filter(e => e.seq <= frame?.seq)
 return (
  <>
   <Heading caption="Replay task checkpoints or follow the live event stream.">Execution timeline</Heading>
   <div className="panel stack">
    <div className="row tools">
     <button
      disabled={!frames.length}
      onClick={() => {
       if (idx === frames.length - 1) jump(-1)
       play(!playing)
      }}>
      {playing ? <Pause /> : <Play />}Replay
     </button>
     <input
      aria-label="Select checkpoint"
      type="range"
      min="0"
      max={Math.max(0, frames.length - 1)}
      disabled={!frames.length}
      value={idx < 0 ? Math.max(0, frames.length - 1) : idx}
      onChange={e => {
       play(false)
       jump(Number(e.target.value))
      }}
     />
     <button onClick={() => load()} className={idx < 0 ? 'green' : ''}>
      Live
     </button>
    </div>
    {frame && (
     <>
      <small>
       {stamp(frame.time)} · {frame.msg.slice(0, 120)}
      </small>
      <div className="row tools">
       {frame.frame.map(([id, title, status]: FrameTask) => (
        <span key={id} className={'chip ' + hue(status)}>
         {title} / {status}
        </span>
       ))}
      </div>
     </>
    )}
   </div>
   <div className="row tools">
    <input placeholder="Filter events" value={query} onChange={e => filter(e.target.value)} />
    <button disabled={studio || !events.length} onClick={() => load(events.at(-1)?.seq)}>
     Load older
    </button>
   </div>
   {items
    .filter(e => (e.title + ' ' + e.msg).toLowerCase().includes(query.toLowerCase()))
    .map(e => (
     <details key={e.seq} className="trace-line">
      <summary>
       <time>{stamp(e.time)}</time> <b>{e.title}</b> {e.msg.slice(0, 170)}
      </summary>
      <pre>{e.msg}</pre>
      {e.run && <button onClick={() => openRun(e.run)}>Open run</button>}
     </details>
    ))}
   {!items.length && <p>No events yet.</p>}
  </>
 )
}
function Memory() {
 const {b, send, notify} = useOrbit()
 const [text, change] = useState(b.memory)
 return (
  <>
   <Heading caption="Every new assignment receives these project notes. Record architecture, conventions, decisions and open issues. Keep credentials out.">
    Shared memory
   </Heading>
   <div className="panel stack">
    <textarea rows={15} maxLength={40000} placeholder="Project knowledge…" value={text} onChange={e => change(e.target.value)} />
    <div className="row spread">
     <small>{text.length.toLocaleString()} / 40,000</small>
     <button
      className="primary"
      disabled={text === b.memory}
      onClick={async () => {
       if (await send('memory', {text})) notify('Project memory saved')
      }}>
      <Save />
      Save notes
     </button>
    </div>
   </div>
   <h2 className="section-title">Previous versions</h2>
   {b.memoryLog.map((x: MemoryEntry) => (
    <details className="trace-line" key={x.time}>
     <summary>
      {stamp(x.time)} · {x.text.length} characters
     </summary>
     <pre>{x.text}</pre>
     <button onClick={() => change(x.text)}>Restore to editor</button>
    </details>
   ))}
   {!b.memoryLog.length && <p>No earlier versions.</p>}
  </>
 )
}
