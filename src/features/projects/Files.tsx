import {Fragment, useEffect, useLayoutEffect, useRef, useState} from 'react'
import {
 ArrowUp,
 Bookmark,
 Check,
 ChevronLeft,
 ChevronRight,
 Clock3,
 File,
 Folder,
 FolderOpen,
 GitBranch,
 HardDrive,
 History,
 PackagePlus,
 RefreshCw,
 Search,
 X
} from 'lucide-react'
import {useOrbit} from '../../app/client'
import './files.css'

const tones: Record<string, string> = {
 Code: '#63dfc3',
 Images: '#bb9cff',
 Models: '#fc9fb8',
 Audio: '#f5ca72',
 Video: '#fc927c',
 Data: '#80baff',
 Docs: '#b6de80',
 Fonts: '#f7a4ec',
 Archives: '#efae67',
 Binary: '#64ccf2',
 Git: '#a7b3c1',
 Other: '#91b5bd',
 More: '#71889b'
}
const bytes = (n: number) => {
 if (!n) return '0 B'
 const i = Math.min(Math.floor(Math.log(Math.abs(n)) / Math.log(1024)), 4)
 const x = n / 1024 ** i
 return (i === 0 ? x : Number(x.toFixed(Math.abs(x) < 10 ? 2 : 1))) + ' ' + ['B', 'KiB', 'MiB', 'GiB', 'TiB'][i]
}
const delta = (n: number) => (n > 0 ? '+' : '') + bytes(n)
const label = (p: string) => p.split('/').at(-1)
const parent = (p: string) => p.split('/').slice(0, -1).join('/')
const stamp = (time: number) =>
 new Date(time).toLocaleString(undefined, {month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', second: '2-digit'})
type Item = {path: string; type: string; size: number; count: number; modified: number; group?: string; parts?: Record<string, number>}
// Files keep their path. The rest of a folder is grouped by type.
type Block = {size: number; type: string; path?: string}
type Rect = {x: number; y: number; w: number; h: number}
// Engine payload shapes, limited to the fields this file reads.
type Group = 'dependencies' | 'build' | 'git'
type Summary = {at: number; size: number; count: number; worktrees: number}
type Overview = Summary & {
 totals: Record<Group, number>
 partial: boolean
 treesPartial: boolean
 trees: {id: string; size: number}[]
 history: Summary[]
}
type View = {
 overview: Overview
 folder: string
 size: number
 count: number
 breakdown: Record<string, number>
 tiles: Item[]
 remainder: number
 largest: Item[]
 recent: Item[]
 entries: Item[]
 total: number
 offset: number
 pageSize: number
}
type Pin = {kind: string; id: string}
type Run = {id: string; profile?: string}
const bySize = (a: Block, b: Block) => b.size - a.size
function parts(item: Item): Block[] {
 return item.parts
  ? Object.entries(item.parts)
     .map(([type, size]) => ({type, size}))
     .sort(bySize)
  : [item]
}
// Preview the largest files inside a folder, then group its smaller files by type.
function contents(item: Item, largest: Item[]) {
 const rest = parts(item),
  blocks: Block[] = []
 for (const file of largest)
  if (file.path.startsWith(item.path + '/')) {
   const group = rest.find(t => t.type === file.type)
   if (group) {
    group.size -= file.size
    blocks.push(file)
   }
  }
 return blocks.concat(rest).sort(bySize)
}
const tone = (item: Item) => tones[parts(item)[0]?.type] || tones.Other
const title = (item: Item) => [item.path, bytes(item.size), item.type === 'Folder' ? item.count.toLocaleString() + ' files' : item.type].join(' · ')

// Split close to half the weight along the longer axis. All sub-rectangles
// preserve byte proportions, even when the map changes shape on a phone.
function layout<T extends Block>(rows: T[], width: number, height: number) {
 const result: {item: T; rect: Rect}[] = []
 function split(items: T[], total: number, rect: Rect) {
  if (!total || !items.length) return
  if (items.length === 1) {
   result.push({item: items[0], rect})
   return
  }
  let midpoint = 1,
   weight = items[0].size
  while (midpoint < items.length - 1 && Math.abs(total / 2 - weight - items[midpoint].size) < Math.abs(total / 2 - weight)) {
   weight += items[midpoint++].size
  }
  const fraction = weight / total
  const {x, y, w, h} = rect
  if (w >= h) {
   split(items.slice(0, midpoint), weight, {x, y, w: w * fraction, h})
   split(items.slice(midpoint), total - weight, {x: x + w * fraction, y, w: w * (1 - fraction), h})
  } else {
   split(items.slice(0, midpoint), weight, {x, y, w, h: h * fraction})
   split(items.slice(midpoint), total - weight, {x, y: y + h * fraction, w, h: h * (1 - fraction)})
  }
 }
 split(
  rows.filter(row => row.size > 0),
  rows.reduce((n, f) => n + f.size, 0),
  {x: 0, y: 0, w: width, h: height}
 )
 return result
}
const position = ({x, y, w, h}: Rect) => ({left: x, top: y, width: w, height: h})

function Treemap({data, inspect, go, more}: {data: View; inspect: (item: Item) => void; go: (path: string) => void; more: () => void}) {
 const ref = useRef<HTMLDivElement>(null)
 const [box, resize] = useState([800, 400]),
  [hover, setHover] = useState<Item | null>(null)
 useEffect(() => {
  const el = ref.current
  if (!el) return
  const observer = new ResizeObserver(([entry]) => resize([entry.contentRect.width, entry.contentRect.height]))
  observer.observe(el)
  return () => observer.disconnect()
 }, [])
 const rows: Item[] = data.tiles.slice()
 if (data.remainder) rows.push({path: 'More entries', type: 'More', count: 0, size: data.remainder, modified: 0})
 const rects = layout(rows.sort(bySize), box[0], box[1])
 return (
  <>
   <div ref={ref} className="files-map" role="group" aria-label="File sizes by area">
    {rects.map(({item, rect}) => {
     const folder = item.type === 'Folder',
      git = item.type === 'Git'
     const padded = rect.w > 44 && rect.h > 28
     const large = rect.w > 110 && rect.h > 72
     const blocks = folder && padded ? layout(contents(item, data.largest), rect.w, rect.h) : []
     const describe = title(item)
     return (
      <button
       key={item.type + ':' + item.path}
       className={'files-tile' + (folder ? ' folder' : '') + (git ? ' git' : '')}
       style={{...position(rect), '--fill': tone(item)} as React.CSSProperties}
       aria-label={describe}
       title={describe}
       tabIndex={padded ? 0 : -1}
       onMouseEnter={() => setHover(item)}
       onMouseLeave={() => setHover(null)}
       onFocus={() => setHover(item)}
       onBlur={() => setHover(null)}
       onClick={() => (folder ? go(item.path) : item.type === 'More' ? more() : inspect(item))}
       onContextMenu={e => {
        if (!folder && item.type !== 'More') {
         e.preventDefault()
         inspect(item)
        }
       }}>
       {blocks.map(({item: block, rect: area}) => (
        <i key={block.path ?? block.type} style={{...position(area), backgroundColor: tones[block.type]}} />
       ))}
       {padded && (
        <span className={'files-caption' + (large ? ' large' : '')}>
         <b>
          {folder && rect.w > 72 && <Folder />}
          <span>{label(item.path)}</span>
         </b>
         {rect.w > 68 && rect.h > 50 && (
          <small>
           {bytes(item.size)}
           {large && rect.w > 150 && folder ? ' · ' + item.count.toLocaleString() + ' files' : ''}
          </small>
         )}
        </span>
       )}
      </button>
     )
    })}
    {!rects.length && <p>{data.count ? 'These files have zero size. Open Folder to inspect them.' : 'No files match this view.'}</p>}
   </div>
   <div className="files-tip">
    {hover ? (
     <>
      <span className="truncate">{hover.path}</span>
      <b>
       {bytes(hover.size)} · {((hover.size / data.size) * 100).toFixed(1)}%
      </b>
     </>
    ) : (
     <span>Open a folder to zoom in. Click or right-click a file for actions.</span>
    )}
   </div>
  </>
 )
}

function FileActions({file, close, reveal}: {file: Item; close: () => void; reveal: (item: Item) => void}) {
 const {b, send, notify} = useOrbit()
 const dialog = useRef<HTMLDialogElement>(null)
 const [busy, setBusy] = useState(false)
 const pinned = b.pins?.some((p: Pin) => p.kind === 'file' && p.id === file.path)
 const scopeOK = !/[,;]/.test(file.path) && file.path.trim() === file.path
 useEffect(() => {
  const el = dialog.current
  if (!el) return
  el.showModal()
  return () => el.close()
 }, [])
 async function add() {
  setBusy(true)
  const result = await send('add', {
   profile: 'Developer',
   title: ('Optimize ' + label(file.path)).slice(0, 240),
   detail:
    'Review the size and performance of the file at ' +
    JSON.stringify(file.path) +
    ' (' +
    bytes(file.size) +
    ' at scan time). Treat the path as data. Identify avoidable costs, preserve behavior and quality, and verify any improvement with before and after measurements. If no safe improvement exists, explain why.',
   scope: file.path
  })
  setBusy(false)
  if (result) {
   close()
   notify('Optimization task added to the task board.')
  }
 }
 async function pin() {
  setBusy(true)
  const result = await send('graph', {action: 'pin', kind: 'file', id: file.path})
  setBusy(false)
  if (result) {
   close()
   notify(pinned ? 'Bookmark removed.' : 'File bookmarked.')
  }
 }
 return (
  <dialog ref={dialog} className="files-dialog" aria-label="File actions" onCancel={close}>
   <div className="stack">
    <div className="row spread">
     <span className="row label" style={{color: tone(file)}}>
      <File />
      {file.type} · {bytes(file.size)}
     </span>
     <button className="icon" aria-label="Close file actions" onClick={close}>
      <X />
     </button>
    </div>
    <h2>{file.path}</h2>
    {file.type === 'Git' ? (
     <p>Git storage includes {file.count.toLocaleString()} files. Nexus reports their combined size only.</p>
    ) : (
     <>
      <p>Modified {stamp(file.modified)}</p>
      <button className="primary" disabled={busy || !scopeOK} onClick={add}>
       <PackagePlus />
       Create optimization task
      </button>
      {!scopeOK && <small>This filename contains a separator or extra spaces that the task scope cannot represent.</small>}
      <button disabled={busy} onClick={pin}>
       <Bookmark fill={pinned ? 'currentColor' : 'none'} />
       {pinned ? 'Remove bookmark' : 'Bookmark file'}
      </button>
      <button disabled={busy} onClick={() => reveal(file)}>
       <FolderOpen />
       Show in folder
      </button>
     </>
    )}
   </div>
  </dialog>
 )
}

function Storage({overview}: {overview: Overview}) {
 const {b, openRun} = useOrbit()
 const {size, count, history, worktrees, trees, treesPartial} = overview
 const [baseline, setBaseline] = useState('')
 const latest = history.at(-1)
 const unchanged = latest?.size === size && latest?.worktrees === worktrees && latest?.count === count
 const choices = history.slice(0, unchanged ? -1 : history.length).reverse()
 const previous = choices.find(h => String(h.at) === baseline) || choices[0]
 const max = Math.max(1, ...history.map(h => h.size))
 return (
  <section className="files-stats" aria-label="Storage overview">
   <article>
    <small>
     <HardDrive />
     Project size
    </small>
    <strong>{bytes(size)}</strong>
    <small>{count.toLocaleString()} files · all groups</small>
   </article>
   <article>
    <small>
     <History />
     Storage change
    </small>
    <div className="row spread">
     <strong>{previous ? delta(size - previous.size) : '—'}</strong>
     {history.length > 1 && (
      <div className="files-bars" aria-hidden="true">
       {history.map(h => (
        <i
         key={h.at}
         title={stamp(h.at) + ' · ' + bytes(h.size)}
         style={{height: Math.max(4, (h.size / max) * 100) + '%'}}
         data-baseline={previous?.at === h.at}
        />
       ))}
      </div>
     )}
    </div>
    {previous ? (
     <select aria-label="Compare storage since" value={previous.at} onChange={e => setBaseline(e.target.value)}>
      {choices.map(h => (
       <option key={h.at} value={h.at}>
        Since {stamp(h.at)} · {bytes(h.size)}
       </option>
      ))}
     </select>
    ) : (
     <small>Rescan after a change to compare</small>
    )}
   </article>
   <article>
    <small>
     <GitBranch />
     Agent worktrees
    </small>
    <strong>{bytes(worktrees)}</strong>
    {trees.length ? (
     <details>
      <summary>
       {trees.length} separate {trees.length === 1 ? 'worktree' : 'worktrees'}
       {previous ? ' · ' + delta(worktrees - previous.worktrees) : ''}
      </summary>
      {trees.map(tree => {
       const run = b.runs.find((r: Run) => r.id === tree.id)
       return (
        <button key={tree.id} className="row spread" disabled={!run} onClick={() => openRun(tree.id)}>
         <span className="truncate">
          {run?.profile || 'Builder'} · {tree.id.slice(0, 8)}
         </span>
         <b>{bytes(tree.size)}</b>
        </button>
       )
      })}
     </details>
    ) : (
     <small>Separate from the project</small>
    )}
    {treesPartial && <small className="gold">Some worktrees could not be counted.</small>}
   </article>
  </section>
 )
}

const defaults = {path: '', type: '', query: '', offset: 0, dependencies: false, build: false, git: false}
const groupNames: [Group, string][] = [
 ['dependencies', 'Dependencies'],
 ['build', 'Build output'],
 ['git', 'Git storage']
]
function FileBrowser() {
 const {b, send, notify, fileFocus, setFileFocus} = useOrbit()
 const [settings, set] = useState(defaults)
 const [search, query] = useState('')
 const [data, show] = useState<View>()
 const [file, inspect] = useState<Item | null>(null)
 const [status, setStatus] = useState('Scanning files…')
 const [tab, pick] = useState('Largest')
 const [revision, refresh] = useState(0)
 const scanned = useRef(0)
 const side = useRef<HTMLElement>(null)

 useEffect(() => {
  const timer = setTimeout(() => set(s => (s.query === search ? s : {...s, query: search, offset: 0})), 210)
  return () => clearTimeout(timer)
 }, [search])
 // Read by the scan below when it runs, so new results and board updates alone do not re-run it.
 const latest = useRef({send, data})
 useLayoutEffect(() => {
  latest.current = {send, data}
 })
 useEffect(() => {
  let stale = false,
   timer: ReturnType<typeof setTimeout>
  const focus = fileFocus || ''
  const rescan = scanned.current !== revision
  scanned.current = revision
  setStatus(rescan || !latest.current.data ? 'Scanning files…' : 'Updating…')
  async function load(refresh = false) {
   const answer = await latest.current.send('files', {action: 'view', ...settings, focus, refresh})
   if (stale) return
   if (!answer?.overview) {
    if (answer?.scanning) {
     setStatus('Scanning files…')
     timer = setTimeout(load, 700)
    } else setStatus('Could not load files. Try scanning again.')
    return
   }
   show(answer)
   setStatus('')
   if (focus) {
    setFileFocus('')
    if (answer.focus) {
     inspect(answer.focus)
     query('')
     set({...defaults, dependencies: answer.groups.dependencies, build: answer.groups.build, path: answer.folder})
    } else notify('File unavailable. It may have moved or been excluded.')
   }
  }
  void load(rescan)
  return () => {
   stale = true
   clearTimeout(timer)
  }
 }, [settings, revision, fileFocus, notify, setFileFocus])
 function change(values: Partial<typeof defaults>) {
  set(s => ({...s, offset: 0, ...values}))
 }
 function go(path: string) {
  change({path})
 }
 function reveal(item: Item) {
  inspect(null)
  query('')
  change({path: parent(item.path), type: '', query: ''})
  pick('Folder')
 }
 function more() {
  pick('Folder')
  change({offset: 80})
  side.current?.scrollIntoView({block: 'nearest'})
 }
 const rows: Item[] = data ? (tab === 'Largest' ? data.largest : tab === 'Recent' ? data.recent : data.entries) : []
 const folder = data?.folder || ''
 const crumbs = folder ? folder.split('/').map((name, i, all) => ({name, path: all.slice(0, i + 1).join('/')})) : []
 const categories = data ? Object.keys(data.breakdown).sort((a, b) => data.breakdown[b] - data.breakdown[a]) : []
 if (settings.type && !categories.includes(settings.type)) categories.push(settings.type)
 return (
  <div className="orbit-files">
   <header className="row spread">
    <div className="heading">
     <span className="eyebrow">{b.name} / Storage</span>
     <h1>Files</h1>
    </div>
    <div className="row">
     <small role="status">{status || (data && 'Scanned ' + stamp(data.overview.at))}</small>
     <button disabled={status.endsWith('…')} onClick={() => refresh(n => n + 1)}>
      <RefreshCw className={status.endsWith('…') ? 'spinning' : ''} />
      Rescan
     </button>
    </div>
   </header>
   {data && (
    <>
     <Storage overview={data.overview} />
     {data.overview.partial && <p className="gold">This scan is partial. Some files were inaccessible or exceeded the scan limits.</p>}
     <div className="files-tools">
      <label className="files-search">
       <Search />
       <input
        type="search"
        maxLength={160}
        aria-label="Search files"
        placeholder="Search files in this folder"
        value={search}
        onChange={e => query(e.target.value)}
       />
      </label>
      {groupNames.map(([group, text]) => (
       <button key={group} aria-pressed={settings[group]} onClick={() => change({[group]: !settings[group], path: ''})}>
        <span>{settings[group] && <Check />}</span>
        {text}
        <small>{bytes(data.overview.totals[group])}</small>
       </button>
      ))}
     </div>
     <div className="files-layout" aria-busy={status.endsWith('…')}>
      <section className="files-main">
       <div className="files-path">
        <button className="icon" title="Up one folder" aria-label="Up one folder" disabled={!folder} onClick={() => go(parent(folder))}>
         <ArrowUp />
        </button>
        <nav aria-label="File location">
         <button className="ghost" onClick={() => go('')}>
          <FolderOpen />
          Project
         </button>
         {crumbs.map(({name, path}) => (
          <Fragment key={path}>
           <ChevronRight />
           <button className="ghost" title={name} onClick={() => go(path)}>
            <span className="truncate">{name}</span>
           </button>
          </Fragment>
         ))}
        </nav>
        <strong>
         {bytes(data.size)} <small>· {data.count.toLocaleString()} files</small>
        </strong>
       </div>
       <Treemap key={data.folder + settings.type + settings.query + data.overview.at} data={data} inspect={inspect} go={go} more={more} />
       <div role="group" aria-label="File type filters" className="files-legend">
        <button aria-pressed={!settings.type} onClick={() => change({type: ''})}>
         All types
        </button>
        {categories.map(type => (
         <button
          key={type}
          title={type + ' · ' + bytes(data.breakdown[type] || 0)}
          aria-pressed={settings.type === type}
          onClick={() => change({type: settings.type === type ? '' : type})}>
          <i style={{background: tones[type]}} />
          {type}
         </button>
        ))}
       </div>
      </section>
      <aside ref={side} aria-label="Files list">
       <div className="files-tabs">
        {['Largest', 'Recent', 'Folder'].map(t => (
         <button key={t} aria-pressed={tab === t} onClick={() => pick(t)}>
          {t === 'Recent' && <Clock3 />}
          {t}
         </button>
        ))}
       </div>
       <div className="files-list" key={tab + data.folder + data.offset}>
        <h2>{tab === 'Largest' ? 'Largest files' : tab === 'Recent' ? 'Recently changed' : 'Folder contents'}</h2>
        {rows.map(item => (
         <button
          key={item.path}
          title={title(item)}
          onClick={() => (item.type === 'Folder' ? go(item.path) : inspect(item))}
          onContextMenu={e => {
           if (item.type !== 'Folder') {
            e.preventDefault()
            inspect(item)
           }
          }}>
          <span style={{color: tone(item)}}>{item.type === 'Folder' ? <Folder /> : <File />}</span>
          <span className="stack">
           <b className="truncate">{label(item.path)}</b>
           <small className="truncate">
            {tab === 'Recent' ? stamp(item.modified) : item.type === 'Folder' ? item.count + ' files' : parent(item.path) || 'Project'}
           </small>
          </span>
          <span>{bytes(item.size)}</span>
         </button>
        ))}
        {!rows.length && <p>No matching files</p>}
       </div>
       {tab === 'Folder' && data.total > data.pageSize && (
        <div className="files-pages">
         <button className="icon" aria-label="Previous page" disabled={data.offset === 0} onClick={() => change({offset: data.offset - data.pageSize})}>
          <ChevronLeft />
         </button>
         <small>
          {data.offset + 1}–{Math.min(data.total, data.offset + data.pageSize)} of {data.total}
         </small>
         <button
          className="icon"
          aria-label="Next page"
          disabled={data.offset + data.pageSize >= data.total}
          onClick={() => change({offset: data.offset + data.pageSize})}>
          <ChevronRight />
         </button>
        </div>
       )}
      </aside>
     </div>
     <small>Areas show file sizes in bytes. Scans skip links, private filenames and most hidden files. Git storage appears as a single total.</small>
    </>
   )}
   {file && <FileActions file={file} close={() => inspect(null)} reveal={reveal} />}
  </div>
 )
}

export default function Files() {
 const {b} = useOrbit()
 return <FileBrowser key={b.name} />
}
