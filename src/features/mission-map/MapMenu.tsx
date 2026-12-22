import {useLayoutEffect, useRef, useState, type KeyboardEvent} from 'react'
import {createPortal} from 'react-dom'
import {Search, X, type LucideIcon} from 'lucide-react'

export type Choice = {
 label: string
 icon: LucideIcon
 run: () => void
 group?: string
 hint?: string
 danger?: boolean
 disabled?: boolean
 // Highlights the main visualizer entry. 'Add visualizer' is always primary.
 primary?: boolean
 // Accessible name when the visible label and hint form one action, such as
 // 'Add visualizer: All threads'. Defaults to the label.
 name?: string
 // Identity among the menu's choices when a group and label can repeat, such
 // as link targets with equal titles. Defaults to the group and label.
 id?: string
}
export type MenuPoint = {x: number; y: number}

export function menuPoint(el: Element) {
 const box = el.getBoundingClientRect()
 return {x: box.left + box.width / 2, y: box.top + box.height / 2}
}

// A portal keeps the menu at a readable scale and inside the screen at any zoom.
export function MapMenu({
 point,
 title,
 choices,
 close,
 searchable = false
}: {
 point: MenuPoint
 title: string
 choices: Choice[]
 close: () => void
 searchable?: boolean
}) {
 const [query, setQuery] = useState('')
 const root = useRef<HTMLDivElement>(null)
 // Listeners registered for a point call the latest close, so a parent that
 // passes a new function on every render never registers them again.
 const latestClose = useRef(close)
 latestClose.current = close
 const matching = choices.filter(c => (c.label + ' ' + (c.name || '') + ' ' + (c.group || '')).toLowerCase().includes(query.trim().toLowerCase()))
 useLayoutEffect(() => {
  const el = root.current,
   previous = document.activeElement
  if (!el) return
  const reposition = () => {
   const viewport = window.visualViewport
   const {width, height, offsetLeft: left, offsetTop: top} = viewport || {width: window.innerWidth, height: window.innerHeight, offsetLeft: 0, offsetTop: 0}
   el.style.maxHeight = Math.max(100, height - 16) + 'px'
   el.style.left = Math.max(left + 8, Math.min(point.x, width + left - el.offsetWidth - 8)) + 'px'
   el.style.top = Math.max(top + 8, Math.min(point.y, height + top - el.offsetHeight - 8)) + 'px'
  }
  const outside = (e: Event) => {
   if (!el.contains(e.target as Node)) latestClose.current()
  }
  const onEscape = (e: globalThis.KeyboardEvent) => {
   if (e.key !== 'Escape') return
   e.preventDefault()
   e.stopPropagation()
   latestClose.current()
   if (previous instanceof HTMLElement || previous instanceof SVGElement) previous.focus({preventScroll: true})
  }
  reposition()
  el.querySelector<HTMLElement>('input,[role=menuitem]:enabled')?.focus({preventScroll: true})
  document.addEventListener('pointerdown', outside, true)
  document.addEventListener('focusin', outside, true)
  document.addEventListener('keydown', onEscape, true)
  window.addEventListener('resize', reposition)
  window.visualViewport?.addEventListener('resize', reposition)
  return () => {
   document.removeEventListener('pointerdown', outside, true)
   document.removeEventListener('focusin', outside, true)
   document.removeEventListener('keydown', onEscape, true)
   window.removeEventListener('resize', reposition)
   window.visualViewport?.removeEventListener('resize', reposition)
  }
 }, [point])
 function key(e: KeyboardEvent<HTMLDivElement>) {
  e.stopPropagation()
  const items = Array.from(e.currentTarget.querySelectorAll<HTMLButtonElement>('[role=menuitem]:enabled'))
  if (!items.length) return
  const index = items.indexOf(e.target as HTMLButtonElement)
  if (index < 0 && e.key === 'Enter') {
   e.preventDefault()
   items[0].click()
   return
  }
  if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
   e.preventDefault()
   if (index === 0 && e.key === 'ArrowUp' && searchable) e.currentTarget.querySelector('input')?.focus()
   else items[(index + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length].focus()
  }
 }
 return createPortal(
  <div ref={root} className="orbit-map-menu" onKeyDown={key} onContextMenu={e => e.preventDefault()} onPointerDown={e => e.stopPropagation()}>
   <header className="row">
    <strong className="truncate space" title={title}>
     {title}
    </strong>
    <button className="icon" aria-label="Close menu" onClick={close}>
     <X />
    </button>
   </header>
   {searchable && (
    <label className="row">
     <Search />
     <input placeholder="Search nodes and actions" aria-label="Search nodes and actions" value={query} onChange={e => setQuery(e.target.value)} />
    </label>
   )}
   <div role="menu" aria-label={title}>
    {matching.map(({icon: Icon, label, group, run, hint, danger, disabled, primary, name, id}, i) => (
     <div key={id ?? (group ?? '') + '\n' + label} className={i > 0 && group !== matching[i - 1].group ? 'map-divider' : ''}>
      {group === 'charts' && matching[i - 1]?.group !== 'charts' && <div className="map-menu-label">Open in a new window</div>}
      <button
       role="menuitem"
       className={danger ? 'danger' : primary || label === 'Add visualizer' ? 'map-viz-primary' : ''}
       disabled={disabled}
       title={name || label}
       aria-label={name || label}
       aria-description={(!name && hint) || undefined}
       onClick={() => {
        close()
        run()
       }}>
       <Icon />
       <span className="space truncate">{label}</span>
       {hint && <kbd>{hint}</kbd>}
      </button>
     </div>
    ))}
    {!matching.length && <p>No matching actions</p>}
   </div>
  </div>,
  document.body
 )
}
