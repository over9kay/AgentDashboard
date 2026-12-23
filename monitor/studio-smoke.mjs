// Run after node studio-build.mjs --worker. No live PC, GitHub or Cloudflare requests.
import assert from 'node:assert/strict'
import {chromium} from 'playwright-core'
import service from '../orbit-worker.mjs'
import {target, defaults, change} from './watch.mjs'

/** @typedef {import('./watch.mjs').State} State */
/**
 * A stored probe sample, as the Watch object reports it.
 * @typedef {{at: number, ms: number, code: number, ok: boolean}} SampleRow
 */
/**
 * A watched target served to the page: its stored state, including armedAt as change() requires, plus recent samples.
 * @typedef {State & {samples: SampleRow[]}} Project
 */

const browser = await chromium.launch({channel: 'msedge', headless: true})
try {
 const context = await browser.newContext({reducedMotion: 'reduce'})
 const origin = 'https://stats.liquidbrain.games'
 const now = Date.now()
 /** @type {string[]} */
 const issues = []
 /** @type {string[]} */
 const commands = []
 /** @type {Project[]} */
 const projects = defaults.map(d => ({
  ...target(d),
  armedAt: now,
  checkedAt: now,
  version: 'a1234567-0000-0000-0000-000000000000',
  state: 'healthy',
  samples: Array.from({length: 180}, (_, i) => ({at: now - (179 - i) * 60000, ms: 40 + (i % 32), code: 200, ok: true}))
 }))
 await context.route('**/*', async route => {
  const req = route.request()
  const url = new URL(req.url())
  if (url.origin !== origin) return route.abort()
  if (url.pathname === '/orbit/data') return route.fulfill({status: 503, json: {error: 'PC unavailable'}})
  if (url.pathname === '/orbit/monitor') {
   if (req.method() === 'POST') {
    const d = req.postDataJSON()
    const s = projects.find(p => p.worker === d.worker)
    assert.ok(s)
    if (d.action === 'configure' && change(s, d)) s.samples = []
    else assert.equal(d.action, 'check')
    commands.push(d.action)
    return route.fulfill({json: {ok: true}})
   }
   return route.fulfill({json: {projects, now: Date.now()}})
  }
  const r = await service.fetch(new Request(url))
  return route.fulfill({status: r.status, headers: Object.fromEntries(r.headers), body: Buffer.from(await r.arrayBuffer())})
 })
 const page = await context.newPage()
 page.on('pageerror', err => issues.push(err.message))
 page.setDefaultTimeout(7500)
 await page.goto(origin + '/orbit/app')
 await page.getByText('PC offline', {exact: false}).first().waitFor()
 assert.equal(await page.getByRole('link', {name: 'Start Nexus on this PC'}).getAttribute('href'), 'orbit-desktop://start')
 await page
  .getByText(/AgentDashboard|orbit-studio-private/)
  .first()
  .waitFor()
 const card = page.locator('.watch-card').first()
 await card.getByRole('button', {name: 'Check now'}).click()
 await card.getByText('Check complete.').waitFor()
 await card.getByRole('button', {name: 'Probe settings'}).click()
 await card.getByLabel('Expected text').fill('ORBIT')
 await card.getByRole('button', {name: 'Save settings'}).click()
 await card.getByText('Cloud settings saved.').waitFor()
 assert.equal(projects[0].expect, 'ORBIT')
 assert.deepEqual(commands, ['check', 'configure'])
 await card.getByRole('button', {name: '24h'}).click()
 await card.getByText('24h ago').waitFor()
 for (const width of [1280, 390]) {
  await page.setViewportSize({width, height: 800})
  assert.ok(await page.locator('.studio-wait').evaluate(el => el.scrollWidth <= el.clientWidth + 1))
 }
 assert.deepEqual(issues, [])
 console.log('Offline Studio rendered the private monitoring service at desktop and mobile widths.')
} finally {
 await browser.close()
}
