import {
  Component, useEffect, useId, useLayoutEffect, useMemo, useRef, useState,
  type CSSProperties, type KeyboardEvent as ReactKeyboardEvent, type PointerEvent as ReactPointerEvent,
  type ReactNode, type SyntheticEvent,
} from 'react'
import {
  ChartGantt, CircleAlert, FileStack, GripHorizontal, Maximize2, Minimize2, MoveDiagonal2, Pin, Workflow, X,
  type LucideIcon,
} from 'lucide-react'
import './visualizer-dock.css'

type View = 'flow'|'timeline'|'files'
type Request = {key:number,ids:string[],label:string,view?:View}
type Props = {
  board:any
  request:Request|null
  renderChart:(view:View,ids:string[])=>ReactNode
}
type Rect = {x:number,y:number,w:number,h:number}
type Bounds = {w:number,h:number}
type Win = {id:string,view:View,ids:string[],label:string,rect:Rect,pinned:boolean,expanded:boolean,z:number}
type Gesture = {id:string,kind:'move'|'resize',pointer:number,sx:number,sy:number,start:Rect}

const VIEWS:{key:View,label:string,icon:LucideIcon}[] = [
  {key:'flow',label:'Thread flow',icon:Workflow},
  {key:'timeline',label:'Run timeline',icon:ChartGantt},
  {key:'files',label:'File activity',icon:FileStack},
]
const MAX_WINDOWS = 4
const EDGE = 8
// About 690×420 px of chart content plus a two-row header (40 px title, 38 px tabs) and borders.
const CHART_W = 690, CHART_H = 420, CHROME = 80
const DEFAULT_W = CHART_W+2, DEFAULT_H = CHART_H+CHROME
const MIN_W = 280, MIN_H = 200
const COMPACT_W = 560
const TOP_CLEAR = 60
const CASCADE = 28
const STEP = 16, BIG_STEP = 64
const MAX_IDS = 40, MAX_COORD = 8000, MAX_RAW = 16000, MAX_OPTIONS = 250, MAX_LABEL = 80
// Task IDs are UUIDs or short counters. Rejecting separators keeps paths out of storage.
const ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,63}$/
const STORAGE_PREFIX = 'orbit.visualizers.v1.'
const FALLBACK:Bounds = {w:1200,h:720}

let serial = 0
const nextId = () => 'vw'+(++serial).toString(36)
// A request object opens at most one window, even across project remounts or Strict Mode.
const handledRequests = new WeakSet<object>()
// Used when storage is denied or full, so layouts survive remounts during this session.
const memory = new Map<string,string>()

const isView = (value:unknown):value is View => value==='flow'||value==='timeline'||value==='files'
const viewName = (view:View) => VIEWS.find(v=>v.key===view)?.label||'Thread flow'
const clamp = (n:number,min:number,max:number) => Math.min(Math.max(n,min),Math.max(min,max))
const finite = (n:unknown):n is number => typeof n==='number'&&Number.isFinite(n)

function fitRect(r:Rect,b:Bounds,mode:'move'|'resize'|'fit'='fit'):Rect {
  const maxW = Math.max(0,b.w-2*EDGE), maxH = Math.max(0,b.h-2*EDGE)
  const minW = Math.min(MIN_W,maxW), minH = Math.min(MIN_H,maxH)
  let w = r.w, h = r.h
  if(mode==='resize'){
    w = Math.min(w,b.w-EDGE-r.x)
    h = Math.min(h,b.h-EDGE-r.y)
  }
  if(b.w<COMPACT_W){
    // Narrow maps use the full width so tabs and controls stay readable.
    h = clamp(h,Math.min(450,maxH),maxH)
    return {x:EDGE,y:Math.round(clamp(r.y,EDGE,b.h-EDGE-h)),w:maxW,h:Math.round(h)}
  }
  w = clamp(w,minW,maxW)
  h = clamp(h,minH,maxH)
  return {
    x:Math.round(clamp(r.x,EDGE,b.w-EDGE-w)),y:Math.round(clamp(r.y,EDGE,b.h-EDGE-h)),
    w:Math.round(w),h:Math.round(h),
  }
}

const fullRect = (b:Bounds):Rect => ({x:EDGE,y:EDGE,w:Math.max(0,b.w-2*EDGE),h:Math.max(0,b.h-2*EDGE)})

function display(win:Win,b:Bounds):Rect {
  if(!b.w||!b.h)return win.rect
  return win.expanded?fullRect(b):fitRect(win.rect,b)
}

// New windows start on the right, below the map filters, and cascade so none hides another.
function place(b:Bounds,taken:Rect[]):Rect {
  const compact = b.w<COMPACT_W
  const maxW = Math.max(0,b.w-2*EDGE), maxH = Math.max(0,b.h-2*EDGE)
  const w = compact?maxW:Math.min(DEFAULT_W,maxW)
  const h = Math.min(compact?Math.max(MIN_H,Math.round(b.h*.6)):DEFAULT_H,maxH)
  const top = b.h-h-EDGE>=TOP_CLEAR?TOP_CLEAR:EDGE
  let first:Rect|null = null
  for(let step=0;step<MAX_WINDOWS*2;step++){
    const r = fitRect({x:b.w-EDGE-w-step*CASCADE,y:top+step*CASCADE,w,h},b)
    first ??= r
    if(!taken.some(t=>Math.abs(t.x-r.x)<CASCADE/2&&Math.abs(t.y-r.y)<CASCADE/2))return r
  }
  return first
}

function rank(wins:Win[]):Win[] {
  const order = [...wins].sort((a,b)=>a.z-b.z)
  return wins.map(w=>{
    const z = order.indexOf(w)+1
    return w.z===z?w:{...w,z}
  })
}

function cleanIds(value:unknown):string[] {
  if(!Array.isArray(value))return []
  const out:string[] = []
  for(const id of value){
    if(typeof id==='string'&&ID_PATTERN.test(id)&&!out.includes(id))out.push(id)
    if(out.length>=MAX_IDS)break
  }
  return out
}

function fnv(text:string,seed:number) {
  let h = seed>>>0
  for(let i=0;i<text.length;i++){
    h ^= text.charCodeAt(i)
    h = Math.imul(h,16777619)>>>0
  }
  return h.toString(16).padStart(8,'0')
}

// Keys are derived from the project label, never from its location on disk.
const storageKey = (project:string) => project?STORAGE_PREFIX+fnv(project,0x811c9dc5)+fnv(project,0x9747b28c):''

function readRaw(key:string):string|null {
  if(memory.has(key))return memory.get(key)
  try{return localStorage.getItem(key)}catch{return null}
}

function writeRaw(key:string,value:string) {
  memory.set(key,value)
  try{
    if(value)localStorage.setItem(key,value)
    else localStorage.removeItem(key)
  }catch{/* Denied or full storage keeps the in-memory copy for this session. */}
}

function load(project:string):Win[] {
  const key = storageKey(project)
  if(!key)return []
  const raw = readRaw(key)
  if(!raw||raw.length>MAX_RAW)return []
  let data:any
  try{data = JSON.parse(raw)}catch{return []}
  if(!data||typeof data!=='object'||data.v!==1||!Array.isArray(data.wins))return []
  const wins:Win[] = []
  for(const item of data.wins.slice(0,MAX_WINDOWS)){
    if(!item||typeof item!=='object'||!isView(item.view))continue
    if(![item.x,item.y,item.w,item.h].every(finite))continue
    wins.push({
      id:nextId(),view:item.view,ids:cleanIds(item.ids),label:'',
      pinned:item.pinned===true,expanded:item.expanded===true,z:wins.length+1,
      rect:{
        x:clamp(Math.round(item.x),0,MAX_COORD),y:clamp(Math.round(item.y),0,MAX_COORD),
        w:clamp(Math.round(item.w),MIN_W,MAX_COORD),h:clamp(Math.round(item.h),MIN_H,MAX_COORD),
      },
    })
  }
  return wins
}

function persist(project:string,wins:Win[]) {
  const key = storageKey(project)
  if(!key)return
  const value = wins.length?JSON.stringify({v:1,wins:[...wins].sort((a,b)=>a.z-b.z).map(w=>({
    view:w.view,ids:w.ids.slice(0,MAX_IDS),x:w.rect.x,y:w.rect.y,w:w.rect.w,h:w.rect.h,pinned:w.pinned,expanded:w.expanded,
  }))}):''
  if(value.length>MAX_RAW||readRaw(key)===value)return
  writeRaw(key,value)
}

function titleOf(task:any) {
  const title = typeof task?.title==='string'?task.title.trim():''
  return title?title.slice(0,90):'Untitled task'
}

function scopeLabel(win:Win,ids:string[],lookup:Map<string,any>) {
  if(!ids.length)return 'All threads'
  if(win.label&&ids.length===win.ids.length)return win.label
  const first = titleOf(lookup.get(ids[0]))
  return ids.length===1?first:first+' + '+(ids.length-1)+' more'
}

class ChartBoundary extends Component<{reset:string,children:ReactNode},{failed:boolean}> {
  state = {failed:false}
  static getDerivedStateFromError(){return {failed:true}}
  componentDidUpdate(prev:{reset:string}){
    if(prev.reset!==this.props.reset&&this.state.failed)this.setState({failed:false})
  }
  render(){
    return this.state.failed?
      <div className="vdock-fallback" role="alert"><CircleAlert/>This view could not be displayed.</div>:
      this.props.children
  }
}

const stop = (e:SyntheticEvent) => e.stopPropagation()
const controls = 'button:not(.vdock-grip),select,input,textarea,a,[role=tab]'

function Dock({project,board,request,renderChart,seen}:Props&{project:string,seen:{current:number|null}}) {
  const uid = useId()
  const root = useRef<HTMLDivElement>(null)
  const [wins,setWins] = useState<Win[]>(()=>load(project))
  const current = useRef(wins)
  const [bounds,setBounds] = useState<Bounds>({w:0,h:0})
  const boundsRef = useRef(bounds)
  boundsRef.current = bounds
  const gesture = useRef<Gesture|null>(null)
  const [moving,setMoving] = useState('')
  const [live,setLive] = useState('')
  const [notice,setNotice] = useState<{text:string,n:number}|null>(null)
  const focusNext = useRef('')
  const said = useRef(0)
  const idCache = useRef(new Map<string,string[]>())
  const tasks:any[]|null = Array.isArray(board?.tasks)?board.tasks:null
  const known = !!tasks
  const lookup = useMemo(()=>{
    const map = new Map<string,any>()
    for(const t of tasks||[])if(t&&typeof t.id==='string'&&ID_PATTERN.test(t.id))map.set(t.id,t)
    return map
  },[tasks])
  const options = useMemo(()=>[...lookup.values()].slice(0,MAX_OPTIONS).map(t=>({id:t.id as string,title:titleOf(t)})),[lookup])

  function apply(change:(wins:Win[])=>Win[]) {
    const next = change(current.current)
    if(next===current.current)return
    current.current = next
    setWins(next)
  }
  const update = (id:string,change:(win:Win)=>Win) => apply(ws=>ws.map(w=>w.id===id?change(w):w))

  function say(text:string,visible=false) {
    said.current++
    // Alternate a trailing space so repeated messages are announced again.
    setLive(text+(said.current%2?' ':''))
    if(visible)setNotice({text,n:said.current})
  }

  function activate(id:string) {
    apply(ws=>{
      const top = Math.max(0,...ws.map(w=>w.z))
      const target = ws.find(w=>w.id===id)
      if(!target||target.z===top)return ws
      return rank(ws.map(w=>w.id===id?{...w,z:top+1}:w))
    })
  }

  function open(req:Request) {
    const view = isView(req.view)?req.view:'flow'
    const asked = Array.isArray(req.ids)?req.ids:[]
    const ids = cleanIds(asked).filter(id=>!known||lookup.has(id))
    if(asked.length&&!ids.length){
      say('Those tasks are no longer on this map, so no visualizer was opened.',true)
      return
    }
    const label = ids.length&&typeof req.label==='string'?req.label.trim().slice(0,MAX_LABEL):''
    const b = bounds.w&&bounds.h?bounds:FALLBACK
    let rest = current.current
    let replaced:Win|null = null
    if(rest.length>=MAX_WINDOWS){
      replaced = rest.filter(w=>!w.pinned).sort((a,c)=>a.z-c.z)[0]||null
      if(!replaced){
        say('All '+MAX_WINDOWS+' visualizer windows are pinned. Unpin or close one to open another.',true)
        return
      }
      rest = rest.filter(w=>w!==replaced)
    }
    const rect = replaced?display({...replaced,expanded:false},b):place(b,rest.map(w=>display(w,b)))
    const win:Win = {id:nextId(),view,ids,label,rect,pinned:false,expanded:false,z:Math.max(0,...rest.map(w=>w.z))+1}
    apply(()=>rank([...rest,win]))
    focusNext.current = win.id
    const scope = scopeLabel(win,ids,lookup)
    if(replaced)say('Up to '+MAX_WINDOWS+' visualizers can be open. Replaced the least recently used unpinned window with '+viewName(view)+' · '+scope+'.',true)
    else say('Opened '+viewName(view)+' · '+scope+'.')
  }

  // Each new request key opens one window, including repeat requests for the same scope.
  useEffect(()=>{
    if(!request||typeof request!=='object'||!finite(request.key))return
    if(handledRequests.has(request)||seen.current===request.key)return
    handledRequests.add(request)
    seen.current = request.key
    open(request)
  },[request])

  useEffect(()=>{
    const id = focusNext.current
    if(!id)return
    focusNext.current = ''
    root.current?.querySelector<HTMLElement>('[data-vdock-window="'+id+'"]')?.focus({preventScroll:true})
  },[wins])

  // Drop references to removed tasks. An empty list during loading never resets a scope.
  const signature = known&&lookup.size?[...lookup.keys()].join('\n'):null
  useEffect(()=>{
    if(signature===null)return
    let reset = 0
    apply(ws=>{
      let changed = false
      const next = ws.map(w=>{
        const ids = w.ids.filter(id=>lookup.has(id))
        if(ids.length===w.ids.length)return w
        changed = true
        if(!ids.length)reset++
        return {...w,ids,label:''}
      })
      return changed?next:ws
    })
    if(reset)say(reset===1?'A visualizer scope was reset to All threads because its tasks were removed.':
      reset+' visualizer scopes were reset to All threads because their tasks were removed.')
  },[signature])

  useEffect(()=>{
    if(!gesture.current)persist(project,wins)
  },[wins])

  useLayoutEffect(()=>{
    const el = root.current
    if(!el)return
    const measure = () => {
      const w = el.clientWidth, h = el.clientHeight
      setBounds(b=>b.w===w&&b.h===h?b:{w,h})
    }
    measure()
    if(typeof ResizeObserver==='undefined'){
      window.addEventListener('resize',measure)
      return ()=>window.removeEventListener('resize',measure)
    }
    const observer = new ResizeObserver(measure)
    observer.observe(el)
    return ()=>observer.disconnect()
  },[])

  // The map reads shortcuts in a capture handler on an ancestor. Keys that would
  // change map selection, focus, clipboard, layout history or open its menu stop
  // here, only when they come from a visualizer control. Text fields keep them.
  useEffect(()=>{
    function guard(e:KeyboardEvent) {
      const el = root.current, target = e.target
      if(!el||!(target instanceof Element)||!el.contains(target))return
      if(target.closest('input,textarea,select,[contenteditable=true]'))return
      const key = e.key.toLowerCase()
      const command = (e.ctrlKey||e.metaKey)&&!e.altKey&&key.length===1&&'acdgvyz'.includes(key)
      if(key!=='escape'&&key!=='contextmenu'&&!(e.shiftKey&&key==='f10')&&!command)return
      e.stopPropagation()
      if(key==='escape'){
        const id = target.closest('[data-vdock-window]')?.getAttribute('data-vdock-window')
        const win = current.current.find(w=>w.id===id)
        if(win?.expanded){
          e.preventDefault()
          update(win.id,w=>({...w,expanded:false}))
          say('Window restored.')
        }
      }
    }
    window.addEventListener('keydown',guard,true)
    return ()=>window.removeEventListener('keydown',guard,true)
  },[])

  useEffect(()=>{
    if(!notice)return
    const timer = window.setTimeout(()=>setNotice(null),6500)
    return ()=>window.clearTimeout(timer)
  },[notice])

  function close(id:string) {
    const win = current.current.find(w=>w.id===id)
    if(!win)return
    const rest = current.current.filter(w=>w.id!==id)
    apply(()=>rank(rest))
    idCache.current.delete(id)
    say('Closed '+viewName(win.view)+' visualizer.')
    const next = [...rest].sort((a,b)=>b.z-a.z)[0]
    requestAnimationFrame(()=>{
      const el = root.current
      if(!el)return
      const target = next?el.querySelector<HTMLElement>('[data-vdock-window="'+next.id+'"]'):
        el.parentElement?.closest<HTMLElement>('[tabindex]')
      target?.focus({preventScroll:true})
    })
  }

  function toggleExpand(win:Win) {
    activate(win.id)
    update(win.id,w=>({...w,expanded:!w.expanded}))
    say(win.expanded?'Window restored.':'Window expanded to the map.')
  }

  function togglePin(win:Win) {
    update(win.id,w=>({...w,pinned:!w.pinned}))
    say(win.pinned?'Window unpinned. It can be moved and resized.':'Window pinned. Position and size are locked.')
  }

  function chooseView(id:string,view:View) {
    update(id,w=>w.view===view?w:{...w,view})
  }

  function chooseScope(id:string,value:string) {
    if(value==='~')return
    const ids = value==='*'?[]:cleanIds([value]).filter(x=>!known||lookup.has(x))
    update(id,w=>({...w,ids,label:''}))
  }

  function tabKey(e:ReactKeyboardEvent,win:Win) {
    const i = VIEWS.findIndex(v=>v.key===win.view)
    const n = e.key==='ArrowRight'?(i+1)%VIEWS.length:e.key==='ArrowLeft'?(i+VIEWS.length-1)%VIEWS.length:
      e.key==='Home'?0:e.key==='End'?VIEWS.length-1:-1
    if(n<0)return
    e.preventDefault()
    chooseView(win.id,VIEWS[n].key)
    const id = uid+'-'+win.id+'-tab-'+VIEWS[n].key
    requestAnimationFrame(()=>document.getElementById(id)?.focus())
  }

  function nudge(e:ReactKeyboardEvent,win:Win,kind:'move'|'resize') {
    const d = ({ArrowLeft:[-1,0],ArrowRight:[1,0],ArrowUp:[0,-1],ArrowDown:[0,1]} as Record<string,number[]>)[e.key]
    if(!d)return
    e.preventDefault()
    if(win.pinned||win.expanded){
      say(win.pinned?'This window is pinned. Unpin it to move or resize.':'Restore this window to move or resize it.')
      return
    }
    const b = boundsRef.current
    if(!b.w||!b.h)return
    const step = e.shiftKey?BIG_STEP:STEP
    const r = display(win,b)
    const next = kind==='move'?{...r,x:r.x+d[0]*step,y:r.y+d[1]*step}:{...r,w:r.w+d[0]*step,h:r.h+d[1]*step}
    update(win.id,w=>({...w,rect:fitRect(next,b,kind)}))
  }

  function begin(e:ReactPointerEvent<HTMLElement>,win:Win,kind:'move'|'resize') {
    if(!e.isPrimary||(e.pointerType==='mouse'&&e.button!==0))return
    if(kind==='move'&&(e.target as Element).closest(controls))return
    if(win.pinned||win.expanded)return
    const b = boundsRef.current
    if(!b.w||!b.h)return
    e.preventDefault()
    try{e.currentTarget.setPointerCapture(e.pointerId)}catch{/* Dragging still follows pointer events over the window. */}
    gesture.current = {id:win.id,kind,pointer:e.pointerId,sx:e.clientX,sy:e.clientY,start:display(win,b)}
    setMoving(win.id)
    const section = e.currentTarget.closest<HTMLElement>('[data-vdock-window]')
    if(section&&!section.contains(document.activeElement))section.focus({preventScroll:true})
  }

  function drag(e:ReactPointerEvent<HTMLElement>) {
    const g = gesture.current
    if(!g||g.pointer!==e.pointerId)return
    e.preventDefault()
    const dx = e.clientX-g.sx, dy = e.clientY-g.sy
    const next = g.kind==='move'?{...g.start,x:g.start.x+dx,y:g.start.y+dy}:{...g.start,w:g.start.w+dx,h:g.start.h+dy}
    update(g.id,w=>({...w,rect:fitRect(next,boundsRef.current,g.kind)}))
  }

  function end(e:ReactPointerEvent<HTMLElement>) {
    const g = gesture.current
    if(!g||g.pointer!==e.pointerId)return
    gesture.current = null
    setMoving('')
    try{if(e.currentTarget.hasPointerCapture(e.pointerId))e.currentTarget.releasePointerCapture(e.pointerId)}catch{/* Already released. */}
    persist(project,current.current)
  }

  // Charts receive a stable array while the scope is unchanged, so dragging never refreshes them.
  function scopeIds(win:Win) {
    const ids = known?win.ids.filter(id=>lookup.has(id)):win.ids
    const cached = idCache.current.get(win.id)
    if(cached&&cached.length===ids.length&&cached.every((id,i)=>id===ids[i]))return cached
    idCache.current.set(win.id,ids)
    return ids
  }

  const measured = bounds.w>0&&bounds.h>0
  const compact = measured&&bounds.w<COMPACT_W
  const top = Math.max(0,...wins.map(w=>w.z))

  return <div ref={root} className="vdock">
    {wins.map((win,index)=>{
      const rect = display(win,bounds)
      const ids = scopeIds(win)
      const label = scopeLabel(win,ids,lookup)
      const base = uid+'-'+win.id
      const titleId = base+'-title', panelId = base+'-panel'
      const tabId = (view:View) => base+'-tab-'+view
      const locked = win.pinned||win.expanded
      const scopeValue = !ids.length?'*':ids.length===1?ids[0]:'~'
      const listed = ids.length===1&&!options.some(o=>o.id===ids[0])
      const style:CSSProperties = {
        transform:'translate('+rect.x+'px,'+rect.y+'px)',width:rect.w,height:rect.h,zIndex:win.z,
        visibility:measured?undefined:'hidden',
      }
      const className = ['vdock-win react-flow__panel nokey nodrag nopan nowheel',
        win.z===top&&'is-active',win.pinned&&'is-pinned',win.expanded&&'is-expanded',
        moving===win.id&&'is-moving',compact&&'is-compact'].filter(Boolean).join(' ')
      return <section key={win.id} data-vdock-window={win.id} className={className} style={style} tabIndex={-1}
        aria-labelledby={titleId} aria-roledescription="visualizer window"
        onPointerDownCapture={()=>activate(win.id)} onFocus={()=>activate(win.id)}
        onWheel={stop} onContextMenu={stop}>
        <header className="vdock-head" onPointerDown={e=>begin(e,win,'move')} onPointerMove={drag}
          onPointerUp={end} onPointerCancel={end} onLostPointerCapture={end}
          onDoubleClick={e=>{if(!win.pinned&&!(e.target as Element).closest(controls))toggleExpand(win)}}>
          <button type="button" className="vdock-btn vdock-grip" aria-label="Move window"
            aria-disabled={locked||undefined} aria-keyshortcuts="ArrowUp ArrowDown ArrowLeft ArrowRight"
            title={win.pinned?'Pinned · Unpin to move':win.expanded?'Restore to move':'Drag or use arrow keys to move · Shift for larger steps'}
            onKeyDown={e=>nudge(e,win,'move')}><GripHorizontal/></button>
          <h2 className="vdock-title" id={titleId}>
            <span className="vdock-eyebrow">Activity {index+1} · {viewName(win.view)}</span>
            <span className="vdock-scope" title={label}>{label}</span>
          </h2>
          <button type="button" className="vdock-btn" aria-label="Pin window" aria-pressed={win.pinned}
            title={win.pinned?'Unpin position and size':'Pin position and size'} onClick={()=>togglePin(win)}><Pin/></button>
          <button type="button" className="vdock-btn" aria-label={win.expanded?'Restore window':'Expand window'}
            title={win.expanded?'Restore window (Esc)':'Expand to the map'} onClick={()=>toggleExpand(win)}>
            {win.expanded?<Minimize2/>:<Maximize2/>}</button>
          <button type="button" className="vdock-btn vdock-close" aria-label="Close visualizer" title="Close visualizer"
            onClick={()=>close(win.id)}><X/></button>
        </header>
        <div className="vdock-bar">
          <div className="vdock-tabs" role="tablist" aria-label="Visualizer views">
            {VIEWS.map(v=>{
              const Icon = v.icon
              const selected = v.key===win.view
              return <button type="button" key={v.key} role="tab" id={tabId(v.key)} className="vdock-tab"
                aria-selected={selected} aria-controls={panelId} aria-label={v.label} title={v.label}
                tabIndex={selected?0:-1} onClick={()=>chooseView(win.id,v.key)} onKeyDown={e=>tabKey(e,win)}>
                <Icon/><span>{v.label}</span>
              </button>
            })}
          </div>
          <select className="vdock-select" aria-label="Visualizer scope" title={'Scope · '+label} value={scopeValue}
            onChange={e=>chooseScope(win.id,e.target.value)}>
            <option value="*">All threads</option>
            {ids.length>1&&<option value="~">{label} ({ids.length} tasks)</option>}
            {listed&&<option value={ids[0]}>{label}</option>}
            {options.map(o=><option key={o.id} value={o.id}>{o.title}</option>)}
          </select>
        </div>
        <div className="vdock-body" role="tabpanel" id={panelId} aria-labelledby={tabId(win.view)} tabIndex={0}>
          <ChartBoundary reset={win.view+'|'+ids.join(',')}>{renderChart(win.view,ids)}</ChartBoundary>
        </div>
        {!locked&&<button type="button" className="vdock-resize" aria-label="Resize window"
          aria-keyshortcuts="ArrowUp ArrowDown ArrowLeft ArrowRight"
          title="Drag or use arrow keys to resize · Shift for larger steps"
          onPointerDown={e=>begin(e,win,'resize')} onPointerMove={drag} onPointerUp={end}
          onPointerCancel={end} onLostPointerCapture={end} onKeyDown={e=>nudge(e,win,'resize')}><MoveDiagonal2/></button>}
      </section>
    })}
    {notice&&<div className="vdock-notice react-flow__panel nokey nodrag nopan nowheel" key={notice.n} onWheel={stop} onContextMenu={stop}>
      <CircleAlert/><span>{notice.text}</span>
      <button type="button" className="vdock-btn" aria-label="Dismiss message" onClick={()=>setNotice(null)}><X/></button>
    </div>}
    <span className="vdock-sr" role="status" aria-live="polite">{live}</span>
  </div>
}

export default function VisualizerDock(props:Props) {
  const project = typeof props.board?.name==='string'?props.board.name:''
  // Survives project switches so a pending request never reopens in another project.
  const seen = useRef<number|null>(null)
  return <Dock key={'project:'+project} project={project} seen={seen} {...props}/>
}
