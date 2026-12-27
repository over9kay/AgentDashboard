import type {TestContext} from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import {remoteRequest} from '../integrations/remote/remote-bridge.mjs'
import {board, fixture, until, type Fixture} from './wiring.ts'

// The owner's website asks through the bridge, the controller answers, and Git is real. Only the workers are simulated.
export async function website(t: TestContext, options?: Fixture) {
 const made = fixture(t, options)
 const {b, c, db, build, send} = made
 b.mode = 'manual'
 b.ownerProject = {name: b.name, root: b.root}
 const resources = {total: 1, history: [{at: 1, cpu: null, gpu: null, ram: 1}]}
 const store = {db, resources: () => resources, log() {}, flush() {}}
 const web = (op: string, fields: object = {}): Promise<any> => remoteRequest(store, c, {op, board, ...fields})
 // The switches on This PC. A test starts with reviews on.
 const allow = (settings: object = {}) => send('remoteControl', {review: true, approvals: false, confirm: 'signin', waitMinutes: 30, ...settings})
 await allow()
 // Lets a worker write these files besides its own, and finishes it when asked. The change then waits for the owner.
 async function start(files: Record<string, string> = {}) {
  const {run, job} = await build('change')
  for (const [name, text] of Object.entries(files)) {
   fs.mkdirSync(path.dirname(path.join(run.dir, name)), {recursive: true})
   fs.writeFileSync(path.join(run.dir, name), text)
  }
  const finish = async () => {
   job.finish('Worked in ' + run.dir + '\nFor the owner: The page has a new button.\nDONE')
   await waiting(run)
  }
  return {run, finish}
 }
 async function change(files?: Record<string, string>) {
  const {run, finish} = await start(files)
  await finish()
  return run
 }
 return {...made, store, web, allow, start, change}
}

/** Waits until a change is ready for the owner's decision. */
export async function waiting(run: any) {
 await until(() => !run.live, 'the change to wait')
 assert.equal(run.status, 'Awaiting approval', run.result)
}
