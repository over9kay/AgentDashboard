// Opt-in only. Uses real Astra Lite turns and a disposable, non-TEMP workspace.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import {randomUUID} from 'node:crypto'
import {runAgent, type RuntimeEvent} from './engine/providers/runtime.ts'

const localAppData = process.env.LOCALAPPDATA
assert(localAppData, 'LOCALAPPDATA is required for the disposable workspace')
const parent = path.join(localAppData, 'Orbit')
fs.mkdirSync(parent, {recursive: true})
const base = fs.mkdtempSync(path.join(parent, 'runtime-test-'))
const cwd = path.join(base, 'workspace')
fs.mkdirSync(cwd)
const value = randomUUID()
fs.writeFileSync(path.join(cwd, 'probe.txt'), 'before\n')
const instructions =
 'This is a disposable local runtime test. Work in the current folder only. Do not delegate, use the desktop, publish, request escalation or contact others. '

async function probe(
 prompt: string,
 write: boolean,
 threadId?: string,
 action?: 'steer' | 'stop',
 backend: 'cli' | 'app-server' = 'app-server',
 previousTokens = 0
) {
 const events: RuntimeEvent[] = []
 let intervention: Promise<void> | undefined
 const agent = runAgent({
  cwd,
  prompt: instructions + prompt,
  model: 'gpt-6.3-astra',
  effort: 'low',
  write,
  threadId,
  backend,
  previousTokens,
  onEvent(event) {
   events.push(event)
   if (!['delta', 'outputDelta', 'limits', 'thread'].includes(event.type)) console.log(event.type, event.text.slice(0, 200))
   if (event.type === 'approval') {
    assert(event.data, 'Approval event without request data')
    void agent.approve(event.data.id, false)
   }
   if (event.type === 'command' && !intervention) {
    if (action === 'steer') intervention = agent.steer('For your final reply replace ORIGINAL with STEERED.')
    if (action === 'stop') {
     agent.stop()
     intervention = Promise.resolve()
    }
   }
  }
 })
 const timeout = setTimeout(agent.stop, 120_000)
 try {
  if (action === 'stop') {
   await assert.rejects(agent.result, /Stopped by user/)
   assert(intervention, 'No active command to interrupt')
   return
  }
  const result = await agent.result
  if (action === 'steer') {
   assert(intervention, 'No active command to steer')
   await intervention
  }
  assert(result.threadId)
  if (threadId) assert.equal(result.threadId, threadId)
  assert.equal(result.backend, backend)
  assert((result.tokens ?? 0) > 0)
  if (backend === 'app-server') assert(events.some(e => e.type === 'delta'))
  return {...result, events}
 } finally {
  clearTimeout(timeout)
 }
}

console.log('Disposable workspace', cwd)
if (process.argv.includes('--cli')) {
 const first = await probe('Remember ' + value + '. Reply only OK.', false, undefined, undefined, 'cli')
 assert(first)
 const next = await probe('Reply only with the UUID from our preceding message.', false, first.threadId, undefined, 'cli', first.tokens)
 assert(next)
 assert(next.text.includes(value))
} else {
 const first = await probe(
  'Remember the UUID ' +
   value +
   ' without writing it down. Use apply_patch to replace before with after in probe.txt. Read it back using PowerShell to verify. Reply only OK.',
  true
 )
 assert(first)
 assert.equal(fs.readFileSync(path.join(cwd, 'probe.txt'), 'utf8').trim(), 'after')
 assert(first.events.some(e => e.type === 'diff' && e.text.includes('+after')))
 assert(first.events.some(e => e.type === 'command'))
 console.log(
  'Rate limits received',
  first.events.some(e => e.type === 'limits')
 )
 const next = await probe(
  'Read probe.txt in PowerShell. Reply with the UUID you were asked to remember, then a space, then ORIGINAL.',
  false,
  first.threadId,
  'steer'
 )
 assert(next)
 assert(next.text.includes(value))
 assert(next.text.includes('STEERED'))
 await probe('Run Start-Sleep -Seconds 10 in PowerShell, then reply OK.', false, undefined, 'stop')
}
assert.deepEqual(fs.readdirSync(base), ['workspace'])
assert.deepEqual(fs.readdirSync(cwd), ['probe.txt'])
fs.unlinkSync(path.join(cwd, 'probe.txt'))
fs.rmdirSync(cwd)
fs.rmdirSync(base)
console.log('PASS')
