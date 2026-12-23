import test from 'node:test'
import assert from 'node:assert/strict'
import {setup} from '../integrations/cloudflare/cf-setup.ts'
import {cliConfigure} from '../integrations/cloudflare/cf-cli-setup.ts'
import type {CF, Plan} from '../integrations/cloudflare/cloud-types.ts'

const plan: Plan = {
 repo: 'team/app',
 worker: 'demo',
 existing: false,
 domain: '',
 private: false,
 build: 'npm run build',
 deploy: 'npx wrangler deploy',
 root: '/',
 template: '',
 autoRollback: false,
 preview: false
}
const github = async () => ({full_name: 'team/app', owner: {login: 'team', id: 10}, id: 11, name: 'app'})
function fixture() {
 const workers: any[] = [],
  triggers: any[] = [],
  domains: any[] = [],
  dns: any[] = [],
  writes: string[] = []
 let connection: any
 const cf: CF = {
  account: 'account',
  tokenId: 'selected',
  async request(path, method = 'GET', body) {
   if (method !== 'GET') writes.push(method + ' ' + path)
   if (path.startsWith('/workers/workers?')) return {result: workers}
   if (path.startsWith('/builds/tokens?'))
    return path.endsWith('page=1') ? {result: [{build_token_uuid: 'other'}], result_info: {total_pages: 2}} : {result: [{build_token_uuid: 'selected'}]}
   if (path === '/builds/repos/connections') {
    connection = {...body, repo_connection_uuid: 'connection'}
    return connection
   }
   if (path === '/workers/workers') {
    workers.push({...body, id: workers.length ? 'preview-tag' : 'tag', references: {domains: []}})
    return workers.at(-1)
   }
   if (path === '/builds/workers/tag/triggers') return triggers
   if (path === '/builds/triggers') {
    triggers.push({...body, trigger_uuid: 'trigger-' + triggers.length, repo_connection: connection})
    return triggers.at(-1)
   }
   if (path.startsWith('/workers/domains?')) return domains
   if (path.startsWith('/zones?'))
    return path.endsWith('name=example.com') ? [{id: 'zone', name: 'example.com', account: {id: 'account'}, status: 'active'}] : []
   if (path.startsWith('/zones/zone/dns_records?')) return dns
   if (path === '/workers/domains') {
    domains.push({...body, enabled: true})
    return domains[0]
   }
   throw Error('unexpected path ' + path)
  }
 }
 return {cf, workers, triggers, domains, dns, writes, run: (patch: Partial<Plan> = {}, apply = true) => setup(cf, {...plan, ...patch}, apply, github)}
}

test('inspection performs no writes, setup uses the selected token and repository, repetition is idempotent', async () => {
 const {run, writes, triggers} = fixture()
 assert.equal((await run({}, false)).connected, false)
 assert.deepEqual(writes, [])
 const result = await run({preview: true})
 assert.equal(result.connected, true, result.message)
 assert.equal(result.tag, 'tag')
 assert.equal(result.trigger, 'trigger-0')
 assert.deepEqual(
  triggers.map(t => t.branch_includes),
  [['orbit-deploy'], ['orbit-preview']]
 )
 assert.equal(triggers[1].deploy_command, 'npx wrangler versions upload')
 assert.equal(triggers[0].build_token_uuid, 'selected')
 assert.equal(triggers[0].repo_connection.repo_id, '11')
 assert.equal(triggers[0].repo_connection.provider_account_id, '10')
 writes.length = 0
 assert.equal((await run({preview: true, existing: true})).connected, true)
 assert.deepEqual(writes, [])
})
test('duplicate, wildcard, wrong repository and incompatible settings block setup', async () => {
 for (const change of [{branch_includes: ['orbit-*']}, {repo_connection: {repo_id: '12'}}, {build_command: 'other'}, {path_excludes: ['src/*']}, null]) {
  const {run, triggers, writes} = fixture()
  await run()
  if (change) Object.assign(triggers[0], change)
  else triggers.push(triggers[0])
  writes.length = 0
  assert.match((await run({existing: true})).message, /conflicting/)
  assert.deepEqual(writes, [])
 }
})
test('existing Worker requires explicit selection and private setup blocks public access', async () => {
 const {run, workers, writes} = fixture()
 assert.equal((await run({private: true, preview: true})).connected, false)
 assert.equal((await run({private: true, domain: 'test.example.com'})).connected, false)
 assert.deepEqual(writes, [])
 assert.equal((await run({private: true})).connected, true)
 assert.deepEqual(workers[0].subdomain, {enabled: false, previews_enabled: false})
 workers[0].subdomain.enabled = true
 writes.length = 0
 assert.equal((await run({private: true, existing: true})).connected, false)
 assert.equal((await run({preview: true})).connected, false)
 assert.deepEqual(writes, [])
})
test('domain is attached once, existing DNS and domain ownership conflicts prevent writes', async () => {
 const {run, domains, dns, writes} = fixture()
 const domain = 'demo.example.com'
 domains.push({hostname: domain, service: 'someone-else', enabled: true})
 assert.match((await run({domain})).message, /reserved/)
 domains.pop()
 dns.push({type: 'A'})
 assert.match((await run({domain})).message, /DNS/)
 dns.pop()
 assert.deepEqual(writes, [])
 assert.equal((await run({domain})).url, 'https://' + domain)
 assert.equal((await run({domain, existing: true})).connected, true)
 assert.equal(writes.filter(w => w === 'PUT /workers/domains').length, 1)
})
test('missing tokens and GitHub permissions fail safely without creating a Worker', async () => {
 const {cf, run, writes, workers} = fixture()
 cf.tokenId = ''
 assert.match((await run()).message, /token/)
 cf.tokenId = 'selected'
 const denied = await setup(cf, plan, true, async () => {
  throw Error('sensitive')
 })
 assert.equal(denied.connected, false)
 assert.doesNotMatch(denied.message, /sensitive/)
 assert.deepEqual(writes, [])
 const request = cf.request
 cf.request = async (...args) => {
  if (args[0] === '/builds/repos/connections') throw Error('sensitive')
  return request(...args)
 }
 const result = await run()
 assert.ok(result.githubUrl)
 assert.doesNotMatch(JSON.stringify(result), /sensitive/)
 assert.deepEqual(workers, [])
})
test('a generated custom domain binds on first deployment and still checks for conflicts on release', async () => {
 const {run, dns, writes} = fixture()
 const p = {domain: 'app.example.com', deploy: 'printf ' + JSON.stringify({pattern: 'app.example.com', custom_domain: true})}
 assert.equal((await run(p)).connected, true)
 assert.equal(writes.includes('PUT /workers/domains'), false)
 assert.equal((await run({...p, existing: true}, false)).connected, true)
 dns.push({type: 'A'})
 assert.equal((await run({...p, existing: true}, false)).connected, false)
})
test('concurrent setup cannot create duplicate triggers', async () => {
 const {run, triggers} = fixture()
 const results = await Promise.all([run(), run()])
 assert.equal(results.filter(r => r.connected).length, 1)
 assert.equal(triggers.length, 1)
})

test('CLI configuration keeps preview builds on a separate Worker and never rewrites another branch', async () => {
 const {cf, workers, writes} = fixture()
 const configs = new Map<string, any>()
 const run = async (args: string[]) => {
  const command = args.slice(0, 3).join(' '),
   tag = args[3],
   last = args.at(-1)
  // Only an empty argument list has no last entry, and no command below matches one.
  if (last === undefined) throw Error('unexpected CLI command')
  if (command === 'builds tokens list') return [{build_token_uuid: 'selected'}]
  if (command === 'builds repos connections') return {...JSON.parse(last), repo_connection_uuid: 'id'}
  if (command === 'builds workers get') {
   if (!configs.has(tag)) throw Object.assign(Error('no config'), {code: 12040})
   return configs.get(tag)
  }
  if (command === 'builds workers create') {
   configs.set(tag, {...JSON.parse(last), script_tag: tag, auto_build_enabled: true})
   writes.push(command)
   return configs.get(tag)
  }
  throw Error('unexpected CLI command')
 }
 const p = {...plan, preview: true, previewDeploy: 'npx wrangler deploy --name demo-preview'}
 const configure = (apply: boolean) => cliConfigure(cf, p, apply, run, github)
 assert.equal((await configure(false)).ready, true)
 assert.deepEqual(writes, [])
 const result = await configure(true)
 assert.equal(result.connected, true, result.message)
 assert.equal(result.previewTag, 'preview-tag')
 assert.equal(configs.get('tag').git_repository.branch, 'orbit-deploy')
 assert.equal(configs.get('preview-tag').git_repository.branch, 'orbit-preview')
 assert.equal(configs.get('preview-tag').production_settings.deploy_command, p.previewDeploy)
 assert.equal(configs.get('preview-tag').previews_enabled, false)
 assert.equal(workers[1].name, 'demo-preview')
 assert.equal(workers[1].subdomain.enabled, true)
 writes.length = 0
 assert.equal((await configure(true)).connected, true)
 configs.get('tag').git_repository.branch = 'main'
 assert.equal((await configure(true)).connected, false)
 assert.deepEqual(writes, [])
})
