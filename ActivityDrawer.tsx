import {useEffect,useId,useLayoutEffect,useMemo,useRef,useState} from 'react'
import type {DragEvent,KeyboardEvent,PointerEvent,SyntheticEvent} from 'react'
import {Activity,Bot,ChevronDown,CircleAlert,Clock3,Search,Terminal,Users,X} from 'lucide-react'
import {effortName,modelName} from './client'
import {
  ALL,BAR_HEIGHT,MOBILE_BREAKPOINT,PROFILE_DRAG_TYPE,ROW_CAP,TAB_LABELS,TABS,
  buildAgentRows,buildRunRows,buildTraceRows,boardProfiles,clampHeight,eligibleTasks,elapsedLabel,
  filterRows,formatCount,keyHeight,loadState,maxHeight,safeStorage,saveState,slotsLabel,statusOptions,
  statusTone,summarize,windowRows,
  type AgentRow,type DrawerState,type RunRow,type Tab,type TaskChoice,type TraceRow,
} from './activity-drawer.ts'
import './activity-drawer.css'

type Props={
  board:any,
  storageKey:string,
  onOpenTask:(taskId:string)=>void,
  onAssign:(taskId:string,profile:string)=>void|Promise<void>,
  reduced:boolean,
}

const TAB_ICONS={runs:Bot,trace:Terminal,agents:Users}
const EMPTY:Record<Tab,string>={
  runs:'No agent runs yet. Runs appear here when agents start work.',
  trace:'Commands and results will appear here.',
  agents:'No worker profiles in this team.',
}
// Keeps pointer and wheel input that lands on the drawer away from the map's pan and zoom.
// Only the drawer's own box receives these events, so the map outside it is unaffected.
const stop=(e:SyntheticEvent)=>e.stopPropagation()

function useNarrow(){
  const query='(max-width: '+(MOBILE_BREAKPOINT-0.02)+'px)'
  const read=()=>typeof window!=='undefined'&&typeof window.matchMedia==='function'&&window.matchMedia(query).matches
  const [narrow,setNarrow]=useState(read)
  useEffect(()=>{
    if(typeof window==='undefined'||typeof window.matchMedia!=='function')return
    const list=window.matchMedia(query)
    const change=()=>setNarrow(list.matches)
    change()
    list.addEventListener('change',change)
    return ()=>list.removeEventListener('change',change)
  },[query])
  return narrow
}

function safely<T>(build:()=>T,fallback:T):[T,boolean]{
  try{return [build(),false]}catch{return [fallback,true]}
}

function Row({taskId,label,onOpenTask,className,children}:{taskId:string,label:string,onOpenTask:(id:string)=>void,className:string,children:any}){
  return <li className={'ad-item '+className}>
    {taskId?<button type="button" className="ad-row" title={label} onClick={()=>onOpenTask(taskId)}>
      <span className="ad-sr">Open task · </span>{children}</button>:
      <div className="ad-row ad-static">{children}</div>}
  </li>
}

function RunItem({row,now,onOpenTask}:{row:RunRow,now:number,onOpenTask:(id:string)=>void}){
  const tone=statusTone(row.status,row.live)
  const model=modelName(row.model)||(row.role==='Verification'?'Configured check':'Model unavailable')
  const effort=row.effort?effortName(row.model,row.effort)+' effort':''
  const time=elapsedLabel(row.start,row.end,now)
  return <Row taskId={row.taskId} className="ad-run" onOpenTask={onOpenTask}
    label={'Open task '+row.title+' · '+row.profile+' · '+row.status}>
    <span className="ad-main">
      <b className="truncate">{row.title}</b>
      <small className="truncate">{row.profile}{row.role&&row.role!==row.profile?' · '+row.role:''}</small>
    </span>
    <span className={'ad-status row '+tone}><i className="signal"/><span className="truncate">{row.status}</span>
      {row.phase&&<small className="truncate">{row.phase}</small>}</span>
    <span className="ad-model">
      <span className="truncate">{model}</span>
      {effort&&<small className="truncate">{effort}</small>}
    </span>
    <span className="ad-time row mono" title={row.live?'Elapsed':'Duration'}><Clock3/>{time}</span>
    {row.failure&&<span className="ad-failure row">
      <span className="ad-chip red"><CircleAlert/>{row.failure.kind}</span>
      {row.failure.summary&&<span className="truncate" title={row.failure.summary}>{row.failure.summary}</span>}
    </span>}
  </Row>
}

function TraceItem({row,onOpenTask}:{row:TraceRow,onOpenTask:(id:string)=>void}){
  const time=row.time?new Date(row.time).toTimeString().slice(0,8):'—'
  return <Row taskId={row.taskId} className="ad-trace" onOpenTask={onOpenTask}
    label={'Open task for event '+row.title+' at '+time}>
    <time>{time}</time>
    <b className="truncate">{row.title||row.group}</b>
    <span className="truncate muted" title={row.msg}>{row.msg}</span>
  </Row>
}

function AgentItem({row,tasks,onOpenTask,onAssign}:{row:AgentRow,tasks:TaskChoice[],
  onOpenTask:(id:string)=>void,onAssign:Props['onAssign']}){
  const [choice,setChoice]=useState('')
  const [busy,setBusy]=useState(false)
  const [problem,setProblem]=useState('')
  const valid=tasks.some(t=>t.id===choice)
  const select=useId()
  async function assign(){
    if(!valid||busy)return
    setBusy(true);setProblem('')
    try{await onAssign(choice,row.name);setChoice('')}
    catch{setProblem('Assignment did not complete.')}
    finally{setBusy(false)}
  }
  return <li className="ad-item ad-agent">
    {/* Drag source for the map: same MIME type and payload as the shelf at Map.tsx:933-936. */}
    <div className="ad-drag row" draggable title={'Drag '+row.name+' onto a task on the map to assign'}
      onDragStart={(e:DragEvent<HTMLDivElement>)=>{
        e.dataTransfer.effectAllowed='copy'
        e.dataTransfer.setData(PROFILE_DRAG_TYPE,row.name)
      }}>
      <Bot/>
      <span className="ad-main">
        <b className="truncate">{row.name}</b>
        <small className="truncate">{row.role||'Worker'}</small>
      </span>
    </div>
    <span className={'ad-load row '+(row.load?'green':'muted')}>
      <i className="signal"/>{row.load?row.load+(row.load===1?' live run':' live runs'):'Idle'}
      <small>{row.assigned} open {row.assigned===1?'task':'tasks'} assigned</small>
    </span>
    {row.currentTaskId?<button type="button" className="ad-current truncate" title={'Open '+row.currentTitle}
      onClick={()=>onOpenTask(row.currentTaskId)}>{row.currentTitle||'Current task'}</button>:<span/>}
    <span className="ad-assign row">
      <label className="ad-sr" htmlFor={select}>Task to assign to {row.name}</label>
      <select id={select} value={choice} disabled={busy||!tasks.length} onChange={e=>setChoice(e.target.value)}>
        <option value="">{tasks.length?'Choose a task':'No eligible tasks'}</option>
        {tasks.map(t=><option key={t.id} value={t.id}>{t.title}</option>)}
      </select>
      <button type="button" disabled={!valid||busy} onClick={assign}>{busy?'Assigning…':'Assign'}</button>
    </span>
    {problem&&<small className="ad-problem red" role="status">{problem}</small>}
  </li>
}

export default function ActivityDrawer({board,storageKey,onOpenTask,onAssign,reduced}:Props){
  const storage=useMemo(safeStorage,[])
  const [stored,setStored]=useState(()=>({key:storageKey,state:loadState(storage,storageKey)}))
  // A different storage key is a different workspace: read its own saved state.
  const current=stored.key===storageKey?stored:{key:storageKey,state:loadState(storage,storageKey)}
  if(current!==stored)setStored(current)
  const state=current.state
  const update=(patch:Partial<DrawerState>)=>setStored(prev=>{
    const next={key:prev.key,state:{...prev.state,...patch}}
    saveState(storage,next.key,next.state)
    return next
  })

  const root=useRef<HTMLDivElement>(null)
  const tabRefs=useRef<Partial<Record<Tab,HTMLButtonElement>>>({})
  const drag=useRef<{y:number,height:number,id:number}|null>(null)
  const [dragHeight,setDragHeight]=useState<number|null>(null)
  const [parentHeight,setParentHeight]=useState(0)
  const [query,setQuery]=useState('')
  const [offset,setOffset]=useState(0)
  const [now,setNow]=useState(Date.now)
  const narrow=useNarrow()
  const ids=useId()
  const bodyId=ids+'-body'

  // Measure the positioned parent the drawer is docked in.
  useLayoutEffect(()=>{
    const el=root.current
    const parent=(el?.offsetParent as HTMLElement|null)||el?.parentElement
    if(!parent)return
    const measure=()=>setParentHeight(parent.clientHeight)
    measure()
    if(typeof ResizeObserver==='undefined')return
    const observer=new ResizeObserver(measure)
    observer.observe(parent)
    return ()=>observer.disconnect()
  },[])

  // Wheel input inside the drawer scrolls the drawer, never the map underneath.
  useEffect(()=>{
    const el=root.current
    if(!el)return
    const wheel=(e:WheelEvent)=>e.stopPropagation()
    el.addEventListener('wheel',wheel,{passive:true})
    return ()=>el.removeEventListener('wheel',wheel)
  },[])

  const loading=board==null
  const summary=useMemo(()=>summarize(board),[board])
  const tab=state.tab
  const status=state.filters[tab]||ALL
  const hasLive=!!summary.active

  // Display clock for elapsed times only; it never starts or schedules work.
  useEffect(()=>{
    if(!state.open||tab!=='runs'||!hasLive)return
    setNow(Date.now())
    const tick=setInterval(()=>setNow(Date.now()),1000)
    return ()=>clearInterval(tick)
  },[state.open,tab,hasLive])

  useEffect(()=>setOffset(0),[tab,status,query,storageKey])

  const [rows,failed]=useMemo(()=>{
    if(loading)return [[],false] as [any[],boolean]
    return safely<any[]>(()=>tab==='runs'?buildRunRows(board):tab==='trace'?buildTraceRows(board):buildAgentRows(board),[])
  },[board,tab,loading])
  const tasks=useMemo(()=>tab==='agents'&&!loading?safely(()=>eligibleTasks(board),[])[0]:[],[board,tab,loading])
  const profilesKnown=tab!=='agents'||loading||!!safely(()=>boardProfiles(board),null)[0]
  const filtered=filterRows(rows,query,status)
  const page=windowRows(filtered.rows,offset,ROW_CAP)
  const options=statusOptions(rows,status)

  const open=state.open
  const sheet=narrow
  const height=open&&!sheet?clampHeight(dragHeight??state.height,parentHeight):undefined
  const max=maxHeight(parentHeight)

  function selectTab(next:Tab,focus=false){
    update({tab:next})
    if(focus)tabRefs.current[next]?.focus()
  }
  function tabKey(e:KeyboardEvent<HTMLButtonElement>){
    const index=TABS.indexOf(tab)
    const next=e.key==='ArrowRight'?TABS[(index+1)%TABS.length]:e.key==='ArrowLeft'?TABS[(index+TABS.length-1)%TABS.length]:
      e.key==='Home'?TABS[0]:e.key==='End'?TABS[TABS.length-1]:null
    if(!next)return
    e.preventDefault()
    selectTab(next,true)
  }
  function clearFilters(){
    setQuery('')
    update({filters:{...state.filters,[tab]:ALL}})
  }

  function resizeStart(e:PointerEvent<HTMLDivElement>){
    if(e.button!==0)return
    e.preventDefault()
    const start=clampHeight(state.height,parentHeight)
    drag.current={y:e.clientY,height:start,id:e.pointerId}
    e.currentTarget.setPointerCapture?.(e.pointerId)
    setDragHeight(start)
  }
  function resizeMove(e:PointerEvent<HTMLDivElement>){
    const d=drag.current
    if(!d||d.id!==e.pointerId)return
    setDragHeight(clampHeight(d.height+d.y-e.clientY,parentHeight))
  }
  function resizeEnd(e:PointerEvent<HTMLDivElement>){
    const d=drag.current
    if(!d||d.id!==e.pointerId)return
    drag.current=null
    e.currentTarget.releasePointerCapture?.(e.pointerId)
    const value=clampHeight(d.height+d.y-e.clientY,parentHeight)
    setDragHeight(null)
    update({height:value})
  }
  function resizeKey(e:KeyboardEvent<HTMLDivElement>){
    const value=keyHeight(e.key,state.height,parentHeight,e.shiftKey)
    if(value==null)return
    e.preventDefault()
    update({height:value})
  }

  const attentionDetail=summary.known?
    formatCount(summary.approvals)+(summary.approvals===1?' approval':' approvals')+' · '+
    formatCount(summary.failures)+' failed · '+formatCount(summary.blocked)+' blocked':
    'Not reported yet'
  const slots=slotsLabel(summary)
  const barLabel=loading?'Activity · loading':
    'Activity · '+formatCount(summary.active)+' active runs · '+formatCount(summary.attention)+' need attention ('+attentionDetail+') · '+slots+' worker slots used'

  const classes=['activity-drawer','nowheel','nopan','nodrag',open?'is-open':'',sheet?'is-sheet':'',
    reduced?'is-reduced':'',dragHeight!=null?'is-resizing':''].filter(Boolean).join(' ')

  // `nowheel nopan nodrag` make React Flow ignore input that starts here, and the existing
  // [data-vdock-window] opt-out (Map.tsx:738, 779, 790) keeps map shortcuts, context menus and
  // pane focus away when the drawer is mounted inside the map panel. React-level stops cover the
  // map's own React handlers; everything outside the drawer's box is untouched.
  return <div ref={root} className={classes} style={height!=null?{height}:undefined}
    data-vdock-window="activity-drawer" role="region" aria-label="Activity"
    onPointerDown={stop} onMouseDown={stop} onTouchStart={stop} onDoubleClick={stop}>
    {open&&!sheet&&<div className="ad-handle" role="separator" tabIndex={0} aria-orientation="horizontal"
      aria-label="Resize activity drawer" aria-controls={bodyId}
      aria-valuemin={BAR_HEIGHT} aria-valuemax={max??undefined} aria-valuenow={height}
      title="Drag or use the arrow keys to resize"
      onPointerDown={resizeStart} onPointerMove={resizeMove} onPointerUp={resizeEnd} onPointerCancel={resizeEnd}
      onKeyDown={resizeKey}><span/></div>}
    <button type="button" className="ad-bar row" aria-expanded={open} aria-controls={bodyId} aria-label={barLabel}
      onClick={()=>update({open:!open})}>
      <Activity className="ad-mark"/>
      <span className="ad-title">Activity</span>
      <span className="ad-stat" title="Active runs"><b>{formatCount(summary.active)}</b> active</span>
      <span className={'ad-stat'+(summary.attention?' gold':'')} title={attentionDetail}>
        <b>{formatCount(summary.attention)}</b> need attention
        <small className="ad-detail">{summary.known?attentionDetail:''}</small>
      </span>
      <span className="ad-stat" title="Worker slots used / total"><b>{slots}</b> slots</span>
      <span className="space"/>
      {loading&&<small className="ad-detail">Loading…</small>}
      <ChevronDown className="ad-chevron"/>
    </button>
    {open&&<div className="ad-body" id={bodyId}>
      <div className="ad-tools row">
        <div className="ad-tabs row" role="tablist" aria-label="Activity">
          {TABS.map(id=>{
            const Icon=TAB_ICONS[id]
            return <button key={id} type="button" role="tab" id={ids+'-tab-'+id} aria-selected={tab===id}
              aria-controls={ids+'-panel'} tabIndex={tab===id?0:-1} className="ad-tab row"
              ref={el=>{tabRefs.current[id]=el||undefined}} onClick={()=>selectTab(id)} onKeyDown={tabKey}>
              <Icon/>{TAB_LABELS[id]}
            </button>
          })}
        </div>
        <span className="space"/>
        <label className="ad-search row"><Search/>
          <span className="ad-sr">Search {TAB_LABELS[tab]}</span>
          <input type="search" value={query} placeholder="Search" onChange={e=>setQuery(e.target.value)}
            onKeyDown={e=>{if(e.key==='Escape'&&query){e.stopPropagation();setQuery('')}}}/>
        </label>
        <label className="ad-filter row"><span className="ad-sr">Filter {TAB_LABELS[tab]} by status</span>
          <select value={status} onChange={e=>update({filters:{...state.filters,[tab]:e.target.value}})}>
            {options.map(o=><option key={o} value={o}>{o===ALL?'All statuses':o}</option>)}
          </select>
        </label>
        {filtered.hidden>0&&<span className="ad-hidden row" role="status">
          {filtered.hidden} hidden by filter
          <button type="button" className="ghost" onClick={clearFilters}><X/>Clear</button>
        </span>}
      </div>
      <div className="ad-panel" role="tabpanel" id={ids+'-panel'} aria-labelledby={ids+'-tab-'+tab}>
        {loading?<p className="ad-empty" role="status">Loading activity…</p>:
          failed?<p className="ad-empty">Activity is not available for this board right now.</p>:
          !profilesKnown?<p className="ad-empty">This board does not report agent profiles.</p>:
          !rows.length?<p className="ad-empty">{EMPTY[tab]}</p>:
          !filtered.rows.length?<p className="ad-empty">No {TAB_LABELS[tab].toLowerCase()} match the search or filter.</p>:
          <>
            {page.newer>0&&<button type="button" className="ad-more ghost" onClick={()=>setOffset(page.start-ROW_CAP)}>Show newer</button>}
            <ul className="ad-list" aria-label={TAB_LABELS[tab]}>
              {page.rows.map((row:any)=>row.kind==='run'?<RunItem key={row.key} row={row} now={now} onOpenTask={onOpenTask}/>:
                row.kind==='trace'?<TraceItem key={row.key} row={row} onOpenTask={onOpenTask}/>:
                <AgentItem key={row.key} row={row} tasks={tasks} onOpenTask={onOpenTask} onAssign={onAssign}/>)}
            </ul>
            {page.older>0&&<button type="button" className="ad-more ghost" onClick={()=>setOffset(page.start+ROW_CAP)}>
              Show older · {page.older} more</button>}
          </>}
      </div>
    </div>}
  </div>
}
