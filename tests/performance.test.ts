import test from 'node:test'
import assert from 'node:assert/strict'
import {appendSample, cpuUsage, freshGpu, gpuUsage, performanceSampler} from '../engine/system/performance.ts'

// The sample list appendSample keeps.
type History = Parameters<typeof appendSample>[0]

test('CPU is measured over a valid interval', () => {
 const start = {total: 10, idle: 5}
 assert.equal(cpuUsage(start, start), null)
 assert.equal(cpuUsage(start, {total: 110, idle: 35}), 70)
 assert.equal(cpuUsage(start, {total: 110, idle: 105}), 0)
 assert.equal(cpuUsage(start, {total: 15, idle: 3}), null)
})
test('GPU sums process time only on the same physical adapter and engine', () => {
 const row = (pid: number, value: number, luid = 1, phys = 0, engine = 0) => ({
  name: `pid_${pid}_luid_0x00000000_0x000103d${luid}_phys_${phys}_eng_${engine}_engtype_3D`,
  value
 })
 assert.equal(gpuUsage([row(1, 21.2), row(2, 15.3), row(1, 29, 2), row(1, 25, 1, 1), row(1, 31, 1, 0, 1)]), 36.5)
 assert.equal(gpuUsage([row(1, 99), row(2, 2)]), 100)
 assert.equal(gpuUsage([row(1, 0)]), 0)
 assert.equal(gpuUsage([row(1, NaN), row(2, -1), {name: 'invalid', value: 100}]), null)
 assert.equal(gpuUsage([]), null)
 assert.equal(freshGpu(1000, 30, 4500), 30)
 assert.equal(freshGpu(1000, 30, 7000), null)
})
test('history retains one minute and clears on clock rollback', () => {
 const history: History = []
 for (let at = 0; at <= 120000; at += 2000) appendSample(history, {at, cpu: null, gpu: null, ram: 100})
 assert.equal(history.length, 31)
 assert.equal(history[0].at, 60000)
 appendSample(history, {at: 200000, cpu: 25, gpu: null, ram: 120})
 assert.equal(history.length, 1)
 appendSample(history, {at: 100, cpu: 30, gpu: null, ram: 150})
 assert.equal(history.length, 1)
})
test('initial snapshot exposes memory and no fabricated percentages', () => {
 const sampler = performanceSampler()
 try {
  const s = sampler.snapshot()
  assert.ok(typeof s.ram === 'number', 'the snapshot reports memory in use')
  assert.ok(s.total >= s.ram && s.ram > 0 && s.rss > 0)
  assert.equal(s.cpu, null)
  assert.equal(s.gpu, null)
  assert.deepEqual(s.history, [{at: s.at, cpu: null, gpu: null, ram: s.ram}])
 } finally {
  sampler.close()
 }
})
