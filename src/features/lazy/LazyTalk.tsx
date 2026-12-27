// Talking to the coordinator. Whatever is sent leaves the text box at once, so the owner can keep talking. If Nexus refuses it,
// the words come back.
import {type FormEvent, type ReactNode, type RefObject, useEffect, useRef, useState} from 'react'
import {ArrowUp, Pause, Play, X} from 'lucide-react'
import {useOrbit, verificationHint} from '../../app/client'
import {studio} from '../../../integrations/remote/studio'
import {chatRequest, spoken} from '../../shared/chat-request.ts'
import {readPref, writePref} from '../../shared/ui-prefs'
import {type Typed, useComposer} from '../chat/composer'
import {ConversationFeed} from '../chat/ConversationFeed'
import type {Ports} from './NeedCard'
import {plainRefusal} from './refusal.ts'

type Message = {who?: string; text: string; time?: number}
type Run = {id: string; task?: string; role?: string; status?: string; main?: boolean; live?: boolean; parentRun?: string; attempt?: number}
type Task = {id: string; title: string; status: string; contest?: unknown}
type Outgoing = Typed & {id: number; before: number; arrived: boolean}

/** What the next message is about, and where it has to go for that. */
export type Topic = {task: string; title: string; change?: string; worker?: {run: string; attempt: number}}
export function topicOf(task: Task, runs: readonly Run[], review: boolean): Topic {
 const own = runs.filter(r => r.task === task.id && !r.parentRun)
 const worker = own.find(r => r.live)
 const change = review && task.status === 'Awaiting approval' && !task.contest && own.find(r => r.main)
 return {
  task: task.id,
  title: task.title,
  ...(change && {change: change.id}),
  ...(worker && {worker: {run: worker.id, attempt: worker.attempt || 1}})
 }
}

const SPOKE = 'lazy.spoke'
const windows = !studio && /win/i.test(navigator.platform)
const isYesNo = (text: string) => ['yes', 'no'].includes(spoken(text)?.say ?? '')

export type Talk = {
 card: ((ports: Pick<Ports, 'say' | 'chatty'>) => ReactNode) | undefined
 /** The question the card shows. Only then a bare yes or no in the text box is an answer to it. */
 asked: string | undefined
 working: boolean
 narrow: boolean
 visible: boolean
 topic: Topic | null
 setTopic: (topic: Topic | null) => void
 box: RefObject<{focus: () => void} | null>
}

export function LazyTalk({card, asked, working, narrow, visible, topic, setTopic, box}: Talk) {
 const {b, online, send} = useOrbit()
 const chat: Message[] = b.chat
 const newest = chat.at(-1)?.time
 const {text, draft, put, typed, input} = useComposer({
  board: b.name,
  conversation: 'lazy',
  chat,
  tallest: () => window.innerHeight * (narrow ? 0.3 : 0.4),
  visible
 })
 const [note, setNote] = useState('')
 const [spoke, setSpoke] = useState(() => readPref<boolean>(SPOKE, false, v => typeof v === 'boolean'))
 const [outgoing, setOutgoing] = useState<Outgoing[]>([])
 const line = useRef<Promise<unknown>>(Promise.resolve())
 const count = useRef(0)
 // Read when a message is sent, which can be long after it was written.
 const latest = useRef(newest)
 latest.current = newest
 const thinking = b.runs.some((r: Run) => r.live && r.role === 'Coordinator')
 const locked = studio && b.canRun === false && !topic?.change
 const header = topic?.worker && !topic.change ? chatRequest('', [topic.worker]) : ''
 const max = Math.min(12000, (studio ? 6000 : 13500) - header.length - 260)

 useEffect(() => {
  box.current = {focus: () => input.current?.focus()}
  return () => {
   box.current = null
  }
 }, [box, input])
 // The cursor is ready, so dictation can begin right away. A phone would open its keyboard over everything.
 useEffect(() => {
  if (!narrow) input.current?.focus({preventScroll: true})
 }, [narrow, input])

 const fresh = (message: {time?: number}, before: number) => (message.time ?? 0) > before
 const shown = outgoing.filter(
  ({text, before, arrived}) =>
   ![...chat.filter(m => m.who === 'You'), ...((b.waiting ?? []) as Message[])].some(m => fresh(m, before) && (arrived || m.text === text))
 )

 function giveBack({text, seen}: Typed) {
  if (!text) return
  const now = typed.current
  put(now.text.trim() ? {text: text + '\n\n' + now.text, seen: seen ?? now.seen} : {text, seen})
 }
 async function deliver(message: Typed & {id: number}, request: (report: (why: string) => void) => Promise<unknown>) {
  const change = (next: Partial<Outgoing>) => setOutgoing(all => all.map(o => (o.id === message.id ? {...o, ...next} : o)))
  const remove = () => setOutgoing(all => all.filter(o => o.id !== message.id))
  change({before: latest.current ?? 0})
  const taken = await request(why => setNote(plainRefusal(why)))
  if (!taken) {
   giveBack(message)
   remove()
   return false
  }
  change({arrived: true})
  setTimeout(remove, 15000)
  return true
 }
 /** Sends one after the other, so they arrive in the order in which they were said. */
 function say(words: string, seen: number | undefined, wire = words, restore = words): Promise<boolean> {
  const id = ++count.current
  setOutgoing(all => [...all, {id, text: words, seen, before: latest.current ?? 0, arrived: false}])
  const sent = line.current.then(() => deliver({id, text: restore, seen}, report => send('chat', {text: wire, seen}, report)))
  line.current = sent
  return sent
 }
 const order = (wire: string) => void send('chat', {text: wire}, (why: string) => setNote(plainRefusal(why)))

 async function submit(e?: FormEvent) {
  e?.preventDefault()
  const words = text.trim()
  if (!words || locked || !online || text.length > max) return
  if (!topic && card && !asked && isYesNo(words)) return setNote('Please use the buttons on the card for this one.')
  const {seen} = typed.current
  setNote('')
  if (!spoke) {
   setSpoke(true)
   writePref(SPOKE, true)
  }
  put({text: '', seen})
  if (!topic) return void say(words, seen)
  setTopic(null)
  if (!topic.change) return void (header ? say(words, seen, header + words) : say('About “' + topic.title + '”: ' + words, seen, undefined, words))
  const taken = await send('resume', {id: topic.change, text: words}, (why: string) => setNote(plainRefusal(why)))
  if (taken) setNote('Passed on. The agent changes “' + topic.title + '” and shows it to you again.')
  else {
   giveBack({text: words, seen})
   setTopic(topic)
  }
 }
 const quick = !card && !topic && !locked && (b.paused ? 'Continue' : working ? 'Pause' : '')
 return (
  <div className="lz-talk">
   <ConversationFeed key={b.name} plain b={b} query="" asked={asked} onTask={() => {}} onAnswer={online && !locked ? order : undefined}>
    {shown.map(o => (
     <article key={o.id} className="cf-message cf-owner cf-waiting">
      <p className="cf-bubble">{o.text}</p>
     </article>
    ))}
    {!chat.length && !shown.length && !thinking && (
     <p className="lz-hello">Say what you want to have done. I plan it, agents do the work, and I ask you here when I need you.</p>
    )}
   </ConversationFeed>
   <div className="lz-foot">
    {!topic && card?.({chatty: online && !locked, say: (words, seen = newest) => say(words, seen, words, '')})}
    {note && (
     <p className="lz-note" role="status">
      {note}
     </p>
    )}
    {locked && <p className="lz-note">{verificationHint(b)}</p>}
    {quick && (
     <button type="button" className="lz-quick" disabled={!online} onClick={() => void say(quick, newest)}>
      {quick === 'Pause' ? <Pause /> : <Play />}
      {quick}
     </button>
    )}
    {topic && (
     <div className="lz-about">
      <span className="truncate">About: {topic.title}</span>
      <button type="button" aria-label="Not about this task" title="Not about this task" onClick={() => setTopic(null)}>
       <X />
      </button>
     </div>
    )}
    <form className="lz-box" onSubmit={submit}>
     <textarea
      id="message"
      ref={input}
      rows={narrow ? 1 : 2}
      aria-label="Message"
      placeholder={topic?.change ? 'What should be different?' : topic ? 'Ask or say what you want changed' : 'Say what you want'}
      value={text}
      disabled={locked}
      onChange={e => {
       draft(e.target.value)
       setNote('')
      }}
      onKeyDown={e => {
       if (e.key === 'Escape' && topic) setTopic(null)
       if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
        e.preventDefault()
        void submit()
       }
      }}
     />
     <div>
      <small>
       {text.length > max
        ? 'Too long by ' + (text.length - max) + ' characters'
        : windows && !narrow && !spoke
          ? 'Press Windows + H to speak'
          : !online
            ? 'Waiting for the connection'
            : ''}
      </small>
      <button type="submit" className="lz-send" aria-label="Send" title="Send" disabled={!text.trim() || locked || !online || text.length > max}>
       <ArrowUp />
      </button>
     </div>
    </form>
   </div>
  </div>
 )
}
