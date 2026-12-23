// ORBIT 3.3 uptime probes for the Cloudflare Workers runtime (tests run on Node).
// Callers pass a trusted fetcher: a service binding for private Workers, for example
// request=>env.TARGET.fetch(request), or the global fetch for a verified public origin.
// Probes never follow redirects, use caches, store data or return response content.

/**
 * Probe settings as entered; validateProbe checks every field.
 * @typedef {{path?: unknown, expect?: unknown, status?: unknown}} ProbeInput
 */
/** @typedef {{path: string, expect: string, status: number}} ProbeSettings */
/** @typedef {ProbeInput & {private?: unknown, url?: unknown}} ProbeTarget */
/** @typedef {{at: number, ms: number, code: number, ok: boolean, reason: string}} Sample */
/**
 * What a fetcher resolves to. status and redirected stay unknown until checked; without an integer
 * status from 100 to 599 the reply counts as no response.
 * @typedef {{status?: unknown, redirected?: unknown, body?: ReadableStream<Uint8Array> | null} | null | undefined} ProbeReply
 */
/** @typedef {(request: Request) => ProbeReply | PromiseLike<ProbeReply>} Fetcher */
/**
 * Settles like the given promise unless the probe times out first.
 * @typedef {<T>(promise: Promise<T>) => Promise<Awaited<T>>} Deadline
 */

// Maximum number of response bytes scanned for the expected text.
export const SCAN_LIMIT = 64 * 1024
const INTERNAL_ORIGIN = 'https://orbit.internal'
const REDIRECTS = new Set([301, 302, 303, 307, 308])
const PATH = /^\/(?:[\w\-.~!$&'()*+,;=:@\/]|%[\da-f]{2})*$/i
const DOT_SEGMENT = /(?:^|\/)(?:\.|%2e){1,2}(?=\/|$)/i
const UNSAFE_ESCAPE = /%(?:[01][\da-f]|7f|2f|5c)/i

// Returns sanitized settings or throws a message that is safe to show in the dashboard.
/**
 * @param {ProbeInput | null} [settings]
 * @returns {ProbeSettings}
 */
export function validateProbe(settings) {
 const {path, expect, status} = settings ?? {}
 const route = typeof path === 'string' ? path.trim() : ''
 if (route.length > 128 || !PATH.test(route) || route.includes('//') || DOT_SEGMENT.test(route) || UNSAFE_ESCAPE.test(route))
  throw Error('Enter a safe path starting with / without a query or fragment (max 128 characters)')
 const text = expect ?? ''
 if (typeof text !== 'string' || text.length > 100 || /[\p{Cc}\p{Cs}]/u.test(text))
  throw Error('Expected text must be at most 100 characters without control characters')
 if (typeof status !== 'number' || !Number.isInteger(status) || status < 200 || status > 299)
  throw Error('Expected status must be a whole number from 200 to 299')
 return {path: route, expect: text, status}
}

// Incident kind: 5xx is a server error, no HTTP response is transport, anything else is an assertion.
/** @param {Partial<Sample>} [sample] */
export function classify(sample) {
 if (sample?.ok === true) return 'ok'
 const code = sample?.code
 if (typeof code !== 'number' || !Number.isInteger(code) || code < 100 || code > 599) return 'transport'
 return code >= 500 ? 'server' : 'assertion'
}

// Private Workers always use the placeholder origin; public ones need a canonical https origin.
/**
 * @param {ProbeTarget} target
 * @param {string} path
 */
function probeUrl(target, path) {
 let origin = INTERNAL_ORIGIN
 if (target.private !== true) {
  const raw = typeof target.url === 'string' ? target.url.replace(/\/$/, '') : ''
  try {
   origin = new URL(raw).origin
  } catch {
   origin = ''
  }
  if (!raw.startsWith('https://') || origin !== raw) throw Error('No verified https origin for this Worker')
 }
 const url = new URL(origin + path)
 if (url.origin !== origin || url.href !== origin + path) throw Error('Unsafe probe URL')
 return url.href
}

/**
 * @param {string} url
 * @param {AbortSignal} signal
 */
function probeRequest(url, signal) {
 /** @type {RequestInit} */
 const init = {method: 'GET', redirect: 'manual', signal, headers: {'cache-control': 'no-cache', 'user-agent': 'ORBIT-Monitor'}}
 try {
  return new Request(url, {...init, cache: 'no-store'})
 } catch {
  return new Request(url, init)
 } // Older Workers compatibility dates reject the cache option.
}

// Reads at most SCAN_LIMIT bytes, keeping a short tail so a match can span chunks.
/**
 * @param {ReadableStreamDefaultReader<Uint8Array> | undefined} reader
 * @param {string} expect
 * @param {Deadline} within
 */
async function contains(reader, expect, within) {
 const decoder = new TextDecoder()
 let left = SCAN_LIMIT,
  tail = ''
 while (reader && left > 0) {
  const {done, value} = await within(reader.read())
  const chunk = done ? undefined : value.subarray(0, left)
  const text = tail + decoder.decode(chunk, {stream: !done})
  if (text.includes(expect)) return true
  if (!chunk) break
  left -= chunk.byteLength || 1
  tail = text.slice(Math.max(0, text.length - expect.length + 1))
 }
 return false
}

// Rejects before any request on invalid settings, origin, fetcher or timeout. Network outcomes
// resolve to {at,ms,code,ok,reason}; code is 0 when no usable HTTP response arrived.
/**
 * @param {ProbeTarget} target
 * @param {Fetcher} fetcher
 * @param {number} [timeoutMs]
 * @returns {Promise<Sample>}
 */
export async function probe(target, fetcher, timeoutMs = 7000) {
 const {path, expect, status} = validateProbe(target)
 const url = probeUrl(target, path)
 if (typeof fetcher !== 'function') throw TypeError('Probe fetcher must be a function')
 if (!Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 60000) throw RangeError('Probe timeout must be 1 to 60000 ms')
 const controller = new AbortController(),
  request = probeRequest(url, controller.signal)
 let timer, reader
 /** @type {Promise<never>} */
 const expired = new Promise((_, reject) => {
  timer = setTimeout(() => {
   reject(Error('Probe timed out'))
   controller.abort()
  }, timeoutMs)
 })
 expired.catch(() => {})
 /** @type {Deadline} */
 const within = promise => Promise.race([promise, expired])
 const at = Date.now()
 /**
  * @param {number} code
  * @param {boolean} ok
  * @param {string} reason
  */
 const sample = (code, ok, reason) => ({at, ms: Math.max(0, Date.now() - at), code, ok, reason})
 try {
  /** @type {Promise<ProbeReply>} */
  const reply = new Promise(resolve => resolve(fetcher(request)))
  const response = await within(reply).catch(() => undefined)
  const code = response?.status
  if (!response || typeof code !== 'number' || !Number.isInteger(code) || code < 100 || code > 599)
   return sample(0, false, controller.signal.aborted ? `No response within ${timeoutMs} ms.` : 'Could not reach the Worker.')
  reader = response.body?.getReader()
  if (response.redirected) return sample(0, false, 'A redirect was followed, so the response was ignored.')
  if (code !== status) {
   const kind = code >= 500 ? ' server error' : REDIRECTS.has(code) ? ' redirect (not followed)' : ''
   return sample(code, false, `Expected HTTP ${status}, got HTTP ${code}${kind}.`)
  }
  if (!expect) return sample(code, true, `HTTP ${code} as expected.`)
  try {
   if (await contains(reader, expect, within)) return sample(code, true, `HTTP ${code} with the expected text.`)
   return sample(code, false, `HTTP ${code} but the expected text was not found in the first ${SCAN_LIMIT / 1024} KiB.`)
  } catch {
   return sample(
    code,
    false,
    controller.signal.aborted
     ? `HTTP ${code} but the probe timed out after ${timeoutMs} ms while reading the body.`
     : `HTTP ${code} but the body could not be read.`
   )
  }
 } finally {
  clearTimeout(timer)
  reader?.cancel().catch(() => {})
 }
}
