import {Fragment, useEffect, useRef, useState, type KeyboardEvent} from 'react'
import {createPortal} from 'react-dom'
import {Activity, FolderGit2, GitPullRequest, Network, Pin, PinOff, Search, Settings2, Users} from 'lucide-react'
import {useCompatibility, useOrbit} from './client'
import {supports} from '../shared/contract.ts'
import {headerSwitcher, railTarget, rovingIndex, sectionFor, sections, tabStorageKey, type Section, type View} from './sections'
import '../styles/navigation.css'

// Nexus proposals as the engine reports them. Only their status is read here.
type Proposal = {status: string}
const icons = {mission: Network, agents: Users, review: GitPullRequest, timeline: Activity, project: FolderGit2, settings: Settings2}
const pinKey = 'orbit.rail.pinned'

function read(key: string) {
 try {
  return localStorage.getItem(key)
 } catch {
  return null
 }
}

function save(key: string, value: string) {
 try {
  localStorage.setItem(key, value)
 } catch {
  /* Navigation still works without saved preferences. */
 }
}

function useNavigate() {
 const {setView, setFileFocus, showHistory} = useOrbit()
 return (view: View, focusTab: boolean) => {
  if (view === 'history') showHistory('tasks')
  else {
   if (view === 'files') setFileFocus('')
   setView(view)
  }
  // Map, Task Board and Chat mount their switchers in their own page headers, and the Task Board
  // switcher joins its heading a moment after the page renders, so wait a few frames for the tab.
  if (focusTab) {
   let frames = 0
   const focus = () => {
    const tab = document.getElementById('tab-' + view)
    if (tab) tab.focus({preventScroll: true})
    else if (++frames < 12) requestAnimationFrame(focus)
   }
   requestAnimationFrame(focus)
  }
 }
}

function PendingCount({count}: {count: number}) {
 return count > 0 ? (
  <span className="pending-count" aria-hidden="true">
   {count > 99 ? '99+' : count}
  </span>
 ) : null
}

export function Rail({onSearch}: {onSearch: () => void}) {
 const {view, b, pending} = useOrbit()
 const proposals = b.nexus?.proposals?.filter((p: Proposal) => p.status === 'pending').length || 0
 const current = sectionFor(view)
 const navigate = useNavigate()
 const [pinned, setPinned] = useState(() => read(pinKey) === 'true')
 const [dismissed, dismiss] = useState(false)
 const board = useRef<string>(null)

 useEffect(() => {
  // A project switch initially shows the map, without changing its remembered mission tab.
  if (board.current === b.name || view !== 'map') save(tabStorageKey(b.name, current), view)
  board.current = b.name
 }, [b.name, current, view])

 function activate(section: Section, keyboard: boolean) {
  dismiss(true)
  const target = section.key === 'settings' && proposals ? 'connections' : railTarget(section, read(tabStorageKey(b.name, section)), pending)
  navigate(target, keyboard)
 }
 function togglePin() {
  setPinned(!pinned)
  save(pinKey, String(!pinned))
  dismiss(pinned)
 }

 return (
  <div className="workspace-sidebar" data-pinned={pinned} data-dismissed={dismissed} onPointerLeave={() => dismiss(false)}>
   <button
    className="rail-pin ghost"
    aria-pressed={pinned}
    aria-controls="workspace-nav"
    aria-label="Pin sidebar"
    title={pinned ? 'Unpin sidebar' : 'Pin sidebar'}
    onClick={togglePin}>
    {pinned ? <PinOff /> : <Pin />}
    <strong>{pinned ? 'Unpin sidebar' : 'Pin sidebar'}</strong>
   </button>
   <nav id="workspace-nav" className="rail" aria-label="Workspace" data-pinned={pinned}>
    {sections.map(section => {
     const Icon = icons[section.key]
     const badge = section.key === 'review' ? pending : section.key === 'settings' ? proposals : 0
     return (
      <Fragment key={section.key}>
       {section.key === 'settings' && (
        <button
         id="command-search"
         className="rail-search ghost"
         data-section="search"
         aria-label="Search and bookmarks"
         aria-haspopup="dialog"
         aria-keyshortcuts="Control+k Meta+k"
         title="Search and bookmarks (Ctrl K)"
         onClick={() => {
          dismiss(true)
          onSearch()
         }}>
         <Search />
         <strong>Search and bookmarks</strong>
         <small>Search</small>
        </button>
       )}
       <button
        className="ghost"
        data-section={section.key}
        aria-label={section.label}
        aria-description={badge ? badge + ' pending' : undefined}
        aria-current={section === current ? 'page' : undefined}
        onClick={event => activate(section, event.detail === 0)}>
        <Icon />
        <strong>{section.label}</strong>
        <small>{section.key === 'mission' ? 'Mission' : section.label}</small>
        <PendingCount count={badge} />
       </button>
      </Fragment>
     )
    })}
   </nav>
  </div>
 )
}

// controls: the panel the tabs switch. Header switchers sit inside that panel, so they omit it.
function TabList({section, className, label, controls}: {section: Section; className: string; label: string; controls?: string}) {
 const {view, pending, b} = useOrbit()
 const proposals = b.nexus?.proposals?.filter((p: Proposal) => p.status === 'pending').length || 0
 const navigate = useNavigate()
 // Remote can run ahead of the engine on the PC. A tab that this engine cannot fill stays away.
 const compat = useCompatibility()
 const tabs = section.tabs.filter(tab => tab.view !== 'scheduled' || supports(compat, 'jobs'))

 function move(event: KeyboardEvent<HTMLButtonElement>, index: number) {
  const next = rovingIndex(event.key, index, tabs.length)
  if (next === null) return
  event.preventDefault()
  if (next !== index) navigate(tabs[next].view, true)
 }

 return (
  <div className={className} role="tablist" aria-label={label}>
   {tabs.map((tab, index) => {
    const selected = tab.view === view
    const badge = tab.view === 'attention' ? pending : tab.view === 'connections' ? proposals : 0
    return (
     <button
      key={tab.view}
      id={'tab-' + tab.view}
      role="tab"
      data-view={tab.view}
      aria-controls={controls}
      aria-selected={selected}
      tabIndex={selected ? 0 : -1}
      aria-description={badge ? badge + ' pending' : undefined}
      onClick={() => {
       if (!selected) navigate(tab.view, true)
      }}
      onKeyDown={event => move(event, index)}>
      {tab.label}
      <PendingCount count={badge} />
     </button>
    )
   })}
  </div>
 )
}

// The tab row above a section's panel. Mission Control has none: its views use ViewSwitcher.
export function SectionTabs() {
 const {view} = useOrbit()
 const section = sectionFor(view)
 if (headerSwitcher(section)) return null
 return (
  <div className="section-switcher">
   <strong aria-hidden="true">{section.label}</strong>
   <TabList section={section} className="section-tabs" label={section.label} controls="section-panel" />
  </div>
 )
}

// Compact Map / Task Board / Chat switcher, rendered inside each of those page headers.
export function ViewSwitcher() {
 const {view} = useOrbit()
 const section = sectionFor(view)
 if (!headerSwitcher(section)) return null
 return <TabList section={section} className="section-tabs view-switcher" label={section.label + ' views'} />
}

// Places the ViewSwitcher inside the existing `.heading` of a page rendered elsewhere (the Task
// Board heading comes from client.tsx), so the page keeps its own header and gains no extra row.
// The slot is created and removed here; the heading's own children are never touched.
export function HeadingSwitcher({panel}: {panel: string}) {
 const [host, setHost] = useState<HTMLElement | null>(null)
 useEffect(() => {
  const root = document.getElementById(panel)
  if (!root) return
  let slot: HTMLElement | null = null
  const attach = () => {
   const heading = root.querySelector<HTMLElement>('.views>.heading')
   if (!heading || slot?.parentElement === heading) return
   slot?.remove()
   slot = document.createElement('div')
   slot.className = 'heading-switcher'
   heading.prepend(slot)
   setHost(slot)
  }
  attach()
  // The page may render after this effect (lazy views, Suspense), so wait for its heading.
  const observer = new MutationObserver(attach)
  observer.observe(root, {childList: true, subtree: true})
  return () => {
   observer.disconnect()
   slot?.remove()
   setHost(null)
  }
 }, [panel])
 return host ? createPortal(<ViewSwitcher />, host) : null
}
