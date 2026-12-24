import {useEffect, useLayoutEffect, useRef, useState} from 'react'
import {Archive, ArrowRight, File, Flag, History, Layers, Pin, PinOff, Plus, Search, Trash2} from 'lucide-react'
import {useOrbit} from '../../app/client'
import {studio} from '../../../integrations/remote/studio'
import {sections} from '../../app/sections'

// Engine answers read by the template list and the palette. Failed requests resolve to null.
type TemplateList = {items: {id: string; name: string; custom?: boolean; titles: string[]}[]}
type ArchiveTab = 'tasks' | 'conversations'
type ArchiveList = {items?: {id: string; title: string; archived?: boolean}[]}
type FileSearch = {matches?: {path: string}[]; scanning?: boolean}
// Board entries, limited to the fields read here.
type Task = {id: string; title: string; profile: string; detail: string; status: string; kind?: string}
type Bookmark = {id: string; kind: string}

const aliases: Record<string, string> = {
 map: 'Mission map',
 tasks: 'Tasks Kanban',
 agents: 'Team library Presets Role settings',
 active: 'Running workers',
 attention: 'Attention center Notifications Approvals Review',
 review: 'Review changes',
 merged: 'Merges Review',
 timeline: 'Project roadmap',
 execution: 'Trace Log Replay',
 history: 'Archive Conversations',
 scheduled: 'Jobs Automatic Recurring',
 files: 'Storage',
 resources: 'CPU GPU RAM Tokens Budget',
 memory: 'Shared notes',
 settings: 'Preferences Verification Scheduling Git sync',
 appearance: 'Theme Accent Font',
 help: 'Help and tutorial Guide'
}
const destinations = sections.flatMap(section =>
 section.tabs.map(tab => ({
  title: tab.label,
  view: tab.view,
  label: section.label,
  keywords: [section.label, tab.label, aliases[tab.view]].join(' ')
 }))
)

export default function Tools({dialog, act, close}: any) {
 const {send, b, notify, select, setView, showHistory, setFileFocus} = useOrbit()
 const [q, search] = useState(''),
  [results, setResults] = useState<any[]>([]),
  [busy, pending] = useState(false)
 const [cursor, setCursor] = useState(0)
 const box = useRef<HTMLDivElement>(null)
 const mode = dialog.action
 const go = (id: string) => {
  close()
  select(id)
  setView('map')
 }
 const openFile = (id: string) => {
  close()
  setFileFocus(id)
  setView('files')
 }
 const matches = (s: string) => s.toLowerCase().includes(q.trim().toLowerCase())
 // Handlers from the newest render, read when a search starts, so parent re-renders never repeat it.
 // Switching projects closes this dialog, so the project is not a dependency.
 const latest = useRef({send, close, showHistory, openFile})
 useLayoutEffect(() => {
  latest.current = {send, close, showHistory, openFile}
 })
 useEffect(() => {
  const {send, close, showHistory, openFile} = latest.current
  let stopped = false,
   timer: ReturnType<typeof setTimeout> | undefined
  if (mode === 'templates') {
   send('graph', {action: 'templates'}).then((data: TemplateList | null) => {
    if (data && !stopped) setResults(data.items)
   })
  }
  if (mode === 'palette') {
   setResults([])
   if (!q.trim()) return
   const load = async () => {
    const [tasks, chats, files]: [ArchiveList | null, ArchiveList | null, FileSearch | null] = await Promise.all([
     send('archive', {action: 'list', q, tab: 'tasks'}),
     send('archive', {action: 'list', q, tab: 'conversations'}),
     send('files', {action: 'search', query: q})
    ])
    if (stopped) return
    const history = (list: ArchiveList | null, tab: ArchiveTab) =>
     list?.items
      ?.filter(t => tab !== 'tasks' || t.archived)
      .slice(0, 6)
      .map(t => ({
       key: tab + ':' + t.id,
       title: t.title,
       label: tab === 'tasks' ? 'Archive' : 'Chat',
       run: () => {
        close()
        showHistory(tab, t.id)
       }
      })) || []
    setResults([
     ...history(tasks, 'tasks'),
     ...history(chats, 'conversations'),
     ...(files?.matches?.slice(0, 10).map(f => ({key: 'file:' + f.path, title: f.path, label: 'File', run: () => openFile(f.path)})) || [])
    ])
    if (files?.scanning) timer = setTimeout(load, 1100)
   }
   timer = setTimeout(load, 260)
  }
  return () => {
   stopped = true
   clearTimeout(timer)
  }
 }, [mode, q])
 const invoke = (action: string, info = {}) => {
  close()
  act(action, info)
 }
 async function apply(data: any) {
  if (busy) return
  pending(true)
  const result = await send('graph', data)
  pending(false)
  if (!result) return
  if (data.action === 'removeTemplate') setResults(items => items.filter(t => t.id !== data.id))
  else if (data.action === 'applyTemplate') {
   go(result.id)
   notify('Workflow added to your plan. Review the tasks before running.')
  } else {
   close()
   notify('Workflow template saved')
  }
 }
 if (mode === 'templateSave')
  return (
   <form
    className="stack"
    onSubmit={e => {
     e.preventDefault()
     apply({action: 'saveTemplate', name: q, ids: dialog.ids})
    }}>
    <p>Save {dialog.ids.length} nodes with their instructions, worker profiles and internal links. Runs and dates stay with the original project.</p>
    <label>
     Template name
     <input autoFocus maxLength={80} required value={q} onChange={e => search(e.target.value)} />
    </label>
    <button className="primary" disabled={busy || !q.trim()}>
     Save template
    </button>
   </form>
  )
 if (mode === 'templates')
  return (
   <section className="stack">
    <small>Add a plan, then edit its instructions for this project. Agents wait for you to start them.</small>
    {results.map(t => (
     <div className="tool-template" key={t.id}>
      <div className="row">
       <Layers />
       <b className="space">{t.name}</b>
       <button disabled={busy} onClick={() => apply({action: 'applyTemplate', id: t.id})}>
        Use template
       </button>
       {t.custom && (
        <button
         className="icon danger"
         aria-label="Remove template"
         disabled={busy}
         onClick={() => confirm('Delete this saved template?') && apply({action: 'removeTemplate', id: t.id})}>
         <Trash2 />
        </button>
       )}
      </div>
      <small>{t.titles.join(' → ')}</small>
     </div>
    ))}
    <small>To save your own workflow, Shift-click nodes on the map, then right-click the selection and choose Save as template.</small>
   </section>
  )
 const filtered: Task[] = b.tasks.filter((t: Task) => matches(t.title + ' ' + t.profile + ' ' + t.detail))
 const field = (
  <label className="tool-search row">
   <Search />
   <input
    placeholder={mode === 'manage' ? 'Find nodes' : 'Tasks, prompts, files and actions'}
    value={q}
    maxLength={160}
    autoFocus
    onChange={e => {
     setCursor(0)
     search(e.target.value)
    }}
   />
  </label>
 )
 if (mode === 'manage')
  return (
   <div className="stack">
    <div className="row tools">
     <button className="primary" onClick={() => invoke('new')}>
      <Plus />
      Add node
     </button>
     <button onClick={() => invoke('completed')}>
      <Archive />
      Archive completed
     </button>
     <button
      onClick={() => {
       close()
       showHistory('tasks')
      }}>
      Restore from History
     </button>
    </div>
    {field}
    {filtered.map(t => (
     <div className="tool-node row" key={t.id}>
      <button className="space ghost" onClick={() => go(t.id)}>
       {t.title}
      </button>
      <small>{t.status}</small>
      <button title="Archive" className="icon" onClick={() => act('archive', {id: t.id})}>
       <Archive />
      </button>
      {!studio && (
       <button className="icon danger" title="Remove node" onClick={() => act('delete', {id: t.id})}>
        <Trash2 />
       </button>
      )}
     </div>
    ))}
    {!filtered.length && <p>No active nodes match.</p>}
   </div>
  )
 const bookmarks: Bookmark[] = b.pins || []
 const pins = bookmarks
  .map(p => ({
   ...p,
   key: 'pin:' + p.kind + ':' + p.id,
   label: 'Pinned ' + p.kind,
   title: p.kind === 'file' ? p.id : b.tasks.find((t: Task) => t.id === p.id)?.title,
   run: () => (p.kind === 'file' ? openFile(p.id) : go(p.id))
  }))
  .filter(p => p.title && matches(p.title))
 const tasks = q.trim()
  ? filtered
     .filter(t => !pins.some(p => p.id === t.id))
     .slice(0, 16)
     .map(t => ({key: 'task:' + t.id, title: t.title, label: t.kind || 'Task', run: () => go(t.id)}))
  : []
 const options = [
  ...pins,
  ...tasks,
  ...results,
  ...[
   ['Create task', 'new'],
   ['Use a workflow template', 'templates'],
   ['Manage nodes', 'manage'],
   ['New conversation', 'fresh'],
   ['Archive completed', 'completed'],
   ['Suggest milestones', 'suggest']
  ]
   .filter(([title]) => matches(title))
   .map(([title, op]) => ({key: 'action:' + op, title, label: 'Action', run: () => invoke(op)})),
  ...destinations
   .filter(d => matches(d.keywords))
   .map(({title, label, view}) => ({
    key: 'view:' + view,
    title,
    label,
    run: () => {
     close()
     if (view === 'history') showHistory('tasks')
     else setView(view)
    }
   }))
 ]
 return (
  <div
   className="stack"
   ref={box}
   onKeyDown={e => {
    if (!options.length || e.target instanceof HTMLButtonElement) return
    if (e.key === 'Enter') {
     e.preventDefault()
     options[cursor]?.run()
    }
    if (['ArrowDown', 'ArrowUp'].includes(e.key)) {
     e.preventDefault()
     const n = (cursor + options.length + (e.key === 'ArrowDown' ? 1 : -1)) % options.length
     setCursor(n)
     box.current?.querySelectorAll('.tool-choice')[n]?.scrollIntoView({block: 'nearest'})
    }
   }}>
   {field}
   <div className="tool-list">
    {options.map((v, i) => (
     <div key={v.key} className={'row tool-choice ' + (i === cursor ? 'is-active' : '')} onPointerMove={() => setCursor(i)}>
      <button className="space ghost" onClick={v.run}>
       {v.kind ? <Pin /> : v.label === 'File' ? <File /> : v.label === 'Chat' ? <History /> : v.label === 'milestone' ? <Flag /> : <ArrowRight />}
       <span className="truncate space">{v.title}</span>
       <small>{v.label}</small>
      </button>
      {v.kind && (
       <button className="icon ghost" title="Remove bookmark" onClick={() => send('graph', {action: 'pin', id: v.id, kind: v.kind})}>
        <PinOff />
       </button>
      )}
     </div>
    ))}
    {!options.length && <p className="muted">No matching entries</p>}
   </div>
   <small>Ctrl K opens search. Use the arrow keys to navigate and Enter to open.</small>
  </div>
 )
}
