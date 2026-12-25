import {useEffect, useId, useLayoutEffect, useRef, useState, type FormEvent} from 'react'
import {ListChecks, Plus, Save, X} from 'lucide-react'
import {useOrbit} from '../../app/client'
import {studio} from '../../../integrations/remote/studio'
import type {ApprovedCommand} from '../../../engine/verification/commands'
import './commands.css'

// Minutes stay text while they are edited, so an empty field is not read as zero.
type Row = {id: string; name: string; command: string; minutes: string}
const toRow = ({name, command, minutes}: ApprovedCommand): Row => ({id: crypto.randomUUID(), name, command, minutes: String(minutes)})
const toCommand = ({name, command, minutes}: Row): ApprovedCommand => ({name, command, minutes: Number(minutes)})

function Checks({approved, offers}: {approved: ApprovedCommand[] | undefined; offers: ApprovedCommand[]}) {
 const {b, send, notify} = useOrbit()
 const saved = approved ?? []
 const [rows, setRows] = useState(() => saved.map(toRow))
 // The project's own test command. It is part of every list and can also be the only check.
 const test = b.check?.trim() ? b.check : ''
 const trusted = !!approved && !!test
 const [picked, setPicked] = useState(trusted)
 const own = !!test && (picked || rows.length > 0)
 const [busy, setBusy] = useState(false)
 const [error, setError] = useState('')
 const headingId = useId()
 const list = rows.map(toCommand)
 const changed = JSON.stringify(list) !== JSON.stringify(saved) || own !== trusted
 const suggestions = offers.filter(offer => !list.some(({name, command}) => name === offer.name || command === offer.command))
 const edit = (id: string, field: Partial<Row>) => setRows(rows.map(row => (row.id === id ? {...row, ...field} : row)))
 async function save(e: FormEvent<HTMLFormElement>) {
  e.preventDefault()
  if (busy) return
  const added = [...(own && !trusted ? [{name: 'check', command: test}] : []), ...list.filter(({command}) => !saved.some(known => known.command === command))]
  if (
   added.length &&
   !window.confirm(
    'Trust these commands for ' +
     b.name +
     '?\n\n' +
     added.map(({name, command}) => '• ' + name + ': ' + command).join('\n') +
     '\n\nThey run in a workspace-write sandbox and can execute project code.'
   )
  )
   return
  setBusy(true)
  setError('')
  const result = await send('commands', own && !list.length ? {action: 'check'} : {list})
  setBusy(false)
  if (result) notify('Checks saved')
  else setError('Could not save the checks. Read the notification, correct the entry, then save again.')
 }
 return (
  <form className="panel stack" id="approved-checks" onSubmit={save} aria-labelledby={headingId} aria-busy={busy}>
   <h2 className="row" id={headingId}>
    <ListChecks />
    Checks workers may run
   </h2>
   <p>
    Claude workers run these by name before they hand over a change, and no other command. Each one runs in the task's own copy, in the Windows sandbox and
    without internet access.
   </p>
   {!trusted && !saved.length && <small>Workers run no checks yet. Add the ones you trust, then save.</small>}
   {(own || rows.length > 0) && (
    <table aria-labelledby={headingId}>
     <thead>
      <tr>
       <th>Name</th>
       <th>Command</th>
       <th>Minutes</th>
       <th aria-label="Remove" />
      </tr>
     </thead>
     <tbody>
      {own && (
       <tr>
        <td>check</td>
        <td>
         <code>{test}</code>
        </td>
        <td>10</td>
        <td>
         {!rows.length && (
          <button type="button" className="icon" aria-label="Remove check" title="Remove check" onClick={() => setPicked(false)}>
           <X />
          </button>
         )}
        </td>
       </tr>
      )}
      {rows.map(row => (
       <tr key={row.id}>
        <td>
         <input
          aria-label="Name"
          required
          maxLength={24}
          pattern="[a-z][a-z0-9\-]*"
          title="Lower-case letters, digits and hyphens, starting with a letter"
          spellCheck={false}
          autoCapitalize="none"
          value={row.name}
          onChange={e => edit(row.id, {name: e.target.value})}
         />
        </td>
        <td>
         <input
          aria-label="Command"
          required
          maxLength={2000}
          spellCheck={false}
          autoCapitalize="none"
          value={row.command}
          onChange={e => edit(row.id, {command: e.target.value})}
         />
        </td>
        <td>
         <input aria-label="Minutes" type="number" required min={1} max={30} value={row.minutes} onChange={e => edit(row.id, {minutes: e.target.value})} />
        </td>
        <td>
         <button
          type="button"
          className="icon"
          aria-label={'Remove ' + (row.name || 'this check')}
          title={'Remove ' + (row.name || 'this check')}
          onClick={() => setRows(rows.filter(({id}) => id !== row.id))}>
          <X />
         </button>
        </td>
       </tr>
      ))}
     </tbody>
    </table>
   )}
   {(suggestions.length > 0 || (test && !own)) && (
    <div className="row check-offers" role="group" aria-label="Found in this project">
     <small>Found in this project</small>
     {test && !own && (
      <button type="button" title={test} aria-label="Add check" onClick={() => setPicked(true)}>
       <Plus />
       check
      </button>
     )}
     {suggestions.map(offer => (
      <button type="button" key={offer.name} title={offer.command} aria-label={'Add ' + offer.name} onClick={() => setRows([...rows, toRow(offer)])}>
       <Plus />
       {offer.name}
      </button>
     ))}
    </div>
   )}
   {error && (
    <small className="red" role="alert">
     {error}
    </small>
   )}
   <div className="row check-actions">
    <button className="primary" disabled={busy || !changed}>
     <Save />
     {busy ? 'Saving…' : 'Save checks'}
    </button>
    <button type="button" disabled={busy} onClick={() => setRows([...rows, toRow({name: '', command: '', minutes: 10})])}>
     Add a check
    </button>
   </div>
  </form>
 )
}

export default function Commands() {
 const {b, send} = useOrbit()
 const [offers, setOffers] = useState<ApprovedCommand[]>([])
 // The newest request helper, so engine updates never repeat the request.
 const latest = useRef(send)
 useLayoutEffect(() => {
  latest.current = send
 })
 useEffect(() => {
  if (studio) return
  let active = true
  latest.current('commands', {action: 'suggest'}).then((result: {suggestions?: ApprovedCommand[]} | null) => {
   if (active) setOffers(result?.suggestions ?? [])
  })
  return () => {
   active = false
  }
 }, [])
 // Commands are approved on this computer only.
 if (studio) return null
 const approved: ApprovedCommand[] | undefined = b.commands
 // The rows start again from what is saved whenever that changes.
 return <Checks key={JSON.stringify(approved ?? null)} approved={approved} offers={offers} />
}
