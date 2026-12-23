import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync, writeFileSync, mkdirSync, rmSync} from 'node:fs'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {detect} from '../integrations/cloudflare/cloud-detect.ts'
import {manager, release} from '../integrations/cloudflare/cloud.ts'
import type {Plan} from '../integrations/cloudflare/cloud-types.ts'
import {validWorkspaceAction} from '../src/shared/orbit-actions.js'
const request = {op: 'cloud', board: 'demo'}
const options = {template: 'website', worker: 'demo', private: false, existing: false, domain: '', preview: true, autoRollback: true}
const target = {url: 'https://github.com/team/site', branch: 'main'}
function fixture(t: any) {
 const root = mkdtempSync(join(tmpdir(), 'orbit-cloud-'))
 t.after(() => rmSync(root, {recursive: true, force: true}))
 writeFileSync(join(root, 'package.json'), JSON.stringify({scripts: {build: 'vite build', test: 'node --test'}, devDependencies: {vite: '*'}}))
 return root
}
test('deployment commands are derived and never accepted from Studio', () => {
 const d = {...request, action: 'setup', ...options}
 assert.ok(validWorkspaceAction(d))
 for (const fields of [{deploy: 'echo'}, {private: true}, {root: 'x'}, {worker: '../x'}, {domain: 'x.com/route'}, {repo: 'a/b'}, {tag: '123'}])
  assert.equal(validWorkspaceAction({...d, ...fields}), false)
 assert.equal(validWorkspaceAction({...request, action: 'health', automatic: true}), false)
 assert.equal(validWorkspaceAction({...request, action: 'logs', id: '--help'}), false)
})
test('public and private plans isolate previews and refuse overlapping workflows', t => {
 const root = fixture(t),
  repo = 'team/site'
 const result = detect(root, repo, {...options, domain: 'demo.example.org'})
 assert.ok(result.supported)
 assert.equal(result.plan.build, 'npm run test && npm run build')
 assert.match(result.plan.deploy, /demo.example.org/)
 assert.ok(result.plan.previewDeploy)
 assert.doesNotMatch(result.plan.previewDeploy, /demo.example.org/)
 assert.match(result.plan.previewDeploy, /demo-preview/)
 assert.match(detect(root, repo, {template: 'private'}).plan.deploy, /"workers_dev":false/)
 mkdirSync(join(root, '.github/workflows'), {recursive: true})
 writeFileSync(join(root, '.github/workflows/live.yml'), 'on: [push]\nrun: wrangler deploy')
 assert.equal(detect(root, repo).supported, false)
})
test('manager registers a confirmed deployment, stores no secrets and leaves automatic checks to Cloudflare', async t => {
 const b: any = {root: fixture(t), name: 'demo', runs: [], mode: 'verified'}
 const ops: any[] = [],
  log: any[] = []
 let id = '1'
 const registrations: any[] = []
 const engine = manager(
  {
   db: {boards: [b]},
   async registerMonitor(plan: Plan) {
    registrations.push(plan.tag)
    return true
   },
   flush() {},
   log(_: unknown, _who: string, message: string) {
    log.push(message)
   }
  },
  async () => ({}),
  {
   async destination() {
    return target
   },
   async configure() {
    return {connected: true, message: 'ok', workers: [], tag: 'tag'}
   },
   async operate(_p, d) {
    if (d.action === 'secret') return {message: 'Saved'}
    ops.push({...d})
    if (d.action === 'history') return {deployment: 'dep' + id, history: [{id, status: 'success', branch: 'orbit-deploy', sha: 'abcd'}]}
    return {healthy: false, message: 'Rollback'}
   },
   release
  }
 )
 const send = (action: string, data = {}) => engine.handle(b, {...request, action, ...data})
 await send('inspect', options)
 assert.equal(b.cloudPlan, undefined)
 await send('setup', options)
 assert.equal(b.cloudPlan.tag, 'tag')
 assert.match((await send('setup', {...options, worker: 'second'})).error, /already has a production Worker/)
 await send('secret', {name: 'TEST', value: 'secret-value'})
 await engine.monitor()
 id = '2'
 await engine.monitor()
 await engine.monitor()
 assert.deepEqual(registrations, ['tag'])
 assert.deepEqual(
  ops.filter(d => d.action === 'health'),
  []
 )
 assert.equal(b.cloudAlert, '')
 assert.doesNotMatch(JSON.stringify({b, log}), /secret-value/)
})
test('manual release requires a synchronized revision and skips identical pushes', async () => {
 const sha = 'a'.repeat(40)
 const pushes: (string | undefined)[] = []
 let tip = ''
 const git = async (_root: string, ...args: string[]) => {
  if (args[0] === 'remote') return target.url
  if (args[0] === 'symbolic-ref') return 'main'
  if (args[0] === 'rev-parse') return sha
  if (args[0] === 'ls-remote') return sha + '\trefs/heads/main\n' + tip
  if (args[0] === 'push') {
   pushes.push(args.at(-1))
   tip = sha + '\trefs/heads/orbit-deploy'
  }
  return ''
 }
 await release('.', target, false, git)
 await release('.', target, false, git)
 await release('.', target, true, git)
 assert.deepEqual(pushes, [sha + ':refs/heads/orbit-deploy', sha + ':refs/heads/orbit-preview'])
})
