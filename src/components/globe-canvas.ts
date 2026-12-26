// Draws the coordinator's planet on a canvas. planet.ts says where everything is, and Globe.tsx when to draw.
//
// What never moves is drawn once and then only copied: the glow, the rings, the body of the planet with its circles of
// latitude, and each moon and satellite. A frame draws the rest anew, which is a few hundred short lines. That is what
// lets it run at the full rate of the screen.
import {BOX, EQUATOR, PLANET, flight, land, meridians, orbitPath, parallels, place, trail} from './planet.ts'
import type {Orbit} from './planet.ts'

/** Something that flies around the planet: its way, where it begins, the length of its trail, and how its way is drawn. */
export type Flyer = {id: string; orbit: Orbit; start: number; trail: number; ink: string; line: number; body: 'large' | 'small' | 'worker' | 'light'}
export type Pose = {time: number; rate: number; height: Map<string, number>}
export type Scene = {flyers: readonly Flyer[]; planning: boolean; busy: boolean}

type Canvas = HTMLCanvasElement
type Pen = CanvasRenderingContext2D
type Stop = readonly [number, string]
type Ways = readonly [Path2D, Path2D]

const TAU = 2 * Math.PI
const MINT = '#78f8dc'
const TILT = (24 * TAU) / 360
/** The largest canvas in pixels. It is enough for the closest zoom on a sharp screen. */
export const MAX_PIXELS = 1400
/** The parts of a trail, from the whole of it to its bright beginning. */
const FADE = [
 [1, 0.14],
 [0.6, 0.24],
 [0.27, 0.5]
] as const
/** Half the side of the picture of a moon or satellite, and how much larger it is kept so that it stays sharp in front. */
const REACH = 11,
 SPARE = 1.35

/**
 * How finely the globe is drawn for its size on the screen, against its size on the page. It moves in steps, because
 * each change draws the parts that are kept anew.
 */
export const sharpness = (scale: number) => (Number.isFinite(scale) && scale > 0 ? Math.min(2.5, Math.max(0.25, Math.ceil(scale * 4 - 0.01) / 4)) : 1)
/** The side of the canvas in pixels. */
export const pixels = (width: number, scale: number, ratio: number) => Math.min(MAX_PIXELS, Math.max(0, Math.round(width * scale * ratio)))

/** The least and the most time between two pictures. */
export const FRAME_MS = [9.5, 31] as const
/**
 * How long a picture may stay before the next one is due, for the speed of the globe and its size in pixels. The fastest
 * object covers about 100 units in a second at speed 1, and it should not move by more than about half a pixel at once. At
 * work that takes every picture of a screen with 60 in a second. While everything only drifts, half of them look the same.
 * Above 100 a second it takes every second or third, always at the same distance.
 */
export const frameTime = (rate: number, size: number) => Math.min(FRAME_MS[1], Math.max(FRAME_MS[0], (0.4 * 1000 * 2 * BOX) / (100 * rate * size)))

function gradient(pen: Pen, x: number, y: number, r: number, stops: readonly Stop[]) {
 const fill = pen.createRadialGradient(x, y, 0, x, y, r)
 for (const [at, color] of stops) fill.addColorStop(at, color)
 return fill
}
function disc(pen: Pen, r: number, fill: string | CanvasGradient, alpha = 1) {
 pen.globalAlpha = alpha
 pen.fillStyle = fill
 pen.beginPath()
 pen.arc(0, 0, r, 0, TAU)
 pen.fill()
}
function line(pen: Pen, path: Path2D, ink: string | CanvasGradient, width: number, alpha: number) {
 pen.globalAlpha = alpha
 pen.strokeStyle = ink
 pen.lineWidth = width
 pen.stroke(path)
}
function circle(r: number) {
 const path = new Path2D()
 path.arc(0, 0, r, 0, TAU)
 return path
}
function thread(pen: Pen) {
 const ink = pen.createLinearGradient(-79, -63, 71, 79)
 ink.addColorStop(0, 'white')
 ink.addColorStop(0.56, '#76ffda')
 ink.addColorStop(1, '#2b9e9d')
 return ink
}

/** A part that is kept. The middle of the canvas is the point 0,0, and `half` units reach its edge. */
function keep(size: number, half: number, draw: (pen: Pen) => void): Canvas {
 const canvas = document.createElement('canvas')
 canvas.width = canvas.height = Math.max(1, Math.ceil(size))
 const pen = canvas.getContext('2d')
 if (pen) {
  const scale = canvas.width / (2 * half)
  pen.setTransform(scale, 0, 0, scale, canvas.width / 2, canvas.width / 2)
  draw(pen)
 }
 return canvas
}

function drawRing(pen: Pen, side: 0 | 1, planning: boolean) {
 if (!planning) pen.setLineDash([1, 3])
 line(pen, new Path2D(orbitPath(EQUATOR)[side]), planning ? '#ffd18d' : MINT, planning ? 1.8 : 1, (planning ? 1 : 0.7) * (side ? 1 : 0.45))
 pen.setLineDash([])
}
function drawBack(pen: Pen, {planning, busy}: Scene) {
 const halo = gradient(pen, 0, 0, 149, [
  [0, 'rgba(7,255,220,.4)'],
  [0.58, 'rgba(7,255,220,.18)'],
  [1, 'rgba(7,255,220,0)']
 ])
 disc(pen, 149, halo, busy ? 1 : 0.8)
 line(pen, circle(143), MINT, 0.8, 0.24)
 pen.setLineDash([0.7, 5.25])
 line(pen, circle(137), MINT, 2, 0.4)
 pen.setLineDash([])
 drawRing(pen, 0, planning)
}
function drawPlanet(pen: Pen) {
 // The light comes from the upper left. The numbers are shares of the width of the planet.
 const width = 2 * 79.5
 const body = gradient(pen, -0.15 * width, -0.23 * width, 0.79 * width, [
  [0, '#3abfaf'],
  [0.38, '#126463'],
  [0.78, '#092c36'],
  [0.95, '#0d726f'],
  [1, '#6affeb']
 ])
 disc(pen, 79.5, body)
 line(pen, circle(79.5), MINT, 1.5, 1)
 pen.rotate(TILT)
 const [far, near] = parallels()
 line(pen, new Path2D(far), MINT, 0.65, 0.22)
 line(pen, new Path2D(near), thread(pen), 0.8, 0.74)
}
function drawBody(pen: Pen, {body, ink}: Flyer) {
 if (body === 'light') return disc(pen, 3, '#fff3dc')
 if (body === 'worker') {
  disc(pen, 9.5, ink, 0.2)
  disc(pen, 4.2, ink)
  return line(pen, circle(4.2), 'white', 1.3, 1)
 }
 const r = body === 'large' ? 7.5 : 5
 disc(pen, r, ink)
 const shade = gradient(pen, -0.36 * r, -0.44 * r, 1.6 * r, [
  [0, 'rgba(255,255,255,.75)'],
  [0.35, 'rgba(255,255,255,0)'],
  [0.6, 'rgba(6,20,26,.15)'],
  [1, 'rgba(6,20,26,.85)']
 ])
 disc(pen, r, shade)
}

/** The painter of one canvas. It returns nothing when the browser gives it no canvas to draw on. */
export function globePainter(canvas: Canvas) {
 const pen = canvas.getContext('2d')
 if (!pen) return null
 const thread0 = thread(pen)
 let kept = '',
  back: Canvas | undefined,
  planet: Canvas | undefined,
  front: Canvas | undefined
 const bodies = new Map<string, Canvas>()
 const ways = new Map<Orbit, Ways>()

 /** Everything that stands still, drawn anew only when the size or the state of the coordinator changes. */
 function prepare(size: number, scene: Scene) {
  if (canvas.width !== size || canvas.height !== size) {
   canvas.width = canvas.height = size
   planet = undefined
   bodies.clear()
  }
  planet ??= keep(size, BOX, drawPlanet)
  const key = [size, scene.planning, scene.busy].join()
  if (kept === key) return
  kept = key
  back = keep(size, BOX, p => drawBack(p, scene))
  front = keep(size, BOX, p => drawRing(p, 1, scene.planning))
 }
 function bodyOf(f: Flyer, size: number) {
  const key = f.body + f.ink
  let picture = bodies.get(key)
  if (!picture) {
   // Colors come and go with the agents. A few are kept, never all that ever flew.
   if (bodies.size > 24) bodies.clear()
   picture = keep((size * REACH * SPARE) / BOX, REACH, p => drawBody(p, f))
   bodies.set(key, picture)
  }
  return picture
 }
 function wayOf(orbit: Orbit) {
  let way = ways.get(orbit)
  if (!way) {
   const [far, near] = orbitPath(orbit)
   way = [new Path2D(far), new Path2D(near)]
   ways.set(orbit, way)
  }
  return way
 }

 return function paint(size: number, {time, height}: Pose, scene: Scene) {
  if (size < 1) return
  prepare(size, scene)
  const scale = size / (2 * BOX)
  const copy = (picture: Canvas | undefined) => {
   if (!picture) return
   pen.setTransform(1, 0, 0, 1, 0, 0)
   pen.globalAlpha = 1
   pen.drawImage(picture, 0, 0)
  }
  const flying = scene.flyers.map(f => {
   const angle = f.start + flight(f.orbit, time)
   const up = height.get(f.id) ?? 1
   const risen = up * up * (3 - 2 * up)
   const tails = FADE.map(([share, alpha]) => {
    const pens = [new Path2D(), new Path2D()] as const
    if (risen) trail(f.orbit, angle, f.trail * share, pens)
    return {pens, alpha}
   })
   // While it starts or lands it is nearer to the planet, down to the ground.
   const near = (PLANET - 6 + (f.orbit.r - PLANET + 6) * risen) / f.orbit.r
   return {f, risen, tails, near, spot: place(f.orbit, angle)}
  })
  function drawSide(side: 0 | 1) {
   if (!pen) return
   for (const {f, risen, tails, near, spot} of flying) {
    if (!risen) continue
    pen.setTransform(scale, 0, 0, scale, size / 2, size / 2)
    if (f.line) line(pen, wayOf(f.orbit)[side], f.ink, side ? 1.1 : 0.8, f.line * (side ? 1 : 0.5) * risen)
    pen.scale(near, near)
    for (const {pens, alpha} of tails) line(pen, pens[side], f.ink, 2.6, alpha * (side ? 1 : 0.5) * risen)
    if (side !== (spot.z > 0 ? 1 : 0)) continue
    pen.setTransform(scale, 0, 0, scale, size / 2, size / 2)
    pen.globalAlpha = spot.light * risen
    const reach = REACH * spot.size
    pen.drawImage(bodyOf(f, size), spot.x * near - reach, spot.y * near - reach, 2 * reach, 2 * reach)
   }
  }

  pen.setTransform(1, 0, 0, 1, 0, 0)
  pen.clearRect(0, 0, size, size)
  copy(back)
  drawSide(0)
  copy(planet)
  pen.setTransform(scale, 0, 0, scale, size / 2, size / 2)
  pen.rotate(TILT)
  const turn = time * 0.55
  const circles = [new Path2D(), new Path2D()] as const,
   dots = [new Path2D(), new Path2D()] as const
  meridians(turn, circles)
  land(turn, dots)
  line(pen, circles[0], MINT, 0.65, 0.22)
  line(pen, circles[1], thread0, 0.8, 0.74)
  pen.lineCap = 'round'
  line(pen, dots[0], thread0, 2.6, 0.45)
  line(pen, dots[1], thread0, 2.6, 1)
  pen.lineCap = 'butt'
  copy(front)
  drawSide(1)
 }
}
