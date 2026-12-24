import assert from 'node:assert/strict'
import test from 'node:test'
import {setImmediate} from 'node:timers/promises'
import {startGate} from '../engine/git/start-gate.ts'

// Enters the gate and reports in order who got through.
function entrant(enter: ReturnType<typeof startGate>, order: string[]) {
 return (name: string, signal?: AbortSignal) =>
  enter(signal).then(settled => {
   order.push(name)
   return settled
  })
}

test('the next start waits until the one before it has settled', async () => {
 const order: string[] = []
 const start = entrant(startGate(60000), order)
 const [first, second, third] = [start('first'), start('second'), start('third')]
 const settled = await first
 await setImmediate()
 assert.deepEqual(order, ['first'])
 settled()
 settled()
 const next = await second
 await setImmediate()
 assert.deepEqual(order, ['first', 'second'])
 next()
 const last = await third
 last()
 assert.deepEqual(order, ['first', 'second', 'third'])
})

test('a start that never settles holds the next one only for the limit', async t => {
 t.mock.timers.enable({apis: ['setTimeout']})
 const order: string[] = []
 const start = entrant(startGate(5000), order)
 await start('silent')
 const next = start('next')
 t.mock.timers.tick(4999)
 await setImmediate()
 assert.deepEqual(order, ['silent'])
 t.mock.timers.tick(1)
 await next
 assert.deepEqual(order, ['silent', 'next'])
})

test('a cancelled start leaves at once and the others keep their order', async () => {
 const order: string[] = []
 const start = entrant(startGate(60000), order)
 const settled = await start('first')
 const control = new AbortController()
 const cancelled = start('cancelled', control.signal)
 const last = start('last')
 control.abort(Error('Stopped'))
 await assert.rejects(cancelled, /Stopped/)
 await setImmediate()
 assert.deepEqual(order, ['first'])
 settled()
 const release = await last
 release()
 assert.deepEqual(order, ['first', 'last'])
 await assert.rejects(start('late', control.signal), /Stopped/)
})
