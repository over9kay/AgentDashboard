import {useCallback,useEffect,useId,useMemo,useRef,useState,type KeyboardEvent,type ReactNode} from 'react'
import {Activity,ChevronLeft,ChevronRight,Clock3,FileText,Hourglass,Lock,Monitor,Users,Workflow} from 'lucide-react'
import {studio} from './studio'
import {GROUPS,LINK_TYPES,buildFiles,buildFlow,buildTimeline,changeLabel,chordLayout,describeLink,describeNode,describeRow,describeTile,
 formatDuration,normalizeBoard,resolveScope,squarify,strandAnchors,timeTicks,
 type Files,type Flow,type Inspection,type RoleGroup,type Timeline} from './activity.ts'
import './visualizer-charts.css'

type View='flow'|'timeline'|'files'
type Size={w:number,h:number}
type ItemProps=(key:string,label:string)=>Record<string,any>

const f=(n:number)=>Number.isFinite(n)?n.toFixed(1):'0'
const clip=(s:string,n:number)=>s.length>n?s.slice(0,Math.max(1,n-1))+'…':s
const groupLabel=(g:RoleGroup)=>GROUPS.find(x=>x.id===g)?.label||'Other'
const clock=(t:number)=>new Date(t).toLocaleString(undefined,{month:'short',day:'numeric',hour:'2-digit',minute:'2-digit',second:'2-digit'})

function useStageSize(ref:{current:HTMLElement|null}){
 const [size,setSize]=useState<Size>({w:690,h:420})
 useEffect(()=>{
  const el=ref.current
  if(!el)return
  const measure=()=>{
   const w=Math.round(el.clientWidth),h=Math.round(el.clientHeight)
   if(w>0&&h>0)setSize(s=>s.w===w&&s.h===h?s:{w,h})
  }
  measure()
  if(typeof ResizeObserver==='undefined')return
  const observer=new ResizeObserver(measure)
  observer.observe(el)
  return ()=>observer.disconnect()
 },[ref])
 return size
}
function useSystemReducedMotion(){
 const query='(prefers-reduced-motion: reduce)'
 const [value,setValue]=useState(()=>typeof matchMedia==='function'&&matchMedia(query).matches)
 useEffect(()=>{
  if(typeof matchMedia!=='function')return
  const list=matchMedia(query),update=()=>setValue(list.matches)
  list.addEventListener('change',update)
  return ()=>list.removeEventListener('change',update)
 },[])
 return value
}
// Ticks only while an open interval is on screen and the page is visible. Board updates refresh it too.
function useNow(active:boolean,board:any){
 const [now,setNow]=useState(()=>Date.now())
 useEffect(()=>{setNow(Date.now())},[board])
 useEffect(()=>{
  if(!active)return
  const timer=setInterval(()=>{if(!document.hidden)setNow(Date.now())},1000)
  return ()=>clearInterval(timer)
 },[active])
 return now
}

function when(i:Inspection,now:number){
 if(i.start!=null&&i.end!=null)return clock(i.start)+' – '+clock(i.end)+' · '+formatDuration(i.end-i.start)
 if(i.start!=null&&i.live)return 'Since '+clock(i.start)+' · '+formatDuration(Math.max(0,now-i.start))+' so far'
 if(i.start!=null)return 'Started '+clock(i.start)+' · end not recorded'
 if(i.end!=null)return 'Last recorded '+clock(i.end)
 return i.kind==='Relationship'?'Structural relationship · no time recorded':'Time not recorded'
}
// The footer keeps its own clock for a live selection, so elapsed time stays current in every view
// without re-rendering the chart. It ticks only while the selection is live and the page is visible.
function When({info,now}:{info:Inspection,now:number}){
 const live=info.live&&info.start!=null
 const [tick,setTick]=useState(()=>Date.now())
 useEffect(()=>{
  if(!live)return
  setTick(Date.now())
  const timer=setInterval(()=>{if(!document.hidden)setTick(Date.now())},1000)
  return ()=>clearInterval(timer)
 },[live])
 return <>{when(info,live?Math.max(now,tick):now)}</>
}

function Empty({icon,title,children}:{icon:ReactNode,title:string,children:ReactNode}){
 return <div className="vc-empty" role="status">{icon}<strong>{title}</strong><p>{children}</p></div>
}
function Chip({tone,children,kind='dot'}:{tone?:string,children:ReactNode,kind?:'dot'|'line'|'hatch'|'shared'|'dash'|'phase'}){
 return <span className={'vc-chip vc-chip-'+kind+(tone?' vc-g-'+tone:'')}><i aria-hidden="true"/>{children}</span>
}
function LineSample({type}:{type:string}){
 return <svg className="vc-sample" width="22" height="8" aria-hidden="true"><line x1="1" y1="4" x2="21" y2="4" className={'vc-sample-line vc-type-'+type}/></svg>
}

// ---------------------------------------------------------------- Thread flow

function FlowChart({flow,size,still,item,active}:{flow:Flow,size:Size,still:boolean,item:ItemProps,active:string}){
 const {w,h}=size
 const compact=w<480
 const cx=w/2,cy=h/2
 const ring=compact?7:9
 const R=Math.max(52,Math.min(w,h)/2-(compact?16:46))
 const {segments,groups}=useMemo(()=>chordLayout(flow.nodes),[flow])
 const anchors=useMemo(()=>strandAnchors(flow.links,segments),[flow,segments])
 const nodeByKey=useMemo(()=>new Map(flow.nodes.map(n=>[n.key,n])),[flow])
 const pt=(a:number,r:number)=>[cx+r*Math.cos(a),cy+r*Math.sin(a)]
 const arc=(a0:number,a1:number,r0:number,r1:number)=>{
  const large=a1-a0>Math.PI?1:0
  const [x0,y0]=pt(a0,r1),[x1,y1]=pt(a1,r1),[x2,y2]=pt(a1,r0),[x3,y3]=pt(a0,r0)
  return 'M'+f(x0)+' '+f(y0)+'A'+f(r1)+' '+f(r1)+' 0 '+large+' 1 '+f(x1)+' '+f(y1)+'L'+f(x2)+' '+f(y2)+'A'+f(r0)+' '+f(r0)+' 0 '+large+' 0 '+f(x3)+' '+f(y3)+'Z'
 }
 const strand=(sa:number,ta:number)=>{
  const [x0,y0]=pt(sa,R-2),[x1,y1]=pt(ta,R-2)
  const qx=cx+((x0+x1)/2-cx)*0.18,qy=cy+((y0+y1)/2-cy)*0.18
  return 'M'+f(x0)+' '+f(y0)+'Q'+f(qx)+' '+f(qy)+' '+f(x1)+' '+f(y1)
 }
 const selNode=active.startsWith('n:')?active.slice(2):''
 const selLink=active.startsWith('l:')?flow.links.find(l=>'l:'+l.key===active):undefined
 const hot=new Set(selNode?[selNode]:selLink?[selLink.source,selLink.target]:[])
 const focusNode=selNode?nodeByKey.get(selNode):undefined
 return <svg className="vc-svg" width={w} height={h} role="group" aria-roledescription="chord diagram"
  aria-label={'Thread flow: '+flow.nodes.length+' agent threads and '+flow.links.length+' observed relationships'}>
  <circle cx={cx} cy={cy} r={R-1} className="vc-orbit"/>
  <circle cx={cx} cy={cy} r={R+ring+3} className="vc-orbit vc-orbit-outer"/>
  <g className="vc-links">
   {flow.links.map(l=>{
    const a=anchors.get(l.key)
    if(!a)return null
    const d=strand(a.s,a.t)
    const src=nodeByKey.get(l.source),dst=nodeByKey.get(l.target)
    const selected='l:'+l.key===active,related=selected||hot.has(l.source)&&(!!selNode)||hot.has(l.target)&&(!!selNode)
    const label=l.label+': '+(src?.label||'Unknown')+' to '+(dst?.label||'Unknown')+(l.live?' · live':'')
    const [mx,my]=pt((a.s+a.t)/2,0)
    return <g key={l.key} {...item('l:'+l.key,label)}
     className={'vc-item vc-link vc-type-'+l.type+' vc-g-'+(src?.group||'other')+(selected?' is-selected':'')+(related&&!selected?' is-related':'')+
      (active&&!related?' is-dim':'')+(l.focus?'':' is-context')}>
     <title>{label}</title>
     <path d={d} className="vc-link-hit"/>
     <path d={d} className="vc-link-line"/>
     {l.live&&(still?<circle cx={f((mx+pt(a.s,R-2)[0]+pt(a.t,R-2)[0])/3)} cy={f((my+pt(a.s,R-2)[1]+pt(a.t,R-2)[1])/3)} r="2.4" className="vc-dot"/>:<>
      <circle r="2.2" className="vc-dot"><animateMotion dur="2.8s" repeatCount="indefinite" path={d}/></circle>
      {l.type==='shared'&&<circle r="2.2" className="vc-dot"><animateMotion dur="2.8s" repeatCount="indefinite" path={d} keyPoints="1;0" keyTimes="0;1" calcMode="linear"/></circle>}
     </>)}
    </g>
   })}
  </g>
  <g className="vc-nodes">
   {flow.nodes.map(n=>{
    const s=segments.get(n.key)
    if(!s)return null
    const selected='n:'+n.key===active,related=hot.has(n.key)
    const label=groupLabel(n.group).replace(/s$/,'')+': '+n.label+' · '+n.status+(n.live?' · live':'')+(n.focus?'':' · context')
    const [lx,ly]=pt((s.a0+s.a1)/2,R+ring+6)
    return <g key={n.key} {...item('n:'+n.key,label)}
     className={'vc-item vc-node vc-g-'+n.group+(selected?' is-selected':'')+(related&&!selected?' is-related':'')+(active&&!related?' is-dim':'')+
      (n.focus?'':' is-context')+(n.noRuns?' is-idle':'')}>
     <title>{label}</title>
     <path d={arc(s.a0-0.004,s.a1+0.004,R-4,R+ring+4)} className="vc-seg-hit"/>
     <path d={arc(s.a0,s.a1,R,R+ring)} className="vc-seg"/>
     {n.live&&<circle cx={f(lx)} cy={f(ly)} r="2.6" className={'vc-live'+(still?'':' is-pulse')}/>}
    </g>
   })}
  </g>
  {!compact&&groups.map(g=>{
   const mid=(g.a0+g.a1)/2,[x,y]=pt(mid,R+ring+18),c=Math.cos(mid)
   return <text key={g.id} x={f(x)} y={f(y+3)} textAnchor={c>0.25?'start':c<-0.25?'end':'middle'} className={'vc-group-label vc-g-'+g.id}>
    {g.label.toUpperCase()}<tspan className="vc-group-count"> {g.count}</tspan></text>
  })}
  <g className="vc-center" aria-hidden="true">
   {focusNode?<>
    <text x={cx} y={cy-4} textAnchor="middle" className="vc-center-title">{clip(focusNode.label,Math.max(10,Math.floor(R/4.6)))}</text>
    <text x={cx} y={cy+13} textAnchor="middle" className="vc-center-sub">{groupLabel(focusNode.group).replace(/s$/,'')+' · '+focusNode.status}</text>
   </>:<>
    <text x={cx} y={cy-4} textAnchor="middle" className="vc-center-title">{flow.nodes.length+' threads'}</text>
    <text x={cx} y={cy+13} textAnchor="middle" className="vc-center-sub">{flow.links.length+' observed links'}</text>
   </>}
  </g>
 </svg>
}

// ---------------------------------------------------------------- Run timeline

function TimelineChart({tl,size,now,still,item,active,pid}:{tl:Timeline,size:Size,now:number,still:boolean,item:ItemProps,active:string,pid:string}){
 const compact=size.w<520
 const labelW=compact?0:Math.round(Math.min(200,Math.max(128,size.w*0.25)))
 const axisH=24
 const rowH=compact?34:Math.max(22,Math.min(30,Math.floor((size.h-axisH-6)/Math.max(1,tl.rows.length))))
 const height=Math.max(size.h,axisH+tl.rows.length*rowH+6)
 const x0=labelW+10,x1=Math.max(x0+40,size.w-(compact?12:58))
 const span=Math.max(1,tl.t1-tl.t0)
 const sx=(t:number)=>x0+(t-tl.t0)/span*(x1-x0)
 const ticks=timeTicks(tl.t0,tl.t1,Math.max(2,Math.floor((x1-x0)/88)))
 const index=new Map(tl.rows.map((r,i)=>[r.key,i]))
 const sel=active.startsWith('r:')?active.slice(2):''
 const rowY=(i:number)=>axisH+i*rowH
 const barOf=(i:number)=>{const y=rowY(i);return compact?{y:y+17,h:10}:{y:y+Math.round((rowH-Math.min(12,rowH-10))/2),h:Math.min(12,rowH-10)}}
 const fills:Record<string,string>={wait:'url(#'+pid+'-wait)',unrecorded:'url(#'+pid+'-unknown)'}
 return <svg className="vc-svg" width={size.w} height={height} role="group" aria-roledescription="Gantt chart"
  aria-label={'Run timeline: '+tl.rows.length+' runs over '+formatDuration(span)}>
  <defs>
   <pattern id={pid+'-wait'} width="6" height="6" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
    <rect width="6" height="6" className="vc-hatch-bg vc-hatch-wait"/><line x1="0" y1="0" x2="0" y2="6" className="vc-hatch-line vc-hatch-wait"/>
   </pattern>
   <pattern id={pid+'-unknown'} width="6" height="6" patternUnits="userSpaceOnUse" patternTransform="rotate(-45)">
    <rect width="6" height="6" className="vc-hatch-bg vc-hatch-unknown"/><line x1="0" y1="0" x2="0" y2="6" className="vc-hatch-line vc-hatch-unknown"/>
   </pattern>
  </defs>
  <g className="vc-axis" aria-hidden="true">
   {ticks.map(t=><g key={t.t}>
    <line x1={f(sx(t.t))} x2={f(sx(t.t))} y1={axisH-4} y2={height} className="vc-grid"/>
    <text x={f(sx(t.t))} y={14} textAnchor={t.t===tl.t0?'start':'middle'} className="vc-tick">{t.label}</text>
   </g>)}
   {tl.open&&now>=tl.t0&&now<=tl.t1&&<g className="vc-now">
    <line x1={f(sx(now))} x2={f(sx(now))} y1={axisH-6} y2={height}/>
    <text x={f(sx(now)-4)} y={14} textAnchor="end">now</text>
   </g>}
  </g>
  {tl.rows.map((row,i)=>{
   const y=rowY(i),bar=barOf(i)
   const selected=row.key===sel
   const r=row.run
   const label=r.profile+' · '+row.title
   const aria=label+' · '+r.status+(row.waiting?' · '+row.waiting:'')+(row.start!=null&&row.end!=null?' · '+formatDuration(row.end-row.start):'')
   const lastEnd=row.end!=null?sx(row.end):row.start!=null?sx(row.start):x0
   const indent=Math.min(row.depth,3)
   const chars=Math.max(6,Math.floor((compact?size.w-16-indent*10:labelW-12-indent*12)/6.4))
   return <g key={row.key} {...item('r:'+row.key,aria)}
    className={'vc-item vc-row vc-g-'+r.group+(selected?' is-selected':'')+(row.focus?'':' is-context')}>
    <title>{aria}</title>
    <rect x="0" y={y} width={size.w} height={rowH} className="vc-row-bg"/>
    <text x={compact?8+indent*10:8+indent*12} y={compact?y+12:y+rowH/2+4} className="vc-row-label">
     {row.depth?'↳ ':''}{clip(label,chars)}
    </text>
    {row.start==null?<text x={x0} y={bar.y+bar.h-1} className="vc-row-note">No start time recorded</text>:<>
     {row.segments.filter(s=>s.end!=null).map(s=>{
      const a=sx(s.start),b=Math.max(a+1.5,sx(s.end))
      return <rect key={s.key} x={f(a)} y={bar.y} width={f(b-a)} height={bar.h} rx="2"
       className={'vc-bar vc-kind-'+s.kind+(s.current?' is-current':'')} style={fills[s.kind]?{fill:fills[s.kind]}:undefined}/>
     })}
     {row.endState==='unknown'&&<>
      <path d={'M'+f(sx(row.start))+' '+(bar.y-1)+'l4 '+(bar.h/2+1)+'l-4 '+(bar.h/2+1)+'l-4 '+(-bar.h/2-1)+'z'} className="vc-start-mark"/>
      {!row.segments.some(s=>s.end!=null)&&<text x={f(sx(row.start)+8)} y={bar.y+bar.h-1} className="vc-row-note">end not recorded</text>}
     </>}
     {row.endState==='live'&&<circle cx={f(lastEnd)} cy={bar.y+bar.h/2} r="3" className={'vc-live'+(still?'':' is-pulse')}/>}
     {row.waiting&&<Hourglass x={f(Math.min(lastEnd+5,size.w-14))} y={bar.y+bar.h/2-6} width={12} height={12} className="vc-wait-icon" aria-hidden="true"/>}
     {!compact&&row.end!=null&&<text x={f(lastEnd+(row.waiting?20:6))} y={bar.y+bar.h-2} className="vc-duration">{formatDuration(row.end-row.start)}</text>}
    </>}
   </g>
  })}
  <g className="vc-handoffs" aria-hidden="true">
   {tl.handoffs.map(hf=>{
    const a=index.get(hf.from),b=index.get(hf.to)
    if(a==null||b==null)return null
    const x=sx(hf.time),ya=barOf(a),yb=barOf(b)
    const hot=sel===hf.from||sel===hf.to
    return <g key={hf.key} className={'vc-handoff vc-type-'+hf.type+(hot?' is-related':'')}>
     <line x1={f(x)} x2={f(x)} y1={ya.y+ya.h} y2={yb.y-1}/>
     <path d={'M'+f(x-3)+' '+(yb.y-4)+'L'+f(x)+' '+(yb.y)+'L'+f(x+3)+' '+(yb.y-4)}/>
    </g>
   })}
  </g>
 </svg>
}

// ---------------------------------------------------------------- File activity

function FilesChart({files,size,item,active,pid}:{files:Files,size:Size,item:ItemProps,active:string,pid:string}){
 const rects=useMemo(()=>squarify(files.tiles,{x:0,y:0,w:size.w,h:size.h}),[files,size.w,size.h])
 const sel=active.startsWith('t:')?active.slice(2):''
 return <svg className="vc-svg" width={size.w} height={size.h} role="group" aria-roledescription="treemap"
  aria-label={files.remote?'Anonymized working-file activity per run':'File activity treemap: '+files.tiles.length+' tiles'}>
  <defs>
   <pattern id={pid+'-unknown'} width="6" height="6" patternUnits="userSpaceOnUse" patternTransform="rotate(-45)">
    <line x1="0" y1="0" x2="0" y2="6" className="vc-hatch-line vc-hatch-unknown"/>
   </pattern>
  </defs>
  {rects.map(t=>{
   const {x,y,w,h}=t.rect
   const selected=t.key===sel
   const counts=files.remote?t.events+(t.events===1?' update':' updates'):t.measure==='aggregate'?t.contributorCount+' runs':changeLabel(t.added,t.removed,t.measure).replace(' (some counts unknown)',' · partial').replace(' (no line changes)','')
   const label=files.remote?t.label+' · '+t.dir+' · '+counts:t.measure==='aggregate'?t.label:t.path+' · '+counts+(t.shared?' · shared across '+t.worktrees+' worktrees':'')
   const chars=Math.floor((w-14)/6.6)
   return <g key={t.key} {...item('t:'+t.key,label)}
    className={'vc-item vc-tile vc-g-'+t.group+' vc-measure-'+t.measure+(t.shared?' is-shared':'')+(selected?' is-selected':'')+(active&&!selected?' is-dim':'')}>
    <title>{label}</title>
    <rect x={f(x+1)} y={f(y+1)} width={f(Math.max(0,w-2))} height={f(Math.max(0,h-2))} rx="4" className="vc-tile-box"/>
    {t.measure==='unknown'&&w>6&&h>6&&<rect x={f(x+1)} y={f(y+1)} width={f(w-2)} height={f(h-2)} rx="4" className="vc-tile-hatch" style={{fill:'url(#'+pid+'-unknown)'}}/>}
    {t.shared&&w>10&&h>10&&<rect x={f(x+4)} y={f(y+4)} width={f(w-8)} height={f(h-8)} rx="3" className="vc-tile-shared"/>}
    {w>58&&h>24&&chars>3&&<text x={f(x+8)} y={f(y+17)} className="vc-tile-label">{clip(t.label,chars)}</text>}
    {w>58&&h>40&&chars>3&&<text x={f(x+8)} y={f(y+31)} className="vc-tile-sub">{clip(files.remote?t.dir:t.dir||'project root',chars)}</text>}
    {w>58&&h>56&&chars>3&&<text x={f(x+8)} y={f(y+45)} className={'vc-tile-count'+(t.measure==='unknown'?' is-unknown':'')}>{clip(counts+(t.shared?' · shared':''),chars)}</text>}
   </g>
  })}
 </svg>
}

// ---------------------------------------------------------------- Window

const HINTS:Record<View,string>={
 flow:'Select a thread arc or strand to see what happened, who was involved and when. Arrow keys move between items.',
 timeline:'Select a run to inspect its recorded phases, waits and handoffs. Arrow keys move between runs.',
 files:'Select a file to see its contributors and recorded line counts. Arrow keys move between files.'
}

export default function VisualizerCharts({board,scope,view,reduced}:{board:any,scope:string[],view:'flow'|'timeline'|'files',reduced:boolean}){
 const remote=studio
 const current:View=view==='timeline'||view==='files'?view:'flow'
 const model=useMemo(()=>normalizeBoard(board,remote),[board,remote])
 const scopeKey=JSON.stringify(Array.isArray(scope)?scope.slice(0,200):[])
 const sc=useMemo(()=>resolveScope(model,JSON.parse(scopeKey)),[model,scopeKey])
 const systemReduced=useSystemReducedMotion()
 const still=!!reduced||systemReduced
 const now=useNow(current==='timeline'&&model.hasOpen,board)
 const stageRef=useRef<HTMLDivElement>(null)
 const size=useStageSize(stageRef)
 const rawId=useId()
 const pid='vc'+rawId.replace(/[^a-zA-Z0-9_-]/g,'')
 const flow=useMemo(()=>current==='flow'?buildFlow(model,sc):null,[current,model,sc])
 const timeline=useMemo(()=>current==='timeline'?buildTimeline(model,sc,now):null,[current,model,sc,now])
 const files=useMemo(()=>current==='files'?buildFiles(model,sc):null,[current,model,sc])
 const [selected,setSelected]=useState<Record<View,string>>({flow:'',timeline:'',files:''})
 const keys=useMemo(()=>flow?[...flow.nodes.map(n=>'n:'+n.key),...flow.links.map(l=>'l:'+l.key)]:
  timeline?timeline.rows.map(r=>'r:'+r.key):files?files.tiles.map(t=>'t:'+t.key):[],[flow,timeline,files])
 const indexOf=useMemo(()=>new Map(keys.map((k,i)=>[k,i])),[keys])
 // Selections are keyed by stable IDs, so live updates keep them. A vanished item simply shows nothing.
 const sel=selected[current]
 const index=indexOf.get(sel)??-1
 const active=index>=0?sel:''
 const tabStop=active||keys[0]||''
 const pending=useRef('')
 const rootRef=useRef<HTMLDivElement>(null)
 const choose=useCallback((key:string,focus=false)=>{
  setSelected(s=>s[current]===key?s:{...s,[current]:key})
  if(focus)pending.current=key
 },[current])
 useEffect(()=>{
  const key=pending.current
  if(!key)return
  pending.current=''
  const i=indexOf.get(key)
  const el=i==null?null:rootRef.current?.querySelector('[data-vc-i="'+i+'"]') as HTMLElement|SVGElement|null
  el?.focus({preventScroll:false})
  if(el&&'scrollIntoView' in el)el.scrollIntoView({block:'nearest',inline:'nearest'})
 })
 const step=(delta:number,focus:boolean)=>{
  if(!keys.length)return
  const i=index<0?(delta>0?0:keys.length-1):(index+delta+keys.length)%keys.length
  choose(keys[i],focus)
 }
 const onKeyDown=(e:KeyboardEvent)=>{
  const target=e.target as Element
  if(!target.closest?.('.vc-item'))return
  if(e.key==='ArrowRight'||e.key==='ArrowDown'){e.preventDefault();step(1,true)}
  else if(e.key==='ArrowLeft'||e.key==='ArrowUp'){e.preventDefault();step(-1,true)}
  else if(e.key==='Home'&&keys.length){e.preventDefault();choose(keys[0],true)}
  else if(e.key==='End'&&keys.length){e.preventDefault();choose(keys[keys.length-1],true)}
  else if(e.key==='Escape'&&active){e.preventDefault();choose('')}
 }
 const item:ItemProps=(key,label)=>({
  role:'button',tabIndex:key===tabStop?0:-1,'aria-pressed':key===active,'aria-label':label,'data-vc-i':indexOf.get(key),
  onClick:()=>choose(key),
  onKeyDown:(e:KeyboardEvent)=>{if(e.key==='Enter'||e.key===' '){e.preventDefault();choose(key)}}
 })
 const inspection:Inspection|null=useMemo(()=>{
  if(!active)return null
  const id=active.slice(2)
  if(flow&&active.startsWith('n:')){const n=flow.nodes.find(x=>x.key===id);return n?describeNode(model,flow,n):null}
  if(flow&&active.startsWith('l:')){const l=flow.links.find(x=>x.key===id);return l?describeLink(flow,l,model.remote):null}
  if(timeline){const r=timeline.rows.find(x=>x.key===id);return r?describeRow(r,timeline.rows):null}
  if(files){const t=files.tiles.find(x=>x.key===id);return t?describeTile(t,files.remote):null}
  return null
 },[active,flow,timeline,files,model])

 const notes:ReactNode[]=[]
 if(!sc.all)notes.push(<span key="scope">{'Focused on '+sc.focus.size+(sc.focus.size===1?' thread':' threads')+' with connected context'+(sc.missing.length?' · '+sc.missing.length+' not found':'')}</span>)
 if(flow&&flow.omittedNodes)notes.push(<span key="on">{flow.omittedNodes+' quieter threads not shown'}</span>)
 if(flow&&flow.omittedLinks)notes.push(<span key="ol">{flow.omittedLinks+' links not shown'}</span>)
 if(timeline&&timeline.omitted)notes.push(<span key="to">{timeline.omitted+' earlier or untimed runs not shown'}</span>)
 if(timeline&&timeline.rows.some(r=>r.segments.some(s=>s.kind==='unrecorded')))notes.push(<span key="tu">Hatched bars predate the recent activity log</span>)
 if(files&&files.hidden&&!files.remote)notes.push(<span key="fh"><Lock aria-hidden="true"/>{files.hidden+' private '+(files.hidden===1?'path':'paths')+' hidden'}</span>)
 if(files&&files.capped)notes.push(<span key="fc">Grouped tile size is capped</span>)
 if(model.truncated.tasks)notes.push(<span key="tt">{'Newest '+model.tasks.length+' tasks analysed · '+model.truncated.tasks+' older not shown'}</span>)
 if(model.truncated.runs)notes.push(<span key="tr">{'Latest '+model.runs.length+' runs analysed'}</span>)

 const legend=current==='flow'?<>
  {GROUPS.slice(0,4).map(g=><Chip key={g.id} tone={g.id}>{g.label}</Chip>)}
  <span className="vc-sep" aria-hidden="true"/>
  {(Object.keys(LINK_TYPES) as (keyof typeof LINK_TYPES)[]).filter(t=>!remote||t!=='shared').map(t=>
   <span key={t} className="vc-chip" title={LINK_TYPES[t].legend}><LineSample type={t}/>{LINK_TYPES[t].label}</span>)}
 </>:current==='timeline'?<>
  <Chip tone="build">Work phase</Chip><Chip kind="hatch" tone="coord">Wait</Chip><Chip tone="review">Review</Chip>
  <Chip tone="research">Check</Chip>{remote&&<Chip kind="phase">Phase details on This PC</Chip>}<Chip kind="hatch">Phases not recorded</Chip><Chip kind="dash" tone="review">Handoff</Chip>
 </>:remote?null:<>
  {GROUPS.slice(0,4).map(g=><Chip key={g.id} tone={g.id}>{g.label}</Chip>)}
  <Chip kind="shared">Shared path</Chip><Chip kind="hatch">Counts unknown</Chip>
 </>

 const noActivity=!model.tasks.length&&!model.runs.length
 const notFound=!sc.all&&!sc.focus.size
 let body:ReactNode
 if(noActivity)body=<Empty icon={<Activity aria-hidden="true"/>} title="No activity yet">Agent threads, runs and file changes appear here once work starts on this project.</Empty>
 else if(notFound)body=<Empty icon={<Workflow aria-hidden="true"/>} title="Selected threads are not on this board">They may be archived or removed. Clear the selection to see all threads.</Empty>
 else if(flow)body=flow.nodes.length?<FlowChart flow={flow} size={size} still={still} item={item} active={active}/>:
  <Empty icon={<Workflow aria-hidden="true"/>} title="No threads in this view">There are no active threads or recorded relationships for this selection.</Empty>
 else if(timeline)body=timeline.rows.length?<TimelineChart tl={timeline} size={size} now={now} still={still} item={item} active={active} pid={pid}/>:
  <Empty icon={<Clock3 aria-hidden="true"/>} title="No runs recorded">Runs appear on the timeline when an agent starts work on these threads.</Empty>
 else if(files)body=files.tiles.length?<FilesChart files={files} size={size} item={item} active={active} pid={pid}/>:
  files.remote?<Empty icon={<Monitor aria-hidden="true"/>} title="No anonymized file activity">Studio Remote receives no file names or line counts. Detailed file information is available on This PC.</Empty>:
  <Empty icon={<FileText aria-hidden="true"/>} title="No file changes recorded">Changed files appear when builders report working files or merge their changes.</Empty>

 return <div className={'vc vc-view-'+current+(still?' vc-still':'')} ref={rootRef}>
  {(legend||notes.length>0||remote)&&<div className="vc-meta">
   {legend&&<div className="vc-legend" aria-label="Legend">{legend}</div>}
   {(notes.length>0||remote)&&<div className="vc-notes">
    {remote&&<span className="vc-remote"><Lock aria-hidden="true"/>{current==='files'?
     'Studio Remote shows anonymized activity only. Detailed file information is available on This PC.':
     current==='flow'?'Studio Remote · shared-file links and detailed file information are available on This PC.':'Studio Remote · sanitized phases only.'}</span>}
    {notes}
   </div>}
  </div>}
  <div className="vc-stage" ref={stageRef} onKeyDown={onKeyDown}>{body}</div>
  <footer className="vc-footer" aria-label="Inspection">
   <button type="button" className="icon vc-nav" onClick={()=>step(-1,false)} disabled={!keys.length} aria-label="Previous item"><ChevronLeft/></button>
   <div className="vc-inspect">
    {inspection?<>
     <div className="vc-inspect-head">
      <span className="label vc-kind">{inspection.kind}</span>
      <strong className="truncate" title={inspection.title}>{inspection.title}</strong>
      {inspection.live&&<span className="vc-live-chip"><i className="signal" aria-hidden="true"/>Live</span>}
      <span className="mono vc-pos">{index+1} / {keys.length}</span>
     </div>
     <p className="vc-what">{inspection.what}</p>
     <div className="vc-facts">
      <span title="Who was involved"><Users aria-hidden="true"/><span className="truncate">{inspection.who||'No agent recorded'}</span></span>
      <span title="When"><Clock3 aria-hidden="true"/><span className="truncate"><When info={inspection} now={now}/></span></span>
     </div>
    </>:<p className="vc-hint">{keys.length?HINTS[current]:'Nothing to inspect yet.'}</p>}
   </div>
   <button type="button" className="icon vc-nav" onClick={()=>step(1,false)} disabled={!keys.length} aria-label="Next item"><ChevronRight/></button>
   <span className="vc-sr" aria-live="polite">{inspection?inspection.kind+': '+inspection.title:''}</span>
  </footer>
 </div>
}
