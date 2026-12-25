// The attempts of several models at one step, side by side. The owner picks one of them here or in the window of its change.
import {useEffect, useRef, useState, type ReactNode} from 'react'
import {Check, FileDiff, Square, X} from 'lucide-react'
import {effortName, modelName, useCompatibility, useOrbit} from '../../app/client'
import {Button, ConfirmDialog, StatusChip} from '../../components/ui-kit'
import type {PicturePair} from '../../../engine/verification/picture-store'
import {studio} from '../../../integrations/remote/studio'
import {
 attemptNumber,
 attemptRows,
 comparedViews,
 contestHint,
 contestText,
 pickNote,
 type AttemptRow,
 type AttemptRun,
 type ChangeSize,
 type ShownContest
} from '../../shared/contest.ts'
import {supports} from '../../shared/contract.ts'
import {captionOf} from './picture-view'
import {Shot} from './Pictures'
import './contest.css'

type Step = {id: string; title: string; status: string; contest?: ShownContest}
type Run = AttemptRun & {id: string; candidate?: string; size?: ChangeSize; pictures?: PicturePair[]}

type DecisionProps = {
 label: string
 icon: ReactNode
 variant?: 'default' | 'primary' | 'quiet' | 'danger'
 disabled?: boolean
 title: string
 body: string
 /** What is sent once the owner confirms, and what they are told when it worked. */
 request: {op: string; id: string; attempt?: string; candidate?: string}
 told: string
 done?: () => void
}
/** A button that asks before it sends its request. */
function Decision({label, icon, variant, disabled, title, body, request, told, done}: DecisionProps) {
 const {send, notify} = useOrbit()
 const [asked, ask] = useState(false)
 const [busy, setBusy] = useState(false)
 async function confirmed() {
  ask(false)
  setBusy(true)
  const {op, ...data} = request
  const answer = await send(op, data)
  setBusy(false)
  if (!answer) return
  notify(told)
  done?.()
 }
 return (
  <>
   <Button variant={variant} icon={icon} busy={busy} disabled={disabled} onClick={() => ask(true)}>
    {label}
   </Button>
   <ConfirmDialog
    open={asked}
    title={title}
    body={body}
    confirmLabel={label}
    danger={variant === 'danger'}
    onConfirm={() => void confirmed()}
    onCancel={() => ask(false)}
   />
  </>
 )
}

type ChooseProps = {id: string; attempt: string; candidate?: string; primary?: boolean; disabled?: boolean; done: () => void}
/** Hands one attempt to its step. candidate is the state of the change that the owner has seen. */
export function ChooseAttempt({id, attempt, candidate, primary, disabled, done}: ChooseProps) {
 const {b} = useOrbit()
 const number = attemptNumber(attempt)
 return (
  <Decision
   label={'Choose attempt ' + number}
   icon={<Check />}
   variant={primary ? 'primary' : 'default'}
   disabled={disabled}
   title={'Choose attempt ' + number + '?'}
   body={pickNote(b.mode)}
   request={{op: 'choose', id, attempt, candidate}}
   told={'Attempt ' + number + ' chosen'}
   done={done}
  />
 )
}

const outcomes: Record<string, string> = {passed: 'Passed', failed: 'Failed', running: 'Running'}
function Outcome({name, status = ''}: {name: string; status?: string}) {
 return (
  <div>
   <dt>{name}</dt>
   <dd className={status === 'failed' ? 'red' : undefined}>{outcomes[status] ?? 'No result'}</dd>
  </div>
 )
}

const lines = ({added = 0, removed = 0}: Partial<ChangeSize> = {}) => added + removed
/** How much an attempt changed. The bars of all attempts share one scale, most is the longest of them. */
function Size({size, most}: {size?: ChangeSize; most: number}) {
 return (
  <div>
   <dt>Change</dt>
   <dd>
    {size ? size.files + (size.files === 1 ? ' file' : ' files') : 'No result'}
    {size?.added !== undefined && size.removed !== undefined && (
     <>
      <span className="ct-lines">
       <span className="green">+{size.added.toLocaleString()}</span> <span className="red">−{size.removed.toLocaleString()}</span>
      </span>
      <span className="ct-bar" aria-hidden="true">
       <i style={{width: (size.added / most) * 100 + '%'}} />
       <i style={{width: (size.removed / most) * 100 + '%'}} />
      </span>
     </>
    )}
   </dd>
  </div>
 )
}

/** How a page looks after an attempt. It leads to all pictures of the attempt. */
function Picture({run, view}: {run?: Run; view?: PicturePair}) {
 const {openRun} = useOrbit()
 if (!run || !view?.after) return <span className="pic-none">No picture</span>
 return (
  <button type="button" className="ct-picture" aria-label="View pictures" title={captionOf(view)} onClick={() => openRun(run.id)}>
   <Shot run={run} name={view.after} alt="" />
  </button>
 )
}

type AttemptProps = {step: Step; row: AttemptRow<Run>; most: number; tested: boolean; pictured: boolean; view?: PicturePair; close: () => void}
function Attempt({step, row, most, tested, pictured, view, close}: AttemptProps) {
 const {openRun} = useOrbit()
 const {id, number, route, run, state, recommended, ready} = row
 return (
  <li className="ct-attempt" data-recommended={recommended || undefined}>
   <div className="row spread">
    <h3>Attempt {number}</h3>
    {recommended && <span className="ct-tag">Recommended</span>}
   </div>
   <p>
    {modelName(route.model)} · {effortName(route.model, route.effort)}
   </p>
   <StatusChip status={state.tone} label={state.label} />
   {pictured && <Picture run={run} view={view} />}
   <dl className="ct-facts">
    <Outcome name="Check" status={run?.checkStatus} />
    {tested && <Outcome name="Browser tests" status={run?.browserStatus} />}
    <Size size={run?.size} most={most} />
   </dl>
   <div className="row ct-actions">
    {run && (
     <Button variant={studio && ready && recommended ? 'primary' : 'default'} icon={<FileDiff />} onClick={() => openRun(run.id)}>
      View change
     </Button>
    )}
    {ready && !studio && <ChooseAttempt id={step.id} attempt={id} candidate={run?.candidate} primary={recommended} done={close} />}
   </div>
  </li>
 )
}

const READ_FIRST = 'View the change of an attempt to choose it.'
const AT_PC =
 'You choose an attempt in Nexus on your PC. To choose here, switch on “Review and approve changes from the website” there, in Settings, Connections.'

function Comparison({step, close}: {step: Step & {contest: ShownContest}; close: () => void}) {
 const {db, b} = useOrbit()
 // Whether changes are read and decided on the website, by the owner's switch on This PC.
 const reads = supports(useCompatibility(), 'remoteReview') && db.remoteControl?.review === true
 const rows: AttemptRow<Run>[] = attemptRows(step, b.runs)
 const {recommendation} = step.contest
 const ready = rows.some(row => row.ready)
 const working = step.status === 'Running'
 const most = Math.max(1, ...rows.map(row => lines(row.run?.size)))
 const tested = rows.some(row => row.run?.browserStatus && row.run.browserStatus in outcomes)
 const views = comparedViews(rows.map(row => row.run?.pictures ?? []))
 const pictured = views.some(Boolean)
 return (
  <>
   {recommendation ? (
    <section className="ct-advice">
     <h3>The reviewer recommends attempt {attemptNumber(recommendation.attempt)}</h3>
     <p>{recommendation.reasons}</p>
    </section>
   ) : (
    <p>{contestHint(step, b.paused)}</p>
   )}
   <ol className="ct-attempts" data-pictured={pictured || undefined}>
    {rows.map((row, i) => (
     <Attempt key={row.id} step={step} row={row} most={most} tested={tested} pictured={pictured} view={views[i]} close={close} />
    ))}
   </ol>
   <div className="row ct-end">
    {ready && <p>{!studio ? pickNote(b.mode) : reads ? READ_FIRST : AT_PC}</p>}
    {ready && !working && (!studio || reads) && (
     <Decision
      label="Choose none"
      icon={<X />}
      variant="quiet"
      title="Choose none of the attempts?"
      body="All of them are thrown away and the step stops. You can start it again."
      request={{op: 'decline', id: step.id}}
      told="The attempts are thrown away"
      done={close}
     />
    )}
    {working && (
     <Decision
      label="Stop the attempts"
      icon={<Square />}
      variant="danger"
      title="Stop the attempts?"
      body="What still works stops. You can choose from the attempts that are done."
      request={{op: 'stop', id: step.id}}
      told="The attempts stop"
     />
    )}
   </div>
  </>
 )
}

export function Contest({id, close}: {id: string; close: () => void}) {
 const {b} = useOrbit()
 const dialog = useRef<HTMLDialogElement>(null)
 const step: Step | undefined = b.tasks.find((t: Step) => t.id === id)
 useEffect(() => {
  const shown = dialog.current
  shown?.showModal()
  return () => shown?.close()
 }, [])
 return (
  // A question inside this window can be cancelled without closing it.
  <dialog id="contest" className="ct-window" ref={dialog} aria-labelledby="contest-title" onCancel={e => e.target === e.currentTarget && close()}>
   <div className="stack ct-view">
    <header className="row spread">
     <div>
      <h2 id="contest-title">{step?.title ?? 'Attempts'}</h2>
      {step && <p>{contestText(step, b.paused)}</p>}
     </div>
     <Button variant="icon" label="Close" icon={<X />} onClick={close} />
    </header>
    {step?.contest?.attempts ? (
     <Comparison step={{...step, contest: step.contest}} close={close} />
    ) : (
     <p>One attempt was chosen, or all of them were thrown away. The task shows how it goes on.</p>
    )}
   </div>
  </dialog>
 )
}
