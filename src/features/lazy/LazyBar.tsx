import {useEffect, useRef, useState} from 'react'
import {ChevronDown, Plus, WifiOff} from 'lucide-react'
import {useOrbit} from '../../app/client'
import {hosted, toggleStudio} from '../../../integrations/remote/studio'
import {projectWord} from './overview'

type ShownRun = {live?: boolean; role?: string; parentRun?: string; conversationTurn?: boolean}
// This PC knows every project completely. Remote only gets a number for those it does not show.
type ShownBoard = {name: string; paused?: boolean; runs: ShownRun[]; needs?: unknown[]; needed?: number}
const working = (runs: readonly ShownRun[]) => runs.filter(r => r.live && !r.parentRun && !r.conversationTurn && r.role !== 'Coordinator').length

export function Logo() {
 return (
  <svg viewBox="-20 -20 40 40" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true">
   <ellipse rx="18" ry="8" transform="rotate(-45)" />
   <ellipse rx="18" ry="8" transform="rotate(45)" />
   <circle r="3" fill="currentColor" stroke="none" />
  </svg>
 )
}

function Projects() {
 const {db, b, send, setImportOpen} = useOrbit()
 const [open, setOpen] = useState(false)
 const root = useRef<HTMLDivElement>(null)
 const button = useRef<HTMLButtonElement>(null)
 useEffect(() => {
  if (!open) return
  root.current?.querySelector<HTMLElement>('[aria-current]')?.focus()
  const outside = (e: PointerEvent) => {
   if (e.target instanceof Node && !root.current?.contains(e.target)) setOpen(false)
  }
  const leave = (e: KeyboardEvent) => {
   if (e.key !== 'Escape') return
   setOpen(false)
   button.current?.focus()
  }
  window.addEventListener('pointerdown', outside)
  window.addEventListener('keydown', leave)
  return () => {
   window.removeEventListener('pointerdown', outside)
   window.removeEventListener('keydown', leave)
  }
 }, [open])
 const boards: ShownBoard[] = db.boards
 return (
  <div
   className="lz-projects"
   ref={root}
   onBlur={e => {
    if (e.relatedTarget && !e.currentTarget.contains(e.relatedTarget)) setOpen(false)
   }}>
   <button ref={button} className="lz-project" aria-expanded={open} title="Choose a project" onClick={() => setOpen(!open)}>
    <span className="truncate">{b.name}</span>
    <ChevronDown />
   </button>
   {open && (
    <div className="lz-menu">
     <div className="lz-menu-list">
      {boards.map(board => {
       const {text, look} = projectWord(board.needs?.length ?? board.needed ?? 0, working(board.runs), !!board.paused)
       return (
        <button
         key={board.name}
         data-look={look}
         aria-current={board.name === b.name || undefined}
         onClick={() => {
          setOpen(false)
          if (board.name !== b.name) void send('switch', {name: board.name})
         }}>
         <i className="lz-dot" />
         <span className="truncate">{board.name}</span>
         <small>{text}</small>
        </button>
       )
      })}
     </div>
     <button
      className="lz-add"
      onClick={() => {
       setOpen(false)
       setImportOpen(true)
      }}>
      <Plus />
      <span>Add a project</span>
     </button>
    </div>
   )}
  </div>
 )
}

export function LazyBar({full}: {full: () => void}) {
 const {online} = useOrbit()
 return (
  <header className="lz-bar">
   {hosted ? (
    <button className="lz-logo" title="Open the menu of the website" aria-label="Open the menu of the website" aria-haspopup="dialog" onClick={toggleStudio}>
     <Logo />
    </button>
   ) : (
    <span className="lz-logo">
     <Logo />
    </span>
   )}
   <Projects />
   {!online && (
    <span className="lz-lost" role="status">
     <WifiOff />
     Connecting again
    </span>
   )}
   <button className="lz-full" onClick={full}>
    Full view
   </button>
  </header>
 )
}
