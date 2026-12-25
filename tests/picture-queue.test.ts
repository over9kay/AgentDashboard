import test from 'node:test'
import assert from 'node:assert/strict'
import {pictureQueue, type Loaded, type Sent} from '../src/features/review/picture-queue.ts'

// Every request waits until the test answers it, in the order the requests were made.
function pc(limit?: number) {
 const queue = pictureQueue(limit)
 const asked: {key: string; answer: (sent: Sent) => void}[] = []
 const shown: Record<string, Loaded[]> = {}
 const want = (key: string, first = false) =>
  queue.want({key, load: () => new Promise<Sent>(answer => asked.push({key, answer})), done: loaded => (shown[key] = [...(shown[key] ?? []), loaded])}, first)
 const answer = async (sent: Sent) => {
  asked.at(-1)?.answer(sent)
  await settle()
 }
 return {queue, want, answer, shown, keys: () => asked.map(({key}) => key)}
}
const settle = () => new Promise<void>(done => setImmediate(done))
const picture = (data: string): Sent => ({data})
const address = (data: string) => ({src: 'data:image/jpeg;base64,' + data})

test('pictures come one after another', async () => {
 const {want, answer, shown, keys} = pc()
 for (const key of ['a', 'b', 'c']) want(key)
 await settle()
 assert.deepEqual(keys(), ['a'])
 await answer(picture('AAAA'))
 assert.deepEqual(shown.a, [address('AAAA')])
 assert.deepEqual(keys(), ['a', 'b'])
 await answer(picture('BBBB'))
 await answer(picture('CCCC'))
 assert.deepEqual(keys(), ['a', 'b', 'c'])
 assert.deepEqual(shown.c, [address('CCCC')])
})

test('a picture that was opened comes before those of the list', async () => {
 const {want, answer, keys} = pc()
 want('a')
 want('b')
 want('opened', true)
 for (const data of ['AAAA', 'OOOO', 'BBBB']) await answer(picture(data))
 assert.deepEqual(keys(), ['a', 'opened', 'b'])
})

test('a picture nobody looks at any more is not asked for', async () => {
 const {want, answer, shown, keys} = pc()
 want('a')
 const leave = want('b')
 want('c')
 leave()
 await answer(picture('AAAA'))
 assert.deepEqual(keys(), ['a', 'c'])
 assert.equal(shown.b, undefined)
})

test('no picture travels twice', async () => {
 const {queue, want, answer, shown, keys} = pc()
 // Left while it was on its way. It is kept all the same.
 const leave = want('a')
 await settle()
 leave()
 assert.equal(queue.ready('a'), undefined)
 want('a')
 await answer(picture('AAAA'))
 assert.deepEqual(keys(), ['a'])
 assert.deepEqual(shown.a, [address('AAAA')])
 assert.deepEqual(queue.ready('a'), address('AAAA'))
})

test('a picture that is gone and one that did not arrive are told apart, and the next one still comes', async () => {
 const {queue, want, answer, shown, keys} = pc()
 for (const key of ['gone', 'lost', 'fine']) want(key)
 await answer({data: null})
 await answer(null)
 await answer(picture('FFFF'))
 assert.deepEqual(shown, {gone: ['gone'], lost: ['failed'], fine: [address('FFFF')]})
 assert.equal(queue.ready('lost'), undefined)
 // Only the one that did not arrive is worth another request.
 want('gone')
 want('lost')
 await answer(picture('LLLL'))
 assert.deepEqual(keys(), ['gone', 'lost', 'fine', 'lost'])
 assert.deepEqual(shown.gone, ['gone', 'gone'])
 assert.deepEqual(shown.lost, ['failed', address('LLLL')])
})

test('a refusal and a request that breaks off count as one that did not arrive', async () => {
 const queue = pictureQueue()
 const seen: Loaded[] = []
 const done = (loaded: Loaded) => seen.push(loaded)
 const refusal = {error: 'Your PC is offline or busy.'}
 queue.want({key: 'a', load: () => Promise.resolve(refusal), done})
 queue.want({key: 'b', load: () => Promise.reject(Error('offline')), done})
 await settle()
 assert.deepEqual(seen, ['failed', 'failed'])
})

test('the oldest pictures make room, the newest always stays', async () => {
 const room = 2 * address('AAAA').src.length
 const {queue, want, answer} = pc(room)
 for (const key of ['a', 'b', 'c']) want(key)
 await answer(picture('AAAA'))
 await answer(picture('BBBB'))
 assert.notEqual(queue.ready('a'), undefined)
 await answer(picture('CCCC'))
 assert.equal(queue.ready('a'), undefined)
 assert.notEqual(queue.ready('b'), undefined)
 want('large')
 await answer(picture('L'.repeat(40)))
 assert.deepEqual([queue.ready('b'), queue.ready('c')], [undefined, undefined])
 assert.deepEqual(queue.ready('large'), address('L'.repeat(40)))
})
