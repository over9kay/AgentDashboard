import {useId, useState} from 'react'
import {AppWindow} from 'lucide-react'
import {useOrbit} from '../../app/client'
import {browserHint} from './browser-hint'

// What the owner agrees to, in the question and in Settings alike.
function About({command}: {command: string}) {
 const {b} = useOrbit()
 const hint = browserHint(b)
 return (
  <>
   <p>
    Nexus runs <code>{command}</code> after the project check of a change. A change that breaks these tests does not merge.
   </p>
   <small>
    They use the Edge installed on this PC and have to open it with <code>channel: &apos;msedge&apos;</code>. Nexus never downloads a browser.
   </small>
   {hint && <small className="gold">{hint}</small>}
  </>
 )
}

function useAnswer() {
 const {send, notify} = useOrbit()
 const [busy, setBusy] = useState(false)
 async function answer(state: 'on' | 'off') {
  setBusy(true)
  const result = await send('browser', {state})
  setBusy(false)
  if (result) notify(state === 'on' ? 'Browser tests run on every change' : 'Browser tests are off')
 }
 return {busy, answer}
}

/** Asked once for each project, in the Attention center. */
export function BrowserQuestion() {
 const {b} = useOrbit()
 const {busy, answer} = useAnswer()
 if (b.browser?.state !== 'suggested') return null
 return (
  <section className="panel stack" aria-label="Browser tests" aria-busy={busy}>
   <h2>This project has browser tests. Run them on every change?</h2>
   <About command={b.browser.command} />
   <div className="row">
    <button className="primary" disabled={busy} onClick={() => answer('on')}>
     Run them
    </button>
    <button disabled={busy} onClick={() => answer('off')}>
     Leave them off
    </button>
   </div>
  </section>
 )
}

/** The same answer in Settings, where it can be changed. */
export function BrowserSwitch() {
 const {b} = useOrbit()
 const {busy, answer} = useAnswer()
 const headingId = useId()
 if (!b.browser) return null
 return (
  <section className="panel stack" id="browser-tests" aria-labelledby={headingId} aria-busy={busy}>
   <h2 className="row" id={headingId}>
    <AppWindow />
    Browser tests
   </h2>
   <About command={b.browser.command} />
   <label className="row">
    <input type="checkbox" disabled={busy} checked={b.browser.state === 'on'} onChange={e => answer(e.target.checked ? 'on' : 'off')} />
    Run them on every change
   </label>
  </section>
 )
}
