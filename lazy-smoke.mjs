// Lazy mode in a real browser, on This PC and on the website. Every button of the card sends exactly one correct request,
// and nothing is decided by accident. Run after npm run build and node studio-build.mjs --worker. All requests end in
// Playwright. No live engine, credentials, worktrees or agents.
import assert from 'node:assert/strict'
import {mkdirSync, readFileSync} from 'node:fs'
import path from 'node:path'
import {setTimeout} from 'node:timers/promises'
import {gunzipSync} from 'node:zlib'
import {chromium} from 'playwright-core'
import {beginContest} from './engine/coordinator/contest.ts'
import {makeTask} from './engine/coordinator/core.ts'
import {ownerPayload, restore} from './engine/workspace/store.ts'
import {remoteRequest} from './integrations/remote/remote-bridge.mjs'
import {remoteDefaults} from './integrations/remote/remote-control.ts'
import {assets, html} from './.state-cloud/orbit-bundle.js'

/** @import {Browser, Page} from 'playwright-core' */
/** @typedef {{op: string, board?: string, id?: string, text?: string, seen?: number, key?: string, allow?: boolean, candidate?: string, action?: string, auto?: boolean}} Request */
/** @typedef {{EventSource: new (url: string) => {close(): void}, fixtureUpdate?: () => Promise<void>}} FixtureWindow */

const dist = path.resolve(import.meta.dirname, process.env.ORBIT_TEST_DIST || 'dist')
const shots = process.env.ORBIT_SHOTS
const origin = 'https://nexus-lazy.invalid'
const name = 'Northstar'
const [first, second] = ['1'.repeat(40), '2'.repeat(40)]
const patch = 'diff --git a/src/trail.ts b/src/trail.ts\n--- a/src/trail.ts\n+++ b/src/trail.ts\n@@ -1 +1 @@\n-const old = 1\n+const next = 2\n'
const READS = ['evidence', 'opened']

/** A project in which nothing needs the owner yet. Each test adds what it is about. */
function fixture() {
 const root = path.resolve('fixture', name)
 const saved = {name, root, ownerProject: {name, root}, mode: 'verified', check: 'fixture', sessionId: 'session-1'}
 const db = restore(JSON.stringify({boards: [saved]}), root)
 db.remoteControl = {...remoteDefaults, review: true, approvals: true, confirm: 'signin'}
 const [b] = db.boards
 const now = Date.now()
 const choices = [{name: db.model, levels: ['low', 'medium', 'high']}]
 /** @param {string} id @param {string} title @param {string} status @param {object} [more] */
 const task = (id, title, status, more = {}) => {
  const made = {...makeTask(title), id, status, profile: 'Developer', ...more}
  b.tasks.push(made)
  return made
 }
 /** @param {string} id @param {string} of @param {string} status @param {object} [more] */
 const run = (id, of, status, more = {}) => {
  const made = {
   id,
   task: of,
   role: 'Builder',
   main: true,
   mode: 'manual',
   profile: 'Developer',
   model: db.model,
   effort: db.effort,
   attempt: 1,
   status,
   phase: status,
   time: now - 600000,
   last: now,
   approvals: /** @type {object[]} */ ([]),
   ...(status === 'Running' ? {live: true, phase: 'Implementing'} : {finished: now - 60000}),
   ...more
  }
  b.runs.unshift(made)
  return made
 }
 const history = Array.from({length: 31}, (_, i) => ({at: now - (30 - i) * 1000, cpu: 22, gpu: 8, ram: 14 * 1024 ** 3}))
 const resources = {...history[30], history, total: 32 * 1024 ** 3}
 const store = {db, choices, payload: () => ownerPayload(db, choices, resources), resources: () => resources}
 /** @type {Request[]} */
 const sent = []
 /** What the next request is refused with. */
 const refuse = {why: '', cut: false}
 const engine = {
  /** @param {Request} msg */
  handle: async msg => {
   if (msg.op === 'evidence') {
    const [shown] = JSON.parse(store.payload()).boards
    return {run: shown.runs.find((/** @type {{id: string}} */ r) => r.id === msg.id), patch, truncated: refuse.cut, hidden: [], unreadable: []}
   }
   if (READS.includes(msg.op) || msg.action === 'suggest') return {}
   // As it would arrive over the network, without empty fields.
   sent.push(JSON.parse(JSON.stringify(msg)))
   if (refuse.why) throw Error(refuse.why)
   return {}
  }
 }
 return {store, db, b, engine, sent, refuse, task, run, now}
}

/** @param {Browser} browser @param {boolean} studio @param {{width: number, height: number}} viewport */
async function open(browser, studio, viewport) {
 const made = fixture()
 const {store, engine} = made
 /** @type {string[]} */
 const errors = []
 const page = await browser.newPage({viewport, serviceWorkers: 'block', reducedMotion: 'reduce'})
 page.setDefaultTimeout(7500)
 page.on('pageerror', err => errors.push(err.message))
 page.on('dialog', async d => {
  errors.push('Unexpected prompt ' + d.message())
  await d.dismiss()
 })
 await page.routeWebSocket('**/*', () => {})
 if (!studio)
  await page.addInitScript(() => {
   // The local client subscribes once. The test sends the next payload when something has changed. Its socket never opens,
   // so every request takes the same way.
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
   Object.defineProperty(window, 'WebSocket', {
    value: class {
     static OPEN = 1
     readyState = 0
     close() {}
    }
   })
  })
 await page.route('**/*', async route => {
  const req = route.request()
  const url = new URL(req.url())
  const p = url.pathname
  if (url.origin !== origin) {
   errors.push('Unexpected network request')
   return route.abort()
  }
  if (p === (studio ? '/orbit/app' : '/')) return route.fulfill({contentType: 'text/html', body: studio ? html : readFileSync(path.join(dist, 'index.html'))})
  if (studio ? Object.hasOwn(assets, p) : /^\/assets\/[\w.-]+\.(js|css)$/.test(p))
   return route.fulfill({
    contentType: p.endsWith('.css') ? 'text/css' : 'text/javascript',
    body: studio ? gunzipSync(Buffer.from(assets[p], 'base64')) : readFileSync(path.join(dist, p))
   })
  if (!studio && p === '/events') return route.fulfill({contentType: 'application/json', body: store.payload()})
  if (studio && p === '/orbit/data') return route.fulfill({json: await remoteRequest(store, engine, {op: 'dashboard', board: name})})
  if (studio && p === '/orbit/monitor') return route.fulfill({json: {events: []}})
  if (p === (studio ? '/orbit/action' : '/api') && req.method() === 'POST') {
   const msg = req.postDataJSON()
   if (studio) {
    const reply = await remoteRequest(store, engine, msg)
    return route.fulfill(reply.error ? {status: 409, json: reply} : {json: reply})
   }
   try {
    return await route.fulfill({json: await engine.handle(msg)})
   } catch (e) {
    return route.fulfill({status: 400, json: {error: e instanceof Error ? e.message : String(e)}})
   }
  }
  errors.push('Unexpected request ' + p)
  return route.abort()
 })
 const card = page.locator('.lz-need')
 /** @param {string} label */
 const button = label => card.getByRole('button', {name: label, exact: true})
 const load = async () => {
  await page.goto(origin + (studio ? '/orbit/app' : '/'))
  await page.locator('.lz,.orbit').first().waitFor()
 }
 /** Shows what the engine has now. */
 const refresh = async () => {
  if (studio) {
   const answer = page.waitForResponse(response => new URL(response.url()).pathname === '/orbit/data')
   await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')))
   await answer
   return void (await page.waitForTimeout(50))
  }
  await page.evaluate(() => {
   /** @type {FixtureWindow} */
   const fixtureWindow = window
   return fixtureWindow.fixtureUpdate?.()
  })
 }
 /** Nothing on the page is wider than the screen. */
 const fits = async (/** @type {string} */ what) => {
  const wide = await page.evaluate(() => {
   const out = [...document.querySelectorAll('.lz-talk *,.lz-see>.lz-list *,.lz-bar *')].filter(el => {
    const box = el.getBoundingClientRect()
    return box.width > 0 && (box.right > innerWidth + 1 || box.left < -1) && !el.closest('.rv-code,pre,.lz-menu')
   })
   return {page: document.documentElement.scrollWidth > innerWidth, out: out.map(el => el.tagName + '.' + el.className)}
  })
  assert.deepEqual(wide, {page: false, out: []}, what + ' is wider than the screen')
 }
 const snap = async (/** @type {string} */ what) => {
  if (!shots) return
  mkdirSync(shots, {recursive: true})
  await page.screenshot({path: path.join(shots, (studio ? 'website-' : 'pc-') + what + '.png')})
 }
 return {...made, page, errors, card, button, load, refresh, fits, snap}
}
/** @typedef {Awaited<ReturnType<typeof open>>} Lazy */

/** The one request that was sent, without the project it names. A second one would come right after it. */
const only = async (/** @type {Request[]} */ sent) => {
 for (let i = 0; i < 100 && !sent.length; i++) await setTimeout(20)
 await setTimeout(150)
 assert.equal(sent.length, 1, JSON.stringify(sent))
 const [{board, auto = false, ...request}] = sent
 assert.deepEqual([board, auto], [name, false])
 sent.length = 0
 return request
}
/** Long enough for a request that must not come. */
const quiet = async (/** @type {Page} */ page, /** @type {Request[]} */ sent) => {
 await page.waitForTimeout(250)
 assert.deepEqual(sent, [])
}
/** Presses twice as fast as a person can. The card is new for a moment at first, and then nothing on it can be pressed. */
const twice = async (/** @type {Lazy} */ {button}, /** @type {string} */ label) => {
 const it = button(label)
 await it.waitFor()
 for (let i = 0; await it.isDisabled(); i++) {
  assert.ok(i < 100, label + ' stays locked')
  await setTimeout(50)
 }
 await it.dblclick({force: true})
}

/** @param {Lazy} lazy @param {boolean} studio */
async function switching(lazy, studio) {
 const {page, load} = lazy
 await load()
 await page.getByRole('button', {name: 'Lazy mode', exact: true}).click()
 await page.locator('.lz').waitFor()
 await page.reload()
 await page.locator('.lz').waitFor()
 await page.getByRole('button', {name: 'Full view', exact: true}).click()
 await page.locator('.rail').first().waitFor()
 await page.reload()
 await page.locator('.rail').first().waitFor()
 assert.equal(await page.locator('.lz').count(), 0)
 await page.getByRole('button', {name: 'Lazy mode', exact: true}).click()
 await page.locator('.lz').waitFor()
 assert.equal(await page.locator('.lz-need').count(), 0, 'nothing needs the owner yet')
 if (!studio) assert.equal(await page.evaluate(() => document.activeElement?.id), 'message', 'dictation can begin right away')
}

/** @param {Lazy} lazy */
async function question(lazy) {
 const {b, page, sent, card, button, refresh, task, now} = lazy
 task('ice', 'Build the ice level', 'Planned')
 task('snow', 'Snow in the ice level', 'Planned')
 const asked = 'Shall I start "Build the ice level" and "Snow in the ice level"?\n\nJust say yes or no.'
 const ask = (/** @type {number} */ time) =>
  b.chat.push({
   who: 'Coordinator',
   time,
   text: 'I would do it in two steps.\n\n' + asked,
   offer: {
    asked,
    deeds: [{do: 'start', tasks: ['ice', 'snow']}],
    card: {title: 'Shall I start these two?', items: ['Build the ice level', 'Snow in the ice level'], note: 'I ask you first.'}
   }
  })
 ask(now - 5000)
 await refresh()
 await card.getByText('Shall I start these two?').waitFor()
 assert.equal(await page.getByText('Just say yes or no.').count(), 0, 'the question is asked once, on the card')
 assert.equal(await button('Yes').isDisabled(), true, 'a new card rests')
 // Enter in the text box belongs to the text box.
 await page.locator('#message').press('Enter')
 await quiet(page, sent)
 await twice(lazy, 'Yes')
 assert.deepEqual(await only(sent), {op: 'chat', text: 'Yes', seen: now - 5000})
 b.chat.push({who: 'You', text: 'Yes', time: now - 4000})
 ask(now - 3000)
 await refresh()
 await twice(lazy, 'No')
 assert.deepEqual(await only(sent), {op: 'chat', text: 'No', seen: now - 3000})
 // Spoken or typed, a yes to the question on the card counts as well.
 b.chat.push({who: 'You', text: 'No', time: now - 2000})
 ask(now - 1000)
 await refresh()
 await page.waitForTimeout(300)
 await page.locator('#message').fill('Yes, please')
 await page.locator('#message').press('Enter')
 assert.deepEqual(await only(sent), {op: 'chat', text: 'Yes, please', seen: now - 1000})
 b.chat.push({who: 'You', text: 'Yes, please', time: Date.now()})
 for (const t of b.tasks) t.status = 'Succeeded'
 await refresh()
 await card.waitFor({state: 'detached'})
}

/** @param {Lazy} lazy */
async function permission(lazy) {
 const {page, sent, card, button, refresh, task, run, b} = lazy
 task('slide', 'Make the floor slippery', 'Running')
 const worker = run('r-slide', 'slide', 'Running')
 const ask = (/** @type {string} */ id) => {
  const expiresAt = Date.now() + 1800000
  worker.approvals = [{id, expiresAt, patch: false, action: 'npm install three-stdlib', folder: 'C:\\fixture', reason: 'I need it for the floor.'}]
  return expiresAt
 }
 let expiresAt = ask('p1')
 await refresh()
 await card.getByText('npm install three-stdlib').waitFor()
 await card.getByText('I need it for the floor.').waitFor()
 // A spoken yes never answers a permission.
 for (const word of ['yes', 'Okay.', 'no']) {
  await page.locator('#message').fill(word)
  await page.locator('#message').press('Enter')
  await page.getByText('Please use the buttons on the card for this one.').waitFor()
  await quiet(page, sent)
 }
 await page.locator('#message').fill('')
 // Two fast taps reach only the second question.
 await twice(lazy, 'Allow once')
 await card.getByText('Really allow this once?').waitFor()
 await quiet(page, sent)
 assert.equal(await button('Yes, allow once').isDisabled(), true)
 await card.getByText('npm install three-stdlib').waitFor()
 await twice(lazy, 'Yes, allow once')
 assert.deepEqual(await only(sent), {op: 'permit', id: 'r-slide', key: 'p1', expiresAt, allow: true})
 expiresAt = ask('p2')
 await refresh()
 await twice(lazy, 'Don’t allow')
 assert.deepEqual(await only(sent), {op: 'permit', id: 'r-slide', key: 'p2', expiresAt, allow: false})
 ask('p3')
 await refresh()
 await twice(lazy, 'Explain it to me')
 assert.deepEqual(await only(sent), {op: 'chat', text: '/explain r-slide p3'})
 await card.getByText('npm install three-stdlib').waitFor()
 worker.approvals = []
 Object.assign(worker, {live: false, status: 'Succeeded'})
 for (const t of b.tasks) t.status = 'Succeeded'
 await refresh()
 await card.waitFor({state: 'detached'})
}

/** @param {Lazy} lazy @param {boolean} studio */
async function finished(lazy, studio) {
 const {page, sent, refuse, card, button, refresh, task, run} = lazy
 const step = task('trail', 'Rainbow trail behind the ball', 'Awaiting approval')
 const change = run('r-trail', 'trail', 'Awaiting approval', {candidate: first, pending: first, dir: 'fixture', plain: 'The ball leaves a rainbow behind.'})
 await refresh()
 await card.getByText('The ball leaves a rainbow behind.').waitFor()
 await card.getByText('adds it only if the test passes').waitFor()
 // The code is there for whoever wants to see it.
 assert.equal(await card.locator('.rv-patch').count(), 0)
 await button('Show me the code').click()
 await card.locator('.rv-patch').getByText('+const next = 2').waitFor()
 await button('Hide the code').click()
 // A change that could not be shown completely is never added from here.
 refuse.cut = true
 await page.reload()
 await card.getByText(studio ? 'You can add this one only at your PC.' : 'too long to show here completely').waitFor()
 await page.waitForTimeout(1600)
 assert.equal(await card.locator('.lz-yes:enabled').count(), 0)
 refuse.cut = false
 await page.reload()
 await card.getByText('adds it only if the test passes').waitFor()
 // Another version is another card: its buttons rest again, and only the new version can be added.
 await page.waitForTimeout(1600)
 Object.assign(change, {candidate: second, pending: second})
 await refresh()
 await page.waitForFunction(() => [...document.querySelectorAll('.lz-need .lz-yes')].every(el => el instanceof HTMLButtonElement && el.disabled))
 refuse.why = studio ? 'Request has expired' : 'All agent slots are busy'
 await twice(lazy, 'Add it')
 assert.deepEqual(await only(sent), {op: 'approve', id: 'r-trail', candidate: second})
 await card.getByRole('alert').waitFor()
 if (!studio) assert.match(await card.getByRole('alert').innerText(), /^All agents are busy right now/)
 refuse.why = ''
 await twice(lazy, 'Add it')
 assert.deepEqual(await only(sent), {op: 'approve', id: 'r-trail', candidate: second})
 step.status = 'Succeeded'
 await refresh()
 await card.waitFor({state: 'detached'})
 step.status = 'Awaiting approval'
 await refresh()
 // Throwing work away is asked once more.
 const dialog = page.locator('dialog.ds-dialog[open]')
 await twice(lazy, 'Throw it away')
 await dialog.getByRole('button', {name: 'Cancel', exact: true}).click()
 await quiet(page, sent)
 await twice(lazy, 'Throw it away')
 await dialog.getByRole('button', {name: 'Throw it away', exact: true}).click()
 assert.deepEqual(await only(sent), {op: 'decline', id: 'r-trail'})
 await page.reload()
 await twice(lazy, 'Change something')
 await card.waitFor({state: 'detached'})
 await page.getByText('About: Rainbow trail behind the ball').waitFor()
 await page.locator('#message').fill('Make it wider')
 await page.locator('#message').press('Enter')
 await page.getByText('Passed on.').waitFor()
 assert.deepEqual(await only(sent), {op: 'resume', id: 'r-trail', text: 'Make it wider'})
 step.status = 'Succeeded'
 await refresh()
}

/** @param {Lazy} lazy @param {boolean} studio */
async function stuck(lazy, studio) {
 const {page, sent, card, refresh, task, run} = lazy
 const step = task('music', 'Quieter music', 'Needs review')
 const work = run('r-music', 'music', 'Needs review', {checkStatus: 'failed'})
 await refresh()
 await card.getByText('“Quieter music” did not pass its test').waitFor()
 await twice(lazy, 'Try again')
 const {text = '', ...request} = await only(sent)
 assert.deepEqual(request, {op: 'resume', id: 'r-music'})
 assert.match(text, /^The owner asked you to try this again/)
 await page.reload()
 await twice(lazy, 'Leave it')
 if (studio) {
  // The website may not say so to the PC, so this device remembers it.
  await card.waitFor({state: 'detached'})
  await quiet(page, sent)
  await page.reload()
  await page.locator('.lz-row').first().waitFor()
  assert.equal(await card.count(), 0)
 } else {
  assert.deepEqual(await only(sent), {op: 'dismiss', id: 'r-music'})
  Object.assign(work, {dismissed: true})
  await refresh()
  await card.waitFor({state: 'detached'})
 }
 // Work that was left can still be tried again from its own page.
 await page.locator('.lz-row').filter({hasText: 'Quieter music'}).click()
 await page.locator('.lz-sheet').getByRole('button', {name: 'Try again', exact: true}).click()
 assert.equal((await only(sent)).op, 'resume')
 step.status = 'Succeeded'
 await refresh()
 await page.keyboard.press('Escape')
}

/** @param {Lazy} lazy */
async function others(lazy) {
 const {page, sent, b, db, card, button, refresh, task, run} = lazy
 const route = {model: db.model, effort: 'high'}
 const step = task('logo', 'Draw the logo', 'Planned', {contest: {models: [route, {model: 'claude-opus', effort: 'high'}]}})
 const attempts = beginContest(b, step)
 b.auto = []
 for (const [i, attempt] of attempts.entries()) {
  attempt.status = 'Awaiting approval'
  run('try-' + i, attempt.id, 'Awaiting approval', {candidate: String(i + 3).repeat(40)})
 }
 step.status = 'Awaiting approval'
 await refresh()
 await card.getByText('Pick the best result for “Draw the logo”').waitFor()
 await page.waitForTimeout(1600)
 await button('Compare').click()
 await page.locator('dialog#contest[open]').getByRole('button', {name: 'Close', exact: true}).click()
 await quiet(page, sent)
 b.tasks = b.tasks.filter((/** @type {{id: string, parent?: string}} */ t) => t.id !== 'logo' && t.parent !== 'logo')
 b.runs = b.runs.filter((/** @type {{id: string}} */ r) => !r.id.startsWith('try-'))

 task('next', 'Best times', 'Planned')
 Object.assign(b, {auto: ['next'], paused: true, pausedBy: 'restart'})
 await refresh()
 await card.getByText('One task waits to go on.').waitFor()
 await twice(lazy, 'Continue')
 assert.deepEqual(await only(sent), {op: 'resumeQueue'})
 Object.assign(b, {auto: [], paused: false, pausedBy: undefined, budget: 10, used: 10})

 // What only the full view can settle opens there, without leaving lazy mode for good.
 await refresh()
 await card.getByText('This project has used up its limit').waitFor()
 await page.waitForTimeout(1600)
 await button('Change the limit').click()
 await page.locator('#tab-settings[aria-selected=true]').waitFor()
 await page.reload()
 await card.waitFor()
 Object.assign(b, {budget: 0, used: 0})
 b.tasks = b.tasks.filter((/** @type {{id: string}} */ t) => t.id !== 'next')
 await refresh()
 await card.waitFor({state: 'detached'})
}

/** @param {Lazy} lazy */
async function order(lazy) {
 const {page, sent, card, button, refresh, task, run} = lazy
 task('a', 'First piece', 'Failed')
 run('r-a', 'a', 'Failed')
 task('c', 'Second piece', 'Failed')
 run('r-c', 'c', 'Failed')
 await refresh()
 await card.getByText('“First piece” did not work out').waitFor()
 await card.getByRole('button', {name: /^1 of 2/}).click()
 await card.getByText('“Second piece” did not work out').waitFor()
 await card.getByRole('button', {name: /^2 of 2/}).click()
 await card.getByText('“First piece” did not work out').waitFor()
 // Something more urgent waits behind the card that is open.
 task('d', 'Third piece', 'Running')
 const worker = run('r-d', 'd', 'Running')
 worker.approvals = [{id: 'p9', expiresAt: Date.now() + 1800000, patch: false, action: 'dir', folder: '', reason: ''}]
 await refresh()
 await card.getByRole('button', {name: /^2 of 3/}).waitFor()
 await card.getByText('“First piece” did not work out').waitFor()
 // A task in the list brings up its own card.
 await page.locator('.lz-row').filter({hasText: 'Third piece'}).click()
 await card.getByText('An agent asks for permission').waitFor()
 // Everything works with the keyboard alone, and nothing moves for someone who does not want that.
 await page.waitForTimeout(1600)
 await button('Don’t allow').focus()
 await page.keyboard.press('Tab')
 await page.keyboard.press('Enter')
 await card.getByText('Really allow this once?').waitFor()
 await page.keyboard.press('Enter')
 await quiet(page, sent)
 assert.equal(await page.evaluate(() => document.getAnimations().filter(a => a.playState === 'running').length), 0)
}

/** @param {Browser} browser @param {boolean} studio */
async function phone(browser, studio) {
 const lazy = await open(browser, studio, {width: 360, height: 740})
 const {page, load, errors, card, button, task, run, fits, snap, refresh, sent} = lazy
 await page.addInitScript(() => localStorage.setItem('orbit.mode', '"lazy"'))
 const long = 'Averyveryverylongnamewithoutanyspacethatcouldneverfitonasmallphone'
 task('x', 'A task with a rather long name that needs more than one line, ' + long, 'Awaiting approval')
 run('r-x', 'x', 'Awaiting approval', {candidate: first, dir: 'fixture', plain: 'Everything is new. ' + long})
 task('y', 'Another one', 'Running')
 const worker = run('r-y', 'y', 'Running')
 worker.approvals = [{id: 'p1', expiresAt: Date.now() + 1800000, patch: false, action: 'npm install ' + long, folder: 'C:\\' + long, reason: long}]
 await load()
 await page.locator('.lz-row').first().waitFor()
 await fits('The list')
 await snap('phone-list')
 // On a phone the card is what there is to see about such a task.
 await page.locator('.lz-row').filter({hasText: 'Another one'}).click()
 await card.getByText('An agent asks for permission').waitFor()
 await fits('A permission')
 await snap('phone-permission')
 await card.getByRole('button', {name: /^1 of 2/}).click()
 await card.getByText('Everything is new.').waitFor()
 await page.waitForTimeout(1600)
 await button('Show me the code').click()
 await fits('A finished change')
 await snap('phone-finished')
 for (const label of ['Add it', 'Change something']) {
  const box = await button(label).boundingBox()
  assert.ok(box && box.height >= 44 && box.y + box.height <= 740, label + ' is in reach')
 }
 await page.getByRole('button', {name: 'Overview', exact: true}).click()
 await page.locator('.lz-row').first().waitFor()
 await refresh()
 await quiet(page, sent)
 assert.deepEqual(errors, [])
 await page.close()
}

/** The switches of the website are off: the card says where to decide, and offers nothing. */
async function closed(/** @type {Browser} */ browser) {
 const lazy = await open(browser, true, {width: 1366, height: 768})
 const {page, load, errors, card, db, task, run} = lazy
 db.remoteControl = {...remoteDefaults}
 await page.addInitScript(() => localStorage.setItem('orbit.mode', '"lazy"'))
 task('x', 'Trail', 'Awaiting approval')
 run('r-x', 'x', 'Awaiting approval', {candidate: first})
 task('y', 'Floor', 'Running')
 const worker = run('r-y', 'y', 'Running')
 worker.approvals = [{id: 'p1', expiresAt: Date.now() + 1800000, patch: false, action: 'secret command', folder: '', reason: ''}]
 await load()
 for (const [title, next] of [
  ['An agent asks for permission', /^1 of 2/],
  ['“Trail” is finished', /^2 of 2/]
 ]) {
  await card.getByText(title).waitFor()
  await card.getByText('Decide this on your PC.').waitFor()
  assert.equal(await card.locator('.lz-go button,.lz-links button').count(), 0)
  assert.equal(await page.getByText('secret command').count(), 0)
  await card.getByRole('button', {name: next}).click()
 }
 assert.deepEqual(errors, [])
 await page.close()
}

const browser = await chromium.launch({channel: 'msedge', headless: true})
try {
 for (const studio of [false, true]) {
  const lazy = await open(browser, studio, {width: 1366, height: 768})
  await switching(lazy, studio)
  await question(lazy)
  await permission(lazy)
  await finished(lazy, studio)
  await stuck(lazy, studio)
  await others(lazy)
  await order(lazy)
  assert.deepEqual(lazy.errors, [])
  await lazy.page.close()
  await phone(browser, studio)
  if (studio) await closed(browser)
  console.log('PASS ' + (studio ? 'Studio' : 'Local') + ' lazy mode')
 }
} finally {
 await browser.close()
}
