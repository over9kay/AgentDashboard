import type { XYPosition } from '@xyflow/react'

export type Layout = Record<string,XYPosition>
export type Relation = 'depends'|'parent'
export type Link = {source:string,target:string,relation:Relation}
export const hub='coordinator'
export const shortcuts=['chat','create','agents']
export const sizes={
  hub:{width:248,height:300},
  step:{width:258,height:124},
  action:{width:280,height:84},
}

export const descriptive=(t:any)=>t?.kind==='note'||t?.kind==='group'
export const executable=(t:any)=>!t.kind||t.kind==='task'

export function linkProblem({source,target,relation}:Link, lookup:Map<string,any>):string {
  const a=lookup.get(source), b=lookup.get(target)
  if(source===target)return 'A node cannot connect to itself.'
  if(!a||!b)return 'Drag from the coordinator to empty space to add a node.'
  if(relation==='depends'){
    if(descriptive(a)||descriptive(b))return 'Notes and groups use the lower subtask port.'
    if(b.depends?.includes(source))return 'This dependency already exists.'
  }else if(b.parent)return b.parent===source?'This link already exists.':'Disconnect the current parent first.'

  // Parent links and execution order are independent graphs.
  const queue=[source], seen=new Set<string>()
  while(queue.length){
    const id=queue.pop()!
    if(id===target)return relation==='parent'?'This would create a circular hierarchy.':'This would create a circular dependency.'
    if(seen.has(id))continue
    seen.add(id)
    const t=lookup.get(id)
    if(relation==='parent'){if(t?.parent)queue.push(t.parent)}
    else queue.push(...(t?.depends||[]))
  }
  return ''
}

export function descendants(ids:string[],tasks:any[]){
  const children=new Map<string,string[]>()
  for(const t of tasks)if(t.parent){
    if(!children.has(t.parent))children.set(t.parent,[])
    children.get(t.parent).push(t.id)
  }
  const all=new Set(ids)
  for(const id of all)for(const child of children.get(id)||[])all.add(child)
  return all
}

export function offset(p:XYPosition,x:number,y:number){return {x:p.x+x,y:p.y+y}}

// Preserve intentional placements. Fit new cards around existing cards and the larger orb.
const sizeOf=(id:string)=>id===hub?sizes.hub:shortcuts.includes(id)?sizes.action:sizes.step
export function freePosition(at:XYPosition,positions:Layout,moving=''){
  const card=sizeOf(moving)
  const nearby=Object.entries(positions).flatMap(([id,p])=>{
    const box=sizeOf(id)
    if(p.x+box.width+22<=at.x||at.x+card.width+22<=p.x)return []
    return [{min:p.y-card.height-24,max:p.y+box.height+24}]
  }).sort((a,b)=>a.min-b.min)
  let down=at.y,up=at.y
  for(const {min,max} of nearby)if(down>min&&down<max)down=max
  for(const {min,max} of nearby.reverse())if(up>min&&up<max)up=min
  return {x:at.x,y:down-at.y<=at.y-up?down:up}
}

export function placeNodes(nodes:{id:string,position:XYPosition}[],saved:Layout,automatic:Layout):Layout{
  const placed:Layout={}
  for(const node of nodes)if(saved[node.id])placed[node.id]=saved[node.id]
  for(const node of nodes){
    const id=node.id, base=automatic[id]||node.position
    if(!placed[id])placed[id]=Object.keys(saved).length?freePosition(base,placed,id):base
  }
  return placed
}
