// Mission Map at scale: a synthetic board with 144 task nodes, 12 live agents
// and 360 events goes through the real layout, placement, sharing and activity
// functions. Checks determinism, bounded output, stable identities for
// unchanged input and generous time ceilings (no quadratic blow-up).
import test from 'node:test'
import assert from 'node:assert/strict'
import {hub, layoutInput, layoutOrder, placeNodes, sameRecord, share, type Layout} from '../src/features/mission-map/mapGraph.ts'
import {BUCKETS, MAX_EVENTS, activityIndex, buildActivityIndex, createTicker, liveClock, summarizeActivity} from '../src/features/mission-map/node-activity.ts'

const NOW = 1_800_000_000_000
const AGENTS = [
 'Developer',
 'Frontend',
 'Architect',
 'Integrator',
 'Reviewer',
 'QA Engineer',
 'Performance Engineer',
 'Researcher',
 'Designer',
 'Writer',
 'Operator',
 'Analyst'
]
const TASKS = 144,
 EVENTS = 360

function makeBoard(count = TASKS) {
 const tasks: any[] = [],
  runs: any[] = [],
  events: any[] = []
 for (let i = 0; i < count; i++) {
  const id = 't' + i
  const depends = i % 6 ? ['t' + (i - 1)] : i >= 12 ? ['t' + (i - 12)] : []
  const status = i < 36 ? 'Succeeded' : i < 48 ? 'Running' : 'Planned'
  tasks.push({
   id,
   title: 'Task ' + i,
   status,
   profile: AGENTS[i % 12],
   priority: i % 5,
   attempts: 1,
   depends,
   ...(i % 12 >= 6 && i >= 12 ? {parent: 't' + (i - (i % 12))} : {}),
   ...(status === 'Succeeded' ? {completedAt: NOW - 200000 + i * 1000} : {})
  })
  if (status === 'Succeeded')
   runs.push({
    id: 'f' + i,
    task: id,
    role: 'Builder',
    profile: AGENTS[i % 12],
    status: 'Succeeded',
    live: false,
    main: true,
    time: NOW - 400000 + i * 1000,
    finished: NOW - 200000 + i * 1000
   })
 }
 for (let k = 0; k < 12; k++)
  runs.push({
   id: 'r' + k,
   task: 't' + (36 + k),
   role: 'Builder',
   profile: AGENTS[k],
   status: 'Running',
   live: true,
   main: true,
   phase: 'Implementing',
   time: NOW - 50000,
   last: NOW - 1000
  })
 // Newest first, like the host feed.
 for (let e = 0; e < EVENTS; e++)
  events.push({seq: 100000 - e, type: e % 3 ? 'command' : 'message', task: 't' + (36 + (e % 12)), time: NOW - e * 150, msg: 'step ' + e})
 return {name: 'Scale', tasks, runs, events}
}

// The same links the map builds: dependencies, parents, otherwise the coordinator.
function linksOf(tasks: any[]) {
 const ids = new Set(tasks.map(t => t.id))
 const links: {id: string; source: string; target: string}[] = []
 for (const t of tasks) {
  const deps = (t.depends || []).filter((d: string) => ids.has(d))
  for (const d of deps) links.push({id: d + '-' + t.id + '-depends', source: d, target: t.id})
  if (ids.has(t.parent)) links.push({id: t.parent + '-' + t.id + '-parent', source: t.parent, target: t.id})
  if (!ids.has(t.parent) && !deps.length) links.push({id: hub + '-' + t.id + '-root', source: hub, target: t.id})
 }
 return links
}

const time = (fn: () => void) => {
 const start = performance.now()
 fn()
 return performance.now() - start
}

test('the synthetic board has at least 120 task nodes, 12 agents and several hundred events', () => {
 const board = makeBoard()
 assert.ok(board.tasks.length >= 120)
 assert.equal(new Set(board.runs.filter(r => r.live).map(r => r.profile)).size, 12)
 assert.ok(board.events.length >= 300)
})

test('automatic layout input is deterministic, complete and respects dependency order', () => {
 const board = makeBoard()
 const ids = [hub, ...board.tasks.map(t => t.id)]
 const links = linksOf(board.tasks)
 const first = layoutInput(ids, links)
 assert.deepEqual(layoutInput(ids, links), first)
 assert.deepEqual(layoutInput(ids, structuredClone(links)), structuredClone(first))
 // Link order does not change the result.
 assert.deepEqual(layoutOrder(ids, [...links].reverse()), first.ids)
 // Bounded: a permutation of the input, nothing added or lost.
 assert.equal(first.ids.length, ids.length)
 assert.deepEqual([...first.ids].sort(), [...ids].sort())
 assert.equal(first.edges.length, links.length)
 assert.equal(new Set(first.edges).size, links.length)
 assert.ok(first.edges.every(e => links.includes(e)))
 assert.equal(first.ids[0], hub)
 const at = new Map(first.ids.map((id, i) => [id, i]))
 for (const l of links) {
  const source = at.get(l.source)
  const target = at.get(l.target)
  assert.ok(source !== undefined && target !== undefined, l.id)
  assert.ok(source < target, l.id)
 }
})

test('layout ordering stays fast at 10x the board size', () => {
 const board = makeBoard()
 const ids = [hub, ...board.tasks.map(t => t.id)]
 const links = linksOf(board.tasks)
 const small = time(() => {
  for (let i = 0; i < 20; i++) layoutInput(ids, links)
 })
 assert.ok(small < 2000, '20 layouts of ' + ids.length + ' nodes took ' + small.toFixed(1) + ' ms')
 const large = makeBoard(TASKS * 10)
 const largeIds = [hub, ...large.tasks.map(t => t.id)]
 const largeLinks = linksOf(large.tasks)
 let order: string[] = []
 const big = time(() => {
  order = layoutInput(largeIds, largeLinks).ids
 })
 assert.equal(order.length, largeIds.length)
 assert.ok(big < 3000, 'one layout of ' + largeIds.length + ' nodes took ' + big.toFixed(1) + ' ms')
})

test('saved positions win over the automatic layout and are never changed', () => {
 const board = makeBoard()
 const ids = [hub, ...board.tasks.map(t => t.id)]
 const order = layoutOrder(ids, linksOf(board.tasks))
 const automatic: Layout = Object.fromEntries(order.map((id, i) => [id, {x: (i % 12) * 330, y: Math.floor(i / 12) * 190}]))
 // Every third task has a manual position, in separate columns and rows that never overlap.
 const saved: Layout = {}
 board.tasks.forEach((t, i) => {
  if (i % 3 === 0) saved[t.id] = {x: (i % 9) * 400 - 5000, y: i * 200}
 })
 const copy = structuredClone(saved)
 const nodes = ids.map(id => ({id, position: {x: 0, y: 0}}))
 let placed: Layout = {}
 const took = time(() => {
  placed = placeNodes(nodes, saved, automatic)
 })
 assert.ok(took < 3000, 'placement took ' + took.toFixed(1) + ' ms')
 assert.equal(Object.keys(placed).length, ids.length)
 for (const id of Object.keys(saved)) assert.equal(placed[id], saved[id], id)
 assert.deepEqual(saved, copy)
 assert.deepEqual(placeNodes(nodes, saved, automatic), placed)
})

test('an unchanged board snapshot keeps every identity, and the activity index is reused', () => {
 const board = makeBoard()
 const again = JSON.parse(JSON.stringify(board))
 assert.equal(share(board, again), board)
 // The map keeps the previous events and runs while their content is equal.
 assert.ok(sameRecord(board.events, again.events, 4))
 assert.ok(sameRecord(board.runs, again.runs, 4))
 const index = activityIndex(board, NOW)
 assert.equal(activityIndex(board, NOW + 5000), index)
 assert.equal(activityIndex({events: board.events, runs: board.runs, tasks: board.tasks}, NOW + 9000), index)
 // A fresh but equal feed builds an equal index.
 assert.deepEqual(buildActivityIndex(again, NOW), buildActivityIndex(board, NOW))
})

test('one changed task leaves every other task object shared', () => {
 const board = makeBoard()
 const next = JSON.parse(JSON.stringify(board))
 next.tasks[50].status = 'Running'
 let out: any
 const took = time(() => {
  for (let i = 0; i < 20; i++) out = share(board, next)
 })
 assert.ok(took < 2000, '20 snapshot merges took ' + took.toFixed(1) + ' ms')
 assert.notEqual(out, board)
 assert.deepEqual(out, next)
 assert.equal(out.tasks.filter((t: any, i: number) => t === board.tasks[i]).length, board.tasks.length - 1)
 assert.equal(out.runs, board.runs)
 assert.equal(out.events, board.events)
 // A new event at the head of the feed keeps the earlier event objects.
 const fed = JSON.parse(JSON.stringify(board))
 fed.events.unshift({seq: 100001, type: 'message', task: 't36', time: NOW + 100, msg: 'new'})
 const merged = share(board, fed)
 assert.notEqual(merged.events, board.events)
 assert.equal(merged.events[1], board.events[0])
 assert.equal(merged.events.length, EVENTS + 1)
})

test('activity summaries for every node are bounded, deterministic and fast', () => {
 const board = makeBoard()
 const index = buildActivityIndex(board, NOW)
 assert.equal(index.scanned, Math.min(EVENTS, MAX_EVENTS))
 assert.ok(index.tracks.size <= board.tasks.length)
 const clock = liveClock(NOW)
 const summarize = () => board.tasks.map(t => summarizeActivity(index, t, t.status, clock))
 const first = summarize()
 assert.deepEqual(summarize(), first)
 assert.equal(first.length, board.tasks.length)
 for (const a of first) {
  assert.equal(a.buckets.length, BUCKETS)
  assert.ok(a.count >= 0)
 }
 assert.ok(first.reduce((n, a) => n + a.count, 0) <= EVENTS)
 // Each live task has events in its window.
 for (let k = 0; k < 12; k++) assert.ok(first[36 + k].count > 0, 't' + (36 + k))
 const took = time(() => {
  for (let i = 0; i < 10; i++) summarize()
 })
 assert.ok(took < 2000, '10 passes over ' + board.tasks.length + ' nodes took ' + took.toFixed(1) + ' ms')
})

test('the shared activity ticker holds no timer or listener once nothing subscribes', () => {
 const timers = new Map<number, () => void>()
 let id = 0,
  watching = 0
 const ticker = createTicker({
  now: () => NOW,
  set: fn => {
   timers.set(++id, fn)
   return id
  },
  clear: key => {
   timers.delete(key)
  },
  hidden: () => false,
  watch: () => {
   watching++
   return () => {
    watching--
   }
  }
 })
 assert.equal(ticker.armed, false)
 const offs = Array.from({length: TASKS}, () => ticker.subscribe(() => {}))
 // One timer and one visibility listener for every node.
 assert.equal(timers.size, 1)
 assert.equal(watching, 1)
 for (const off of offs) off()
 assert.equal(ticker.armed, false)
 assert.equal(ticker.watching, false)
 assert.equal(timers.size, 0)
 assert.equal(watching, 0)
})
