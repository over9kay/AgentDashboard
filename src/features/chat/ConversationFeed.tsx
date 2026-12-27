import {memo, useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode} from 'react'
import {
 ArrowDown,
 Check,
 ChevronRight,
 Circle,
 CircleAlert,
 CircleCheck,
 Clock3,
 Copy,
 CornerDownRight,
 Flag,
 Layers,
 LoaderCircle,
 Orbit,
 Send
} from 'lucide-react'
import type {GuidanceReceipt} from '../../../engine/coordinator/guidance'
import {sender} from '../../shared/schedule-text'
import {Waiting, type Waits} from './Waiting'
import './conversation-feed.css'

type Message = {who: string; text: string; time?: number; job?: string; planIds?: string[]; receipts?: GuidanceReceipt[]; offer?: unknown}
type Step = {id: string; title: string; status: string; profile: string; kind?: string; depends?: string[]}
type Board = {
 name: string
 sessionId?: string
 chat: Message[]
 waiting?: Waits
 tasks: Step[]
 auto: string[]
 runs: {id: string; live: boolean; role: string}[]
}
type Props = {
 b: Board
 onTask: (id: string) => void
 onRun?: (id: string) => void
 query: string
 /** Answers the question of the newest message. Missing while nothing can be sent. */
 onAnswer?: (text: string, seen: number | undefined) => void
 /** Only what was said, for lazy mode. No names, times, plans or answers, because its card shows the open question. */
 plain?: boolean
 /** The question the card shows, so that the newest message does not say it a second time. */
 asked?: string
 /** What follows the newest message. */
 children?: ReactNode
}
const clock = new Intl.DateTimeFormat(undefined, {hour: '2-digit', minute: '2-digit'})
const date = new Intl.DateTimeFormat(undefined, {day: 'numeric', month: 'short', year: 'numeric'})
const dateLabel = (at = 0) => (at > 0 && Number.isFinite(new Date(at).getTime()) ? date.format(at) : '')

function highlight(value: string, query: string) {
 if (!query) return value
 const escaped = query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
 // Matches are never empty, so where each one starts in the text identifies it.
 let offset = 0
 return value.split(new RegExp('(' + escaped + ')', 'ig')).map((s, i) => {
  const at = offset
  offset += s.length
  return i % 2 ? <mark key={at}>{s}</mark> : s
 })
}

// Keep file paths, URLs and HTML inert. The only interactive links open local
// task or run IDs supplied separately by the engine.
function inline(value: string, query: string) {
 const result: ReactNode[] = []
 let offset = 0
 for (const m of value.matchAll(/\*\*([^*\n]+)\*\*|`([^`\n]+)`/g)) {
  result.push(
   highlight(value.slice(offset, m.index), query),
   m[1] ? <strong key={m.index}>{highlight(m[1], query)}</strong> : <code key={m.index}>{highlight(m[2], query)}</code>
  )
  offset = m.index + m[0].length
 }
 return [...result, highlight(value.slice(offset), query)]
}

const bullet = /^\s*(?:(\d{1,5})[.)]|[-*+])\s+(.+)$/
const heading = /^#{1,6}\s+(.+)$/
const fence = /^\s*```/
const Body = memo(function Body({text, query, owner}: {text: string; query: string; owner: boolean}) {
 if (owner) return <p className="cf-bubble">{highlight(text, query)}</p>
 const blocks: ReactNode[] = []
 const lines = text.split(/\r?\n/)
 for (let i = 0; i < lines.length; ) {
  const key = i,
   line = lines[i++]
  if (!line.trim()) continue
  if (fence.test(line)) {
   const start = i
   while (i < lines.length && !fence.test(lines[i])) i++
   blocks.push(
    <pre key={key}>
     <code>{highlight(lines.slice(start, i).join('\n'), query)}</code>
    </pre>
   )
   i++
   continue
  }
  const title = line.match(heading)
  if (title) {
   blocks.push(<h3 key={key}>{inline(title[1], query)}</h3>)
   continue
  }
  const item = line.match(bullet)
  if (item) {
   const children = [<li key={key}>{inline(item[2], query)}</li>]
   while (i < lines.length) {
    const next = lines[i].match(bullet)
    if (!next || !!next[1] !== !!item[1]) break
    children.push(<li key={i++}>{inline(next[2], query)}</li>)
   }
   blocks.push(
    item[1] ? (
     <ol key={key} start={Number(item[1])}>
      {children}
     </ol>
    ) : (
     <ul key={key}>{children}</ul>
    )
   )
   continue
  }
  while (i < lines.length && lines[i].trim() && !fence.test(lines[i]) && !heading.test(lines[i]) && !bullet.test(lines[i])) i++
  blocks.push(<p key={key}>{inline(lines.slice(key, i).join('\n'), query)}</p>)
 }
 return <div className="cf-body">{blocks}</div>
})

function CopyMessage({text}: {text: string}) {
 const [notice, setNotice] = useState('')
 useEffect(() => {
  if (!notice) return
  const t = setTimeout(() => setNotice(''), 2500)
  return () => clearTimeout(t)
 }, [notice])
 async function copy() {
  try {
   await navigator.clipboard.writeText(text)
   setNotice('Copied')
  } catch {
   setNotice('Select text to copy')
  }
 }
 return (
  <button type="button" className="cf-copy ghost" onClick={copy} aria-label="Copy message" title="Copy message">
   {notice === 'Copied' ? <Check /> : <Copy />}
   <span role="status">{notice}</span>
  </button>
 )
}

// ids[index] is the plan ID behind steps[index], including steps whose task is unavailable.
function Plan({ids, steps, queue, onTask, query}: {ids: string[]; steps: (Step | undefined)[]; queue: Set<string>; onTask: Props['onTask']; query: string}) {
 const complete = steps.filter(t => t?.status === 'Succeeded').length
 return (
  <section className="cf-plan" aria-label="Plan progress">
   <div className="cf-summary">
    <Layers />
    Plan
    <span>
     {complete} of {steps.length} complete
    </span>
   </div>
   {steps.map((t, index) => {
    if (!t)
     return (
      <div key={ids[index]} className="cf-step">
       <Circle />
       Step {index + 1} unavailable
      </div>
     )
    const status = t.status === 'Planned' && queue.has(t.id) ? 'Queued' : t.status
    const done = status === 'Succeeded',
     busy = status === 'Running'
    const tone = done
     ? 'done'
     : busy
       ? 'active'
       : status === 'Failed'
         ? 'error'
         : ['Retrying', 'Blocked', 'Needs review', 'Awaiting approval', 'Interrupted'].includes(status)
           ? 'attention'
           : ''
    const Icon = done ? CircleCheck : busy ? LoaderCircle : tone ? CircleAlert : t.kind === 'milestone' ? Flag : Circle
    const previous = (t.depends || []).map(id => steps.findIndex(s => s?.id === id) + 1).filter(Boolean)
    return (
     <button type="button" key={t.id} className="cf-step" data-state={tone} onClick={() => onTask(t.id)}>
      <Icon className={busy ? 'spinning' : ''} />
      <span className="cf-task">
       <span>{highlight(t.title, query)}</span>
       <small>
        {index + 1} · {t.kind === 'milestone' ? 'Milestone' : t.profile}
        {previous.length > 0 && (
         <>
          <CornerDownRight />
          After {previous.join(', ')}
         </>
        )}
       </small>
      </span>
      <span className="cf-status">{status}</span>
      <ChevronRight />
     </button>
    )
   })}
  </section>
 )
}

function Receipts({items, tasks, onTask}: {items: GuidanceReceipt[]; tasks: Map<string, Step>; onTask: Props['onTask']}) {
 const delivered = items.filter(r => r.status === 'sent').length
 return (
  <section className="cf-receipts" aria-label="Guidance delivery">
   <div className="cf-summary">
    <Send />
    Guidance
    <span>
     {delivered} of {items.length} sent
    </span>
   </div>
   {items.map(r => {
    const sent = r.status === 'sent',
     queued = r.status === 'queued',
     task = tasks.get(r.task)
    return (
     <div className="cf-receipt" key={r.run} data-state={sent ? 'done' : queued ? 'active' : 'attention'}>
      {sent ? <CircleCheck /> : queued ? <Clock3 /> : <CircleAlert />}
      <div className="cf-task">
       {task ? (
        <button type="button" className="ghost" onClick={() => onTask(task.id)}>
         {r.profile} · {task.title}
        </button>
       ) : (
        r.profile
       )}
       {(r.reason || queued) && <small>{r.reason || 'Waiting for the next turn'}</small>}
      </div>
      <span className="cf-status">{sent ? 'Sent' : queued ? 'Queued' : r.status === 'unsupported' ? 'Unsupported' : 'Failed'}</span>
     </div>
    )
   })}
  </section>
 )
}

// Who got the owner's words, in one line for each agent.
function PlainReceipts({items, tasks}: {items: GuidanceReceipt[]; tasks: Map<string, Step>}) {
 return (
  <ul className="cf-passed">
   {items.map(r => {
    const title = tasks.get(r.task)?.title ?? r.profile
    return (
     <li key={r.run}>{r.status === 'sent' ? title + ' got it.' : r.status === 'queued' ? title + ' gets it in a moment.' : title + ' did not get it.'}</li>
    )
   })}
  </ul>
 )
}

// Long conversations render only their newest messages. "Show earlier" adds
// older ones in steps while keeping the reader's place.
export const FEED_WINDOW = 120
export const FEED_STEP = 100

// Whether any value differs from the previous call's, compared the way React compares hook
// dependencies, so an effect acts on exactly the values that trigger it.
function changed(previous: {current: unknown[] | null}, next: unknown[]) {
 const prev = previous.current
 previous.current = next
 return !prev || next.some((value, i) => !Object.is(value, prev[i]))
}

export function ConversationFeed({b, onTask, onRun, query, onAnswer, plain = false, asked = '', children}: Props) {
 const feed = useRef<HTMLDivElement>(null)
 const follow = useRef(true)
 const lastTop = useRef(0)
 const [away, setAway] = useState(false)
 const coordinator = b.runs.find(r => r.live && r.role === 'Coordinator')
 const tasks = new Map(b.tasks.map(t => [t.id, t]))
 const queue = new Set<string>(b.auto)
 const needle = query.trim().toLowerCase()
 const messages = b.chat.filter(
  m => !needle || m.text.toLowerCase().includes(needle) || m.planIds?.some(id => tasks.get(id)?.title.toLowerCase().includes(needle))
 )
 const last = messages.at(-1)
 // The window resets with the project, conversation and search.
 const scope = b.name + '\u0000' + (b.sessionId || '') + '\u0000' + needle
 const [windowed, setWindowed] = useState({scope, limit: FEED_WINDOW})
 if (windowed.scope !== scope) setWindowed({scope, limit: FEED_WINDOW})
 const limit = windowed.scope === scope ? windowed.limit : FEED_WINDOW
 const start = Math.max(0, messages.length - limit)
 const earlier = useRef<HTMLButtonElement>(null)
 const anchor = useRef<{height: number; top: number; focus: boolean; limit: number} | null>(null)
 const counted = useRef({scope, length: messages.length})
 // The limit of the latest commit. The growth below reads it without re-running when it
 // changes; declared first, it is already current when both change in one commit.
 const shown = useRef(limit)
 useLayoutEffect(() => {
  shown.current = limit
 }, [limit])
 // While the reader is scrolled up, new messages extend the window instead of
 // sliding it, so nothing above the reader's place disappears.
 useLayoutEffect(() => {
  const prev = counted.current
  counted.current = {scope, length: messages.length}
  // An anchor saved in the previous scope does not belong to this list.
  if (prev.scope !== scope) anchor.current = null
  const grew = messages.length - prev.length
  if (prev.scope === scope && grew > 0 && !follow.current && messages.length > shown.current) setWindowed({scope, limit: shown.current + grew})
 }, [scope, messages.length])
 // Keep the first previously visible message where it was after earlier ones are added.
 useLayoutEffect(() => {
  const el = feed.current,
   saved = anchor.current
  if (!el || !saved) return
  anchor.current = null
  // An anchor only fits the window it was saved for.
  if (saved.limit !== limit) return
  el.scrollTop = saved.top + el.scrollHeight - saved.height
  lastTop.current = el.scrollTop
  if (saved.focus && !earlier.current) el.focus({preventScroll: true})
 }, [limit])
 function showEarlier() {
  const el = feed.current
  if (!el) return
  // Stay with the older messages instead of following the newest one.
  follow.current = false
  const next = limit + FEED_STEP
  anchor.current = {height: el.scrollHeight, top: el.scrollTop, focus: document.activeElement === earlier.current, limit: next}
  setWindowed({scope, limit: next})
 }
 // Reads only refs and the state setter, so it keeps one identity for the feed's lifetime.
 const jump = useCallback((instant = false) => {
  const el = feed.current
  if (!el) return
  follow.current = true
  setAway(false)
  const reduced = document.documentElement.dataset.orbitMotion === 'reduced' || matchMedia('(prefers-reduced-motion: reduce)').matches
  el.scrollTo({top: el.scrollHeight, behavior: instant || reduced ? 'instant' : 'smooth'})
  lastTop.current = el.scrollTop
 }, [])
 // A new project, conversation or search opens at its newest message.
 const opened = useRef<unknown[] | null>(null)
 useLayoutEffect(() => {
  if (changed(opened, [b.name, b.sessionId, needle])) jump(true)
 }, [b.name, b.sessionId, needle, jump])
 useLayoutEffect(() => {
  // The composer and task inspector can both resize the scrollable pane.
  if (!feed.current) return
  const observer = new ResizeObserver(entries => {
   if (follow.current) jump(entries.some(e => e.target === feed.current))
  })
  observer.observe(feed.current)
  const transcript = feed.current.firstElementChild
  if (transcript) observer.observe(transcript)
  return () => observer.disconnect()
 }, [jump])
 // Follow a new message, a reply that is still streaming and the coordinator activity row.
 const followed = useRef<unknown[] | null>(null)
 useLayoutEffect(() => {
  if (changed(followed, [messages.length, last?.time, last?.text, coordinator?.id, b.waiting?.length]) && follow.current) jump()
 }, [messages.length, last?.time, last?.text, coordinator?.id, b.waiting?.length, jump])
 function scroll() {
  const el = feed.current
  if (!el) return
  // A new reply can increase scrollHeight long before smooth scrolling ends.
  // Continue following until the reader scrolls back up.
  if (el.scrollHeight - el.scrollTop - el.clientHeight < 55) follow.current = true
  else if (el.scrollTop < lastTop.current) follow.current = false
  lastTop.current = el.scrollTop
  setAway(!follow.current)
 }
 return (
  <div className={plain ? 'conversation-feed cf-plain' : 'conversation-feed'}>
   <div className="cf-stream" ref={feed} onScroll={scroll} role="log" aria-label="Conversation" tabIndex={0}>
    <div className="cf-transcript">
     {needle && !messages.length && <p className="cf-empty">No matching messages in this conversation.</p>}
     {start > 0 && (
      <button type="button" ref={earlier} className="cf-earlier ghost" onClick={showEarlier}>
       Show earlier <span>({start.toLocaleString()} more)</span>
      </button>
     )}
     {messages.slice(start).map((m, j) => {
      // Keys and date dividers use the message's position in the whole conversation.
      const i = start + j
      const owner = m.who === 'You'
      const at = Number(m.time),
       day = dateLabel(at)
      if (plain) {
       const text = asked && i === b.chat.length - 1 && m.text.endsWith(asked) ? m.text.slice(0, -asked.length).trim() : m.text
       if (!text && !m.receipts?.length) return null
       return (
        <article key={m.time ? m.time + '-' + i : i} className={owner ? 'cf-message cf-owner' : 'cf-message'}>
         {m.job && <small>{sender(m)}</small>}
         {text && <Body owner={owner} text={text} query="" />}
         {!!m.receipts?.length && <PlainReceipts items={m.receipts} tasks={tasks} />}
        </article>
       )
      }
      return (
       <article key={m.time ? m.time + '-' + i : i} className={owner ? 'cf-message cf-owner' : 'cf-message'}>
        {day && day !== dateLabel(messages[i - 1]?.time) && <div className="cf-date">{day}</div>}
        <div className="cf-meta">
         {!owner && (
          <span className="cf-emblem">
           <Orbit />
          </span>
         )}
         <strong>{sender(m)}</strong>
         {day && <time dateTime={new Date(at).toISOString()}>{clock.format(at)}</time>}
         <CopyMessage text={m.text} />
        </div>
        <Body owner={owner} text={m.text} query={needle} />
        {!!m.planIds?.length && <Plan ids={m.planIds} steps={m.planIds.map(id => tasks.get(id))} queue={queue} onTask={onTask} query={needle} />}
        {!!m.receipts?.length && <Receipts items={m.receipts} tasks={tasks} onTask={onTask} />}
        {!!m.offer && !needle && i === b.chat.length - 1 && (
         <div className="cf-answer">
          {['Yes', 'No'].map(answer => (
           <button type="button" key={answer} className={answer === 'Yes' ? 'primary' : ''} disabled={!onAnswer} onClick={() => onAnswer?.(answer, m.time)}>
            {answer}
           </button>
          ))}
         </div>
        )}
       </article>
      )
     })}
     {coordinator && plain && (
      <div className="cf-thinking" role="status" aria-label="The coordinator is thinking">
       <i />
       <i />
       <i />
      </div>
     )}
     {!needle && !!b.waiting?.length && <Waiting messages={b.waiting} thinking={!!coordinator} onOrder={onAnswer && (text => onAnswer(text, undefined))} />}
     {children}
     {coordinator && !needle && !plain && (
      <button type="button" className="cf-activity ghost" onClick={() => onRun?.(coordinator.id)}>
       <LoaderCircle className="spinning" />
       Coordinator working
       <ChevronRight />
      </button>
     )}
    </div>
   </div>
   {away && (
    <button type="button" className="cf-jump" onClick={() => jump()}>
     <ArrowDown />
     Jump to latest
    </button>
   )}
  </div>
 )
}
