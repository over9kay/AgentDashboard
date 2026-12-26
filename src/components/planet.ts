// The coordinator's globe as a small planet: where everything on it and around it is at a given moment.
// Pure geometry without React or browser APIs. Globe.tsx draws it.
import {taskInk} from '../shared/task-ink.ts'

/** Half the side of the square picture, and the size of the planet in it. */
export const BOX = 150
export const PLANET = 79
const tau = 2 * Math.PI
const rad = (degrees: number) => (degrees * tau) / 360
const fmt = (n: number) => n.toFixed(2)
/** Draws what moves: a Path2D, or the canvas itself. */
export type Pen = Pick<Path2D, 'moveTo' | 'lineTo' | 'ellipse'>
/** One pen for what is behind and one for what is in front. */
export type Pens = readonly [Pen, Pen]

// The planet is seen from a little above its equator.
const PITCH = 0.39,
 sin = Math.sin(PITCH),
 cos = Math.cos(PITCH)

/**
 * A circle in space around the planet, given by how it looks: its size, the lean of its longer axis in
 * degrees, and how open it is (0 is seen from the edge, 1 from above). The lower half is in front.
 */
export type Orbit = {r: number; lean: number; open: number}
export type Spot = {x: number; y: number; z: number; size: number; light: number}

/** The ring over the equator. The axis of the planet leans by 24 degrees. */
export const EQUATOR: Orbit = {r: 93, lean: 24, open: sin}
/** The two moons that are always there. */
export const GOLD: Orbit = {r: 119, lean: -27, open: 0.277}
export const MINT: Orbit = {r: 104, lean: -14, open: 0.36}
/** The ways of the workers. Neighbours lean differently, so a few workers already surround the planet. */
export const courses: readonly Orbit[] = [
 {r: 129, lean: 18, open: 0.3},
 {r: 111, lean: -58, open: 0.34},
 {r: 124, lean: 52, open: 0.24},
 {r: 99, lean: 6, open: 0.42},
 {r: 131, lean: -40, open: 0.44},
 {r: 116, lean: 78, open: 0.36},
 {r: 106, lean: 34, open: 0.5},
 {r: 126, lean: -76, open: 0.2}
]

/** Where an object is. Angle 0 is the nearest point, and it flies from left to right in front of the planet. */
export function place({r, lean, open}: Orbit, angle: number): Spot {
 const a = r * Math.sin(angle),
  b = r * open * Math.cos(angle)
 const turn = rad(lean)
 const z = r * Math.sqrt(1 - open * open) * Math.cos(angle)
 return {
  x: a * Math.cos(turn) - b * Math.sin(turn),
  y: a * Math.sin(turn) + b * Math.cos(turn),
  z,
  size: 1 + (0.32 * z) / BOX,
  light: 0.72 + (0.28 * z) / r
 }
}

/** How far an object gets in the given time. Near the planet it is faster, as Kepler found. */
export function flight({r}: Orbit, time: number): number {
 return time * (100 / r) ** 1.5
}
/** Where the worker of a slot begins. Workers on the same way keep their distance. */
flight.start = (slot: number) => 0.6 + slot * 2.1 + Math.floor(slot / courses.length) * 1.3

/** The far and the near half of an orbit. */
export function orbitPath(orbit: Orbit): [string, string] {
 const left = place(orbit, -Math.PI / 2),
  right = place(orbit, Math.PI / 2)
 const arc = (from: Spot, to: Spot) =>
  'M' + fmt(from.x) + ' ' + fmt(from.y) + 'A' + orbit.r + ' ' + fmt(orbit.r * orbit.open) + ' ' + orbit.lean + ' 0 0 ' + fmt(to.x) + ' ' + fmt(to.y)
 return [arc(right, left), arc(left, right)]
}

/** The way an object has just come, as far as it is behind and in front of the planet. */
export function trail(orbit: Orbit, angle: number, length: number, pens: Pens) {
 const steps = 10
 let last = -1
 for (let i = 0; i <= steps; i++) {
  const {x, y, z} = place(orbit, angle - (length * i) / steps)
  const side = z > 0 ? 1 : 0
  // The line goes on to the point where it changes sides, so no gap shows.
  if (last >= 0 && side !== last) pens[last].lineTo(x, y)
  if (last === side) pens[side].lineTo(x, y)
  else pens[side].moveTo(x, y)
  last = side
 }
}

/** A point on the planet, turned with it. Latitude and longitude in radians. */
function surface(lat: number, lon: number) {
 const y = Math.sin(lat),
  r = Math.cos(lat)
 const z = r * Math.cos(lon)
 return {x: PLANET * r * Math.sin(lon), y: PLANET * (z * sin - y * cos), z: y * sin + z * cos}
}

/** The far and near parts of the circles of latitude. They stay where they are while the planet turns. */
export function parallels(count = 16): [string, string] {
 const paths: [string, string] = ['', '']
 for (let i = 1; i <= count; i++) {
  const lat = (i / (count + 1) - 0.5) * Math.PI
  let last = -1
  for (let step = 0; step <= 120; step++) {
   const {x, y, z} = surface(lat, (step * tau) / 120)
   const side = z > 0 ? 1 : 0
   paths[side] += (last === side ? 'L' : 'M') + fmt(x) + ' ' + fmt(y)
   last = side
  }
 }
 return paths
}

/**
 * The far and near halves of the circles of longitude. Each great circle shows as an ellipse that touches the
 * edge of the planet at two points and is split there.
 */
export function meridians(turn: number, pens: Pens, count = 16) {
 for (let i = 0; i < count; i++) {
  const lon = (i * Math.PI) / count + turn
  // The normal of the circle's plane, as seen on the screen.
  const x = Math.cos(lon),
   y = -Math.sin(lon) * sin,
   z = -Math.sin(lon) * cos
  const angle = Math.atan2(x, -y)
  const a = PLANET * Math.cos(angle),
   b = PLANET * Math.sin(angle)
  const near = z > 0 ? 1 : 0
  // Both halves begin at the same point of the edge and go to the opposite one, each on its own side.
  for (const side of [0, 1]) {
   pens[side].moveTo(a, b)
   pens[side].ellipse(0, 0, PLANET, PLANET * Math.abs(z), angle, 0, Math.PI, side !== near)
  }
 }
}

// Land as patches of points: latitude, longitude and radius in degrees. Made up, no real map.
const patches = [
 [38, 20, 27],
 [12, 38, 20],
 [-14, 30, 15],
 [48, 112, 22],
 [24, 134, 24],
 [2, 158, 12],
 [-34, 118, 17],
 [30, 226, 17],
 [6, 244, 25],
 [-24, 256, 19],
 [-46, 238, 10],
 [58, 300, 15],
 [-8, 318, 9]
].map(([lat, lon, size]) => ({at: surfaceOf(rad(lat), rad(lon)), near: Math.cos(rad(size))}))
function surfaceOf(lat: number, lon: number) {
 return [Math.cos(lat) * Math.sin(lon), Math.sin(lat), Math.cos(lat) * Math.cos(lon)]
}
const ground = (() => {
 const points: {up: number; r: number; lon: number}[] = []
 for (let row = -14; row <= 14; row++) {
  const lat = rad(row * 5.6)
  const count = Math.round(64 * Math.cos(lat))
  for (let i = 0; i < count; i++) {
   const lon = ((i + (row % 2 ? 0.5 : 0)) * tau) / count
   const p = surfaceOf(lat, lon)
   if (patches.some(({at, near}) => at[0] * p[0] + at[1] * p[1] + at[2] * p[2] > near)) points.push({up: Math.sin(lat), r: Math.cos(lat), lon})
  }
 }
 return points
})()

/** The land on the near side as dots: with the first pen those near the edge of the planet, with the second the bright ones. */
export function land(turn: number, pens: Pens) {
 for (const {up, r, lon} of ground) {
  const front = r * Math.cos(lon + turn)
  const z = up * sin + front * cos
  if (z <= 0.12) continue
  const x = PLANET * r * Math.sin(lon + turn),
   y = PLANET * (front * sin - up * cos)
  const pen = pens[z > 0.45 ? 1 : 0]
  pen.moveTo(x, y)
  pen.lineTo(x, y)
 }
}

export type GlobeWorker = {id: string; ink: string}
/** A worker around the planet. A slot belongs to it from the start to the landing. */
export type Satellite = GlobeWorker & {slot: number; leaving: boolean}

/** Who flies next: workers keep their slots, new ones take the first free slot, and who has finished flies home. */
export function follow(now: readonly Satellite[], workers: readonly GlobeWorker[]): readonly Satellite[] {
 const working = new Map(workers.map(w => [w.id, w]))
 let same = true
 const next = now.map(s => {
  const w = working.get(s.id)
  working.delete(s.id)
  const ink = w?.ink ?? s.ink
  if (s.leaving === !w && s.ink === ink) return s
  same = false
  return {...s, ink, leaving: !w}
 })
 const taken = new Set(next.map(s => s.slot))
 let slot = 0
 for (const {id, ink} of working.values()) {
  while (taken.has(slot)) slot++
  taken.add(slot)
  next.push({id, ink, slot, leaving: false})
  same = false
 }
 return same ? now : next
}

type LiveRun = {id: string; live?: boolean; role?: string; profile?: string}
/** The workers that are running now, each in the color that its agent has on the map. */
export function globeWorkers(runs: readonly LiveRun[]): GlobeWorker[] {
 return runs.filter(r => r.live && r.role !== 'Coordinator').map(r => ({id: r.id, ink: taskInk(r.profile || r.role || '')}))
}
