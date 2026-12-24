import {copyEngine} from './tests/copy-engine.mjs'
// Run after both builds, with the website checkout alongside AgentDashboard.
// Exercise the real child frame, local server and Studio shell on disposable data.
import assert from 'node:assert/strict'
import {chromium} from 'playwright-core'
import {execFileSync, fork} from 'node:child_process'
import {once} from 'node:events'
import fs from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import service from './orbit-worker.mjs'

// tests/website-fixtures.d.ts types the website checkout. It loads by file URL below, so the typecheck never compiles it.
/** @typedef {typeof import('liquidbrain-start/report.js')} ReportModule */
/** @typedef {typeof import('liquidbrain-start/orbit-view.js')} OrbitViewModule */
/**
 * A JSON-RPC request for the Nexus MCP transports. Notifications have no id.
 * @typedef {{jsonrpc: '2.0', method: string, id?: number, params?: {name: string, arguments: Record<string, unknown>}}} RpcRequest
 */

/**
 * @param {unknown} value
 * @returns {value is ReportModule}
 */
function isReportModule(value) {
 return typeof value === 'object' && value !== null && 'layout' in value && typeof value.layout === 'function'
}
/**
 * @param {unknown} value
 * @returns {value is OrbitViewModule}
 */
function isOrbitViewModule(value) {
 if (typeof value !== 'object' || value === null) return false
 return 'orbitView' in value && typeof value.orbitView === 'function' && 'orbitScript' in value && typeof value.orbitScript === 'string'
}
/** @type {unknown} */
const report = await import(new URL('../liquidbrain-start/report.js', import.meta.url).href)
/** @type {unknown} */
const view = await import(new URL('../liquidbrain-start/orbit-view.js', import.meta.url).href)
assert(isReportModule(report), '../liquidbrain-start/report.js must export layout')
assert(isOrbitViewModule(view), '../liquidbrain-start/orbit-view.js must export orbitView and orbitScript')
const {layout} = report
const {orbitView, orbitScript} = view

const origin = 'https://stats.liquidbrain.games',
 port = String(18000 + Math.floor(Math.random() * 10000)),
 local = 'http://127.0.0.1:' + port
const root = fs.mkdtempSync(join(tmpdir(), 'orbit-desktop-')),
 dir = join(root, 'AgentDashboard'),
 repo = join(root, 'Kugelbrause')
fs.mkdirSync(dir)
fs.mkdirSync(repo)
copyEngine(dir)
fs.cpSync(process.env.ORBIT_TEST_DIST || 'dist', join(dir, 'dist'), {recursive: true})
fs.cpSync('node_modules/ws', join(dir, 'node_modules/ws'), {recursive: true})
const checkout = join(root, 'LOCAL_PRIVATE_CHECKOUT'),
 name = 'Desktop sample'
fs.mkdirSync(checkout)
for (const cwd of [repo, checkout]) {
 /** @param {...string} args */
 const git = (...args) => execFileSync('git', args, {cwd, windowsHide: true})
 git('init', '-b', 'main')
 git('-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '--allow-empty', '-m', 'Initial')
 if (cwd === checkout) git('remote', 'add', 'origin', 'https://github.com/orbit-smoke/orbit-project.git')
}
fs.appendFileSync(
 join(dir, 'server.mjs'),
 "\nimport {remoteRequest} from './integrations/remote/remote-bridge.mjs'\nprocess.on('message',async msg=>process.send(await remoteRequest(store,engine,msg)))\n"
)
const child = fork('server.mjs', [], {cwd: dir, silent: true, windowsHide: true, env: {...process.env, ORBIT_PORT: port}})
let browser
try {
 // silent: true pipes both output streams.
 assert.ok(child.stdout && child.stderr)
 child.stderr.on('data', d => process.stderr.write(d))
 await Promise.race([
  once(child.stdout, 'data'),
  once(child, 'exit').then(() => {
   throw Error('Local engine failed')
  })
 ])
 const html = layout(orbitView({role: 'owner', email: 'test@example.invalid', can: () => true}, null))
 const headers = {
  'Content-Security-Policy':
   "default-src 'none'; script-src 'self'; connect-src 'self'; style-src 'self' 'unsafe-inline'; font-src 'self'; img-src 'self' data:; form-action 'self'; base-uri 'none'; frame-ancestors 'none'; frame-src 'self' " +
   local +
   '/desktop'
 }
 const wrong = await fetch(local + '/desktop/challenge', {method: 'POST', headers: {Origin: origin, 'Content-Type': 'application/json'}, body: '{}'})
 assert.equal(wrong.status, 400)
 assert.equal(wrong.headers.get('access-control-allow-origin'), null)
 const policy = (await fetch(local)).headers.get('content-security-policy')
 assert.ok(policy !== null)
 assert.match(policy, /frame-ancestors 'none'/)
 browser = await chromium.launch({channel: 'msedge', headless: true})
 const ctx = await browser.newContext({reducedMotion: 'reduce'})
 // Model the owner's permission in this disposable, intercepted browser only.
 await ctx.grantPermissions(['local-network-access'], {origin})
 let denied = false,
  expired = false,
  monitor = 0
 // The owner projection Studio serves once the frame switches to remote.
 /** @type {Record<string, unknown> | undefined} */
 let remoteBoard
 /** @type {string[]} */
 const errors = []
 /** @type {string[]} */
 const leaks = []
 await ctx.route('**/*', async route => {
  const req = route.request(),
   url = new URL(req.url()),
   path = url.pathname
  if (url.origin === local) return route.continue()
  if (url.origin !== origin) return route.abort()
  if (req.url().includes('LOCAL_PRIVATE') || req.postData()?.includes('LOCAL_PRIVATE')) leaks.push(path)
  if (path === '/orbit') return route.fulfill({contentType: 'text/html', headers, body: html})
  if (path === '/orbit/live.js') return route.fulfill({contentType: 'text/javascript', body: orbitScript.replaceAll('127.0.0.1:4782', '127.0.0.1:' + port)})
  if (path === '/orbit/desktop') {
   if (expired) return route.fulfill({status: 403, json: {}})
   if (denied) return route.fulfill({status: 503, json: {}})
   const next = once(child, 'message')
   child.send({op: 'desktop', challenge: req.postDataJSON().challenge})
   const [r] = await next
   return route.fulfill({json: r})
  }
  if (path === '/orbit/data') return route.fulfill(remoteBoard ? {json: {dashboard: remoteBoard}} : {status: 503, json: {}})
  if (path === '/orbit/monitor') {
   if (url.searchParams.has('summary')) monitor++
   return route.fulfill({json: {events: [], projects: [], now: Date.now()}})
  }
  if (path === '/') return route.fulfill({contentType: 'text/html', body: 'Signed out'})
  if (!path.startsWith('/orbit/')) return route.fulfill({status: 204})
  const result = await service.fetch(new Request(url))
  return route.fulfill({status: result.status, headers: Object.fromEntries(result.headers), body: Buffer.from(await result.arrayBuffer())})
 })
 const page = await ctx.newPage()
 page.setDefaultTimeout(14000)
 page.on('pageerror', err => errors.push(err.message))
 page.on('requestfailed', r => {
  if (r.url() === local + '/desktop') console.warn('Loopback request failed', r.failure()?.errorText)
 })
 await page.goto(origin + '/orbit')
 const frame = page.frameLocator('#orbit-frame')
 await page.locator('#orbit-frame[title="Nexus on this PC"]').waitFor()
 await frame.getByRole('button', {name: 'This PC', exact: true}).waitFor()
 const picker = frame.locator('#project')
 await picker.selectOption({label: '+ Add project'})
 const dialog = frame.getByRole('dialog')
 await dialog.getByRole('button', {name: /Import from GitHub/i}).waitFor()
 await dialog.getByRole('button', {name: /Create new project/i}).waitFor()
 await dialog.getByRole('button', {name: /Open local folder/i}).click()
 await dialog.locator('input[name=root]').fill(checkout)
 await dialog.locator('input[name=name]').fill(name)
 await dialog.getByRole('button', {name: 'Add project', exact: true}).click()
 await dialog.waitFor({state: 'hidden'})
 await picker.locator('option:checked').filter({hasText: name}).waitFor({state: 'attached'})
 assert.equal(await picker.inputValue(), name)
 await frame.locator('.rail [data-section=settings]').click()
 await frame.getByRole('heading', {name: 'Project settings'}).waitFor()
 await frame.locator('a[href="https://github.com/orbit-smoke/orbit-project"]').first().waitFor()
 // Exercise both transports on the disposable PC. Proposing and rejecting cannot start work.
 await frame.locator('#tab-connections').click()
 const inbox = frame.getByRole('region', {name: 'Proposal inbox'})
 /**
  * @param {string} label
  * @param {boolean} enabled
  */
 const toggle = async (label, enabled) => {
  const button = frame.getByRole('switch', {name: label + ' access'})
  page.once('dialog', d => d.accept())
  await button.click()
  await frame.locator('[role="switch"][aria-label="' + label + ' access"][aria-checked="' + enabled + '"]').waitFor()
 }
 /**
  * @param {string} tool
  * @param {Record<string, unknown>} [args]
  * @returns {RpcRequest}
  */
 const rpc = (tool, args = {}) => ({id: 42, jsonrpc: '2.0', method: 'tools/call', params: {name: tool, arguments: args}})
 /**
  * @param {string} client
  * @param {RpcRequest} packet
  */
 const ask = async (client, packet) => {
  const reply = once(child, 'message')
  child.send({op: 'nexusMcp', client, rpc: packet, connectionId: '00000000-0000-4000-8000-000000000001'})
  return (await reply)[0]
 }
 /**
  * @param {RpcRequest} packet
  * @param {Record<string, string>} [headers]
  */
 const stdio = (packet, headers = {}) =>
  fetch(local + '/nexus-local', {
   method: 'POST',
   headers: {'Content-Type': 'application/json', 'X-Nexus-Transport': 'stdio', ...headers},
   body: JSON.stringify(packet)
  })
 assert.equal((await stdio(rpc('nexus_projects'), {Origin: local})).status, 403)
 assert.equal((await stdio(rpc('nexus_projects'), {'X-Nexus-Transport': 'browser'})).status, 403)
 assert.equal((await stdio({method: 'notifications/initialized', jsonrpc: '2.0'})).status, 202)
 assert.equal((await ask('local', rpc('nexus_projects'))).error, 'invalid')
 await toggle('Local clients', true)
 const listed = await (await stdio(rpc('nexus_projects'))).json()
 assert.match(listed.result.content[0].text, /Desktop sample/)
 assert.doesNotMatch(listed.result.content[0].text, /LOCAL_PRIVATE|Kugelbrause/)
 await toggle('Local clients', false)
 await toggle('ChatGPT', true)
 const proposal = rpc('nexus_propose', {project: name, title: 'Check route rendering', detail: 'LOCAL_PRIVATE_PROPOSAL'})
 assert.equal((await ask('claude', proposal)).rpc.result.isError, true)
 const result = (await ask('chatgpt', proposal)).rpc.result
 assert.equal(result.isError, false)
 const {proposalId} = JSON.parse(result.content[0].text)
 await inbox.getByText('LOCAL_PRIVATE_PROPOSAL').waitFor()
 const start = rpc('nexus_start', {project: name, proposalId})
 assert.equal((await ask('chatgpt', start)).rpc.result.isError, true)
 await inbox.getByRole('button', {name: 'Reject'}).click()
 await inbox.getByText('LOCAL_PRIVATE_PROPOSAL').waitFor({state: 'hidden'})
 assert.equal((await ask('chatgpt', start)).rpc.result.isError, true)
 await toggle('ChatGPT', false)
 await frame.locator('#tab-settings').click()
 console.log('PASS Nexus access switches, transport boundaries, proposal inbox and approval enforcement')
 // This PC manages team presets. A private profile edit stays in the project's working team.
 const agents = async () => {
  await frame.locator('.rail [data-section=agents]').click()
  const tab = frame.locator('#tab-agents')
  await tab.waitFor()
  if ((await tab.getAttribute('aria-selected')) !== 'true') await tab.click()
 }
 await agents()
 for (const name of [/^Team library/, /^Role settings/]) await frame.getByRole('button', {name}).click()
 const presets = frame.locator('ul.tp-list[aria-label="Preset library"] > li')
 await presets.first().waitFor()
 assert.equal(await presets.count(), 10)
 assert.equal(await frame.locator('.tp-current .tp-name').innerText(), 'Default')
 await frame.locator('textarea[name=prompt]').fill('Keep LOCAL_PRIVATE_PROMPT out of remote views.')
 await frame.getByRole('button', {name: 'Save to working team', exact: true}).click()
 await frame.locator('.tp-current .tp-badge').filter({hasText: 'Modified'}).waitFor()
 // The owner projection exposes the new board without forwarding its local path or private team settings.
 const next = once(child, 'message')
 child.send({op: 'dashboard', board: name})
 const [{dashboard}] = await next
 assert.equal(dashboard.board, name)
 assert.equal(dashboard.team, 'Default')
 assert.equal('presets' in dashboard, false)
 assert.ok(!JSON.stringify(dashboard).includes('LOCAL_PRIVATE'))
 const status = once(child, 'message')
 child.send({op: 'state', board: name})
 const [{state}] = await status
 assert.equal(state.team, 'Default')
 assert.ok(!JSON.stringify(state).includes('LOCAL_PRIVATE'))
 // Remote team preset management is refused by the bridge.
 const refused = once(child, 'message')
 child.send({op: 'preset', board: name, action: 'reset'})
 assert.deepEqual((await refused)[0], {error: 'invalid'})
 await frame.getByRole('button', {name: 'Open Studio navigation'}).click()
 await page.locator('html.studio-open').waitFor()
 await page.keyboard.press('Escape')
 await frame.locator('.rail [data-section=project]').click()
 await frame.locator('#tab-memory').click()
 const note = frame.getByPlaceholder('Project knowledge…')
 await note.fill('LOCAL_PRIVATE')
 await frame.getByRole('button', {name: 'Save notes'}).click()
 await frame.getByText('Project memory saved').waitFor()
 assert.ok(monitor > 0)
 assert.deepEqual(leaks, [])
 await page.reload()
 await page.locator('#orbit-frame[title="Nexus on this PC"]').waitFor()
 await frame.getByRole('button', {name: 'This PC'}).waitFor()
 assert.equal(await picker.inputValue(), name)
 await frame.locator('.rail [data-section=project]').click()
 await frame.locator('#tab-memory').click()
 assert.equal(await note.inputValue(), 'LOCAL_PRIVATE')
 await frame.getByRole('button', {name: 'This PC'}).click()
 await frame.getByRole('button', {name: 'Switch to remote controls'}).click()
 await frame.getByRole('button', {name: 'Switch to remote', exact: true}).click()
 await frame
  .getByText(/PC offline/)
  .first()
  .waitFor()
 // On a remote device the same menu must only accept GitHub imports.
 remoteBoard = dashboard
 await frame.getByRole('button', {name: 'Remote', exact: true}).waitFor()
 // Remote devices only see the active preset label. Management controls are absent.
 await agents()
 await frame.getByText(/Remote access shows the active preset only/).waitFor()
 assert.match(await frame.locator('.tp-current').innerText(), /Active · Default/)
 assert.equal(await frame.locator('ul.tp-list').count(), 0)
 for (const label of ['Save as new preset', 'Reset to Default', 'Import JSON file']) assert.equal(await frame.getByRole('button', {name: label}).count(), 0)
 assert.deepEqual(leaks, [])
 await picker.selectOption({value: ''})
 for (const label of ['Open local folder', 'Create new project']) {
  assert(await dialog.getByRole('button', {name: label}).isDisabled())
 }
 await dialog
  .getByText(/Connect this PC/)
  .first()
  .waitFor()
 await dialog.getByRole('button', {name: 'Import from GitHub'}).click()
 await frame.locator('#github-url').waitFor()
 assert.equal(await frame.locator('input[name=root]').count(), 0)
 assert.deepEqual(leaks, [])
 remoteBoard = undefined
 assert.deepEqual(errors, [])
 await page.evaluate(() => localStorage.removeItem('orbit.desktop'))
 denied = true
 await page.reload()
 await frame
  .getByText(/PC offline/)
  .first()
  .waitFor()
 const unverified = page.frameLocator('iframe[title="Nexus on this PC"]')
 await unverified.locator('#root').waitFor({state: 'attached'})
 assert.equal(await unverified.locator('#root').innerHTML(), '')
 expired = true
 await page.reload()
 await page.waitForURL(origin + '/')
 console.log(
  'PASS paired iframe, local project picker and origin detection, owner projection, local settings, Studio navigation, real memory write and reload, monitor bridge, switch to remote, refused access and owner sign-out'
 )
} finally {
 await browser?.close()
 child.kill()
}
