// One task, opened from the list or the map: where it stands and what can be done about it.
import {type ReactNode, useEffect, useRef} from 'react'
import {ArrowLeft} from 'lucide-react'
import type {Row} from './overview.ts'

export type SheetAction = {label: string; run: () => void; tone?: 'red'}

export function TaskSheet({row, about, pictures, actions, close}: {row: Row; about: string; pictures?: ReactNode; actions: SheetAction[]; close: () => void}) {
 const back = useRef<HTMLButtonElement>(null)
 useEffect(() => {
  back.current?.focus({preventScroll: true})
 }, [])
 return (
  <section
   className="lz-list lz-sheet"
   data-look={row.look}
   aria-label={row.title}
   onKeyDown={e => {
    if (e.key === 'Escape') close()
   }}>
   <div className="lz-sheet-main">
    <header>
     <button ref={back} className="lz-back" aria-label="Back to the list" title="Back to the list" onClick={close}>
      <ArrowLeft />
     </button>
     <h2>{row.title}</h2>
    </header>
    <p className="lz-state">
     {row.text}
     {row.time && ', ' + row.time}
    </p>
    {about && <p>{about}</p>}
   </div>
   {pictures}
   {!!actions.length && (
    <div className="lz-go">
     {actions.map(({label, run, tone}) => (
      <button key={label} className={tone && 'lz-red'} onClick={run}>
       {label}
      </button>
     ))}
    </div>
   )}
  </section>
 )
}
