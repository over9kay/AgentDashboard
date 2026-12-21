import test from 'node:test'
import assert from 'node:assert/strict'
import {freePosition,hub,placeNodes,sizes,type Layout} from './mapGraph.ts'

const point=(y:number,x=0)=>({x,y})
const restore=(saved:Layout)=>placeNodes(Object.entries(saved).map(([id,position])=>({id,position})),saved,{})

test('automatic card placement and drops use the rendered activity-strip size',()=>{
  assert.equal(sizes.step.height,154)
  const automatic={task:point(40,350)}
  assert.deepEqual(placeNodes([{id:'task',position:point(1)}],{},automatic),automatic)
  assert.deepEqual(freePosition(point(120),{task:point(0)}),point(178))
  assert.deepEqual(freePosition(point(205),{[hub]:point(0)}),point(324))
  assert.deepEqual(freePosition(point(-90),{[hub]:point(0)}),point(-178))
  assert.deepEqual(freePosition(point(10,300),{task:point(0)}),point(10,300))
})

test('old rows settle in visual order without mutating saved positions or collapsing other lanes',()=>{
  const saved={c:point(254,9),a:point(0),b:point(124),side:point(130,320)}
  const copy=structuredClone(saved)
  const placed=restore(saved)
  assert.equal(placed.a.y,0)
  assert.ok(placed.b.y>=sizes.step.height)
  assert.ok(placed.c.y>=placed.b.y+sizes.step.height)
  assert.equal(placed.c.x,9)
  assert.deepEqual(placed.side,saved.side)
  assert.deepEqual(saved,copy)
  assert.deepEqual(restore(placed),placed)
})

test('a saved coordinator stays put even when a taller stack reaches it from above',()=>{
  const saved={a:point(0),b:point(128),[hub]:point(280,20),c:point(590)}
  const placed=restore(saved)
  assert.deepEqual(placed[hub],saved[hub])
  assert.ok(placed.b.y+sizes.step.height<=saved[hub].y)
  assert.ok(placed.a.y+sizes.step.height<=placed.b.y)
  assert.deepEqual(placed.c,saved.c)
  assert.deepEqual(restore(placed),placed)
})

test('existing overlaps, already clear neighbours, hidden cards and shortcut geometry are preserved',()=>{
  const saved={a:point(0),b:point(50),c:point(206),[hub]:point(0,350),chat:point(100,300)}
  assert.deepEqual(restore(saved),saved)
  assert.deepEqual(placeNodes([{id:'a',position:point(10)},{id:'new',position:point(120)}],saved,{}),
    {a:point(0),new:point(178)})
})
