import {useState} from 'react'
import {ChevronDown, ChevronUp, CircleCheck} from 'lucide-react'
import {readPref, writePref} from '../../shared/ui-prefs'
import {LOOKS} from './looks'
import type {Overview, Row} from './overview'

/** How many finished tasks show by themselves once nothing else is left. */
const RECENT = 5

function TaskRow({row, open}: {row: Row; open: (id: string) => void}) {
 const {icon: Icon} = LOOKS[row.look]
 return (
  <li>
   <button className="lz-row" data-look={row.look} onClick={() => open(row.id)}>
    <Icon />
    <b>{row.title}</b>
    <span>{row.text}</span>
    <small>{row.time}</small>
   </button>
  </li>
 )
}

/** What happens right now: one sentence, and one line for each task. */
export function LazyList({view: {sentence, open, done}, narrow, show}: {view: Overview; narrow: boolean; show: (id: string) => void}) {
 const [hidden, hide] = useState(() => readPref<string>('lazy.list', 'open', v => v === 'open' || v === 'closed') === 'closed')
 const [finished, showFinished] = useState(false)
 const folded = hidden && !narrow
 const recent = open.length ? (finished ? done : []) : finished ? done : done.slice(0, RECENT)
 const more = open.length ? done.length : done.length > RECENT
 const Chevron = folded ? ChevronUp : ChevronDown
 return (
  <section className="lz-list" aria-label="What happens right now">
   {narrow ? (
    <h2 className="lz-sum" aria-live="polite">
     {sentence}
    </h2>
   ) : (
    <h2>
     <button
      className="lz-sum"
      aria-expanded={!folded}
      title={folded ? 'Show the tasks' : 'Hide the tasks'}
      onClick={() => {
       hide(!folded)
       writePref('lazy.list', folded ? 'open' : 'closed')
      }}>
      <span aria-live="polite">{sentence}</span>
      <Chevron />
     </button>
    </h2>
   )}
   {!folded && !!(open.length + done.length) && (
    <ul>
     {open.map(row => (
      <TaskRow key={row.id} row={row} open={show} />
     ))}
     {!!open.length && !!more && (
      <li>
       <button className="lz-row" data-look="done" aria-expanded={finished} onClick={() => showFinished(!finished)}>
        <CircleCheck />
        <b>{done.length} finished</b>
        <span />
        <small>{finished ? 'Hide' : 'Show'}</small>
       </button>
      </li>
     )}
     {recent.map(row => (
      <TaskRow key={row.id} row={row} open={show} />
     ))}
     {!open.length && !!more && (
      <li>
       <button className="lz-row lz-more" data-look="done" onClick={() => showFinished(!finished)}>
        <span>{finished ? 'Show fewer' : 'Show all ' + done.length + ' finished'}</span>
       </button>
      </li>
     )}
    </ul>
   )}
  </section>
 )
}
