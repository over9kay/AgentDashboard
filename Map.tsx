import { memo, useEffect, useRef, useState, type CSSProperties } from 'react'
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
  ArrowUpRight, Bot, ChevronDown, ChevronLeft, ChevronRight, CircleCheck, CircleDashed, CircleAlert,
  Focus, GitFork, Layers, LoaderCircle, ListFilter, MessageSquare, Minus, Plus, SlidersHorizontal, UserRound,
} from 'lucide-react'
import { useOrbit } from './client'

type Controller = {
  onNew: (profile?:string) => void
  onChat: () => void
  onSettings: () => void
  onDeploy: (id:string,profile:string) => void
}
type NodeData = {
  title:string
  description?:string
  tone:string
  open:()=>void
  task?: any
  count?:number
  collapsed?:boolean
  toggle?:()=>void
  onProfile?:(name:string)=>void
  index?:number
  live?:any[]
  chosen?:boolean
}
type Item = Node<NodeData>

const category = (s:string) => ['Planned','Running','Succeeded','Waiting','Reviewing'].includes(s) ? s : 'Attention'
export const tone = (s:string) => ({Planned:'var(--blue)',Running:'var(--gold)',Succeeded:'var(--mint)',Waiting:'#f2a872',Reviewing:'#c2a8ff','Awaiting approval':'#c2a8ff',Retrying:'var(--gold)'}[s] || 'var(--red)')
const style = (color:string) => ({'--tone':color} as CSSProperties)
const profileType = 'application/x-orbit-profile'
const hub = 'coordinator'

function Hub({data}:NodeProps<Item>) {
  return <button className="hub" onClick={data.open}>
    <Orb/>
    <b>Coordinator</b>
    <span className="label"><i className="signal" style={style(data.tone)}/>{data.description}</span>
    <Handle type="source" position={Position.Right} style={{top:124}}/>
  </button>
}

function Action({id,data}:NodeProps<Item>) {
  const Icon = id === 'chat' ? MessageSquare : id === 'create' ? Plus : SlidersHorizontal
  return <button className="graph-action" onClick={data.open} style={style(data.tone)}>
    <Handle type="target" position={Position.Left}/>
    <span className="action-icon"><Icon size={20}/></span>
    <span className="stack"><b>{data.title}</b><span>{data.description}</span></span>
    <ArrowUpRight size={16}/>
  </button>
}

function Step({data:d}:NodeProps<Item>) {
  const [over,setOver]=useState(false)
  const {task:t,live=[]}=d
  const State = {Planned:CircleDashed, Running:LoaderCircle, Succeeded:CircleCheck}[t.status as string] || CircleAlert
  return <div style={style(d.tone)} className={'step'+(over?' dropping':'')+(d.chosen?' chosen':'')}
    onDragOver={e=>{if(e.dataTransfer.types.includes(profileType)){ e.preventDefault(); setOver(true) }}}
    onDragLeave={e=>{if(!e.currentTarget.contains(e.relatedTarget as HTMLElement))setOver(false)}}
    onDrop={e=>{
      const profile=e.dataTransfer.getData(profileType)
      if(profile){e.preventDefault();setOver(false);d.onProfile?.(profile)}
    }}>
    <Handle type="target" position={Position.Left}/>
    <button className="step-body" title={d.title} onClick={d.open} aria-pressed={d.chosen}>
      <span className="row label">
        <State size={15} className={t.status==='Running'?'spinning':''}/>{d.description||t.status}
        <span className="space"/><span className="muted">{String(d.index).padStart(2,'0')}</span>
      </span>
      <b>{d.title}</b>
      <span className="row step-who">
        {live.length ? <i className="signal"/> : <Bot size={15}/>}
        <span className="truncate">{live.length ? live.map(r=>r.profile || r.role).join(', ') : t.profile || 'Developer'}</span>
        {live.length>0 && <span className="truncate gold" title={live[0].phase}>{live[0].workingFiles?.length?live[0].workingFiles.length+' files':live[0].phase}</span>}
      </span>
    </button>
    {!!d.count && <button className="nodrag fold" onClick={d.toggle} aria-expanded={!d.collapsed}
      title={d.collapsed?'Expand subtasks':'Collapse subtasks'}>{d.collapsed?<ChevronRight/>:<ChevronDown/>}{d.count}</button>}
    <Handle type="source" position={Position.Right}/>
  </div>
}

function Thread(props:EdgeProps) {
  const [path]=getBezierPath(props)
  const live=props.data?.live
  const color=String(props.data?.tone)
  return <>
    <BaseEdge id={props.id} path={path} style={{stroke:color,strokeOpacity:live ? .96 : .56,strokeWidth:live?1.9:1.35,
      strokeDasharray:props.data?.hierarchy?'5 5':undefined}}/>
    {live && <circle r="3.5" fill={color} className="traveler">
      <animateMotion dur="2.8s" repeatCount="indefinite" path={path}/>
    </circle>}
  </>
}
const nodeTypes={hub:Hub,step:Step,action:Action}
const edgeTypes={thread:Thread}
const fit={padding:{x:'4%',y:55},maxZoom:1.15,minZoom:.12} as const
// The graph is controlled and node content updates on every stream frame.
// Retain the fixed card geometry across frames so React Flow can reuse handles.
const sizes={
  hub:{width:248,height:300},
  step:{width:258,height:124},
  action:{width:280,height:84},
}

function Controls({reset}:{reset:()=>void}) {
  const {zoomIn,zoomOut,fitView}=useReactFlow()
  const {zoom}=useViewport()
  return <Panel position="bottom-left" className="map-tools row">
    <button title="Zoom out" onClick={()=>zoomOut()}><Minus/></button>
    <span className="mono">{Math.round(zoom*100)}%</span>
    <button title="Zoom in" onClick={()=>zoomIn()}><Plus/></button>
    <button title="Fit map" onClick={()=>fitView(fit)}><Focus/></button>
    <button title="Reset node positions" onClick={reset}><Layers/></button>
  </Panel>
}

let engine:InstanceType<typeof ELK>|undefined
type Layout = Record<string,XYPosition>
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

function Canvas({onChat,onNew,onDeploy,onSettings}:Controller) {
  const {b,db,selected,select,notify}=useOrbit()
  const [filter,setFilter]=useState('All')
  const [query,search]=useState('')
  const [folded,setFolded]=useState<string[]>([])
  const [layout,setLayout]=useState<Layout>({})
  const [moves,setMoves]=useState<Layout>({})
  const {fitView}=useReactFlow()
  const panel=useRef<HTMLDivElement>(null)
  const tasks:any[]=b.tasks
  const lookup=new Map(tasks.map(t=>[t.id,t]))
  const children=new Map<string,number>()
  for(const t of tasks)if(t.parent)children.set(t.parent,(children.get(t.parent)||0)+1)
  const label=t=>t.status==='Running'&&b.runs.some(r=>r.task===t.id&&r.live&&(r.role==='Reviewer'||r.checkStatus==='running'))?'Reviewing':
   t.status==='Planned'&&t.depends?.some(id=>lookup.get(id)?.status!=='Succeeded')?'Waiting':t.status
  const visible=tasks.filter(t=>{
    if(filter!=='All' && category(label(t))!==filter)return false
    if(query&&![t.title,t.profile,t.scope,...b.runs.filter(r=>r.task===t.id&&r.live).map(r=>r.profile)].join(' ').toLowerCase().includes(query.toLowerCase()))return false
    const seen=new Set()
    let p=t.parent
    while(p && !seen.has(p)){
      if(folded.includes(p))return false
      seen.add(p)
      p=lookup.get(p)?.parent
    }
    return true
  })
  const plan=b.runs.some((r:any)=>r.live && r.role==='Coordinator')
  const nodes:Item[]=[{id:hub,type:'hub',position:{x:0,y:0},draggable:false,
    data:{title:'Coordinator',description:plan?'Planning':'Standby',tone:plan?'var(--gold)':'var(--mint)',open:onChat}}]
  const edges:Edge[]=[]
  function connect(source:string,target:Item,hierarchy=false){
    edges.push({id:source+'-'+target.id,source,target:target.id,type:'thread',
      ariaLabel:(lookup.get(source)?.title || 'Coordinator')+' to '+target.data.title,
      data:{hierarchy,tone:target.data.tone,live:!!target.data.live?.length}})
  }
  if(!tasks.length){
    const choices=[
      b.canRun===false?{id:'chat',title:'Remote setup',description:'View verification requirements',tone:'var(--mint)',open:onChat}:
      {id:'chat',title:'Plan with coordinator',description:'Describe a goal and get a plan',tone:'var(--mint)',open:onChat},
      {id:'create',title:'Create a task',description:'Define your own step',tone:'var(--blue)',open:()=>onNew()},
      {id:'agents',title:b.canRun===false?'View agents':'Configure agents',description:db.profiles.length+' profiles available',tone:'var(--gold)',open:onSettings},
    ]
    choices.forEach(({id,...data},i)=>{
      const item={id,type:'action',position:{x:400,y:-29+i*116},draggable:false,data}
      nodes.push(item)
      connect(hub,item)
    })
  }
  const shown=new Set(visible.map(t=>t.id))
  visible.forEach((task,i)=>{
    const {id,parent,status,title}=task
    const live=b.runs.filter((r:any)=>r.live && r.task===id)
    const item={id,type:'step',position:{x:395,y:62+(i-(visible.length-1)/2)*156},
      data:{title,task,live,index:tasks.indexOf(task)+1,description:label(task),tone:tone(label(task)),chosen:selected===id,
        count:children.get(id),collapsed:folded.includes(id),open:()=>select(id),
        onProfile:(name:string)=>onDeploy(id,name),
        toggle:()=>setFolded(ids=>ids.includes(id)?ids.filter(x=>x!==id):[...ids,id]),
      }}
    nodes.push(item)
    const deps=(task.depends||[]).filter((d:string)=>shown.has(d))
    deps.forEach((d:string)=>connect(d,item))
    if(shown.has(parent) && !deps.includes(parent))connect(parent,item,true)
    if(!shown.has(parent) && !deps.length)connect(hub,item)
  })
  const topology=JSON.stringify([nodes.map(n=>n.id),edges.map(e=>e.id)])
  // Commands and status changes stream frequently. Only recompute the layout
  // when nodes or relationships change, preserving the user's pan and zoom.
  useEffect(()=>{
    let cancelled=false
    setMoves({})
    if(visible.length){
      arrange(nodes.map(n=>n.id),edges).then(result=>{
        if(!cancelled)setLayout(result)
      }).catch(()=>{if(!cancelled){setLayout({});notify('Using the simple map layout')}})
    }else setLayout({})
    return ()=>{cancelled=true}
  },[topology])
  useEffect(()=>{
    const resize=()=>{void fitView(fit)}
    const observer=new ResizeObserver(resize)
    observer.observe(panel.current!)
    const id=requestAnimationFrame(resize)
    return ()=>{observer.disconnect();cancelAnimationFrame(id)}
  },[layout,fitView])
  return <div className="flow-area" ref={panel}>
    <ReactFlow<Item> nodes={nodes.map(n=>({
      ...n,position:moves[n.id]||layout[n.id]||n.position,
      measured:sizes[n.type],style:{pointerEvents:'all'},
    }))}
      edges={edges} nodeTypes={nodeTypes} edgeTypes={edgeTypes} nodesConnectable={false}
      elementsSelectable={false} nodesFocusable={false} edgesFocusable={false} deleteKeyCode={null}
      onNodesChange={changes=>{if(changes.toArray().some(c=>c.type==='position'))setMoves(old=>{
        const next={...old}
        for(const c of changes)if(c.type==='position' && c.position)next[c.id]=c.position
        return next
      })}}
      fitView fitViewOptions={fit} minZoom={.12} maxZoom={2.25} className="dark">
      <Background variant={BackgroundVariant.Dots} gap={24} size={1.35} color="#2a373f"/>
      <Controls reset={()=>{setMoves({});requestAnimationFrame(()=>fitView(fit))}}/>
      {!!tasks.length && <Panel position="top-left" className="filters row">
        <label className="row"><ListFilter/>
          <select aria-label="Filter map by status" value={filter} onChange={e=>setFilter(e.target.value)}>
            <option value="All">All tasks</option>
            {['Planned','Waiting','Running','Reviewing','Succeeded','Attention'].map(x=><option key={x}>{x}</option>)}
          </select>
        </label>
        <input aria-label="Filter by agent, step or path" placeholder="Agent, step, path" value={query} onChange={e=>search(e.target.value)}/>
        {!!folded.length && <button onClick={()=>setFolded([])}>Expand all</button>}
        {!visible.length && <button onClick={()=>{setFilter('All');search('');setFolded([])}}>Clear filters</button>}
      </Panel>}
      {edges.some(e=>e.source!==hub) && <Panel position="top-right" className="relationships row">
        <span/> Dependency <span/> Subtask
      </Panel>}
    </ReactFlow>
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
    <ReactFlowProvider><Canvas {...props}/></ReactFlowProvider>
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
            if(!b.tasks.length)props.onNew(profile.name)
            else props.onDeploy(selected||'',profile.name)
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
