import {useId, useState} from 'react'
import {Smartphone} from 'lucide-react'
import {useCompatibility, useOrbit} from '../../app/client'
import {remoteControlOf, type RemoteControl as Settings} from '../../../integrations/remote/remote-control.ts'
import {supports} from '../../shared/contract.ts'
import './remote-control.css'

const WAITS = [5, 15, 30, 60, 120]
const lasting = (minutes: number) => (minutes % 60 ? minutes + ' minutes' : minutes === 60 ? '1 hour' : minutes / 60 + ' hours')

function Switch({title, note, on, locked, change}: {title: string; note: string; on: boolean; locked: boolean; change: (on: boolean) => void}) {
 const noteId = useId()
 return (
  <div className="nx-client">
   <strong>{title}</strong>
   <small id={noteId}>{note}</small>
   <button type="button" role="switch" aria-label={title} aria-describedby={noteId} aria-checked={on} disabled={locked} onClick={() => change(!on)}>
    <span />
    {on ? 'On' : 'Off'}
   </button>
  </div>
 )
}

/** What the owner's website may do with this PC. Shown on This PC only, and it holds for every project here. */
export default function RemoteControl() {
 const {db, send, online} = useOrbit()
 const offered = supports(useCompatibility(), 'remoteReview')
 const [busy, setBusy] = useState(false)
 const headingId = useId()
 const choiceName = useId()
 const saved = remoteControlOf(db)
 const locked = !online || busy || !offered
 async function apply(change: Partial<Settings>, question = '') {
  if (locked || (question && !window.confirm(question))) return
  const {review, approvals, confirm, waitMinutes} = {...saved, ...change}
  setBusy(true)
  await send('remoteControl', {review, approvals, confirm, waitMinutes})
  setBusy(false)
 }
 const waits = [...new Set([...WAITS, saved.waitMinutes])].sort((a, b) => a - b)
 return (
  <section className="panel stack rc-panel" id="remote-control" aria-labelledby={headingId} aria-busy={busy}>
   <h2 className="row" id={headingId}>
    <Smartphone />
    Approve from your website or phone
   </h2>
   <p>
    Both switches count for every project on this PC. With the first one on, your website can open the full text of a change, its check results and its
    pictures. Files that look private, such as .env, are left out. With the second one on, it also receives what a worker asks permission for: the command, its
    folder and the reason. Passwords and keys that Nexus recognizes in there are blacked out.
   </p>
   {!offered && <p className="gold">Restart Nexus to use these switches.</p>}
   <div className="nx-clients rc-switches">
    <Switch
     title="Review and approve changes from the website"
     note="Read a finished change, then approve it, decline it or send it back. This asks for no fingerprint, so anyone who gets into your website account could do it too."
     on={saved.review}
     locked={locked}
     change={review =>
      apply(
       {review},
       review
        ? 'Let your website show the full text of changes and approve them?\n\nApproving a change merges it into the project on this PC. Your website sign-in is enough for that, so anyone who gets into your website account could do it too.'
        : ''
      )
     }
    />
    <Switch
     title="Answer permission requests from the website"
     note="Allow or deny what a worker asks for while it works."
     on={saved.approvals}
     locked={locked}
     change={approvals =>
      apply(
       {approvals},
       approvals ? 'Let your website answer permission requests?\n\nA yes lets a worker run that one command outside its safe area on this PC.' : ''
      )
     }
    />
   </div>
   {saved.approvals && (
    <>
     <fieldset className="rc-choice" disabled={locked}>
      <legend>How a yes is confirmed</legend>
      <label>
       <input type="radio" name={choiceName} checked={saved.confirm === 'passkey'} onChange={() => apply({confirm: 'passkey'})} />
       <span>
        <b>Confirm each yes with a fingerprint on a paired device</b> <em>Recommended</em>
        <small>Pair your phone on the website first, then allow it here.</small>
       </span>
      </label>
      <label>
       <input type="radio" name={choiceName} checked={saved.confirm === 'signin'} onChange={() => apply({confirm: 'signin'})} />
       <span>
        <b>The website sign-in is enough</b>
        <small>Anyone who gets into your website account could then let a command run on this PC.</small>
       </span>
      </label>
     </fieldset>
     <label className="rc-wait">
      <span>How long a worker waits for your answer</span>
      <select value={saved.waitMinutes} disabled={locked} onChange={e => apply({waitMinutes: Number(e.target.value)})}>
       {waits.map(minutes => (
        <option key={minutes} value={minutes}>
         {lasting(minutes)}
        </option>
       ))}
      </select>
      <small>After that, the request counts as denied. A change here applies to workers that start afterwards.</small>
     </label>
    </>
   )}
  </section>
 )
}
