import test, {type TestContext} from 'node:test'
import assert from 'node:assert/strict'
import {PAUSE_MS, TELL_MS, pause, savePace} from '../engine/workspace/save-pace.ts'

// The clock moves only through tick(), and writing takes as long as `cost` says.
function setup(t: TestContext, cost = 10) {
 t.mock.timers.enable({apis: ['setTimeout']})
 const seen = {writes: 0, told: 0, cost}
 let time = 0
 const pace = savePace(
  () => {
   seen.writes++
   time += seen.cost
  },
  () => {
   seen.told++
  },
  () => time
 )
 const tick = (ms: number) => {
  for (let i = 0; i < ms; i += 10) {
   time += 10
   t.mock.timers.tick(10)
  }
 }
 return {pace, seen, tick}
}

test('a change of state is written and told before anything else happens', t => {
 const {pace, seen, tick} = setup(t)
 pace.flush()
 assert.deepEqual([seen.writes, seen.told], [1, 1])
 // It covers what was waiting, so nothing is written twice.
 pace.soon()
 pace.soon(true)
 pace.flush()
 tick(10_000)
 assert.deepEqual([seen.writes, seen.told], [2, 2])
})

test('what workers report reaches the screens quickly and the disk at a calm pace', t => {
 const {pace, seen, tick} = setup(t)
 pace.flush()
 for (let i = 0; i < 100; i++) {
  pace.soon(true)
  tick(100)
 }
 // Ten seconds of a busy worker.
 assert.ok(seen.told > 40, 'told ' + seen.told)
 assert.ok(seen.writes >= 9 && seen.writes <= 11, 'written ' + seen.writes)
})

test('the longer writing takes, the longer the pause, and never longer than five seconds', t => {
 assert.deepEqual([0, 50, 100, 200, 5000].map(pause), [1000, 1000, 2000, 4000, 5000])
 const {pace, seen, tick} = setup(t, 200)
 pace.flush()
 pace.soon(true)
 tick(3900)
 assert.equal(seen.writes, 1)
 tick(200)
 assert.equal(seen.writes, 2)
 assert.equal(PAUSE_MS[1], 5000)
})

test('an ordinary change does not wait for the calm pace', t => {
 const {pace, seen, tick} = setup(t)
 pace.flush()
 pace.soon(true)
 tick(50)
 pace.soon()
 tick(TELL_MS)
 assert.deepEqual([seen.writes, seen.told], [2, 2])
 tick(5000)
 assert.equal(seen.writes, 2)
})

test('the last report is written even when nothing follows it', t => {
 const {pace, seen, tick} = setup(t)
 pace.soon(true)
 tick(PAUSE_MS[0] + 10)
 assert.deepEqual([seen.writes, seen.told], [1, 1])
})
