import {DurableObject} from 'cloudflare:workers'
import {defaults, cloud, register, target, change, check, measure} from './watch.mjs'

const actor = (env, key) => env.WATCH.getByName(key)
const directory = env => actor(env, 'registry:v1')
const watch = (env, name) => actor(env, 'watch:' + name)
const reply = (data, status = 200) => Response.json(data, {status, headers: {'Cache-Control': 'no-store'}})

// Each target has its own alarm, history, and serialized mutation queue. The
// registry only holds names and immutable Worker tags, never credentials.
export class Watch extends DurableObject {
 constructor(ctx, env) {
  super(ctx, env)
  this.store = ctx.storage
  this.sql = this.store.sql
  this.sql.exec('CREATE TABLE IF NOT EXISTS samples(at INTEGER PRIMARY KEY,ms INTEGER,code INTEGER,ok INTEGER)')
  this.tail = Promise.resolve()
 }
 enqueue(fn) {
  const task = this.tail.then(fn)
  this.tail = task.catch(() => {})
  return task
 }
 async names() {
  const entries = await this.store.list({prefix: 'worker:'})
  return [...entries.keys()].map(k => k.slice(7))
 }
 async add(t) {
  return this.enqueue(async () => {
   const saved = await this.store.get('worker:' + t.worker)
   if (saved && saved !== t.tag) throw Error('Target changed')
   await watch(this.env, t.worker).init(t)
   if (!saved) await this.store.put('worker:' + t.worker, t.tag)
  })
 }
 async remove(worker, tag) {
  return this.enqueue(async () => {
   if (defaults.some(t => t.worker === worker) || (await this.store.get('worker:' + worker)) !== tag) throw Error('Target changed')
   await watch(this.env, worker).clear()
   await this.store.delete('worker:' + worker)
  })
 }
 async clear() {
  return this.enqueue(async () => {
   await this.store.deleteAlarm()
   this.sql.exec('DELETE FROM samples')
   await this.store.delete('state')
  })
 }
 async init(t) {
  return this.enqueue(async () => {
   const s = await this.store.get('state')
   if (s && (s.tag !== t.tag || s.url !== t.url)) throw Error('Refresh target first')
   if (!s) await this.store.put('state', {...t, armedAt: Date.now()})
   if ((s || t).enabled && !(await this.store.getAlarm())) await this.store.setAlarm(Date.now() + 500)
  })
 }
 async report(summary = false) {
  const s = await this.store.get('state')
  if (!s) return null
  if (summary) return {worker: s.worker, incidents: s.incidents.slice(0, 1)}
  const {tag, binding, good, attempt, deployment, armedAt, successes, failures, outage, ...visible} = s
  const rows = this.sql.exec('SELECT * FROM samples WHERE at>=? ORDER BY at DESC LIMIT 4320', Date.now() - 86400000).toArray()
  return {...visible, samples: rows.reverse().map(r => ({...r, ok: !!r.ok}))}
 }
 async action(d) {
  return this.enqueue(async () => {
   const s = await this.store.get('state')
   if (!s) throw Error('Missing target')
   if (d.action === 'configure') {
    if (change(s, d)) this.sql.exec('DELETE FROM samples')
    await this.store.put('state', s)
    if (s.enabled) await this.store.setAlarm(Date.now() + 500)
    else await this.store.deleteAlarm()
   } else if (d.action === 'check' && s.enabled) {
    if (s.checkedAt < Date.now() - 5000) await this.tick(s)
   } else throw Error('Unsupported request')
  })
 }
 async ensureAlarm() {
  return this.enqueue(async () => {
   if ((await this.store.get('state'))?.enabled && !(await this.store.getAlarm())) await this.store.setAlarm(Date.now() + 1000)
  })
 }
 async alarm() {
  return this.enqueue(async () => {
   const s = await this.store.get('state')
   if (s?.enabled) await this.tick(s)
  })
 }
 async tick(s) {
  // Arm before I/O, so a failed request or instance restart cannot stop polling.
  await this.store.setAlarm(Date.now() + (s.autoRollback ? 20000 : 60000))
  const save = () => this.store.put('state', s)
  try {
   await check(s, {
    request: cloud(this.env),
    save,
    sample: async () => {
     const r = await measure(s, this.env)
     this.sql.exec('INSERT OR REPLACE INTO samples VALUES(?,?,?,?)', r.at, r.ms, r.code, Number(r.ok))
     this.sql.exec('DELETE FROM samples WHERE at<?', Date.now() - 86400000)
     return r
    }
   })
  } catch {
   s.error = 'Monitor could not confirm the check or build. Check permissions and deployment history.'
   s.state = 'degraded'
  }
  await save()
 }
}

async function seed(env) {
 const registry = directory(env)
 for (const d of defaults) await registry.add(target(d))
}

export default {
 async scheduled(_, env) {
  await seed(env)
  const names = await directory(env).names()
  await Promise.all(names.map(name => watch(env, name).ensureAlarm()))
 },
 async fetch(req, env) {
  const path = new URL(req.url).pathname
  const registry = directory(env)
  try {
   if (req.method === 'GET' && ['/', '/summary'].includes(path)) {
    let names = await registry.names()
    if (!names.length) {
     await seed(env)
     names = await registry.names()
    }
    const selected = new URL(req.url).searchParams.get('worker')
    if (selected) names = names.filter(name => name === selected)
    const projects = await Promise.all(names.map(name => watch(env, name).report(path === '/summary')))
    return reply({now: Date.now(), projects: projects.filter(Boolean)})
   }
   if (req.method !== 'POST') return reply({}, 405)
   const d = await req.json()
   if (path === '/register') await registry.add(await register(d, cloud(env)))
   else if (path === '/remove') await registry.remove(d.worker, d.tag)
   else if (path === '/' && (await registry.names()).includes(d.worker)) await watch(env, d.worker).action(d)
   else return reply({}, 404)
   return reply({ok: true})
  } catch {
   return reply({error: 'Check target, current settings and Cloudflare permissions, then refresh.'}, 409)
  }
 }
}
