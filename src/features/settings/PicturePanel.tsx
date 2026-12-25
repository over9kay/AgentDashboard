import {useEffect, useId, useLayoutEffect, useRef, useState, type FormEvent} from 'react'
import {Camera, Save} from 'lucide-react'
import {useOrbit} from '../../app/client'
import {studio} from '../../../integrations/remote/studio'
import type {ApprovedCommand} from '../../../engine/verification/commands'
import type {PictureSettings} from '../../../engine/verification/pictures'
import './picture-panel.css'

const NAMES: Record<number, string> = {390: 'Phone', 1280: 'Desktop'}
const SCHEMES = [
 {scheme: 'light', label: 'Day'},
 {scheme: 'dark', label: 'Night'}
] as const
const NOTHING_FOUND: PictureSettings = {on: false, root: '', pages: ['/'], widths: [390, 1280], schemes: ['light']}

// Adds or removes one value. The others keep their order.
const flip = <T,>(list: T[], value: T) => (list.includes(value) ? list.filter(item => item !== value) : [...list, value])

function PictureForm({start, found}: {start: PictureSettings; found: boolean}) {
 const {b, send, notify} = useOrbit()
 const [draft, setDraft] = useState(start)
 // The pages stay text while they are edited, so an empty line does not vanish under the cursor.
 const [lines, setLines] = useState(start.pages.join('\n'))
 const [busy, setBusy] = useState(false)
 const [failed, setFailed] = useState(false)
 const headingId = useId()
 const {build = ''} = draft
 const pages = lines
  .split('\n')
  .map(line => line.trim())
  .filter(Boolean)
 const settings: PictureSettings = {...draft, pages}
 const approved: string[] = [...(b.check?.trim() ? ['check'] : []), ...(b.commands ?? []).map(({name}: ApprovedCommand) => name)]
 async function store(on: boolean, message: string) {
  setBusy(true)
  setFailed(false)
  const result = await send('pictures', {settings: {...settings, on}})
  setBusy(false)
  if (result) notify(message)
  else setFailed(true)
 }
 return (
  <form
   className="panel stack"
   id="change-pictures"
   aria-labelledby={headingId}
   aria-busy={busy}
   onSubmit={(e: FormEvent) => {
    e.preventDefault()
    void store(start.on, 'Picture settings saved')
   }}>
   <h2 className="row" id={headingId}>
    <Camera />
    Pictures of changes
   </h2>
   <p>
    Nexus photographs these pages before and after a change, so you can judge it at a glance. The reviewer sees the pictures too. They never stop a change.
   </p>
   <label className="row">
    <input
     type="checkbox"
     disabled={busy}
     checked={start.on}
     onChange={e => store(e.target.checked, e.target.checked ? 'Nexus takes pictures of every change' : 'Pictures are off')}
    />
    Take pictures of every change
   </label>
   {b.mode === 'direct' && <small className="gold">Direct automatic merging takes no pictures. Choose another merge mode above.</small>}
   {!found && <small>Nexus found no web pages in this project. Name the folder that holds them to take pictures anyway.</small>}
   <div className="pair">
    <label>
     Folder with the finished pages
     <input
      name="folder"
      spellCheck={false}
      autoCapitalize="none"
      placeholder="Example · dist"
      value={draft.root}
      onChange={e => setDraft({...draft, root: e.target.value})}
     />
    </label>
    <label>
     Made by
     <select name="build" value={build} onChange={e => setDraft({...draft, build: e.target.value || undefined})}>
      <option value="">Nothing · ready as they are</option>
      {[...new Set([...approved, ...(build ? [build] : [])])].map(name => (
       <option key={name}>{name}</option>
      ))}
     </select>
    </label>
   </div>
   {build && !approved.includes(build) && <small className="gold">Approve the check {build} above first. It makes the pages.</small>}
   <label>
    Pages, one per line
    <textarea
     name="pages"
     rows={Math.min(6, Math.max(2, lines.split('\n').length))}
     spellCheck={false}
     value={lines}
     onChange={e => setLines(e.target.value)}
    />
   </label>
   <div className="row picture-views">
    {[...new Set([390, 1280, ...start.widths])].map(width => (
     <label key={width} className="row">
      <input type="checkbox" checked={draft.widths.includes(width)} onChange={() => setDraft({...draft, widths: flip(draft.widths, width)})} />
      {[NAMES[width], width + ' px'].filter(Boolean).join(', ')}
     </label>
    ))}
    {SCHEMES.map(({scheme, label}) => (
     <label key={scheme} className="row">
      <input type="checkbox" checked={draft.schemes.includes(scheme)} onChange={() => setDraft({...draft, schemes: flip(draft.schemes, scheme)})} />
      {label}
     </label>
    ))}
   </div>
   <small>
    Pictures stay on this PC for 30 days. The pages have no internet access while they are photographed, so whatever they load from other sites is missing.
   </small>
   {failed && (
    <small className="red" role="alert">
     Could not save the picture settings. Read the notification, correct the entry, then save again.
    </small>
   )}
   <div className="row">
    <button className="primary" disabled={busy || JSON.stringify(settings) === JSON.stringify(start)}>
     <Save />
     Save
    </button>
   </div>
  </form>
 )
}

/** Which pages of the project Nexus photographs. The owner decides on this PC only. */
export function PicturePanel() {
 const {b, send} = useOrbit()
 const saved: PictureSettings | undefined = b.pictures
 // undefined until the project has been looked through, null when it has no pages.
 const [offer, setOffer] = useState<PictureSettings | null>()
 // The newest request helper, so engine updates never repeat the request.
 const latest = useRef(send)
 useLayoutEffect(() => {
  latest.current = send
 })
 useEffect(() => {
  if (studio) return
  let active = true
  latest.current('pictures', {action: 'suggest'}).then((result: {suggestion: PictureSettings | null} | null) => {
   if (active) setOffer(result?.suggestion ?? null)
  })
  return () => {
   active = false
  }
 }, [])
 if (studio || (!saved && offer === undefined)) return null
 // The fields start again from what is saved whenever that changes.
 return <PictureForm key={JSON.stringify(saved)} start={saved ?? offer ?? NOTHING_FOUND} found={!!(saved || offer)} />
}
