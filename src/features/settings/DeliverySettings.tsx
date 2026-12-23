import {useId, useState, type FormEvent, type ReactNode} from 'react'
import {Save, Zap} from 'lucide-react'
import {useOrbit} from '../../app/client'
import {readDelivery, type DeliverySettings as Settings} from '../../shared/delivery'
import {studio} from '../../../integrations/remote/studio'
import {changes, EFFORT_CHOICES, EFFORT_RULES, fromForm, panelAvailable, SECTION_TITLES, summary, toForm, type DeliveryForm} from './delivery-settings'
import './delivery-settings.css'

type Name = keyof DeliveryForm

function readForm(form: HTMLFormElement): DeliveryForm {
 const data = new FormData(form)
 const on = (name: Name) => data.has(name)
 const text = (name: Name) => {
  const value = data.get(name)
  return typeof value === 'string' ? value : ''
 }
 // An empty field is not zero, so it stays invalid for the parser.
 const number = (name: Name) => (text(name).trim() ? Number(text(name)) : Number.NaN)
 return {
  reviewOn: on('reviewOn'),
  parallel: number('parallel'),
  batchOn: on('batchOn'),
  batchMax: number('batchMax'),
  scheduleOn: on('scheduleOn'),
  unlockFirst: on('unlockFirst'),
  backpressure: number('backpressure'),
  timeoutsOn: on('timeoutsOn'),
  queueMinutes: number('queueMinutes'),
  reviewMinutes: number('reviewMinutes'),
  effortOn: on('effortOn'),
  'routine-review': text('routine-review'),
  implementation: text('implementation'),
  qa: text('qa'),
  architecture: text('architecture'),
  'sensitive-review': text('sensitive-review'),
  sensitivePaths: text('sensitivePaths'),
  recoveryOn: on('recoveryOn'),
  cacheOn: on('cacheOn')
 }
}

// The checkbox sits in the legend, which a disabled fieldset leaves usable. The fields of a section that is off are
// hidden and disabled, so they are neither validated nor submitted.
function Group({name, title, note, saved, children}: {name: Name; title: string; note: string; saved: boolean; children?: ReactNode}) {
 const [on, toggle] = useState(saved)
 const noteId = useId()
 return (
  <fieldset className="delivery-group" disabled={!on}>
   <legend>
    <label className="row">
     <input type="checkbox" name={name} defaultChecked={saved} aria-describedby={noteId} onChange={e => toggle(e.target.checked)} />
     <b>{title}</b>
    </label>
   </legend>
   <small id={noteId}>{note}</small>
   {children && (
    <div className="delivery-fields" hidden={!on}>
     {children}
    </div>
   )}
  </fieldset>
 )
}

function NumberField({label, name, value, min, max}: {label: string; name: Name; value: number; min: number; max: number}) {
 return (
  <label>
   {label}
   <input type="number" required name={name} defaultValue={value} min={min} max={max} />
  </label>
 )
}

export default function DeliverySettings() {
 const {db, b, send, notify} = useOrbit()
 const [busy, setBusy] = useState(false)
 const [error, setError] = useState('')
 const headingId = useId()
 const errorId = useId()
 if (studio || !panelAvailable(db.engineContract)) return null
 const saved = readDelivery(b)
 const form = toForm(saved)
 async function apply(settings: Settings) {
  setBusy(true)
  setError('')
  const result = await send('delivery', {settings})
  setBusy(false)
  if (result) notify('Delivery settings saved')
  else setError('Could not save the delivery settings. Check the notification, then try again.')
 }
 async function save(e: FormEvent<HTMLFormElement>) {
  e.preventDefault()
  if (busy) return
  const result = fromForm(readForm(e.currentTarget))
  if (!result.ok) {
   setError(result.reason)
   return
  }
  setError('')
  const added = changes(saved, result.settings)
  if (
   added.length &&
   !window.confirm(
    'Switch on for ' +
     b.name +
     '?\n\n' +
     added.map(title => '• ' + title).join('\n') +
     '\n\nChecks, independent review and serialized branch advancement stay in force.'
   )
  )
   return
  await apply(result.settings)
 }
 async function turnOff() {
  if (busy) return
  if (!window.confirm('Turn off all delivery options for ' + b.name + '? Nexus goes back to integrating one candidate at a time, as in 3.7.')) return
  await apply({})
 }
 const badPaths = error.startsWith('effort.sensitivePaths')
 // Uncontrolled fields reinitialize when this project's saved delivery settings change.
 return (
  <form className="panel stack" id="delivery" key={JSON.stringify(saved)} onSubmit={save} aria-labelledby={headingId} aria-busy={busy}>
   <h2 className="row" id={headingId}>
    <Zap />
    Faster verified delivery
   </h2>
   <Group
    name="reviewOn"
    title={SECTION_TITLES.review}
    saved={form.reviewOn}
    note="Every change still needs a passing check and its own independent review before it lands.">
    <NumberField label="Reviews at the same time" name="parallel" value={form.parallel} min={1} max={4} />
   </Group>
   <Group
    name="batchOn"
    title={SECTION_TITLES.batch}
    saved={form.batchOn}
    note="Each change and the combined result are still reviewed, and a batch that fails its check never lands.">
    <NumberField label="Maximum changes per batch" name="batchMax" value={form.batchMax} min={2} max={8} />
   </Group>
   <Group
    name="scheduleOn"
    title={SECTION_TITLES.schedule}
    saved={form.scheduleOn}
    note="Task priority, prerequisites and file scopes still decide what may start.">
    <label className="row delivery-wide">
     <input type="checkbox" name="unlockFirst" defaultChecked={form.unlockFirst} />
     Start tasks that unlock the most work first
    </label>
    <NumberField label="Hold new builders at this many waiting runs · 0 never" name="backpressure" value={form.backpressure} min={0} max={16} />
   </Group>
   <Group
    name="timeoutsOn"
    title={SECTION_TITLES.timeouts}
    saved={form.timeoutsOn}
    note="Runtime and stall limits stay in force, and a time limit never replaces a check or a review.">
    <NumberField label="Queue wait · min" name="queueMinutes" value={form.queueMinutes} min={1} max={1440} />
    <NumberField label="Review · min" name="reviewMinutes" value={form.reviewMinutes} min={1} max={1440} />
   </Group>
   <Group
    name="effortOn"
    title={SECTION_TITLES.effort}
    saved={form.effortOn}
    note="Models never change, and an effort you set on a profile or task is never lowered.">
    {EFFORT_RULES.map(([rule, label]) => (
     <label key={rule}>
      {label}
      <select name={rule} defaultValue={form[rule]}>
       {EFFORT_CHOICES.map(choice => (
        <option key={choice.id} value={choice.id}>
         {choice.label}
        </option>
       ))}
      </select>
     </label>
    ))}
    <label className="delivery-wide">
     Sensitive paths · one per line
     <textarea
      name="sensitivePaths"
      rows={3}
      spellCheck={false}
      placeholder="src/billing"
      defaultValue={form.sensitivePaths}
      aria-invalid={badPaths}
      aria-describedby={badPaths ? errorId : undefined}
     />
    </label>
   </Group>
   <Group
    name="recoveryOn"
    title={SECTION_TITLES.recovery + ' · resume interrupted runs after reconciliation'}
    saved={form.recoveryOn}
    note="Nexus compares each run with Git first, so a merge that already landed is never repeated."
   />
   <Group
    name="cacheOn"
    title={SECTION_TITLES.cache + ' · reuse verified installs'}
    saved={form.cacheOn}
    note="Stored files are verified as they are copied, and worktrees never share a writable file."
   />
   <div className="stack" role="group" aria-label="Saved delivery settings">
    <b>Saved settings</b>
    {summary(saved).map(line => (
     <p key={line}>{line}</p>
    ))}
   </div>
   {error && (
    <small className="red" role="alert" id={errorId}>
     {error}
    </small>
   )}
   <div className="row delivery-actions">
    <button className="primary" disabled={busy}>
     <Save />
     {busy ? 'Saving…' : 'Save delivery settings'}
    </button>
    <button type="button" disabled={busy} onClick={turnOff}>
     Turn all off
    </button>
   </div>
  </form>
 )
}
