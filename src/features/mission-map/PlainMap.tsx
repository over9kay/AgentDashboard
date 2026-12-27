// The parts of the map in lazy mode: the same graph and globe, with cards that only say what a task is and how it stands.
// Nothing here changes the layout or the graph.
import type {CSSProperties} from 'react'
import {Handle, Panel, Position, useReactFlow, useViewportStore, type NodeProps, type Viewport} from '@xyflow/react'
import {Boxes, Flag, GitFork, Minus, Plus, Scan, StickyNote, type LucideIcon} from 'lucide-react'
import Orb from '../../components/Globe'
import {sharpness} from '../../components/globe-canvas'
import {LOOKS} from '../lazy/looks'
import type {Look} from '../lazy/overview'
import type {FitOptions, Item} from './Map'
import {MIN_ZOOM, hubScale} from './zoom'
import './plain-map.css'

/** What the plain map needs besides the board. Its presence makes the map plain. */
export type PlainView = {
 looks: ReadonlyMap<string, Look>
 /** The task whose details are open. */
 open: string
 onOpen: (id: string) => void
 /** Whether there is room for the visualizer windows that the owner placed on the map. */
 windows: boolean
}

const KINDS: Record<string, {icon: LucideIcon; name: string}> = {
 note: {icon: StickyNote, name: 'Note'},
 decision: {icon: GitFork, name: 'Decision'},
 milestone: {icon: Flag, name: 'Milestone'},
 group: {icon: Boxes, name: 'Group'}
}

// The list below the map offers the same tasks to the keyboard, so the cards are left out of the tab order.
export function PlainStep({data: {task, title, look, open, chosen}}: NodeProps<Item>) {
 const {icon: Icon, name} = look ? LOOKS[look] : (KINDS[task.kind] ?? LOOKS.next)
 return (
  <button
   className={'plain-card' + (chosen ? ' chosen' : '')}
   data-look={look ?? 'next'}
   data-kind={task.kind || 'task'}
   tabIndex={-1}
   title={title}
   onClick={open}>
   <Handle type="target" position={Position.Left} isConnectable={false} />
   <span>
    <Icon />
    {name}
   </span>
   <b>{title}</b>
   <Handle type="source" id="depends" position={Position.Right} isConnectable={false} />
   <Handle type="source" id="parent" position={Position.Right} isConnectable={false} />
  </button>
 )
}

export function PlainHub({data: {crew = [], description, reduced, open}}: NodeProps<Item>) {
 const scale = useViewportStore(s => Math.round(hubScale(s.transform[2]) * 100) / 100)
 const fine = useViewportStore(s => sharpness(s.transform[2] * hubScale(s.transform[2])))
 return (
  <div className="map-coordinator" style={{'--map-hub-scale': scale} as CSSProperties}>
   <button className="hub" tabIndex={-1} title="Talk to the coordinator" onClick={open}>
    <Orb planning={description === 'Planning'} workers={crew} reduced={!!reduced} scale={fine} />
    <b>Coordinator</b>
   </button>
   <Handle type="source" position={Position.Right} style={{top: 124}} isConnectable={false} />
  </div>
 )
}

type Box = {id: string; x: number; y: number; width: number; height: number; look?: Look}
const around = (boxes: readonly Box[]) => ({
 width: Math.max(...boxes.map(b => b.x + b.width)) - Math.min(...boxes.map(b => b.x)),
 height: Math.max(...boxes.map(b => b.y + b.height)) - Math.min(...boxes.map(b => b.y))
})
// The bar of lazy mode lies over the top of the map on a wide screen.
const PAD = {wide: {top: 84, bottom: 34, left: 34, right: 34}, narrow: {top: 14, bottom: 14, left: 16, right: 16}}
/** A card is still easy to read at this zoom. */
const READABLE = 0.4
/**
 * Shows everything. On a wide screen, a map too large to read that way shows the work that is not finished instead, or
 * what is going on right now. The globe is in the picture if there is room for it.
 */
export function fitPlain(panel: HTMLElement | null, boxes: readonly Box[], hub: string): FitOptions {
 const wide = (panel?.clientWidth ?? 0) >= 600
 const padding = wide ? PAD.wide : PAD.narrow
 const options = {padding, maxZoom: 1, minZoom: MIN_ZOOM}
 if (!panel || !wide || !boxes.length) return options
 const readable = (some: readonly Box[]) => {
  const {width, height} = around(some)
  return Math.min((panel.clientWidth - padding.left - padding.right) / width, (panel.clientHeight - padding.top - padding.bottom) / height) >= READABLE
 }
 if (readable(boxes)) return options
 const globe = boxes.filter(b => b.id === hub)
 for (const looks of [
  ['owner', 'work', 'next', 'rest'],
  ['owner', 'work']
 ]) {
  const some = boxes.filter(b => b.look && looks.includes(b.look))
  const shown = some.length ? [[...globe, ...some], some].find(readable) : undefined
  if (shown) return {...options, nodes: shown.map(({id}) => ({id}))}
 }
 return options
}

export function PlainControls({moved}: {moved: (viewport: Viewport) => void}) {
 const {zoomIn, zoomOut, fitView, getViewport} = useReactFlow()
 const keep = async (change: Promise<unknown>) => {
  await change
  moved(getViewport())
 }
 return (
  <Panel position="bottom-right" className="plain-tools">
   <button aria-label="Zoom out" title="Zoom out" onClick={() => keep(zoomOut())}>
    <Minus />
   </button>
   <button aria-label="Zoom in" title="Zoom in" onClick={() => keep(zoomIn())}>
    <Plus />
   </button>
   <button aria-label="Show everything" title="Show everything" onClick={() => keep(fitView({padding: PAD.wide, maxZoom: 1, minZoom: MIN_ZOOM}))}>
    <Scan />
   </button>
  </Panel>
 )
}
