// The one card that needs the owner. Nothing on it can be decided by accident: its buttons rest for a moment whenever it
// changes, a permission is asked twice, and a change can be added only after exactly this version of it was loaded.
import {type ReactNode, useEffect, useRef, useState} from 'react'
import {
 CircleAlert,
 CircleCheck,
 CircleDashed,
 CircleX,
 Columns3,
 Images,
 type LucideIcon,
 MessageCircleQuestionMark,
 Pause,
 ShieldQuestionMark,
 TriangleAlert
} from 'lucide-react'
import {useOrbit} from '../../app/client'
import type {PicturePair} from '../../../engine/verification/picture-store.ts'
import {localRequest, type RemoteApproval, type Request} from '../../../integrations/remote/remote-control.ts'
import {studio} from '../../../integrations/remote/studio'
import {chatOrder} from '../../shared/chat-request.ts'
import {attemptNumber, contestHint, type ShownContest} from '../../shared/contest.ts'
import type {Need} from '../../shared/needs.ts'
import {FullPicture, type Photographed, Shot, type Side, SIDES} from '../review/Pictures'
import {captionOf, inOrder, tagOf, viewsNote} from '../review/picture-view.ts'
import {approvalBlock, checkFacts, timeLeft} from '../review/remote-review.ts'
import {keyed, Patch} from '../review/Review'
import {spaced} from '../settings/device-key.ts'
import {useDevice} from '../settings/pairing.ts'
import {tryAgain} from './again.ts'
import {useAllowed} from './allowed'
import {ELSEWHERE, finishedText, pausedText, stuckNote, stuckTitle} from './card-text.ts'
import {plainRefusal} from './refusal.ts'

type Kind<K extends Need['kind']> = Need & {kind: K}
type Task = {id: string; title: string; status: string; profile?: string; contest?: ShownContest}
type Run = Photographed & {
 status?: string
 mode?: string
 merge?: string
 cleaned?: boolean
 plain?: string
 attempt?: number
 finished?: number
 checkStatus?: string
 failure?: {kind?: string}
 approvals?: (Request | RemoteApproval)[]
}
type Confirm = (options: {title: string; body: ReactNode; confirmLabel: string; danger?: boolean}) => Promise<boolean>
/** What the card gets from the screen around it. */
export type Ports = {
 /** Says something in the chat for the owner. seen is the time of the question it answers. */
 say: (words: string, seen?: number) => Promise<boolean>
 chatty: boolean
 change: (task: string) => void
 aside: (key: string) => void
 full: (view: string) => void
 confirm: Confirm
 done: () => void
}
type Place = {at: number; of: number; next: () => void}

const REST = 1500
/** True for a moment after a card has changed, so that a tap meant for the last one does nothing. */
function useRest() {
 const [resting, set] = useState(true)
 useEffect(() => {
  const timer = setTimeout(() => set(false), REST)
  return () => clearTimeout(timer)
 }, [])
 return resting
}

/** Sends one decision. The buttons stay locked until the card goes, and a refusal is said on the card. */
function useDecision(done: () => void) {
 const {online, send} = useOrbit()
 const [busy, setBusy] = useState(false)
 const [refusal, refuse] = useState('')
 const alive = useRef(true)
 useEffect(() => {
  alive.current = true
  return () => {
   alive.current = false
  }
 }, [])
 async function decide(work: (report: (why: string) => void) => Promise<unknown>) {
  if (busy) return
  setBusy(true)
  refuse('')
  const taken = await work(why => refuse(plainRefusal(why)))
  if (taken) done()
  if (!alive.current) return
  // An answer that arrived takes the card away with the next refresh. If it does not, the owner can try once more.
  if (taken) setTimeout(() => alive.current && setBusy(false), 8000)
  else setBusy(false)
 }
 const request = (op: string, data: object) => decide(report => send(op, data, report))
 return {locked: busy || !online, refusal, decide, request}
}

/** Whether there is more to read below. The card fades out there, so that nobody decides about half of it. */
function useMore() {
 const body = useRef<HTMLDivElement>(null)
 const [more, set] = useState(false)
 useEffect(() => {
  const {current: el} = body
  if (!el) return
  const look = () => set(el.scrollHeight - el.clientHeight - el.scrollTop > 6)
  const sizes = new ResizeObserver(look)
  for (const part of [el, ...el.children]) sizes.observe(part)
  el.addEventListener('scroll', look, {passive: true})
  return () => {
   sizes.disconnect()
   el.removeEventListener('scroll', look)
  }
 })
 return {body, more}
}

type Action = {label: string; run: () => void; tone?: 'yes'; off?: boolean; id?: string}
type FrameProps = {
 icon: LucideIcon
 title: string
 place: Place
 children?: ReactNode
 buttons?: Action[]
 links?: Action[]
 locked: boolean
 refusal?: string
}
function Frame({icon: Icon, title, place, children, buttons = [], links = [], locked, refusal}: FrameProps) {
 const resting = useRest()
 const {body, more} = useMore()
 return (
  <section className="lz-need" aria-label="Needs you" data-resting={resting || undefined}>
   <header>
    <Icon />
    <h2>{title}</h2>
    {place.of > 1 && (
     <button type="button" title="Show the next one" aria-label={place.at + 1 + ' of ' + place.of + ', show the next one'} onClick={place.next}>
      {place.at + 1} of {place.of}
     </button>
    )}
   </header>
   {children && (
    <div ref={body} className="lz-need-body" data-more={more || undefined}>
     {children}
    </div>
   )}
   {refusal && (
    <p className="lz-note" role="alert">
     {refusal}
    </p>
   )}
   {!!buttons.length && (
    <div className="lz-go">
     {buttons.map(({label, run, tone, off}) => (
      <button key={label} type="button" className={tone && 'lz-yes'} disabled={locked || resting || off} onClick={run}>
       {label}
      </button>
     ))}
    </div>
   )}
   {!!links.length && (
    <div className="lz-links">
     {links.map(({label, run, off, id = label}) => (
      <button key={id} type="button" disabled={locked || resting || off} onClick={run}>
       {label}
      </button>
     ))}
    </div>
   )}
  </section>
 )
}
const Says = ({text}: {text: string}) => (
 <p>
  <em>The agent says:</em> {text}
 </p>
)
const AT_PC = 'Decide this on your PC. To decide it from here, switch that on there, under Settings, Connections.'

function TimeLeft({until}: {until: number}) {
 const [now, setNow] = useState(() => Date.now())
 useEffect(() => {
  const timer = setInterval(() => setNow(Date.now()), 1000)
  return () => clearInterval(timer)
 }, [])
 return <time dateTime={new Date(until).toISOString()}>{timeLeft(until, now)}</time>
}

type CardProps<K extends Need['kind']> = {need: Kind<K>; place: Place; ports: Ports}

function Permission({need, place, ports}: CardProps<'permission'>) {
 const {b} = useOrbit()
 const {permit} = useAllowed()
 const [sure, setSure] = useState(false)
 const run: Run | undefined = b.runs.find((r: Run) => r.id === need.run)
 const request = run?.approvals?.find(a => a.id === need.request)
 if (!permit || !request)
  return (
   <Frame icon={ShieldQuestionMark} title="An agent asks for permission" place={place} locked={false}>
    {need.title && <p className="lz-soft">For “{need.title}”.</p>}
    <p>{permit ? 'You can answer this one only at your PC.' : AT_PC}</p>
   </Frame>
  )
 const complete = !('complete' in request) || request.complete
 // On This PC nothing is left out, and whatever could hide something is written out.
 const shown = {patch: request.patch, ...('complete' in request ? request : localRequest(request))}
 return <Wish key={String(sure)} {...{need, place, ports, shown, complete, sure, setSure}} />
}

type Shown = {patch: boolean; action: string; folder: string; reason: string}
type WishProps = CardProps<'permission'> & {shown: Shown; complete: boolean; sure: boolean; setSure: (sure: boolean) => void}
/** The request, and the second question before a yes. Each is a card of its own, so a double tap cannot answer both. */
function Wish({need, place, ports, shown, complete, sure, setSure}: WishProps) {
 const {db, send} = useOrbit()
 const device = useDevice()
 const {locked, refusal, decide} = useDecision(ports.done)
 const {patch, action, folder, reason} = shown
 const key = {id: need.run, key: need.request, expiresAt: need.expiresAt}
 const strong = studio && db.remoteControl?.confirm !== 'signin'
 const deny = () => void decide(report => send('permit', {...key, allow: false}, report))
 const allow = () => void decide(report => (strong ? device.allow(key) : send('permit', {...key, allow: true}, report)))
 const what = (
  <>
   <pre>{action}</pre>
   {folder && <p className="lz-soft">In the folder {folder}</p>}
  </>
 )
 if (sure)
  return (
   <Frame
    icon={ShieldQuestionMark}
    title="Really allow this once?"
    place={{...place, of: 1}}
    locked={locked || device.busy}
    refusal={refusal}
    buttons={[
     {label: 'No, don’t allow', run: deny},
     {label: 'Yes, allow once', run: allow}
    ]}>
    {what}
    {strong && <p className="lz-soft">Your phone then asks for your fingerprint, face or PIN.</p>}
   </Frame>
  )
 const pairs = strong && device.state !== 'paired'
 return (
  <Frame
   icon={ShieldQuestionMark}
   title="An agent asks for permission"
   place={place}
   locked={locked || device.busy}
   refusal={refusal}
   buttons={[
    {label: 'Don’t allow', run: deny},
    ...(!complete || (pairs && device.state === 'waiting')
     ? []
     : [pairs ? {label: 'Pair this phone', run: () => void device.pair()} : {label: 'Allow once', run: () => setSure(true)}])
   ]}
   links={ports.chatty && complete ? [{label: 'Explain it to me', run: () => void explain()}] : []}>
   <p className="lz-soft">
    {need.title && 'For “' + need.title + '”. '}
    {patch ? 'It wants to change these files:' : 'It wants to run this command:'}
   </p>
   {what}
   {reason && <Says text={reason} />}
   {need.expiresAt > 0 && (
    <p className="lz-soft">
     Without an answer it counts as a no. <TimeLeft until={need.expiresAt} />
    </p>
   )}
   {!complete && <p className="lz-note">You can allow this one only at your PC. Part of it is hidden or too long to show here.</p>}
   {complete && pairs && (
    <p className="lz-note">
     {device.state === 'waiting' ? (
      <>
       To allow it from here, allow this phone on your PC first, under Settings, Connections. The number there must be <b>{spaced(device.code)}</b>.
      </>
     ) : (
      'To allow it from here, pair this phone with your PC once.'
     )}
    </p>
   )}
  </Frame>
 )
 function explain() {
  return decide(async report => {
   await send('chat', {text: chatOrder({do: 'explain', run: need.run, request: need.request})}, report)
   // The question stays open, so the buttons are free again at once.
   return false
  })
 }
}

function Question({need, place, ports}: CardProps<'question'>) {
 const {locked, refusal, decide} = useDecision(ports.done)
 const {title, items, note} = need.card
 const answer = (words: string) => void decide(() => ports.say(words, need.time))
 return (
  <Frame
   icon={MessageCircleQuestionMark}
   title={title}
   place={place}
   locked={locked || !ports.chatty}
   refusal={refusal}
   buttons={[
    {label: 'Yes', tone: 'yes', run: () => answer('Yes')},
    {label: 'No', run: () => answer('No')}
   ]}>
   {(items.length > 0 || note) && (
    <>
     {!!items.length && (
      <ul>
       {keyed(items, item => item).map(([key, item]) => (
        <li key={key}>{item}</li>
       ))}
      </ul>
     )}
     {note && <p className="lz-soft">{note}</p>}
    </>
   )}
  </Frame>
 )
}

type Checked = Parameters<typeof checkFacts>[0] & {candidate?: string; attempt?: number; pictures?: PicturePair[]}
type Evidence = {run: Checked; patch: string; truncated?: boolean; hidden?: string[]; unreadable?: string[]}
/** Loads the change that waits, again for every new version of it. null means that it did not arrive. */
function useChange(run: Run | undefined, wanted: boolean) {
 const {send} = useOrbit()
 const api = useRef(send)
 api.current = send
 const [round, again] = useState(0)
 const [answer, setAnswer] = useState<{key: string; evidence: Evidence | null}>()
 const id = run?.id
 const key = JSON.stringify([round, id, run?.attempt, run?.finished, run?.candidate, run?.checkStatus])
 useEffect(() => {
  if (!id || !wanted) return
  let stale = false
  void api
   .current('evidence', {id, diff: true}, () => {})
   .then((evidence: Evidence | null) => {
    if (!stale) setAnswer({key, evidence})
   })
  return () => {
   stale = true
  }
 }, [id, wanted, key])
 const current = answer?.key === key ? answer : undefined
 return {evidence: current?.evidence, again: () => again(n => n + 1)}
}

/** The page before and after the change. The one that differs most comes first, and a tap shows it large. */
export function BeforeAfter({run, pictures}: {run: Photographed; pictures: PicturePair[]}) {
 const [open, setOpen] = useState<Side | null>(null)
 const shown = inOrder(pictures).filter(pair => pair.before || pair.after)
 const [pair] = shown
 if (!pair) return null
 return (
  <figure className="lz-shots">
   {SIDES.map(({side, label}) => {
    const name = pair[side]
    return (
     <div key={side}>
      {name ? (
       <button type="button" title="Show it large" onClick={() => setOpen(side)}>
        <Shot eager run={run} name={name} alt={label + ' the change: ' + captionOf(pair)} />
       </button>
      ) : (
       <span className="pic-none">No picture</span>
      )}
      <small>{label}</small>
     </div>
    )
   })}
   {(shown.length > 1 || tagOf(pair) !== 'Changed') && <figcaption>{viewsNote(shown)}</figcaption>}
   {open && <FullPicture run={run} pair={pair} start={open} close={() => setOpen(null)} />}
  </figure>
 )
}

function Finished({need, place, ports}: CardProps<'finished'>) {
 const {b} = useOrbit()
 const {review} = useAllowed()
 const {locked, refusal, request} = useDecision(ports.done)
 const [code, showCode] = useState(false)
 const run: Run | undefined = b.runs.find((r: Run) => r.id === need.run)
 const {evidence, again} = useChange(run, review)
 const tested = studio ? !!(b.hasCustomCheck || b.verification?.selected) : !!b.check?.trim()
 const {title, note, add, drop} = finishedText(need, tested)
 if (!review || !run)
  return (
   <Frame icon={Images} title={title} place={place} locked={false}>
    {run?.plain && <Says text={run.plain} />}
    <p>{AT_PC}</p>
   </Frame>
  )
 const same = !!evidence && !!need.candidate && evidence.run.candidate === need.candidate && run.candidate === need.candidate
 const block = same && studio ? approvalBlock({hidden: [], unreadable: [], truncated: false, ...evidence}) : ''
 // On This PC the full view can still add a change that is too long to be shown.
 const long = same && !studio && !!evidence.truncated
 const whole = same && !block && !long && evidence.patch.startsWith('diff --git ')
 const facts = evidence ? checkFacts({...evidence.run, selfChecks: evidence.run.selfChecks ?? []}) : []
 const pictures = evidence?.run.pictures ?? run.pictures ?? []
 async function dropIt() {
  const sure = await ports.confirm(
   need.undoes
    ? {title: 'Keep it as it is?', body: '“' + need.undoes + '” stays in the project.', confirmLabel: 'Keep it'}
    : {title: 'Throw it away?', body: '“' + need.title + '” is not added. The project stays as it is.', confirmLabel: 'Throw it away', danger: true}
  )
  if (sure) await request('decline', {id: need.run})
 }
 return (
  <Frame
   icon={Images}
   title={title}
   place={place}
   locked={locked}
   refusal={refusal}
   buttons={[
    ...(block ? [] : [{label: add, tone: 'yes' as const, off: !whole, run: () => void request('approve', {id: need.run, candidate: need.candidate})}]),
    ...(need.undoes ? [] : [{label: 'Change something', run: () => ports.change(need.task)}])
   ]}
   links={[
    {id: 'code', label: code ? 'Hide the code' : 'Show me the code', off: !evidence?.patch, run: () => showCode(!code)},
    {label: drop, run: () => void dropIt()}
   ]}>
   <BeforeAfter run={run} pictures={pictures} />
   {run.plain && <Says text={run.plain} />}
   {!!facts.length && (
    <ul className="lz-facts">
     {keyed(facts, fact => fact.text).map(([key, {text, ok}]) => {
      const Icon = ok === null ? CircleDashed : ok ? CircleCheck : CircleX
      return (
       <li key={key} data-ok={ok ?? undefined}>
        <Icon />
        {text.replace(/^The worker ran /, 'The agent ran ')}
       </li>
      )
     })}
    </ul>
   )}
   {code && evidence && <Patch patch={evidence.patch} loading={false} />}
   {block ? (
    <p className="lz-note">You can add this one only at your PC. {block}</p>
   ) : long ? (
    <p className="lz-note">
     This change is too long to show here completely, so it can’t be added here.{' '}
     <button type="button" className="lz-again" onClick={() => ports.full('review')}>
      Open it in the full view
     </button>
    </p>
   ) : whole ? (
    <p className="lz-soft">{note}</p>
   ) : evidence === undefined ? (
    <p className="lz-soft" role="status">
     Loading the change…
    </p>
   ) : (
    <p className="lz-note">
     The change could not be loaded, so it can’t be added yet.{' '}
     <button type="button" className="lz-again" onClick={again}>
      Load it again
     </button>
    </p>
   )}
  </Frame>
 )
}

function Attempts({need, place, ports}: CardProps<'attempts'>) {
 const {b, openContest} = useOrbit()
 const {review} = useAllowed()
 const task: Task | undefined = b.tasks.find((t: Task) => t.id === need.task)
 const advice = task?.contest?.recommendation
 const ready = task?.status === 'Awaiting approval'
 return (
  <Frame
   icon={Columns3}
   title={ready ? 'Pick the best result for “' + need.title + '”' : 'No result for “' + need.title + '” can be used'}
   place={place}
   locked={false}
   buttons={review ? [{label: 'Compare', tone: 'yes', run: () => openContest(need.task)}] : []}
   links={[{label: 'Not now', run: () => ports.aside(need.key)}]}>
   {advice ? (
    <p>
     <em>Recommended is number {attemptNumber(advice.attempt)}:</em> {advice.reasons}
    </p>
   ) : ready ? (
    <p>Several models tried it. Look at what they made and take the one you like.</p>
   ) : (
    task && <p>{contestHint(task, b.paused)}</p>
   )}
   {!review && <p>{AT_PC}</p>}
  </Frame>
 )
}

function Stuck({need, place, ports}: CardProps<'stuck'>) {
 const {b} = useOrbit()
 const {review} = useAllowed()
 const {locked, refusal, request, decide} = useDecision(ports.done)
 const run: Run | undefined = b.runs.find((r: Run) => r.id === need.run)
 const task: Task | undefined = b.tasks.find((t: Task) => t.id === need.task)
 const again = tryAgain(task, run, {website: studio, review, canRun: !!b.canRun})
 function leave() {
  if (studio || !run) ports.aside(need.key)
  else void request('dismiss', {id: need.run})
 }
 return (
  <Frame
   icon={CircleAlert}
   title={stuckTitle(need.title, need.why)}
   place={place}
   locked={locked}
   refusal={refusal}
   buttons={[...(again ? [{label: 'Try again', tone: 'yes' as const, run: () => void request(again.op, again.data)}] : []), {label: 'Leave it', run: leave}]}
   links={
    ports.chatty
     ? [
        {
         label: 'Explain it to me',
         run: () => void decide(async () => (await ports.say('About “' + need.title + '”: What went wrong? Please explain it to me.')) && false)
        }
       ]
     : []
   }>
   {run?.plain && <Says text={run.plain} />}
   <p className={again ? 'lz-soft' : undefined}>{again ? stuckNote(run?.checkStatus === 'failed' ? undefined : run?.failure?.kind) : AT_PC}</p>
  </Frame>
 )
}

function Paused({need, place, ports}: CardProps<'paused'>) {
 const {b} = useOrbit()
 const {locked, refusal, request} = useDecision(ports.done)
 const {title, note} = pausedText(need.waiting)
 const open = !studio || b.canRun
 return (
  <Frame
   icon={Pause}
   title={title}
   place={place}
   locked={locked}
   refusal={refusal}
   buttons={open ? [{label: 'Continue', tone: 'yes', run: () => void request('resumeQueue', {})}] : []}
   links={[{label: 'Not now', run: () => ports.aside(need.key)}]}>
   <p>{open ? note : AT_PC}</p>
  </Frame>
 )
}

function Elsewhere({need, place, ports}: CardProps<'elsewhere'>) {
 const {title, note, open, view} = ELSEWHERE[need.what]
 return (
  <Frame
   icon={TriangleAlert}
   title={title}
   place={place}
   locked={false}
   buttons={[{label: open, run: () => ports.full(view)}]}
   links={[{label: 'Not now', run: () => ports.aside(need.key)}]}>
   <p>{note || need.text}</p>
  </Frame>
 )
}

export function NeedCard({need, place, ports}: {need: Need; place: Place; ports: Ports}) {
 switch (need.kind) {
  case 'permission':
   return <Permission key={need.key} {...{need, place, ports}} />
  case 'question':
   return <Question key={need.key} {...{need, place, ports}} />
  case 'finished':
   return <Finished key={need.key} {...{need, place, ports}} />
  case 'attempts':
   return <Attempts key={need.key} {...{need, place, ports}} />
  case 'stuck':
   return <Stuck key={need.key} {...{need, place, ports}} />
  case 'paused':
   return <Paused key={need.key} {...{need, place, ports}} />
  case 'elsewhere':
   return <Elsewhere key={need.key} {...{need, place, ports}} />
 }
}
