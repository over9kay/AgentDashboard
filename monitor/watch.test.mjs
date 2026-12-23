import test from 'node:test'
import assert from 'node:assert/strict'
import {check, change, target, register, defaults} from './watch.mjs'

/** @typedef {import('./guard.mjs').AccountRequest} AccountRequest */
/** @typedef {import('./watch.mjs').State} State */
/**
 * A request body the monitor posts; only a rollback carries versions.
 * @typedef {{versions?: unknown}} PostBody
 */
/**
 * A fake Cloudflare API for one test. account() serves it to the monitor.
 * @typedef {(path: string, method?: string, body?: PostBody) => Promise<unknown>} FakeApi
 */
/** @typedef {ReturnType<typeof setup>} Fixture */

/** @param {number} n */
const id = n => 'aaaaaaaa-0000-0000-0000-' + String(n).padStart(12, '0')
/**
 * Serves a fake account API to the monitor. As with the real client, whose results are parsed JSON,
 * each caller names the result shape it expects, which the fake cannot prove.
 * @param {FakeApi} api
 * @returns {AccountRequest}
 */
function account(api) {
 /**
  * @template Result
  * @overload
  * @param {string} path
  * @param {string} [method]
  * @param {object} [body]
  * @returns {Promise<Result>}
  */
 /**
  * @param {string} path
  * @param {string} [method]
  * @param {object} [body]
  */
 function request(path, method, body) {
  return api(path, method, body)
 }
 return request
}
function setup() {
 const now = Date.now()
 /** @param {number} offset */
 const at = offset => new Date(now + offset).toISOString()
 /**
  * @param {number} n
  * @param {number} time
  */
 const dep = (n, time, version = n) => ({
  id: id(n),
  source: 'wrangler',
  annotations: {'workers/triggered_by': 'deployment'},
  created_on: at(time),
  versions: [{version_id: id(100 + version), percentage: 100}]
 })
 const builds = [{build_trigger_metadata: {branch: 'orbit-deploy'}, build_outcome: 'success', created_on: at(-90000), stopped_on: at(-12000)}]
 const deployments = [dep(2, -20000), dep(1, -500000)]
 /** @type {State} */
 const s = {...target({...defaults[0], autoRollback: true}), armedAt: now - 600000}
 s.good = {id: id(1), version: id(101), at: now - 60000}
 /** @type {string | undefined} */
 let saved
 let posts = 0
 /** @type {{save: () => Promise<void>, request: FakeApi}} */
 const deps = {
  async save() {
   saved = s.attempt
  },
  async request(path, method, body) {
   if (path.startsWith('/builds/')) return builds
   if (method === 'POST') {
    assert.equal(saved, id(2))
    posts++
    assert.deepEqual(body?.versions, [{version_id: id(101), percentage: 100}])
    deployments.unshift(dep(3, 0, 1))
   }
   return {deployments}
  }
 }
 async function run(code = 503, count = 3) {
  for (let i = 0; i < count; i++)
   await check(s, {...deps, request: account(deps.request), sample: async () => ({at: now, ms: 0, code, ok: code === 200, reason: 'Probe result'})})
  return posts
 }
 return {s, run, builds, deployments, deps}
}

test('restores a known healthy release once, then verifies service recovery separately', async () => {
 const {s, run} = setup()
 assert.equal(await run(503, 2), 0)
 assert.equal(await run(503, 1), 1)
 assert.equal(s.state, 'pending')
 assert.equal(s.version, id(101))
 assert.equal(await run(), 1)
 await run(200, 1)
 assert.equal(s.incidents[0].kind, 'recovery')
 assert.equal(s.state, 'healthy')
})

test('ineligible releases and intermittent errors cannot trigger rollback', async () => {
 /** @type {Array<(ctx: Fixture) => unknown>} */
 const alters = [
  ({builds}) => (builds[0].build_trigger_metadata.branch = 'orbit-preview'),
  ({builds}) => (builds[0].build_outcome = 'failed'),
  ({builds}) => (builds[0].stopped_on = builds[0].created_on),
  ({deployments}) => (deployments[0].source = 'api'),
  ({s}) => (s.attempt = id(2)),
  ({s}) => (s.armedAt = Date.now()),
  ({s}) => (s.good = null),
  ({s}) => {
   if (s.good) s.good.at -= 600000
  },
  ({s}) => (s.autoRollback = false)
 ]
 for (const alter of alters) {
  const ctx = setup()
  alter(ctx)
  assert.equal(await ctx.run(), 0)
 }
 for (const code of [0, 301, 401, 404, 429, 200]) {
  const {run} = setup()
  assert.equal(await run(503, 2), 0)
  assert.equal(await run(code), 0)
  assert.equal(await run(503, 2), 0)
 }
})
test('new settings invalidate previous health, reject stale revisions and preserve target identity', () => {
 const {s} = setup()
 const patch = {revision: 1, worker: 'foreign', enabled: true, autoRollback: true, path: '/api', expect: 'ready', status: 200}
 assert.throws(() => change(s, {...patch, path: '//other.com'}))
 assert.ok(change(s, patch))
 assert.equal(s.worker, defaults[0].worker)
 assert.equal(s.good, null)
 assert.throws(() => change(s, patch))
})
test('a transferred custom domain cannot roll the old service back', async () => {
 const {s, run, deps} = setup()
 Object.assign(s, {binding: null, private: false, url: 'https://demo.example'})
 const original = deps.request
 deps.request = async (path, ...args) =>
  path.startsWith('/workers/domains?')
   ? [
      {
       service: 'another',
       enabled: true,
       environment: 'production',
       hostname: 'demo.example'
      }
     ]
   : original(path, ...args)
 assert.equal(await run(), 0)
 assert.equal(s.incidents[0].kind, 'skipped')
})
test('a newly observed version cannot immediately replace the healthy baseline', async () => {
 const {s, run} = setup()
 await run(200, 2)
 assert.equal(s.good?.id, id(1))
 assert.equal(await run(503, 3), 1)
})
test('device registration resolves public origins from verified account resources', async () => {
 const tag = 'a'.repeat(32)
 const input = {tag, worker: 'demo', repo: 'org/site', url: 'https://forged.example', autoRollback: true}
 /** @type {Record<string, unknown>} */
 const results = {
  '/workers/services/demo': {default_environment: {script: {tag}}},
  '/workers/subdomain': {subdomain: 'account'},
  '/workers/scripts/demo/subdomain': {enabled: true},
  '/workers/domains?hostname=site.example': [{hostname: 'site.example', service: 'other', enabled: true, environment: 'production'}]
 }
 const request = account(async path => results[path])
 const t = await register(input, request)
 assert.equal(t.url, 'https://demo.account.workers.dev')
 for (const d of [{domain: 'site.example'}, {worker: 'orbit-watch-private'}, {worker: 'demo-preview'}, {private: true}, {tag: 'x'}])
  await assert.rejects(register({...input, ...d}, request))
})
