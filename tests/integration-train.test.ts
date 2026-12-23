import test from 'node:test'
import assert from 'node:assert/strict'
import {integrationTrain} from '../engine/coordinator/integration-train.ts'
import type {Approval, Outcome, TrainEvent, TrainOptions, TrainPorts} from '../engine/coordinator/integration-train.ts'

// Scripted ports: a fake target branch, promises the test resolves and an event log. No timers, no real Git.

type Run = {id: string; files?: string[]; floor?: string}
type Log = {
 op: string
 run?: string
 runs?: string[]
 branch?: string
 tip?: string
 base?: string
 onto?: string | null
 scope?: string
 floor?: string
 reviewer?: string
 role?: string
 main?: boolean
}
type Call = {
 kind: 'check' | 'review'
 tip: string
 base: string
 scope: string
 floor: string
 runs: string[]
 open: boolean
 pass(extra?: Partial<Approval>): void
 fail(message?: string): void
}
type Info = Omit<Call, 'open' | 'pass' | 'fail'>

const hex = (n: number) => n.toString(16).padStart(40, '0')
const BASE = hex(0xba5e)
const OTHER = hex(0x0e1)
const LATER = hex(0x0e2)
const run = (id: string, extra: Partial<Run> = {}): Run => ({id, ...extra})

async function find<T>(probe: () => T | undefined, label: string): Promise<T> {
 for (let i = 0; i < 20000; i++) {
  const value = probe()
  if (value !== undefined) return value
  await Promise.resolve()
 }
 throw new Error(`Timed out waiting for ${label}`)
}

const until = (condition: () => boolean, label: string) => find(() => (condition() ? true : undefined), label)

async function flush() {
 for (let i = 0; i < 2000; i++) await Promise.resolve()
}

// The status for merged, unchanged and cancelled runs and the rejection kind for rejected ones.
const kindOf = (outcome: Outcome) => (outcome.status === 'rejected' ? outcome.kind : outcome.status)
const messageOf = (outcome: Outcome) => (outcome.status === 'rejected' ? outcome.message : '')

function harness(options: Partial<TrainOptions> = {}) {
 const git = {branch: 'main', head: BASE, clean: true}
 const log: Log[] = []
 const events: {run: string; event: TrainEvent}[] = []
 const calls: Call[] = []
 const parents = new Map<string, string>()
 const candidates = new Map<string, string[]>()
 const script = new Map<string, ('conflict' | 'unchanged' | 'covered')[]>()
 const state = {depth: 0, deepest: 0, reviews: 0, publishFailures: 0, race: false, next: 0x100}
 const settings: TrainOptions = {parallel: 1, batch: {enabled: false, max: 4}, rebuilds: 3, ...options}

 function track(info: Info, signal: AbortSignal, ok: (extra: Partial<Approval>) => void, bad: (error: Error) => void) {
  const call: Call = {
   ...info,
   open: true,
   pass(extra = {}) {
    assert.equal(call.open, true, `${info.kind} ${info.runs.join(',')} is not open`)
    call.open = false
    const approval = {reviewer: extra.reviewer ?? 'reviewer-1', role: extra.reviewerRole ?? 'Reviewer', main: extra.reviewerMain ?? false}
    log.push({op: `${info.kind}-passed`, tip: info.tip, base: info.base, scope: info.scope, runs: info.runs, ...(info.kind === 'review' ? approval : {})})
    ok(extra)
   },
   fail(message = 'failed') {
    assert.equal(call.open, true, `${info.kind} ${info.runs.join(',')} is not open`)
    call.open = false
    log.push({op: `${info.kind}-failed`, tip: info.tip, base: info.base, scope: info.scope, runs: info.runs})
    bad(new Error(message))
   }
  }
  const abort = () => {
   if (!call.open) return
   call.open = false
   log.push({op: `${info.kind}-aborted`, tip: info.tip, scope: info.scope, runs: info.runs})
   bad(new Error('aborted'))
  }
  calls.push(call)
  log.push({op: info.kind, tip: info.tip, base: info.base, scope: info.scope, runs: info.runs, floor: info.floor})
  if (info.kind === 'review') state.reviews = Math.max(state.reviews, calls.filter(c => c.kind === 'review' && c.open).length)
  if (signal.aborted) abort()
  else signal.addEventListener('abort', abort, {once: true})
 }

 const ports: TrainPorts<Run> = {
  facts: r => ({run: r.id, task: `task-${r.id}`, target: 'main', mode: 'verified', scope: '', depends: []}),
  floor: r => r.floor ?? '',
  async lock<T>(work: () => Promise<T>): Promise<T> {
   state.depth += 1
   state.deepest = Math.max(state.deepest, state.depth)
   try {
    return await work()
   } finally {
    state.depth -= 1
   }
  },
  head: () => ({...git}),
  stage(r, onto) {
   log.push({op: 'stage', run: r.id, onto})
   const step = script.get(r.id)?.shift()
   if (step === 'conflict') return {status: 'conflict'}
   if (step === 'unchanged') return {status: 'unchanged'}
   if (step === 'covered') return {status: 'covered'}
   state.next += 1
   const candidate = hex(state.next)
   const base = onto ?? git.head
   parents.set(candidate, base)
   candidates.set(r.id, [...(candidates.get(r.id) ?? []), candidate])
   return {status: 'staged', candidate, base, files: r.files ?? [`src/${r.id}.ts`]}
  },
  check(tip, runs, signal) {
   const {promise, resolve, reject} = Promise.withResolvers<void>()
   const info: Info = {kind: 'check', tip, base: parents.get(tip) ?? '', scope: '', floor: '', runs: runs.map(r => r.id)}
   track(info, signal, () => resolve(), reject)
   return promise
  },
  review(request, signal) {
   const {promise, resolve, reject} = Promise.withResolvers<Approval>()
   const info: Info = {kind: 'review', tip: request.target, base: request.base, scope: request.scope, floor: request.floor, runs: request.runs.map(r => r.id)}
   track(info, signal, extra => resolve({reviewer: 'reviewer-1', reviewerRole: 'Reviewer', reviewerMain: false, effort: 'max', ...extra}), reject)
   return promise
  },
  unchanged: () => undefined,
  advance(target) {
   if (state.race) {
    // Someone else moves the target between the read and the advance.
    state.race = false
    git.head = LATER
   }
   if (git.head !== target.base) {
    log.push({op: 'advance-refused', ...target})
    throw Object.assign(new Error('The target moved'), {code: 'BASE_MOVED'})
   }
   git.head = target.tip
   log.push({op: 'advance', ...target})
  },
  settle(r, merge) {
   log.push({op: 'settle', run: r.id, tip: merge.tip, base: merge.base})
  },
  publish(target) {
   log.push({op: 'publish', ...target})
   if (state.publishFailures > 0) {
    state.publishFailures -= 1
    throw new Error('push rejected')
   }
  },
  report(r, event) {
   events.push({run: r.id, event})
  }
 }
 const train = integrationTrain(ports, () => settings)

 const next = (kind: Call['kind'], runs: string[], scope = kind === 'check' ? '' : 'member') =>
  find(() => calls.find(c => c.open && c.kind === kind && c.scope === scope && c.runs.join() === runs.join()), `${kind} ${scope} ${runs.join(',')}`)
 const pass = async (kind: Call['kind'], runs: string[], scope?: string) => (await next(kind, runs, scope)).pass()
 const fail = async (kind: Call['kind'], runs: string[], message: string) => (await next(kind, runs)).fail(message)
 const open = (kind?: Call['kind']) => calls.filter(c => c.open && (kind === undefined || c.kind === kind))
 const count = (op: string) => log.filter(e => e.op === op).length
 const merge = (id: string, index = 0) => candidates.get(id)?.[index] ?? ''
 const advances = () => log.filter(e => e.op === 'advance').map(e => ({base: e.base, tip: e.tip}))
 const waits = (id: string) => events.flatMap(({run: owner, event}) => (owner === id && event.kind === 'wait' ? [event.wait] : []))
 const phases = (id: string) => events.flatMap(({run: owner, event}) => (owner === id && event.kind === 'phase' ? [event.label] : []))
 return {git, log, calls, parents, script, state, train, next, pass, fail, open, count, merge, advances, waits, phases}
}

type Harness = ReturnType<typeof harness>

// Every recorded advance follows a passed check and independent approvals bound to exactly that tip and base, and each tip is published once.
function audit(h: Harness) {
 for (const [index, entry] of h.log.entries()) {
  if (entry.op !== 'advance') continue
  const before = h.log.slice(0, index)
  const tip = entry.tip ?? ''
  assert.ok(
   before.some(e => e.op === 'check-passed' && e.tip === tip),
   `advance to ${tip} without a passed check`
  )
  const approved = before.filter(
   e => e.op === 'review-passed' && e.tip === tip && e.role === 'Reviewer' && e.main === false && !(e.runs ?? []).includes(e.reviewer ?? '')
  )
  assert.ok(
   approved.some(e => e.scope === 'member' && e.base === h.parents.get(tip)),
   `advance to ${tip} without an approved member review`
  )
  if (before.some(e => e.op === 'review' && e.scope === 'batch' && e.tip === tip)) {
   assert.ok(
    approved.some(e => e.scope === 'batch' && e.base === entry.base),
    `advance to ${tip} without an approved batch review`
   )
  }
 }
 const published = h.log.filter(e => e.op === 'publish').map(e => e.tip)
 assert.equal(new Set(published).size, published.length, 'a tip was published twice')
 assert.deepEqual(
  published,
  h.advances().map(a => a.tip)
 )
 assert.ok(h.state.deepest <= 1, 'lock() sections overlapped')
}

async function settled(h: Harness) {
 await h.train.idle()
 assert.equal(h.train.size(), 0)
 assert.equal(h.open().length, 0)
 audit(h)
}

test('parallel 1 without batching stages, checks, reviews and advances one member after another', async () => {
 const h = harness()
 const [a, b, c] = ['a', 'b', 'c'].map(id => run(id))
 const outcomes = [a, b, c].map(r => h.train.submit(r))
 await h.next('check', ['a'])
 assert.equal(h.train.size(), 3)
 assert.equal(h.train.position(a), null)
 assert.equal(h.train.position(b), 1)
 assert.equal(h.train.position(c), 2)
 assert.ok(h.waits('c').some(wait => wait?.reason === 'integration-queue' && wait.position === 2 && wait.of === 2))
 for (const id of ['a', 'b', 'c']) {
  const check = await h.next('check', [id])
  assert.equal(h.open().length, 1)
  check.pass()
  const review = await h.next('review', [id])
  assert.equal(h.open().length, 1)
  review.pass()
 }
 assert.deepEqual((await Promise.all(outcomes)).map(kindOf), ['merged', 'merged', 'merged'])
 const steps = h.log
  .filter(e => ['stage', 'check', 'review', 'advance'].includes(e.op))
  .map(e => `${e.op} ${e.op === 'advance' ? e.tip : (e.run ?? e.runs?.join())}`)
 assert.deepEqual(steps, [
  'stage a',
  'check a',
  'review a',
  `advance ${h.merge('a')}`,
  'stage b',
  'check b',
  'review b',
  `advance ${h.merge('b')}`,
  'stage c',
  'check c',
  'review c',
  `advance ${h.merge('c')}`
 ])
 assert.deepEqual(h.advances(), [
  {base: BASE, tip: h.merge('a')},
  {base: h.merge('a'), tip: h.merge('b')},
  {base: h.merge('b'), tip: h.merge('c')}
 ])
 assert.equal(h.git.head, h.merge('c'))
 await settled(h)
})

test("mode 'each' with parallel 3 keeps three reviews open, never four, and advances in queue order", async () => {
 const h = harness({parallel: 3})
 const outcomes = ['a', 'b', 'c', 'd'].map(id => h.train.submit(run(id)))
 for (const id of ['a', 'b', 'c']) await h.pass('check', [id])
 const ra = await h.next('review', ['a'])
 const rb = await h.next('review', ['b'])
 const rc = await h.next('review', ['c'])
 assert.equal(h.open('review').length, 3)
 assert.equal(h.train.position(run('d')), 1)
 assert.ok(h.waits('d').some(wait => wait?.reason === 'integration-queue' && wait.position === 1 && wait.of === 1))
 // The last review finishes first: nothing may land before a.
 rc.pass()
 await flush()
 assert.equal(h.count('advance'), 0)
 ra.pass()
 await until(() => h.count('advance') === 1, 'a lands')
 assert.equal(rb.open, true)
 rb.pass()
 await until(() => h.count('advance') === 2, 'b and c land')
 await h.pass('check', ['d'])
 await h.pass('review', ['d'])
 assert.deepEqual((await Promise.all(outcomes)).map(kindOf), ['merged', 'merged', 'merged', 'merged'])
 assert.deepEqual(h.advances(), [
  {base: BASE, tip: h.merge('a')},
  {base: h.merge('a'), tip: h.merge('c')},
  {base: h.merge('c'), tip: h.merge('d')}
 ])
 assert.deepEqual(
  h.log.filter(e => e.op === 'settle').map(e => e.run),
  ['a', 'b', 'c', 'd']
 )
 assert.equal(h.state.reviews, 3)
 await settled(h)
})

test('a strict prefix lands while a later review is pending', async () => {
 const h = harness({parallel: 2})
 const outcomes = ['a', 'b'].map(id => h.train.submit(run(id)))
 await h.pass('check', ['a'])
 await h.pass('check', ['b'])
 const rb = await h.next('review', ['b'])
 await h.pass('review', ['a'])
 const merged = await outcomes[0]
 assert.equal(kindOf(merged), 'merged')
 assert.equal(h.git.head, h.merge('a'))
 assert.equal(rb.open, true)
 assert.deepEqual(h.advances(), [{base: BASE, tip: h.merge('a')}])
 rb.pass()
 assert.equal(kindOf(await outcomes[1]), 'merged')
 assert.deepEqual(h.advances()[1], {base: h.merge('a'), tip: h.merge('b')})
 await settled(h)
})

test("mode 'tip' runs one check, the member reviews and one batch review, then one advance and one publish", async () => {
 const h = harness({parallel: 2, batch: {enabled: true, max: 4}})
 const outcomes = [run('a'), run('b', {floor: 'xhigh'}), run('c')].map(r => h.train.submit(r))
 const check = await h.next('check', ['a', 'b', 'c'])
 assert.equal(check.tip, h.merge('c'))
 await flush()
 assert.equal(h.calls.filter(c => c.kind === 'review').length, 0, 'no review before the tip check passed')
 check.pass()
 const ra = await h.next('review', ['a'])
 const rb = await h.next('review', ['b'])
 await flush()
 assert.equal(h.open('review').length, 2)
 assert.ok(h.waits('c').some(wait => wait?.reason === 'review-slot'))
 assert.equal(rb.floor, 'xhigh')
 assert.equal(rb.base, h.merge('a'))
 ra.pass()
 const rc = await h.next('review', ['c'])
 rb.pass({effort: 'xhigh'})
 const batch = await h.next('review', ['a', 'b', 'c'], 'batch')
 // The sensitive member raises the review of the batch as a whole.
 assert.equal(batch.floor, 'xhigh')
 assert.equal(batch.base, BASE)
 assert.equal(batch.tip, h.merge('c'))
 rc.pass()
 await flush()
 assert.equal(h.count('advance'), 0, 'no advance without the batch review')
 batch.pass()
 assert.deepEqual((await Promise.all(outcomes)).map(kindOf), ['merged', 'merged', 'merged'])
 assert.equal(h.count('check'), 1)
 assert.equal(h.count('review'), 4)
 assert.equal(h.state.reviews, 2)
 assert.deepEqual(h.advances(), [{base: BASE, tip: h.merge('c')}])
 assert.equal(h.count('publish'), 1)
 await settled(h)
})

test('a failed tip check of four splits, lands the three good members and rejects the culprit', async () => {
 const h = harness({parallel: 4, batch: {enabled: true, max: 4}})
 const outcomes = ['a', 'b', 'c', 'd'].map(id => h.train.submit(run(id)))
 await h.fail('check', ['a', 'b', 'c', 'd'], 'd breaks the build')
 await h.pass('check', ['a', 'b'])
 await h.pass('review', ['a'])
 await h.pass('review', ['b'])
 await h.pass('review', ['a', 'b'], 'batch')
 await h.fail('check', ['c', 'd'], 'd breaks the build')
 await h.pass('check', ['c'])
 await h.pass('review', ['c'])
 await h.fail('check', ['d'], 'd breaks the build')
 const results = await Promise.all(outcomes)
 assert.deepEqual(results.map(kindOf), ['merged', 'merged', 'merged', 'check'])
 assert.match(messageOf(results[3]), /d breaks the build/)
 assert.equal(h.calls.filter(c => c.kind === 'review' && c.runs.includes('d')).length, 0, 'a failed tree is never reviewed')
 assert.deepEqual(h.advances(), [
  {base: BASE, tip: h.merge('b', 1)},
  {base: h.merge('b', 1), tip: h.merge('c', 2)}
 ])
 assert.ok(h.phases('a').includes('Splitting batch'))
 await settled(h)
})

test('a rejected member review keeps the earlier approval and restages the later members', async () => {
 const h = harness({parallel: 4, batch: {enabled: true, max: 4}})
 const outcomes = ['a', 'b', 'c'].map(id => h.train.submit(run(id)))
 await h.pass('check', ['a', 'b', 'c'])
 const ra = await h.next('review', ['a'])
 const rb = await h.next('review', ['b'])
 const rc = await h.next('review', ['c'])
 const batch = await h.next('review', ['a', 'b', 'c'], 'batch')
 ra.pass()
 rb.fail('b breaks the contract')
 await until(() => !rc.open && !batch.open, 'the work of departed members is aborted')
 // Only the missing requirement of the shorter prefix runs again: a new tip check, no second review of a.
 const recheck = await h.next('check', ['a'])
 assert.equal(recheck.tip, h.merge('a'))
 recheck.pass()
 await until(() => h.count('advance') === 1, 'a lands')
 await h.pass('check', ['c'])
 await h.pass('review', ['c'])
 const results = await Promise.all(outcomes)
 assert.deepEqual(results.map(kindOf), ['merged', 'review', 'merged'])
 assert.match(messageOf(results[1]), /b breaks the contract/)
 assert.equal(h.calls.filter(c => c.kind === 'review' && c.runs.join() === 'a').length, 1)
 assert.deepEqual(
  h.log.filter(e => e.op === 'stage' && e.run === 'c').map(e => e.onto),
  [h.merge('b'), null]
 )
 assert.equal(h.parents.get(h.merge('c', 1)), h.merge('a'))
 assert.deepEqual(h.advances(), [
  {base: BASE, tip: h.merge('a')},
  {base: h.merge('a'), tip: h.merge('c', 1)}
 ])
 await settled(h)
})

test('a conflict in the head is rejected, a later conflict is retried after the round and unchanged work resolves', async () => {
 const h = harness({parallel: 4})
 h.script.set('a', ['conflict'])
 h.script.set('c', ['conflict'])
 h.script.set('u', ['unchanged'])
 const outcomes = ['a', 'b', 'c', 'u'].map(id => h.train.submit(run(id)))
 await h.pass('check', ['b'])
 await h.pass('review', ['b'])
 await h.pass('check', ['c'])
 await h.pass('review', ['c'])
 const results = await Promise.all(outcomes)
 assert.deepEqual(results.map(kindOf), ['conflict', 'merged', 'merged', 'unchanged'])
 const stages = h.log.filter(e => e.op === 'stage')
 assert.deepEqual(
  stages.map(e => [e.run, e.onto]),
  [
   ['a', null],
   ['b', null],
   ['c', h.merge('b')],
   ['u', h.merge('b')],
   ['c', null]
  ]
 )
 const retry = h.log.findIndex(e => e.op === 'stage' && e.run === 'c' && e.onto === null)
 assert.ok(retry > h.log.findIndex(e => e.op === 'advance' && e.tip === h.merge('b')), 'the conflict is retried after the round')
 await settled(h)
})

const stagesOf = (h: Harness) => h.log.filter(e => e.op === 'stage').map(e => [e.run, e.onto])

test('a member covered by the candidate ahead waits for it to land and only then ends unchanged', async () => {
 const h = harness({parallel: 2, batch: {enabled: true, max: 4}})
 h.script.set('b', ['covered', 'unchanged'])
 const outcomes = ['a', 'b'].map(id => h.train.submit(run(id)))
 await h.pass('check', ['a'])
 const review = await h.next('review', ['a'])
 await flush()
 // Not finished and not staged again while the round of a is open.
 assert.equal(h.train.size(), 2)
 assert.equal(h.train.position(run('b')), 1)
 assert.equal(h.count('stage'), 2)
 review.pass()
 assert.deepEqual((await Promise.all(outcomes)).map(kindOf), ['merged', 'unchanged'])
 assert.deepEqual(stagesOf(h), [
  ['a', null],
  ['b', h.merge('a')],
  ['b', null]
 ])
 const retry = h.log.findIndex(e => e.op === 'stage' && e.run === 'b' && e.onto === null)
 assert.ok(retry > h.log.findIndex(e => e.op === 'advance'), 'the member is staged again after the advance')
 assert.deepEqual(h.advances(), [{base: BASE, tip: h.merge('a')}])
 assert.equal(h.count('publish'), 1)
 await settled(h)
})

test('a covered member gets its own candidate, check and review when the member ahead is rejected', async () => {
 for (const enabled of [false, true]) {
  const h = harness({parallel: 2, batch: {enabled, max: 4}})
  h.script.set('b', ['covered'])
  const outcomes = ['a', 'b'].map(id => h.train.submit(run(id)))
  await h.fail('check', ['a'], 'a breaks the build')
  const check = await h.next('check', ['b'])
  assert.equal(check.tip, h.merge('b'))
  assert.equal(check.base, BASE)
  assert.equal(h.count('advance'), 0)
  check.pass()
  await h.pass('review', ['b'])
  assert.deepEqual((await Promise.all(outcomes)).map(kindOf), ['check', 'merged'])
  assert.deepEqual(stagesOf(h), [
   ['a', null],
   ['b', h.merge('a')],
   ['b', null]
  ])
  assert.deepEqual(h.advances(), [{base: BASE, tip: h.merge('b')}])
  assert.equal(h.count('publish'), 1)
  await settled(h)
 }
})

test('a covered member waits behind both halves of a split round and is staged once more', async () => {
 const h = harness({parallel: 2, batch: {enabled: true, max: 4}})
 h.script.set('c', ['covered'])
 const outcomes = ['a', 'b', 'c'].map(id => h.train.submit(run(id)))
 await h.fail('check', ['a', 'b'], 'b breaks the build')
 await h.pass('check', ['a'])
 await h.pass('review', ['a'])
 await h.fail('check', ['b'], 'b breaks the build')
 await h.pass('check', ['c'])
 await h.pass('review', ['c'])
 assert.deepEqual((await Promise.all(outcomes)).map(kindOf), ['merged', 'check', 'merged'])
 assert.deepEqual(stagesOf(h), [
  ['a', null],
  ['b', h.merge('a')],
  ['c', h.merge('b')],
  ['a', null],
  ['b', null],
  ['c', null]
 ])
 assert.deepEqual(h.advances(), [
  {base: BASE, tip: h.merge('a', 1)},
  {base: h.merge('a', 1), tip: h.merge('c')}
 ])
 await settled(h)
})

test('a covered result without a member ahead is rejected and nothing advances', async () => {
 const h = harness({parallel: 2, batch: {enabled: true, max: 4}})
 h.script.set('a', ['covered'])
 const result = await h.train.submit(run('a'))
 assert.equal(kindOf(result), 'conflict')
 assert.match(messageOf(result), /unknown result/)
 assert.deepEqual(stagesOf(h), [['a', null]])
 assert.equal(h.count('check'), 0)
 assert.equal(h.count('advance'), 0)
 assert.equal(h.count('publish'), 0)
 assert.equal(h.git.head, BASE)
 await settled(h)
})

test('a manifest change integrates alone', async () => {
 const h = harness({parallel: 2, batch: {enabled: true, max: 4}})
 const outcomes = [run('m', {files: ['package.json']}), run('x')].map(r => h.train.submit(r))
 await h.pass('check', ['m'])
 await h.pass('review', ['m'])
 await h.pass('check', ['x'])
 await h.pass('review', ['x'])
 assert.deepEqual((await Promise.all(outcomes)).map(kindOf), ['merged', 'merged'])
 assert.deepEqual(
  h.calls.filter(c => c.kind === 'check').map(c => c.runs),
  [['m'], ['x']]
 )
 assert.equal(h.calls.filter(c => c.scope === 'batch').length, 0)
 assert.deepEqual(h.advances(), [
  {base: BASE, tip: h.merge('m')},
  {base: h.merge('m'), tip: h.merge('x', 1)}
 ])
 await settled(h)
})

test('a base that moves during review causes no advance with the old evidence and a full restage, recheck and re-review', async () => {
 const h = harness({parallel: 2})
 const outcomes = ['a', 'b'].map(id => h.train.submit(run(id)))
 await h.pass('check', ['a'])
 await h.pass('check', ['b'])
 const ra = await h.next('review', ['a'])
 const rb = await h.next('review', ['b'])
 h.git.head = OTHER
 ra.pass()
 await until(() => !rb.open, 'running validations are aborted')
 const recheck = await h.next('check', ['a'])
 assert.equal(h.count('advance'), 0)
 assert.equal(recheck.tip, h.merge('a', 1))
 assert.equal(h.parents.get(recheck.tip), OTHER)
 recheck.pass()
 await h.pass('check', ['b'])
 await h.pass('review', ['a'])
 await h.pass('review', ['b'])
 const results = await Promise.all(outcomes)
 assert.deepEqual(results.map(kindOf), ['merged', 'merged'])
 assert.deepEqual(h.advances(), [
  {base: OTHER, tip: h.merge('a', 1)},
  {base: h.merge('a', 1), tip: h.merge('b', 1)}
 ])
 assert.equal(h.count('stage'), 4)
 assert.equal(h.count('check'), 4)
 assert.equal(h.count('review'), 4)
 assert.ok(h.phases('a').includes('Rebuilding candidate on a new base'))
 await settled(h)
})

test('a run moved beyond the rebuild limit is rejected as stale', async () => {
 const h = harness({rebuilds: 1})
 const outcome = h.train.submit(run('a'))
 await h.pass('check', ['a'])
 const review = await h.next('review', ['a'])
 h.git.head = OTHER
 review.pass()
 await h.pass('check', ['a'])
 // This time the target moves between the read and the advance.
 h.state.race = true
 await h.pass('review', ['a'])
 const result = await outcome
 assert.equal(kindOf(result), 'stale')
 assert.equal(h.count('advance'), 0)
 assert.equal(h.count('advance-refused'), 1)
 assert.equal(h.count('publish'), 0)
 assert.equal(h.count('stage'), 2)
 assert.equal(h.git.head, LATER)
 await settled(h)
})

test('cancel while queued and cancel while in review', async () => {
 const h = harness()
 const [a, b, c] = ['a', 'b', 'c'].map(id => run(id))
 const controller = new AbortController()
 const pa = h.train.submit(a)
 const pb = h.train.submit(b, controller.signal)
 const pc = h.train.submit(c)
 const check = await h.next('check', ['a'])
 controller.abort()
 assert.deepEqual(await pb, {status: 'cancelled'})
 assert.equal(h.train.position(b), null)
 assert.equal(h.train.position(c), 1)
 assert.equal(h.waits('b').at(-1), null)
 check.pass()
 const review = await h.next('review', ['a'])
 h.train.cancel(a)
 assert.deepEqual(await pa, {status: 'cancelled'})
 assert.equal(review.open, false)
 await h.pass('check', ['c'])
 await h.pass('review', ['c'])
 assert.equal(kindOf(await pc), 'merged')
 assert.deepEqual(h.advances(), [{base: BASE, tip: h.merge('c')}])
 assert.equal(h.log.filter(e => e.op === 'stage' && e.run === 'b').length, 0)
 await settled(h)
})

test("an approval from a member's own run, a main run or a Builder never leads to an advance", async () => {
 const h = harness({parallel: 3})
 const outcomes = ['a', 'b', 'c'].map(id => h.train.submit(run(id)))
 for (const id of ['a', 'b', 'c']) await h.pass('check', [id])
 const ra = await h.next('review', ['a'])
 const rb = await h.next('review', ['b'])
 const rc = await h.next('review', ['c'])
 rc.pass({reviewerMain: true})
 await flush()
 rb.pass({reviewer: 'builder-9', reviewerRole: 'Builder'})
 await flush()
 ra.pass({reviewer: 'a'})
 const results = await Promise.all(outcomes)
 assert.deepEqual(results.map(kindOf), ['review', 'review', 'review'])
 for (const result of results) assert.match(messageOf(result), /independent Reviewer/)
 assert.equal(h.count('advance'), 0)
 assert.equal(h.count('publish'), 0)
 assert.equal(h.git.head, BASE)
 await settled(h)
})

test('publish runs once per advanced tip and a publish failure leaves the merge in place', async () => {
 const h = harness()
 h.state.publishFailures = 1
 const pa = h.train.submit(run('a'))
 const pb = h.train.submit(run('b'))
 await h.pass('check', ['a'])
 await h.pass('review', ['a'])
 assert.deepEqual(await pa, {
  status: 'merged',
  merge: {branch: 'main', base: BASE, tip: h.merge('a'), merge: h.merge('a'), parent: BASE, files: ['src/a.ts']}
 })
 await until(() => h.phases('a').some(label => label.startsWith('Publishing failed')), 'the publish failure is reported')
 assert.equal(h.git.head, h.merge('a'))
 await h.pass('check', ['b'])
 await h.pass('review', ['b'])
 assert.equal(kindOf(await pb), 'merged')
 assert.deepEqual(
  h.log.filter(e => e.op === 'publish').map(e => e.tip),
  [h.merge('a'), h.merge('b')]
 )
 assert.equal(h.count('advance'), 2)
 const order = ['advance', 'settle', 'publish'].map(op => h.log.findIndex(e => e.op === op && e.tip === h.merge('a')))
 assert.deepEqual(
  [...order].sort((x, y) => x - y),
  order
 )
 assert.equal(h.parents.get(h.merge('b')), h.merge('a'))
 await settled(h)
})
