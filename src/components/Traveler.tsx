import {EdgeLabelRenderer} from '@xyflow/react'
import {useLayoutEffect, useRef} from 'react'
import type {CSSProperties} from 'react'

/** Points along the line. Between two of them the light moves straight, which nobody can see at this distance. */
const STEPS = 40

/**
 * A light that travels along a line of the map while work goes on there. The browser moves it as a finished picture, so
 * neither the line nor the page is drawn again for it. An animation inside the drawing of the line would do that for every
 * picture on the screen.
 */
export default function Traveler({path, color, seconds, className = 'traveler'}: {path: string; color: string; seconds: number; className?: string}) {
 const light = useRef<HTMLElement>(null)
 useLayoutEffect(() => {
  const el = light.current
  if (!el) return
  const line = document.createElementNS('http://www.w3.org/2000/svg', 'path')
  line.setAttribute('d', path)
  const length = line.getTotalLength()
  const frames = Array.from({length: STEPS + 1}, (_, i) => {
   const {x, y} = line.getPointAtLength((length * i) / STEPS)
   return {transform: 'translate(' + x.toFixed(2) + 'px,' + y.toFixed(2) + 'px)'}
  })
  const animation = el.animate(frames, {duration: seconds * 1000, iterations: Infinity})
  // Counted from the opening of the page, so a light goes on from where it was when its line moves.
  animation.startTime = 0
  return () => animation.cancel()
 }, [path, seconds])
 return (
  <EdgeLabelRenderer>
   <i ref={light} className={'map-light ' + className} style={{'--light': color} as CSSProperties} aria-hidden="true" />
  </EdgeLabelRenderer>
 )
}
