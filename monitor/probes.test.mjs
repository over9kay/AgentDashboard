import {test} from 'node:test'
import assert from 'node:assert/strict'
import {SCAN_LIMIT, classify, probe, validateProbe} from './probes.mjs'

/** @typedef {import('./probes.mjs').ProbeTarget} ProbeTarget */
/** @typedef {import('./probes.mjs').Sample} Sample */
/**
 * Bytes a test body handed to its reader, and whether the reader cancelled it.
 * @typedef {{pulled: number, cancelled: boolean}} BodyStats
 */
/**
 * probe as plain JavaScript may call it: the runtime checks must reject a fetcher or timeout that the types forbid.
 * @typedef {{probe(target: ProbeTarget, fetcher: unknown, timeoutMs?: unknown): Promise<Sample>}} UncheckedProbe
 */

const ORIGIN = 'https://demo.acct.workers.dev'
const encoder = new TextEncoder()
/** @param {ProbeTarget} [overrides] */
const target = overrides => ({
 worker: 'demo',
 label: 'Demo',
 enabled: true,
 autoRollback: false,
 path: '/health',
 expect: '',
 status: 200,
 private: false,
 url: ORIGIN,
 revision: 3,
 ...overrides
})
/**
 * @param {BodyInit | null} body
 * @param {ResponseInit} [init]
 */
const reply = (body, init) => async () => new Response(body, init)
/** @param {Sample} result */
const brief = result => [result.code, result.ok, result.reason]
/** @type {UncheckedProbe} */
const unchecked = {probe}

// Pull-only body that records the bytes handed to the reader and whether it was cancelled.
/**
 * @param {Array<string | Uint8Array>} chunks
 * @param {BodyStats} [stats]
 * @returns {ReadableStream<Uint8Array>}
 */
function stream(chunks, stats = {pulled: 0, cancelled: false}) {
 const queue = chunks.map(chunk => (typeof chunk === 'string' ? encoder.encode(chunk) : chunk))
 Object.assign(stats, {pulled: 0, cancelled: false})
 return new ReadableStream(
  {
   pull(controller) {
    const chunk = queue.shift()
    if (!chunk) return controller.close()
    stats.pulled += chunk.byteLength
    controller.enqueue(chunk)
   },
   cancel() {
    stats.cancelled = true
   }
  },
  {highWaterMark: 0}
 )
}

test('validateProbe returns only sanitized settings', () => {
 /** @type {ProbeTarget} */
 const input = {path: ' /api/health ', expect: ' ok ', status: 204, url: 'https://evil.example', private: true}
 assert.deepEqual(validateProbe(input), {
  path: '/api/health',
  expect: ' ok ',
  status: 204
 })
 assert.deepEqual(validateProbe({path: '/', expect: null, status: 200}), {path: '/', expect: '', status: 200})
 for (const path of ['/.well-known/health', '/v1/status;format=json', '/caf%C3%A9', '/@evil.example', '/' + 'a'.repeat(127)])
  assert.equal(validateProbe({path, expect: 'x'.repeat(100), status: 299}).path, path)
})

test('validateProbe rejects unsafe paths', () => {
 for (const path of [
  undefined,
  42,
  '',
  'health',
  'https://evil.example/',
  '//evil.example',
  '/\\evil.example',
  '/a//b',
  '/health?x=1',
  '/health#top',
  '/a b',
  '/a\nb',
  '/café',
  '/..',
  '/../admin',
  '/a/./b',
  '/%2e%2E/admin',
  '/.%2e/x',
  '/%2F%2Fevil.example',
  '/a%5cb',
  '/a%00',
  '/a%zz',
  '/a%2',
  '/' + 'a'.repeat(128)
 ])
  assert.throws(() => validateProbe({path, status: 200}), /safe path/, String(path))
})

test('validateProbe rejects invalid expected text and status', () => {
 for (const expect of ['x'.repeat(101), 42, {}, 'a\nb', 'tab\there', '\u0085', '\ud800'])
  assert.throws(() => validateProbe({path: '/', expect, status: 200}), /Expected text/)
 for (const status of [undefined, '200', 199, 300, 404, 200.5, NaN]) assert.throws(() => validateProbe({path: '/', status}), /Expected status/)
 assert.throws(() => validateProbe(null), /safe path/)
})

test('probe sends a no-store GET that does not follow redirects', async () => {
 /** @type {Request | undefined} */
 let seen
 const result = await probe(target({url: ORIGIN + '/'}), async request => {
  seen = request
  return new Response('fine')
 })
 assert.ok(seen instanceof Request)
 assert.equal(seen.url, ORIGIN + '/health')
 assert.equal(seen.method, 'GET')
 assert.equal(seen.redirect, 'manual')
 assert.equal(seen.cache, 'no-store')
 assert.equal(seen.headers.get('cache-control'), 'no-cache')
 assert.deepEqual(Object.keys(result), ['at', 'ms', 'code', 'ok', 'reason'])
 assert.deepEqual(brief(result), [200, true, 'HTTP 200 as expected.'])
 assert.ok(Number.isInteger(result.ms) && result.ms >= 0 && Math.abs(Date.now() - result.at) < 5000)
 assert.equal(classify(result), 'ok')
})

test('probe never changes the target host', async () => {
 /** @param {ProbeTarget} overrides */
 const send = async overrides => {
  /** @type {Request | undefined} */
  let seen
  await probe(target(overrides), async request => {
   seen = request
   return new Response('')
  })
  return seen?.url
 }
 for (const path of ['/@evil.example', '/:443/x', '/%40evil.example', '/a;b=c']) assert.equal(await send({path}), ORIGIN + path)
 for (const url of ['', 'https://evil.example']) assert.equal(await send({private: true, url, path: '/ready'}), 'https://orbit.internal/ready')
})

test('probe refuses unverified origins and invalid inputs before fetching', async () => {
 let calls = 0
 const fetcher = async () => {
  calls++
  return new Response('')
 }
 for (const url of [
  undefined,
  '',
  'http://demo.example',
  'ftp://demo.example',
  'https://user:pw@demo.example',
  'https://demo.example/app',
  'https://demo.example?x=1',
  'https://demo.example#x',
  'https://DEMO.example',
  'https:demo.example',
  'https://demo.example:443'
 ])
  await assert.rejects(probe(target({url}), fetcher), /verified https origin/, String(url))
 for (const path of ['//evil.example', '/\\evil.example', '/%2F%2Fevil.example']) await assert.rejects(probe(target({path}), fetcher), /safe path/)
 await assert.rejects(unchecked.probe(target(), 'fetch'), TypeError)
 for (const timeout of [0, 1.5, 60001, NaN, null, '7000']) await assert.rejects(unchecked.probe(target(), fetcher, timeout), RangeError)
 assert.equal(calls, 0)
})

test('probe reports clear status failures without response metadata', async () => {
 const server = await probe(target(), reply('leak-body', {status: 503, statusText: 'leak-status', headers: {'x-leak': 'leak'}}))
 assert.deepEqual(brief(server), [503, false, 'Expected HTTP 200, got HTTP 503 server error.'])
 let calls = 0
 const moved = await probe(target(), async () => {
  calls++
  return new Response(null, {status: 302, headers: {location: 'https://leak.example/'}})
 })
 assert.equal(calls, 1)
 assert.deepEqual(brief(moved), [302, false, 'Expected HTTP 200, got HTTP 302 redirect (not followed).'])
 const missing = await probe(target({status: 204}), reply('leak', {status: 404}))
 assert.deepEqual(brief(missing), [404, false, 'Expected HTTP 204, got HTTP 404.'])
 for (const result of [server, moved, missing]) assert.doesNotMatch(JSON.stringify(result), /leak/)
 assert.deepEqual([server, moved, missing].map(classify), ['server', 'assertion', 'assertion'])
})

test('probe finds expected text across chunk and UTF-8 boundaries', async () => {
 const bytes = encoder.encode('status: café ready')
 const split = bytes.indexOf(0xc3) + 1
 /** @type {Array<[Array<string | Uint8Array>, string]>} */
 const cases = [
  [['{"status":"re', 'ady"}'], 'ready'],
  [[bytes.subarray(0, split), bytes.subarray(split)], 'café'],
  [['ab', 'cd', 'ef'], 'bcde'],
  [['abc', 'x'], 'x']
 ]
 for (const [chunks, expect] of cases)
  assert.deepEqual(brief(await probe(target({expect}), reply(stream(chunks)))), [200, true, 'HTTP 200 with the expected text.'], expect)
 const notFound = [200, false, 'HTTP 200 but the expected text was not found in the first 64 KiB.']
 const missing = await probe(target({expect: 'ready'}), reply(stream(['leak-body'])))
 assert.deepEqual(brief(missing), notFound)
 assert.doesNotMatch(JSON.stringify(missing), /leak/)
 assert.deepEqual(brief(await probe(target({expect: 'ready'}), reply(null))), notFound)
 assert.equal(classify(missing), 'assertion')
})

test('probe scans at most SCAN_LIMIT bytes and then cancels the body', async () => {
 /** @param {number} length */
 const pad = length => 'a'.repeat(length)
 /** @param {string[]} chunks */
 const found = async chunks => (await probe(target({expect: 'READY'}), reply(stream(chunks)))).ok
 assert.equal(await found([pad(SCAN_LIMIT - 5), 'READY']), true)
 assert.equal(await found([pad(SCAN_LIMIT - 4), 'READY']), false)
 assert.equal(await found([pad(SCAN_LIMIT - 5) + 'READY' + pad(9)]), true)
 assert.equal(await found([pad(SCAN_LIMIT - 4) + 'READY']), false)
 const stats = {pulled: 0, cancelled: false}
 const large = stream([...Array.from({length: 64}, () => pad(4096)), 'READY'], stats)
 assert.equal((await probe(target({expect: 'READY'}), reply(large))).ok, false)
 assert.ok(stats.pulled <= SCAN_LIMIT + 4096, `pulled ${stats.pulled} bytes`)
 assert.equal(stats.cancelled, true)
})

test('probe cancels the body unread when no text is expected', async () => {
 const stats = {pulled: 0, cancelled: false}
 assert.equal((await probe(target(), reply(stream(['unused'], stats)))).ok, true)
 assert.deepEqual(stats, {pulled: 0, cancelled: true})
})

test('probe times out slow responses and slow bodies', async () => {
 /** @type {Request | undefined} */
 let seen
 const slow = await probe(
  target(),
  request => {
   seen = request
   return new Promise(() => {})
  },
  25
 )
 assert.deepEqual(brief(slow), [0, false, 'No response within 25 ms.'])
 assert.ok(slow.ms >= 15)
 assert.equal(seen?.signal.aborted, true)
 assert.equal(classify(slow), 'transport')
 let cancelled = false
 const stalled = new ReadableStream({
  start(controller) {
   controller.enqueue(encoder.encode('loading'))
  },
  cancel() {
   cancelled = true
  }
 })
 const partial = await probe(target({expect: 'ready'}), reply(stalled), 25)
 assert.deepEqual(brief(partial), [200, false, 'HTTP 200 but the probe timed out after 25 ms while reading the body.'])
 assert.equal(cancelled, true)
})

test('probe reports transport failures without error details', async () => {
 for (const fetcher of [
  async () => {
   throw Error('connect ECONNREFUSED 10.0.0.7 leak')
  },
  () => {
   throw Error('leak')
  },
  async () => Response.error(),
  async () => undefined
 ]) {
  const result = await probe(target(), fetcher)
  assert.deepEqual(brief(result), [0, false, 'Could not reach the Worker.'])
  assert.equal(classify(result), 'transport')
 }
})

test('probe ignores a response produced by a followed redirect', async () => {
 const response = new Response('leak', {status: 503})
 Object.defineProperty(response, 'redirected', {value: true})
 const result = await probe(target(), async () => response)
 assert.deepEqual(brief(result), [0, false, 'A redirect was followed, so the response was ignored.'])
 assert.equal(classify(result), 'transport')
})

test('classify maps samples to incident kinds', () => {
 assert.equal(classify({at: 1, ms: 5, code: 200, ok: true}), 'ok')
 for (const code of [500, 503, 599]) assert.equal(classify({code, ok: false}), 'server')
 for (const code of [0, undefined, NaN, -1, 1000]) assert.equal(classify({code, ok: false}), 'transport')
 for (const code of [200, 204, 301, 404, 429]) assert.equal(classify({code, ok: false}), 'assertion')
 assert.equal(classify(undefined), 'transport')
})
