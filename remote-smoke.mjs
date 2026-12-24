// Run after npm run build and node studio-build.mjs --worker. Checks what the owner's website and phone may do with this PC.
// Every request ends in Playwright and the agents are simulated, so no live engine, website, credentials or agents take part.
// Pictures go to .state-remote-*.png, which Git ignores.
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import path from 'node:path'
import {chromium} from 'playwright-core'
import {controller} from './engine/coordinator/control.ts'
import {ownerPayload, restore} from './engine/workspace/store.ts'
import {remoteControlOf} from './integrations/remote/remote-control.ts'

/** @import {Browser, Page} from 'playwright-core' */
/**
 * The page globals the local fixture replaces. fixtureUpdate exists once the client subscribes.
 * @typedef {{EventSource: new (url: string) => {close(): void}, fixtureUpdate?: () => Promise<void>}} FixtureWindow
 */

const dist = path.resolve(import.meta.dirname, process.env.ORBIT_TEST_DIST || 'dist')
const local = 'https://nexus-local.invalid'
const name = 'Northstar'
const desktop = {width: 1440, height: 900}
const phone = {width: 360, height: 800}

function fixture() {
 const root = path.resolve('fixture', name)
 const db = restore(JSON.stringify({boards: [{name, root, ownerProject: {name, root}, mode: 'manual', sessionId: 'session-1'}]}), root)
 const choices = [{name: db.model, levels: ['low', 'medium', 'high']}]
 const resources = {at: Date.now(), cpu: 12, gpu: 4, ram: 8 * 1024 ** 3, total: 32 * 1024 ** 3, history: []}
 const store = {db, choices, log() {}, flush() {}, payload: () => ownerPayload(db, choices, resources)}
 return {db, store, engine: controller(store)}
}

/**
 * Fails on anything the page asks for that the check did not expect.
 * @param {Browser} browser
 * @param {string[]} errors
 * @param {{width: number, height: number}} viewport
 */
async function open(browser, errors, viewport) {
 const page = await browser.newPage({viewport, serviceWorkers: 'block', reducedMotion: 'reduce'})
 page.setDefaultTimeout(7500)
 page.on('pageerror', err => errors.push(err.message))
 return page
}

/** @param {Page} page */
const overflow = page => page.evaluate(() => document.documentElement.scrollWidth - innerWidth)

/** @param {Browser} browser */
async function settings(browser) {
 const {db, store, engine} = fixture()
 /** @type {string[]} */
 const errors = []
 /** @type {string[]} */
 const questions = []
 let accept = false
 const page = await open(browser, errors, desktop)
 page.on('dialog', async dialog => {
  questions.push(dialog.message())
  if (accept) await dialog.accept()
  else await dialog.dismiss()
 })
 await page.addInitScript(() => {
  // The local client subscribes once. Emit the next owner payload after each action.
  /** @type {FixtureWindow} */
  const fixtureWindow = window
  fixtureWindow.EventSource = class {
   /** @type {((event: {data: string}) => void) | undefined} */
   onmessage
   /** @param {string} url */
   constructor(url) {
    fixtureWindow.fixtureUpdate = async () => this.onmessage?.({data: await (await fetch(url)).text()})
    queueMicrotask(fixtureWindow.fixtureUpdate)
   }
   close() {}
  }
 })
 await page.routeWebSocket('**/*', () => {})
 await page.route('**/*', async route => {
  const req = route.request(),
   url = new URL(req.url())
  if (url.origin !== local) {
   errors.push('Unexpected network request ' + url.origin)
   return route.abort()
  }
  if (url.pathname === '/') return route.fulfill({contentType: 'text/html', body: readFileSync(path.join(dist, 'index.html'))})
  if (/^\/assets\/[\w.-]+\.(js|css)$/.test(url.pathname))
   return route.fulfill({
    contentType: url.pathname.endsWith('.css') ? 'text/css' : 'text/javascript',
    body: readFileSync(path.join(dist, url.pathname))
   })
  if (url.pathname === '/events') return route.fulfill({body: store.payload()})
  if (url.pathname === '/api' && req.method() === 'POST') {
   const json = await engine.handle(req.postDataJSON())
   await page.evaluate(() => {
    /** @type {FixtureWindow} */
    const fixtureWindow = window
    return fixtureWindow.fixtureUpdate?.()
   })
   return route.fulfill({json})
  }
  errors.push('Unexpected request ' + url.pathname)
  return route.abort()
 })
 try {
  await page.goto(local)
  await page.locator('.rail [data-section=settings]').click()
  await page.locator('#tab-connections').click()
  const panel = page.locator('#remote-control')
  const review = panel.getByRole('switch', {name: 'Review and approve changes from the website'})
  const answers = panel.getByRole('switch', {name: 'Answer permission requests from the website'})
  await panel.waitFor()
  assert.deepEqual([await review.getAttribute('aria-checked'), await answers.getAttribute('aria-checked')], ['false', 'false'])
  assert.equal(await panel.getByRole('radio').count(), 0)
  // Declining the question changes nothing.
  await review.click()
  assert.equal(questions.length, 1)
  assert.equal(db.remoteControl, undefined)
  accept = true
  await review.click()
  await panel.locator('[role=switch][aria-checked=true]').waitFor()
  assert.deepEqual(remoteControlOf(db), {review: true, approvals: false, confirm: 'passkey', waitMinutes: 30, devices: []})
  assert.equal(await panel.getByRole('radio').count(), 0)
  await answers.click()
  const fingerprint = panel.getByRole('radio', {name: /fingerprint on a paired device/})
  const signin = panel.getByRole('radio', {name: /website sign-in is enough/})
  await fingerprint.waitFor()
  assert.equal(await fingerprint.isChecked(), true)
  await signin.click()
  await page.waitForFunction(() => document.querySelectorAll('#remote-control input:checked').length === 1)
  await panel.getByRole('combobox').selectOption('60')
  await page.waitForFunction(() => document.querySelector('#remote-control')?.getAttribute('aria-busy') === 'false')
  assert.deepEqual(remoteControlOf(db), {review: true, approvals: true, confirm: 'signin', waitMinutes: 60, devices: []})
  assert.equal(await signin.isChecked(), true)
  for (const [label, viewport] of /** @type {const} */ ([
   ['desktop', desktop],
   ['phone', phone]
  ])) {
   await page.setViewportSize(viewport)
   await panel.scrollIntoViewIfNeeded()
   assert.ok((await overflow(page)) <= 0, 'settings fit at ' + viewport.width)
   await panel.screenshot({path: '.state-remote-settings-' + label + '.png', animations: 'disabled'})
  }
  // Switching off asks nothing.
  const asked = questions.length
  await answers.click()
  await signin.waitFor({state: 'detached'})
  assert.equal(questions.length, asked)
  assert.equal(remoteControlOf(db).approvals, false)
  assert.deepEqual(errors, [])
 } finally {
  engine.shutdown()
  await page.close()
 }
}

const browser = await chromium.launch({channel: 'msedge', headless: true})
try {
 await settings(browser)
 console.log('✓ Remote control settings on This PC')
} finally {
 await browser.close()
}
