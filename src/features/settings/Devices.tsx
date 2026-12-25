import {useId, useState} from 'react'
import {Check, CircleCheck, FingerprintPattern, Hourglass, Smartphone, Trash2} from 'lucide-react'
import {useCompatibility, useOrbit} from '../../app/client'
import {type Device, remoteControlOf} from '../../../integrations/remote/remote-control.ts'
import {supports} from '../../shared/contract.ts'
import {spaced} from './device-key.ts'
import {useDevice} from './pairing.ts'
import './devices.css'

/** The website: whether this browser can confirm a yes, and how to get there. Pairing ahead of the first request saves time then. */
export function ThisDevice() {
 const {db} = useOrbit()
 const offered = supports(useCompatibility(), 'devicePairing')
 const {state, code, busy, pair} = useDevice()
 const headingId = useId()
 if (!offered || !db.remoteControl?.approvals) return null
 const optional = db.remoteControl.confirm === 'signin'
 return (
  <section className="panel stack dv-panel" id="devices" aria-labelledby={headingId} aria-busy={busy}>
   <h2 className="row" id={headingId}>
    <Smartphone />
    This device
   </h2>
   {state === 'paired' && (
    <p className="dv-state">
     <CircleCheck className="green" />
     {optional ? (
      <span>
       <b>This device is paired.</b> At the moment your website sign-in is enough for a yes, so nothing asks for your fingerprint. You can change that on your
       PC.
      </span>
     ) : (
      <span>
       <b>This device can confirm.</b> When you allow a request, it asks for your fingerprint, face or PIN.
      </span>
     )}
    </p>
   )}
   {state === 'waiting' && (
    <>
     <p className="dv-state">
      <Hourglass className="gold" />
      <span>
       <b>Allow this device on your PC.</b> Open Nexus there, go to Settings, Connections, and compare this number:
      </span>
     </p>
     <strong className="dv-code">{spaced(code)}</strong>
    </>
   )}
   {state === 'none' && (
    <>
     <p>
      {optional
       ? 'At the moment your website sign-in is enough for a yes to a permission request. If you choose the fingerprint on your PC instead, this device has to be paired.'
       : 'Pair this device with your PC to allow permission requests from here. It then asks for your fingerprint, face or PIN.'}
     </p>
     <button type="button" className="primary" disabled={busy} onClick={pair}>
      <FingerprintPattern />
      Pair this device
     </button>
    </>
   )}
  </section>
 )
}

const day = (at: number) => new Date(at).toLocaleDateString(undefined, {day: 'numeric', month: 'long', year: 'numeric'})

function Known({device, locked, act}: {device: Device; locked: boolean; act: (action: 'allow' | 'remove', question: string) => void}) {
 const {label, code, added, allowed} = device
 return (
  <li>
   <div>
    <strong>{label}</strong>
    <small>
     Paired on {day(added)}. {allowed ? <span className="green">Can confirm</span> : <span className="gold">Waits for you</span>}
    </small>
   </div>
   <b className="dv-code">{spaced(code)}</b>
   <div className="row">
    {!allowed && (
     <button
      type="button"
      className="primary"
      aria-label={'Allow ' + label}
      disabled={locked}
      onClick={() =>
       act(
        'allow',
        'Allow ' + label + ' to confirm permission requests?\n\nIts screen must show the number ' + spaced(code) + '. If it shows another one, remove it here.'
       )
      }>
      <Check />
      Allow
     </button>
    )}
    <button
     type="button"
     className="danger"
     aria-label={'Remove ' + label}
     disabled={locked}
     onClick={() => act('remove', 'Remove ' + label + '?\n\nIt can no longer confirm anything. You can pair it again later.')}>
     <Trash2 />
     Remove
    </button>
   </div>
  </li>
 )
}

/** This PC: every device that paired itself. It counts only once the owner has compared its number and allowed it here. */
export function KnownDevices() {
 const {db, send, online} = useOrbit()
 const [busy, setBusy] = useState(false)
 const headingId = useId()
 const {devices, approvals, confirm: way} = remoteControlOf(db)
 if (!devices.length && !(approvals && way === 'passkey')) return null
 return (
  <section className="panel stack dv-panel" id="devices" aria-labelledby={headingId} aria-busy={busy}>
   <h2 className="row" id={headingId}>
    <Smartphone />
    Paired devices
   </h2>
   {devices.length ? (
    <ul className="dv-list">
     {devices.map(device => (
      <Known
       key={device.id}
       device={device}
       locked={!online || busy}
       act={async (action, question) => {
        if (!window.confirm(question)) return
        setBusy(true)
        await send('device', {id: device.id, action})
        setBusy(false)
       }}
      />
     ))}
    </ul>
   ) : (
    <p>No device is paired yet. Open Nexus on your website with your phone, go to Settings, Connections, and tap Pair this device.</p>
   )}
  </section>
 )
}
