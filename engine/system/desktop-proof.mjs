// Single-use 30s tickets for the owner -> localhost browser handshake. Never logs.
import {createHash, randomBytes} from 'node:crypto'

const TTL_MS = 30_000
const MAX_LIVE = 128
const TOKEN_RE = /^[A-Za-z0-9_-]{43}$/ // shape of randomBytes(32) as base64url

// Valid only within [issuedAt, issuedAt + TTL): fails closed if the clock jumps back.
/**
 * @param {number} at
 * @param {number} t
 */
const fresh = (at, t) => at <= t && t < at + TTL_MS
// Map keys are SHA-256 digests, so lookups never compare attacker input to a raw ticket.
/**
 * @param {string} token
 * @param {string} binding
 */
const digest = (token, binding) => createHash('sha256').update(token).update(binding).digest('base64url')

export function createTickets({now = Date.now} = {}) {
 if (typeof now !== 'function') throw new TypeError('now must be a function')
 const live = new Map() // digest -> issuedAt, in issue order (oldest first)

 return Object.freeze({
  issue(binding = '') {
   const t = now()
   for (const [k, at] of live) if (!fresh(at, t)) live.delete(k)
   if (live.size >= MAX_LIVE) live.delete(live.keys().next().value)
   const token = randomBytes(32).toString('base64url')
   live.set(digest(token, binding), t)
   return token
  },
  /**
   * @param {unknown} token
   * @param {unknown} [binding]
   */
  consume(token, binding = '') {
   if (typeof token !== 'string' || !TOKEN_RE.test(token) || typeof binding !== 'string') return false
   const k = digest(token, binding)
   const at = live.get(k)
   return live.delete(k) && fresh(at, now()) // any hit burns the ticket, even if stale
  }
 })
}
