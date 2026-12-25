import type {TestContext} from 'node:test'
import {controller} from '../engine/coordinator/control.ts'
import {migrate, project} from '../engine/coordinator/core.ts'
import type {RuntimeOptions, RuntimeResult} from '../engine/providers/runtime.ts'
import {remoteRequest} from '../integrations/remote/remote-bridge.mjs'
import {phone} from './phone.ts'

// A worker asks for a permission and the owner answers on the website, through the bridge and the controller. Only the
// worker and the phone are simulated.
export async function asking(t: TestContext, settings: object = {}) {
 const root = process.cwd()
 const db: any = migrate({boards: [{...project('fixture', root), ownerProject: {name: 'fixture', root}}]}, root)
 const b = db.boards[0]
 const logs: string[] = []
 const answers: [string, boolean][] = []
 let emit: RuntimeOptions['onEvent'] = () => {}
 const launch = (options: RuntimeOptions) => {
  emit = options.onEvent
  const task = Promise.withResolvers<RuntimeResult>()
  return {
   result: task.promise,
   stop: () => task.reject(Error('Stopped')),
   steer: async () => {},
   async approve(id: string, allow: boolean) {
    answers.push([id, allow])
    emit({type: 'resolved', text: 'closed', data: {id}})
   }
  }
 }
 const saved = {flushes: 0}
 const engine = {
  db,
  log: (_b: unknown, title: string, text: string) => logs.push(title + ' · ' + text),
  flush: () => saved.flushes++,
  choices: [{name: db.model, levels: ['low', 'medium', 'high', 'xhigh', 'max', 'ultra']}]
 }
 const c = controller(engine, launch)
 t.after(() => c.shutdown())
 const pc = (op: string, fields: object = {}) => c.handle({op, board: b.name, ...fields}) as Promise<any>
 const resources = {total: 1, history: [{at: 1, cpu: null, gpu: null, ram: 1}]}
 const store = {db, payload: () => JSON.stringify({resources}), log() {}, flush() {}}
 const web = (op: string, fields: object = {}): Promise<any> => remoteRequest(store, c, {op, board: b.name, ...fields})
 const allow = (changes: object = {}) => pc('remoteControl', {review: false, approvals: true, confirm: 'passkey', waitMinutes: 30, ...settings, ...changes})
 await allow()
 const {id: task} = await pc('add', {title: 'ask', profile: 'Researcher'})
 const {id} = await pc('deploy', {id: task, profile: 'Researcher'})
 const run = b.runs.find((r: any) => r.id === id)
 // Ids of requests repeat, because every worker process starts counting again.
 const ask = (action = 'npm install', data: object = {}) =>
  emit({type: 'approval', text: action, data: {id: '1', expiresAt: Date.now() + 60_000, patch: false, reason: '', folder: root, action, ...data}})
 // The website names the request it shows by its id and its end.
 const shown = () => ({id, key: '1', expiresAt: run.approvals?.at(-1)?.expiresAt ?? 0})
 const permit = (fields: object) => web('permit', {...shown(), ...fields})
 const permitStart = (fields: object = {}) => web('permitStart', {...shown(), ...fields})
 const start = async () => (await permitStart()).data.challenge as string
 const pair = async (made = phone()) => {
  const {data} = await web('pairStart')
  return web('pairFinish', {registration: made.register(data.challenge)})
 }
 const paired = async (label?: string) => {
  const made = phone(label)
  await pair(made)
  await pc('device', {id: made.id, action: 'allow'})
  return made
 }
 return {b, c, db, store, run, logs, answers, saved, pc, web, allow, ask, permit, permitStart, start, pair, paired}
}
