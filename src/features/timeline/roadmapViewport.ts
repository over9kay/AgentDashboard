import {useEffect, useLayoutEffect, useRef, useState} from 'react'

type Point = {x: number; y: number}
type Graph = {today: number; width: number; height: number; points: {id: string; x: number; y: number}[]; by: Map<string, Point>}
const clamp = (n: number, min: number, max: number) => Math.max(min, Math.min(max, n))
const middle = (a: Point, b: Point) => ({x: (a.x + b.x) / 2, y: (a.y + b.y) / 2})
const gap = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.y - b.y)

// A half-viewport gutter on each side makes scrollLeft/Top the coordinates
// under the centre of the viewport. Native scrolling and tab focus still work.
export function useRoadmapSize() {
 const track = useRef<HTMLDivElement>(null)
 const [size, resize] = useState({width: 0, height: 0})
 useLayoutEffect(() => {
  const el = track.current
  if (!el) return
  const observer = new ResizeObserver(() => resize({width: el.clientWidth, height: el.clientHeight}))
  observer.observe(el)
  return () => observer.disconnect()
 }, [])
 return {track, size}
}

export function useRoadmapViewport({track, size}: ReturnType<typeof useRoadmapSize>, graph: Graph, resetKey: string) {
 const [scale, renderScale] = useState(1)
 const camera = useRef({scale: 1, x: 0, y: 0, frame: 0})
 const previous = useRef<{key: string; graph: Graph}>(null)
 const fitScale = Math.max(0.01, Math.min(1, (size.width - 36) / graph.width, (size.height - 20) / graph.height))
 const minimum = Math.min(0.25, fitScale)
 const maximum = 3

 function move(scale: number, x: number, y: number) {
  const c = camera.current
  Object.assign(c, {scale, x, y})
  if (!c.frame)
   c.frame = requestAnimationFrame(() => {
    c.frame = 0
    const el = track.current
    if (!el) return
    if (c.scale === scaleOnScreen.current) el.scrollTo(c.x, c.y)
    else renderScale(c.scale)
   })
 }
 const scaleOnScreen = useRef(1)
 useLayoutEffect(() => {
  scaleOnScreen.current = scale
  const c = camera.current
  if (scale === c.scale) track.current?.scrollTo(c.x, c.y)
 }, [track, scale])
 function today(k = camera.current.scale) {
  const width = graph.width * k
  move(
   k,
   width <= size.width ? width / 2 : clamp(graph.today * k - size.width * 0.18, size.width / 2, width - size.width / 2),
   Math.min(graph.height * k, size.height) / 2
  )
 }
 function fit() {
  move(fitScale, (graph.width * fitScale) / 2, (graph.height * fitScale) / 2)
 }
 function zoom(factor: number, from: Point = {x: 0, y: 0}, to = from) {
  const el = track.current,
   c = camera.current
  if (!el) return
  const pending = c.frame || c.scale !== scaleOnScreen.current
  const x = pending ? c.x : el.scrollLeft,
   y = pending ? c.y : el.scrollTop
  const k = clamp(c.scale * factor, minimum, maximum)
  move(k, ((x + from.x) * k) / c.scale - to.x, ((y + from.y) * k) / c.scale - to.y)
 }
 // Effects call the newest camera moves, so a render alone never re-runs them.
 const latest = useRef({move, today, zoom})
 useLayoutEffect(() => {
  latest.current = {move, today, zoom}
 })

 useLayoutEffect(
  () => () => {
   cancelAnimationFrame(camera.current.frame)
   camera.current.frame = 0
   previous.current = null
  },
  []
 )
 useLayoutEffect(() => {
  const el = track.current,
   old = previous.current
  if (!el || !size.width || !size.height) return
  const {move, today} = latest.current
  previous.current = {key: resetKey, graph}
  if (!old || old.key !== resetKey) {
   today()
   return
  }
  // Keep the nearest visible revision in place when older commits are
  // prepended, filters reload, or a fresh event arrives during exploration.
  if (old.graph !== graph) {
   const k = camera.current.scale
   let anchor: Point | undefined,
    revised: Point | undefined,
    distance = Infinity
   for (const p of old.graph.points) {
    const changed = graph.by.get(p.id)
    if (!changed) continue
    const d = Math.abs(p.x * k - el.scrollLeft)
    if (d < distance) {
     anchor = p
     revised = changed
     distance = d
    }
   }
   if (anchor && revised && (revised.x !== anchor.x || revised.y !== anchor.y)) {
    move(k, el.scrollLeft + (revised.x - anchor.x) * k, el.scrollTop + (revised.y - anchor.y) * k)
   } else if (!anchor && graph.points.length) today()
  }
 }, [track, size, graph, resetKey])

 useEffect(() => {
  const current = track.current
  if (!current) return
  // Handlers are hoisted, so they read the element through a binding typed after the check.
  const el: HTMLDivElement = current
  const pointers = new Map<number, Point>()
  let dragged = false,
   start: Point
  function local(e: MouseEvent) {
   const rect = el.getBoundingClientRect()
   return {x: e.clientX - rect.left - el.clientLeft - el.clientWidth / 2, y: e.clientY - rect.top - el.clientTop - el.clientHeight / 2}
  }
  function wheel(e: WheelEvent) {
   if (e.shiftKey || !e.deltaY || Math.abs(e.deltaX) > Math.abs(e.deltaY)) return
   e.preventDefault()
   const pixels = e.deltaY * (e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? el.clientHeight : 1)
   latest.current.zoom(Math.exp(-clamp(pixels, -250, 250) * (e.ctrlKey ? 0.008 : 0.002)), local(e))
  }
  function begin(e: PointerEvent) {
   if (e.button !== 0 || pointers.size >= 2) return
   const p = local(e)
   if (Math.abs(p.x) > el.clientWidth / 2 || Math.abs(p.y) > el.clientHeight / 2) return
   if (!pointers.size) {
    dragged = false
    start = p
   }
   pointers.set(e.pointerId, p)
   // Capture on the actual target to preserve normal click/tap activation.
   const target = e.target as Element
   target.setPointerCapture(e.pointerId)
   if (pointers.size === 2) dragged = true
  }
  function drag(e: PointerEvent) {
   const a = pointers.get(e.pointerId)
   if (!a) return
   const b = local(e)
   if (!dragged && gap(start, b) < 4) return
   dragged = true
   el.classList.add('panning')
   pointers.set(e.pointerId, b)
   if (pointers.size === 1) {
    latest.current.zoom(1, a, b)
    return
   }
   const other = [...pointers.values()].find(p => p !== b)!
   latest.current.zoom(Math.max(8, gap(other, b)) / Math.max(8, gap(other, a)), middle(a, other), middle(b, other))
  }
  function release(e: PointerEvent) {
   pointers.delete(e.pointerId)
   if (!pointers.size) el.classList.remove('panning')
  }
  function click(e: MouseEvent) {
   if (dragged && e.detail) {
    e.stopPropagation()
    e.preventDefault()
   }
  }
  el.addEventListener('wheel', wheel, {passive: false})
  el.addEventListener('pointerdown', begin)
  el.addEventListener('pointermove', drag)
  el.addEventListener('lostpointercapture', release)
  el.addEventListener('pointerup', release)
  el.addEventListener('pointercancel', release)
  el.addEventListener('click', click, true)
  return () => {
   el.removeEventListener('wheel', wheel)
   el.removeEventListener('pointerdown', begin)
   el.removeEventListener('pointermove', drag)
   el.removeEventListener('lostpointercapture', release)
   el.removeEventListener('pointerup', release)
   el.removeEventListener('pointercancel', release)
   el.removeEventListener('click', click, true)
   el.classList.remove('panning')
  }
 }, [track])
 return {scale, minimum, maximum, zoom, fit, today: () => today(), reset: () => today(1)}
}
