import {memo, useEffect, useId, useLayoutEffect, useRef, useState} from 'react'
import {useAppearanceSettings} from '../features/settings/Appearance'
import {EQUATOR, GOLD, MINT, PLANET, courses, flight, follow, land, meridians, orbitPath, parallels, place, trail} from './planet'
import type {GlobeWorker, Orbit, Satellite} from './planet'

type Paths = readonly [string, string]
/** Something that flies around the planet: its way, where it begins, the length of its trail, and how its way is drawn. */
type Flyer = {id: string; orbit: Orbit; start: number; trail: number; ink: string; path: Paths; line: number; kind: 'moon' | 'worker' | 'light'}
const flyer = (id: string, orbit: Orbit, start: number, rest: Pick<Flyer, 'trail' | 'ink' | 'line' | 'kind'>): Flyer => ({
 id,
 orbit,
 start,
 path: orbitPath(orbit),
 ...rest
})

const lines = parallels()
const ring = orbitPath(EQUATOR)
const moons = [
 flyer('gold', GOLD, -0.75, {trail: 0.5, ink: '#ffd08c', line: 0.75, kind: 'moon'}),
 flyer('mint', MINT, 2.3, {trail: 0.4, ink: '#a8ffe9', line: 0.5, kind: 'moon'})
]
// While the coordinator plans, two lights run along the ring of the planet.
const lights = [0, Math.PI].map((start, i) => flyer('light-' + i, EQUATOR, start, {trail: 1.5, ink: '#ffd18d', line: 0, kind: 'light'}))
const satellite = ({id, slot, ink}: Satellite) => flyer(id, courses[slot % courses.length], flight.start(slot), {trail: 1, ink, line: 0.4, kind: 'worker'})

/** Speed of an object at the distance of 100, in radians per second. Without work everything only drifts. */
const DRIFT = 0.13
const speedFor = (load: number) => (load ? 0.36 + (0.5 * load) / (load + 4) : DRIFT)
/** How long a worker takes from the ground to its way, in seconds. */
const LAUNCH = 1.4
/** The parts of a trail, from the whole of it to its bright beginning. */
const FADE = [
 [1, 0.14],
 [0.6, 0.24],
 [0.27, 0.5]
] as const

type Pose = {time: number; rate: number; height: Map<string, number>}
type Sides = (SVGGElement | null)[]

/** Moves one object. It exists twice, below and above the planet, and only the copy on its side of the planet shows. */
function fly({id, orbit, start, trail: length}: Flyer, sides: Sides, {time, height}: Pose) {
 const angle = start + flight(orbit, time)
 const {x, y, z, size, light} = place(orbit, angle)
 const up = height.get(id) ?? 1
 const risen = up * up * (3 - 2 * up)
 // While it starts or lands it is nearer to the planet, down to the ground.
 const way = (PLANET - 6 + (orbit.r - PLANET + 6) * risen) / orbit.r
 const tails = FADE.map(([share]) => trail(orbit, angle, length * share))
 sides.forEach((layer, side) => {
  if (!layer) return
  const [, tail, body] = layer.children
  layer.setAttribute('opacity', risen.toFixed(3))
  tail.setAttribute('transform', 'scale(' + way.toFixed(4) + ')')
  tails.forEach((d, i) => {
   tail.children[i].setAttribute('d', d[side])
  })
  const here = side === (z > 0 ? 1 : 0)
  body.setAttribute('visibility', here ? 'visible' : 'hidden')
  if (!here) return
  body.setAttribute('transform', 'translate(' + (x * way).toFixed(2) + ' ' + (y * way).toFixed(2) + ') scale(' + size.toFixed(3) + ')')
  body.setAttribute('opacity', light.toFixed(3))
 })
}

function Body({kind, ink, fill}: {kind: Flyer['kind']; ink: string; fill: string}) {
 if (kind === 'light') return <circle r="3" fill="#fff3dc" />
 if (kind === 'moon')
  return (
   <>
    <circle r={ink === moons[0].ink ? 7.5 : 5} fill={ink} />
    <circle r={ink === moons[0].ink ? 7.5 : 5} fill={fill} />
   </>
  )
 return (
  <>
   <circle r="9.5" fill={ink} opacity=".2" />
   <circle r="4.2" fill={ink} stroke="white" strokeWidth="1.3" />
  </>
 )
}

// The coordinator as a small planet. It turns on its axis, two moons go around it, and every live worker is a
// satellite on a way of its own, in the color of its agent. All of them pass in front of the planet and behind it.
// The globe follows the user and system motion setting. A caller can also ask it to hold still. It then shows one
// still picture and starts no animation loop. It also holds its pose while it is off screen and while the tab is
// hidden. No frame is requested in any of those states.
function Orb({planning, workers, reduced = false}: {planning: boolean; workers: readonly GlobeWorker[]; reduced?: boolean}) {
 const {reducedMotion: preferred} = useAppearanceSettings()
 const reducedMotion = preferred || reduced
 const id = useId()
 const globe = useRef<SVGSVGElement>(null)
 const grid = useRef<(SVGPathElement | null)[]>([null, null]),
  ground = useRef<(SVGPathElement | null)[]>([null, null])
 const layers = useRef(new Map<string, Sides>())
 const [crew, setCrew] = useState<readonly Satellite[]>([])
 // Who has finished flies home first, so a satellite outlives its run for a moment.
 const followed = follow(crew, workers)
 const now = reducedMotion && followed.some(s => s.leaving) ? followed.filter(s => !s.leaving) : followed
 if (now !== crew) setCrew(now)
 const flyers = [...moons, ...(planning ? lights : []), ...now.map(satellite)]
 const load = (planning ? 1 : 0) + workers.length
 const calm = !load && !now.length
 // Pose and speed survive pauses, so resuming continues from the same frame.
 const pose = useRef<Pose>({time: 0, rate: DRIFT, height: new Map()})
 const scene = useRef({flyers, crew: now, load})

 function paint() {
  const turn = pose.current.time * 0.55
  meridians(turn).forEach((d, side) => {
   grid.current[side]?.setAttribute('d', d)
  })
  land(turn).forEach((d, side) => {
   ground.current[side]?.setAttribute('d', d)
  })
  for (const f of scene.current.flyers) fly(f, layers.current.get(f.id) ?? [], pose.current)
 }
 const draw = useRef(paint)

 // A new object is in its place before the browser shows it.
 useLayoutEffect(() => {
  const {height} = pose.current
  scene.current = {flyers, crew: now, load}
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
   // Drifting needs fewer frames than work does.
   if (at - previous >= 1000 / (calm ? 12 : 30) - 1) {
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
  // Without the rendered svg there is nothing to watch or turn, so nothing is started.
  const svg = globe.current
  if (!svg) return
  const observer = new IntersectionObserver(([entry]) => {
   visible = entry.isIntersecting
   refresh()
  })
  observer.observe(svg)
  document.addEventListener('visibilitychange', refresh)
  return () => {
   stopped = true
   cancelAnimationFrame(frame)
   observer.disconnect()
   document.removeEventListener('visibilitychange', refresh)
  }
 }, [reducedMotion, calm])

 const side = (n: 0 | 1) => (
  <g>
   <g stroke={planning ? '#ffd18d' : '#78f8dc'} strokeWidth={planning ? 1.8 : 1} opacity={(planning ? 1 : 0.7) * (n ? 1 : 0.45)}>
    <path d={ring[n]} strokeDasharray={planning ? undefined : '1 3'} />
   </g>
   {flyers.map(({id: key, path, ink, line, kind}) => (
    <g
     key={key}
     className={kind === 'worker' ? 'worker-dot' : undefined}
     ref={el => {
      const sides = layers.current.get(key) ?? [null, null]
      sides[n] = el
      if (sides[0] || sides[1]) layers.current.set(key, sides)
      else layers.current.delete(key)
     }}>
     <path d={path[n]} stroke={ink} strokeWidth={n ? 1.1 : 0.8} opacity={line * (n ? 1 : 0.5)} />
     <g stroke={ink} strokeWidth="2.6">
      {FADE.map(([share, opacity]) => (
       <path key={share} opacity={opacity * (n ? 1 : 0.5)} />
      ))}
     </g>
     <g>
      <Body kind={kind} ink={ink} fill={'url(#' + id + 'shade)'} />
     </g>
    </g>
   ))}
  </g>
 )
 return (
  <svg
   ref={globe}
   className="orb"
   viewBox="-150 -150 300 300"
   fill="none"
   aria-hidden="true"
   pointerEvents="none"
   data-workers={workers.length}
   data-planning={planning}>
   <defs>
    <radialGradient id={id + 'body'} cx=".35" cy=".27" r=".79">
     <stop stopColor="#3abfaf" />
     <stop offset=".38" stopColor="#126463" />
     <stop offset=".78" stopColor="#092c36" />
     <stop offset=".95" stopColor="#0d726f" />
     <stop offset="1" stopColor="#6affeb" />
    </radialGradient>
    <radialGradient id={id + 'halo'}>
     <stop stopColor="#07ffdc" stopOpacity=".4" />
     <stop offset=".58" stopColor="#07ffdc" stopOpacity=".18" />
     <stop offset="1" stopColor="#07ffdc" stopOpacity="0" />
    </radialGradient>
    <radialGradient id={id + 'shade'} cx=".32" cy=".28" r=".8">
     <stop stopColor="white" stopOpacity=".75" />
     <stop offset=".35" stopColor="white" stopOpacity="0" />
     <stop offset=".6" stopColor="#06141a" stopOpacity=".15" />
     <stop offset="1" stopColor="#06141a" stopOpacity=".85" />
    </radialGradient>
    <linearGradient id={id + 'thread'} gradientUnits="userSpaceOnUse" x1="-79" x2="71" y1="-63" y2="79">
     <stop stopColor="white" />
     <stop offset=".56" stopColor="#76ffda" />
     <stop offset="1" stopColor="#2b9e9d" />
    </linearGradient>
   </defs>
   <circle r="149" fill={'url(#' + id + 'halo)'} opacity={load ? 1 : 0.8} />
   <circle r="143" stroke="#78f8dc" opacity=".24" strokeWidth=".8" />
   <circle r="137" stroke="#78f8dc" opacity=".4" strokeWidth="2" strokeDasharray=".7 5.25" />
   {side(0)}
   <circle r="79.5" fill={'url(#' + id + 'body)'} stroke="#78f8dc" strokeWidth="1.5" />
   <g transform="rotate(24)">
    <g stroke="#78f8dc" opacity=".22" strokeWidth=".65">
     <path d={lines[0]} />
     <path
      ref={el => {
       grid.current[0] = el
      }}
     />
    </g>
    <g stroke={'url(#' + id + 'thread)'} strokeWidth=".8" opacity=".74">
     <path d={lines[1]} />
     <path
      ref={el => {
       grid.current[1] = el
      }}
     />
    </g>
    <g stroke={'url(#' + id + 'thread)'} strokeWidth="2.6" strokeLinecap="round">
     <path
      opacity=".45"
      ref={el => {
       ground.current[0] = el
      }}
     />
     <path
      ref={el => {
       ground.current[1] = el
      }}
     />
    </g>
   </g>
   {side(1)}
  </svg>
 )
}

/** The list of workers is new with every update of the board. Only a change in it draws the globe again. */
export default memo(
 Orb,
 (a, b) =>
  a.planning === b.planning &&
  a.reduced === b.reduced &&
  a.workers.length === b.workers.length &&
  a.workers.every(({id, ink}, i) => id === b.workers[i].id && ink === b.workers[i].ink)
)
