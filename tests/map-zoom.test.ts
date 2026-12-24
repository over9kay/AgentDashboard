import test from 'node:test'
import assert from 'node:assert/strict'
import {DETAIL_ZOOM, FAR_ZOOM, MAX_ZOOM, MIN_ZOOM, detailFor, hubScale, mapDetail} from '../src/features/mission-map/zoom.ts'

const range = (from: number, to: number, steps = 400) => Array.from({length: steps + 1}, (_, i) => from + ((to - from) * i) / steps)
const broken = [NaN, Infinity, -Infinity, 0, -0.2]

test('the map zooms out to 3% and keeps its closest view', () => {
 assert.equal(MIN_ZOOM, 0.03)
 assert.equal(MAX_ZOOM, 2.25)
 assert.ok(MIN_ZOOM < FAR_ZOOM && FAR_ZOOM < DETAIL_ZOOM && DETAIL_ZOOM < MAX_ZOOM)
})

test('the level of detail falls from full to low to far', () => {
 assert.equal(detailFor(0.6), 'full')
 assert.equal(detailFor(DETAIL_ZOOM), 'full')
 assert.equal(detailFor(0.3), 'low')
 assert.equal(detailFor(FAR_ZOOM), 'low')
 assert.equal(detailFor(0.1), 'far')
 assert.equal(detailFor(MIN_ZOOM), 'far')
 for (const zoom of broken) assert.equal(detailFor(zoom), 'full', String(zoom))
})

test('the globe grows as the map shrinks, up to three times its size', () => {
 assert.equal(hubScale(1), 1)
 assert.equal(hubScale(0.5), 1)
 assert.equal(hubScale(0.125), 2)
 assert.equal(hubScale(0.03), 3)
 assert.equal(hubScale(NaN), 1)
 for (const zoom of broken) assert.equal(hubScale(zoom), 1, String(zoom))
})

test('the globe never jumps and never gets smaller while zooming out', () => {
 const zooms = range(MAX_ZOOM, MIN_ZOOM, 4000)
 for (let i = 1; i < zooms.length; i++) {
  const grown = hubScale(zooms[i]) - hubScale(zooms[i - 1])
  assert.ok(grown >= 0 && grown < 0.05, 'from ' + zooms[i - 1] + ' to ' + zooms[i])
 }
})

test('the scale of lines and titles is 1 in full detail and stays inside the card in low detail', () => {
 for (const zoom of [...broken, ...range(DETAIL_ZOOM, MAX_ZOOM)]) assert.equal(mapDetail(zoom), 1, String(zoom))
 for (const zoom of range(FAR_ZOOM, DETAIL_ZOOM - 0.001)) {
  const scale = mapDetail(zoom)
  assert.ok(scale >= 1.2 && scale <= 2.3, zoom + ': ' + scale)
 }
})

test('far away, lines and titles keep nearly the same size on the screen', () => {
 for (const zoom of range(MIN_ZOOM, FAR_ZOOM - 0.0001)) {
  const onScreen = mapDetail(zoom) * zoom
  assert.ok(onScreen > 0.58 && onScreen < 0.66, zoom + ': ' + onScreen)
 }
})

test('zooming across the whole range changes the scale in few steps, so cards are rarely restyled', () => {
 const steps = new Set(range(MIN_ZOOM, MAX_ZOOM, 20000).map(mapDetail))
 assert.ok(steps.size <= 32, steps.size + ' steps')
})
