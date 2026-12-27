import {memo, useEffect, useLayoutEffect, useRef, useState} from 'react'
import {useAppearanceSettings} from '../features/settings/Appearance'
import {frameTime, globePainter, pixels, sharpness} from './globe-canvas'
import type {Flyer, Pose, Scene} from './globe-canvas'
import {EQUATOR, GOLD, MINT, courses, flight, follow} from './planet'
import type {GlobeWorker, Satellite} from './planet'

const moons: readonly Flyer[] = [
 {id: 'gold', orbit: GOLD, start: -0.75, trail: 0.5, ink: '#ffd08c', line: 0.75, body: 'large'},
 {id: 'mint', orbit: MINT, start: 2.3, trail: 0.4, ink: '#a8ffe9', line: 0.5, body: 'small'}
]
// While the coordinator plans, two lights run along the ring of the planet.
const lights: readonly Flyer[] = [0, Math.PI].map((start, i) => ({id: 'light-' + i, orbit: EQUATOR, start, trail: 1.5, ink: '#ffd18d', line: 0, body: 'light'}))
const satellite = ({id, slot, ink}: Satellite): Flyer => ({
 id,
 orbit: courses[slot % courses.length],
 start: flight.start(slot),
 trail: 1,
 ink,
 line: 0.4,
 body: 'worker'
})

/** Speed of an object at the distance of 100, in radians per second. Without work everything only drifts. */
const DRIFT = 0.13
const speedFor = (load: number) => (load ? 0.36 + (0.5 * load) / (load + 4) : DRIFT)
/** How long a worker takes from the ground to its way, in seconds. */
const LAUNCH = 1.4
type Props = {
 planning: boolean
 workers: readonly GlobeWorker[]
 reduced?: boolean
 /** Its size on the screen against its size on the page. Only the zoom of the map makes them differ. */
 scale?: number
}

// The coordinator as a small planet. It turns on its axis, two moons go around it, and every live worker is a
// satellite on a way of its own, in the color of its agent. All of them pass in front of the planet and behind it.
// The globe follows the user and system motion setting. A caller can also ask it to hold still. It then shows one
// still picture and starts no animation loop. It also holds its pose while it is off screen and while the tab is
// hidden. No frame is requested in any of those states.
function Orb({planning, workers, reduced = false, scale = 1}: Props) {
 const {reducedMotion: preferred} = useAppearanceSettings()
 const reducedMotion = preferred || reduced
 const globe = useRef<HTMLCanvasElement>(null)
 const [crew, setCrew] = useState<readonly Satellite[]>([])
 // Who has finished flies home first, so a satellite outlives its run for a moment.
 const followed = follow(crew, workers)
 const now = reducedMotion && followed.some(s => s.leaving) ? followed.filter(s => !s.leaving) : followed
 if (now !== crew) setCrew(now)
 const load = (planning ? 1 : 0) + workers.length
 const fine = sharpness(scale)
 // Pose and speed survive pauses, so resuming continues from the same frame.
 const pose = useRef<Pose>({time: 0, rate: DRIFT, height: new Map()})
 const scene = useRef<Scene & {crew: readonly Satellite[]; load: number; fine: number}>({flyers: moons, planning, busy: !!load, crew: now, load, fine})
 const width = useRef(0)
 const painter = useRef<ReturnType<typeof globePainter>>(null)
 const draw = useRef(() => painter.current?.(pixels(width.current, scene.current.fine, window.devicePixelRatio || 1), pose.current, scene.current))

 // A new object is in its place before the browser shows it.
 useLayoutEffect(() => {
  const canvas = globe.current
  if (canvas && !painter.current) {
   painter.current = globePainter(canvas)
   width.current = canvas.clientWidth
  }
  const {height} = pose.current
  scene.current = {flyers: [...moons, ...(planning ? lights : []), ...now.map(satellite)], planning, busy: !!load, crew: now, load, fine}
  for (const s of now) if (reducedMotion || !height.has(s.id)) height.set(s.id, reducedMotion ? 1 : 0)
  for (const key of height.keys()) if (!now.some(s => s.id === key)) height.delete(key)
  draw.current()
 })
 useEffect(() => {
  const state = pose.current
  let visible = false,
   previous = 0,
   frame = 0,
   stopped = false
  function tick(at: number) {
   if (stopped || !globe.current) return
   if (at - previous >= frameTime(state.rate, globe.current.width)) {
    const dt = previous ? Math.min(0.1, (at - previous) / 1000) : 0
    previous = at
    state.rate += (speedFor(scene.current.load) - state.rate) * (1 - Math.exp(-dt * 2))
    state.time += state.rate * dt
    let landed = false
    for (const s of scene.current.crew) {
     const up = Math.max(0, Math.min(1, (state.height.get(s.id) ?? 0) + ((s.leaving ? -1 : 1) * dt) / LAUNCH))
     state.height.set(s.id, up)
     if (s.leaving && !up) landed = true
    }
    draw.current()
    if (landed) setCrew(list => list.filter(s => !s.leaving || state.height.get(s.id)))
   }
   frame = requestAnimationFrame(tick)
  }
  function refresh() {
   cancelAnimationFrame(frame)
   frame = 0
   previous = 0
   if (!stopped && visible && !document.hidden && !reducedMotion) frame = requestAnimationFrame(tick)
  }
  // Without the rendered canvas there is nothing to watch or turn, so nothing is started.
  const canvas = globe.current
  if (!canvas) return
  const observer = new IntersectionObserver(([entry]) => {
   visible = entry.isIntersecting
   refresh()
  })
  observer.observe(canvas)
  // A still globe is drawn again as well when its size or the sharpness of the screen changes.
  const measure = () => {
   width.current = canvas.clientWidth
   draw.current()
  }
  const resized = new ResizeObserver(measure)
  resized.observe(canvas)
  window.addEventListener('resize', measure)
  document.addEventListener('visibilitychange', refresh)
  return () => {
   stopped = true
   cancelAnimationFrame(frame)
   observer.disconnect()
   resized.disconnect()
   window.removeEventListener('resize', measure)
   document.removeEventListener('visibilitychange', refresh)
  }
 }, [reducedMotion])

 return <canvas ref={globe} className="orb" width={300} height={300} aria-hidden="true" data-workers={workers.length} data-planning={planning} />
}

/** The list of workers is new with every update of the board. Only a change in it draws the globe again. */
export default memo(
 Orb,
 (a, b) =>
  a.planning === b.planning &&
  a.reduced === b.reduced &&
  a.scale === b.scale &&
  a.workers.length === b.workers.length &&
  a.workers.every(({id, ink}, i) => id === b.workers[i].id && ink === b.workers[i].ink)
)
