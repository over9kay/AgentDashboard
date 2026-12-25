import {useEffect, useState} from 'react'
import {Check, FingerprintPattern, ShieldQuestionMark, X} from 'lucide-react'
import {useCompatibility, useOrbit} from '../../app/client'
import {localRequest, type RemoteApproval, type Request as Asked} from '../../../integrations/remote/remote-control.ts'
import {supports} from '../../shared/contract.ts'
import {spaced} from '../settings/device-key.ts'
import {useDevice} from '../settings/pairing.ts'
import {allowQuestion, timeLeft} from './remote-review.ts'
import './remote-review.css'

function Countdown({until}: {until: number}) {
 const [now, setNow] = useState(() => Date.now())
 useEffect(() => {
  const timer = setInterval(() => setNow(Date.now()), 1000)
  return () => clearInterval(timer)
 }, [])
 return <time dateTime={new Date(until).toISOString()}>{timeLeft(until, now)}</time>
}

/** What a worker wants to do. Its own words come last and under a label, so they cannot pass for the command. */
function Wish({patch, action, folder, reason, expiresAt = 0}: Omit<Asked, 'id'>) {
 return (
  <>
   <div className="rq-head">
    <ShieldQuestionMark />
    <strong>{patch ? 'A worker wants to change files outside its safe area' : 'A worker wants to run a command outside its safe area'}</strong>
    {expiresAt > 0 && <Countdown until={expiresAt} />}
   </div>
   <dl>
    <dt>{patch ? 'Changes' : 'Command'}</dt>
    <dd>
     <pre>{action}</pre>
    </dd>
    {folder && (
     <>
      <dt>Folder</dt>
      <dd className="rq-folder">{folder}</dd>
     </>
    )}
    {reason && (
     <>
      <dt>What the worker says about it</dt>
      <dd>{reason}</dd>
     </>
    )}
   </dl>
  </>
 )
}

/** A request on This PC. It is shown there completely, and a yes needs no further proof. */
export function LocalRequest({run, request}: {run: string; request: Asked}) {
 const {send} = useOrbit()
 const {id, patch, expiresAt = 0} = request
 const shown = {patch, ...localRequest(request)}
 const answer = (allow: boolean) => send('permit', {id: run, key: id, expiresAt, allow})
 return (
  <article className="rq-card">
   <Wish {...shown} expiresAt={expiresAt} />
   <div className="rr-choice">
    <button type="button" onClick={() => answer(false)}>
     <X />
     Deny
    </button>
    <button type="button" className="danger" onClick={() => confirm(allowQuestion(shown)) && answer(true)}>
     <Check />
     Allow once
    </button>
   </div>
  </article>
 )
}

function Request({run, request}: {run: string; request: RemoteApproval}) {
 const {db, send} = useOrbit()
 const device = useDevice()
 const [busy, setBusy] = useState(false)
 const {id, expiresAt, complete} = request
 const strong = db.remoteControl?.confirm !== 'signin'
 const locked = busy || device.busy
 async function answer(allow: boolean) {
  if (allow && !confirm(allowQuestion(request))) return
  const shown = {id: run, key: id, expiresAt}
  setBusy(true)
  const sent = allow && strong ? await device.allow(shown) : await send('permit', {...shown, allow})
  // After an answer the card goes with the next refresh, so a second tap would have nothing to answer.
  if (!sent) setBusy(false)
 }
 return (
  <article className="rq-card">
   <Wish {...request} />
   {!complete && <p className="gold">Answer this one at your PC. Part of it is hidden or too long to show here.</p>}
   <div className="rr-choice">
    <button type="button" disabled={locked} onClick={() => answer(false)}>
     <X />
     Deny
    </button>
    {complete && (!strong || device.state === 'paired') && (
     <button type="button" className="primary" disabled={locked} onClick={() => answer(true)}>
      {strong ? <FingerprintPattern /> : <Check />}
      Allow once
     </button>
    )}
    {complete && strong && device.state === 'none' && (
     <button type="button" className="primary" disabled={locked} onClick={device.pair}>
      <FingerprintPattern />
      Pair this device
     </button>
    )}
   </div>
   {complete && (
    <small>
     {!strong && 'Confirmed by your website sign-in'}
     {strong && device.state === 'paired' && 'Your phone asks for your fingerprint, face or PIN.'}
     {strong && device.state === 'none' && 'To allow requests from here, pair this phone with your PC once. Deny works without it.'}
     {strong && device.state === 'waiting' && (
      <>
       To allow requests from here, allow this phone on your PC first: Nexus, Settings, Connections. The number there must be{' '}
       <b className="rq-code">{spaced(device.code)}</b>
      </>
     )}
    </small>
   )}
  </article>
 )
}

const waiting = (count: number, more: boolean) =>
 count + (more ? ' more' : '') + (count === 1 ? ' request waits' : ' requests wait') + ' at your PC. Open Nexus there to answer.'

/** What a worker asks permission for, answered on the website. A no needs nothing more. A yes needs what the owner chose on This PC. */
export function Requests({run}: {run: {id: string; approvals?: RemoteApproval[]; approvalCount?: number}}) {
 const {db} = useOrbit()
 const offered = supports(useCompatibility(), 'remoteApprovals')
 const open = offered && db.remoteControl?.approvals === true
 const shown = open ? (run.approvals ?? []) : []
 const rest = (run.approvalCount ?? 0) - shown.length
 return (
  <div className="stack">
   {shown.map(request => (
    <Request key={request.id + ':' + request.expiresAt} run={run.id} request={request} />
   ))}
   {rest > 0 && <p>{waiting(rest, shown.length > 0)}</p>}
   {offered && !open && <p className="muted">To answer here, switch on “Answer permission requests from the website” there, in Settings, Connections.</p>}
  </div>
 )
}
