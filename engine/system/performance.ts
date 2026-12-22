import os from 'node:os'
import path from 'node:path'
import {spawn, type ChildProcess} from 'node:child_process'
import {createInterface} from 'node:readline'

type CpuTimes = {total: number; idle: number}
type Sample = {at: number; cpu: number | null; gpu: number | null; ram: number}
type Counter = {name: string; value: number}
const percent = (value: number) => Math.round(Math.min(100, Math.max(0, value)) * 10) / 10

function times(): CpuTimes {
 return os.cpus().reduce(
  (a, c) => ({
   idle: a.idle + c.times.idle,
   total: a.total + Object.values(c.times).reduce((n, t) => n + t, 0)
  }),
  {total: 0, idle: 0}
 )
}
export function cpuUsage(before: CpuTimes, after: CpuTimes) {
 const elapsed = after.total - before.total,
  idle = after.idle - before.idle
 return elapsed > 0 && idle >= 0 && idle <= elapsed ? percent(100 * (1 - idle / elapsed)) : null
}

// Each counter represents one process on one engine. Engines execute concurrently.
export function gpuUsage(rows: Counter[]) {
 const engines = new Map<string, number>()
 for (const {name, value} of rows) {
  if (!Number.isFinite(value) || value < 0) continue
  const key = /^pid_\d+_(luid_0x[\da-f]+_0x[\da-f]+_phys_\d+_eng_\d+)_engtype_/i.exec(name)?.[1]?.toLowerCase()
  if (key) engines.set(key, (engines.get(key) ?? 0) + value)
 }
 return engines.size ? percent(Math.max(...engines.values())) : null
}

// Reuse a single counter query. The parent check also covers abrupt server exits.
const command = String.raw`
$owner=Get-Process -Id ${process.pid} -ErrorAction Stop
Get-Counter '\GPU Engine(*)\Utilization Percentage' -SampleInterval 2 -Continuous -ErrorAction SilentlyContinue | ForEach-Object {
 if($owner.HasExited){exit}
 $rows=foreach($s in $_.CounterSamples){
  if($s.Status -in 0,1){@{name=$s.InstanceName;value=$s.CookedValue}}
 }
 [Console]::WriteLine((ConvertTo-Json -Compress -Depth 3 -InputObject @{at=[DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds();rows=@($rows)}))
}`

export function freshGpu(at: number, value: number | null, now: number) {
 return now >= at && now - at <= 5000 ? value : null
}
function gpuMonitor() {
 let child: ChildProcess | undefined,
  last = 0,
  retry = 0,
  value: number | null = null
 function stop() {
  child?.kill()
  child = undefined
  value = null
 }
 function read(now: number, active: boolean) {
  if (process.platform !== 'win32') return null
  if (!active) {
   stop()
   return null
  }
  if (child && now - last > 15000) {
   stop()
   retry = now + 30000
  }
  if (!child && now >= retry) {
   const exe = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
   const worker = spawn(exe, ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', command], {windowsHide: true, stdio: ['ignore', 'pipe', 'ignore']})
   child = worker
   last = now
   function ended() {
    if (child !== worker) return
    child = undefined
    value = null
    retry = Date.now() + 30000
   }
   worker.once('error', ended)
   worker.once('close', ended)
   createInterface({input: worker.stdout}).on('line', line => {
    if (child !== worker) return
    try {
     const data = JSON.parse(line)
     if (!Number.isFinite(data.at)) return
     value = gpuUsage(data.rows)
     last = data.at
    } catch {
     value = null
    }
   })
  }
  return freshGpu(last, value, now)
 }
 return {read, stop}
}

export function appendSample(history: Sample[], sample: Sample) {
 const last = history.at(-1)
 if (last && sample.at <= last.at) history.length = 0
 history.push(sample)
 while (history[0].at < sample.at - 60000 || history.length > 31) history.shift()
}

export function performanceSampler() {
 const gpu = gpuMonitor(),
  history: Sample[] = []
 let prior = times(),
  activeUntil = 0
 const used = () => os.totalmem() - os.freemem()
 appendSample(history, {at: Date.now(), cpu: null, gpu: null, ram: used()})
 function sample(active: boolean) {
  const at = Date.now(),
   current = times()
  appendSample(history, {at, cpu: cpuUsage(prior, current), gpu: gpu.read(at, active || at < activeUntil), ram: used()})
  prior = current
 }
 function snapshot() {
  activeUntil = Date.now() + 65000
  return {...history.at(-1), history, total: os.totalmem(), rss: process.memoryUsage().rss}
 }
 return {sample, snapshot, close: gpu.stop}
}
