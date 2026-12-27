import {useEffect, useRef, useState} from 'react'
import {Camera, X} from 'lucide-react'
import type {PicturePair} from '../../../engine/verification/picture-store'
import {studio} from '../../../integrations/remote/studio'
import {useOrbit} from '../../app/client'
import {notPicked} from '../../shared/contest.ts'
import type {BatchRecord} from '../../shared/delivery'
import {type Loaded, pictureQueue} from './picture-queue'
import {captionOf, inOrder, pictureUrl, tagOf, viewsNote} from './picture-view'
import './pictures.css'

export type Side = 'before' | 'after'
export type Photographed = {
 id: string
 task?: string
 role?: string
 main?: boolean
 contest?: string
 candidate?: string
 batch?: string
 pictures?: PicturePair[]
 together?: number
}
type ShotProps = {run: Photographed; name: string; alt: string; eager?: boolean}
export const SIDES = [
 {side: 'before', label: 'Before'},
 {side: 'after', label: 'After'}
] as const

/** Every picture is loaded here. */
export const Shot = studio ? SentShot : StoredShot
const GONE = 'This picture is no longer kept.'

function StoredShot({run, name, alt, eager = false}: ShotProps) {
 const src = pictureUrl(run, name)
 const [lost, setLost] = useState('')
 if (lost === src) return <span className="pic-none">{GONE}</span>
 return <img src={src} alt={alt} loading={eager ? 'eager' : 'lazy'} onError={() => setLost(src)} />
}

const queue = pictureQueue()
/** On the website, a picture comes through the connection to the PC. It is asked for when it gets near the screen. */
function SentShot({run: {id, candidate}, name, alt, eager = false}: ShotProps) {
 const {send} = useOrbit()
 const api = useRef(send)
 api.current = send
 const place = useRef<HTMLSpanElement>(null)
 const [near, setNear] = useState(eager)
 const [answer, setAnswer] = useState<{key: string; loaded: Loaded}>()
 const key = pictureUrl({id, candidate}, name)
 // One that did not arrive here may have arrived when it was opened.
 const loaded = queue.ready(key) ?? (answer?.key === key ? answer.loaded : undefined)
 const missing = !loaded
 useEffect(() => {
  const {current} = place
  if (!missing || eager || !current) return
  // One screen ahead, so that reading on seldom has to wait.
  const observer = new IntersectionObserver(entries => setNear(!!entries.at(-1)?.isIntersecting), {
   root: current.closest('.rv-content'),
   rootMargin: '100% 0px'
  })
  observer.observe(current)
  return () => observer.disconnect()
 }, [missing, eager])
 useEffect(() => {
  if (!missing || !near) return
  const load = () => api.current('picture', {id, file: name})
  return queue.want({key, load, done: loaded => setAnswer({key, loaded})}, eager)
 }, [missing, near, key, id, name, eager])
 if (!loaded)
  return (
   <span ref={place} className="pic-none pic-wait">
    Loading…
   </span>
  )
 if (loaded === 'gone') return <span className="pic-none">{GONE}</span>
 if (loaded === 'failed') return <span className="pic-none">Your PC did not send this picture. Open it to try again.</span>
 return <img src={loaded.src} alt={alt} />
}

// Both versions lie on top of each other, so switching between them shows what moved.
export function FullPicture({run, pair, start, close}: {run: Photographed; pair: PicturePair; start: Side; close: () => void}) {
 const ref = useRef<HTMLDialogElement>(null)
 const [shown, show] = useState(start)
 useEffect(() => {
  const dialog = ref.current
  dialog?.showModal()
  return () => dialog?.close()
 }, [])
 return (
  <dialog
   ref={ref}
   className="pic-dialog"
   aria-label={'Pictures of ' + captionOf(pair)}
   onCancel={e => {
    // The run detail around it stays open.
    e.stopPropagation()
    close()
   }}>
   <header className="row">
    <span className="pic-caption">{captionOf(pair)}</span>
    <div className="row" role="group" aria-label="Version">
     {SIDES.map(({side, label}) => (
      <button key={side} disabled={!pair[side]} aria-pressed={shown === side} onClick={() => show(side)}>
       {label}
      </button>
     ))}
    </div>
    <button className="ghost icon" aria-label="Close picture" onClick={close}>
     <X />
    </button>
   </header>
   <div className="pic-full" data-phone={pair.width < 600 || undefined}>
    {SIDES.map(({side, label}) => {
     const name = pair[side]
     return (
      name && (
       <div key={side} hidden={shown !== side}>
        <Shot eager run={run} name={name} alt={label + ' the change, full size'} />
       </div>
      )
     )
    })}
   </div>
  </dialog>
 )
}

/** What a change does to the pages of the project, the views that differ first. */
export function Pictures({run}: {run: Photographed}) {
 const {b} = useOrbit()
 const [open, setOpen] = useState<{pair: PicturePair; side: Side} | null>(null)
 const pairs = inOrder(run.pictures ?? [])
 const batch: BatchRecord | undefined = b.batches?.find((item: BatchRecord) => item.id === run.batch)
 // The website does not know the batches. There the report of the change says it.
 const together = run.together ?? (batch?.mode === 'tip' ? batch.runs.length : 1)
 return (
  <div className="pic-list stack">
   <p>
    {viewsNote(pairs)}
    {together > 1 && ' The pictures show ' + together + ' changes that were tested together.'}
   </p>
   {pairs.map(pair => (
    <figure key={captionOf(pair)} className="stack">
     <figcaption className="row spread">
      <span className="pic-caption">{captionOf(pair)}</span>
      <span className="pic-tag" data-changed={tagOf(pair) === 'Changed' || undefined}>
       {tagOf(pair)}
      </span>
     </figcaption>
     {pair.error && <small>{pair.error}</small>}
     {(pair.before || pair.after) && (
      <div className="pic-sides">
       {SIDES.map(({side, label}) => {
        const name = pair[side]
        return (
         <div key={side} className="stack">
          <small>{label}</small>
          {name ? (
           <button title="Show full size" style={{maxWidth: pair.width}} onClick={() => setOpen({pair, side})}>
            <Shot run={run} name={name} alt={label + ' the change: ' + captionOf(pair)} />
           </button>
          ) : (
           <span className="pic-none">No picture</span>
          )}
         </div>
        )
       })}
      </div>
     )}
    </figure>
   ))}
   {open && <FullPicture run={run} pair={open.pair} start={open.side} close={() => setOpen(null)} />}
  </div>
 )
}

/** On the card of a task whose newest change has pictures. */
export function PictureBadge({task}: {task: string}) {
 const {b, openRun} = useOrbit()
 const run: Photographed | undefined = b.runs.find((item: Photographed) => item.task === task && item.role === 'Builder' && !notPicked(item))
 const pictures = run?.pictures?.filter(({before, after}) => before || after) ?? []
 if (!run || !pictures.length) return null
 return (
  <button className="ghost icon" title={'Pictures. ' + viewsNote(pictures)} aria-label="Show pictures" onClick={() => openRun(run.id)}>
   <Camera />
  </button>
 )
}
