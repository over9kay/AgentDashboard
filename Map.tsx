import { memo, useEffect, useMemo, useRef, useState, type CSSProperties } from 'react'
import {
  Background, BackgroundVariant, BaseEdge, Handle, Panel, Position, ReactFlow, ReactFlowProvider,
  getBezierPath, useReactFlow, useViewport,
  type Edge, type EdgeProps, type Node, type NodeProps, type XYPosition,
} from '@xyflow/react'
import type ELK from 'elkjs/lib/elk.bundled.js'

// Draw a tilted grid on a sphere. Split each curve at the horizon to give the
// front and back of the wireframe different weights.
function meridians() {
  const paths = ['', '']
  for (let line = 0; line < 48; line++) {
    let last = -1
    for (let step = 0; step <= 120; step++) {
      const u = line < 32 ? line / 32 : step / 120
      const v = line < 32 ? step / 120 : (line - 31) / 17
      const lat = (v - 0.5) * Math.PI
      const lon = u * 2 * Math.PI
      const x = Math.cos(lat) * Math.cos(lon)
      const y = Math.sin(lat)
      const z = Math.cos(lat) * Math.sin(lon)
      const side = z * Math.cos(0.39) + y * Math.sin(0.39) > 0 ? 1 : 0
      const height = y * Math.cos(0.39) - z * Math.sin(0.39)
      paths[side] += (last === side ? 'L' : 'M') + (79 * x).toFixed(1) + ' ' + (79 * height).toFixed(1)
      last = side
    }
  }
  return paths
}

const sphere = meridians()
const Orb = memo(function Orb() {
  return <svg className="orb" viewBox="-150 -150 300 300" fill="none" aria-hidden="true">
    <defs>
      <radialGradient id="o-body" cx=".35" cy=".27" r=".79">
        <stop stopColor="#3abfaf"/><stop offset=".38" stopColor="#126463"/>
        <stop offset=".78" stopColor="#092c36"/><stop offset=".95" stopColor="#0d726f"/><stop offset="1" stopColor="#6affeb"/>
      </radialGradient>
      <radialGradient id="o-halo">
        <stop stopColor="#07ffdc" stopOpacity=".4"/><stop offset=".58" stopColor="#07ffdc" stopOpacity=".18"/>
        <stop offset="1" stopColor="#07ffdc" stopOpacity="0"/>
      </radialGradient>
      <linearGradient id="o-thread" x1="0" x2=".95" y1=".1" y2="1">
        <stop stopColor="white"/><stop offset=".56" stopColor="#76ffda"/><stop offset="1" stopColor="#2b9e9d"/>
      </linearGradient>
    </defs>
    <circle r="149" fill="url(#o-halo)"/>
    <g stroke="#78f8dc">
      <circle r="138" opacity=".17" strokeWidth=".8"/>
      <circle r="128" opacity=".45" strokeWidth="2" strokeDasharray=".7 5.25"/>
      <circle r="105" opacity=".33" strokeWidth=".7" strokeDasharray="1 3"/>
      <g className="orbit-tracks">
        <circle r="138" strokeDasharray="34 160 8 450 16 206" opacity=".9"/>
        <circle r="117" strokeDasharray="128 200 60 345" opacity=".6" strokeWidth=".8"/>
        <circle cy="-138" r="3" fill="#85ffe9"/>
        <circle cy="117" r="2" fill="#85ffe9"/>
      </g>
      <g transform="rotate(-27)">
        <ellipse rx="119" ry="33" stroke="#f8c583" strokeWidth="1.2" opacity=".8"/>
        <ellipse rx="113" ry="43" opacity=".6"/>
      </g>
      <ellipse rx="100" ry="91" transform="rotate(32)" opacity=".55" strokeWidth=".7"/>
      <circle r="79.5" fill="url(#o-body)" strokeWidth="1.5"/>
      <g transform="rotate(24)">
        <path d={sphere[0]} opacity=".22" strokeWidth=".65"/>
        <path d={sphere[1]} stroke="url(#o-thread)" strokeWidth=".88"/>
      </g>
      <g transform="rotate(-27)">
        <path d="M-119 0a119 33 0 0 0 238 0" stroke="#ffd28f" strokeWidth="1.6"/>
        <path d="M-113 0a113 43 0 0 0 226 0" strokeWidth="1"/>
        <circle cx="-108" cy="14" r="4.5" fill="#ffd08c" stroke="white" className="satellite"/>
        <circle cx="92" cy="25" r="3" fill="white" className="satellite"/>
      </g>
    </g>
  </svg>
})

import {
  Archive, ArrowLeft, ArrowRight, ArrowUpRight, Bot, Boxes, ChartNoAxesColumn, CheckCheck, ChevronDown,
  ChevronLeft, ChevronRight, CircleCheck, CircleDashed, CircleAlert, ClipboardPaste, Copy, CopyPlus,
  CornerDownRight, Ellipsis, FileText, Flag, Focus, GitFork, GitPullRequest, Group, History,
  Layers, LayoutGrid, Link2, ListFilter, ListTree, LoaderCircle, MessageSquare, Minus, MousePointer2,
  Network, PanelsTopLeft, PencilLine, Pin, PinOff, Play, Plus, Redo2, Rocket, Route, Save, Scan,
  ShieldCheck, SlidersHorizontal, SquareCheck, StickyNote, Trash2, Undo2, Unlink, UserRound, X,
  type LucideIcon,
} from 'lucide-react'
import { useOrbit } from './client'
import { MapMenu, menuPoint, type Choice, type MenuPoint } from './MapMenu'
import {
  descendants, descriptive, executable, freePosition, hub, linkProblem, offset, placeNodes, sizes,
  type Layout, type Link, type Relation,
} from './mapGraph'
import './map.css'

const kinds={
  task:{name:'Task',icon:SquareCheck,color:'var(--blue)'},
  note:{name:'Note',icon:StickyNote,color:'#ffd48b'},
  decision:{name:'Decision',icon:GitFork,color:'#d2b5ff'},
  verification:{name:'Verification',icon:ShieldCheck,color:'#8bdeff'},
  milestone:{name:'Milestone',icon:Flag,color:'#ffb38b'},
  group:{name:'Group',icon:Boxes,color:'var(--mint)'},
}
type Kind=keyof typeof kinds
type Controller = {
  onNew: (profile?:string) => void
  onChat: () => void
  onSettings: () => void
  onDeploy: (id:string,profile:string) => void
  onAction?: (action:string,info?:any) => void
}
type NodeData = {
  title:string
  description?:string
  tone:string
  open:()=>void
  menu?:(point:MenuPoint)=>void
  task?: any
  count?:number
  collapsed?:boolean
  toggle?:()=>void
  onProfile?:(name:string)=>void
  index?:number
  live?:any[]
  chosen?:boolean
  pinned?:boolean
}
type Item = Node<NodeData>

const category = (s:string) => ['Planned','Running','Succeeded','Waiting','Reviewing'].includes(s) ? s : 'Attention'
export const tone = (s:string) => ({Planned:'var(--blue)',Running:'var(--gold)',Succeeded:'var(--mint)',Waiting:'#f2a872',Reviewing:'#c2a8ff','Awaiting approval':'#c2a8ff',Retrying:'var(--gold)'}[s] || 'var(--red)')
const style = (color:string) => ({'--tone':color} as CSSProperties)
const profileType = 'application/x-orbit-profile'

function MenuButton({data}: {data:NodeData}){
  return <button className="nodrag map-node-menu" aria-label={'Actions for '+data.title} aria-haspopup="menu"
    title={'Actions for '+data.title+' (Shift+F10)'} onClick={e=>{
      e.stopPropagation()
      data.menu(menuPoint(e.currentTarget))
    }}><Ellipsis/></button>
}

function Hub({data}:NodeProps<Item>) {
  return <div className="map-coordinator">
    <button className="hub" onClick={data.open}>
      <Orb/>
      <b>Coordinator</b>
      <span className="label"><i className="signal" style={style(data.tone)}/>{data.description}</span>
    </button>
    <MenuButton data={data}/>
    <Handle type="source" position={Position.Right} style={{top:124}} title="Drag to empty space to add a node"/>
  </div>
}

function Action({id,data}:NodeProps<Item>) {
  const Icon = id === 'chat' ? MessageSquare : id === 'create' ? Plus : SlidersHorizontal
  return <button className="graph-action" onClick={data.open} style={style(data.tone)}>
    <Handle type="target" position={Position.Left} isConnectable={false} isConnectableStart={false}/>
    <span className="action-icon"><Icon size={20}/></span>
    <span className="stack"><b>{data.title}</b><span>{data.description}</span></span>
    <ArrowUpRight size={16}/>
  </button>
}

function Step({data:d,selected}:NodeProps<Item>) {
  const [over,setOver]=useState(false)
  const {task:t,live=[]}=d
  const kind=kinds[t.kind||'task']||kinds.task
  const State=executable(t)?({Planned:CircleDashed, Running:LoaderCircle, Succeeded:CircleCheck}[t.status as string] || CircleAlert):kind.icon
  const byline=live.length?live.map(r=>r.profile || r.role).join(', '):
    executable(t)?t.profile||'Developer':t.kind==='note'?t.detail||'Linked details':
    t.kind==='group'?(d.count||0)+' direct members':d.description
  return <div style={style(d.tone)} data-kind={t.kind||'task'}
    className={'step nokey'+(over?' dropping':'')+(d.chosen?' chosen':'')+(selected?' picked':'')}
    onDragOver={e=>{if(executable(t)&&e.dataTransfer.types.includes(profileType)){ e.preventDefault(); setOver(true) }}}
    onDragLeave={e=>{if(!e.currentTarget.contains(e.relatedTarget as HTMLElement))setOver(false)}}
    onDrop={e=>{
      const profile=e.dataTransfer.getData(profileType)
      if(profile&&executable(t)){e.preventDefault();setOver(false);d.onProfile?.(profile)}
    }}>
    <Handle type="target" position={Position.Left} title={descriptive(t)?'Parent input':'Incoming link · Drag out for a prerequisite'}/>
    <button className="step-body" title={d.title} onClick={e=>{
      if(!e.shiftKey&&!e.ctrlKey&&!e.metaKey)d.open()
    }} aria-pressed={d.chosen||!!selected}>
      <span className="row label">
        <State size={15} className={t.status==='Running'?'spinning':''}/>
        <span className="truncate">{executable(t)?d.description||t.status:kind.name}</span>
        {d.pinned&&<Pin className="gold"/>}
        <span className="space"/><span className="muted">{String(d.index).padStart(2,'0')}</span>
      </span>
      <b>{d.title}</b>
      <span className="row step-who">
        {live.length ? <i className="signal"/> : executable(t)?<Bot size={15}/>:null}
        <span className="truncate">{byline}</span>
        {live.length>0 && <span className="truncate gold" title={live[0].phase}>{live[0].workingFiles?.length?live[0].workingFiles.length+' files':live[0].phase}</span>}
      </span>
    </button>
    <MenuButton data={d}/>
    {!!d.count && <button className="nodrag fold" onClick={e=>{e.stopPropagation();d.toggle()}} aria-expanded={!d.collapsed}
      title={d.collapsed?'Expand subtasks':'Collapse subtasks'}>{d.collapsed?<ChevronRight/>:<ChevronDown/>}{d.count}</button>}
    {!descriptive(t)&&<Handle type="source" id="depends" position={Position.Right} title="Drag to add a dependency or create a follow-up"/>}
    <Handle type="source" id="parent" className="map-child-port" position={Position.Right}
      style={{top:descriptive(t)?'50%':'80%'}} title="Drag to add a subtask or linked note"/>
  </div>
}

function Thread(props:EdgeProps) {
  const [path]=getBezierPath(props)
  const live=props.data?.live
  const color=String(props.data?.tone)
  return <>
    <BaseEdge id={props.id} path={path} interactionWidth={24} style={{stroke:color,strokeOpacity:live ? .96 : .67,strokeWidth:live?1.9:1.35,
      strokeDasharray:props.data?.hierarchy?'5 5':undefined}}/>
    {live && <circle r="3.5" fill={color} className="traveler">
      <animateMotion dur="2.8s" repeatCount="indefinite" path={path}/>
    </circle>}
  </>
}
const nodeTypes={hub:Hub,step:Step,action:Action}
const edgeTypes={thread:Thread}
const fit={padding:{x:'4%',y:55},maxZoom:1.15,minZoom:.12} as const
function Controls({reset,arrange,undo,redo,menu,canUndo,canRedo,hasNodes}:{
  reset:()=>void,arrange:()=>void,undo:()=>void,redo:()=>void,menu:(p:MenuPoint)=>void,
  canUndo:boolean,canRedo:boolean,hasNodes:boolean
}) {
  const {zoomIn,zoomOut,fitView}=useReactFlow()
  const {zoom}=useViewport()
  return <Panel position="bottom-left" className="map-tools row">
    <button className="map-add" aria-label="Map menu" title="Map menu (Shift+F10)" aria-haspopup="menu"
      onClick={e=>menu(menuPoint(e.currentTarget))}><Plus/><span>Node</span></button>
    <button title="Zoom out" onClick={()=>zoomOut()}><Minus/></button>
    <span className="mono">{Math.round(zoom*100)}%</span>
    <button title="Zoom in" onClick={()=>zoomIn()}><Plus/></button>
    <button title="Fit map" onClick={()=>fitView(fit)}><Focus/></button>
    {hasNodes&&<>
      <button title="Auto-arrange" onClick={arrange}><Network/></button>
      <button className="map-reset" title="Reset node positions" onClick={reset}><Layers/></button>
      <button title="Undo layout (Ctrl+Z)" disabled={!canUndo} onClick={undo}><Undo2/></button>
      <button title="Redo layout (Ctrl+Shift+Z)" disabled={!canRedo} onClick={redo}><Redo2/></button>
    </>}
  </Panel>
}

let engine:InstanceType<typeof ELK>|undefined
async function arrange(ids:string[],edges:Edge[]) {
  engine ??= new (await import('elkjs/lib/elk.bundled.js')).default()
  const graph=await engine.layout({
    id:'orbit',
    layoutOptions:{
      'elk.algorithm':'layered', 'elk.direction':'RIGHT',
      'elk.spacing.nodeNode':'32', 'elk.layered.spacing.nodeNodeBetweenLayers':'100',
      'elk.layered.considerModelOrder.strategy':'NODES_AND_EDGES',
      'elk.layered.crossingMinimization.forceNodeModelOrder':'true',
    },
    children:ids.map(id=>({id,...(id===hub?sizes.hub:sizes.step)})),
    edges:edges.map(e=>({id:e.id,sources:[e.source],targets:[e.target]})),
  })
  return Object.fromEntries(graph.children!.map(n=>[n.id,{x:n.x!,y:n.y!}]))
}

// Keep only settled moves in the history. The server receives one layout per
// gesture in order, even while streaming status updates or rapidly undoing.
function useMapLayout(nodes:Item[],edges:Edge[],tasks:any[]) {
  const {b,send,notify}=useOrbit()
  const {fitView}=useReactFlow()
  const [automatic,setAutomatic]=useState<Layout>({})
  const [drag,setDrag]=useState<Layout>({})
  const [pending,setPending]=useState<Layout|null>(null)
  const [history,setHistory]=useState<{past:Layout[],future:Layout[]}>({past:[],future:[]})
  const writes=useRef(Promise.resolve())
  const revision=useRef(0)
  const saved:Layout=pending||b.layout||{}
  const topology=JSON.stringify([nodes.map(n=>n.id),edges.map(e=>e.id)])
  const signature=JSON.stringify(saved)
  const positions=useMemo(()=>placeNodes(nodes,saved,automatic),[topology,signature,automatic])
  const active=new Set([hub,...tasks.map(t=>t.id)])
  function save(layout:Layout){
    const next=Object.fromEntries(Object.entries(layout).filter(([id])=>active.has(id)))
    const token=++revision.current
    setPending(next)
    writes.current=writes.current.then(async()=>{
      const result=await send('graph',{action:'layout',layout:next})
      if(token!==revision.current)return
      if(!result){
        setPending(null)
        setHistory({past:[],future:[]})
      }
    })
  }
  useEffect(()=>{
    // Once confirmed, release optimistic positions so changes made by another client are visible.
    if(!pending)return
    const remote:Layout=b.layout||{}
    if(Object.keys(remote).length===Object.keys(pending).length&&Object.entries(pending).every(([id,p])=>
      remote[id]?.x===p.x&&remote[id]?.y===p.y))setPending(null)
  },[b.layout,pending])
  function commit(layout:Layout){
    setHistory({past:[...history.past.slice(-39),saved],future:[]})
    save(layout)
  }
  const fitMap=()=>requestAnimationFrame(()=>fitView(fit))
  function undo(){
    if(!history.past.length)return
    setHistory({past:history.past.slice(0,-1),future:[saved,...history.future]})
    save(history.past.at(-1))
    fitMap()
  }
  function redo(){
    if(!history.future.length)return
    setHistory({past:[...history.past,saved],future:history.future.slice(1)})
    save(history.future[0])
    fitMap()
  }
  function reset(){
    commit({})
    fitMap()
  }
  function organize(){
    commit({...saved,...automatic})
    fitMap()
  }
  function move(changes:Layout,dragging:boolean){
    // Moving a group carries its descendants, including any previously folded members.
    const all={...saved,...positions}
    for(const t of tasks){
      const p=changes[t.id],start=positions[t.id]
      if(t.kind!=='group'||!p||!start)continue
      for(const id of descendants([t.id],tasks)){
        if(!changes[id]&&all[id])changes[id]=offset(all[id],p.x-start.x,p.y-start.y)
      }
    }
    if(dragging)setDrag(changes)
    else{
      setDrag({})
      commit({...all,...changes})
    }
  }
  useEffect(()=>{
    let cancelled=false
    setDrag({})
    if(nodes.some(n=>n.type==='step')){
      arrange(nodes.map(n=>n.id),edges).then(result=>{
        if(!cancelled)setAutomatic(result)
      }).catch(()=>{if(!cancelled){setAutomatic({});notify('Using the simple map layout')}})
    }else setAutomatic({})
    return ()=>{cancelled=true}
  },[topology])
  useEffect(()=>{
    const id=fitMap()
    return ()=>cancelAnimationFrame(id)
  },[automatic,fitView])
  return {
    positions,drag,move,all:{...saved,...positions},
    actions:{undo,redo,reset,arrange:organize,canUndo:!!history.past.length,canRedo:!!history.future.length},
  }
}

type Menu = {
  point:MenuPoint
  page:'pane'|'node'|'edge'|'create'|'selection'|'link'
  id?:string
  position?:XYPosition
  fromInput?:boolean
  relation?:Relation
}

function Canvas({onChat,onNew,onDeploy,onSettings,onAction}:Controller) {
  const {b,db,selected,select,notify,send}=useOrbit()
  const [filter,setFilter]=useState('All')
  const [query,search]=useState('')
  const [folded,setFolded]=useState<string[]>([])
  const [focus,setFocus]=useState('')
  const [picked,setPicked]=useState<string[]>([])
  const [clipboard,setClipboard]=useState<string[]>([])
  const [menu,setMenu]=useState<Menu|null>(null)
  const {fitView,screenToFlowPosition}=useReactFlow()
  const panel=useRef<HTMLDivElement>(null)
  const tasks:any[]=b.tasks
  const lookup=new Map(tasks.map(t=>[t.id,t]))
  const children=new Map<string,number>()
  for(const t of tasks)if(t.parent)children.set(t.parent,(children.get(t.parent)||0)+1)
  const pinned=(id:string)=>b.pins?.some(p=>p.kind==='task'&&p.id===id)
  const label=t=>t.status==='Running'&&b.runs.some(r=>r.task===t.id&&r.live&&(r.role==='Reviewer'||r.checkStatus==='running'))?'Reviewing':
    t.status==='Planned'&&t.depends?.some(id=>lookup.get(id)?.status!=='Succeeded')?'Waiting':t.status
  const center=lookup.get(focus)
  const visible=tasks.filter(t=>{
    if(center&&t.id!==focus&&t.parent!==focus&&t.id!==center.parent&&
      !center.depends?.includes(t.id)&&!t.depends?.includes(focus))return false
    if(filter!=='All' && category(label(t))!==filter)return false
    if(query&&![t.title,t.profile,t.scope,t.kind,t.detail,...b.runs.filter(r=>r.task===t.id&&r.live).map(r=>r.profile)].join(' ').toLowerCase().includes(query.toLowerCase()))return false
    const seen=new Set()
    let p=t.parent
    while(p && !seen.has(p)){
      if(folded.includes(p))return false
      seen.add(p)
      p=lookup.get(p)?.parent
    }
    return true
  })
  const shown=new Set(visible.map(t=>t.id))
  const selection=picked.filter(id=>shown.has(id))
  const copied=clipboard.filter(id=>lookup.has(id))
  const plan=b.runs.some((r:any)=>r.live && r.role==='Coordinator')
  const openNode=(id:string,point:MenuPoint)=>setMenu({id,point,page:'node'})
  const nodes:Item[]=[{id:hub,type:'hub',position:{x:0,y:0},draggable:!!tasks.length,selectable:false,
    data:{title:'Coordinator',description:plan?'Planning':'Standby',tone:plan?'var(--gold)':'var(--mint)',
      open:onChat,menu:point=>openNode(hub,point)}}]
  const edges:Edge[]=[]
  function connect(source:string,target:Item,relation?:Relation){
    const hierarchy=relation==='parent'
    const live=!!target.data.live?.length
    edges.push({id:[source,target.id,relation||'root'].join('-'),source,target:target.id,
      type:'thread',selectable:false,focusable:target.type==='step',sourceHandle:relation,
      ariaLabel:(hierarchy?'Parent link':relation?'Dependency':'Link')+' from '+(lookup.get(source)?.title || 'Coordinator')+' to '+target.data.title,
      data:{relation,hierarchy,tone:live?'var(--gold)':hierarchy?'var(--mint)':target.data.tone,live}})
  }
  if(!tasks.length){
    const choices=[
      b.canRun===false?{id:'chat',title:'Test settings',description:'Set up verified merges',tone:'var(--mint)',open:onChat}:
      {id:'chat',title:'Plan with coordinator',description:'Describe a goal and get a plan',tone:'var(--mint)',open:onChat},
      {id:'create',title:'Create a task',description:'Define your own step',tone:'var(--blue)',open:()=>onNew()},
      {id:'agents',title:b.canRun===false?'View agents':'Configure agents',description:db.profiles.length+' profiles available',tone:'var(--gold)',open:onSettings},
    ]
    choices.forEach(({id,...data},i)=>{
      const item={id,type:'action',position:{x:400,y:-29+i*116},draggable:false,selectable:false,data}
      nodes.push(item)
      connect(hub,item)
    })
  }
  visible.forEach((task,i)=>{
    const {id,parent,title}=task
    const live=b.runs.filter((r:any)=>r.live && r.task===id)
    const description=label(task)
    const item:Item={id,type:'step',position:{x:395,y:62+(i-(visible.length-1)/2)*156},
      selected:selection.includes(id),
      data:{title,task,live,index:tasks.indexOf(task)+1,description,chosen:selected===id,pinned:pinned(id),
        tone:executable(task)||live.length||task.status==='Succeeded'?tone(description):kinds[task.kind]?.color||tone(description),
        count:children.get(id),collapsed:folded.includes(id),open:()=>select(id),
        onProfile:(name:string)=>onDeploy(id,name),
        menu:point=>openNode(id,point),
        toggle:()=>setFolded(ids=>ids.includes(id)?ids.filter(x=>x!==id):[...ids,id]),
      }}
    nodes.push(item)
    const deps=(task.depends||[]).filter((d:string)=>shown.has(d))
    deps.forEach((d:string)=>connect(d,item,'depends'))
    if(shown.has(parent))connect(parent,item,'parent')
    if(!shown.has(parent) && !deps.length)connect(hub,item)
  })
  const {positions,drag,move,all,actions}=useMapLayout(nodes,edges,tasks)
  useEffect(()=>{
    const observer=new ResizeObserver(()=>{void fitView(fit)})
    observer.observe(panel.current!)
    return ()=>observer.disconnect()
  },[fitView])
  function clear(){
    setFilter('All')
    search('')
    setFocus('')
    setFolded([])
  }
  function showFocus(id:string){
    clear()
    select(id)
    setFocus(id)
  }
  function spot(p:XYPosition){
    return freePosition(offset(screenToFlowPosition(p),-sizes.step.width/2,-sizes.step.height/2),tasks.length?all:{[hub]:positions[hub]})
  }
  function adjacent(id:string,before=false){
    const at=offset(positions[id],before?-355:355,id===hub?62:0)
    return tasks.length?freePosition(at,all):at
  }
  function create(kind:Kind,info:any={}){
    if(info.parent)setFolded(ids=>ids.filter(id=>id!==info.parent))
    onAction('new',{kind,...info})
  }
  function copy(ids:string[]){
    if(!ids.length)return
    setClipboard(ids)
    panel.current?.focus({preventScroll:true})
    notify(ids.length===1?'Node copied. Paste on the map with Ctrl+V.':ids.length+' nodes copied. Paste on the map with Ctrl+V.')
  }
  function duplicate(ids:string[],at?:XYPosition){
    if(!ids.length)return
    const first=all[ids[0]]
    if(!first)return
    const target=at||offset(first,36,154)
    const next:Layout={}
    for(const id of ids){
      const pos=all[id]||first
      next[id]=freePosition(offset(target,pos.x-first.x,pos.y-first.y),{...all,...next})
    }
    void send('graph',{action:'duplicate',ids,positions:next})
  }
  function group(ids:string[]){
    if(!ids.length)return
    const pts=ids.map(id=>positions[id])
    const position=freePosition({x:Math.min(...pts.map(p=>p.x))-350,y:pts.reduce((n,p)=>n+p.y,0)/pts.length},all)
    void send('graph',{action:'group',ids,position})
  }
  function menuFor(target:Element,point:MenuPoint){
    const id=target.closest('.react-flow__node')?.getAttribute('data-id')
    const edge=target.closest('.react-flow__edge')?.getAttribute('data-id')
    if(id===hub||lookup.has(id))openNode(id,point)
    else if(edge)setMenu({page:'edge',id:edge,point})
    else if(target.closest('.react-flow__nodesselection')&&selection.length)setMenu({page:'selection',point})
    else setMenu({page:'pane',point,position:spot(point)})
  }
  function mapMenu(point:MenuPoint){
    setMenu({point,page:'pane',position:spot(menuPoint(panel.current))})
  }
  function connectNodes(link:Link){
    const error=linkProblem(link,lookup)
    if(error){notify(error);return}
    if(link.relation==='parent')setFolded(ids=>ids.filter(id=>id!==link.source))
    void send('graph',{action:'connect',...link})
  }
  function popup(m:Menu){
    const choices:Choice[]=[]
    const {id,point,page,position}=m
    let title='Mission map',searchable=false
    const add=(icon:LucideIcon,label:string,run:()=>void,options:Partial<Choice>={})=>
      choices.push({icon,label,run,...options})
    const t=lookup.get(id)
    function addSelection(ids:string[]){
      if(!ids.length)return
      add(Group,'Group selection',()=>group(ids),{group:'selection',hint:'Ctrl+G'})
      add(Copy,'Copy selection',()=>copy(ids),{group:'selection',hint:'Ctrl+C'})
      add(CopyPlus,'Duplicate selection',()=>duplicate(ids),{group:'selection',hint:'Ctrl+D'})
      add(Save,'Save as template',()=>onAction('templateSave',{ids}),{group:'selection'})
      add(X,'Clear selection',()=>setPicked([]),{group:'selection'})
    }
    function addKinds(){
      for(const kind of Object.keys(kinds) as Kind[]){
        const {name,icon}=kinds[kind]
        const parent=m.relation==='parent'||descriptive(t)||descriptive({kind})
        if(m.fromInput&&parent)continue
        const options=!t?{}:m.fromInput?{before:id}:parent?{parent:id}:{depends:[id]}
        const hint=!t?'':m.fromInput?'Prerequisite':parent?'Child':'Follow-up'
        add(icon,kind==='note'&&t?'Add linked note':'Add '+name.toLowerCase(),()=>create(kind,{position,...options}),{hint})
      }
    }
    if(page==='selection'){
      title=selection.length+' selected'
      addSelection(selection)
    }else if(page==='pane'){
      searchable=true
      addKinds()
      add(LayoutGrid,'Use template',()=>onAction('templates'))
      add(ClipboardPaste,'Paste',()=>duplicate(copied,position),{group:'edit',hint:'Ctrl+V',disabled:!copied.length})
      add(MousePointer2,'Select all',()=>setPicked([...shown]),{group:'edit',hint:'Ctrl+A',disabled:!shown.size})
      addSelection(selection)
      add(Network,'Auto-arrange',actions.arrange,{group:'layout',disabled:!shown.size})
      add(Focus,'Fit map',()=>fitView(fit),{group:'layout'})
      add(Layers,'Reset node positions',actions.reset,{group:'layout',disabled:!tasks.length})
      add(ListTree,'Manage nodes',()=>onAction('manage'),{group:'board'})
    }else if(page==='create'){
      if(!t&&id!==hub)return null
      searchable=true
      title=id===hub?'Add to mission':m.fromInput?'Add prerequisite for '+t.title:'Connect to '+t.title
      addKinds()
    }else if(page==='link'){
      if(!t)return null
      searchable=true
      title='Connect from '+t.title
      for(const relation of ['depends','parent'] as Relation[]){
        for(const target of visible){
          const link={source:id,target:target.id,relation}
          if(linkProblem(link,lookup))continue
          const child=relation==='parent'
          add(child?CornerDownRight:ArrowRight,target.title,()=>connectNodes(link),
            {group:relation,hint:child?'Child':'Follow-up'})
        }
      }
    }else if(page==='edge'){
      const edge=edges.find(e=>e.id===id)
      if(!edge)return null
      const {source,target}=edge
      const relation=edge.data.relation as Relation
      const destination=lookup.get(target)
      if(!destination)return null
      title=(relation==='parent'?'Parent link':relation?'Dependency':'Coordinator')+' · '+destination.title
      if(relation){
        const insert={source,target,relation}
        // With automatic layout, let ELK open space between the endpoints.
        const between=Object.keys(b.layout||{}).length?spot(point):undefined
        add(Plus,'Insert task',()=>create('task',{insert,position:between}))
        if(relation==='depends'){
          add(ShieldCheck,'Insert verification',()=>create('verification',{insert,position:between}))
          add(GitFork,'Insert decision',()=>create('decision',{insert,position:between}))
        }else add(Boxes,'Insert group',()=>create('group',{insert,position:between}))
        add(Unlink,'Disconnect',()=>send('graph',{action:'disconnect',...insert}),{danger:true})
        add(ArrowLeft,'Open source',()=>select(source),{group:'view'})
      }else if(!descriptive(destination)){
        add(Plus,'Add prerequisite',()=>create('task',{before:target,position:adjacent(target,true)}))
      }
      add(ArrowRight,'Open destination',()=>select(target),{group:'view'})
      add(Focus,'Focus on destination',()=>showFocus(target),{group:'view'})
    }else if(id===hub){
      title='Coordinator'
      add(Plus,'Add task',()=>create('task',{position:adjacent(hub)}))
      add(Flag,'Add milestone',()=>create('milestone',{position:adjacent(hub)}))
      add(ListTree,'Manage nodes',()=>onAction('manage'),{hint:'Add / remove'})
      add(MessageSquare,'Plan with coordinator',onChat,{group:'work'})
      add(Route,'Create roadmap',()=>onAction('roadmap'),{group:'work'})
      add(Rocket,'Deploy agents',()=>onAction('deploy',{}),{group:'work',disabled:!tasks.some(executable)})
      add(UserRound,'Configure agents',onSettings,{group:'work'})
      add(ChartNoAxesColumn,'Review progress',()=>onAction('progress'),{group:'board'})
      add(History,'Project history',()=>onAction('history',{}),{group:'board'})
      add(LayoutGrid,'Use template',()=>onAction('templates'),{group:'board'})
      add(Archive,'Archive completed',()=>onAction('completed'),{group:'cleanup',disabled:!tasks.some(t=>t.status==='Succeeded')})
      add(PanelsTopLeft,'Start fresh',()=>onAction('fresh'),{group:'cleanup',danger:true})
    }else{
      if(!t)return null
      title=t.title
      const details=()=>select(id)
      const action=(key:string)=>()=>onAction(key,{id})
      const active=t.status==='Running'||b.runs.some(r=>r.task===id&&r.live)
      const chosen=selection.includes(id)
      const multi=chosen&&selection.length>1
      if(multi)addSelection(selection)
      add(CornerDownRight,'Add subtask',()=>create('task',{parent:id,position:adjacent(id)}))
      add(StickyNote,'Add linked note',()=>create('note',{parent:id,position:adjacent(id)}))
      if(!descriptive(t)){
        add(ArrowLeft,'Add prerequisite',()=>create('task',{before:id,position:adjacent(id,true)}))
        add(ArrowRight,'Add follow-up',()=>create('task',{depends:[id],position:adjacent(id)}))
      }
      add(Plus,'Add connected node',()=>setMenu({page:'create',id,point,position:adjacent(id)}),{hint:'More'})
      if(tasks.length>1)add(Link2,'Link existing node',()=>setMenu({page:'link',id,point}),{hint:'More'})
      if(executable(t))add(Rocket,'Assign or deploy agent',action('deploy'),{group:'run',disabled:active})
      if(executable(t)||t.kind==='verification')
        add(Play,t.kind==='verification'?'Run verification':'Run task',action('run'),{group:'run',disabled:active||t.status==='Succeeded'})
      if((t.kind==='decision'||t.kind==='milestone')&&t.status!=='Succeeded')
        add(CheckCheck,t.kind==='decision'?'Approve decision':'Complete milestone',action('approve'),{group:'run'})
      add(FileText,'Open details',details,{group:'view'})
      add(PencilLine,'Edit node',action('edit'),{group:'view',disabled:active})
      if(executable(t))add(GitPullRequest,'View changes',action('changes'),{group:'view'})
      add(History,'View history',action('history'),{group:'view'})
      add(Scan,focus===id?'Exit focus':'Focus on node',()=>focus===id?clear():showFocus(id),{group:'view'})
      if(children.has(id))add(ListTree,folded.includes(id)?'Expand subtasks':'Collapse subtasks',
        ()=>nodes.find(n=>n.id===id).data.toggle(),{group:'view'})
      add(pinned(id)?PinOff:Pin,pinned(id)?'Unpin node':'Pin node',
        ()=>send('graph',{action:'pin',kind:'task',id}),{group:'view'})
      add(MousePointer2,chosen?'Remove from selection':'Add to selection',
        ()=>setPicked(chosen?selection.filter(i=>i!==id):[...selection,id]),{group:'edit',hint:'Shift+click'})
      if(!multi){
        add(CopyPlus,'Duplicate',()=>duplicate([id]),{group:'edit',hint:'Ctrl+D'})
        add(Copy,'Copy',()=>copy([id]),{group:'edit',hint:'Ctrl+C'})
        add(Save,'Save as template',()=>onAction('templateSave',{ids:[id]}),{group:'edit'})
      }
      add(Archive,'Archive node',action('archive'),{group:'cleanup',disabled:active})
      add(Trash2,'Delete node',action('delete'),{group:'cleanup',danger:true,disabled:active})
    }
    return <MapMenu key={page+id} point={point} title={title} choices={choices} searchable={searchable} close={()=>setMenu(null)}/>
  }

  const press=useRef<{point:MenuPoint,timeout:number}|null>(null)
  const longPressed=useRef(false)
  function cancelPress(){
    if(press.current)window.clearTimeout(press.current.timeout)
    press.current=null
  }
  useEffect(()=>cancelPress,[])
  const clientPoint=(e:{clientX:number,clientY:number})=>({x:e.clientX,y:e.clientY})
  function keyboard(e:React.KeyboardEvent<HTMLDivElement>){
    const target=e.target as Element
    if(!panel.current.contains(target)||target.closest('input,textarea,select,[contenteditable=true]'))return
    const key=e.key.toLowerCase(), edge=target.closest('.react-flow__edge')
    const nodeId=target.closest('.react-flow__node')?.getAttribute('data-id')
    const ids=selection.length?selection:lookup.has(nodeId)?[nodeId]:[]
    if((e.shiftKey&&key==='f10')||key==='contextmenu'||(edge&&(key==='enter'||key===' '))){
      e.preventDefault()
      e.stopPropagation()
      menuFor(target,menuPoint(target))
      return
    }
    if(key==='escape'){
      if(menu)setMenu(null)
      else if(focus)setFocus('')
      setPicked([])
      return
    }
    if(!(e.ctrlKey||e.metaKey)||e.altKey)return
    const command:Record<string,()=>void>={
      a:()=>setPicked([...shown]),
      c:()=>copy(ids),
      v:()=>duplicate(copied),
      d:()=>duplicate(ids),
      g:()=>group(ids),
      z:e.shiftKey?actions.redo:actions.undo,
      y:actions.redo,
    }
    if(command[key]){
      e.preventDefault()
      e.stopPropagation()
      command[key]()
    }
  }
  const link=({source,target,sourceHandle}:{source:string,target:string,sourceHandle?:string}):Link=>
    ({source,target,relation:sourceHandle==='parent'?'parent':'depends'})

  return <div className="flow-area orbit-map" ref={panel} tabIndex={0} role="region"
    aria-label="Mission map. Shift and click to select multiple nodes. Shift and F10 opens actions."
    onKeyDownCapture={keyboard}
    onContextMenu={e=>{
      const target=e.target as HTMLElement
      if(!panel.current.contains(target)||target.closest('.react-flow__panel'))return
      e.preventDefault()
      if(press.current)longPressed.current=true
      cancelPress()
      menuFor(target,clientPoint(e))
    }}
    onPointerDownCapture={e=>{
      const target=e.target as HTMLElement
      longPressed.current=false
      if(!panel.current.contains(target))return
      cancelPress()
      if(target.closest('.react-flow__panel,.react-flow__handle'))return
      if(!target.closest('button,input,select'))panel.current.focus({preventScroll:true})
      if(e.pointerType==='mouse'||!e.isPrimary)return
      const point=clientPoint(e)
      press.current={point,timeout:window.setTimeout(()=>{
        longPressed.current=true
        menuFor(target,point)
        cancelPress()
      },550)}
    }}
    onPointerMoveCapture={e=>{
      const p=press.current?.point
      if(p&&Math.hypot(p.x-e.clientX,p.y-e.clientY)>9)cancelPress()
    }}
    onPointerCancelCapture={cancelPress} onPointerUpCapture={cancelPress}
    onClickCapture={e=>{
      // A touch release can dispatch a synthetic click on the portal beneath the finger.
      if(longPressed.current&&e.detail>0){
        longPressed.current=false
        e.preventDefault()
        e.stopPropagation()
      }
    }}>
    <ReactFlow<Item> nodes={nodes.map(n=>({
      ...n,position:drag[n.id]||positions[n.id],
      measured:sizes[n.type],style:{pointerEvents:'all'},
    }))}
      edges={edges} nodeTypes={nodeTypes} edgeTypes={edgeTypes}
      nodesFocusable={false} deleteKeyCode={null} multiSelectionKeyCode={['Meta','Control','Shift']}
      onNodesChange={changes=>{
        const entries=changes.toArray()
        if(entries.some(c=>c.type==='select'))setPicked(old=>{
          const next=new Set(old.filter(id=>shown.has(id)))
          for(const c of entries)if(c.type==='select'&&shown.has(c.id)){
            if(c.selected)next.add(c.id)
            else next.delete(c.id)
          }
          return [...next]
        })
        const moved:Layout={}
        let dragging=false
        for(const c of entries)if(c.type==='position'&&c.position){
          moved[c.id]=c.position
          dragging=dragging||!!c.dragging
        }
        if(Object.keys(moved).length)move(moved,dragging)
      }}
      onPaneClick={()=>{setPicked([]);setMenu(null)}}
      onEdgeClick={(e,edge)=>{if(lookup.has(edge.target))setMenu({page:'edge',id:edge.id,point:clientPoint(e)})}}
      isValidConnection={c=>!linkProblem(link(c),lookup)}
      onConnect={c=>connectNodes(link(c))}
      onConnectEnd={(e,state)=>{
        if(state.isValid||!state.fromNode)return
        const pointer='changedTouches' in e?e.changedTouches[0]:e
        if(!pointer)return
        const point=clientPoint(pointer)
        const el=document.elementFromPoint(point.x,point.y)
        if(!el||!panel.current.contains(el)||el.closest('.react-flow__panel'))return
        const id=state.fromNode.id,fromInput=state.fromHandle.type==='target'
        const to=state.toNode?.id||el.closest('.react-flow__node')?.getAttribute('data-id')
        if(to){
          if(state.toHandle?.type===state.fromHandle.type){
            notify('Connect an output on the right to an input on the left.')
            return
          }
          const source=fromInput?to:id,target=fromInput?id:to
          const output=fromInput?state.toHandle:state.fromHandle
          const relation=output?.id==='parent'||(!output&&descriptive(lookup.get(source)))?'parent':'depends'
          connectNodes({source,target,relation})
          return
        }
        if(fromInput&&descriptive(lookup.get(id))){
          notify('Use an existing parent output to link a note or group.')
          return
        }
        setMenu({page:'create',point,id,fromInput,position:spot(point),relation:state.fromHandle.id==='parent'?'parent':'depends'})
      }}
      connectionLineStyle={{stroke:'var(--mint)',strokeWidth:2}}
      fitView fitViewOptions={fit} minZoom={.12} maxZoom={2.25} className="dark">
      <Background variant={BackgroundVariant.Dots} gap={24} size={1.35} color="#2a373f"/>
      <Controls {...actions} menu={mapMenu} hasNodes={!!tasks.length}/>
      {!!tasks.length && <Panel position="top-left" className="filters row">
        <label className="row"><ListFilter/>
          <select aria-label="Filter map by status" value={filter} onChange={e=>setFilter(e.target.value)}>
            <option value="All">All tasks</option>
            {['Planned','Waiting','Running','Reviewing','Succeeded','Attention'].map(x=><option key={x}>{x}</option>)}
          </select>
        </label>
        <input aria-label="Filter by agent, step or path" placeholder="Agent, step, path" value={query} onChange={e=>search(e.target.value)}/>
        {center&&<button className="map-focus" onClick={()=>setFocus('')} title="Exit focus"><Scan/><span className="truncate">{center.title}</span><X/></button>}
        {!!folded.length && <button onClick={()=>setFolded([])}>Expand all</button>}
        {!visible.length && <button onClick={clear}>Clear filters</button>}
      </Panel>}
      {!!tasks.length&&!center&&!folded.length&&<Panel position="top-right" className="relationships row">
        <span/> Dependency <span/> Subtask
      </Panel>}
      {selection.length>1&&<Panel position="bottom-right" className="map-selection row">
        <button onClick={e=>setMenu({page:'selection',point:menuPoint(e.currentTarget)})}><MousePointer2/>{selection.length} selected<Ellipsis/></button>
      </Panel>}
    </ReactFlow>
    {menu&&popup(menu)}
  </div>
}

export default function MissionMap(props:Controller){
  const {selected,db,b}=useOrbit()
  const shelf=useRef<HTMLDivElement>(null)
  const [offset,setOffset]=useState(0)
  function scrollProfiles(){
    const el=shelf.current
    if(!el)return
    setOffset(el.scrollWidth<=el.clientWidth+1 ? 0 : el.scrollWidth-el.scrollLeft<=el.clientWidth+1 ? -1 : 1)
  }
  useEffect(()=>{
    const el=shelf.current
    if(!el)return
    const observer=new ResizeObserver(scrollProfiles)
    observer.observe(el)
    return ()=>observer.disconnect()
  },[db.profiles.length])
  return <>
    <ReactFlowProvider key={b.name}><Canvas {...props}/></ReactFlowProvider>
    <div className="profile-strip row">
      <span className="row label" title="Drag an agent onto a task to assign"><UserRound/>Agents</span>
      <div className="row profile-list" ref={shelf} onScroll={scrollProfiles}>
        {db.profiles.filter((p:any)=>p.role!=='Coordinator').map((profile:any)=><button key={profile.name} draggable
          className="row"
          title={profile.role+' · Drag onto a task to assign'}
          onDragStart={e=>{
            e.dataTransfer.effectAllowed='copy'
            e.dataTransfer.setData(profileType,profile.name)
          }}
          onClick={()=>{
            if(!b.tasks.some(executable))props.onNew(profile.name)
            else props.onDeploy(b.tasks.find(t=>t.id===selected&&executable(t))?.id||'',profile.name)
          }}>
          <GitFork size={14} color={profile.role==='Builder'?'var(--mint)':profile.role==='Reviewer'?'var(--gold)':'var(--blue)'}/>
          {profile.name}
        </button>)}
      </div>
      {offset!==0 && <button className="icon" title={offset<0?'First agent':'More agents'} onClick={()=>{
        const el=shelf.current!
        el.scrollLeft=offset<0?0:el.scrollLeft+el.clientWidth*.8
      }}>{offset<0?<ChevronLeft/>:<ChevronRight/>}</button>}
    </div>
  </>
}
