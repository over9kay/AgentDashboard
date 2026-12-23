import test from 'node:test'
import assert from 'node:assert/strict'
import {
 ACTIVE_MS,
 BUCKETS,
 BUCKET_MS,
 MAX_EVENTS,
 WINDOW_MS,
 activityIndex,
 buildActivityIndex,
 createTicker,
 liveClock,
 scrub,
 summarizeActivity
} from '../src/features/mission-map/node-activity.ts'

// A fixed instant aligned to a bucket edge. No test reads the real clock.
const T = 1_800_000_000_000
const newestFirst = (events: any[]) => [...events].sort((a, b) => (b?.time || 0) - (a?.time || 0))
// A timed bookkeeping event two hours back proves the feed reaches that far.
const ANCHOR = {time: T - 7_200_000, type: 'usage', msg: 'tokens'}
// board() is a feed with proven coverage; feed() is exactly what was sent, nothing assumed.
const board = (events: any[], runs: any[] = []) => ({events: newestFirst([...events, ANCHOR]), runs})
const feed = (events: any[], runs: any[] = []) => ({events: newestFirst(events), runs})
const at = (b: any, task: any, status = task.status, clock = T) => summarizeActivity(buildActivityIndex(b, T), task, status, clock)
const phase = (time: number, extra: any = {}) => ({time, type: 'phase', msg: 'Implementing', ...extra})

test('clock is quantized to shared bucket edges', () => {
 assert.equal(WINDOW_MS, 60000)
 assert.equal(BUCKETS * BUCKET_MS, WINDOW_MS)
 assert.equal(liveClock(T), T)
 assert.equal(liveClock(T + 1), T + BUCKET_MS)
 assert.equal(liveClock(T + BUCKET_MS - 1), T + BUCKET_MS)
})

test('events are associated by task id or by the run that belongs to the task', () => {
 const b = board(
  [
   phase(T - 1000, {run: 'r1'}),
   phase(T - 2000, {task: 'a'}),
   phase(T - 3000, {run: 'r2'}),
   phase(T - 4000),
   phase(T - 5000, {run: 'ghost'}),
   {time: T - 6000, type: 'usage', run: 'r1', msg: 'tokens'},
   {time: T - 7000, type: 'thread', run: 'r1', msg: 'id'}
  ],
  [
   {id: 'r1', task: 'a', live: true, main: true, phase: 'Implementing'},
   {id: 'r2', task: 'b', status: 'Succeeded'}
  ]
 )
 const index = buildActivityIndex(b, T)
 assert.deepEqual(index.tracks.get('a')?.times, [T - 2000, T - 1000])
 assert.deepEqual(index.tracks.get('b')?.times, [T - 3000])
 assert.equal(index.tracks.has('ghost'), false)
 const a = summarizeActivity(index, {id: 'a', status: 'Running'}, 'Running', T)
 assert.equal(a.count, 2)
 assert.equal(a.state, 'active')
 assert.equal(a.label, 'Implementing')
 assert.equal(a.rate, '2/min')
 assert.equal(summarizeActivity(index, {id: 'c', status: 'Planned'}, 'Planned', T).count, 0)
})

test('the window is (end - 60 s, end] with stable three-second buckets', () => {
 const task = {id: 't', status: 'Running'}
 const b = board([
  phase(T - 60000, {task: 't'}),
  phase(T - 59999, {task: 't'}),
  phase(T - 57000, {task: 't'}),
  phase(T - 56999, {task: 't'}),
  phase(T, {task: 't'})
 ])
 const a = at(b, task)
 assert.equal(a.end, T)
 assert.equal(a.count, 4)
 assert.equal(a.buckets.length, BUCKETS)
 assert.equal(a.buckets[0], 2)
 assert.equal(a.buckets[1], 1)
 assert.equal(a.buckets[19], 1)
 assert.equal(
  a.buckets.reduce<number>((n, v) => n + (v ?? 0), 0),
  4
 )
 // One millisecond later the clock moves to the next edge and the window shifts by one bucket.
 const later = at(b, task, 'Running', T + 1)
 assert.equal(later.end, T + BUCKET_MS)
 assert.equal(later.count, 2)
 assert.equal(later.buckets[0], 1)
 assert.equal(later.buckets[18], 1)
})

test('rates are counts over the covered minute and say so when coverage is partial', () => {
 const steady = board(Array.from({length: 30}, (_, k) => phase(T - 58000 + k * 2000, {task: 's'})))
 const s = at(steady, {id: 's', status: 'Running'})
 assert.equal(s.count, 30)
 assert.equal(s.rate, '30/min')
 assert.equal(s.partial, false)
 // Two-second spacing puts at most two events in a three-second bucket.
 assert.equal(s.peak, 2)
 assert.ok(s.buckets.every(v => v === 1 || v === 2))

 // A feed that only reaches 44.5 s back cannot vouch for the start of the minute.
 const burst = feed(Array.from({length: 90}, (_, k) => phase(T - 500 * k, {task: 'p'})))
 const p = at(burst, {id: 'p', status: 'Running'})
 assert.equal(p.partial, true)
 assert.equal(p.count, 90)
 assert.equal(p.rate, '≥90/min')
 assert.deepEqual(p.buckets.slice(0, 5), [null, null, null, null, null])
 assert.equal(typeof p.buckets[5], 'number')
 assert.match(p.text, /at least 90 events/)
 assert.match(p.text, /earlier events are not available/)

 // A short feed is not a complete one: five events reaching 10 s back vouch only for those 10 s.
 const short = at(feed(Array.from({length: 5}, (_, k) => phase(T - 2500 * k, {task: 's'}))), {id: 's', status: 'Running'})
 assert.equal(short.partial, true)
 assert.equal(short.count, 5)
 assert.equal(short.rate, '≥5/min')
 assert.ok(short.buckets.slice(0, 16).every(v => v === null))
 assert.deepEqual(short.buckets.slice(16), [1, 1, 1, 2])
 assert.equal(short.ticking, true)
})

test('completed history freezes at the actual completion time', () => {
 const C = T - 600000
 const events = [
  phase(C - 55000, {task: 'd'}),
  phase(C - 30000, {task: 'd'}),
  phase(C - 3000, {task: 'd'}),
  phase(C - 1, {task: 'd'}),
  {time: C, type: 'state', task: 'd', msg: 'Succeeded · Ship'},
  {time: C + 10000, type: 'merge', task: 'd', msg: 'Merged'}
 ]
 const task = {id: 'd', status: 'Succeeded', completedAt: C}
 const now = at(board(events), task)
 assert.equal(now.state, 'completed')
 assert.equal(now.frozen, true)
 assert.equal(now.end, C)
 assert.equal(now.count, 5)
 assert.equal(now.buckets[1], 1)
 assert.equal(now.buckets[9], 1)
 assert.equal(now.buckets[18], 1)
 assert.equal(now.buckets[19], 2)
 assert.equal(now.ticking, false)
 assert.equal(now.tone, 'mint')
 assert.match(now.text, /history frozen/)
 // An hour later nothing decays.
 assert.deepEqual(at(board(events), task, 'Succeeded', T + 3600000), now)

 // Studio Remote omits completedAt: use the main run's finish, then the logged marker.
 const remote = at(board(events, [{id: 'r', task: 'd', main: true, status: 'Succeeded', finished: C}]), {id: 'd', status: 'Succeeded'})
 assert.equal(remote.end, C)
 assert.deepEqual(remote.buckets, now.buckets)
 const marker = at(board(events), {id: 'd', status: 'Succeeded'})
 assert.equal(marker.end, C)
 assert.equal(marker.count, 5)
})

test('a short remote feed that lost the end of a completed task is unavailable, not empty', () => {
 const C = T - 600000
 const runs = [{id: 'r', task: 'd', main: true, status: 'Succeeded', finished: C}]
 // Twenty activity events from the last 40 s: far fewer than 80, yet the host
 // already dropped the task's final minute to make room for bookkeeping events.
 const recent = feed(
  Array.from({length: 20}, (_, k) => phase(T - 2000 * k, {task: 'other'})),
  runs
 )
 const lost = at(recent, {id: 'd', status: 'Succeeded'})
 assert.equal(lost.state, 'unavailable')
 assert.equal(lost.rate, '—')
 assert.equal(lost.frozen, false)
 assert.equal(lost.ticking, false)
 assert.ok(lost.buckets.every(v => v === null))
 assert.match(lost.text, /Activity history unavailable/)
 assert.doesNotMatch(lost.text, /0 events|history frozen/)

 // An empty feed covers nothing for finished work either.
 for (const status of ['Succeeded', 'Failed']) {
  const empty = at(feed([], [{...runs[0], status}]), {id: 'd', status})
  assert.equal(empty.state, 'unavailable')
  assert.ok(empty.buckets.every(v => v === null))
 }

 // Coverage that begins inside the final minute is shown as a lower bound.
 const mid = feed(
  [phase(C - 20000, {task: 'other'}), phase(C - 10000, {run: 'r'}), {time: C, type: 'state', run: 'r', msg: 'Succeeded · Ship'}, phase(T, {task: 'other'})],
  runs
 )
 const part = at(mid, {id: 'd', status: 'Succeeded'})
 assert.equal(part.state, 'completed')
 assert.equal(part.frozen, true)
 assert.equal(part.partial, true)
 assert.equal(part.count, 2)
 assert.equal(part.rate, '≥2/min')
 assert.ok(part.buckets.slice(0, 13).every(v => v === null))
 assert.equal(part.buckets[13], 0)
 assert.match(part.text, /at least 2 events in the final 60 seconds/)
})

test('finished tasks without an observable end or feed coverage are unavailable, not empty', () => {
 const unknown = at(board([phase(T - 1000, {task: 'x'})]), {id: 'x', status: 'Succeeded'})
 assert.equal(unknown.state, 'unavailable')
 assert.equal(unknown.rate, '—')
 assert.ok(unknown.buckets.every(v => v === null))
 assert.equal(unknown.ticking, false)

 // The feed holds only the last 100 s, so a completion ten minutes ago is out of reach.
 const recent = feed(Array.from({length: 100}, (_, k) => phase(T - 1000 * k, {task: 'other'})))
 const old = at(recent, {id: 'x', status: 'Succeeded', completedAt: T - 600000})
 assert.equal(old.state, 'unavailable')
 assert.match(old.text, /Activity history unavailable/)

 const failed = at(
  board(
   [phase(T - 90000, {run: 'r'}), {time: T - 80000, type: 'state', run: 'r', msg: 'Failed · Fix · boom'}],
   [{id: 'r', task: 'f', main: true, status: 'Failed', finished: T - 80000}]
  ),
  {id: 'f', status: 'Failed'}
 )
 assert.equal(failed.state, 'failed')
 assert.equal(failed.frozen, true)
 assert.equal(failed.end, T - 80000)
 assert.equal(failed.count, 2)
 assert.equal(failed.tone, 'red')
})

test('retries keep both attempts, mark run starts and wait without freezing', () => {
 const runs = [
  {id: 'r2', task: 't', live: true, main: true, phase: 'Implementing', attempt: 2},
  {id: 'r1', task: 't', main: true, status: 'Failed', finished: T - 40000, attempt: 1}
 ]
 const events = [
  {time: T - 50000, run: 'r1', type: 'state', msg: 'Started · Fix'},
  {time: T - 45000, run: 'r1', type: 'command', msg: 'Command activity'},
  {time: T - 40000, run: 'r1', type: 'state', msg: 'Failed · Fix · timeout'},
  {time: T - 20000, run: 'r2', type: 'state', msg: 'Started · Fix'},
  {time: T - 10000, run: 'r2', type: 'phase', msg: 'Implementing'}
 ]
 const a = at(board(events, runs), {id: 't', status: 'Running', attempts: 2})
 assert.equal(a.state, 'active')
 assert.equal(a.count, 5)
 assert.deepEqual(a.starts, [3, 13])
 assert.equal(a.attempt, 2)
 assert.match(a.text, /attempt 2/)

 const pending = at(board(events.slice(0, 3), [{...runs[1]}]), {id: 't', status: 'Retrying', attempts: 1, retryAt: T + 5000})
 assert.equal(pending.state, 'waiting')
 assert.equal(pending.label, 'Retry pending')
 assert.equal(pending.frozen, false)
 assert.equal(pending.count, 3)
 assert.equal(pending.ticking, true)
 // A single start is not a retry and gets no marker.
 assert.deepEqual(pending.starts, [])
})

test('running work is active only with a recent event, otherwise quiet', () => {
 const run = [{id: 'r', task: 'q', live: true, main: true, phase: 'Inspecting'}]
 const edge = at(board([phase(T - ACTIVE_MS, {run: 'r'})], run), {id: 'q', status: 'Running'})
 assert.equal(edge.state, 'active')
 const quiet = at(board([phase(T - ACTIVE_MS - 1, {run: 'r'})], run), {id: 'q', status: 'Running'})
 assert.equal(quiet.state, 'quiet')
 assert.equal(quiet.label, 'Inspecting')
 assert.equal(quiet.ticking, true)
 const silent = at(board([], run), {id: 'q', status: 'Running'})
 assert.equal(silent.state, 'quiet')
 assert.equal(silent.rate, '0/min')
 // A reviewer run keeps a Planned-looking task live.
 const review = at(board([phase(T - 2000, {run: 'r'})], run), {id: 'q', status: 'Reviewing'})
 assert.equal(review.state, 'active')
 assert.equal(review.tone, 'violet')

 // Busy work whose activity was pushed out by bookkeeping events is unknown, never quiet.
 const flooded = at(feed([], [{...run[0], last: T - 500}]), {id: 'q', status: 'Running'})
 assert.equal(flooded.state, 'unavailable')
 assert.equal(flooded.label, 'Inspecting')
 assert.equal(flooded.ticking, false)
})

test('quiet is claimed only when the feed covers the whole recency span', () => {
 const run = [{id: 'r', task: 'q', live: true, main: true, phase: 'Inspecting'}]
 const others = (span: number) => Array.from({length: span / 500 + 1}, (_, k) => phase(T - 500 * k, {task: 'other'}))
 // Parallel agents filled the feed: it reaches back only 10 s and holds nothing for this task.
 // Its last event may have been 13 s ago, just outside what the feed still shows.
 const busy = feed(others(10000), run)
 const unknown = at(busy, {id: 'q', status: 'Running'})
 assert.equal(unknown.state, 'unavailable')
 assert.equal(unknown.label, 'Inspecting')
 assert.equal(unknown.rate, '—')
 assert.equal(unknown.count, 0)
 assert.ok(unknown.buckets.every(v => v === null))
 assert.match(unknown.text, /Activity history unavailable/)
 assert.doesNotMatch(unknown.text, /Quiet|0 events/)
 // It keeps the clock: the same feed, unchanged 6 s later, now spans the recency window.
 assert.equal(unknown.ticking, true)
 const later = at(busy, {id: 'q', status: 'Running'}, 'Running', T + 5000)
 assert.equal(later.end, T + 6000)
 assert.equal(later.state, 'quiet')

 // A feed reaching 20 s back with nothing for this task does prove silence.
 const quiet = at(feed(others(20000), run), {id: 'q', status: 'Running'})
 assert.equal(quiet.state, 'quiet')
 assert.equal(quiet.partial, true)
 assert.equal(quiet.count, 0)
 assert.equal(quiet.rate, '≥0/min')
 assert.equal(quiet.ticking, true)
 assert.deepEqual(quiet.buckets.slice(13), [0, 0, 0, 0, 0, 0, 0])
 assert.match(quiet.text, /Quiet, no events in about the last 15 seconds/)
 assert.match(quiet.text, /at least 0 events in about the last minute; earlier events are not available/)
 // Its own event 16 s ago inside the covered span is seen and still quiet.
 const seen = at(feed([...others(20000), phase(T - 16000, {run: 'r'})], run), {id: 'q', status: 'Running'})
 assert.equal(seen.state, 'quiet')
 assert.equal(seen.count, 1)

 // The boundary: coverage from exactly 15 s back proves silence, a millisecond less does not.
 const edge = (oldest: number) => at(feed([phase(T, {task: 'other'}), phase(oldest, {task: 'other'})], run), {id: 'q', status: 'Running'}).state
 assert.equal(edge(T - ACTIVE_MS), 'quiet')
 assert.equal(edge(T - ACTIVE_MS + 1), 'unavailable')
 // Recent own activity needs no extra coverage.
 assert.equal(at(feed([...others(5000), phase(T - 1000, {run: 'r'})], run), {id: 'q', status: 'Running'}).state, 'active')
 // Waiting work makes no recency claim, so a short feed still shows its covered zeros.
 assert.equal(at(feed(others(10000)), {id: 'q', status: 'Planned'}).state, 'waiting')
})

test('a host clock ahead of this one is aligned from any host timestamp', () => {
 const live = (last: number) => [{id: 'r', task: 'q', live: true, main: true, phase: 'Implementing', last}]
 // The run's last output proves the host is 30 s ahead even though the newest activity event is older.
 const ahead = feed([phase(T + 20000, {run: 'r'}), phase(T - 120000, {task: 'other'})], live(T + 30000))
 assert.equal(buildActivityIndex(ahead, T).skew, 30000)
 const a = at(ahead, {id: 'q', status: 'Running'})
 assert.equal(a.end, T + 30000)
 assert.equal(a.state, 'active')
 assert.equal(a.count, 1)
 const older = at(feed([phase(T + 5000, {run: 'r'}), phase(T - 120000, {task: 'other'})], live(T + 30000)), {id: 'q', status: 'Running'})
 assert.equal(older.state, 'quiet')
 // Host timestamps in the past cannot prove the host runs behind, so no correction is made.
 assert.equal(buildActivityIndex(feed([phase(T - 20000, {run: 'r'})], live(T - 20000)), T).skew, 0)
})

test('waiting and blocked states are distinct and never invent activity', () => {
 const empty = board([])
 const planned = at(empty, {id: 'w', status: 'Planned'})
 assert.equal(planned.state, 'waiting')
 assert.equal(planned.tone, 'blue')
 assert.deepEqual(planned.buckets, Array(BUCKETS).fill(0))
 assert.equal(planned.ticking, false)
 const waiting = at(empty, {id: 'w', status: 'Planned'}, 'Waiting')
 assert.equal(waiting.state, 'waiting')
 assert.equal(waiting.tone, 'amber')
 assert.equal(waiting.label, 'Waiting')
 const blocked = at(empty, {id: 'w', status: 'Blocked'})
 assert.equal(blocked.state, 'blocked')
 assert.equal(blocked.frozen, false)
 const review = at(
  board([{time: T - 5000, type: 'state', run: 'r', msg: 'Needs review · x'}], [{id: 'r', task: 'w', main: true, status: 'Needs review', finished: T - 5000}]),
  {id: 'w', status: 'Needs review'}
 )
 assert.equal(review.state, 'blocked')
 assert.equal(review.frozen, true)
 assert.equal(at(empty, {id: 'w', status: 'Awaiting approval'}).state, 'waiting')
 // With no timed event at all the feed covers nothing, so not even zero is claimed.
 const uncovered = at(feed([]), {id: 'w', status: 'Planned'})
 assert.equal(uncovered.state, 'unavailable')
 assert.equal(uncovered.label, 'Planned')
 assert.ok(uncovered.buckets.every(v => v === null))
})

test('missing boards, timestamps and redacted remote events are handled honestly', () => {
 for (const b of [undefined, null, {}, {runs: []}]) {
  const a = summarizeActivity(activityIndex(b, T), {id: 't', status: 'Running'}, 'Running', T)
  assert.equal(a.state, 'unavailable')
  assert.ok(a.buckets.every(v => v === null))
  assert.equal(a.rate, '—')
 }
 assert.equal(summarizeActivity(activityIndex(undefined, T), undefined, '', T).state, 'unavailable')

 // Studio Remote sends time 0 when a timestamp is missing.
 const untimed = board([
  {time: 0, type: 'phase', task: 'u', msg: 'Phase changed'},
  {type: 'command', task: 'u'}
 ])
 const none = at(untimed, {id: 'u', status: 'Running'})
 assert.equal(none.state, 'unavailable')
 assert.equal(none.untimed, 2)
 assert.match(none.text, /2 events without a timestamp/)
 // A feed of only untimed events covers nothing.
 assert.equal(at(feed([{time: 0, type: 'phase', task: 'u'}]), {id: 'v', status: 'Planned'}).state, 'unavailable')

 const mixed = at(
  board([
   phase(T - 1000, {task: 'u'}),
   {time: 0, type: 'phase', task: 'u'},
   {time: NaN, type: 'phase', task: 'u'},
   phase(T - 2000, {task: 'v'}),
   {time: 0, type: 'phase', task: 'w'}
  ]),
  {id: 'u', status: 'Running'}
 )
 assert.equal(mixed.count, 1)
 assert.equal(mixed.untimed, 2)
 assert.equal(mixed.state, 'active')
 const onlyUntimed = at(board([phase(T - 1000, {task: 'u'}), {time: 0, type: 'phase', task: 'w'}]), {id: 'w', status: 'Running'})
 assert.equal(onlyUntimed.state, 'unavailable')

 // Sanitized remote events: generic messages, ids only, junk rows skipped.
 const redacted = board(
  [
   null,
   'x',
   {time: T - 3000, seq: 9, run: 'r', type: 'command', title: 'Developer', msg: 'Command activity'},
   {time: T - 4000, seq: 8, type: 'state', title: 'ORBIT', msg: 'Run updated'}
  ],
  [null, {id: 'r', task: 'z', live: true, main: true, phase: 'Implementing', status: 'Running'}]
 )
 const z = at(redacted, {id: 'z', status: 'Running'})
 assert.equal(z.count, 1)
 assert.equal(z.state, 'active')
})

test('labels never expose paths', () => {
 const runs = [{id: 'r', task: 'p', live: true, main: true, phase: 'Reading C:\\Users\\owner\\private\\notes.txt'}]
 const a = at(board([phase(T - 1000, {run: 'r'})], runs), {id: 'p', status: 'Running'})
 assert.equal(a.label, 'Reading [path]')
 assert.doesNotMatch(a.text, /Users|private/)
 assert.equal(scrub('Editing /home/owner/app.ts now'), 'Editing [path] now')
 assert.equal(scrub('Implementing'), 'Implementing')
 assert.equal(scrub(undefined), '')
})

test('processing is bounded and one cached index serves every node', () => {
 const events = Array.from({length: 5000}, (_, i) => phase(T - i * 10, {task: 't' + (i % 300)}))
 const b = {events, runs: []}
 const index = activityIndex(b, T)
 assert.equal(index.scanned, MAX_EVENTS)
 // Coverage comes from the events actually processed, not the whole payload.
 assert.equal(index.oldest, T - (MAX_EVENTS - 1) * 10)
 // Many nodes on one update share the single pass instead of rescanning the feed per node.
 let total = 0
 for (let n = 0; n < 300; n++) {
  const shared = activityIndex(b, T)
  assert.equal(shared, index)
  total += summarizeActivity(shared, {id: 't' + n, status: 'Running'}, 'Running', T).count
 }
 assert.equal(total, MAX_EVENTS)
 assert.equal(index.scanned, MAX_EVENTS)
 // A new event array, or a new run list, is a new update and is indexed once.
 const next = {events: [phase(T, {task: 't0'}), ...events], runs: b.runs}
 assert.notEqual(activityIndex(next, T), index)
 assert.notEqual(activityIndex({events, runs: []}, T), index)
})

test('one shared ticker runs only while listened to and never outlives its last listener', () => {
 let now = T + 1000,
  hidden = false,
  seq = 0
 const pending = new Map<number, {fn: () => void; due: number}>()
 const watchers = new Set<() => void>()
 const ticker = createTicker({
  now: () => now,
  set: (fn, ms) => {
   pending.set(++seq, {fn, due: now + ms})
   return seq
  },
  clear: id => {
   pending.delete(id)
  },
  hidden: () => hidden,
  watch: fn => {
   watchers.add(fn)
   return () => {
    watchers.delete(fn)
   }
  }
 })
 const show = () => {
  hidden = false
  for (const fn of [...watchers]) fn()
 }
 // Fire the earliest pending timer at its due time.
 const advance = () => {
  const [id, t] = [...pending].sort((a, b) => a[1].due - b[1].due)[0]
  pending.delete(id)
  now = t.due
  t.fn()
 }
 const calls: string[] = []
 assert.equal(ticker.armed, false)
 const offA = ticker.subscribe(() => calls.push('a'))
 const offB = ticker.subscribe(() => calls.push('b'))
 // Many nodes share one timer, due just after the next bucket edge.
 assert.equal(pending.size, 1)
 assert.equal([...pending.values()][0].due, T + BUCKET_MS + 25)
 advance()
 assert.deepEqual(calls, ['a', 'b'])
 assert.equal(pending.size, 1)
 assert.equal([...pending.values()][0].due, T + 2 * BUCKET_MS + 25)
 // One visibility watcher serves every listener.
 assert.equal(watchers.size, 1)
 assert.equal(ticker.watching, true)
 // An edge that lands while hidden does no work and leaves no timer behind.
 hidden = true
 advance()
 assert.deepEqual(calls, ['a', 'b'])
 assert.equal(pending.size, 0)
 assert.equal(ticker.armed, false)
 // Becoming visible redraws at once and re-arms exactly one timer.
 show()
 assert.deepEqual(calls, ['a', 'b', 'a', 'b'])
 assert.equal(pending.size, 1)
 // Hiding the document cancels the pending timer at once and runs nothing.
 hidden = true
 for (const fn of [...watchers]) fn()
 assert.equal(calls.length, 4)
 assert.equal(pending.size, 0)
 assert.equal(ticker.armed, false)
 // Another hidden notification neither runs nor arms anything.
 for (const fn of [...watchers]) fn()
 assert.equal(calls.length, 4)
 assert.equal(pending.size, 0)
 show()
 assert.equal(calls.length, 6)
 assert.equal(pending.size, 1)
 offA()
 assert.equal(ticker.armed, true)
 assert.equal(ticker.watching, true)
 offB()
 assert.equal(ticker.armed, false)
 assert.equal(pending.size, 0)
 // The last listener leaving also removes the visibility watcher.
 assert.equal(ticker.watching, false)
 assert.equal(watchers.size, 0)

 // The last listener leaving from inside its own callback stops the timer.
 let offC = () => {}
 offC = ticker.subscribe(() => {
  calls.push('c')
  offC()
 })
 advance()
 assert.equal(calls.at(-1), 'c')
 assert.equal(ticker.listeners, 0)
 assert.equal(ticker.armed, false)
 assert.equal(pending.size, 0)
 assert.equal(watchers.size, 0)

 // A listener removed earlier in the same tick is not called, and the survivor keeps one timer.
 let offE = () => {}
 const offD = ticker.subscribe(() => {
  calls.push('d')
  offE()
 })
 offE = ticker.subscribe(() => calls.push('e'))
 advance()
 assert.equal(calls.at(-1), 'd')
 assert.equal(ticker.listeners, 1)
 assert.equal(pending.size, 1)
 assert.equal(watchers.size, 1)
 offD()
 assert.equal(pending.size, 0)
 assert.equal(ticker.armed, false)
 assert.equal(watchers.size, 0)
})

test('a hidden tab holds no ticker timer, and leaving while hidden removes the watcher', () => {
 const now = T + 1000
 let hidden = true,
  seq = 0
 const pending = new Map<number, () => void>()
 const watchers = new Set<() => void>()
 const ticker = createTicker({
  now: () => now,
  set: fn => {
   pending.set(++seq, fn)
   return seq
  },
  clear: id => {
   pending.delete(id)
  },
  hidden: () => hidden,
  watch: fn => {
   watchers.add(fn)
   return () => {
    watchers.delete(fn)
   }
  }
 })
 const calls: string[] = []
 // Nodes mounted in a hidden tab wait for it to be shown and start no timer.
 const offA = ticker.subscribe(() => calls.push('a'))
 const offB = ticker.subscribe(() => calls.push('b'))
 assert.equal(pending.size, 0)
 assert.equal(ticker.armed, false)
 assert.equal(watchers.size, 1)
 // Showing the tab redraws once and arms one shared timer.
 hidden = false
 for (const fn of [...watchers]) fn()
 assert.deepEqual(calls, ['a', 'b'])
 assert.equal(pending.size, 1)
 // Hiding it again cancels that timer; unmounting while hidden leaves nothing behind.
 hidden = true
 for (const fn of [...watchers]) fn()
 assert.equal(pending.size, 0)
 offA()
 offB()
 assert.equal(ticker.listeners, 0)
 assert.equal(ticker.watching, false)
 assert.equal(watchers.size, 0)
 assert.equal(pending.size, 0)
 assert.equal(seq, 1)
})

test('without a visibility watcher the ticker keeps its edge while hidden but does no work', () => {
 let now = T + 1000,
  seq = 0
 const pending = new Map<number, () => void>()
 const ticker = createTicker({
  now: () => now,
  set: fn => {
   pending.set(++seq, fn)
   return seq
  },
  clear: id => {
   pending.delete(id)
  },
  hidden: () => true
 })
 let calls = 0
 const off = ticker.subscribe(() => calls++)
 assert.equal(pending.size, 1)
 const [id, fn] = [...pending][0]
 pending.delete(id)
 now += BUCKET_MS
 fn()
 // It cannot learn when the tab is shown again, so it must keep checking.
 assert.equal(calls, 0)
 assert.equal(pending.size, 1)
 off()
 assert.equal(pending.size, 0)
 assert.equal(ticker.armed, false)
})
