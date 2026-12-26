import {useCallback, useEffect, useLayoutEffect, useRef, useState, type ComponentProps, type FormEvent, type ReactNode} from 'react'
import {
 Activity,
 ArrowLeft,
 ArrowUp,
 Bot,
 CheckCircle2,
 ChevronRight,
 CircleDashed,
 FileText,
 History,
 ListChecks,
 MessageSquarePlus,
 Network,
 Orbit,
 PanelRight,
 PanelRightClose,
 Search,
 ShieldCheck,
 Users,
 X
} from 'lucide-react'
import {useCompatibility, useOrbit, verificationHint} from '../../app/client'
import {studio} from '../../../integrations/remote/studio'
import {ConversationFeed} from './ConversationFeed'
import {chatRequest, spoken} from '../../shared/chat-request'
import {chatStyleOf, type ChatStyle} from '../../shared/chat-style'
import {contestPaused, workerOf, type ShownContest} from '../../shared/contest'
import {taskLine} from '../../shared/task-line'
import {supports} from '../../shared/contract'
import Orb from '../../components/Globe'
import {globeWorkers} from '../../components/planet'
import {useAppearance} from '../settings/Appearance'
import {ViewSwitcher} from '../../app/Navigation'
import {StateBlock, Tooltip, useUndoToast} from '../../components/ui-kit'
import {readPref, writePref} from '../../shared/ui-prefs'
import './mission-chat.css'

type Confirm = (options: {title: string; body: ReactNode; confirmLabel: string; danger?: boolean}) => Promise<boolean>
// The board as this view reads it. useOrbit() is untyped, so the shape is stated here, built on the
// conversation feed's board so the two stay compatible. Runs add the worker details shown here.
type FeedBoard = ComponentProps<typeof ConversationFeed>['b']
type Task = FeedBoard['tasks'][number] & {contest?: ShownContest}
type Run = FeedBoard['runs'][number] & {
 profile: string
 phase?: string
 task?: string
 contest?: string
 parentRun?: string
 attempt?: number
}
type Board = Omit<FeedBoard, 'runs' | 'tasks'> & {
 tasks: Task[]
 runs: Run[]
 canRun?: boolean
 mode?: string
 paused?: boolean
 publishing?: {enabled?: boolean; deploy?: boolean}
}
// Whether the task details panel is open, remembered per project. Only explicit toggles are saved.
const panelKey = (board: string) => 'chat.details.' + board
const wide = () => window.innerWidth > 1000

const starters = [
 ['Explore this project', 'Summarize this project and explain where to start.', Search],
 ['Plan a new feature', 'Plan the following feature and identify which tasks can run in parallel. ', Network],
 ['Review recent changes', 'Review recent changes and summarize any risks.', ShieldCheck]
] as const
const worker = (r: Run) => r.live && !r.parentRun && r.task && ['Builder', 'Researcher', 'Reviewer'].includes(r.role)
const recipient = (r: Run) => ({run: r.id, attempt: r.attempt || 1})
const targetKey = (r: Run) => r.id + '@' + (r.attempt || 1)
const review = (task: Task) => ['Needs review', 'Blocked', 'Failed', 'Awaiting approval', 'Interrupted'].includes(task.status)
// A step whose attempts stand still in a paused queue waits there, whatever its stored status says.
const atWork = (task: Task, b: Board) => task.status === 'Running' && !contestPaused(task, b.paused)

function WorkList({show, focus}: {show: (id: string) => void; focus: (r?: Run) => void}) {
 const orbit = useOrbit()
 const b: Board = orbit.b
 const {openRun, setView} = orbit
 const active = b.runs.filter(worker)
 const [filter, search] = useState('')
 const tasks = b.tasks.filter(t => !['note', 'group'].includes(t.kind ?? ''))
 const done = tasks.filter(t => t.status === 'Succeeded').length
 const todo = tasks.filter(t => t.status === 'Planned' && !b.auto.includes(t.id)).length
 const ordered = [...b.tasks].reverse().sort((a, c) => rank(a) - rank(c))
 function rank(t: Task) {
  return atWork(t, b) ? 0 : review(t) ? 1 : b.auto.includes(t.id) ? 2 : t.status === 'Planned' ? 3 : 4
 }
 const visible = ordered.filter(t => (t.title + ' ' + t.profile).toLowerCase().includes(filter.toLowerCase()))
 return (
  <div className="mc-work">
   <div className="mc-progress">
    <div className="row">
     <b className="space">Project tasks</b>
     <strong>
      {done} / {tasks.length}
     </strong>
    </div>
    <div className="mc-track" aria-hidden="true">
     {tasks.map(t => (
      <i key={t.id} data-tone={t.status === 'Succeeded' ? 'done' : atWork(t, b) ? 'active' : review(t) ? 'attention' : ''} />
     ))}
    </div>
    <div className="row">
     <span>{todo} planned</span>
     <span>{b.auto.length} queued</span>
     <span>{tasks.filter(t => atWork(t, b)).length} running</span>
     {tasks.some(review) && (
      <button className="gold ghost" onClick={() => setView('attention')}>
       Needs review
      </button>
     )}
    </div>
   </div>
   <div className="mc-workers">
    <h3 className="row">
     <Activity />
     Active agents
     <span className="space" />
     {active.length}
    </h3>
    {active.map(r => (
     <div key={r.id} className="row">
      <button className="ghost space" onClick={() => openRun(r.id)}>
       <i className="mc-pulse" />
       <span className="truncate">{workerOf(r)}</span>
       <small className="truncate">{r.phase}</small>
      </button>
      <Tooltip content={'Message ' + workerOf(r)} align="end">
       <button className="icon" aria-label={'Message ' + workerOf(r)} onClick={() => focus(r)}>
        <MessageSquarePlus />
       </button>
      </Tooltip>
     </div>
    ))}
    {!active.length && <small>Agents appear here as work starts.</small>}
   </div>
   <label className="mc-search">
    <Search />
    <input type="search" aria-label="Find a task" placeholder="Find a task or agent" value={filter} onChange={e => search(e.target.value)} />
   </label>
   <div className="mc-list">
    {visible.map(t => (
     <button type="button" className="ghost" key={t.id} onClick={() => show(t.id)}>
      {t.status === 'Succeeded' ? (
       <CheckCircle2 className="green" />
      ) : atWork(t, b) ? (
       <Activity className="blue" />
      ) : (
       <CircleDashed className={review(t) ? 'gold' : ''} />
      )}
      <span>
       <b>{t.title}</b>
       <small>
        {taskLine(t, b, Date.now()).text}
        {t.profile ? ' · ' + t.profile : ''}
       </small>
      </span>
      <ChevronRight />
     </button>
    ))}
    {!visible.length &&
     (filter ? (
      <StateBlock
       kind="empty"
       className="mc-state"
       title="No matching tasks."
       detail="Try another title or agent name."
       action={{label: 'Clear search', run: () => search('')}}
      />
     ) : (
      <StateBlock kind="empty" className="mc-state" title="No tasks yet" detail="Ask for a plan to see its steps here." />
     ))}
   </div>
  </div>
 )
}

const answerStyles: [ChatStyle, string][] = [
 ['simple', 'Simple'],
 ['technical', 'Technical']
]
// How the coordinator words its answers. One choice for every project, kept by the engine.
function AnswerStyle() {
 const {db, online, send} = useOrbit()
 const status = useCompatibility()
 const saved = chatStyleOf(db.chatStyle)
 // A new choice shows at once. It gives way when the engine reports a change or refuses it.
 const [shown, show] = useState({saved, style: saved})
 if (shown.saved !== saved) show({saved, style: saved})
 if (!supports(status, 'chatStyle')) return null
 async function save(style: ChatStyle) {
  show({saved, style})
  if (!(await send('chatStyle', {style}))) show({saved, style: saved})
 }
 return (
  <div
   role="radiogroup"
   className="mc-style"
   aria-label="Answer style"
   title="How the coordinator writes its answers in every project. Simple uses everyday words. Technical names files and commands.">
   {answerStyles.map(([style, label]) => (
    <label key={style}>
     <input type="radio" name="answer-style" checked={shown.style === style} disabled={!online} onChange={() => save(style)} />
     {label}
    </label>
   ))}
  </div>
 )
}

export default function MissionChat({
 settings: Settings,
 details,
 suggestion,
 reset,
 act,
 policy,
 confirm
}: {
 settings: any
 details: ReactNode
 suggestion: string
 reset: (s: string) => void
 act: (action: string, info?: any) => void
 policy: string
 confirm: Confirm
}) {
 const orbit = useOrbit()
 const b: Board = orbit.b
 const {online, send, mission, selected, select, setView, openRun} = orbit
 const {reducedMotion} = useAppearance()
 const key = b.sessionId || 'initial'
 const [text, setText] = useState<string>(mission.current.drafts?.[key] || '')
 const [busy, working] = useState(false)
 const [saving, setSaving] = useState(false)
 const [auto, setAuto] = useState(false)
 const [filter, search] = useState('')
 const [searching, toggleSearch] = useState(false)
 const [target, route] = useState('')
 // Above 1000px the panel sits beside the chat: it opens for a selected task, otherwise it follows
 // this project's remembered preference. On narrower screens it covers the conversation, so Chat
 // starts with the composer visible unless task details were explicitly requested (showDetails).
 const [panel, setPanel] = useState(() =>
  wide() ? !!selected || readPref<boolean>(panelKey(b.name), true, v => typeof v === 'boolean') : !!mission.current.showDetails && !!selected
 )
 // The request is used once, including when Chat is already open.
 useEffect(() => {
  if (!mission.current.showDetails) return
  mission.current.showDetails = false
  if (selected) setPanel(true)
 })
 const toast = useUndoToast()
 const input = useRef<HTMLTextAreaElement>(null)
 const chat = b.runs.find(r => r.live && r.role === 'Coordinator')
 const workers = b.runs.filter(worker)
 const locked = studio && b.canRun === false
 const step = b.tasks.find(t => t.id === selected)
 const proposal = b.chat.findLast(m => m.planIds?.length)
 // The question below the newest message already offers to start its plan.
 const pending =
  !b.chat.at(-1)?.offer &&
  proposal?.planIds?.some(id =>
   b.tasks.some(t => t.id === id && t.status === 'Planned' && (!t.kind || ['task', 'verification'].includes(t.kind)) && !b.auto.includes(id))
  )
 const destinations = target === 'all' ? workers : workers.filter(r => targetKey(r) === target)
 const unavailable = !!target && !destinations.length
 const header = chatRequest('', destinations.map(recipient))
 const max = Math.min(12000, (studio ? 6000 : 13500) - header.length)
 // The engine understands a few words by itself, so they also work while the coordinator thinks.
 const talks = supports(useCompatibility(), 'talk')
 const command = !target && talks && !!spoken(text)
 const disabled = busy || saving || locked || !online || unavailable || (!!chat && !target && !command)
 const publish = b.publishing?.enabled ? (b.publishing.deploy ? 'Push & deploy' : 'Push to GitHub') : ''
 const mode = b.mode === 'verified' ? 'Verified merge' : b.mode === 'manual' ? 'Manual approval' : 'Automatic merge'
 function show(id: string) {
  select(id)
  setPanel(true)
 }
 // A deliberate show or hide on a wide screen becomes this project's default for the details
 // panel. Toggles on a phone never change the desktop default.
 function togglePanel(open: boolean) {
  setPanel(open)
  if (wide()) writePref(panelKey(b.name), open)
 }
 // Reads only state setters and refs, so it keeps one identity while Chat is open.
 const frame = useRef(0)
 const focus = useCallback((r?: Run) => {
  route(r ? targetKey(r) : '')
  if (window.innerWidth <= 1000) setPanel(false)
  frame.current = requestAnimationFrame(() => input.current?.focus())
 }, [])
 // A focus still waiting for the next frame is dropped when Chat closes.
 useEffect(() => () => cancelAnimationFrame(frame.current), [])
 // The newest message at the time of the last change, so that a yes never answers a question that came later.
 const seen = useRef<number | undefined>(undefined)
 function draft(value: string) {
  setText(value)
  seen.current = b.chat.at(-1)?.time
  mission.current.drafts ??= {}
  mission.current.drafts[key] = value
 }
 // The effects below run only when a suggestion arrives or once on mount, never while the owner
 // types. They read the values of the render they run for from here, as their closures did.
 const latest = useRef({text, draft, toast, reset, mission})
 useLayoutEffect(() => {
  latest.current = {text, draft, toast, reset, mission}
 })
 // A suggested request replaces the draft right away. The previous draft stays on this
 // device, so the toast can restore it without asking first.
 useEffect(() => {
  if (!suggestion) return
  const {text: previous, draft, toast, reset} = latest.current
  setAuto(false)
  draft(suggestion)
  focus()
  if (previous.trim() && previous !== suggestion)
   toast.show({
    message: 'Draft replaced with a milestone request.',
    undo: () => {
     draft(previous)
     focus()
    }
   })
  reset('')
 }, [suggestion, focus])
 // Fit the composer to each new text, including drafts set without typing.
 const sized = useRef<string | null>(null)
 useLayoutEffect(() => {
  const el = input.current
  if (el && sized.current !== text) {
   sized.current = text
   el.style.height = 'auto'
   el.style.height = Math.min(el.scrollHeight + 2, 155) + 'px'
  }
 }, [text])
 useEffect(() => {
  const {mission} = latest.current
  if (mission.current.focusChat) {
   mission.current.focusChat = false
   focus()
  }
 }, [focus])
 async function submit(e: FormEvent<HTMLFormElement>) {
  e.preventDefault()
  if (disabled || !text.trim() || text.length > max) return
  // With this confirmation a new proposal from this message starts at once. Without it the coordinator asks first.
  const start = auto && !target && !command
  if (
   start &&
   !(await confirm({
    title: 'Start the proposed plan automatically?',
    body: 'Start the proposed plan automatically in ' + b.name + '? ' + policy,
    confirmLabel: 'Send and start'
   }))
  )
   return
  working(true)
  try {
   if (await send('chat', {text: header + text.trim(), auto: !!start, seen: seen.current})) {
    draft('')
    search('')
    toggleSearch(false)
    route('')
   }
  } finally {
   working(false)
  }
 }
 async function reply(text: string, seen: number | undefined) {
  working(true)
  try {
   await send('chat', {text, seen})
  } finally {
   working(false)
  }
 }
 return (
  <div className="mc-shell" data-panel={panel}>
   <div className="mc-main">
    <div className="mc-top row">
     <ViewSwitcher />
     <span className="mc-logo">
      <Orbit />
     </span>
     <h1 className="truncate">Coordinator</h1>
     <div className="space" />
     <Tooltip content="Search conversation" side="bottom">
      <button
       className="icon"
       aria-label="Search conversation"
       aria-pressed={searching}
       onClick={() => {
        toggleSearch(!searching)
        search('')
       }}>
       <Search />
      </button>
     </Tooltip>
     <button className="ghost" title="History" onClick={() => act('history')}>
      <History />
      <span>History</span>
     </button>
     <button className="ghost" title="New conversation" onClick={() => act('fresh')} disabled={busy || !!chat}>
      <MessageSquarePlus />
      <span>New conversation</span>
     </button>
     <button className="mc-toggle" title={panel ? 'Hide task details' : 'Show task details'} aria-expanded={panel} onClick={() => togglePanel(!panel)}>
      {panel ? <PanelRightClose /> : <PanelRight />}
      <span>Task details</span>
     </button>
    </div>
    {searching && (
     <div className="mc-find row">
      <Search />
      <input
       autoFocus
       className="space"
       value={filter}
       onChange={e => search(e.target.value)}
       onKeyDown={e => {
        if (e.key === 'Escape') {
         search('')
         toggleSearch(false)
        }
       }}
       type="search"
       placeholder="Search this conversation"
       aria-label="Search this conversation"
      />
      <Tooltip content="Close search" side="bottom" align="end">
       <button
        className="icon"
        aria-label="Close search"
        onClick={() => {
         search('')
         toggleSearch(false)
        }}>
        <X />
       </button>
      </Tooltip>
     </div>
    )}
    {b.chat.length || chat || searching ? (
     <ConversationFeed b={b} onTask={show} query={filter} onRun={openRun} onAnswer={busy || locked || !online ? undefined : reply} />
    ) : (
     <div className="mc-intro">
      <div>
       <Orb planning={false} workers={globeWorkers(b.runs)} reduced={reducedMotion} />
       <small className="mc-project">{b.name}</small>
       <h2>What should we build?</h2>
       <p>Ask a question, plan a change or guide a running agent.</p>
       <div className="mc-starters">
        {starters.map(([label, copy, Icon]) => (
         <button
          key={label}
          disabled={locked}
          onClick={() => {
           draft(copy)
           focus()
          }}>
          <Icon />
          {label}
         </button>
        ))}
       </div>
      </div>
     </div>
    )}
    <form id="chat" onSubmit={submit}>
     {locked && (
      <div className="row gold mc-notice">
       <span className="space">{verificationHint(b)}</span>
       <button type="button" id="verification-chat" onClick={() => setView('settings')}>
        Open verification settings
       </button>
      </div>
     )}
     {!locked && pending && !target && !chat && (
      <div className="mc-notice row">
       <ListChecks />
       <span className="space">
        {talks ? 'Planned tasks are waiting. Say “start”, or look at them first.' : 'Review planned tasks on the map before starting them.'}
       </span>
       <button type="button" className="ghost" onClick={() => setView('map')}>
        Review on Map
       </button>
      </div>
     )}
     <div className="mc-composer">
      <textarea
       id="message"
       rows={2}
       ref={input}
       aria-label="Message"
       value={text}
       onChange={e => draft(e.target.value)}
       disabled={busy || locked}
       maxLength={max}
       placeholder={
        target
         ? 'What should the selected agents change?'
         : talks
           ? 'Say what you want, or just “start”, “pause” or “status”…'
           : 'Ask the coordinator or give instructions…'
       }
       onKeyDown={e => {
        if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
         e.preventDefault()
         e.currentTarget.form?.requestSubmit()
        }
       }}
      />
      <div className="mc-actions row">
       <label className="mc-target" title="Send to the coordinator or guide specific agents">
        {target ? <Users /> : <Bot />}
        <select aria-label="Message recipient" value={target} onChange={e => route(e.target.value)} disabled={busy || locked}>
         <option value="">Coordinator</option>
         {!!workers.length && <option value="all">All active agents ({workers.length})</option>}
         {workers.map(r => (
          <option key={r.id} value={targetKey(r)}>
           {workerOf(r)} · {b.tasks.find(t => t.id === r.task)?.title}
          </option>
         ))}
         {unavailable && <option value={target}>Run finished</option>}
        </select>
       </label>
       {!target && <AnswerStyle />}
       <div className="space" />
       {!target && <Settings locked={busy || locked || !!chat} onPending={setSaving} />}
       {target && <small>{unavailable ? 'Choose another recipient.' : 'Guidance only'}</small>}
       <Tooltip content="Send message" align="end">
        <button className="primary icon" aria-label="Send message" disabled={disabled || !text.trim() || text.length > max}>
         <ArrowUp />
        </button>
       </Tooltip>
      </div>
     </div>
     <div className="mc-foot row">
      {!target ? (
       <label className="row" title="Start new proposals immediately after confirmation">
        <input type="checkbox" disabled={locked || busy} checked={auto} onChange={e => setAuto(e.target.checked)} />
        Start proposed tasks automatically
       </label>
      ) : (
       <small>Live where supported. Other agents get a follow-up before integration.</small>
      )}
      <span className="space" />
      {text.length > max ? (
       <small className="gold">Shorten by {text.length - max} characters</small>
      ) : chat && !target ? (
       <small>{talks ? 'Thinking. You can still say “stop” or “status”.' : 'Waiting for coordinator…'}</small>
      ) : (
       <small title={policy}>
        {mode}
        {publish ? ' · ' + publish : ''}
       </small>
      )}
     </div>
    </form>
   </div>
   {panel && (
    <aside id="inspector" aria-label="Task details">
     <div className="mc-side-title row">
      {step ? (
       <button className="ghost" onClick={() => select(null)}>
        <ArrowLeft />
        All tasks
       </button>
      ) : (
       <h2 className="row">
        <FileText />
        Task details
       </h2>
      )}
      <span className="space" />
      {step && workers.some(r => r.task === step.id) && (
       <button className="ghost" onClick={() => focus(workers.find(r => r.task === step.id))}>
        <MessageSquarePlus />
        Guide
       </button>
      )}
      <Tooltip content="Close task details" side="bottom" align="end">
       <button className="icon" aria-label="Close task details" onClick={() => togglePanel(false)}>
        <X />
       </button>
      </Tooltip>
     </div>
     {step ? details : <WorkList show={show} focus={focus} />}
    </aside>
   )}
   {toast.region}
  </div>
 )
}
