import {useId, useState, type ReactNode} from 'react'
import {ChevronRight} from 'lucide-react'
import {readPref, writePref} from '../shared/ui-prefs'
import './fold.css'

type FoldProps = {
 /** Where this browser keeps the choice, for example `profiles.library`. */
 pref: string
 title: string
 /** How many entries are inside, so a folded part still says what it holds. */
 count: number
 hint: string
 children: ReactNode
}

/** One part of a page behind one click. It starts folded and stays as it was left. Folding it away keeps what was typed inside. */
export function Fold({pref, title, count, hint, children}: FoldProps) {
 const id = useId()
 const [open, setOpen] = useState(() => readPref<string>(pref, 'closed', value => value === 'open' || value === 'closed') === 'open')
 const toggle = () => {
  setOpen(!open)
  writePref(pref, open ? 'closed' : 'open')
 }
 return (
  <section className="fold-part" aria-labelledby={id + 'title'}>
   <h3>
    <button type="button" aria-expanded={open} aria-controls={id + 'body'} aria-labelledby={id + 'title'} aria-describedby={id + 'hint'} onClick={toggle}>
     <ChevronRight aria-hidden="true" />
     <span id={id + 'title'}>
      {title} ({count})
     </span>
     <small id={id + 'hint'}>{hint}</small>
    </button>
   </h3>
   <div id={id + 'body'} className="fold-body" hidden={!open}>
    {children}
   </div>
  </section>
 )
}
