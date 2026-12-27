import {Component, Suspense, lazy, useEffect, useLayoutEffect, useMemo, useRef, useState, type ComponentType, type ReactNode, type FormEvent} from 'react'
import {createRoot} from 'react-dom/client'
import {MotionConfig, motion} from 'motion/react'
import {
 ArrowDown,
 ArrowLeft,
 ArrowUp,
 Bot,
 BrainCircuit,
 ChevronDown,
 ChevronRight,
 CircleCheck,
 CirclePlus,
 CircuitBoard,
 Columns3,
 FileText,
 FolderGit2,
 Layers,
 ListOrdered,
 Pause,
 PencilLine,
 Play,
 Plus,
 Rocket,
 ShieldCheck,
 Square,
 Trash2,
 X,
 Archive,
 Pin
} from 'lucide-react'
import {
 Extras,
 Provider,
 useOrbit,
 useCompatibility,
 claude,
 disclosure,
 modelName,
 effortName,
 useWorkerModel,
 planningHelp,
 verificationHint,
 ModelOptions
} from './client'
import {contestChange, contestText, notPicked, parseRoutes, startNote, usageText, workerOf} from '../shared/contest.ts'
import {supports} from '../shared/contract.ts'
import type {Route} from '../shared/effort-route.ts'
import {choiceNote} from '../shared/model-choice.ts'
import {studio, hosted, toggleStudio} from '../../integrations/remote/studio'
import {desktop, startDesktop, tellStudio} from '../../integrations/remote/desktop'
import MonitorStrip from '../components/MonitorStrip'
import {ProjectChoices, LocalProjectForm, type ProjectChoice} from '../features/projects/AddProject'
import MissionMap, {tone} from '../features/mission-map/Map'
import {SeveralModels} from '../features/mission-map/SeveralModels'
import '@xyflow/react/dist/style.css'
// Design tokens (spacing, density, focus) load once here, before the app styles that use them.
import '../styles/design-system.css'
import '../styles/ui.css'
import {BoardBar, Rail, SectionTabs, ViewSwitcher} from './Navigation'
import {headerSwitcher, sectionFor} from './sections'
import {useAppearance} from '../features/settings/Appearance'
import '../styles/workspace.css'
import MissionChat from '../features/chat/MissionChat'
import {BackupWarning} from '../features/settings/BackupWarning'
import ActivityDrawer from '../features/mission-map/ActivityDrawer'
import {boardProfiles, buildAgentRows, quickAction} from '../features/mission-map/activity-drawer.ts'
import PlanningStatus from '../features/mission-map/PlanningStatus'
import DeliveryStatus from '../features/mission-map/DeliveryStatus'
import {ConfirmDialog, StateBlock, Tooltip} from '../components/ui-kit'
import LazyShell from '../features/lazy/LazyShell'
import {readPref, writePref} from '../shared/ui-prefs'
const nodeKinds: Record<string, string> = {
 task: 'Task',
 note: 'Note',
 group: 'Group',
 decision: 'Decision',
 verification: 'Verification',
 milestone: 'Milestone'
}
// Fields this shell reads from the board snapshot. useOrbit() delivers the snapshot untyped, so
// these describe the engine's task, run, pin and import records without validating them.
type TaskNode = {id: string; kind?: string; status?: string}
type RunInfo = {
 id: string
 task?: string
 role?: string
 main?: boolean
 contest?: string
 profile?: string
 live?: boolean
 merge?: unknown
 commit?: unknown
 files?: unknown
 workingFiles?: string[]
}
type BoardPin = {kind: string; id: string}
type ImportJob = {id: string; name: string; status: string; error?: string}
const executable = (t: TaskNode) => !t.kind || t.kind === 'task'
const passive = (t: TaskNode) => t.kind === 'group' || t.kind === 'note'
function action(name: string, info: any = {}) {
 window.dispatchEvent(new CustomEvent('orbit-action', {detail: {action: name, ...info}}))
}

// Views outside the default Map, Task Board and Chat path load on first use, in
// their own chunk. Retry creates a fresh lazy component, because React keeps a
// failed import's error for the lifetime of the lazy component.
function lazyView<P>(load: () => Promise<{default: ComponentType<P>}>) {
 let current = lazy(load)
 return {
  get: () => current,
  retry: () => {
   current = lazy(load)
  }
 }
}
// view() is called on every render, so after Retry it picks up the fresh lazy component.
type BoundaryProps = {name: string; retry: () => void; view: () => ReactNode}
class ViewBoundary extends Component<BoundaryProps, {failed: boolean; error: unknown; attempt: number}> {
 state = {failed: false, error: null as unknown, attempt: 0}
 static getDerivedStateFromError(error: unknown) {
  return {failed: true, error}
 }
 render() {
  const {failed, error, attempt} = this.state
  if (failed)
   return (
    <StateBlock
     kind="error"
     title={'Couldn’t load ' + this.props.name}
     detail="Check the connection to Nexus, then try again."
     error={error || 'Unknown error'}
     action={{
      label: 'Retry',
      run: () => {
       this.props.retry()
       this.setState({failed: false, error: null, attempt: attempt + 1})
      }
     }}
    />
   )
  return (
   <Suspense key={attempt} fallback={<StateBlock kind="loading" title={'Loading ' + this.props.name + '…'} />}>
    {this.props.view()}
   </Suspense>
  )
 }
}
const tools = lazyView(() => import('../features/settings/Tools'))
function LazyTools(props: {dialog: any; act: any; close: () => void}) {
 return (
  <ViewBoundary
   name="tools"
   retry={tools.retry}
   view={() => {
    const View = tools.get()
    return <View {...props} />
   }}
  />
 )
}

// In-app confirmations. ask() resolves true only when the person presses the confirm button;
// Escape, Cancel, a newer request or an unmounted host all resolve false.
type Ask = {title: string; body: ReactNode; confirmLabel: string; danger?: boolean}
type Pending = Ask & {id: number; resolve: (ok: boolean) => void}
let present: ((request: Pending) => void) | null = null
let asked = 0
function ask(options: Ask): Promise<boolean> {
 return new Promise(resolve => {
  if (present) present({...options, id: ++asked, resolve})
  else resolve(false)
 })
}
function ConfirmHost() {
 const [request, setRequest] = useState<Pending | null>(null)
 const current = useRef<Pending | null>(null)
 useEffect(() => {
  present = next => {
   current.current?.resolve(false)
   current.current = next
   setRequest(next)
  }
  return () => {
   present = null
   current.current?.resolve(false)
   current.current = null
  }
 }, [])
 function finish(ok: boolean) {
  const done = current.current
  if (!done) return
  current.current = null
  setRequest(null)
  done.resolve(ok)
 }
 return (
  <ConfirmDialog
   key={request?.id || 0}
   open={!!request}
   title={request?.title || ''}
   body={request?.body}
   confirmLabel={request?.confirmLabel || 'Confirm'}
   danger={request?.danger}
   onConfirm={() => finish(true)}
   onCancel={() => finish(false)}
  />
 )
}

const labels: Partial<Record<string, string>> = {direct: 'Automatic merge', manual: 'Approval required', verified: 'Verified merge'}
function policy(b: any) {
 return b.mode === 'manual'
  ? 'Builder changes require your approval before merging.'
  : b.mode === 'verified'
    ? 'Successful builder changes merge automatically after checks and review.'
    : 'Successful builder changes merge automatically into ' + b.name + ' after Git checks.'
}
// Worker profiles of the selected project's effective team.
const workerProfiles = (team: any) => team.profiles.filter((p: any) => p.role !== 'Coordinator')

// The model one worker uses for a task, and where that choice comes from.
function workerRoute(team: any, task: any, profile: any): {route: Route; source: string} {
 const pinned = !!profile?.model
 const chosen = !pinned && !!task?.model && task.profile === profile?.name
 const {model, effort} = pinned ? profile : chosen ? task : team
 const source = pinned ? 'profile override' : chosen ? 'chosen for this task' : team.coordinator?.mixed ? 'team default · Mixed may choose' : 'team default'
 return {route: {model, effort}, source}
}
const routeLabel = ({model, effort}: Route) => modelName(model) + ' · ' + effortName(model, effort)
function workerLabel(team: any, task: any, profile: any) {
 // A finished task tells which model it was assigned to, not what was tried on the way.
 const several: Route[] | undefined = profile?.role === 'Builder' && task?.status !== 'Succeeded' ? task?.contest?.models : undefined
 if (several) return several.map(routeLabel).join(', ') + '. ' + usageText(several.length)
 const {route, source} = workerRoute(team, task, profile)
 return routeLabel(route) + ' · ' + source
}

type Routing = {model: string; effort: string; mixed: boolean}
const routingHelp =
 'For each new task, the coordinator can choose the team’s default worker model, Astra, Claude Sonnet, Claude Opus or Claude Fable. A model pinned in the worker profile takes priority. Turning Mixed off keeps choices already saved on planned tasks. Exact Claude versions are offered only when this team already uses them.'

function CoordinatorSettings({locked, onPending, expanded = false}: {locked: boolean; onPending: (saving: boolean) => void; expanded?: boolean}) {
 const prefix = expanded ? 'map-coordinator-' : 'coordinator-'
 const {db, b, team, online, send} = useOrbit()
 const request = useRef(0)
 const [pending, setPending] = useState<Routing | null>(null)
 const [error, setError] = useState('')
 const saved: Routing = team.coordinator
 const {model, effort, mixed} = pending || saved
 const models: {name: string; levels: string[]}[] = (db.models || []).filter((m: {levels?: string[]}) => m.levels?.length)
 const levels = models.find(m => m.name === model)?.levels || []
 const disabled = locked || !online || !!pending || !models.length
 const confirmed = pending && saved.model === pending.model && saved.effort === pending.effort && !!saved.mixed === pending.mixed
 // Applying a preset or switching projects replaces the team, so an unconfirmed choice is dropped.
 // Each reset remembers its project and team, so a new onPending callback alone resets nothing.
 const resetFor = useRef<{board: string; team: string} | null>(null)
 useEffect(() => {
  const last = resetFor.current
  if (last && last.board === b.name && last.team === team.id) return
  resetFor.current = {board: b.name, team: team.id}
  request.current++
  setPending(null)
  setError('')
  onPending(false)
 }, [b.name, team.id, onPending])
 useEffect(() => {
  if (!pending) return
  if (confirmed) {
   request.current++
   setPending(null)
   onPending(false)
   return
  }
  const timer = setTimeout(() => {
   request.current++
   setError('Save unconfirmed. Check the current settings before sending.')
   setPending(null)
   onPending(false)
  }, 20000)
  return () => clearTimeout(timer)
 }, [pending, confirmed, onPending])
 async function save(next: Routing) {
  const enableMixed = next.mixed && !mixed
  if (
   (enableMixed || (claude(next.model) && !claude(model))) &&
   !(await ask({
    title: enableMixed ? 'Turn on Mixed worker models?' : 'Use ' + modelName(next.model) + ' for the coordinator?',
    body:
     (enableMixed ? routingHelp + '\n\n' : '') +
     disclosure +
     '\n\nApply this setting to the working team of ' +
     b.name +
     '? Other projects keep their own teams.',
    confirmLabel: 'Apply setting'
   }))
  )
   return
  setError('')
  setPending(next)
  onPending(true)
  const ticket = ++request.current
  const result = await send('coordinator', next)
  if (!result && ticket === request.current) {
   setError('Could not save coordinator settings for ' + b.name + '. Check the notification, then try again.')
   setPending(null)
   onPending(false)
  }
 }
 return (
  <div className="coord-settings" role="group" aria-label={'Coordinator settings for ' + b.name} aria-busy={!!pending}>
   <div className="row">
    {expanded && <label htmlFor={prefix + 'model'}>AI model</label>}
    <select
     className="space"
     id={prefix + 'model'}
     aria-label="Coordinator model"
     title={'Coordinator model for ' + b.name}
     disabled={disabled}
     value={model}
     onChange={e => {
      const name = e.target.value
      const choices = models.find(m => m.name === name)?.levels
      if (!choices) return
      save({model: name, effort: choices.includes(effort) ? effort : choices[0], mixed})
     }}>
     {!levels.length && (
      <option value={model} disabled>
       {model ? modelName(model) + ' · unavailable' : 'Unavailable'}
      </option>
     )}
     <ModelOptions models={models} />
    </select>
    {expanded && <label htmlFor={prefix + 'effort'}>Reasoning effort</label>}
    <select
     id={prefix + 'effort'}
     aria-label="Coordinator effort"
     title="Coordinator reasoning effort"
     disabled={disabled || !levels.length}
     value={effort}
     onChange={e => save({model, effort: e.target.value, mixed})}>
     {!levels.includes(effort) && (
      <option value={effort} disabled>
       —
      </option>
     )}
     {levels.map(level => (
      <option key={level} value={level}>
       {effortName(model, level)}
      </option>
     ))}
    </select>
    <label className="row" title={routingHelp}>
     <input
      type="checkbox"
      id={prefix + 'mixed'}
      aria-label="Mixed worker models"
      checked={mixed}
      disabled={disabled || !levels.includes(effort)}
      onChange={e => save({model, effort, mixed: e.target.checked})}
     />
     {expanded ? 'Let the coordinator mix worker models' : 'Mixed'}
    </label>
   </div>
   {error ? (
    <small className="red" role="alert">
     {error}
    </small>
   ) : pending ? (
    <small role="status">Saving settings…</small>
   ) : !levels.length ? (
    <small role="status">Coordinator model unavailable</small>
   ) : mixed ? (
    <small>
     New tasks can use the team default, Astra, Claude Sonnet, Claude Opus or Claude Fable. Pinned profiles take priority. Exact Claude versions are offered
     only when this team already uses them.
    </small>
   ) : claude(model) ? (
    <small>Coordinator requests go to Anthropic. {choiceNote(model, b.runs)}</small>
   ) : null}
  </div>
 )
}

function CoordinatorDialog({close}: {close: () => void}) {
 const {b, team} = useOrbit()
 const [saving, setSaving] = useState(false)
 const running = b.runs.some((run: RunInfo) => run.live && run.role === 'Coordinator')
 return (
  <Modal id="coordinator-options" title="Coordinator model and effort" close={close}>
   <div className="stack">
    <p className="muted">
     Changes save automatically to the working team of {b.name} ({team.name}
     {team.modified ? ', modified' : ''}). Other projects keep their own teams. Choose the default worker model separately in the top bar.
    </p>
    <CoordinatorSettings expanded locked={running || planningOnly(b)} onPending={setSaving} />
    {running ? (
     <small role="status">Wait for the coordinator to finish before changing settings.</small>
    ) : planningOnly(b) ? (
     <small role="status">{verificationHint(b)}</small>
    ) : null}
    <div className="row end">
     <button className="primary" disabled={saving} onClick={close}>
      Done
     </button>
    </div>
   </div>
  </Modal>
 )
}

function Brand() {
 const identity = (
  <>
   <svg viewBox="-20 -20 40 40" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true">
    <ellipse rx="18" ry="8" transform="rotate(-45)" />
    <ellipse rx="18" ry="8" transform="rotate(45)" />
    <circle r="3" fill="currentColor" stroke="none" />
   </svg>
   <strong>NEXUS</strong>
  </>
 )
 return hosted ? (
  <button className="brand row" title="Open Studio navigation" aria-label="Open Studio navigation" aria-haspopup="dialog" onClick={toggleStudio}>
   {identity}
  </button>
 ) : (
  <div className="brand row">{identity}</div>
 )
}

function Connection({online}: {online: boolean}) {
 const [message, setMessage] = useState('')
 useEffect(() => {
  const listen = (e: MessageEvent) => {
   if (e.source !== parent || e.origin !== location.origin || e.data?.type !== 'orbit:unavailable') return
   setMessage('Local connection unavailable. Check that you are on the paired PC and that this browser allows a local connection to Nexus.')
  }
  window.addEventListener('message', listen)
  return () => window.removeEventListener('message', listen)
 }, [])
 if (!hosted)
  return (
   <span role="status" className={'row online ' + (online ? 'green' : 'gold')}>
    <i className="signal" />
    {online ? 'Live' : 'Reconnecting'}
   </span>
  )
 const label = desktop ? (online ? 'This PC' : 'Reconnecting') : 'Remote'
 return (
  <div className="online connection">
   <button className={'row ghost ' + (online ? 'green' : 'gold')} popoverTarget="connection-info" title={desktop ? 'Full local access' : 'Connect this PC'}>
    <i className="signal" />
    {label}
   </button>
   <div popover="auto" id="connection-info">
    <div className="stack">
     <strong>{desktop ? 'This PC · Full local access' : 'Remote · Limited access'}</strong>
     <p>
      {desktop
       ? 'Files and project settings stay on this PC. What your website may open and approve is up to you, in Settings, Connections. Nexus starts in the background when you sign in to Windows.'
       : 'On the paired PC, connect to use local folders, complete logs and all settings. Your browser may ask to allow access to this PC.'}
     </p>
     <button
      onClick={async () => {
       if (desktop) {
        if (await ask({title: 'Switch to remote controls?', body: 'Unsaved edits in this view will close.', confirmLabel: 'Switch to remote'}))
         tellStudio('orbit:remote')
       } else {
        setMessage('Checking for your paired engine…')
        tellStudio('orbit:connect')
       }
      }}>
      {desktop ? 'Switch to remote controls' : 'Connect this PC'}
     </button>
     {message && <small role="status">{message}</small>}
    </div>
   </div>
  </div>
 )
}

function Topbar({onNew, lazy}: {onNew: () => void; lazy?: () => void}) {
 const {db, b, send, online, setImportOpen} = useOrbit()
 const {models, model, effort, levels, change, disabled} = useWorkerModel()
 const note = choiceNote(model, b.runs)
 return (
  <header className={hosted ? 'row topbar studio-topbar' : 'row topbar'}>
   <Brand />
   <label className="top-select row project">
    <FolderGit2 />
    <select
     id="project"
     aria-label="Project"
     title={b.root}
     value={b.name}
     onChange={e => (e.target.selectedIndex === db.boards.length ? setImportOpen(true) : send('switch', {name: e.target.value}))}>
     {db.boards.map((board: any) => (
      <option key={board.name}>{board.name}</option>
     ))}
     <option value="">+ Add project</option>
    </select>
    <ChevronDown />
   </label>
   <MonitorStrip />
   <Connection online={online} />
   {lazy && (
    <button className="ghost lazy-mode" title="Only the map, your tasks and the coordinator" onClick={lazy}>
     Lazy mode
    </button>
   )}
   <div className="row defaults">
    <label className="row top-select">
     <CircuitBoard />
     <select
      id="model"
      disabled={disabled}
      title={'Default worker model for ' + b.name + (note ? ' · ' + note : '')}
      aria-label="Default agent model"
      value={model}
      onChange={e => change(e.target.value)}>
      {!levels.length && (
       <option value={model} disabled>
        {model ? modelName(model) + ' · unavailable' : 'Unavailable'}
       </option>
      )}
      <ModelOptions models={models} />
     </select>
     <ChevronDown />
    </label>
    <label className="row top-select">
     <BrainCircuit />
     <select
      id="effort"
      disabled={disabled || !levels.length}
      title={'Default worker effort for ' + b.name}
      aria-label="Default reasoning effort"
      value={effort}
      onChange={e => change(model, e.target.value)}>
      {!levels.includes(effort) && (
       <option value={effort} disabled>
        {effortName(model, effort)}
       </option>
      )}
      {levels.map((level: string) => (
       <option key={level} value={level}>
        {effortName(model, level)}
       </option>
      ))}
     </select>
     <ChevronDown />
    </label>
   </div>
   <button className="primary" data-op="new" onClick={onNew}>
    <Plus />
    New task
   </button>
  </header>
 )
}

const planningOnly = (b: any) => studio && b.canRun === false

// The selected project's active team preset, kept visible on the mission map at every width.
function TeamChip() {
 const {b, team, setView} = useOrbit()
 const state = team.remote ? '' : !team.linked ? 'Unsaved' : team.modified ? 'Modified' : ''
 const details =
  'Active team for ' +
  b.name +
  ' · Coordinator ' +
  modelName(team.coordinator.model) +
  ' · ' +
  effortName(team.coordinator.model, team.coordinator.effort) +
  ' · Workers ' +
  modelName(team.model) +
  ' · ' +
  effortName(team.model, team.effort) +
  (team.coordinator.mixed ? ' · Mixed routing on' : '') +
  (team.remote ? ' · Presets are managed on This PC' : ' · Open agent profiles to manage presets')
 return (
  <button type="button" className="team-chip" title={details} aria-describedby="team-chip-details" onClick={() => setView('agents')}>
   <Layers aria-hidden="true" />
   <span className="team-chip-label">Team</span>
   <b className="truncate">{team.name}</b>
   {state && (
    <span className="team-chip-state" data-state={state.toLowerCase()}>
     {state}
    </span>
   )}
   {team.coordinator.mixed && (
    <span className="team-chip-state" data-state="mixed">
     Mixed
    </span>
   )}
   <span id="team-chip-details" hidden>
    {details}
   </span>
  </button>
 )
}

function MapBar() {
 const {b, send, setView, selected, mission} = useOrbit()
 const work: TaskNode[] = b.tasks.filter((t: TaskNode) => !passive(t))
 const planned = work.some(t => (executable(t) || t.kind === 'verification') && t.status === 'Planned')
 const complete = work.filter(t => t.status === 'Succeeded').length
 // Planned work only starts after this explicit confirmation. Chat messages never start it.
 async function queue(parallel: boolean) {
  const question = (parallel ? 'Run independent tasks in parallel' : 'Run planned tasks in order') + ' in ' + b.name + '? ' + policy(b)
  const body = [question, startNote(b.tasks)].filter(Boolean).join('\n\n')
  if (await ask({title: 'Start planned tasks?', body, confirmLabel: 'Start tasks'})) send('queue', {parallel})
 }
 return (
  <>
   <div className="map-bar row">
    <ViewSwitcher />
    <span className="muted" id="stats">
     {complete} / {work.length} completed
    </span>
    <TeamChip />
    <div className="space" />
    {b.localSync && (
     <button className="ghost local-sync" data-state={b.localSync.state} title={b.localSync.message} onClick={() => setView('settings')}>
      <FolderGit2 />
      Git {b.localSync.state}
     </button>
    )}
    <button className="ghost mode" title={policy(b)} onClick={() => setView('settings')}>
     <ShieldCheck />
     {labels[b.mode]}
    </button>
    {b.auto.length ? (
     <button disabled={b.paused && planningOnly(b)} onClick={() => send(b.paused ? 'resumeQueue' : 'pause')}>
      {b.paused ? <Play /> : <Pause />}
      {b.paused ? 'Resume' : 'Pause'} queue ({b.auto.length})
     </button>
    ) : (
     <>
      <button id="queue" disabled={!planned || planningOnly(b)} onClick={() => queue(false)}>
       <ListOrdered />
       Run in order
      </button>
      <button id="parallel" className="run-parallel" disabled={!planned || planningOnly(b)} onClick={() => queue(true)}>
       <Play />
       Run parallel
      </button>
     </>
    )}
    {selected && b.tasks.some((t: TaskNode) => t.id === selected) && (
     <button
      className="ghost"
      onClick={() => {
       mission.current.showDetails = true
       setView('chat')
      }}>
      <FileText />
      Task details
     </button>
    )}
   </div>
   {/* Below the toolbar, so the view switcher keeps its place. */}
   {planningOnly(b) && (
    <div className="planning-notice">
     <ShieldCheck />
     <span className="space">{verificationHint(b)}</span>
     <button id="verification-open" onClick={() => setView('settings')}>
      Settings
     </button>
    </div>
   )}
  </>
 )
}

function Modal({
 children,
 close,
 title,
 id,
 back,
 busy
}: {
 children: ReactNode
 close: () => void
 title: string
 id: string
 back?: () => void
 busy?: boolean
}) {
 const dialog = useRef<HTMLDialogElement>(null)
 useEffect(() => {
  const el = dialog.current!
  el.showModal()
  return () => el.close()
 }, [])
 return (
  <dialog id={id} ref={dialog} onCancel={e => (busy ? e.preventDefault() : close())} className="orbit-modal" aria-label={title}>
   <div className="row modal-bar">
    {back && (
     <Tooltip content="Back">
      <button className="ghost icon" aria-label="Back" disabled={busy} onClick={back}>
       <ArrowLeft />
      </button>
     </Tooltip>
    )}
    <h2 className="space">{title}</h2>
    <Tooltip content="Close" align="end">
     <button className="ghost icon" aria-label="Close" disabled={busy} onClick={close}>
      <X />
     </button>
    </Tooltip>
   </div>
   {children}
  </dialog>
 )
}

// Only the opaque job ID survives a reload. Project data comes from the live snapshot.
const importKey = 'orbit.pendingImport'
function rememberImport(id: string) {
 try {
  if (id) sessionStorage.setItem(importKey, id)
  else sessionStorage.removeItem(importKey)
 } catch {
  /* Storage may be unavailable in an embedded browser. */
 }
}
function AddProject() {
 const {db, online, send, notify, importOpen, setImportOpen, setView} = useOrbit()
 const [choice, choose] = useState<ProjectChoice>('choose')
 const [saving, setSaving] = useState(false)
 const [setupCloud, setSetupCloud] = useState(false)
 const [id, track] = useState(() => {
  try {
   return sessionStorage.getItem(importKey) || ''
  } catch {
   return ''
  }
 })
 const [submitting, setSubmitting] = useState(false)
 const [error, setError] = useState('')
 const [slow, setSlow] = useState(false)
 const imports = db.imports || []
 const job = imports.find((item: ImportJob) => item.id === id)
 const ready = job?.status === 'ready' && db.boards.some((board: {name: string}) => board.name === job.name)
 const pending = submitting || !!id
 const close = () => {
  setImportOpen(false)
  choose('choose')
 }
 const back = () => {
  setError('')
  choose('choose')
 }
 useEffect(() => {
  if (!id) return
  const timer = setTimeout(() => setSlow(true), 45000)
  return () => {
   clearTimeout(timer)
   setSlow(false)
  }
 }, [id])
 // The latest handlers and choices, read under the same names when an import finishes. The effect
 // below still runs only when the tracked job changes, never because a handler was recreated.
 const latest = useRef({close, send, setView, notify, setupCloud, importOpen})
 useLayoutEffect(() => {
  latest.current = {close, send, setView, notify, setupCloud, importOpen}
 })
 useEffect(() => {
  if (!id || !online || (!ready && job?.status !== 'failed')) return
  const {close, send, setView, notify, setupCloud, importOpen} = latest.current
  rememberImport('')
  track('')
  if (ready) {
   close()
   setError('')
   send('switch', {name: job.name})
   if (setupCloud) setView('deployments')
   setSetupCloud(false)
   notify('Imported ' + job.name)
  } else {
   const reason = job.error || 'Import failed. Check the repository URL and GitHub access on your PC.'
   setError(reason)
   if (importOpen) choose('github')
   else notify(reason)
  }
 }, [id, online, ready, job?.status, job?.name, job?.error])
 async function submit(event: FormEvent<HTMLFormElement>) {
  event.preventDefault()
  if (pending || !online) return
  const form = new FormData(event.currentTarget)
  const url = String(form.get('url')).trim(),
   name = String(form.get('name')).trim()
  if (!/^https:\/\/github\.com\/[A-Za-z\d-]{1,39}\/[A-Za-z\d_.-]{1,104}\/?$/.test(url) || /(?:github_pat_|gh[pousr]_)/i.test(url)) {
   setError('Use the HTTPS repository address, such as https://github.com/owner/repo. Remove credentials, query strings and file paths.')
   return
  }
  if (/[\\/:*?"<>|@%=#]|\.$|\b(?:github_pat_|gh[pousr]_|bearer\s|www\.|github\.com\b)/i.test(name)) {
   setError('Use a display name without URLs, paths or credentials.')
   return
  }
  setError('')
  setSubmitting(true)
  const result = await send('importGitHub', {url, name})
  setSubmitting(false)
  if (!result?.id) {
   setError(result?.error || 'Import unconfirmed. Check recent imports and your PC connection before retrying.')
   return
  }
  rememberImport(result.id)
  track(result.id)
 }
 if (!importOpen)
  return pending ? (
   <button className="import-progress" onClick={() => setImportOpen(true)}>
    <FolderGit2 />
    Importing {job?.name || 'repository'}…
   </button>
  ) : null
 if (!pending && choice === 'choose')
  return (
   <Modal key="choose" title="Add project" id="add-project" close={close}>
    <ProjectChoices choose={choose} />
   </Modal>
  )
 if (!pending && choice !== 'github' && !studio)
  return (
   <Modal key={choice} title={choice === 'new' ? 'Create new project' : 'Open local folder'} id="local-project" close={close} back={back} busy={saving}>
    <LocalProjectForm create={choice === 'new'} close={close} busy={saving} setBusy={setSaving} />
   </Modal>
  )
 return (
  <Modal key="github" title="Import from GitHub" id="github-import" close={close} back={pending ? undefined : back}>
   <form className="stack" onSubmit={submit} autoComplete="off">
    <p>Nexus clones the repository on your PC. The new project appears automatically in the owner’s Studio dashboard.</p>
    <label>
     GitHub repository URL
     <input
      type="url"
      required
      autoFocus
      id="github-url"
      name="url"
      maxLength={512}
      disabled={pending}
      placeholder="https://github.com/owner/repo"
      spellCheck={false}
      autoCapitalize="none"
     />
    </label>
    <label>
     Display name <small>(optional)</small>
     <input id="github-name" name="name" disabled={pending} placeholder="Defaults to repository name" maxLength={80} />
    </label>
    <small>Private repositories use Git Credential Manager on your PC. Never paste passwords or tokens here.</small>
    <label className="row">
     <input type="checkbox" id="github-deployments" disabled={pending} checked={setupCloud} onChange={event => setSetupCloud(event.target.checked)} />
     Open Cloudflare deployment setup after import
    </label>
    <div className="import-note">
     <ShieldCheck />
     <span>{planningHelp}</span>
    </div>
    {!online && (
     <small className="gold" role="status">
      Waiting for the PC to reconnect…
     </small>
    )}
    {pending && (
     <StateBlock
      kind="loading"
      className="import-state"
      title={submitting ? 'Requesting import…' : job?.status === 'cloning' ? 'Cloning ' + job.name + '…' : 'Waiting for the project to appear…'}
      detail="You can close this window."
     />
    )}
    {slow && !job && online && (
     <button
      type="button"
      onClick={() => {
       rememberImport('')
       track('')
      }}>
      Stop tracking this request
     </button>
    )}
    {error && (
     <p className="red" role="alert">
      {error}
     </p>
    )}
    <button className="primary" type="submit" disabled={pending || !online}>
     <FolderGit2 />
     Import repository
    </button>
   </form>
   {imports.length > 0 && (
    <div className="recent-imports stack">
     <h3>Recent imports</h3>
     {imports.slice(0, 8).map((item: ImportJob) => (
      <div key={item.id}>
       <div className="row spread">
        <b>{item.name}</b>
        <small className={item.status === 'ready' ? 'green' : item.status === 'failed' ? 'red' : 'gold'}>{item.status}</small>
       </div>
       {item.status === 'failed' && item.error && (
        <StateBlock kind="error" className="import-state" title={'Couldn’t import ' + item.name} error={item.error} />
       )}
      </div>
     ))}
    </div>
   )}
  </Modal>
 )
}

type EditState = {id?: string; parent?: string; profile?: string; kind?: string; position?: any; before?: string; insert?: any; depends?: string[]}
// Shown under the node type for every kind except plain tasks.
const kindHelp: Record<string, string> = {
 note: 'The linked agent receives this note as context. Notes never run.',
 group: 'Group related nodes and fold them together on the map.',
 decision: 'Queued dependents wait for your approval.',
 verification: 'Run the project’s saved verification suite in an isolated worktree.',
 milestone: 'Mark this goal complete after its prerequisites finish.'
}
function Editor({draft, close}: {draft: EditState; close: () => void}) {
 const {b, team, send, select, setView, view} = useOrbit()
 const task = b.tasks.find((t: any) => t.id === draft.id) || draft
 const options = b.tasks.filter((t: any) => t.id !== draft.id)
 const [kind, change] = useState<string>(task.kind || 'task')
 const special = kind !== 'task'
 const nonRunnable = ['note', 'group'].includes(kind)
 const [busy, setBusy] = useState(false)
 const [profileError, setProfileError] = useState('')
 // A task assigned to a profile that is no longer in the effective team must be reassigned explicitly.
 const assigned = task.profile || 'Developer'
 const missing = !workerProfiles(team).some((p: any) => p.name === assigned)
 const [profileName, setProfileName] = useState(assigned)
 const profile = workerProfiles(team).find((p: any) => p.name === profileName)
 const {route: own} = workerRoute(team, task, profile)
 // Several models are chosen on This PC, for a task whose worker changes files.
 const choosesModels = supports(useCompatibility(), 'contest') && !studio
 const offersModels = choosesModels && !special && profile?.role === 'Builder'
 const savedModels: Route[] = task.contest?.models ?? []
 const [models, setModels] = useState(savedModels)
 const [modelsError, setModelsError] = useState('')
 // Claude gets to see a project only with the owner's consent. A team that already uses it has that.
 async function claudeAllowed(wanted: Route[]) {
  if (!wanted.some(route => claude(route.model)) || team.coordinator?.mixed) return true
  if ([own, team, ...savedModels].some(route => claude(route.model))) return true
  return ask({title: 'Try this task with Claude?', body: disclosure, confirmLabel: 'Save task'})
 }
 async function save(e: FormEvent<HTMLFormElement>) {
  e.preventDefault()
  const form = new FormData(e.currentTarget)
  if (!special && !workerProfiles(team).some((p: any) => p.name === form.get('profile'))) {
   setProfileError('Choose a profile from the ' + team.name + ' team of ' + b.name + ' before saving.')
   return
  }
  setProfileError('')
  const wanted = parseRoutes(offersModels ? models : [])
  setModelsError(wanted.ok ? '' : wanted.reason)
  if (!wanted.ok || !(await claudeAllowed(wanted.models))) return
  setBusy(true)
  const values: any = {...Object.fromEntries(form), depends: form.getAll('depends')}
  const graph = special || task.due || values.due || draft.position || draft.insert || draft.before || (draft.id && studio) || task.kind
  if (!values.due && !task.due) delete values.due
  if (graph) {
   values.kind = kind
   if (values.priority !== undefined) values.priority = Number(values.priority)
   for (const field of ['id', 'before', 'insert', 'position'] satisfies (keyof EditState)[]) if (draft[field]) values[field] = draft[field]
   if (draft.id && studio) {
    for (const key of ['detail', 'scope', 'criteria']) if (values[key] === (task[key] || '')) delete values[key]
   }
  }
  const result = graph ? await send('graph', {action: 'save', ...values}) : await send(draft.id ? 'edit' : 'add', {...values, id: draft.id})
  const id = result && (draft.id || result.id)
  const changed = contestChange(savedModels, wanted.models, choosesModels)
  if (id && changed) await send('contest', {id, models: changed})
  setBusy(false)
  if (result) {
   close()
   if (view !== 'chat') setView('map')
   select(id || null)
  }
 }
 return (
  <Modal id="modal" close={close} title={draft.id ? 'Edit and replan' : 'New ' + nodeKinds[kind].toLowerCase()}>
   <form id="editor" className="stack" onSubmit={save}>
    <div className="row node-kind">
     <label className="space">
      Node type
      <select
       id="node-kind"
       value={kind}
       onChange={e => change(e.target.value)}
       disabled={!!(draft.id || draft.before || draft.insert || draft.depends?.length)}>
       {Object.keys(nodeKinds).map(k => (
        <option key={k} value={k}>
         {nodeKinds[k]}
        </option>
       ))}
      </select>
     </label>
     {!nonRunnable && (
      <label>
       Target date
       <input type="date" name="due" defaultValue={task.due} />
      </label>
     )}
    </div>
    {special && <small>{kindHelp[kind]}</small>}
    <label>
     {nodeKinds[kind]} title
     <input autoFocus id="title" name="title" defaultValue={task.title} required maxLength={240} placeholder="What needs to change?" />
    </label>
    <label>
     Instructions
     <textarea id="detail" name="detail" defaultValue={task.detail} maxLength={12000} rows={4} placeholder="Describe the goal and constraints" />
    </label>
    {!special && (
     <>
      <div className="row">
       <label className="space">
        Agent profile
        <select
         name="profile"
         defaultValue={missing ? '' : assigned}
         required
         aria-invalid={profileError ? true : undefined}
         aria-describedby={missing || profileError ? 'editor-profile-hint' : undefined}
         onChange={e => {
          setProfileError('')
          setProfileName(e.target.value)
         }}>
         {missing && (
          <option value="" disabled>
           {task.profile ? task.profile + ' · not in ' + team.name + ', choose another' : 'Choose a profile'}
          </option>
         )}
         {workerProfiles(team).map((p: any) => (
          <option key={p.name} value={p.name}>
           {p.name} · {p.role}
          </option>
         ))}
        </select>
       </label>
       <label>
        Priority
        <input type="number" min={-10} max={100} name="priority" defaultValue={task.priority ?? 0} required title="Higher numbers run first" />
       </label>
      </div>
      {(missing || profileError) && (
       <small id="editor-profile-hint" className={profileError ? 'red' : 'gold'} role={profileError ? 'alert' : undefined}>
        {profileError ||
         (task.profile
          ? task.profile + ' is not in the ' + team.name + ' team of ' + b.name + '. Choose a replacement profile to save this task.'
          : 'Choose a profile to save this task.')}
       </small>
      )}
      {offersModels && <SeveralModels own={own} routes={models} change={setModels} error={modelsError} />}
      <label>
       File scope
       <input name="scope" defaultValue={task.scope} placeholder="Relative files or folders, separated by commas" />
      </label>
      <label>
       Acceptance criteria
       <textarea name="criteria" rows={2} defaultValue={task.criteria} placeholder="How should the agent verify the result?" />
      </label>
     </>
    )}
    {!!options.length && (
     <>
      <label>
       Parent task
       <select name="parent" defaultValue={task.parent || ''}>
        <option value="">None</option>
        {options.map((t: any) => (
         <option key={t.id} value={t.id}>
          {t.title}
         </option>
        ))}
       </select>
      </label>
      {!nonRunnable && (
       <fieldset>
        <legend>Run after</legend>
        {options
         .filter((t: TaskNode) => !passive(t))
         .map((t: any) => (
          <label className="row" key={t.id}>
           <input type="checkbox" name="depends" value={t.id} defaultChecked={task.depends?.includes(t.id)} />
           {t.title}
          </label>
         ))}
       </fieldset>
      )}
     </>
    )}
    <div className="row end">
     <button type="button" onClick={close}>
      Cancel
     </button>
     <button className="primary" disabled={busy}>
      {draft.id ? 'Save and replan' : special ? 'Save node' : 'Save task'}
     </button>
    </div>
   </form>
  </Modal>
 )
}

type DeployState = {id: string; profile: string}
function Deployment({draft, close}: {draft: DeployState; close: () => void}) {
 const {b, team, send} = useOrbit()
 const [name, setName] = useState(draft.profile)
 const [busy, setBusy] = useState(false)
 const [id, setId] = useState(draft.id)
 const task = b.tasks.find((t: any) => t.id === id)
 const profile = workerProfiles(team).find((p: any) => p.name === name)
 const [text, setText] = useState('')
 async function run(op: string) {
  if (planningOnly(b)) return
  setBusy(true)
  const result = await send(op, {id, profile: name, text})
  setBusy(false)
  if (result) close()
 }
 return (
  <Modal id="deploy" close={close} title="Assign agent">
   <div className="stack">
    <label>
     Task
     <select value={id} onChange={e => setId(e.target.value)}>
      <option value="">Choose a task</option>
      {b.tasks.filter(executable).map((t: any) => (
       <option key={t.id} value={t.id}>
        {t.title}
       </option>
      ))}
     </select>
    </label>
    <label>
     Profile
     <select value={name} onChange={e => setName(e.target.value)}>
      {!profile && (
       <option value={name} disabled>
        {name ? name + ' · not in ' + team.name : 'Choose a profile'}
       </option>
      )}
      {workerProfiles(team).map((p: any) => (
       <option key={p.name} value={p.name}>
        {p.name} · {p.role}
       </option>
      ))}
     </select>
    </label>
    {!profile && (
     <small className="gold" role="status">
      Choose a profile from the {team.name} team of {b.name}.
     </small>
    )}
    {profile && (
     <>
      <p>
       {workerLabel(team, task, profile)}
       <br />
       {profile.role === 'Builder' ? 'This agent can edit files in an isolated worktree. ' + policy(b) : 'This agent has read-only access.'}
      </p>
      <label>
       Focus for immediate deployment
       <textarea rows={3} value={text} onChange={e => setText(e.target.value)} placeholder="Optional instructions for this run" />
      </label>
     </>
    )}
    <div className="row end">
     {!studio && (
      <button disabled={!task || !profile || busy} title="Save this profile for the next queue" onClick={() => run('assign')}>
       Assign only
      </button>
     )}
     <button className="primary" disabled={!task || !profile || busy || planningOnly(b)} onClick={() => run('deploy')}>
      <Rocket />
      Deploy now
     </button>
    </div>
   </div>
  </Modal>
 )
}

function RunRow({run: r}: {run: any}) {
 const {b, send, inspectRun} = useOrbit()
 const verified =
  !r.live &&
  r.status === 'Succeeded' &&
  r.role === 'Builder' &&
  typeof r.merge === 'string' &&
  r.merge.trim() &&
  r.mode === 'verified' &&
  r.checkStatus === 'passed' &&
  r.reviewStatus === 'passed'
 return (
  <div className="row run-wrap">
   <button className="run" onClick={() => inspectRun(r)} title={r.action || 'Open report'}>
    <span className="row">
     <Bot size={16} />
     <b className="truncate">{workerOf(r)}</b>
     {r.model && (
      <small className="muted truncate" title={modelName(r.model) + ' · ' + effortName(r.model, r.effort)}>
       {modelName(r.model).replace(/^gpt-[\d.]+-astra$/, 'Astra')} · {effortName(r.model, r.effort)}
      </small>
     )}
     <span className="space" />
     <span
      className="truncate"
      style={{color: tone(r.status)}}
      title={verified ? 'Tests and independent review passed for merge ' + r.merge.trim().slice(0, 10) : undefined}>
      {verified ? 'Verified' : (r.live && r.phase) || r.status}
     </span>
    </span>
    <span className="truncate muted">{b.tasks.find((t: any) => t.id === r.task)?.title || r.model}</span>
   </button>
   {r.live && (
    <Tooltip content={'Stop ' + workerOf(r)} align="end">
     <button
      className="icon danger"
      aria-label={'Stop ' + workerOf(r)}
      onClick={async () => {
       if (
        await ask({
         title: 'Stop this run?',
         body: workerOf(r) + ' stops working on ' + (b.tasks.find((t: any) => t.id === r.task)?.title || 'this task') + '.',
         confirmLabel: 'Stop run',
         danger: true
        })
       )
        send('stop', {id: r.id})
      }}>
      <Square />
     </button>
    </Tooltip>
   )}
  </div>
 )
}

function Details({task: t, edit, deploy}: {task: any; edit: (draft: EditState) => void; deploy: (d: DeployState) => void}) {
 const {b, team, select, send, showFile, openContest} = useOrbit()
 const tasks = b.tasks
 const index = tasks.indexOf(t)
 const runs = b.runs.filter((r: any) => r.task === t.id)
 const running = runs.some((r: any) => r.live)
 const done = t.status === 'Succeeded'
 const move = (target: number) => send('move', {id: t.id, target: tasks[target].id})
 return (
  <motion.div key={t.id} initial={{opacity: 0, x: 8}} animate={{opacity: 1, x: 0}} className="task-info stack">
   <div className="row">
    <span className="label" style={{color: tone(t.status)}}>
     {t.status}
    </span>
    <span className="space" />
    <Tooltip content="Move earlier">
     <button className="icon ghost" aria-label="Move earlier" disabled={studio || !index} onClick={() => move(index - 1)}>
      <ArrowUp />
     </button>
    </Tooltip>
    <span className="mono muted">
     {index + 1} / {tasks.length}
    </span>
    <Tooltip content="Move later" align="end">
     <button className="icon ghost" aria-label="Move later" disabled={studio || index === tasks.length - 1} onClick={() => move(index + 1)}>
      <ArrowDown />
     </button>
    </Tooltip>
   </div>
   <h2>{t.title}</h2>
   {t.detail && <p>{t.detail}</p>}
   <div className="row task-actions">
    <button disabled={running} onClick={() => edit({id: t.id})}>
     <PencilLine />
     Edit
    </button>
    {executable(t) && !studio && (
     <button disabled={running} onClick={() => send(done ? 'reset' : 'done', {id: t.id})}>
      <CircleCheck />
      {done ? 'Reopen' : 'Mark done'}
     </button>
    )}
    <button disabled={running} title="Archive node" onClick={() => action('archive', {id: t.id})}>
     <Archive />
     Archive
    </button>
    <Tooltip content="Bookmark node">
     <button
      className="icon"
      aria-label="Bookmark node"
      aria-pressed={!!b.pins?.some((p: BoardPin) => p.kind === 'task' && p.id === t.id)}
      onClick={() => send('graph', {action: 'pin', kind: 'task', id: t.id})}>
      <Pin />
     </button>
    </Tooltip>
    {!studio && (
     <Tooltip content="Remove task">
      <button
       className="icon danger"
       disabled={running}
       aria-label="Remove task"
       onClick={async () => {
        if (
         (await ask({
          title: 'Remove this task?',
          body: t.title + ' will be deleted permanently. Archive it instead to keep a restorable copy.',
          confirmLabel: 'Remove',
          danger: true
         })) &&
         (await send('remove', {id: t.id}))
        )
         select(null)
       }}>
       <Trash2 />
      </button>
     </Tooltip>
    )}
   </div>
   {t.due && <small>Target · {t.due}</small>}
   {['decision', 'milestone'].includes(t.kind) && (
    <button className="primary" onClick={() => action('approve', {id: t.id})}>
     {done ? 'Reopen' : t.kind === 'decision' ? 'Approve decision' : 'Complete milestone'}
    </button>
   )}
   {t.kind === 'verification' && (
    <button disabled={running || planningOnly(b)} onClick={() => action('run', {id: t.id})}>
     Run verification
    </button>
   )}
   {contestText(t, b.paused) && (
    <div className="row spread">
     <b>{contestText(t, b.paused)}</b>
     {t.contest.attempts && (
      <button onClick={() => openContest(t.id)}>
       <Columns3 />
       Compare attempts
      </button>
     )}
    </div>
   )}
   {executable(t) && (
    <div className="assignment stack">
     <div className="row">
      <Bot />
      <b>{t.profile}</b>
      <span className="space" />
      <small>Priority {t.priority}</small>
     </div>
     <small>
      {!t.profile || workerProfiles(team).some((p: any) => p.name === t.profile)
       ? workerLabel(
          team,
          t,
          workerProfiles(team).find((p: any) => p.name === t.profile)
         )
       : t.profile + ' is not in the ' + team.name + ' team. Reassign this task.'}
     </small>
     <button className="primary" disabled={planningOnly(b)} onClick={() => deploy({id: t.id, profile: t.profile})}>
      <Rocket />
      Assign or deploy agent
     </button>
    </div>
   )}
   {t.scope && (
    <div>
     <h3>File scope</h3>
     <p>{t.scope}</p>
    </div>
   )}
   {runs
    .filter((r: RunInfo) => r.live && r.workingFiles?.length)
    .map((r: RunInfo & {workingFiles: string[]}) => (
     <div key={r.id}>
      <h3>Changed files · {r.profile}</h3>
      {r.workingFiles.map((file: string) => (
       <button key={file} className="file-shortcut" onClick={() => showFile(file)}>
        {file}
       </button>
      ))}
     </div>
    ))}
   {t.criteria && (
    <div>
     <h3>Acceptance criteria</h3>
     <p>{t.criteria}</p>
    </div>
   )}
   {[
    ['Parent', tasks.filter((a: any) => a.id === t.parent)],
    ['Depends on', tasks.filter((a: any) => t.depends?.includes(a.id))],
    ['Subtasks', tasks.filter((a: any) => a.parent === t.id)]
   ].map(
    ([label, links]) =>
     links.length > 0 && (
      <div key={label} className="stack">
       <h3>{label}</h3>
       {links.map((a: any) => (
        <button key={a.id} onClick={() => select(a.id)}>
         <span style={{color: tone(a.status)}}>{a.status}</span>
         <span className="truncate">{a.title}</span>
         <ChevronRight />
        </button>
       ))}
      </div>
     )
   )}
   <button onClick={() => edit({parent: t.id})}>
    <CirclePlus />
    Add subtask
   </button>
   {!!runs.length && (
    <div>
     <h3>Run history</h3>
     {runs.map((r: any) => (
      <RunRow key={r.id} run={r} />
     ))}
    </div>
   )}
  </motion.div>
 )
}

// The drawer lists display-safe profile names (activity-drawer.ts trims and shortens them). Map a
// listed or dragged name back to the team's own profile name; an ambiguous label stays as is and
// the Assign agent dialog then asks for the profile.
function teamProfileName(team: any, name: string) {
 if (workerProfiles(team).some((p: any) => p.name === name)) return name
 const listed = boardProfiles({team}) || []
 const matches = buildAgentRows({team}).flatMap((row, index) => (row.name === name ? [index] : []))
 return matches.length === 1 && typeof listed[matches[0]]?.name === 'string' ? listed[matches[0]].name : name
}

function Workspace({edit, deploy, act, reduced}: any) {
 const {b, team, select, selected, setView, mission, notify} = useOrbit()
 // The drawer's Agents tab lists the effective team's worker roles, including older and Studio
 // boards that only report the global team. Remote boards stay redacted upstream.
 const board = useMemo(() => (b.team === team ? b : {...b, team}), [b, team])
 const openChat = () => {
  if (planningOnly(b)) {
   setView('settings')
   return
  }
  mission.current.focusChat = true
  select(null)
  setView('chat')
 }
 // The Activity drawer's Agents tab replaces the former map role shelf with the same actions and
 // the same handlers MissionMap uses: a role click, Enter or Space with no executable task starts a
 // new task (onNew); otherwise it, the drawer's Assign button and a role dropped on a task card all
 // go through assign, which opens the Assign agent dialog. Nothing is sent until the person
 // confirms there. Planning-only projects keep the verification hint instead of that dialog.
 const assign = (id: string, profile: string): void => {
  if (planningOnly(b)) {
   notify(verificationHint(b))
   return
  }
  deploy({id, profile: teamProfileName(team, profile)})
 }
 const newTask = (profile?: string) => edit({profile})
 const role = (name: string) => {
  const quick = quickAction(b, selected, name)
  if (quick.mode === 'new') newTask(teamProfileName(team, name))
  else assign(quick.taskId, name)
 }
 return (
  <div className="map-column">
   <MapBar />
   {/* Coordinator planning status: in the column's flow, outside the transformed graph, so it never
        covers map controls, the header switcher or the drawer bar. Empty (and hidden) while idle. */}
   <div className="map-planning">
    <PlanningStatus board={b} />
    <DeliveryStatus board={b} />
   </div>
   <MissionMap onAction={act} onChat={openChat} onSettings={() => setView('agents')} onNew={newTask} onDeploy={assign} />
   {/* Docked below the graph, outside the React Flow viewport, so map transforms never move it. */}
   <ActivityDrawer
    board={board}
    storageKey={'orbit.activity.' + b.name}
    reduced={reduced}
    onOpenTask={id => act('details', {id})}
    onAssign={assign}
    selected={selected}
    onRole={role}
   />
  </div>
 )
}

const toolTitles: Record<string, string> = {
 palette: 'Search and bookmarks',
 templateSave: 'Save workflow',
 templates: 'Workflow templates',
 manage: 'Manage nodes'
}
function Shell() {
 const {view, b, selected} = useOrbit()
 const task = b.tasks.find((t: TaskNode) => t.id === selected)
 const {reducedMotion} = useAppearance()
 const [draft, edit] = useState<EditState | null>(null)
 const [deployment, deploy] = useState<DeployState | null>(null)
 const {send, notify, showHistory, openContest, select, setView, mission} = useOrbit()
 const [dialog, open] = useState<any>()
 const [suggestion, suggest] = useState('')
 // Lazy mode is remembered on this device. A visit to one place of the full view does not end it.
 const offered = supports(useCompatibility(), 'lazy')
 const [mode, setMode] = useState(() => readPref('mode', 'full', v => v === 'full' || v === 'lazy'))
 const plain = offered && mode === 'lazy'
 function change(next: 'full' | 'lazy') {
  writePref('mode', next)
  setMode(next)
 }
 const act = async (action: string, info: any = {}) => {
  const t = b.tasks.find((t: TaskNode) => t.id === info.id)
  switch (action) {
   // An explicit details request also opens the task panel on narrow screens.
   case 'details':
    mission.current.showDetails = true
    select(info.id)
    setView('chat')
    return
   case 'new':
    edit({...info, kind: info.kind || 'task'})
    return
   case 'edit':
    edit({id: info.id})
    return
   case 'run':
   case 'deploy':
   case 'assign':
    if (planningOnly(b)) {
     notify(verificationHint(b))
     return
    }
    if (t?.kind === 'verification') {
     if (await ask({title: 'Run verification?', body: 'Runs the configured check on a clean copy of ' + b.name + '.', confirmLabel: 'Run check'}))
      await send('graph', {action: 'verify', id: t.id})
    } else deploy({id: t?.id || '', profile: t?.profile || 'Developer'})
    return
   case 'approve': {
    if (!t) return
    const verb = t.status === 'Succeeded' ? 'Reopen' : t.kind === 'decision' ? 'Approve' : 'Complete'
    if (await ask({title: verb + ' ' + t.title + '?', body: 'Queued work may continue.', confirmLabel: verb}))
     await send('graph', {action: t.status === 'Succeeded' ? 'reopen' : 'complete', id: t.id})
    return
   }
   case 'archive':
   case 'completed':
   case 'fresh': {
    if (action === 'archive' && !t) return
    const question =
     action === 'fresh'
      ? {title: 'Start a new conversation?', body: 'This conversation is saved in History before the new one starts.', confirmLabel: 'Start new conversation'}
      : action === 'completed'
        ? {title: 'Archive completed tasks?', body: 'Pinned and active work will stay visible.', confirmLabel: 'Archive completed'}
        : {title: 'Archive this node?', body: t.title + ' moves to History, where you can restore it.', confirmLabel: 'Archive'}
    if (!(await ask(question))) return
    const result = await send('archive', action === 'archive' ? {action: 'archiveTask', id: t.id} : {action})
    if (result) {
     select(null)
     if (action === 'fresh') {
      suggest('')
      setView('chat')
     }
     notify(action === 'completed' ? result.count + ' completed tasks archived' : action === 'fresh' ? 'New conversation started' : 'Archived in History')
    }
    return
   }
   case 'delete':
    if (!t) return
    if (studio) {
     if (await ask({title: 'Archive this node?', body: 'You can restore it in History. Permanent deletion is available on the PC.', confirmLabel: 'Archive'}))
      await send('archive', {action: 'archiveTask', id: t.id})
     return
    }
    if (
     (await ask({
      title: 'Permanently remove this node?',
      body: t.title + ' will be deleted. Archive it instead to keep a restorable copy.',
      confirmLabel: 'Delete permanently',
      danger: true
     })) &&
     (await send('remove', {id: t.id}))
    )
     select(null)
    return
   case 'history':
    showHistory(t ? 'tasks' : 'conversations', t?.id)
    return
   case 'changes': {
    if (t?.contest?.attempts) {
     openContest(t.id)
     return
    }
    const run = b.runs.find((r: RunInfo) => r.task === info.id && r.role === 'Builder' && !notPicked(r) && (r.merge || r.commit || r.files))
    if (run) showHistory('changes', run.id)
    else showHistory('changes', '', t?.title?.slice(0, 200))
    return
   }
   case 'coordinatorSettings':
   case 'manage':
   case 'templates':
   case 'templateSave':
   case 'palette':
    open({...info, action})
    return
   case 'progress':
    setView('timeline')
    return
   case 'suggest':
   case 'roadmap':
    if (planningOnly(b)) {
     notify(verificationHint(b))
     return
    }
    select(null)
    setView('chat')
    suggest(
     'Review the current work and suggest a roadmap of 2 to 5 milestones. Return only milestone steps with kind "milestone". Use existing task dependencies when useful. Leave dates empty unless I have given a target date. Do not start work.'
    )
    return
  }
 }
 useEffect(() => {
  const request = (e: any) => act(e.detail.action, e.detail)
  const key = (e: KeyboardEvent) => {
   if (!plain && (e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k' && !document.querySelector('dialog[open]')) {
    e.preventDefault()
    open({action: 'palette'})
   }
  }
  window.addEventListener('orbit-action', request)
  window.addEventListener('keydown', key)
  return () => {
   window.removeEventListener('orbit-action', request)
   window.removeEventListener('keydown', key)
  }
 })
 // Switching projects closes the open dialogs and drops the chat suggestion. The project of the
 // last reset is remembered, so the reset runs on mount and once per project change.
 const shownBoard = useRef<string | null>(null)
 useEffect(() => {
  if (shownBoard.current === b.name) return
  shownBoard.current = b.name
  edit(null)
  deploy(null)
  open(null)
  suggest('')
 }, [b.name])
 return (
  <MotionConfig reducedMotion={reducedMotion ? 'always' : 'user'}>
   <div className={plain ? 'orbit lazy' : 'orbit'}>
    <AddProject />
    {plain ? (
     <LazyShell
      confirm={ask}
      key={b.name}
      full={view => {
       if (view) {
        setView(view)
        setMode('full')
       } else change('full')
      }}
     />
    ) : (
     <>
      <Topbar onNew={() => edit({})} lazy={offered ? () => change('lazy') : undefined} />
      <Rail onSearch={() => action('palette')} />
      <div key={b.name} className="section-shell">
       <BackupWarning />
       {/* Other sections keep their tab row. Map, Task Board and Chat carry the view switcher in their own bar. */}
       <SectionTabs />
       {/* With a tab row, main is that row's tabpanel. The view switcher sits inside main, so there it
          is a plain landmark named after the current view. */}
       <main
        id="section-panel"
        key={view}
        className={view === 'map' ? 'workspace' : 'extras'}
        {...(headerSwitcher(sectionFor(view))
         ? {'aria-label': sectionFor(view).tabs.find(tab => tab.view === view)?.label}
         : {role: 'tabpanel', 'aria-labelledby': 'tab-' + view})}>
        {view === 'map' ? (
         <Workspace edit={edit} deploy={deploy} act={act} reduced={reducedMotion} />
        ) : view === 'chat' ? (
         <MissionChat
          key={b.sessionId || 'initial'}
          settings={CoordinatorSettings}
          suggestion={suggestion}
          reset={suggest}
          act={act}
          confirm={ask}
          policy={policy(b)}
          details={task && <Details task={task} edit={edit} deploy={deploy} />}
         />
        ) : (
         <>
          {view === 'tasks' && <BoardBar />}
          <Extras />
         </>
        )}
       </main>
      </div>
     </>
    )}
    <ConfirmHost />
    {dialog?.action === 'coordinatorSettings' ? (
     <CoordinatorDialog key={b.name} close={() => open(null)} />
    ) : (
     dialog && (
      <Modal id="workspace-tools" title={toolTitles[dialog.action]} close={() => open(null)}>
       <LazyTools dialog={dialog} act={act} close={() => open(null)} />
      </Modal>
     )
    )}
    {draft && <Editor draft={draft} close={() => edit(null)} />}
    {deployment && <Deployment draft={deployment} close={() => deploy(null)} />}
   </div>
  </MotionConfig>
 )
}
startDesktop(() =>
 createRoot(document.getElementById('root')!).render(
  <Provider>
   <Shell />
  </Provider>
 )
)
