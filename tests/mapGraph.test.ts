import test from 'node:test'
import assert from 'node:assert/strict'
import {
 fitPadding,
 freePosition,
 hub,
 layoutInput,
 layoutOrder,
 placeNodes,
 sameRecord,
 share,
 sizes,
 type Layout
} from '../src/features/mission-map/mapGraph.ts'
import {MIN_ZOOM, hubScale} from '../src/features/mission-map/zoom.ts'

const point = (y: number, x = 0) => ({x, y})
const restore = (saved: Layout) =>
 placeNodes(
  Object.entries(saved).map(([id, position]) => ({id, position})),
  saved,
  {}
 )

test('automatic card placement and drops use the rendered activity-strip size', () => {
 assert.equal(sizes.step.height, 154)
 const automatic = {task: point(40, 350)}
 assert.deepEqual(placeNodes([{id: 'task', position: point(1)}], {}, automatic), automatic)
 assert.deepEqual(freePosition(point(120), {task: point(0)}), point(178))
 assert.deepEqual(freePosition(point(205), {[hub]: point(0)}), point(324))
 assert.deepEqual(freePosition(point(-90), {[hub]: point(0)}), point(-178))
 assert.deepEqual(freePosition(point(10, 300), {task: point(0)}), point(10, 300))
})

test('old rows settle in visual order without mutating saved positions or collapsing other lanes', () => {
 const saved = {c: point(254, 9), a: point(0), b: point(124), side: point(130, 320)}
 const copy = structuredClone(saved)
 const placed = restore(saved)
 assert.equal(placed.a.y, 0)
 assert.ok(placed.b.y >= sizes.step.height)
 assert.ok(placed.c.y >= placed.b.y + sizes.step.height)
 assert.equal(placed.c.x, 9)
 assert.deepEqual(placed.side, saved.side)
 assert.deepEqual(saved, copy)
 assert.deepEqual(restore(placed), placed)
})

test('a saved coordinator stays put even when a taller stack reaches it from above', () => {
 const saved = {a: point(0), b: point(128), [hub]: point(280, 20), c: point(590)}
 const placed = restore(saved)
 assert.deepEqual(placed[hub], saved[hub])
 assert.ok(placed.b.y + sizes.step.height <= saved[hub].y)
 assert.ok(placed.a.y + sizes.step.height <= placed.b.y)
 assert.deepEqual(placed.c, saved.c)
 assert.deepEqual(restore(placed), placed)
})

test('existing overlaps, already clear neighbours, hidden cards and shortcut geometry are preserved', () => {
 const saved = {a: point(0), b: point(50), c: point(206), [hub]: point(0, 350), chat: point(100, 300)}
 assert.deepEqual(restore(saved), saved)
 assert.deepEqual(
  placeNodes(
   [
    {id: 'a', position: point(10)},
    {id: 'new', position: point(120)}
   ],
   saved,
   {}
  ),
  {a: point(0), new: point(178)}
 )
})

const arc = (source: string, target: string) => ({source, target})

test('automatic layout input orders each rank under its predecessors, so crossing edges straighten', () => {
 // Board order puts c (after b) above d (after a); their edges would cross.
 const links = [arc(hub, 'a'), arc(hub, 'b'), arc('b', 'c'), arc('a', 'd')]
 assert.deepEqual(layoutOrder([hub, 'a', 'b', 'c', 'd'], links), [hub, 'a', 'b', 'd', 'c'])
 // Independent of link order and repeatable.
 assert.deepEqual(layoutOrder([hub, 'a', 'b', 'c', 'd'], [...links].reverse()), [hub, 'a', 'b', 'd', 'c'])
 assert.deepEqual(layoutOrder([hub, 'a', 'b', 'c', 'd'], links), layoutOrder([hub, 'a', 'b', 'c', 'd'], links))
})

test('layout ranks follow dependency chains and keep siblings together under their parent', () => {
 assert.deepEqual(layoutOrder(['x', 'y', hub], [arc(hub, 'y'), arc('y', 'x')]), [hub, 'y', 'x'])
 const links = [arc(hub, 'p'), arc(hub, 'q'), arc('p', 'p1'), arc('q', 'q1'), arc('p', 'p2')]
 assert.deepEqual(layoutOrder([hub, 'p', 'q', 'p1', 'q1', 'p2'], links), [hub, 'p', 'q', 'p1', 'p2', 'q1'])
})

test('layout input tolerates cycles, duplicates and unknown endpoints', () => {
 assert.deepEqual(layoutOrder(['a', 'b'], [arc('a', 'b'), arc('b', 'a')]), ['a', 'b'])
 assert.deepEqual(layoutOrder(['a', 'a', 'b'], [arc('a', 'zz'), arc('a', 'a')]), ['a', 'b'])
 assert.deepEqual(layoutOrder([], []), [])
})

test('layout edges follow the node order: by source, then target', () => {
 const edges = [
  {id: 'e1', ...arc('b', 'c')},
  {id: 'e2', ...arc(hub, 'b')},
  {id: 'e3', ...arc('a', 'd')},
  {id: 'e4', ...arc(hub, 'a')}
 ]
 const input = layoutInput([hub, 'a', 'b', 'c', 'd'], edges)
 assert.deepEqual(input.ids, [hub, 'a', 'b', 'd', 'c'])
 assert.deepEqual(
  input.edges.map(e => e.id),
  ['e4', 'e2', 'e3', 'e1']
 )
 // The edge objects themselves are passed through untouched.
 assert.equal(input.edges[0], edges[3])
})

test('saved manual positions win over the reordered automatic layout', () => {
 const saved = {a: point(500, 900)}
 const copy = structuredClone(saved)
 const placed = placeNodes(
  [
   {id: 'a', position: point(0)},
   {id: 'b', position: point(0)}
  ],
  saved,
  {a: point(1, 1), b: point(40, 350)}
 )
 assert.equal(placed.a, saved.a)
 assert.deepEqual(placed.b, point(40, 350))
 assert.deepEqual(saved, copy)
})

test('fit padding leaves room for an expanded drawer and keeps the default otherwise', () => {
 assert.deepEqual(fitPadding(), {top: 55, bottom: 55, left: '4%', right: '4%'})
 assert.deepEqual(fitPadding(0, 800), {top: 55, bottom: 55, left: '4%', right: '4%'})
 assert.equal(fitPadding(200, 1000).bottom, 255)
 // Never more than 60% of the map height, and never negative or NaN.
 assert.equal(fitPadding(900, 1000).bottom, 655)
 assert.equal(fitPadding(-5, 500).bottom, 55)
 assert.equal(fitPadding(NaN, 500).bottom, 55)
})

test('a narrow map leaves room for the globe, which grows beyond its place as the map zooms out', () => {
 // The globe is 248 wide at full size. This is the most it grows to one side, on the screen, at any zoom.
 const zooms = Array.from({length: 222}, (_, i) => MIN_ZOOM + i / 100)
 const growth = Math.max(...zooms.map(zoom => (248 * zoom * (hubScale(zoom) - 1)) / 2))
 for (const width of [320, 360, 390, 768, 1440]) {
  const {left, right} = fitPadding(0, 500, width)
  const room = left.endsWith('%') ? (width * parseFloat(left)) / 100 : parseFloat(left)
  assert.ok(room >= growth + 8, width + ' px wide leaves ' + room + ' px for ' + growth)
  assert.equal(left, right)
 }
 assert.equal(fitPadding(0, 500, 1440).left, '4%')
 assert.equal(fitPadding(0, 500, NaN).left, '4%')
})

test('board snapshots share unchanged parts and never mutate their inputs', () => {
 const prev = {
  tasks: [
   {id: 'a', depends: ['b'], status: 'Planned'},
   {id: 'b', depends: [], status: 'Running'}
  ],
  n: 1
 }
 const copy = structuredClone(prev)
 assert.equal(share(prev, structuredClone(prev)), prev)
 const next = structuredClone(prev)
 next.tasks[1].status = 'Succeeded'
 const out = share(prev, next)
 assert.notEqual(out, prev)
 assert.deepEqual(out, next)
 assert.equal(out.tasks[0], prev.tasks[0])
 assert.notEqual(out.tasks[1], prev.tasks[1])
 assert.equal(out.tasks[1].depends, prev.tasks[1].depends)
 // Records match by id, so reordering keeps each task's identity.
 const reordered = share(prev, {...structuredClone(prev), tasks: structuredClone(prev.tasks).reverse()})
 assert.equal(reordered.tasks[0], prev.tasks[1])
 assert.equal(reordered.tasks[1], prev.tasks[0])
 assert.deepEqual(prev, copy)
 assert.equal(share(undefined, next), next)
})

test('record comparison is shallow unless asked to look deeper', () => {
 assert.equal(sameRecord({a: 1, b: [1]}, {a: 1, b: [1]}), false)
 assert.equal(sameRecord({a: 1, b: [1]}, {a: 1, b: [1]}, 2), true)
 assert.equal(sameRecord({a: 1}, {a: 1, b: undefined}), false)
 const fn = () => {}
 assert.equal(sameRecord({fn}, {fn}), true)
 assert.equal(sameRecord({fn}, {fn: () => {}}), false)
})
