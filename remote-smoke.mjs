// Run after npm run build and node studio-build.mjs --worker. Checks what the owner's website and phone may do with this PC.
// Every request ends in Playwright, this PC's own code answers it, and only the workers are simulated. No live engine,
// website, credentials or agents take part. Pictures go to .state-remote-*.png, which Git ignores.
import test, {after} from 'node:test'
import assert from 'node:assert/strict'
import fs, {readFileSync} from 'node:fs'
import path from 'node:path'
import {pathToFileURL} from 'node:url'
import {gunzipSync} from 'node:zlib'
import {chromium} from 'playwright-core'
import {controller} from './engine/coordinator/control.ts'
import {ownerPayload, restore} from './engine/workspace/store.ts'
import {remoteRequest} from './integrations/remote/remote-bridge.mjs'
import {pictureDir} from './engine/verification/picture-store.ts'
import {remoteControlOf} from './integrations/remote/remote-control.ts'
import {assets, html} from './.state-cloud/orbit-bundle.js'
import {asking} from './tests/asking.ts'
import {phone as softwarePhone} from './tests/phone.ts'
import {website} from './tests/website.ts'
import {until, windows} from './tests/wiring.ts'

/** @import {Locator, Page} from 'playwright-core' */
/** @import {RemoteEngine, RemoteStore} from './integrations/remote/remote-bridge.mjs' */
/** @typedef {{store: RemoteStore, c: RemoteEngine<unknown>}} PairedPc */
/** @typedef {Record<string, unknown> & {op: string}} Sent */
/**
 * The page globals the local fixture replaces. fixtureUpdate exists once the client subscribes.
 * @typedef {{EventSource: new (url: string) => {close(): void}, fixtureUpdate?: () => Promise<void>}} FixtureWindow
 */

const dist = path.resolve(import.meta.dirname, process.env.ORBIT_TEST_DIST || 'dist')
const local = 'https://nexus-local.invalid'
// The address counts here, because a phone's key belongs to it.
const site = 'https://stats.liquidbrain.games'
const name = 'Northstar'
const desktop = {width: 1440, height: 900}
const phone = {width: 360, height: 800}
const browser = await chromium.launch({channel: 'msedge', headless: true})
after(async () => {
 // Only a failed test leaves its page open.
 const [failed] = browser.contexts().flatMap(context => context.pages())
 await failed?.screenshot({path: '.state-remote-failure.png'})
 await browser.close()
})
// With NEXUS_WEBSITE naming a checkout of liquidbrain-start, every request also has to pass the website's own rules.
const folder = process.env.NEXUS_WEBSITE
/** @type {{studioAction?: (sent: Sent) => unknown}} */
const {studioAction} = folder ? await import(pathToFileURL(path.resolve(folder, 'orbit.js')).href) : {}
// What a page of the website may load. Here it also applies to Nexus.
const policy =
 "default-src 'none'; script-src 'self'; connect-src 'self'; style-src 'self' 'unsafe-inline'; font-src 'self'; img-src 'self' data:; form-action 'self'; base-uri 'none'; frame-ancestors 'none'"
if (folder) assert.ok(readFileSync(path.join(folder, 'owner.js'), 'utf8').includes(policy), 'the website still has this policy')

function fixture() {
 const root = path.resolve('fixture', name)
 const db = restore(JSON.stringify({boards: [{name, root, ownerProject: {name, root}, mode: 'manual', sessionId: 'session-1'}]}), root)
 const choices = [{name: db.model, levels: ['low', 'medium', 'high']}]
 return {db, engine: controller({db, choices, log() {}, flush() {}})}
}

/**
 * @param {string[]} errors
 * @param {{width: number, height: number}} viewport
 */
async function open(errors, viewport) {
 const page = await browser.newPage({viewport, serviceWorkers: 'block', reducedMotion: 'reduce'})
 // Git is real here, and a busy PC takes its time.
 page.setDefaultTimeout(60_000)
 page.on('pageerror', err => errors.push(err.message))
 return page
}

/** @param {Page} page */
const overflow = page => page.evaluate(() => document.documentElement.scrollWidth - innerWidth)
/** The space between the boxes of Settings, Connections, from top to bottom. @param {Page} page */
const spaces = page =>
 page.evaluate(() => {
  const boxes = [...document.querySelectorAll('.nx-connections section.panel')].map(box => box.getBoundingClientRect())
  return boxes.slice(1).map((box, i) => Math.round(box.top - boxes[i].bottom))
 })

/**
 * Nexus as this PC shows it. Its own code answers every request.
 * @param {ReturnType<typeof restore>} db
 * @param {Pick<ReturnType<typeof controller>, 'handle'>} engine
 */
async function desk(db, engine) {
 /** @type {string[]} */
 const errors = []
 /** @type {string[]} */
 const questions = []
 /** @type {Sent[]} */
 const requests = []
 /** What the owner answers to a question. */
 const owner = {accepts: false}
 const page = await open(errors, desktop)
 page.on('dialog', async dialog => {
  questions.push(dialog.message())
  if (owner.accepts) await dialog.accept()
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
 const update = () =>
  page.evaluate(() => {
   /** @type {FixtureWindow} */
   const fixtureWindow = window
   return fixtureWindow.fixtureUpdate?.()
  })
 const resources = {at: Date.now(), cpu: 12, gpu: 4, ram: 8 * 1024 ** 3, total: 32 * 1024 ** 3, history: []}
 // As in server.mjs, an answer to a worker travels over the live connection and everything else as a normal request.
 await page.routeWebSocket('**/control', ws =>
  ws.onMessage(async data => {
   const {key, request} = JSON.parse(String(data))
   requests.push(request)
   const result = await engine.handle(request)
   await update()
   ws.send(JSON.stringify({key, result}))
  })
 )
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
  if (url.pathname === '/events') return route.fulfill({body: ownerPayload(db, [{name: db.model, levels: ['low', 'medium', 'high']}], resources)})
  if (url.pathname === '/api' && req.method() === 'POST') {
   requests.push(req.postDataJSON())
   const json = await engine.handle(req.postDataJSON())
   await update()
   return route.fulfill({json})
  }
  errors.push('Unexpected request ' + url.pathname)
  return route.abort()
 })
 await page.goto(local)
 return {page, questions, requests, errors, owner, update}
}

test('the owner opens this PC to the website and allows a phone in Settings', async () => {
 const {db, engine} = fixture()
 const {page, questions, errors, owner, update} = await desk(db, engine)
 try {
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
  // Whoever gets into the website account could approve, too. The switch says so before and after.
  assert.match(questions[0], /website account/)
  assert.match(await panel.locator('.rc-switches').innerText(), /website account/)
  assert.equal(db.remoteControl, undefined)
  owner.accepts = true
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
  // A phone that paired itself waits here until the owner has compared its number.
  const pixel = softwarePhone('Pixel 9')
  const started = await engine.handle({op: 'pairStart', board: name}, true)
  assert(typeof started === 'object' && started !== null && 'challenge' in started && typeof started.challenge === 'string')
  await engine.handle({op: 'pairFinish', board: name, registration: pixel.register(started.challenge)}, true)
  await update()
  const phones = page.locator('#devices')
  const {code} = remoteControlOf(db).devices[0]
  await phones.getByText('Pixel 9').waitFor()
  assert.ok((await phones.innerText()).includes(code.slice(0, 3) + ' ' + code.slice(3)))
  for (const [label, viewport] of /** @type {const} */ ([
   ['desktop', desktop],
   ['phone', phone]
  ])) {
   await page.setViewportSize(viewport)
   assert.ok((await overflow(page)) <= 0, 'phones fit at ' + viewport.width)
   assert.deepEqual(await spaces(page), [12, 12, 12, 12, 12], 'boxes at ' + viewport.width)
   await phones.screenshot({path: '.state-remote-phones-' + label + '.png', animations: 'disabled'})
  }
  owner.accepts = false
  await phones.getByRole('button', {name: 'Allow Pixel 9'}).click()
  assert.ok(questions.at(-1)?.includes(code.slice(0, 3) + ' ' + code.slice(3)), 'the question repeats the number')
  assert.equal(remoteControlOf(db).devices[0].allowed, false)
  owner.accepts = true
  await phones.getByRole('button', {name: 'Allow Pixel 9'}).click()
  await phones.getByText('Can confirm').waitFor()
  assert.equal(remoteControlOf(db).devices[0].allowed, true)
  assert.equal(await phones.getByRole('button', {name: 'Allow Pixel 9'}).count(), 0)
  await phones.getByRole('button', {name: 'Remove Pixel 9'}).click()
  await phones.getByText('Pixel 9').waitFor({state: 'detached'})
  assert.deepEqual(remoteControlOf(db).devices, [])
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
})

// The reason holds what a careless reader could take for the folder and the command.
const wish = {reason: 'The sound library is not installed yet.\nC:\\Games\\Northstar\nnpm test', folder: 'C:\\Games\\Northstar'}
const install = 'npm install howler --save-exact'
const repeated = 'Let the worker run this command once?\n\n' + install + '\n\nFolder: ' + wish.folder
/** @param {Locator} card */
const parts = async card => [await card.locator('dt').allInnerTexts(), await card.locator('dd').allInnerTexts()]
const labelled = [
 ['Command', 'Folder', 'What the worker says about it'],
 [install, wish.folder, wish.reason.replaceAll('\n', ' ')]
]

test('the owner answers a permission request on this PC', async t => {
 const pc = await asking(t, {approvals: false})
 pc.b.tasks[0].title = 'Install the sound library'
 const ends = Date.now() + 4 * 60_000
 pc.ask(install, {...wish, expiresAt: ends})
 const {page, questions, requests, errors, owner} = await desk(pc.db, pc.c)
 const card = page.locator('.rq-card')
 await page.locator('.rail [data-section=project]').click()
 await page.locator('#tab-attention').click()
 await card.waitFor()
 assert.deepEqual(await parts(card), labelled)
 await pictures(page, 'request-pc', card)
 // A no to the question changes nothing.
 await card.getByRole('button', {name: 'Allow once'}).click()
 assert.deepEqual([questions, pc.answers], [[repeated], []])
 owner.accepts = true
 await card.getByRole('button', {name: 'Allow once'}).click()
 await card.waitFor({state: 'detached'})
 assert.deepEqual(pc.answers, [['1', true]])
 assert.deepEqual(requests.at(-1), {op: 'permit', board: pc.b.name, id: pc.run.id, key: '1', expiresAt: ends, allow: true})
 assert.deepEqual(errors, [])
 await page.close()
})

/**
 * Nexus as the owner's website serves it. The bridge of this PC answers every request.
 * @param {PairedPc} pc
 * @param {{width: number, height: number}} viewport
 */
async function visit({store, c}, viewport) {
 /** @type {string[]} */
 const errors = []
 /** @type {string[]} */
 const questions = []
 /** @type {Sent[]} */
 const requests = []
 /** How many pictures were on their way, and the most at once. */
 const pictured = {now: 0, most: 0}
 /** What the owner answers to a question. */
 const owner = {accepts: true}
 const page = await open(errors, viewport)
 page.on('dialog', async dialog => {
  questions.push(dialog.message())
  if (owner.accepts) await dialog.accept()
  else await dialog.dismiss()
 })
 // Notes every use of the fingerprint without changing it.
 await page.addInitScript(() => {
  const {create, get} = CredentialsContainer.prototype
  /** @type {[string, unknown][]} */
  const uses = []
  Object.assign(window, {uses})
  CredentialsContainer.prototype.create = function (options) {
   uses.push(['create', options?.publicKey])
   return create.call(this, options)
  }
  CredentialsContainer.prototype.get = function (options) {
   uses.push(['get', options?.publicKey])
   return get.call(this, options)
  }
 })
 await page.routeWebSocket('**/*', () => {})
 await page.route('**/*', async route => {
  const req = route.request(),
   url = new URL(req.url()),
   file = url.pathname
  if (url.origin === site && file === '/orbit/app') return route.fulfill({contentType: 'text/html', headers: {'content-security-policy': policy}, body: html})
  if (url.origin === site && Object.hasOwn(assets, file))
   return route.fulfill({contentType: file.endsWith('.css') ? 'text/css' : 'text/javascript', body: gunzipSync(Buffer.from(assets[file], 'base64'))})
  if (url.origin === site && file === '/orbit/data') {
   const {dashboard} = await remoteRequest(store, c, {op: 'dashboard', board: url.searchParams.get('board') || ''})
   return route.fulfill(dashboard ? {json: {dashboard}} : {status: 503, json: {error: 'PC unavailable'}})
  }
  if (url.origin === site && file === '/orbit/monitor') return route.fulfill({json: {events: []}})
  if (url.origin === site && file === '/orbit/action' && req.method() === 'POST') {
   /** @type {Sent} */
   const sent = req.postDataJSON()
   requests.push(sent)
   if (studioAction) assert.deepEqual(studioAction(sent), sent, 'the website passes this on unchanged')
   if (sent.op === 'picture') pictured.most = Math.max(pictured.most, ++pictured.now)
   const {error, ...answer} = await remoteRequest(store, c, sent)
   if (sent.op === 'picture') {
    await new Promise(done => setTimeout(done, 40))
    pictured.now--
   }
   return route.fulfill(error ? {status: 409, json: {error}} : {json: answer})
  }
  errors.push('Unexpected request ' + url.origin + file)
  return route.abort()
 })
 /** @param {string} op */
 const sent = op => requests.filter(request => request.op === op)
 /** @param {'project' | 'agents' | 'settings'} section @param {string} tab */
 const go = async (section, tab) => {
  await page.locator('.rail [data-section=' + section + ']').click()
  await page.locator('#tab-' + tab).click()
 }
 /** What a help lesson says here. @param {string} name */
 const lesson = async name => {
  await go('settings', 'help')
  await page
   .locator('.help-list button')
   .filter({has: page.getByText(name, {exact: true})})
   .click()
  const guide = page.locator('dialog#orbit-tutorial')
  const text = (await guide.locator('article').innerText()).replace(/\s+/g, ' ')
  await page.screenshot({path: '.state-remote-help-' + name.toLowerCase().replaceAll(' ', '-') + '.png', animations: 'disabled'})
  await guide.press('Escape')
  await guide.waitFor({state: 'detached'})
  return text
 }
 const uses = () => page.evaluate(() => JSON.parse(JSON.stringify(Reflect.get(window, 'uses'))))
 const done = async () => {
  await page.close()
  assert.deepEqual(errors, [])
 }
 await page.goto(site + '/orbit/app')
 return {page, questions, owner, sent, pictured, go, lesson, uses, done}
}

/**
 * Both looks of Nexus at both sizes. Nexus has no light theme.
 * @param {Page} page
 * @param {string} label
 * @param {Locator} [subject] what the picture is about
 */
async function pictures(page, label, subject) {
 for (const theme of ['orbit', 'contrast']) {
  await page.evaluate(theme => {
   document.documentElement.dataset.orbitTheme = theme
  }, theme)
  for (const [size, viewport] of /** @type {const} */ ([
   ['desktop', desktop],
   ['phone', phone]
  ])) {
   await page.setViewportSize(viewport)
   assert.ok((await overflow(page)) <= 0, label + ' fits at ' + viewport.width)
   await subject?.evaluate(element => element.scrollIntoView({block: 'end'}))
   await page.screenshot({path: '.state-remote-' + label + '-' + size + (theme === 'orbit' ? '' : '-' + theme) + '.png', animations: 'disabled'})
  }
 }
 await page.evaluate(() => {
  document.documentElement.dataset.orbitTheme = 'orbit'
 })
}

/**
 * The controls a thumb could miss.
 * @param {Locator} area
 */
const small = area =>
 area.evaluate(root =>
  [...root.querySelectorAll('button, select, textarea, summary, a')]
   .filter(control => control.checkVisibility() && control.getBoundingClientRect().height < 47.9)
   .map(control => control.textContent?.trim() || control.getAttribute('aria-label'))
 )
/** @param {Locator} area */
const labels = area => area.getByRole('button').allInnerTexts()

test('the owner reads a change on the phone and decides about it', windows, async t => {
 const pc = await website(t)
 const long = '// ' + 'Every level names the file it came from. '.repeat(6).trim()
 const change = await pc.change({
  'src/levels/loader.ts': [long, ...Array.from({length: 40}, (_, i) => 'export const level' + i + ' = load(' + i + ')'), 'if (admin\u202e) open()', ''].join(
   '\n'
  ),
  'docs/levels.md': 'Levels\n\nEvery level is one file.\n'
 })
 const cut = await pc.change({'data/heights.csv': '1234567890\n'.repeat(45_000)})
 const secret = await pc.change({'config/.env': 'PASSWORD=hunter2\n', 'src/mail.ts': 'export const from = "game"\n'})
 const rules = await pc.change({'docs/rules.md': 'Three lives.\n'})
 const sound = await pc.change({'src/jump.js': 'play("jump")\n', 'sounds/jump.wav': 'RIFF\0\0WAVE'})
 pc.step(sound).title = 'Swap the jump sound'
 pc.step(change).title = 'Load levels from one folder'
 pc.step(cut).title = 'Add the height map'
 pc.step(secret).title = 'Send mail to players'
 pc.step(rules).title = 'Write down the rules'
 change.result = 'Levels now load from one folder.\n\nEvery level names the file it came from, and a missing file no longer stops the game.'
 change.selfChecks = [{name: 'lint', ok: true, seconds: 12, at: 1}]
 const {page, questions, sent, go, lesson, done} = await visit(pc, phone)
 const detail = page.locator('#run-detail')
 const bar = detail.locator('footer')
 const read = bar.getByRole('button', {name: 'Read the change', exact: true})
 const approve = bar.getByRole('button', {name: 'Approve', exact: true})
 /** @param {string} title */
 const inspect = async title => {
  await page.locator('.alert-list > .panel').filter({hasText: title}).getByRole('button', {name: 'Inspect run'}).click()
  await read.waitFor()
 }
 const close = () => detail.getByRole('button', {name: 'Close run'}).click()
 await go('project', 'attention')
 assert.deepEqual(await small(page.locator('.alert-list')), [])

 // The facts come first. Approving needs the change itself.
 await inspect('Load levels from one folder')
 await detail.getByText('a missing file no longer stops the game').waitFor()
 await detail.getByText('lint').waitFor()
 assert.deepEqual(await labels(bar), ['Decline', 'Send back', 'Read the change'])
 assert.deepEqual(sent('evidence'), [{op: 'evidence', board: pc.b.name, id: change.id, diff: false}])
 assert.equal(change.remoteSeen, undefined)
 assert.deepEqual(await small(detail), [])
 await pictures(page, 'overview')
 await page.setViewportSize(phone)

 // One file at a time, wide lines wrap so that no part of them is out of sight, and the bar stays in reach.
 await read.click()
 await detail.locator('.rv-code').waitFor()
 assert.deepEqual(await labels(bar), ['Decline', 'Send back', 'Approve'])
 assert.equal(await approve.isEnabled(), true)
 assert.equal(change.remoteSeen, change.candidate)
 assert.equal(await detail.locator('.rv-code').count(), 1)
 const files = detail.getByRole('combobox', {name: 'File to review'})
 const shown = () => files.evaluate(el => (el instanceof HTMLSelectElement ? el.selectedOptions[0].text : ''))
 const names = [await shown()]
 for (let i = 0; i < 2; i++) {
  await detail.getByRole('button', {name: 'Next file'}).click()
  names.push(await shown())
 }
 assert.equal(await detail.getByRole('button', {name: 'Next file'}).count(), 0)
 assert.deepEqual(
  names.map(text => text.slice(0, 5)),
  ['1 / 3', '2 / 3', '3 / 3']
 )
 await files.selectOption({label: names.find(text => text.endsWith('loader.ts')) ?? ''})
 assert.ok((await detail.locator('.rv-code').innerText()).includes('admin\\u202e'), 'hidden characters are written out')
 const layout = await detail.evaluate(dialog => {
  const box = dialog.getBoundingClientRect(),
   code = dialog.querySelector('.rv-code'),
   foot = dialog.querySelector('footer')?.getBoundingClientRect()
  return {
   fills: box.left === 0 && box.top === 0 && box.width === innerWidth && box.height === innerHeight,
   bottom: Math.abs((foot?.bottom ?? 0) - innerHeight) < 1,
   wraps: !!code && code.scrollWidth <= code.clientWidth && [...code.querySelectorAll('.rv-line')].some(line => line.clientHeight > 100)
  }
 })
 assert.deepEqual(layout, {fills: true, bottom: true, wraps: true})
 assert.deepEqual(await small(detail), [])
 await pictures(page, 'change')
 await page.setViewportSize(phone)

 // The project moved on while the owner was reading, so the PC prepares the change again and it has to be read once more.
 const {candidate} = change
 pc.git('commit', '--allow-empty', '-qm', 'Meanwhile')
 await approve.click()
 await detail.getByText('newer than the one you opened').waitFor()
 assert.deepEqual(sent('approve'), [{op: 'approve', board: pc.b.name, id: change.id, candidate}])
 assert.notEqual(change.candidate, candidate)
 assert.equal(change.merge, undefined)
 await approve.click()
 await detail.locator('.rv-state').getByText('Merged').waitFor()
 assert.deepEqual(sent('approve')[1], {op: 'approve', board: pc.b.name, id: change.id, candidate: change.candidate})
 assert.equal(change.status, 'Succeeded')
 assert.equal(questions.filter(text => text.startsWith('Approve this change?')).length, 2)
 assert.equal(await bar.count(), 0)
 await close()

 // Too long for the phone, so only the PC may approve it. Declining works from here.
 await inspect('Add the height map')
 await read.click()
 await detail.getByText('This change must be approved at the PC').waitFor()
 await detail.getByText('cannot show it here completely').waitFor()
 assert.equal(await approve.isDisabled(), true)
 await pictures(page, 'cut')
 await page.setViewportSize(phone)
 await bar.getByRole('button', {name: 'Decline', exact: true}).click()
 await detail.locator('.rv-state').getByText('Declined').waitFor()
 assert.deepEqual(sent('decline'), [{op: 'decline', board: pc.b.name, id: cut.id}])
 await close()

 // Nobody can read a sound here, so the change names it and waits for the PC.
 await inspect('Swap the jump sound')
 await read.click()
 await detail.getByText('not text, so Nexus cannot show here what is in them: sounds/jump.wav.').waitFor()
 assert.equal(await approve.isDisabled(), true)
 assert.equal(sound.remoteSeen, undefined)
 await pictures(page, 'sound')
 await page.setViewportSize(phone)
 await close()

 // A private file stays on the PC, and its name says why. The worker gets the change back with a note.
 await inspect('Send mail to players')
 await read.click()
 await detail.getByText('config/.env').waitFor()
 assert.equal(await approve.isDisabled(), true)
 assert.equal((await detail.innerText()).includes('hunter2'), false)
 await bar.getByRole('button', {name: 'Send back', exact: true}).click()
 const note = bar.getByRole('textbox')
 assert.equal(await note.evaluate(el => el === document.activeElement), true)
 assert.equal(await bar.getByRole('button', {name: 'Send back', exact: true}).isDisabled(), true)
 await note.fill('Keep the password out of the project.')
 assert.deepEqual(await small(detail), [])
 await pictures(page, 'note')
 // An open keyboard leaves about this much of a phone. Writing and sending both stay in reach.
 await page.setViewportSize({width: phone.width, height: 400})
 await page.screenshot({path: '.state-remote-keyboard.png', animations: 'disabled'})
 assert.deepEqual(
  await bar.evaluate(footer => {
   const {top, bottom} = footer.getBoundingClientRect()
   return {top: top >= 0, bottom: bottom <= innerHeight, all: footer.scrollHeight <= footer.clientHeight}
  }),
  {top: true, bottom: true, all: true}
 )
 await page.setViewportSize(phone)
 await bar.getByRole('button', {name: 'Send back', exact: true}).click()
 await detail.getByRole('button', {name: 'Stop run'}).waitFor()
 assert.deepEqual(sent('resume'), [{op: 'resume', board: pc.b.name, id: secret.id, text: 'Keep the password out of the project.'}])
 assert.equal(await page.getByRole('button', {name: /background alerts/}).count(), 0)
 assert.equal(secret.live, true)
 await close()

 // The project got its own version of the same file in the meantime. Once that is settled, the merge can be tried again.
 await inspect('Write down the rules')
 await read.click()
 fs.writeFileSync(path.join(pc.b.root, 'docs', 'rules.md'), 'Five lives.\n')
 pc.git('add', 'docs/rules.md')
 pc.git('commit', '-qm', 'Rules')
 await approve.click()
 await detail.getByText('Merge conflicts in docs/rules.md').waitFor()
 assert.deepEqual(await labels(bar), ['Decline', 'Send back', 'Retry merge'])
 await pictures(page, 'conflict')
 await page.setViewportSize(phone)
 pc.git('rm', '-q', 'docs/rules.md')
 pc.git('commit', '-qm', 'Leave the rules to the worker')
 await bar.getByRole('button', {name: 'Retry merge'}).click()
 await approve.waitFor()
 assert.deepEqual(sent('retryMerge'), [{op: 'retryMerge', board: pc.b.name, id: rules.id}])
 assert.equal(rules.status, 'Awaiting approval')
 await close()

 // With the switch off, the website shows what it showed before, and says where the switch is.
 await pc.allow({review: false})
 await page.reload()
 await go('project', 'attention')
 const before = sent('evidence').length
 await page.locator('.alert-list').waitFor()
 await go('project', 'review')
 await page.getByRole('button', {name: /Send mail to players/}).click()
 await detail.getByText('Review and approve changes from the website').waitFor()
 assert.equal(sent('evidence').length, before)
 assert.equal(await read.count(), 0)
 await detail.getByRole('button', {name: 'Close', exact: true}).click()

 // The help names the controls as they are on the screens above.
 const text = await lesson('Review anywhere')
 for (const name of ['Inspect run', 'Pictures', 'Read the change', 'Approve', 'Decline', 'Send back', 'Retry merge']) assert.ok(text.includes(name), name)
 await done()
})

test('the owner looks at the pictures of a change on the phone', windows, async t => {
 const pc = await website(t)
 const change = await pc.change({'site/index.html': '<h1>Levels</h1>\n'})
 pc.step(change).title = 'Give the start page a new color'
 const album = pictureDir(path.dirname(pc.b.root), change.id)
 fs.mkdirSync(album, {recursive: true})
 const camera = await browser.newPage()
 for (const {name, width, color} of [
  {name: 'before-0', width: 390, color: '#e8f0ee'},
  {name: 'before-1', width: 1280, color: '#10243a'},
  {name: 'after-1', width: 1280, color: '#3a1040'},
  {name: 'after-2', width: 390, color: '#f3e9d8'},
  {name: 'before-3', width: 1280, color: '#dfe6f5'}
 ]) {
  const text = color.startsWith('#1') || color.startsWith('#3') ? 'white' : 'black'
  await camera.setViewportSize({width, height: 900})
  await camera.setContent(
   '<body style="margin:0;padding:40px;font:24px sans-serif;color:' + text + ';background:' + color + '"><h1>Levels</h1><p>Pick a level and start.</p><hr>'
  )
  await camera.screenshot({type: 'jpeg', path: path.join(album, name + '.jpg')})
 }
 await camera.close()
 for (const [from, to] of [
  ['before-0', 'after-0'],
  ['before-3', 'after-3']
 ])
  fs.copyFileSync(path.join(album, from + '.jpg'), path.join(album, to + '.jpg'))
 change.pictures = [
  {page: '/', width: 390, scheme: 'light', before: 'before-0.jpg', after: 'after-0.jpg', changed: false},
  {page: '/', width: 1280, scheme: 'dark', before: 'before-1.jpg', after: 'after-1.jpg', changed: true},
  {page: '/new', width: 390, scheme: 'light', after: 'after-2.jpg', changed: true},
  {page: '/levels', width: 1280, scheme: 'light', before: 'before-3.jpg', after: 'after-3.jpg', changed: false},
  {page: '/gone', width: 390, scheme: 'light', before: 'before-4.jpg', after: 'after-4.jpg', changed: false}
 ]
 const {page, sent, pictured, go, done} = await visit(pc, phone)
 // One picture does not arrive at first.
 let lost = 1
 await page.route('**/orbit/action', route => {
  const {op, file} = route.request().postDataJSON()
  if (op !== 'picture' || file !== 'after-2.jpg' || !lost) return route.fallback()
  lost--
  return route.fulfill({status: 409, json: {error: 'Your PC is offline or busy. Check Nexus on the PC.'}})
 })
 const detail = page.locator('#run-detail')
 const files = () => sent('picture').map(({file}) => String(file))
 await go('project', 'attention')
 await page.locator('.alert-list > .panel').filter({hasText: 'Give the start page a new color'}).getByRole('button', {name: 'Inspect run'}).click()

 // The report says what the pictures show. They travel only when the owner wants to see them.
 const look = detail.getByRole('button', {name: '1 of 5 views changed'})
 await look.waitFor()
 assert.deepEqual(await small(detail), [])
 assert.deepEqual(files(), [])
 await pictures(page, 'look')
 await page.setViewportSize(phone)
 await look.click()
 const tab = detail.getByRole('button', {name: 'Pictures', exact: true})
 assert.equal(await tab.getAttribute('aria-pressed'), 'true')
 const views = detail.locator('figure')
 const captions = await views.locator('figcaption').allInnerTexts()
 assert.deepEqual(
  captions.map(text => text.split('\n')),
  [
   ['/ · 1280 px · night', 'Changed'],
   ['/new · 390 px · day', 'Not compared'],
   ['/ · 390 px · day', 'Same'],
   ['/levels · 1280 px · day', 'Same'],
   ['/gone · 390 px · day', 'Same']
  ]
 )
 /** @param {Locator} images @returns {Promise<{src: string, natural: number, width: number}[]>} */
 const shown = images =>
  images.evaluateAll(list =>
   Promise.all(
    list
     .filter(image => image instanceof HTMLImageElement)
     .map(async image => {
      await image.decode()
      return {src: image.src, natural: image.naturalWidth, width: image.getBoundingClientRect().width}
     })
   )
  )
 await views.first().locator('img').nth(1).waitFor()
 const [before, after] = await shown(views.first().locator('img'))
 /** @param {string} name */
 const stored = name => 'data:image/jpeg;base64,' + readFileSync(path.join(album, name)).toString('base64')
 assert.deepEqual([before.src === stored('before-1.jpg'), after.src === stored('after-1.jpg')], [true, true])
 assert.deepEqual([before.natural, after.natural], [1280, 1280])
 assert.ok(before.width <= phone.width)

 // What is far below waits until the owner gets there.
 await page.waitForTimeout(800)
 assert.equal(
  files().some(file => file.endsWith('-4.jpg')),
  false,
  files().join()
 )
 for (let i = 0; i < 5; i++) {
  await views.nth(i).scrollIntoViewIfNeeded()
  await views.nth(i).getByText('Loading').first().waitFor({state: 'detached'})
 }
 assert.equal(await views.last().getByText('This picture is no longer kept.', {exact: true}).count(), 2)
 assert.deepEqual(await small(detail), [])

 // The one that did not arrive says so in its place. It comes when it is opened, and then stands in the list as well.
 await views.nth(1).getByText('Your PC did not send this picture. Open it to try again.').waitFor()
 assert.equal(await page.locator('.toast2').count(), 0)
 await views.nth(1).scrollIntoViewIfNeeded()
 await page.screenshot({path: '.state-remote-picture-lost.png', animations: 'disabled'})
 await views.nth(1).getByRole('button').click()
 const full = page.locator('.pic-dialog')
 await full.locator('img').waitFor()
 await full.getByRole('button', {name: 'Close picture'}).click()
 await full.waitFor({state: 'detached'})
 assert.deepEqual(
  (await shown(views.nth(1).locator('img'))).map(({natural}) => natural),
  [390]
 )
 assert.deepEqual(files().toSorted(), [0, 1, 2, 3, 4].flatMap(n => ['after-' + n + '.jpg', ...(n === 2 ? [] : ['before-' + n + '.jpg'])]).toSorted())
 assert.equal(pictured.most, 1, 'one picture at a time')

 // In full size both versions lie on top of each other. Nothing travels a second time.
 await views.first().getByRole('button').last().click()
 assert.deepEqual(
  (await shown(full.locator('img:visible'))).map(({src, width}) => [src === stored('after-1.jpg'), width]),
  [[true, 1280]]
 )
 await full.getByRole('button', {name: 'Before', exact: true}).click()
 assert.deepEqual(
  (await shown(full.locator('img:visible'))).map(({src}) => src === stored('before-1.jpg')),
  [true]
 )
 assert.deepEqual(await small(full), [])
 assert.deepEqual(
  await full.evaluate(dialog => {
   const {left, top, width, height} = dialog.getBoundingClientRect()
   return [left, top, width === innerWidth, height === innerHeight]
  }),
  [0, 0, true, true]
 )
 await pictures(page, 'picture-full')
 await page.setViewportSize(phone)
 await page.keyboard.press('Escape')
 await full.waitFor({state: 'detached'})
 assert.ok(await detail.isVisible(), 'the change stays open behind a closed picture')
 await detail.getByRole('button', {name: 'Changes', exact: true}).click()
 await detail.locator('.rv-code').waitFor()
 await tab.click()
 await views.first().locator('img').nth(1).waitFor()
 await pictures(page, 'pictures')
 await page.setViewportSize(phone)
 assert.equal(files().length, 9)

 // No pictures were taken of the next version. Those of this one do not stand for it.
 await detail.getByRole('button', {name: 'Send back', exact: true}).click()
 await detail.getByRole('textbox').fill('A little darker, please.')
 await detail.getByRole('button', {name: 'Send back', exact: true}).click()
 const work = () => pc.jobs.filter(job => job.options.write)[1]
 await until(work, 'the worker to continue')
 fs.writeFileSync(path.join(change.dir, 'site', 'color.css'), 'body {color: teal}\n')
 work().finish('DONE')
 await tab.waitFor({state: 'detached'})
 assert.equal(await detail.getByRole('button', {name: 'Overview', exact: true}).getAttribute('aria-pressed'), 'true')
 await done()
})

test('the owner compares the attempts of several models on the phone and picks one', windows, async t => {
 const models = [
  {model: 'gpt-6.3-astra', effort: 'low'},
  {model: 'claude-opus', effort: 'high'}
 ]
 const pc = await website(t, {choices: models.map(({model, effort}) => ({name: model, levels: [effort]}))})
 const {b, jobs, send} = pc
 const title = 'Print the price list'
 const {id} = await send('add', {title})
 await send('contest', {id, models})
 await send('deploy', {id, profile: 'Developer'})
 const workers = () => jobs.filter(job => job.options.write)
 await until(() => workers().length === 2, 'both attempts to start')
 for (const worker of workers()) worker.finish('DONE')
 const judge = () => jobs.find(job => !job.options.write)
 await until(judge, 'the comparison to start')
 judge()?.finish(JSON.stringify({pick: 2, reasons: 'Attempt 2 prints every price.'}))
 const picked = pc.b.runs.find((/** @type {{task: string}} */ run) => run.task === id + '-a2')
 await until(() => pc.step({task: id}).status === 'Awaiting approval', 'the recommendation')
 const {candidate} = picked

 const {page, questions, sent, go, done} = await visit(pc, phone)
 const attempts = page.locator('dialog#contest[open]')
 const detail = page.locator('#run-detail')
 const bar = detail.locator('footer')
 const choose = bar.getByRole('button', {name: 'Choose attempt 2', exact: true})
 await go('project', 'attention')
 const entry = page.locator('.alert-list > .panel').filter({hasText: title})
 await entry.getByText('Attempt 2 prints every price.').waitFor()
 await entry.getByRole('button', {name: 'Compare attempts'}).click()
 // The choice needs the change itself, as an approval does.
 await attempts.getByText('View the change of an attempt to choose it.').waitFor()
 assert.equal(await attempts.getByRole('button', {name: /^Choose attempt/}).count(), 0)
 assert.deepEqual(await small(attempts), [])
 await pictures(page, 'attempts')
 await page.setViewportSize(phone)
 const view = attempts.locator('.ct-attempt').filter({hasText: 'Recommended'}).getByRole('button', {name: 'View change'})
 await view.click()
 await detail.getByText('Attempt 2 · Developer').waitFor()
 assert.deepEqual(await labels(bar), ['Compare attempts', 'Send back', 'Read the change'])
 await bar.getByRole('button', {name: 'Compare attempts'}).click()
 await detail.waitFor({state: 'detached'})
 await view.click()
 await bar.getByRole('button', {name: 'Read the change'}).click()
 await detail.locator('.rv-code').waitFor()
 assert.deepEqual(await labels(bar), ['Compare attempts', 'Send back', 'Choose attempt 2'])
 assert.deepEqual(await small(detail), [])
 await pictures(page, 'attempt')
 await page.setViewportSize(phone)
 await choose.click()
 await detail.locator('.rv-state').getByText('Merged').waitFor()
 assert.deepEqual(sent('choose'), [{op: 'choose', board: b.name, id, attempt: id + '-a2', candidate}])
 assert.deepEqual(
  questions.map(text => text.split('\n')[0]),
  ['Choose attempt 2?']
 )
 // The comparison is over, so nothing of it stays behind the merged change.
 assert.equal(await attempts.count(), 0)
 assert.deepEqual([pc.step({task: id}).status, picked.merge], ['Succeeded', candidate])
 await done()
})

test('the owner answers permission requests on the phone', async t => {
 const pc = await asking(t, {confirm: 'signin'})
 pc.b.tasks[0].title = 'Install the sound library'
 const minutes = 60_000
 const {page, questions, owner, sent, go, lesson, uses, done} = await visit(pc, phone)
 const card = page.locator('.rq-card')
 const allow = card.getByRole('button', {name: 'Allow once'})
 const deny = card.getByRole('button', {name: 'Deny'})
 /** @param {number} count */
 const answered = count => until(() => pc.answers.length === count, 'answer ' + count)
 const ends = Date.now() + 29 * minutes + 41_000
 pc.ask(install, {...wish, expiresAt: ends})
 await go('project', 'attention')

 // The website sign-in is enough here, so the phone is never asked for a fingerprint.
 await card.getByText('Confirmed by your website sign-in').waitFor()
 assert.deepEqual(await parts(card), labelled)
 const clock = card.locator('time')
 const first = await clock.innerText()
 assert.match(first, /^29:[34]\d left$/)
 await page.waitForFunction(text => document.querySelector('.rq-card time')?.textContent !== text, first)
 assert.deepEqual(await small(card), [])
 await pictures(page, 'request', card)
 await page.setViewportSize(phone)
 // The list of active runs leads here, too.
 await go('agents', 'active')
 await page.getByRole('button', {name: 'Review permission'}).click()
 await deny.click()
 await answered(1)
 const request = {op: 'permit', board: pc.b.name, id: pc.run.id, key: '1'}
 assert.deepEqual(sent('permit'), [{...request, expiresAt: ends, allow: false}])
 await card.waitFor({state: 'detached'})
 assert.deepEqual(questions, [], 'a no is never questioned')
 pc.ask(install, {...wish, expiresAt: ends + 1})
 // The question repeats the command. A no to it sends nothing.
 owner.accepts = false
 await allow.click()
 assert.deepEqual([questions, sent('permit').length], [[repeated], 1])
 owner.accepts = true
 await allow.click()
 await answered(2)
 assert.deepEqual(sent('permit')[1], {...request, expiresAt: ends + 1, allow: true})
 assert.deepEqual(pc.answers, [
  ['1', false],
  ['1', true]
 ])
 assert.deepEqual(await uses(), [])
 await card.waitFor({state: 'detached'})

 // What cannot be shown completely can only be denied here. More than four requests continue on the PC.
 pc.ask('curl -H "Authorization: Bearer ' + 'a1B2'.repeat(12) + '" https://example.invalid')
 await card.getByText('Answer this one at your PC').waitFor()
 assert.deepEqual([await allow.count(), await deny.count()], [0, 1])
 await deny.click()
 await answered(3)
 await card.waitFor({state: 'detached'})
 for (const id of ['1', '2', '3', '4', '5']) pc.ask('npm run step' + id, {id})
 await page.getByText('1 more request waits at your PC').waitFor()
 assert.equal(await card.count(), 4)
 for (const id of ['1', '2', '3', '4', '5']) await pc.pc('permit', {id: pc.run.id, key: id, allow: false})
 await card.first().waitFor({state: 'detached'})

 // With a fingerprint for every yes, this phone first pairs itself and then waits for the PC.
 const cdp = await page.context().newCDPSession(page)
 await cdp.send('WebAuthn.enable')
 const {authenticatorId} = await cdp.send('WebAuthn.addVirtualAuthenticator', {
  options: {protocol: 'ctap2', transport: 'internal', hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true}
 })
 await pc.allow({confirm: 'passkey'})
 pc.ask(install, {...wish, expiresAt: ends + 2})
 const pair = card.getByRole('button', {name: 'Pair this device'})
 await pair.waitFor()
 assert.deepEqual([await allow.count(), await deny.count()], [0, 1])
 assert.deepEqual(await small(card), [])
 await pictures(page, 'pair', card)
 await page.setViewportSize(phone)
 await pair.click()
 await until(() => pc.db.remoteControl.devices.length === 1, 'the phone to be known')
 const [device] = pc.db.remoteControl.devices
 const number = device.code.slice(0, 3) + ' ' + device.code.slice(3)
 await card.getByText(number).waitFor()
 assert.equal(await allow.count(), 0)
 await pictures(page, 'waiting', card)
 await page.setViewportSize(phone)
 const [[, options]] = await uses()
 assert.deepEqual(options.pubKeyCredParams, [{type: 'public-key', alg: -7}])
 assert.deepEqual(options.authenticatorSelection, {authenticatorAttachment: 'platform', residentKey: 'discouraged', userVerification: 'required'})
 assert.deepEqual([options.attestation, options.rp.id], ['none', 'stats.liquidbrain.games'])

 // Settings shows the same number, also after a reload.
 await go('settings', 'connections')
 const devices = page.locator('#devices')
 await devices.getByText(number).waitFor()
 await page.reload()
 await go('settings', 'connections')
 await devices.getByText(number).waitFor()
 assert.deepEqual(await small(devices), [])
 await devices.screenshot({path: '.state-remote-device-waiting.png', animations: 'disabled'})
 assert.deepEqual([...new Set(await spaces(page))], [12])
 await pc.pc('device', {id: device.id, action: 'allow'})
 await devices.getByText('This device can confirm').waitFor()
 assert.equal(await devices.getByRole('button', {name: 'Pair this device'}).count(), 0)

 // While the website sign-in is enough, the phone does not promise a fingerprint.
 await pc.allow({confirm: 'signin'})
 await devices.getByText('your website sign-in is enough').waitFor()
 assert.doesNotMatch(await devices.innerText(), /can confirm|it asks for/)
 await pc.allow({confirm: 'passkey'})
 await devices.getByText('This device can confirm').waitFor()

 // A finger the phone does not know changes nothing. The right one allows this one request.
 await go('project', 'attention')
 await allow.waitFor()
 await cdp.send('WebAuthn.setUserVerified', {authenticatorId, isUserVerified: false})
 // The same question comes before the fingerprint.
 const before = [questions.length, sent('permitStart').length]
 owner.accepts = false
 await allow.click()
 assert.deepEqual([questions.length, sent('permitStart').length], [before[0] + 1, before[1]])
 assert.equal(questions.at(-1), repeated)
 owner.accepts = true
 await allow.click()
 await page.getByText('cancelled or took too long').waitFor()
 assert.equal(pc.answers.length, 8)
 await cdp.send('WebAuthn.setUserVerified', {authenticatorId, isUserVerified: true})
 await allow.click()
 await answered(9)
 const last = sent('permit').at(-1)
 assert.deepEqual(Object.keys(last?.assertion ?? {}).sort(), ['authenticatorData', 'clientDataJSON', 'id', 'signature'])
 assert.deepEqual({...last, assertion: undefined}, {...request, expiresAt: ends + 2, allow: true, assertion: undefined})
 assert.deepEqual(pc.answers.at(-1), ['1', true])
 assert.ok(
  pc.logs.some(line => line === 'Operator · One-time approval from ' + device.label),
  pc.logs.join('\n')
 )
 const asked = (await uses()).at(-1)[1]
 assert.deepEqual([asked.userVerification, asked.allowCredentials.length, asked.allowCredentials[0].transports], ['required', 1, ['internal']])

 // Removed at the PC, the phone has to pair again. Its old key is of no use, so a new one is made.
 await pc.pc('device', {id: device.id, action: 'remove'})
 await go('settings', 'connections')
 await devices.getByRole('button', {name: 'Pair this device'}).click()
 await until(() => pc.db.remoteControl.devices.length === 1, 'the phone to be known again')
 assert.notEqual(pc.db.remoteControl.devices[0].id, device.id)
 await devices.getByText('Allow').first().waitFor()
 // The panel is there under either setting, and gone while the switch is off.
 await pc.allow({confirm: 'signin'})
 await devices.getByText('your website sign-in is enough').waitFor()
 await pc.allow({review: true, approvals: false})
 await devices.waitFor({state: 'detached'})

 // The help names the controls as they are on the screens above.
 const answering = await lesson('Review anywhere')
 for (const name of ['Allow once', 'Deny']) assert.ok(answering.includes(name), name)
 assert.ok((await lesson('Pair your phone')).includes('Pair this device'))
 await done()
})
