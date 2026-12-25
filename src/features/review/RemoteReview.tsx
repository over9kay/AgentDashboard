import {useEffect, useId, useRef, useState} from 'react'
import {ArrowRight, Camera, Check, CircleCheck, CircleDashed, CircleX, Columns3, FileDiff, RefreshCw, Square, Undo2, X} from 'lucide-react'
import {modelName, useOrbit, verificationHint} from '../../app/client'
import type {RemoteRun} from '../../../integrations/remote/remote-evidence.ts'
import {attemptNumber, contestOf, pickNote, workerOf} from '../../shared/contest.ts'
import {Pictures} from './Pictures'
import {viewsNote} from './picture-view.ts'
import {approvalBlock, type BoardRun, checkFacts, decisionsFor} from './remote-review.ts'
import {keyed, Patch, State, time, titleOf, Trace} from './Review'
import './remote-review.css'

// Limited to what this view reads of a run on the board.
type Run = BoardRun & {
 profile?: string
 model?: string
 phase?: string
 candidate?: string
 checkStatus?: string
 approvalCount?: number
 attempt?: number
 time: number
 finished?: number
}
type Evidence = {run: RemoteRun; patch: string; truncated: boolean; hidden: string[]; unreadable: string[]}
const TABS = ['Overview', 'Pictures', 'Changes', 'Activity'] as const
type Tab = (typeof TABS)[number]

// A short loss of the connection closes every window of Nexus. What the owner typed for a worker is still here afterwards.
const notes = new Map<string, string>()

// Another state means that the last answer and the last decision no longer count.
const stateOf = (run: Run) => JSON.stringify([run.attempt, run.live, run.finished, run.status, run.candidate, run.checkStatus])

/** Reads a run again whenever the board shows a new state of it. A change can be long, so it travels only when wanted. */
function useEvidence(run: Run, diff: boolean) {
 const {send} = useOrbit()
 const api = useRef(send)
 api.current = send
 const [round, setRound] = useState(0)
 const [answer, setAnswer] = useState<{key: string; diff: boolean; evidence: Evidence | null}>()
 const {id} = run
 const key = round + stateOf(run)
 const current = answer?.key === key && (answer.diff || !diff) ? answer : undefined
 const missing = !current
 useEffect(() => {
  if (!missing) return
  let stale = false
  void api.current('evidence', {id, diff}).then((evidence: Evidence | null) => {
   if (!stale) setAnswer({key, diff, evidence})
  })
  return () => {
   stale = true
  }
 }, [missing, id, diff, key])
 // The report of the state before stays readable until the new one is here. A change to approve never does.
 return {evidence: current?.evidence, report: (current ?? answer)?.evidence?.run, loading: missing, reload: () => setRound(n => n + 1)}
}

function Report({run, report, look, open}: {run: Run; report: RemoteRun; look: () => void; open: (file: string) => void}) {
 const facts = checkFacts(report)
 const {files, pictures} = report
 return (
  <div className="rv-overview stack">
   <section className="stack">
    <h3>{run.live ? 'Working on it' : 'Report'}</h3>
    <p>{run.live ? run.phase : report.result || 'No report recorded.'}</p>
   </section>
   {!!pictures.length && (
    <section className="stack">
     <h3>Pictures</h3>
     <button type="button" className="rr-look" onClick={look}>
      <Camera />
      {viewsNote(pictures)}
      <ArrowRight />
     </button>
    </section>
   )}
   {(facts.length > 0 || run.role === 'Builder') && (
    <section className="stack">
     <h3>Checks</h3>
     {!!facts.length && (
      <ul className="rr-facts">
       {keyed(facts, fact => fact.text).map(([key, {text, ok}]) => {
        const Icon = ok === null ? CircleDashed : ok ? CircleCheck : CircleX
        return (
         <li key={key}>
          <Icon className={ok === null ? 'gold' : ok ? 'green' : 'red'} />
          {text}
         </li>
        )
       })}
      </ul>
     )}
     {!report.checkStatus && (
      <p className="muted">
       {run.mode === 'manual' && run.status === 'Awaiting approval'
        ? 'Nexus has not checked this change yet. The project check runs after you approve, if one is set up.'
        : 'The project check has not run.'}
      </p>
     )}
     {report.checkTail && (
      <details>
       <summary>Output of the project check</summary>
       <pre>{report.checkTail}</pre>
      </details>
     )}
    </section>
   )}
   {!!files.length && (
    <details className="rv-files" open={files.length < 7}>
     <summary>
      <FileDiff />
      {files.length} changed {files.length === 1 ? 'file' : 'files'}
     </summary>
     <div className="stack">
      {keyed(files, file => file).map(([key, file]) => (
       <button key={key} type="button" className="file-shortcut" onClick={() => open(file)}>
        {file}
        <ArrowRight />
       </button>
      ))}
     </div>
    </details>
   )}
  </div>
 )
}

/** A run as the owner reads it and decides about it on the website. Folders, prompts and raw logs stay on the PC. */
export function RemoteReview({id, close}: {id: string; close: () => void}) {
 const {b, send, notify, setView, openContest} = useOrbit()
 const run: Run = b.runs.find((r: Run) => r.id === id)
 const decisions = decisionsFor(run, b)
 // The step whose attempts the owner chooses between, when this run is one of them.
 const step = contestOf<{id: string; status: string}>(b.tasks, run)
 const pick = 'Choose attempt ' + attemptNumber(run.contest ?? '')
 const accept = decisions.approve || decisions.choose
 const [chosen, setTab] = useState<Tab>('Overview')
 const [file, setFile] = useState('')
 const [note, setNote] = useState(notes.has(id))
 const [opened] = useState(run.candidate)
 const [sending, setSending] = useState(false)
 const [decided, setDecided] = useState('')
 const blockId = useId()
 const onDiff = chosen === 'Changes'
 const {evidence, report, loading, reload} = useEvidence(run, onDiff)
 const pictured = !!report?.pictures.length
 // A new attempt starts without pictures.
 const tab = chosen === 'Pictures' && !pictured ? 'Overview' : chosen
 const state = stateOf(run)
 // A decision holds the buttons until the board shows what came of it.
 const busy = sending || decided === state
 const waiting = accept || decisions.decline
 const newer = waiting && !!opened && !!run.candidate && run.candidate !== opened
 const block = onDiff && evidence ? approvalBlock(evidence) : ''
 const partial = evidence && (evidence.truncated || evidence.hidden.length > 0 || evidence.unreadable.length > 0)
 const ready = accept && onDiff && !!evidence && evidence.run.candidate === run.candidate && !block
 const locked = b.canRun === false && run.mode !== 'manual'
 const content = useRef<HTMLDivElement>(null)
 // Each tab opens at its top.
 const topped = useRef<Tab | null>(null)
 useEffect(() => {
  if (topped.current === tab) return
  topped.current = tab
  content.current?.scrollTo(0, 0)
 }, [tab])
 async function decide(op: string, done: string, fields: object = {}): Promise<boolean> {
  setSending(true)
  const answer = await send(op, {id, ...fields})
  setSending(false)
  if (!answer) return false
  setDecided(state)
  notify(done)
  return true
 }
 function approve() {
  if (confirm('Approve this change?\n\nNexus checks it and merges it into the project on your PC.'))
   void decide('approve', 'Approved. Nexus is merging the change.', {candidate: run.candidate})
 }
 async function choose() {
  if (!confirm(pick + '?\n\n' + pickNote(b.mode))) return
  const chosen = await decide('choose', 'Your choice is on its way.', {id: step?.id, attempt: run.contest, candidate: run.candidate})
  // The comparison behind this window is over.
  if (chosen) openContest('')
 }
 function decline() {
  if (confirm('Decline this change?\n\nIt is not merged. Nexus keeps what the worker made.')) void decide('decline', 'Declined. Nothing was merged.')
 }
 function retry() {
  const question = 'Retry the merge?\n\nIf every check passes, the change merges without another question.'
  if (run.mode === 'manual' || confirm(question)) void decide('retryMerge', 'Nexus is trying the merge again.')
 }
 async function sendBack(text: string) {
  if (!(await decide('resume', 'Sent back. The worker continues.', {text}))) return
  notes.delete(id)
  setNote(false)
 }
 const footer = run.live || decisions.resume || decisions.decline
 return (
  <article className="rv-detail">
   <header className="stack">
    <div className="row spread">
     <span className="row">
      <strong>{workerOf(run)}</strong>
      <State run={run} />
     </span>
     <button type="button" className="ghost icon" aria-label="Close run" onClick={close}>
      <X />
     </button>
    </div>
    <h2>{titleOf(b, run)}</h2>
    <small>
     {time(run.finished || run.time)}
     {run.model && ' · ' + modelName(run.model)}
    </small>
   </header>
   <div className="row rv-tabs">
    {TABS.filter(name => (name === 'Pictures' ? pictured : name !== 'Changes' || run.role === 'Builder')).map(name => (
     <button type="button" key={name} aria-pressed={name === tab} onClick={() => setTab(name)}>
      {name}
     </button>
    ))}
   </div>
   <div className="rv-content stack" ref={content}>
    {newer && <p className="rv-warning">This change is newer than the one you opened. Read it again before you {step ? 'choose' : 'approve'} it.</p>}
    {!!report?.conflicts.length && <p className="rv-warning">Merge conflicts in {report.conflicts.join(', ')}. The worker’s version is kept.</p>}
    {report?.warning && <p className="rv-warning">{report.warning}</p>}
    {!!run.approvalCount && (
     <button
      type="button"
      onClick={() => {
       close()
       setView('attention')
      }}>
      Review permission requests
      <ArrowRight />
     </button>
    )}
    {evidence === null && tab !== 'Activity' && (
     <div className="rr-missing stack">
      <p>Your PC did not send this. Check that it is on, then try again.</p>
      <button type="button" onClick={reload}>
       <RefreshCw />
       Try again
      </button>
     </div>
    )}
    {tab === 'Overview' && !report && loading && <p role="status">Loading the report…</p>}
    {tab === 'Overview' && report && (
     <Report
      run={run}
      report={report}
      look={() => setTab('Pictures')}
      open={path => {
       setFile(path)
       setTab('Changes')
      }}
     />
    )}
    {tab === 'Pictures' && report && <Pictures run={report} />}
    {onDiff && !accept && partial && <p className="rv-warning">Part of this change is missing here. {block}</p>}
    {onDiff && evidence !== null && <Patch first={file} patch={evidence?.patch ?? ''} loading={loading} refresh={reload} close={close} />}
    {tab === 'Activity' && <Trace id={id} />}
   </div>
   {footer && (
    <footer className="stack">
     {accept && block && !note && (
      <p className="rr-block" id={blockId}>
       <b>This {step ? 'attempt must be chosen' : 'change must be approved'} at the PC.</b> {block}
      </p>
     )}
     {!run.live && locked && <p className="gold">{verificationHint(b)}</p>}
     {run.live ? (
      <div className="row spread">
       <small>{run.phase}</small>
       <button
        type="button"
        className="danger"
        disabled={busy}
        onClick={() => {
         if (confirm('Stop this run and retain its worktree?')) void decide('stop', 'Stopped')
        }}>
        <Square />
        Stop run
       </button>
      </div>
     ) : note ? (
      <Note id={id} busy={busy} send={sendBack} cancel={() => setNote(false)} />
     ) : (
      <div className="rr-bar">
       {step && (
        <button
         type="button"
         onClick={() => {
          close()
          openContest(step.id)
         }}>
         <Columns3 />
         Compare attempts
        </button>
       )}
       {decisions.decline && (
        <button type="button" className="danger" disabled={busy} onClick={decline}>
         <X />
         Decline
        </button>
       )}
       <button type="button" disabled={busy || locked} onClick={() => setNote(true)}>
        <Undo2 />
        Send back
       </button>
       {decisions.retry && (
        <button type="button" disabled={busy || locked} onClick={retry}>
         <RefreshCw />
         Retry merge
        </button>
       )}
       {run.role === 'Builder' && !onDiff && (
        <button type="button" className="primary" onClick={() => setTab('Changes')}>
         <FileDiff />
         Read the change
        </button>
       )}
       {accept && onDiff && (
        <button
         type="button"
         className="primary"
         disabled={busy || !ready}
         aria-describedby={block ? blockId : undefined}
         onClick={step ? () => void choose() : approve}>
         <Check />
         {step ? pick : 'Approve'}
        </button>
       )}
      </div>
     )}
    </footer>
   )}
  </article>
 )
}

function Note({id, busy, send, cancel}: {id: string; busy: boolean; send: (text: string) => Promise<void>; cancel: () => void}) {
 const [text, setText] = useState(notes.get(id) ?? '')
 const field = useRef<HTMLTextAreaElement>(null)
 useEffect(() => field.current?.focus(), [])
 return (
  <form
   className="stack"
   onSubmit={event => {
    event.preventDefault()
    if (text.trim()) void send(text.trim())
   }}>
   <label>
    What should the worker change?
    <textarea
     ref={field}
     rows={3}
     maxLength={6000}
     value={text}
     onChange={event => {
      setText(event.target.value)
      notes.set(id, event.target.value)
     }}
    />
   </label>
   <div className="rr-choice">
    <button
     type="button"
     onClick={() => {
      notes.delete(id)
      cancel()
     }}>
     Cancel
    </button>
    <button className="primary" disabled={busy || !text.trim()}>
     <Undo2 />
     Send back
    </button>
   </div>
  </form>
 )
}
