// Pure run time-limit decisions for Nexus 3.8. Side-effect free.
// Without timeouts the verdict is exactly the 3.7 rule in monitor(). With timeouts, waiting stages no longer count against a builder,
// and runs without usable timings fall back to the 3.7 elapsed rule so that no run becomes unbounded.
// Time spent waiting for the owner's answer to a permission request does not count either, up to MAX_WAITED for one attempt.

import {queueMs, readTimings, runtimeMs} from '../../src/shared/delivery.ts'
import type {DeliverySettings} from '../../src/shared/delivery.ts'

// The exact 3.7 strings that control.ts and its tests match.
export const RUNTIME_LIMIT = 'Runtime limit reached'
export const STALL_LIMIT = 'No agent activity within stall limit'
export const QUEUE_LIMIT = 'Integration queue wait limit reached'
export const REVIEW_LIMIT = 'Review time limit reached'

export type LimitReason = typeof RUNTIME_LIMIT | typeof STALL_LIMIT | typeof QUEUE_LIMIT | typeof REVIEW_LIMIT
export type LimitInput = {
 now: number
 startedAt?: number
 lastEventAt?: number
 hasAgent: boolean
 attempt: number
 timings?: unknown
 runtimeMinutes: number
 stallMinutes: number
 reviewChild: boolean
 // Set only while requests may be answered from the website: whether one is open now, and how long this attempt has waited in total.
 waiting?: boolean
 waitedMs?: number
 timeouts?: NonNullable<DeliverySettings['timeouts']>
}

const MINUTE = 60000
const MAX_WAITED = 8 * 60 * MINUTE

/** Milliseconds since at. A missing time gives NaN, which never exceeds a limit, exactly as Number(undefined) did in 3.7. */
function since(now: number, at: number | undefined) {
 return now - Number(at)
}

function stalled(input: LimitInput): boolean {
 return input.hasAgent && !input.waiting && since(input.now, input.lastEventAt) > MINUTE * input.stallMinutes
}

/** The stop reason for a live run, or null to keep it running. */
export function limitDecision(input: LimitInput): LimitReason | null {
 const {now, startedAt, attempt, timeouts} = input
 const waited = Math.min(input.waitedMs ?? 0, MAX_WAITED)
 const elapsed = since(now, startedAt) - waited
 if (!timeouts) {
  if (elapsed > MINUTE * input.runtimeMinutes) return RUNTIME_LIMIT
  return stalled(input) ? STALL_LIMIT : null
 }
 if (input.reviewChild) {
  if (elapsed > MINUTE * timeouts.reviewMinutes) return REVIEW_LIMIT
  return stalled(input) ? STALL_LIMIT : null
 }
 const timings = readTimings(input.timings)
 // Timings without a span for this attempt say nothing about it, so they count as missing.
 if (!timings || !timings.spans.some(span => span.attempt === attempt)) {
  if (elapsed > MINUTE * input.runtimeMinutes) return RUNTIME_LIMIT
  return stalled(input) ? STALL_LIMIT : null
 }
 if (runtimeMs(timings, now, attempt) - waited > MINUTE * input.runtimeMinutes) return RUNTIME_LIMIT
 if (queueMs(timings, now, attempt) > MINUTE * timeouts.queueMinutes) return QUEUE_LIMIT
 return stalled(input) ? STALL_LIMIT : null
}
