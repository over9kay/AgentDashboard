import {memo, useEffect, useId, useRef} from 'react'
import {useAppearanceSettings} from '../features/settings/Appearance'

const radius = 79,
 tilt = 0.39,
 sin = Math.sin(tilt),
 cos = Math.cos(tilt)
const tau = 2 * Math.PI
const fmt = (n: number) => n.toFixed(2)

// The tilted parallels are static. Only the meridians turn with the globe.
function parallels() {
 const paths = ['', '']
 for (let i = 1; i <= 16; i++) {
  const lat = (i / 17 - 0.5) * Math.PI
  const y = radius * Math.sin(lat),
   r = radius * Math.cos(lat)
  let last = -1
  for (let step = 0; step <= 120; step++) {
   const lon = (step * tau) / 120,
    z = r * Math.sin(lon)
   const side = z * cos + y * sin > 0 ? 1 : 0
   paths[side] += (last === side ? 'L' : 'M') + fmt(r * Math.cos(lon)) + ' ' + fmt(y * cos - z * sin)
   last = side
  }
 }
 return paths
}

// Each great circle projects to an ellipse. Split at the two points on
// the horizon so the near and far arcs can have different line weights.
function meridians(turn: number) {
 const paths = ['', '']
 for (let i = 0; i < 16; i++) {
  const angle = (i * Math.PI) / 16 + turn
  const x = sin * Math.cos(angle),
   y = -Math.sin(angle)
  const rotation = Math.atan2(y, x)
  // Extra precision keeps the antipodal arc endpoints centered as they move.
  const a = radius * Math.cos(rotation),
   b = radius * Math.sin(rotation)
  const depth = cos * Math.cos(angle)
  const arc = 'M' + a.toFixed(5) + ' ' + b.toFixed(5) + 'A' + radius + ' ' + fmt(radius * Math.abs(depth)) + ' ' + fmt((rotation * 360) / tau) + ' 0 '
  const end = ' ' + (-a).toFixed(5) + ' ' + (-b).toFixed(5)
  const front = depth > 0 ? 1 : 0
  paths[front] += arc + '1' + end
  paths[1 - front] += arc + '0' + end
 }
 return paths
}

const lines = parallels(),
 start = meridians(0)

// Worker dots are interchangeable, so each one is identified by its slot on the ring: another
// worker adds the last slot, and the other dots keep their elements and only turn.
const workerSlots = (count: number) => Array.from({length: count}, (_, slot) => ({id: 'slot-' + slot, angle: (slot * 360) / count - 90}))

// The globe follows the user and system motion setting. A caller can also ask
// it to hold still; it then shows the static frame and starts no animation loop.
// It also holds still, keeping its current pose, while nothing is running
// (no planning and no workers), while it is off screen and while the tab is
// hidden. No frame is requested in any of those states.
export default memo(function Orb({planning, workers, reduced = false}: {planning: boolean; workers: number; reduced?: boolean}) {
 const {reducedMotion: preferred} = useAppearanceSettings()
 const reducedMotion = preferred || reduced
 const id = useId()
 const globe = useRef<SVGSVGElement>(null)
 const back = useRef<SVGPathElement>(null),
  front = useRef<SVGPathElement>(null)
 const outer = useRef<SVGGElement>(null),
  inner = useRef<SVGGElement>(null)
 const gold = useRef<SVGCircleElement>(null),
  mint = useRef<SVGCircleElement>(null)
 const activity = (planning ? 1 : 0) + workers
 const idle = activity === 0
 const speed = 0.17 + (1.15 * activity) / (activity + 4)
 const target = useRef(speed)
 // Pose and speed survive pauses, so resuming continues from the same frame.
 const pose = useRef({angle: 0, rate: speed})

 // Ease between speeds without resetting the orbit on live updates.
 useEffect(() => {
  target.current = speed
 }, [speed])
 useEffect(() => {
  const state = pose.current
  let visible = false,
   previous = 0,
   frame = 0,
   stopped = false
  function paint(angle: number) {
   const grid = meridians(angle * 0.4)
   back.current?.setAttribute('d', grid[0])
   front.current?.setAttribute('d', grid[1])
   const degrees = (angle * 360) / tau
   outer.current?.setAttribute('transform', 'rotate(' + fmt(degrees) + ')')
   inner.current?.setAttribute('transform', 'rotate(' + fmt(-degrees * 0.7) + ')')
   const a = 2.7 + angle * 1.1,
    b = 0.6 - angle * 0.8
   gold.current?.setAttribute('cx', fmt(119 * Math.cos(a)))
   gold.current?.setAttribute('cy', fmt(33 * Math.sin(a)))
   mint.current?.setAttribute('cx', fmt(113 * Math.cos(b)))
   mint.current?.setAttribute('cy', fmt(43 * Math.sin(b)))
  }
  function tick(now: number) {
   if (stopped || !globe.current) return
   if (now - previous >= 1000 / 30 - 1) {
    const dt = previous ? Math.min(0.1, (now - previous) / 1000) : 0
    previous = now
    state.rate += (target.current - state.rate) * (1 - Math.exp(-dt * 3))
    state.angle = (state.angle + state.rate * dt) % (tau * 10)
    paint(state.angle)
   }
   frame = requestAnimationFrame(tick)
  }
  function refresh() {
   cancelAnimationFrame(frame)
   frame = 0
   previous = 0
   if (!stopped && visible && !document.hidden && !reducedMotion && !idle) frame = requestAnimationFrame(tick)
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
 }, [reducedMotion, idle])

 return (
  <svg
   ref={globe}
   className="orb"
   viewBox="-150 -150 300 300"
   fill="none"
   aria-hidden="true"
   pointerEvents="none"
   data-workers={workers}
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
    <linearGradient id={id + 'thread'} gradientUnits="userSpaceOnUse" x1="-79" x2="71" y1="-63" y2="79">
     <stop stopColor="white" />
     <stop offset=".56" stopColor="#76ffda" />
     <stop offset="1" stopColor="#2b9e9d" />
    </linearGradient>
    <clipPath id={id + 'pass'}>
     <path clipRule="evenodd" d="M-145 -145H145V145H-145Z M-79.5 0A79.5 79.5 0 0 1 79.5 0Z" />
    </clipPath>
   </defs>
   <circle r="149" fill={'url(#' + id + 'halo)'} opacity={activity ? 1 : 0.8} />
   <g stroke="#78f8dc">
    <circle r="138" opacity=".22" strokeWidth=".8" />
    <circle r="128" opacity=".45" strokeWidth="2" strokeDasharray=".7 5.25" />
    <circle r="105" opacity=".33" strokeWidth=".7" strokeDasharray="1 3" />
    <g ref={outer}>
     <circle r="138" strokeDasharray="34 160 8 450 16 206" opacity=".85" />
     {workerSlots(workers).map(dot => (
      <g key={dot.id} transform={'rotate(' + dot.angle + ')'} className="worker-dot">
       <path d="M136 -23A138 138 0 0 1 138 0" strokeWidth="2.4" strokeLinecap="round" />
       <circle cx="138" r="10" stroke="none" fill="#57fddd" opacity=".22" />
       <circle cx="138" r="4.3" stroke="white" fill="#64ffe8" />
      </g>
     ))}
    </g>
    <g ref={inner} stroke={planning ? '#ffd18d' : '#78f8dc'}>
     <circle r="117" strokeDasharray="128 200 60 345" opacity={planning ? 1 : 0.6} strokeWidth={planning ? 2 : 0.8} />
     <circle cy="117" r={planning ? 4 : 2} fill={planning ? '#ffd18d' : '#85ffe9'} />
    </g>
    <g transform="rotate(-27)">
     <ellipse rx="119" ry="33" stroke="#f8c583" strokeWidth="1.2" opacity=".8" />
     <ellipse rx="113" ry="43" opacity=".6" />
    </g>
    <ellipse rx="100" ry="91" transform="rotate(32)" opacity=".55" strokeWidth=".7" />
    <circle r="79.5" fill={'url(#' + id + 'body)'} strokeWidth="1.5" />
    <g transform="rotate(24)">
     <g opacity=".22" strokeWidth=".65">
      <path d={lines[0]} />
      <path d={start[0]} ref={back} />
     </g>
     <g stroke={'url(#' + id + 'thread)'} strokeWidth=".88">
      <path d={lines[1]} />
      <path d={start[1]} ref={front} />
     </g>
    </g>
    <g transform="rotate(-27)">
     <path d="M-119 0a119 33 0 0 0 238 0" stroke="#ffd28f" strokeWidth="1.6" />
     <path d="M-113 0a113 43 0 0 0 226 0" strokeWidth="1" />
     <g clipPath={'url(#' + id + 'pass)'}>
      <circle ref={gold} cx="-108" cy="14" r="4.5" fill="#ffd08c" stroke="white" />
      <circle ref={mint} cx="93" cy="24" r="3" fill="white" />
     </g>
    </g>
   </g>
  </svg>
 )
})
