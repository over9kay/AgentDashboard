// Run with node deployments-smoke.mjs. Every request stays in the mock browser context.
import assert from 'node:assert/strict'
import {chromium} from 'playwright-core'
import {build} from 'vite'
import {migrate} from './engine/coordinator/core.ts'
import {validWorkspaceAction} from './src/shared/orbit-actions.js'

/**
 * The live connections the client opens on load. The fixture replaces both with inert stand-ins.
 * @typedef {{EventSource: new (url: string) => {close(): void}, WebSocket: new (url: string) => {close(): void}}} OfflineWindow
 */

const result = await build({build: {write: false}, logLevel: 'error'})
// One non-watch build config yields a single RolldownOutput.
assert('output' in result)
const {output} = result
const db = {...migrate(null, import.meta.dirname), resources: {history: []}}
db.boards[0].cloudAlert = 'Check the last release'
const browser = await chromium.launch({channel: 'msedge', headless: true})
try {
 const context = await browser.newContext({reducedMotion: 'reduce'})
 await context.addInitScript(data => {
  Element.prototype.requestPointerLock = () => Promise.resolve()
  Document.prototype.exitPointerLock = () => {}
  Object.defineProperty(Document.prototype, 'pointerLockElement', {get: () => null})
  /** @type {OfflineWindow} */
  const offline = window
  offline.EventSource = class {
   /** @type {((event: {data: string}) => void) | undefined} */
   onmessage
   constructor() {
    setTimeout(() => this.onmessage?.({data}), 0)
   }
   close() {}
  }
  offline.WebSocket = class {
   close() {}
  }
 }, JSON.stringify(db))
 let configured = false,
  plan = {
   repo: 'example/test',
   template: 'auto',
   build: 'npm run build',
   deploy: 'npx wrangler deploy',
   root: '/',
   worker: 'test',
   existing: false,
   domain: '',
   private: false,
   preview: false,
   autoRollback: false
  }
 /** @type {unknown[]} */
 const actions = []
 /** @type {string[]} */
 const failures = []
 await context.route('**/*', route => {
  const url = new URL(route.request().url())
  if (url.origin !== 'http://localhost') return route.abort()
  if (url.pathname === '/api') {
   const {op, action, board, ...fields} = route.request().postDataJSON()
   if (op !== 'cloud') return route.abort()
   if (!validWorkspaceAction({op, action, board, ...fields})) failures.push('Invalid request for ' + action)
   actions.push(action)
   /** @param {Record<string, unknown>} json */
   const reply = json => route.fulfill({json})
   if (action === 'detect') return reply({plan: {...plan, ...fields}, configured, ready: true, supported: true, framework: 'Vite', warnings: []})
   if (action === 'inspect') return reply({ready: true, connected: false, message: 'Ready to connect.', workers: ['existing-worker']})
   if (action === 'setup') {
    configured = true
    plan = {...plan, ...fields}
    return reply({connected: true, message: 'Worker connected.'})
   }
   if (action === 'history')
    return reply({history: [{id: 'xyz', sha: 'abcd1234', status: 'success', branch: 'orbit-deploy', duration: 16, at: new Date().toISOString()}], secrets: []})
   if (action === 'logs') return reply({logs: 'Sample build completed'})
   if (action === 'secret') return reply({message: 'Saved test secret'})
   return reply({error: 'Mock failure'})
  }
  const file = output.find(item => item.fileName === (url.pathname.slice(1) || 'index.html'))
  if (!file) return route.abort()
  const body = file.type === 'chunk' ? file.code : file.source
  return route.fulfill({
   body: typeof body === 'string' ? body : Buffer.from(body),
   contentType: file.type === 'chunk' && file.code ? 'application/javascript' : file.fileName.endsWith('.css') ? 'text/css' : 'text/html'
  })
 })
 const page = await context.newPage()
 page.setDefaultTimeout(6000)
 page.on('pageerror', error => {
  failures.push(error.message)
  console.error(error.message)
 })
 page.on('console', message => {
  if (message.type() === 'error') console.error(message.text())
 })
 page.on('dialog', dialog => dialog.accept())
 /** @param {string} name */
 const click = name => page.getByRole('button', {name, exact: true}).click()
 await page.goto('http://localhost/')
 await page.locator('.rail [data-section="project"]').click()
 await page.getByText('Deployment · Check the last release').click()
 await page.getByLabel('Project template').selectOption('website')
 await click('Choose Worker')
 await click('Existing Worker')
 await click('List Workers')
 await page.locator('select').filter({hasText: 'existing-worker'}).selectOption('existing-worker')
 await click('New Worker')
 await page.getByLabel('Worker name').fill('test')
 await page.getByLabel('Private deployment').check()
 assert(await page.getByLabel('Custom domain').isDisabled())
 await page.getByLabel('Private deployment').uncheck()
 await page.getByLabel('Custom domain').fill('www.example.com')
 await click('Check connection')
 await click('Connect Worker')
 await click('View logs')
 await page.getByText('Sample build completed').waitFor()
 await page.getByLabel('Secret name').fill('EXAMPLE')
 await page.getByLabel('Secret value').fill('fixture')
 await click('Save secret')
 await page.getByText('Saved test secret').waitFor()
 assert.equal(await page.getByLabel('Secret value').inputValue(), '')
 assert.equal(plan.domain, 'www.example.com')
 assert.equal(plan.template, 'website')
 await click('Check health')
 await page.getByText('Mock failure').waitFor()
 await page.setViewportSize({width: 360, height: 800})
 for (const selector of ['.deployments', '.section-tabs']) {
  assert(await page.locator(selector).evaluate(node => node.scrollWidth <= node.clientWidth), selector)
 }
 assert.deepEqual(failures, [])
 console.log('PASS', actions)
} finally {
 await browser.close()
}
