import {test} from 'node:test'
import assert from 'node:assert/strict'
import {operations} from '../integrations/cloudflare/cf-ops.ts'
import {cliOps} from '../integrations/cloudflare/cf-cli-ops.ts'
import type {CF, Plan} from '../integrations/cloudflare/cloud-types.ts'

const plan = {worker: 'app', tag: 'tag', domain: 'app.example.com', autoRollback: true, trigger: 'trig'} as Plan
const build = {
 build_uuid: 'build',
 build_outcome: 'success',
 status: 'stopped',
 created_on: '2026-03-05T00:00:00Z',
 stopped_on: '2026-03-05T00:02:00Z',
 build_trigger_metadata: {branch: 'orbit-deploy', commit_hash: 'def', environment_variables: {PASSWORD: 'hidden'}}
}
const deployments = ['before', 'after'].map((id, i) => ({
 id,
 created_on: '2026-03-05T00:0' + i + ':00Z',
 versions: [{version_id: id + '-version', percentage: 100}]
}))
function mock() {
 const writes: any[] = []
 const routes: any = {
  '/builds/workers/tag/builds?per_page=50': [build],
  '/workers/scripts/app/deployments': {deployments},
  '/workers/scripts/app/secrets': [{name: 'TEST', text: 'hidden'}],
  '/workers/domains?hostname=app.example.com': [{service: 'app', hostname: plan.domain, environment: 'production', enabled: true}],
  '/builds/builds/build/logs': {
   lines: [
    [1, 'ready'],
    [2, 'Authorization: Bearer abc'],
    [3, 'ghp_hidden'],
    [4, 'API_KEY=hidden']
   ]
  }
 }
 const cf: CF = {
  account: 'test',
  tokenId: 'mock',
  async request(path, method = 'GET', body) {
   if (method !== 'GET') {
    writes.push({path, method, body})
    return {build_uuid: 'queued'}
   }
   if (!(path in routes)) throw Error('Unexpected request ' + path)
   return structuredClone(routes[path])
  }
 }
 return {cf, writes, routes}
}

test('history returns only safe build metadata and secret names', async () => {
 const {cf} = mock()
 const result = await operations(cf, plan, {action: 'history'})
 assert.deepEqual(result, {
  history: [{id: 'build', status: 'success', duration: 120, sha: 'def', branch: 'orbit-deploy', at: build.created_on}],
  secrets: ['TEST'],
  url: 'https://app.example.com',
  deployment: 'after'
 })
 assert.equal((await operations(cf, {...plan, private: true}, {action: 'history'})).url, undefined)
})
test('only workers.dev previews from successful preview builds are linked', async () => {
 const {cf, routes} = mock()
 routes['/builds/workers/tag/builds?per_page=50'] = [{...build, build_trigger_metadata: {branch: 'orbit-preview'}}]
 const config = {...plan, preview: true}
 for (const url of ['https://preview-app.account.workers.dev', 'https://preview-app.account.workers.dev.evil.test']) {
  routes['/builds/builds/build'] = {preview_url: url}
  const result = await operations(cf, config, {action: 'history'})
  assert.equal(result.history[0].url, url.endsWith('.dev') ? url : undefined)
 }
})
test('separate preview Worker merges logs and history and checks the public subdomain', async () => {
 const {cf, routes} = mock()
 const config = {...plan, preview: true, previewTag: 'second'}
 routes['/builds/workers/second/builds?per_page=50'] = [
  {...build, build_uuid: 'other', created_on: '2026-03-05T00:01:00Z', build_trigger_metadata: {branch: 'orbit-preview'}}
 ]
 routes['/workers/scripts/app-preview/subdomain'] = {enabled: true}
 routes['/workers/subdomain'] = {subdomain: 'account'}
 routes['/builds/builds/other/logs'] = {lines: [[1, 'preview ready']]}
 const result = await operations(cf, config, {action: 'history'})
 assert.deepEqual(
  result.history.map((b: any) => b.id),
  ['other', 'build']
 )
 assert.equal(result.history[0].url, 'https://app-preview.account.workers.dev')
 assert.equal(result.url, 'https://app.example.com')
 assert.equal((await operations(cf, config, {action: 'logs', id: 'other'})).logs, 'preview ready')
 routes['/workers/scripts/app-preview/subdomain'] = {enabled: false}
 assert.equal((await operations(cf, config, {action: 'history'})).history[0].url, undefined)
})
test('logs are scoped to this Worker and redact common secret formats', async () => {
 const {cf} = mock()
 await assert.rejects(operations(cf, plan, {action: 'logs', id: 'other'}), /not found/)
 const {logs} = await operations(cf, plan, {action: 'logs', id: 'build'})
 assert.match(logs, /ready/)
 assert.doesNotMatch(logs, /hidden|abc/)
})
test('secret values stay out of responses and upstream errors', async () => {
 const {cf, writes} = mock()
 const input = {action: 'secret', name: 'TEST', value: 'hidden'}
 assert.doesNotMatch(JSON.stringify(await operations(cf, plan, input)), /hidden/)
 assert.deepEqual(writes, [{method: 'PUT', path: '/workers/scripts/app/secrets', body: {type: 'secret_text', name: 'TEST', text: 'hidden'}}])
 cf.request = async () => {
  throw Error('hidden')
 }
 await assert.rejects(operations(cf, plan, input), /^Error: Cloudflare could not save the Worker secret$/)
})
test('redeploy always targets the production release branch', async () => {
 const {cf, writes} = mock()
 assert.equal((await operations(cf, plan, {action: 'redeploy', branch: 'main'})).id, 'queued')
 assert.deepEqual(writes, [{method: 'POST', path: '/builds/workers/tag/builds', body: {branch: 'orbit-deploy'}}])
})
test('CLI transport only permits known build operations and one production branch', async () => {
 const run = async (args: string[]) => args
 assert.deepEqual(await cliOps('/builds/workers/tag/builds?per_page=50', 'GET', null, run), ['builds', 'list', '--worker', 'tag', '--per-page', '50'])
 assert.deepEqual(await cliOps('/builds/builds/id/logs?cursor=a%3D', 'GET', null, run), ['builds', 'logs', 'id', '--cursor=a='])
 assert.deepEqual(await cliOps('/builds/builds/id', 'GET', null, run), ['builds', 'get', 'id'])
 assert.deepEqual(await cliOps('/builds/workers/tag/builds', 'POST', {branch: 'orbit-deploy'}, run), ['builds', 'create', 'tag', '--branch', 'orbit-deploy'])
 await assert.rejects(cliOps('/builds/workers/tag/builds', 'POST', {branch: 'main'}, run))
 await assert.rejects(cliOps('/builds/builds/--help', 'GET', null, run))
})
test('rollback stops if a newer deployment intervenes', async () => {
 const {cf, writes} = mock()
 const request = cf.request
 let reads = 0
 cf.request = async (...args) => (++reads === 2 ? {deployments: []} : request(...args))
 await assert.rejects(operations(cf, plan, {action: 'rollback'}), /changed/)
 assert.deepEqual(writes, [])
})
test('unverified domains, redirects and ordinary checks never roll back', async t => {
 const {cf, writes, routes} = mock()
 const probe = t.mock.method(globalThis, 'fetch', async (_: string, init: RequestInit) => {
  assert.equal(init.redirect, 'manual')
  return new Response(null, {status: 302})
 })
 assert.equal((await operations(cf, plan, {action: 'health'})).healthy, false)
 routes['/workers/domains?hostname=app.example.com'][0].service = 'another'
 await assert.rejects(operations(cf, plan, {action: 'health'}), /verified/)
 assert.equal(probe.mock.callCount(), 1)
 assert.deepEqual(writes, [])
})
test('legacy automatic flags cannot cause a second rollback from the PC', async t => {
 const {cf, writes} = mock()
 const probe = t.mock.method(globalThis, 'fetch', async () => new Response(null, {status: 503}))
 const result = await operations(cf, plan, {action: 'health', automatic: true, id: 'build', previousId: 'before'})
 assert.equal(probe.mock.callCount(), 1)
 assert.equal(result.healthy, false)
 assert.ok(!result.rolledBack)
 assert.deepEqual(writes, [])
})
