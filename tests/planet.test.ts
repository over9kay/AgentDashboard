import test from 'node:test'
import assert from 'node:assert/strict'
import {BOX, GOLD, MINT, PLANET, courses, flight, follow, globeWorkers, land, meridians, orbitPath, place, trail, type Orbit} from '../src/components/planet.ts'

const worker = (id: string, ink = '#fff') => ({id, ink})
const every = [GOLD, MINT, ...courses]
const around = Array.from({length: 360}, (_, i) => (i * Math.PI) / 180)

test('everything that flies stays inside the picture and clear of the planet', () => {
 for (const orbit of every) {
  assert.ok(orbit.r > PLANET + 8, 'above the surface: ' + orbit.r)
  for (const angle of around) {
   const {x, y, size} = place(orbit, angle)
   assert.ok(Math.hypot(x, y) + 9 * size < BOX, 'inside the picture: ' + orbit.r)
  }
 }
})

test('an object is nearer, larger and brighter in front, and passes behind the planet on the other side', () => {
 for (const orbit of every) {
  const near = place(orbit, 0),
   far = place(orbit, Math.PI)
  assert.ok(near.z > 0 && far.z < 0)
  assert.ok(near.size > 1 && far.size < 1)
  assert.ok(near.light > far.light)
  // The whole way round is a true circle in space.
  for (const angle of around) {
   const {x, y, z} = place(orbit, angle)
   assert.ok(Math.abs(Math.hypot(x, y, z) - orbit.r) < 1e-6)
  }
 }
 // Some of the ways lead right behind the planet.
 assert.ok(courses.some(orbit => Math.hypot(place(orbit, Math.PI).x, place(orbit, Math.PI).y) < PLANET))
})

test('what is close to the planet flies faster than what is far away', () => {
 const sorted = [...courses].sort((a, b) => a.r - b.r)
 const speed = (orbit: Orbit) => flight(orbit, 1)
 for (let i = 1; i < sorted.length; i++) assert.ok(speed(sorted[i - 1]) >= speed(sorted[i]))
 // Kepler: the square of the time around grows with the cube of the distance.
 const [a, b] = [sorted[0], sorted.at(-1) ?? sorted[0]]
 assert.ok(Math.abs((speed(a) / speed(b)) ** 2 - (b.r / a.r) ** 3) < 1e-9)
})

test('a worker keeps its place while others come and go', () => {
 const one = follow([], [worker('a'), worker('b'), worker('c')])
 assert.deepEqual(
  one.map(s => [s.id, s.slot, s.leaving]),
  [
   ['a', 0, false],
   ['b', 1, false],
   ['c', 2, false]
  ]
 )
 const two = follow(one, [worker('c'), worker('a')])
 assert.deepEqual(
  two.map(s => [s.id, s.slot, s.leaving]),
  [
   ['a', 0, false],
   ['b', 1, true],
   ['c', 2, false]
  ]
 )
 // The place of a worker who still flies home is not given away.
 const three = follow(two, [worker('a'), worker('c'), worker('d')])
 assert.equal(three.find(s => s.id === 'd')?.slot, 3)
 // Once it is home, the next one gets it.
 const four = follow(
  three.filter(s => !s.leaving),
  [worker('a'), worker('c'), worker('d'), worker('e')]
 )
 assert.equal(four.find(s => s.id === 'e')?.slot, 1)
 // A worker who comes back turns around.
 assert.equal(follow(two, [worker('a'), worker('b'), worker('c')]).find(s => s.id === 'b')?.leaving, false)
})

test('nothing new means the same list, so the picture is not drawn again', () => {
 const now = follow([], [worker('a'), worker('b')])
 assert.equal(follow(now, [worker('b'), worker('a')]), now)
 assert.notEqual(follow(now, [worker('a', '#000'), worker('b')]), now)
})

test('more workers than ways share a way without meeting', () => {
 const many = follow(
  [],
  Array.from({length: courses.length * 3}, (_, i) => worker('w' + i))
 )
 assert.equal(new Set(many.map(s => s.slot)).size, many.length)
 const spots = many.map(({slot}) => (slot % courses.length) + ':' + place(courses[slot % courses.length], flight.start(slot)).x.toFixed(1))
 assert.equal(new Set(spots).size, spots.length)
})

test('the planet turns: lines and land move, and only the near side is bright', () => {
 assert.notDeepEqual(meridians(0), meridians(0.1))
 for (const d of [...meridians(0.3), ...orbitPath(GOLD), ...land(0.3)]) assert.match(d, /^M[-\d. MAL]+$/)
 assert.doesNotMatch([...meridians(1), ...land(1)].join(''), /NaN|Infinity/)
 assert.notDeepEqual(land(0), land(1))
})

test('a trail follows its object and is cut where the planet hides it', () => {
 const [behind, front] = trail(GOLD, 0, 0.6)
 assert.ok(front && !behind)
 const crossing = trail(GOLD, Math.PI / 2 + 0.2, 0.6)
 assert.ok(crossing[0] && crossing[1])
})

test('only live workers fly, each in the color of its agent', () => {
 const flying = globeWorkers([
  {id: '1', live: true, role: 'Coordinator'},
  {id: '2', live: true, role: 'Builder', profile: 'Frontend'},
  {id: '3', live: false, role: 'Builder', profile: 'Developer'},
  {id: '4', live: true, role: 'Reviewer'}
 ])
 assert.deepEqual(
  flying.map(w => w.id),
  ['2', '4']
 )
 assert.notEqual(flying[0].ink, flying[1].ink)
})
