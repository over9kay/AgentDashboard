// Observation and bucketing for the compact Mission Map activity panel.
// Everything here is pure and works on the owner payload (This PC) or the
// sanitized Studio Remote dashboard. Nothing is estimated: a bucket is either
// a count of observed events or null when the feed cannot cover that time.

export const WINDOW_MS = 60000
export const BUCKETS = 20
export const BUCKET_MS = WINDOW_MS / BUCKETS
// A running task counts as active only if an event arrived this recently.
export const ACTIVE_MS = 15000
// Hard bounds on work per board update, independent of payload size.
export const MAX_EVENTS = 400
export const MAX_RUNS = 400
// Coverage: a feed is the newest events the host still holds, so it vouches
// only for the span from its oldest timed event onward. Its length proves
// nothing. Studio Remote keeps 80 activity events from 300 in-memory events
// of every type, so a short remote feed may already have lost older activity.

// The same lifecycle and work types Studio Remote forwards, so This PC and
// remote clients report the same rate. Bookkeeping such as token usage,
// thread ids and rate limits is not task activity.
const ACTIVITY_TYPES = new Set(['state', 'phase', 'queue', 'task', 'merge', 'file', 'guidance', 'plan', 'message', 'approval', 'resolved', 'error', 'command'])
const MARKER = /^(Started|Succeeded|Failed|Blocked|Stopped|Needs review|Interrupted)(?: · |$)/

export type ActivityState = 'active' | 'quiet' | 'blocked' | 'waiting' | 'failed' | 'completed' | 'unavailable'
export type ActivityTone = 'gold' | 'violet' | 'mint' | 'blue' | 'amber' | 'red' | 'dim'
type Mark = {time: number; status: string}
export type ActivityTrack = {times: number[]; starts: number[]; marks: Mark[]; untimed: number; runs: any[]}
export type ActivityIndex = {
 valid: boolean
 oldest: number
 newest: number
 skew: number
 scanned: number
 tracks: Map<string, ActivityTrack>
}
export type ActivitySummary = {
 state: ActivityState
 tone: ActivityTone
 status: string
 label: string
 phase: string
 buckets: (number | null)[]
 count: number
 peak: number
 rate: string
 partial: boolean
 frozen: boolean
 end: number
 starts: number[]
 attempt: number
 untimed: number
 ticking: boolean
 text: string
}

const key = (value: unknown) => (typeof value === 'string' && value ? value : '')
const stamp = (value: unknown) => (typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : 0)
const EMPTY_TRACK: ActivityTrack = {times: [], starts: [], marks: [], untimed: 0, runs: []}

// Labels are short display strings. Never show anything that looks like a path.
export function scrub(value: unknown, n = 48) {
 if (typeof value !== 'string') return ''
 return value
  .replace(/[\r\n\t]+/g, ' ')
  .replace(/(?:file:\/\/\/|\b[a-z]:[\\/]|\\\\|(?<![\w/:])(?:~|\.\.?)?\/)[^\s"<>]*/gi, '[path]')
  .replace(/(?<![\w./\\-])(?:\.\.?\\|[\w.-]+[\\/])[\w.\\/-]+/g, '[path]')
  .trim()
  .slice(0, n)
}

/** One pass over the bounded event feed and run list, shared by every node. */
export function buildActivityIndex(board: any, at = Date.now()): ActivityIndex {
 const tracks = new Map<string, ActivityTrack>()
 const events = Array.isArray(board?.events) ? board.events : null
 const runs = Array.isArray(board?.runs) ? board.runs : []
 const track = (id: string) => {
  let t = tracks.get(id)
  if (!t) {
   t = {times: [], starts: [], marks: [], untimed: 0, runs: []}
   tracks.set(id, t)
  }
  return t
 }
 const owner = new Map<string, string>()
 // Every host timestamp is at or before the host's current time.
 let host = 0
 for (let i = 0, n = Math.min(runs.length, MAX_RUNS); i < n; i++) {
  const r = runs[i]
  if (!r || typeof r !== 'object') continue
  host = Math.max(host, stamp(r.last), stamp(r.time), stamp(r.finished))
  const task = key(r.task)
  if (!task) continue
  if (key(r.id)) owner.set(r.id, task)
  track(task).runs.push(r)
 }
 let oldest = Infinity,
  newest = -Infinity,
  timed = 0,
  scanned = 0
 const limit = events ? Math.min(events.length, MAX_EVENTS) : 0
 for (let i = 0; i < limit; i++) {
  scanned++
  const e = events[i]
  if (!e || typeof e !== 'object') continue
  const time = stamp(e.time)
  if (time) {
   timed++
   if (time < oldest) oldest = time
   if (time > newest) newest = time
  }
  if (!ACTIVITY_TYPES.has(e.type)) continue
  const task = key(e.task) || owner.get(key(e.run))
  if (!task) continue
  const t = track(task)
  if (!time) {
   t.untimed++
   continue
  }
  t.times.push(time)
  const marker = e.type === 'state' && typeof e.msg === 'string' ? MARKER.exec(e.msg)?.[1] : undefined
  if (marker === 'Started') t.starts.push(time)
  else if (marker) t.marks.push({time, status: marker})
 }
 // The feed is newest first; reversing is linear and sorting is a guard for unordered input.
 for (const t of tracks.values()) {
  t.times.reverse().sort((a, b) => a - b)
  t.starts.reverse().sort((a, b) => a - b)
 }
 if (timed) host = Math.max(host, newest)
 return {
  valid: !!events,
  // With no timed event the feed covers nothing, not everything.
  oldest: timed ? oldest : NaN,
  newest: timed ? newest : NaN,
  // A host timestamp ahead of this clock proves the host runs ahead, so align
  // to it. The payload has no host "now", so a host running behind cannot be
  // told apart from a pause in activity and is deliberately not corrected.
  skew: host ? Math.max(0, host - at) : 0,
  scanned,
  tracks
 }
}

// Board updates replace the event array, so one cached index serves all nodes of an update.
const cache = new WeakMap<object, {events: any; runs: any; index: ActivityIndex}>()
const INVALID = buildActivityIndex(null, 0)
export function activityIndex(board: any, at = Date.now()): ActivityIndex {
 const events = Array.isArray(board?.events) ? board.events : null
 const runs = Array.isArray(board?.runs) ? board.runs : null
 const anchor = events || runs
 if (!anchor) return INVALID
 const hit = cache.get(anchor)
 if (hit && hit.events === events && hit.runs === runs) return hit.index
 const index = buildActivityIndex(board, at)
 cache.set(anchor, {events, runs, index})
 return index
}

/** Quantized clock so every node shares bucket edges and memoization stays effective. */
export const liveClock = (now: number) => Math.ceil(now / BUCKET_MS) * BUCKET_MS

const RUNNING = new Set(['Running', 'Reviewing'])
const WAITING = new Set(['Planned', 'Waiting', 'Retrying', 'Awaiting approval', 'Queued', 'Paused'])
const TERMINAL: Record<string, ActivityState> = {
 Succeeded: 'completed',
 Failed: 'failed',
 Stopped: 'failed',
 Interrupted: 'failed',
 Blocked: 'blocked',
 'Needs review': 'blocked'
}
type Kind = 'running' | ActivityState

export function classify(status: string, live: boolean): Kind {
 if (live || RUNNING.has(status)) return 'running'
 if (TERMINAL[status]) return TERMINAL[status]
 if (!status || WAITING.has(status)) return 'waiting'
 return 'blocked'
}

// Actual end time of the latest terminal outcome, or NaN when it was not observed.
export function terminalTime(task: any, track: ActivityTrack, status: string) {
 if (status === 'Succeeded' && stamp(task?.completedAt)) return task.completedAt
 let best = 0
 for (const r of track.runs) if (r.status === status && r.main !== false) best = Math.max(best, stamp(r.finished))
 if (best) return best
 for (const m of track.marks) if (m.status === status) best = Math.max(best, m.time)
 return best || NaN
}

export function toneOf(state: ActivityState, status: string): ActivityTone {
 if (state === 'active' || state === 'quiet') return status === 'Reviewing' ? 'violet' : 'gold'
 if (state === 'completed') return 'mint'
 if (state === 'failed') return 'red'
 if (state === 'blocked') return status === 'Needs review' ? 'violet' : 'red'
 if (state === 'waiting') return status === 'Planned' ? 'blue' : 'amber'
 return 'dim'
}

// First index whose value is strictly greater than limit.
function after(values: number[], limit: number) {
 let lo = 0,
  hi = values.length
 while (lo < hi) {
  const mid = (lo + hi) >> 1
  if (values[mid] <= limit) lo = mid + 1
  else hi = mid
 }
 return lo
}
const bucketOf = (time: number, start: number) => Math.min(BUCKETS - 1, Math.max(0, Math.ceil((time - start) / BUCKET_MS) - 1))
const plural = (n: number, word: string) => n + ' ' + word + (n === 1 ? '' : 's')

/**
 * Summarize one task over (end - 60 s, end]. Live windows end at the shared
 * bucket edge at or after now, so they hold every event observed so far.
 * Terminal windows end at the observed completion or failure time.
 */
export function summarizeActivity(index: ActivityIndex, task: any, status: string, clock: number): ActivitySummary {
 const id = key(task?.id)
 const track = (id && index.tracks.get(id)) || EMPTY_TRACK
 const s = scrub(status || task?.status, 40)
 let live: any
 for (const r of track.runs) if (r?.live && (!live || (r.main && !live.main))) live = r
 const kind = classify(s, !!live)
 const phase = live ? scrub(live.phase) : ''
 const shownPhase = phase && phase !== s ? phase : ''
 const attempt = stamp(task?.attempts)
 let frozen = false,
  end = NaN,
  missing = false
 if (kind === 'completed' || kind === 'failed' || kind === 'blocked') {
  end = terminalTime(task, track, s)
  frozen = Number.isFinite(end)
  // A finished task with no known end cannot be placed honestly.
  missing = !frozen && kind !== 'blocked'
 }
 if (!frozen) end = liveClock(clock + index.skew)
 const start = end - WINDOW_MS
 // NaN for an empty feed, which makes every window unavailable.
 const covered = index.oldest
 let unavailable = missing || !index.valid || !(covered <= end) || (track.untimed > 0 && !track.times.length)
 const buckets: (number | null)[] = []
 for (let i = 0; i < BUCKETS; i++) buckets.push(unavailable || start + (i + 1) * BUCKET_MS < covered ? null : 0)
 let count = 0,
  last = 0
 let starts: number[] = []
 if (!unavailable) {
  const times = track.times
  for (let j = after(times, start); j < times.length && times[j] <= end; j++) {
   const b = bucketOf(times[j], start)
   buckets[b] = (buckets[b] ?? 0) + 1
   count++
   last = times[j]
  }
  if (track.starts.length > 1 || attempt > 1) {
   for (let j = after(track.starts, start); j < track.starts.length && track.starts[j] <= end; j++) {
    const b = bucketOf(track.starts[j], start)
    if (starts.at(-1) !== b) starts.push(b)
   }
  }
 }
 // Recency is measured to the window end. Live windows end at the shared
 // bucket edge at or after now, so active lasts about 12 to 15 s past the
 // last event and the wording says "about".
 const recent = last > 0 && end - last <= ACTIVE_MS
 // Silence is proven only where the feed reaches back the whole recency span.
 // A busy feed may hold under 15 s, so a running task with nothing in it is
 // unknown, not quiet. Its covered part is necessarily empty, so nothing is lost.
 const unproven = !unavailable && kind === 'running' && !recent && covered > end - ACTIVE_MS
 if (unproven) {
  unavailable = true
  buckets.fill(null)
  count = 0
  starts = []
 }
 const partial = !unavailable && covered > start
 let peak = 0
 for (const v of buckets) if (v !== null && v > peak) peak = v
 const state: ActivityState = unavailable ? 'unavailable' : kind === 'running' ? (recent ? 'active' : 'quiet') : kind
 const label = shownPhase || (s === 'Retrying' ? 'Retry pending' : s === 'Succeeded' ? 'Completed' : s || 'No status')
 const rate = unavailable ? '—' : (partial ? '≥' : '') + count + '/min'
 const summary: ActivitySummary = {
  // Nothing is frozen when the history itself is unavailable.
  state,
  tone: toneOf(state, s),
  status: s,
  label,
  phase: shownPhase,
  buckets,
  count,
  peak,
  rate,
  partial,
  frozen: frozen && !unavailable,
  end,
  starts,
  attempt,
  untimed: track.untimed,
  // Only a live window whose content changes as time passes needs the clock.
  // Unproven silence also ticks: once the unchanged feed spans 15 s it proves quiet.
  ticking: !frozen && (unproven || (!unavailable && (kind === 'running' || count > 0 || partial))),
  text: ''
 }
 summary.text = describe(summary)
 return summary
}

const WORDS: Record<ActivityState, string> = {
 active: 'Active',
 quiet: 'Quiet, no events in about the last 15 seconds',
 blocked: 'Blocked',
 waiting: 'Waiting',
 failed: 'Failed',
 completed: 'Completed',
 unavailable: 'Activity history unavailable'
}
export function describe(a: ActivitySummary) {
 const status = a.status === 'Succeeded' ? 'Completed' : a.status
 const parts = [...new Set([WORDS[a.state], status, a.phase].filter(Boolean))].join('. ')
 let body = ''
 if (a.state !== 'unavailable') {
  const amount = (a.partial ? 'at least ' : '') + plural(a.count, 'event')
  body = a.frozen ? amount + ' in the final 60 seconds before it ended; history frozen at that time' : amount + ' in about the last minute'
  if (a.partial) body += '; earlier events are not available'
 }
 const extra = [a.attempt > 1 ? 'attempt ' + a.attempt : '', a.untimed ? plural(a.untimed, 'event') + ' without a timestamp' : ''].filter(Boolean).join('; ')
 return 'Task activity: ' + [parts, body, extra].filter(Boolean).join('. ') + '.'
}

export type TickerHost = {
 now: () => number
 set: (fn: () => void, ms: number) => unknown
 clear: (id: any) => void
 hidden: () => boolean
 // Registers a visibility-change callback and returns its removal.
 watch?: (fn: () => void) => () => void
}
/**
 * One shared timer for every node. It is armed only while someone listens and
 * the document is visible, fires just after each bucket edge and is never
 * re-armed once the last listener leaves, even from inside a callback.
 * Hiding the document cancels the timer; showing it again redraws at once and
 * re-arms. The visibility watcher also exists only while someone listens.
 * A host without a watcher cannot learn when it is shown again, so it keeps
 * the edge timer while hidden and only skips the work.
 */
export function createTicker(host: TickerHost) {
 const listeners = new Set<() => void>()
 let timer: unknown
 let unwatch: (() => void) | undefined
 const arm = () => {
  timer = host.set(fire, BUCKET_MS - (host.now() % BUCKET_MS) + 25)
 }
 const disarm = () => {
  if (timer !== undefined) {
   const id = timer
   timer = undefined
   host.clear(id)
  }
 }
 // With a watcher, a hidden document holds no timer at all.
 const parked = () => !!unwatch && host.hidden()
 const run = () => {
  for (const fn of [...listeners]) if (listeners.has(fn)) fn()
 }
 function fire() {
  timer = undefined
  if (!host.hidden()) run()
  if (listeners.size && timer === undefined && !parked()) arm()
 }
 function visibility() {
  if (!listeners.size) return
  if (host.hidden()) {
   disarm()
   return
  }
  run()
  if (listeners.size && timer === undefined) arm()
 }
 function stop() {
  disarm()
  if (unwatch) {
   const off = unwatch
   unwatch = undefined
   off()
  }
 }
 return {
  subscribe(fn: () => void) {
   listeners.add(fn)
   if (!unwatch && host.watch) unwatch = host.watch(visibility)
   if (timer === undefined && !parked()) arm()
   return () => {
    listeners.delete(fn)
    if (!listeners.size) stop()
   }
  },
  get listeners() {
   return listeners.size
  },
  get armed() {
   return timer !== undefined
  },
  get watching() {
   return unwatch !== undefined
  }
 }
}
