import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import {fileURLToPath} from 'node:url'
import {main, runBenchmark} from './delivery-benchmark.mjs'

/** @typedef {import('./delivery-benchmark.mjs').BenchmarkOptions} BenchmarkOptions */
/** @typedef {import('./delivery-benchmark.mjs').PathName} PathName */
/** @typedef {import('./delivery-benchmark.mjs').Report} Report */
/** @typedef {import('./delivery-benchmark.mjs').Trace} Trace */
/** @typedef {{report: Report, traces: Map<PathName, Trace>}} Result */

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
/** @type {readonly PathName[]} */
const PATHS = ['single', 'delivery']

/**
 * @param {BenchmarkOptions} [options]
 * @returns {Promise<Result>}
 */
async function bench(options = {}) {
 /** @type {Map<PathName, Trace>} */
 const traces = new Map()
 const report = await runBenchmark({
  ...options,
  observe: (name, trace) => {
   traces.set(name, trace)
  }
 })
 return {report, traces}
}

/** @type {Promise<Result> | undefined} */
let shared
// The default run, computed once for the tests that only read it.
function standard() {
 if (shared === undefined) shared = bench()
 return shared
}

/**
 * @param {Result} result
 * @param {PathName} name
 * @returns {Trace}
 */
function traceOf(result, name) {
 const trace = result.traces.get(name)
 if (trace === undefined) throw Error('No trace for ' + name)
 return trace
}

test('two runs give the same report and the same trace', async () => {
 const first = await standard()
 const second = await bench()
 assert.deepEqual(second.report, first.report)
 assert.deepEqual([...second.traces], [...first.traces])
 assert.ok(first.report.workload.tasks >= 12)
})

test('no advance is unverified and no tip is released twice on either path', async () => {
 const result = await standard()
 assert.deepEqual(result.report.invariants, {unverifiedAdvances: 0, duplicateReleases: 0})
 for (const name of PATHS) {
  const trace = traceOf(result, name)
  assert.equal(trace.unverifiedAdvances, 0, name)
  assert.equal(trace.duplicateReleases, 0, name)
  assert.ok(trace.advances.length > 0, name)
  assert.deepEqual(
   trace.published.map(item => item.tip),
   trace.advances.map(item => item.tip),
   name
  )
 }
})

test('the 3.8 path takes less simulated time with bounded review overlap', async () => {
 const {report} = await standard()
 const {single, delivery, comparison} = report
 assert.ok(delivery.wallMs < single.wallMs, delivery.wallMs + ' is not below ' + single.wallMs)
 assert.ok(comparison.wallTimeRatio > 0 && comparison.wallTimeRatio < 1)
 assert.ok(delivery.throughputPerHour > single.throughputPerHour)
 assert.deepEqual(single.reviewOverlap, {maxConcurrent: 1, overlappedMs: 0})
 assert.ok(delivery.reviewOverlap.maxConcurrent >= 2 && delivery.reviewOverlap.maxConcurrent <= 3)
 assert.ok(delivery.reviewOverlap.overlappedMs > 0)
 for (const name of PATHS) assert.ok(report[name].queueWaitP95Ms >= report[name].queueWaitMedianMs, name)
})

test('the install cache runs one full install per lockfile', async () => {
 const {single, delivery} = (await standard()).report
 assert.equal(single.installs.hits, 0)
 assert.equal(single.installs.misses, single.installs.total)
 // The first tree and the first tree with the changed manifest.
 assert.equal(delivery.installs.misses, 2)
 assert.ok(delivery.installs.hits >= 1)
 assert.ok(delivery.installs.misses < single.installs.misses)
 assert.equal(delivery.installs.total, delivery.installs.hits + delivery.installs.misses)
})

test('cancelled and finally rejected work never reaches the branch and everything else lands once', async () => {
 const result = await standard()
 for (const name of PATHS) {
  const trace = traceOf(result, name)
  const {merged, rejected, cancelled, retries} = result.report[name]
  assert.deepEqual(trace.cancelled, ['abandoned'], name)
  assert.deepEqual(trace.rejected, ['rewrite'], name)
  assert.ok(!trace.branch.includes('abandoned') && !trace.branch.includes('rewrite'), name)
  assert.deepEqual([...trace.branch].sort(), [...trace.merges].sort(), name)
  assert.equal(new Set(trace.branch).size, trace.branch.length, name)
  assert.deepEqual({merged, rejected, cancelled}, {merged: result.report.workload.tasks - 2, rejected: 1, cancelled: 1}, name)
  // The conflict, the review that is rejected once and the change that is rejected twice each need a repair.
  assert.ok(retries >= 3, name)
  for (const task of ['theme', 'locale', 'sessions', 'dependencies']) assert.ok(trace.branch.includes(task), name + ' ' + task)
  for (const task of ['api', 'client', 'docs']) assert.ok(trace.branch.indexOf(task) > trace.branch.indexOf('contract'), name + ' ' + task)
 }
})

test('estimates are sampled on both paths', async () => {
 const {report} = await standard()
 for (const name of PATHS) {
  const {total, within, share, meanAbsErrorMs} = report[name].estimate
  assert.ok(total > 0, name)
  assert.equal(share, within / total, name)
  assert.ok(meanAbsErrorMs !== null && meanAbsErrorMs >= 0, name)
 }
})

test('the restart repeats no landed tip and resumes the rest without earlier evidence', async () => {
 const result = await standard()
 for (const name of PATHS) {
  const trace = traceOf(result, name)
  const {restartedAt, outsideAt} = trace
  assert.ok(restartedAt !== null && outsideAt !== null, name)
  const landed = trace.advances.filter(item => item.at <= restartedAt).map(item => item.tip)
  assert.ok(landed.length > 0, name)
  assert.ok(landed.length < trace.advances.length, name)
  for (const tip of landed) {
   assert.equal(trace.advances.filter(item => item.tip === tip).length, 1, name)
   assert.equal(trace.published.filter(item => item.tip === tip).length, 1, name)
  }
  const client = trace.reconciled.find(item => item.task === 'client')
  assert.deepEqual(client, {task: 'client', state: 'integration-pending', action: 'retry-merge', fresh: true}, name)
  assert.ok(
   trace.reconciled.every(item => item.fresh && item.action !== 'none'),
   name
  )
 }
})

test('without parallel review and batching the merges follow the submission order', async () => {
 const result = await bench({parallel: 1, batch: {enabled: false, max: 4}})
 assert.equal(result.report.delivery.reviewOverlap.maxConcurrent, 1)
 for (const name of PATHS) {
  const {merges, submissions, advances} = traceOf(result, name)
  // A repaired or resumed run counts from its last submission.
  const places = merges.map(task => submissions.lastIndexOf(task))
  assert.deepEqual(
   places,
   [...places].sort((a, b) => a - b),
   name
  )
  assert.equal(advances.length, merges.length, name)
 }
})

test('a broken safety rule rejects the benchmark', async () => {
 /** @param {(trace: Trace) => void} damage */
 const damaged = damage =>
  runBenchmark({
   observe: (name, trace) => {
    if (name === 'delivery') damage(trace)
   }
  })
 await assert.rejects(
  damaged(trace => {
   trace.unverifiedAdvances = 1
  }),
  /1 unverified advances on the delivery path/
 )
 await assert.rejects(
  damaged(trace => {
   trace.duplicateReleases = 1
  }),
  /1 duplicate releases on the delivery path/
 )
 await assert.rejects(
  damaged(trace => {
   trace.branch.push('abandoned')
  }),
  /change abandoned landed/
 )
 await assert.rejects(
  damaged(trace => {
   trace.branch.push('rewrite')
  }),
  /change rewrite landed/
 )
 await assert.rejects(
  damaged(trace => {
   trace.branch = trace.branch.filter(task => task !== 'panel')
  }),
  /change panel is missing/
 )
})

test('main prints the report and writes it as JSON', async t => {
 // The merge gate keeps its temporary folder inside the worktree, so the name starts with '.state' here as well.
 const dir = fs.mkdtempSync(path.join(os.tmpdir(), '.state-benchmark-'))
 try {
  const printed = t.mock.method(console, 'log', () => {})
  const file = path.join(dir, 'nested', 'delivery.json')
  assert.equal(await main(['--out', file]), 0)
  const written = fs.readFileSync(file, 'utf8')
  assert.deepEqual(JSON.parse(written), (await standard()).report)
  assert.deepEqual(
   printed.mock.calls.map(call => call.arguments),
   [[written.trimEnd()]]
  )
 } finally {
  fs.rmSync(dir, {recursive: true, force: true})
 }
})

test('main refuses tracked paths and unknown arguments before it runs anything', async t => {
 const printed = t.mock.method(console, 'log', () => {})
 const failed = t.mock.method(console, 'error', () => {})
 const manifest = path.join(ROOT, 'package.json')
 const before = fs.readFileSync(manifest, 'utf8')
 const refused = [
  manifest,
  path.join(ROOT, 'scripts', 'delivery.json'),
  // Only a folder counts, not the name of the file itself.
  path.join(ROOT, '.state.json'),
  path.join(ROOT, '.state-benchmark') + path.sep + '..' + path.sep + 'package.json',
  ROOT
 ]
 for (const file of refused) assert.equal(await main(['--out', file]), 2, file)
 assert.equal(failed.mock.callCount(), refused.length)
 for (const call of failed.mock.calls) assert.match(String(call.arguments), /refused to write inside the repository/)
 assert.equal(await main(['--out']), 2)
 assert.equal(await main(['--verbose']), 2)
 assert.equal(printed.mock.callCount(), 0)
 assert.equal(fs.readFileSync(manifest, 'utf8'), before)
 assert.ok(!fs.existsSync(path.join(ROOT, 'scripts', 'delivery.json')))
})
