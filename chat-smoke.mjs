// Run after npm run build and node studio-build.mjs --worker. All requests
// terminate in Playwright. No live engine, credentials, worktrees or agents.
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import path from 'node:path'
import {gunzipSync} from 'node:zlib'
import {chromium} from 'playwright-core'
import {beginContest, closeContest} from './engine/coordinator/contest.ts'
import {makeTask} from './engine/coordinator/core.ts'
import {restore, ownerPayload} from './engine/workspace/store.ts'
import {remoteRequest} from './integrations/remote/remote-bridge.mjs'
import {remoteDefaults} from './integrations/remote/remote-control.ts'
import {assets, html} from './.state-cloud/orbit-bundle.js'

/** @import {Browser, Locator} from 'playwright-core' */
/** @import {Task} from './engine/workspace/graph.ts' */
/**
 * A run the stub engine starts. Guidance receipts read these fields.
 * @typedef {{id: string, task: string, profile: string}} FixtureRun
 */
/**
 * Where one guidance message went.
 * @typedef {{run: string, task: string, profile: string, status: string, reason: string}} Receipt
 */
/** @import {Job} from './engine/coordinator/schedule.ts' */
/** @typedef {{who: string, text: string, time: number, run?: string, job?: string, planIds?: string[], receipts?: Receipt[], offer?: object}} ChatEntry */
/**
 * The project fields the stub engine edits.
 * @typedef {{tasks: (Task & {attempts: number})[], runs: FixtureRun[], chat: ChatEntry[], auto: string[], jobs?: Job[]}} FixtureBoard
 */
/** @typedef {{op: 'chat', board: string, text: string, auto?: boolean, seen?: number}} ChatRequest */
/** @typedef {{op: 'queue', board: string, parallel: boolean}} QueueRequest */
/** @typedef {{op: 'job', board: string, action: string, id?: string, active?: boolean, job?: Partial<Job>}} JobRequest */
/** @typedef {{op: 'chatStyle', style: string}} StyleRequest */
/** @typedef {({op: 'edit'} | {op: 'graph'}) & {board: string, id: string, title: string}} EditRequest */
/** @typedef {{op: 'choose', board: string, id: string, attempt: string, candidate: string}} ChooseRequest */
/** @typedef {{op: 'decline', board: string, id: string}} DeclineRequest */
/** @typedef {{op: 'evidence', board: string, id: string, diff: boolean}} EvidenceRequest */
/**
 * The page globals the local fixture replaces. fixtureUpdate exists once the client subscribes.
 * @typedef {{EventSource: new (url: string) => {close(): void}, fixtureUpdate?: () => Promise<void>}} FixtureWindow
 */

const dist = path.resolve(import.meta.dirname, process.env.ORBIT_TEST_DIST || 'dist')
const origin = 'https://nexus-chat.invalid'
const requestPlan = 'Plan a faster way to search the catalog, with keyboard navigation.'
const typedStart = 'Go ahead and implement the plan.'
const question = 'Shall I start "Build the search controls", "Index the catalog" and "Check keyboard navigation"?'
const left = 'Okay, I’ll leave it as it is.'
const autoStart = 'Plan a printable price list for the catalog.'
const relay = 'Tell the developer to match complete words first.'
const single = 'Keep focus in the search field when results change.'
const broadcast = 'Use the same labels on desktop and mobile.'
const proposal = 'plan-1'
const actions = [requestPlan, typedStart, 'No', relay, '/guide ui@2\n' + single, '/guide ui@2,index@1\n' + broadcast]

/**
 * A step that three models have tried. The reviewer recommends the second attempt, and the third one has failed its check.
 * @param {FixtureBoard} b
 * @param {string} model
 */
function tryModels(b, model) {
 const recommendation = {attempt: 'prices-a2', reasons: 'Attempt 2 prints every price. Attempt 1 leaves out the discounts.'}
 const step = {
  ...makeTask('Print the price list'),
  id: 'prices',
  profile: 'Developer',
  contest: {
   models: [
    {model, effort: 'high'},
    {model: 'claude-opus', effort: 'high'},
    {model: 'claude-sonnet', effort: 'medium'}
   ]
  }
 }
 const waiting = b.auto
 b.tasks.push(step)
 const attempts = beginContest(b, step)
 b.auto = waiting
 Object.assign(step.contest, {recommendation, compared: true})
 step.status = 'Awaiting approval'
 const lines = [
  [310, 42],
  [96, 8],
  [12, 0]
 ]
 const runs = attempts.map((attempt, i) => {
  const passed = i < 2
  const status = passed ? 'Awaiting approval' : 'Needs review'
  const candidate = passed ? String(i + 1).repeat(40) : ''
  const [added, removed] = lines[i]
  attempt.status = status
  return {
   id: 'try-' + (i + 1),
   task: attempt.id,
   role: 'Builder',
   main: true,
   profile: 'Developer',
   mode: 'manual',
   model: attempt.model,
   effort: attempt.effort,
   status,
   phase: status,
   checkStatus: passed ? 'passed' : 'failed',
   candidate,
   pending: candidate,
   dir: 'fixture',
   files: 'src/prices.ts\nsrc/print.css',
   fileStats: [
    {path: 'src/prices.ts', added, removed},
    {path: 'src/print.css', added: 4, removed: 0}
   ],
   // The last attempt failed before Nexus could photograph its pages.
   ...(passed && {
    pictures: ['light', 'dark'].map((scheme, n) => {
     return {page: 'prices.html', width: 1280, scheme, before: 'before-' + n + '.jpg', after: 'after-' + n + '.jpg', changed: !n}
    })
   }),
   tokens: 21000 * (i + 1),
   time: Date.now() - 900000,
   finished: Date.now() - 600000 + i * 60000,
   approvals: []
  }
 })
 b.runs.unshift(...runs.toReversed())
 return step
}

/**
 * A page of the fixture as it looked after one attempt.
 * @param {string} address
 */
const photo = address =>
 '<svg xmlns="http://www.w3.org/2000/svg" width="1280" height="900"><rect width="1280" height="900" fill="#fff"/>' +
 Array.from(
  {length: 7},
  (_, i) => '<rect x="80" y="' + (90 + i * 110) + '" width="' + (address.includes('try-1') ? 620 : 1040 - i * 60) + '" height="52" rx="6" fill="#28506e"/>'
 ).join('') +
 '</svg>'

function fixture() {
 const name = 'Northstar',
  root = path.resolve('fixture', name)
 const db = restore(JSON.stringify({boards: [{name, root, ownerProject: {name, root}, mode: 'verified', check: 'fixture', sessionId: 'session-1'}]}), root)
 /** @type {FixtureBoard} */
 const b = db.boards[0]
 const choices = [{name: db.model, levels: ['low', 'medium', 'high', 'ultra']}]
 const history = Array.from({length: 31}, (_, i) => ({
  at: Date.now() - (30 - i) * 1000,
  cpu: 22 + Math.round(13 * Math.sin(i / 3)),
  gpu: 8 + Math.round(4 * Math.sin(i / 4)),
  ram: (14 + i / 50) * 1024 ** 3
 }))
 const resources = {...history.at(-1), history, total: 32 * 1024 ** 3}
 const store = {db, choices, payload: () => ownerPayload(db, choices, resources), resources: () => resources}
 /** @type {ChatRequest[]} */
 const sent = []
 /** @type {QueueRequest[]} */
 const launches = []
 /** @type {JobRequest[]} */
 const jobCalls = []
 /** @type {(ChooseRequest | DeclineRequest)[]} */
 const picks = []
 /** @type {EditRequest[]} */
 const edits = []
 b.jobs = [
  {
   id: 'job-1',
   name: 'Morning check',
   prompt: 'Look for failing tests in src/catalog.ts.',
   schedule: {kind: 'daily', time: '09:00'},
   active: true,
   start: 'propose',
   created: 1,
   next: Date.now() + 3600000,
   history: [
    {at: Date.now() - 90000000, status: 'done', reason: '2 tasks wait for you.'},
    {at: Date.now() - 3600000, status: 'skipped', reason: 'The project is paused.'}
   ]
  }
 ]
 /**
  * @param {string} who
  * @param {string} text
  * @param {Pick<ChatEntry, 'run' | 'job' | 'planIds' | 'receipts' | 'offer'>} [extra]
  */
 const push = (who, text, extra = {}) => b.chat.push({who, text, time: Date.now(), ...extra})
 const engine = {
  /** @param {ChatRequest | QueueRequest | JobRequest | StyleRequest | ChooseRequest | DeclineRequest | EvidenceRequest | EditRequest} msg */
  handle: async msg => {
   if (msg.op === 'edit' || msg.op === 'graph') {
    edits.push(msg)
    Object.assign(b.tasks.find(t => t.id === msg.id) ?? {}, {title: msg.title})
    return {id: msg.id}
   }
   if (msg.op === 'evidence') {
    const [shown] = JSON.parse(store.payload()).boards
    const patch = 'diff --git a/src/prices.ts b/src/prices.ts\n--- a/src/prices.ts\n+++ b/src/prices.ts\n@@ -1 +1 @@\n-const old = 1\n+const next = 2\n'
    return {run: shown.runs.find((/** @type {FixtureRun} */ r) => r.id === msg.id), patch}
   }
   if (msg.op === 'choose' || msg.op === 'decline') {
    picks.push(msg)
    const step = b.tasks.find(t => t.id === msg.id)
    const picked = msg.op === 'choose' ? b.runs.find(r => r.task === msg.attempt) : undefined
    closeContest(b, msg.id, ['prices-a1', 'prices-a2', 'prices-a3'], picked)
    for (const entry of [step, picked]) Object.assign(entry ?? {}, {status: picked ? 'Running' : 'Stopped'})
    return {}
   }
   if (msg.op === 'job') {
    jobCalls.push(msg)
    const [job] = b.jobs ?? []
    if (msg.action === 'run') push('You', job.prompt, {job: job.name})
    if (msg.action === 'save') Object.assign(job, msg.job)
    return {}
   }
   if (msg.op === 'chatStyle') {
    Object.assign(db, {chatStyle: msg.style})
    return {}
   }
   if (msg.op === 'queue') {
    launches.push(msg)
    b.auto = ['checks']
    b.runs = b.tasks.slice(0, 2).map((t, i) => {
     t.status = 'Running'
     return {
      id: i ? 'index' : 'ui',
      profile: t.profile,
      task: t.id,
      attempt: i ? 1 : 2,
      role: 'Builder',
      live: true,
      phase: 'Implementing',
      status: 'Running',
      time: Date.now(),
      last: Date.now(),
      approvals: [],
      model: db.model,
      effort: db.effort
     }
    })
    return {}
   }
   sent.push(msg)
   const text = msg.text.replace(/^\/guide [^\n]+\n/, '')
   push('You', text)
   if (text === requestPlan) {
    b.tasks = [
     {...makeTask('Build the search controls'), id: 'controls', profile: 'Frontend', detail: 'Keep keyboard focus visible as the results update.'},
     {...makeTask('Index the catalog'), id: 'catalog', profile: 'Developer'},
     {...makeTask('Check keyboard navigation'), id: 'checks', profile: 'QA Engineer', depends: ['controls', 'catalog']}
    ]
    push('Coordinator', 'I can split this into **three steps**. The first two can run in parallel. The final check needs both.', {
     run: proposal,
     planIds: b.tasks.map(t => t.id),
     offer: {}
    })
   } else if (text === typedStart) {
    push('Coordinator', question, {offer: {}})
   } else if (text === 'No') {
    push('Coordinator', left)
   } else {
    const recipients = text === relay ? [b.runs[1]] : text === single ? [b.runs[0]] : b.runs
    const receipts = recipients.map((r, i) => ({
     run: r.id,
     task: r.task,
     profile: r.profile,
     status: i ? 'queued' : 'sent',
     reason: i ? 'Waiting for the next turn' : ''
    }))
    push('Coordinator', 'Here’s where your instructions went.', {receipts})
   }
   return {}
  }
 }
 return {store, engine, board: b, sent, name, launches, jobCalls, picks, edits}
}

/**
 * @param {Browser} browser
 * @param {boolean} studio
 */
async function check(browser, studio) {
 const {store, engine, board: shownBoard, sent, name, launches, jobCalls, picks, edits} = fixture()
 let confirmed = false
 // An engine from before the answer style does not name it among its features.
 let older = false
 /** @param {{engineContract: {features: string[]}}} payload */
 const seen = payload => {
  const {engineContract} = payload
  return older ? {...payload, engineContract: {...engineContract, features: engineContract.features.filter(f => f !== 'chatStyle' && f !== 'talk')}} : payload
 }
 // Chat 'Send and start' requests (chat with auto:true). Recorded here, never passed to the engine.
 /** @type {ChatRequest[]} */
 const starts = []
 /** @type {string[]} */
 const errors = []
 const page = await browser.newPage({viewport: {width: 1440, height: 1040}, serviceWorkers: 'block', reducedMotion: 'reduce'})
 page.setDefaultTimeout(7500)
 page.on('pageerror', err => errors.push(err.message))
 // Starting planned work is confirmed in the in-app dialog. Any native prompt is unexpected.
 page.on('dialog', async d => {
  errors.push('Unexpected prompt ' + d.message())
  await d.dismiss()
 })
 /** @param {'accept' | 'cancel'} answer */
 const confirmLaunch = async answer => {
  const dialog = page.locator('dialog.ds-dialog[open]')
  await dialog.waitFor()
  assert.ok((await dialog.innerText()).includes('Run independent tasks in parallel in ' + name + '?'))
  if (answer === 'accept') confirmed = true
  await dialog.getByRole('button', {name: answer === 'accept' ? 'Start tasks' : 'Cancel', exact: true}).click()
  await dialog.waitFor({state: 'detached'})
 }
 const settle = () => page.evaluate(() => new Promise(next => requestAnimationFrame(() => requestAnimationFrame(next))))
 /** @param {Locator} dialog */
 const cancelFocused = dialog => dialog.getByRole('button', {name: 'Cancel', exact: true}).evaluate(el => el === document.activeElement)
 // Real keyboard input on the focused opener of a launch confirmation: Enter held down (later
 // keyboard.down calls carry repeat:true) opens the dialog on Cancel and its auto-repeat and release
 // confirm nothing. Then one fresh Enter at that default focus cancels.
 /**
  * @param {string} text
  * @param {() => number} started
  */
 const heldEnter = async (text, started) => {
  const dialog = page.locator('dialog.ds-dialog[open]')
  await page.keyboard.down('Enter')
  await dialog.waitFor()
  assert.ok((await dialog.innerText()).includes(text))
  for (let i = 0; i < 5; i++) await page.keyboard.down('Enter')
  await settle()
  assert.equal(await dialog.count(), 1)
  assert.ok(await cancelFocused(dialog))
  assert.equal(started(), 0)
  await page.keyboard.up('Enter')
  await settle()
  assert.equal(await dialog.count(), 1)
  assert.ok(await cancelFocused(dialog))
  await page.keyboard.press('Enter')
  await dialog.waitFor({state: 'detached'})
  assert.equal(started(), 0)
 }
 await page.routeWebSocket('**/*', ws => ws.onMessage(() => errors.push('Unexpected socket message')))
 if (!studio)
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
 await page.route('**/*', async route => {
  const req = route.request(),
   url = new URL(req.url()),
   p = url.pathname
  if (url.origin !== origin) {
   errors.push('Unexpected network request')
   return route.abort()
  }
  if (p === (studio ? '/orbit/app' : '/')) return route.fulfill({contentType: 'text/html', body: studio ? html : readFileSync(path.join(dist, 'index.html'))})
  if (studio ? Object.hasOwn(assets, p) : /^\/assets\/[\w.-]+\.(js|css)$/.test(p)) {
   return route.fulfill({
    contentType: p.endsWith('.css') ? 'text/css' : 'text/javascript',
    body: studio ? gunzipSync(Buffer.from(assets[p], 'base64')) : readFileSync(path.join(dist, p))
   })
  }
  if (!studio && p === '/events') return route.fulfill({json: seen(JSON.parse(store.payload()))})
  if (!studio && p.startsWith('/pictures/')) return route.fulfill({contentType: 'image/svg+xml', body: photo(p)})
  if (studio && p === '/orbit/data') {
   // Like the website, which reports a project the PC does not have the same way as a PC that is off.
   const {dashboard} = await remoteRequest(store, engine, {op: 'dashboard', board: url.searchParams.get('board') || ''})
   return route.fulfill(dashboard ? {json: {dashboard: seen(dashboard)}} : {status: 503, json: {error: 'PC unavailable'}})
  }
  if (studio && p === '/orbit/monitor') return route.fulfill({json: {events: []}})
  if (p === (studio ? '/orbit/action' : '/api') && req.method() === 'POST') {
   const msg = req.postDataJSON()
   if (msg.board === name && msg.op === 'chat' && msg.auto === true) {
    starts.push(msg)
    return route.fulfill({json: studio ? {ok: true} : {}})
   }
   const styled = msg.op === 'chatStyle' && Object.keys(msg).length === 2
   // The form of a task saves with one request. Any other one it sends, such as its models, is unexpected.
   const allowed =
    ['chat', 'job', 'choose', 'decline', 'evidence', studio ? 'graph' : 'edit'].includes(msg.op) || (msg.op === 'queue' && confirmed && msg.parallel === true)
   if (styled || (msg.board === name && allowed)) {
    if (msg.op === 'queue') confirmed = false
    const json = studio ? await remoteRequest(store, engine, msg) : await engine.handle(msg)
    if (!studio)
     await page.evaluate(() => {
      /** @type {FixtureWindow} */
      const fixtureWindow = window
      if (!fixtureWindow.fixtureUpdate) throw TypeError('window.fixtureUpdate is not a function')
      return fixtureWindow.fixtureUpdate()
     })
    return route.fulfill({json})
   }
  }
  errors.push('Unexpected request ' + p)
  return route.abort()
 })
 const input = page.locator('#message')
 /** @param {string} text */
 const send = async text => {
  await input.fill(text)
  await input.press('Enter')
  await page.waitForFunction(() => {
   const message = document.querySelector('#message')
   return message instanceof HTMLTextAreaElement && message.value === ''
  })
  const last = sent.at(-1)
  assert.ok(last)
  assert.equal(last.text, actions[sent.length - 1])
  assert.equal(last.auto ?? false, false)
 }
 // Scheduled jobs on a phone: the reason of a skipped run, a change of the time that keeps the hidden file name,
 // and Run now, whose message names the job in the chat.
 const jobs = async () => {
  await page.setViewportSize({width: 360, height: 800})
  await page.locator('[data-section="timeline"]').click()
  await page.locator('#tab-scheduled').click()
  const job = page.locator('.sj-job')
  await job.getByText('Every day at 09:00', {exact: true}).waitFor()
  await job.locator('.sj-last').filter({hasText: 'The project is paused.'}).waitFor()
  await job.getByText('History (2)').click()
  assert.match(await job.locator('.sj-history li').last().innerText(), /2 tasks wait for you\./)
  await job.getByRole('button', {name: 'Edit', exact: true}).click()
  const text = page.getByLabel('Text for the coordinator')
  assert.equal(await text.inputValue(), 'Look for failing tests in ' + (studio ? '[path]' : 'src/catalog.ts.'))
  assert.equal(await page.getByText('File names are hidden here').count(), studio ? 1 : 0)
  await page.getByLabel('Time', {exact: true}).fill('07:30')
  await layout('.scheduled,.scheduled *')
  await snap('scheduled')
  await page.getByRole('button', {name: 'Save job'}).click()
  await job.getByText('Every day at 07:30', {exact: true}).waitFor()
  assert.equal(jobCalls[0].job?.prompt, 'Look for failing tests in src/catalog.ts.')
  await job.getByRole('button', {name: 'Run now'}).click()
  await page.getByText('“Morning check” started').waitFor()
  assert.deepEqual(
   jobCalls.map(call => call.action),
   ['save', 'run']
  )
  await page.locator('[data-section="mission"]').click()
  await page.locator('#tab-chat').click()
  await page.locator('.cf-meta').filter({hasText: 'Scheduled: Morning check'}).waitFor()
 }
 // Several models at one step. It is one entry everywhere, its attempts stand side by side, and the pick is sent once.
 const contest = async () => {
  const owner = tryModels(shownBoard, store.db.model)
  const {title, contest: decided} = owner
  const steps = page.locator('.step-body')
  const step = steps.filter({hasText: title})
  const dialog = page.locator('dialog#contest[open]')
  const attempts = dialog.locator('.ct-attempt')
  const compare = page.getByRole('button', {name: 'Compare attempts'})
  const card = page.locator('.lane .panel').filter({hasText: title})
  await page.setViewportSize({width: 1440, height: 1040})
  // The queue is paused, as after a restart, while the last attempt has not started. The step says why nothing moves,
  // and the queue it waits in can be resumed.
  const last = shownBoard.tasks.find(t => t.id === 'prices-a3')
  assert.ok(last)
  const open = Object.fromEntries(Object.entries(decided).filter(([key]) => key !== 'recommendation' && key !== 'compared'))
  const queue = shownBoard.auto
  const [unstarted] = shownBoard.runs.splice(0, 1)
  assert.equal(unstarted.id, 'try-3')
  Object.assign(owner, {status: 'Running', contest: open})
  last.status = 'Planned'
  Object.assign(shownBoard, {auto: [...queue, last.id], paused: true})
  await page.reload()
  await step.getByText('Waiting', {exact: true}).waitFor()
  await step.getByText('Queue paused, 2 of 3 attempts done', {exact: true}).waitFor()
  await page.getByRole('button', {name: 'Resume queue (' + (queue.length + 1) + ')', exact: true}).waitFor()
  await page.locator('#tab-tasks').click()
  await card.getByText('Queue paused, 2 of 3 attempts done', {exact: true}).waitFor()
  await card.locator(compare).click()
  await dialog.getByText('Resume the queue to let the waiting attempt start.').waitFor()
  await dialog.getByRole('button', {name: 'Close', exact: true}).click()
  await page.locator('.rail [data-section=project]').click()
  await page.getByRole('button', {name: 'Queue paused · Resume ' + (queue.length + 1) + ' waiting tasks', exact: true}).waitFor()
  await page.locator('[data-section="mission"]').click()
  // On a phone the longer texts still fit, and the task list of the chat counts the step as waiting, not as running.
  await page.setViewportSize({width: 360, height: 800})
  await page.locator('#tab-tasks').click()
  await card.getByText('Queue paused, 2 of 3 attempts done', {exact: true}).waitFor()
  await layout('.lane .panel,.lane .panel *')
  await card.locator(compare).click()
  await dialog.getByText('Resume the queue to let the waiting attempt start.').waitFor()
  await layout('#contest,#contest *')
  await dialog.getByRole('button', {name: 'Close', exact: true}).click()
  await page.locator('#tab-chat').click()
  await page.locator('.mc-top .mc-toggle').click()
  const all = page.locator('#inspector').getByRole('button', {name: 'All tasks', exact: true})
  if (await all.count()) await all.click()
  const work = page.locator('#inspector .mc-work')
  await work.getByText('Queue paused, 2 of 3 attempts done · Developer', {exact: true}).waitFor()
  const busy = shownBoard.tasks.filter(t => t.status === 'Running' && t.id !== owner.id).length
  assert.deepEqual((await work.locator('.mc-progress .row').last().locator('span').allInnerTexts()).slice(1), [queue.length + 1 + ' queued', busy + ' running'])
  await layout('#inspector,#inspector *')
  await page.getByRole('button', {name: 'Close task details', exact: true}).click()
  await page.setViewportSize({width: 1440, height: 1040})
  await page.locator('#tab-map').click()
  Object.assign(owner, {status: 'Awaiting approval', contest: decided})
  last.status = 'Needs review'
  shownBoard.runs.unshift(unstarted)
  Object.assign(shownBoard, {auto: queue, paused: false})
  await page.reload()
  await step.getByText('Choose an attempt', {exact: true}).waitFor()
  assert.equal(await steps.count(), 4, 'The attempts are steps on the map')
  assert.equal(await page.locator('.rail [data-section=project] .pending-count').innerText(), '1')
  await page.locator('#tab-tasks').click()
  await card.getByText('Choose an attempt', {exact: true}).waitFor()
  assert.equal(await card.count(), 1, 'The attempts are cards on the board')
  await card.locator(compare).click()
  assert.deepEqual(await attempts.locator('h3').allInnerTexts(), ['Attempt 1', 'Attempt 2', 'Attempt 3'])
  assert.equal(await attempts.filter({hasText: 'Recommended'}).locator('h3').innerText(), 'Attempt 2')
  await dialog.getByText('Attempt 2 prints every price. Attempt 1 leaves out the discounts.').waitFor()
  assert.match(await attempts.first().innerText(), /2 files[\s\S]*\+314[\s\S]*−42/)
  assert.match(await attempts.last().innerText(), /check failed/i)
  const views = attempts.getByRole('button', {name: 'View pictures'})
  if (!studio) {
   assert.equal(await views.count(), 2)
   await attempts.last().getByText('No picture').waitFor()
   await page.waitForFunction(() => [...document.querySelectorAll('#contest img')].every(el => el instanceof HTMLImageElement && el.naturalWidth))
   const shown = await views.locator('img').evaluateAll(all => all.map(el => el instanceof HTMLImageElement && new URL(el.src).pathname))
   assert.deepEqual(shown, ['/pictures/try-1/after-0.jpg', '/pictures/try-2/after-0.jpg'])
  }
  await snap('contest')
  // The change of an attempt opens on top. It cannot be merged past the comparison.
  await attempts.first().getByRole('button', {name: 'View change'}).click()
  const run = page.locator('#run-detail[open]')
  await run.getByText('Attempt 1 · Developer').waitFor()
  assert.equal(await run.getByRole('button', {name: /^(Decline|Approve and merge)$/}).count(), 0)
  await run.getByRole('button', {name: /^Close( run)?$/}).click()
  if (!studio) {
   await views.last().click()
   await run.getByText('Attempt 2 · Developer').waitFor()
   assert.equal(await run.getByRole('button', {name: 'Pictures', exact: true}).getAttribute('aria-pressed'), 'true')
   await run.getByRole('button', {name: 'Close run'}).click()
  }
  await page.setViewportSize({width: 360, height: 800})
  await layout('#contest,#contest *')
  await snap('contest-phone')
  const choose = dialog.getByRole('button', {name: /^Choose attempt/})
  const none = dialog.getByRole('button', {name: 'Choose none', exact: true})
  if (studio) {
   // The website reads and decides only while the owner's switch is on, and then the whole change comes before the choice.
   await dialog.getByText('switch on “Review and approve changes from the website”').waitFor()
   assert.deepEqual([await choose.count(), await none.count()], [0, 0])
   store.db.remoteControl = {...remoteDefaults, review: true}
   await page.reload()
   await page.locator('#tab-tasks').click()
   await card.locator(compare).click()
   await dialog.getByText('View the change of an attempt to choose it.').waitFor()
   assert.equal(await choose.count(), 0)
   await none.click()
   await page.locator('dialog.ds-dialog[open]').getByRole('button', {name: 'Choose none', exact: true}).click()
   await dialog.waitFor({state: 'detached'})
   assert.deepEqual(picks, [{op: 'decline', board: name, id: 'prices'}])
   await card.locator(compare).waitFor({state: 'detached'})
   delete store.db.remoteControl
  } else {
   assert.deepEqual(await choose.allInnerTexts(), ['Choose attempt 1', 'Choose attempt 2'])
   await choose.last().click()
   const question = page.locator('dialog.ds-dialog[open]')
   await question.getByText('Choose attempt 2?').waitFor()
   await question.getByRole('button', {name: 'Choose attempt 2', exact: true}).click()
   await dialog.waitFor({state: 'detached'})
   assert.deepEqual(picks, [{op: 'choose', board: name, id: 'prices', attempt: 'prices-a2', candidate: '2'.repeat(40)}])
   assert.equal(await card.locator(compare).count(), 0)
   // From now on the picked attempt is the run of the step, although another one started later.
   await card.getByRole('button', {name: 'Details', exact: true}).click()
   await run.getByText('Attempt 2 · Developer').waitFor()
   await run.getByRole('button', {name: 'Close run'}).click()
   // An attempt nobody picked is over. Its record stays to read, and nothing offers to continue or decide it.
   await page.locator('.rail [data-section=project]').click()
   await page.locator('#tab-review').click()
   await page.locator('.rv-record').filter({hasText: 'Attempt 3 · Developer'}).click()
   await run.getByText('Attempt 3 · Developer').first().waitFor()
   assert.deepEqual(await run.getByRole('button', {name: /^(Resume|Decline|Refresh candidate|Retry integration|Approve and merge)$/}).allInnerTexts(), [])
   assert.equal(await run.getByLabel('Guidance for this run').count(), 0)
   await run.getByText('This attempt was not chosen.').waitFor()
   await run.getByRole('button', {name: 'Close run'}).click()
   await page.locator('[data-section="mission"]').click()
  }
  // A task that will be tried with several models can be edited everywhere. Its models are chosen on This PC only, so a
  // form that cannot show them leaves them as they are, and nothing is refused.
  const planned = {...makeTask('Sort the price list'), id: 'prices-sorted', profile: 'Developer', contest: {models: decided.models.slice(0, 2)}}
  shownBoard.tasks.push(planned)
  await page.reload()
  await page.locator('#tab-map').click()
  await page.getByRole('button', {name: 'Actions for ' + planned.title, exact: true}).click()
  await page.getByRole('menuitem', {name: 'Edit node', exact: true}).click()
  const editor = page.locator('#editor')
  assert.equal(await editor.getByText('Try with several models').count(), studio ? 0 : 1)
  await editor.locator('[name=title]').fill('Sort the price list by name')
  await editor.getByRole('button', {name: 'Save and replan', exact: true}).click()
  await editor.waitFor({state: 'detached'})
  await steps.filter({hasText: 'Sort the price list by name'}).waitFor()
  assert.deepEqual(
   edits.map(edit => [edit.op, edit.id, edit.title]),
   [[studio ? 'graph' : 'edit', planned.id, 'Sort the price list by name']]
  )
  assert.deepEqual(await page.locator('.toast2').allInnerTexts(), [])
  assert.deepEqual(planned.contest.models, decided.models.slice(0, 2))
  // The later checks count the steps and what needs attention.
  shownBoard.tasks = shownBoard.tasks.filter(t => !t.id.startsWith('prices'))
  shownBoard.runs = shownBoard.runs.filter(r => !r.task.startsWith('prices'))
  await page.reload()
 }
 /** @param {string} label */
 const snap = async label => {
  if (!studio) await page.screenshot({path: '.state-chat-' + label + '.png', animations: 'disabled'})
 }
 const layout = async (parts = '.mc-shell,.mc-main,.cf-stream,#chat,.mc-composer,.mc-actions,.mc-top') => {
  const overflow = await page.evaluate(
   selector =>
    [document.documentElement, ...document.querySelectorAll(selector)].filter(el => el.scrollWidth > el.clientWidth + 1).map(el => el.className || el.tagName),
   parts
  )
  assert.deepEqual(overflow, [])
 }
 try {
  await page.goto(origin + (studio ? '/orbit/app' : '/'))
  await page.locator('#tab-chat').click()
  await page.locator('.mc-starters').waitFor()
  await snap('empty')
  // The answer style is simple until it is changed. A choice counts at once and is still there after a reload.
  const styles = page.getByRole('radiogroup', {name: 'Answer style', exact: true})
  const simple = styles.getByRole('radio', {name: 'Simple', exact: true})
  const technical = styles.getByRole('radio', {name: 'Technical', exact: true})
  /** @param {() => Promise<void>} choose */
  const pick = async choose => {
   const answer = page.waitForResponse(response => response.request().method() === 'POST')
   await choose()
   // A reload before the answer would cut off the fixture while it updates the page.
   await answer
  }
  const reopen = async () => {
   await page.reload()
   await page.locator('#tab-chat').click()
   await page.locator('.mc-starters').waitFor()
  }
  assert.ok(await simple.isChecked())
  await pick(() => technical.check())
  await reopen()
  assert.ok(await technical.isChecked())
  await pick(() => technical.press('ArrowLeft'))
  assert.ok(await simple.isChecked())
  await reopen()
  assert.ok(await simple.isChecked())
  older = true
  await reopen()
  assert.equal(await styles.count(), 0)
  assert.match((await input.getAttribute('placeholder')) ?? '', /^Ask the coordinator/)
  older = false
  await reopen()
  await page.getByRole('button', {name: 'Plan a new feature'}).click()
  assert.match(await input.inputValue(), /Plan/)
  await send(requestPlan)
  await page.locator('.cf-plan').waitFor()
  assert.equal(await page.locator('.cf-step').count(), 3)
  // The plan ends with a question. It has two buttons, and only below the newest message.
  const answers = page.locator('.cf-answer button')
  assert.deepEqual(await answers.allTextContents(), ['Yes', 'No'])
  assert.equal(await page.getByRole('button', {name: 'Review on Map'}).count(), 0)
  await input.fill(typedStart)
  await page.locator('#tab-tasks').click()
  await page.locator('#tab-chat').click()
  assert.equal(await input.inputValue(), typedStart)
  await send(typedStart)
  await page.getByText(question, {exact: true}).waitFor()
  assert.deepEqual(await answers.allTextContents(), ['Yes', 'No'])
  // The answer names the message it belongs to, so a question that comes later is not answered by accident.
  const asked = shownBoard.chat.at(-1)?.time
  await layout()
  await snap('question')
  await answers.last().click()
  await page.getByText(left, {exact: true}).waitFor()
  assert.equal(sent.at(-1)?.text, 'No')
  assert.equal(sent.at(-1)?.seen, asked)
  assert.equal(await answers.count(), 0)
  // While the coordinator thinks, only the few words that Nexus understands by itself can be sent.
  const thinking = {id: 'thinking', task: '', profile: 'Coordinator', role: 'Coordinator', live: true, status: 'Running', phase: 'Planning', approvals: []}
  shownBoard.runs.push(thinking)
  await page.reload()
  await page.locator('#tab-chat').click()
  await page.locator('.cf-activity').waitFor()
  const submit = page.getByRole('button', {name: 'Send message', exact: true})
  await input.fill('What about the colors?')
  assert.ok(await submit.isDisabled())
  await input.fill('Stop everything, please.')
  assert.ok(await submit.isEnabled())
  await input.fill('')
  shownBoard.runs = shownBoard.runs.filter(r => r !== thinking)
  await page.reload()
  await page.locator('#tab-chat').click()
  assert.deepEqual(await page.locator('.cf-step .cf-status').allTextContents(), ['Planned', 'Planned', 'Planned'])
  assert.equal(launches.length, 0)
  // Send and start: a held Enter in the composer opens the confirmation on Cancel and starts nothing.
  const startToggle = page.getByRole('checkbox', {name: 'Start proposed tasks automatically'})
  await startToggle.check()
  await input.fill(autoStart)
  await heldEnter('Start the proposed plan automatically in ' + name + '?', () => starts.length)
  assert.equal(await input.inputValue(), autoStart)
  assert.deepEqual(await page.locator('.cf-step .cf-status').allTextContents(), ['Planned', 'Planned', 'Planned'])
  assert.equal(launches.length, 0)
  // Reopened, Tab moves from Cancel to Send and start, and one fresh Enter starts exactly once.
  await input.press('Enter')
  const startDialog = page.locator('dialog.ds-dialog[open]')
  await startDialog.waitFor()
  assert.ok(await cancelFocused(startDialog))
  await page.keyboard.press('Tab')
  assert.ok(await startDialog.getByRole('button', {name: 'Send and start', exact: true}).evaluate(el => el === document.activeElement))
  await page.keyboard.press('Enter')
  await startDialog.waitFor({state: 'detached'})
  await page.waitForFunction(() => {
   const message = document.querySelector('#message')
   return message instanceof HTMLTextAreaElement && message.value === ''
  })
  assert.equal(starts.length, 1)
  assert.equal(starts[0].text, autoStart)
  assert.equal(launches.length, 0)
  await startToggle.uncheck()
  await page.getByRole('button', {name: 'Review on Map'}).click()
  await page.locator('#parallel').waitFor()
  assert.ok(await page.locator('#parallel').isEnabled())
  assert.ok(await page.locator('#queue').isEnabled())
  assert.equal(await page.locator('#inspector,#chat').count(), 0)
  // The Activity drawer's Agents tab offers every worker role of the working team, including on
  // Studio where the team comes from the redacted remote profile list rather than the board.
  const drawer = page.locator('.map-column>.activity-drawer')
  const bar = drawer.locator('.nx-activity-bar')
  assert.equal(await bar.getAttribute('aria-expanded'), 'false')
  await bar.click()
  await drawer.getByRole('tab', {name: 'Agents', exact: true}).click()
  await drawer.locator('.nx-activity-agent').first().waitFor()
  const roles = await drawer.locator('.nx-activity-agent .nx-activity-drag b').allTextContents()
  for (const role of ['Developer', 'Frontend', 'QA Engineer']) assert.ok(roles.includes(role), role + ' in the Agents tab')
  assert.ok(!roles.includes('Coordinator'))
  assert.equal(await drawer.locator('.nx-activity-agent .nx-activity-drag[draggable=true]').count(), roles.length)
  await bar.click()
  assert.equal(await bar.getAttribute('aria-expanded'), 'false')
  assert.equal(launches.length, 0)
  // Map Start tasks: a held Enter on Run parallel opens the confirmation on Cancel and starts nothing.
  await page.locator('#parallel').focus()
  await heldEnter('Run independent tasks in parallel in ' + name + '?', () => launches.length)
  assert.equal(confirmed, false)
  await page.locator('#parallel').click()
  await confirmLaunch('cancel')
  assert.equal(confirmed, false)
  assert.equal(launches.length, 0)
  await page.locator('#parallel').click()
  await confirmLaunch('accept')
  await page.locator('#parallel').waitFor({state: 'detached'})
  assert.equal(launches.length, 1)
  assert.equal(launches[0].parallel, true)
  await page.locator('#tab-chat').click()
  await page.locator('.cf-step[data-state="active"]').first().waitFor()
  assert.equal(await page.locator('.cf-step[data-state="active"]').count(), 2)
  assert.equal(await page.locator('.cf-step .cf-status').last().textContent(), 'Queued')
  await layout()
  await snap('desktop')
  await send(relay)
  await page.locator('.cf-receipt').waitFor()
  const relayed = await page.locator('.cf-receipt').textContent()
  assert.ok(relayed !== null)
  assert.match(relayed, /Developer/)
  await page.locator('.cf-step').first().click()
  await page.locator('#inspector .task-info h2').filter({hasText: 'Build the search controls'}).waitFor()
  await page.getByRole('button', {name: 'Guide', exact: true}).click()
  const target = page.getByLabel('Message recipient')
  assert.equal(await target.inputValue(), 'ui@2')
  await send(single)
  await page.locator('.cf-receipt').nth(1).waitFor()
  const guided = await page.locator('.cf-receipt').nth(1).textContent()
  assert.ok(guided !== null)
  assert.match(guided, /Frontend/)
  await page.getByRole('button', {name: 'All tasks'}).click()
  await target.selectOption('all')
  await send(broadcast)
  await page.locator('.cf-receipt').nth(3).waitFor()
  assert.deepEqual(await page.locator('.cf-receipt .cf-status').allTextContents(), ['Sent', 'Sent', 'Sent', 'Queued'])
  assert.doesNotMatch(await page.locator('.cf-stream').innerText(), /\/(guide|plan) /)
  await page.getByRole('button', {name: 'Search conversation', exact: true}).click()
  const search = page.getByLabel('Search this conversation')
  await search.fill('focus')
  assert.equal(await page.locator('.cf-message').count(), 1)
  assert.equal(await page.locator('.cf-message mark').textContent(), 'focus')
  await search.press('Escape')
  const closeDetails = page.getByRole('button', {name: 'Close task details', exact: true})
  await closeDetails.click()
  await page.setViewportSize({width: 390, height: 844})
  await page.locator('.cf-receipt').last().scrollIntoViewIfNeeded()
  await layout()
  await snap('mobile')
  await page.locator('.cf-step').first().click()
  await page.locator('#inspector .task-info').waitFor()
  // The header switcher stays reachable above the task details on a phone.
  await page.locator('.mc-top #tab-map').waitFor()
  await layout()
  await closeDetails.click()
  // Narrow Chat starts usable: a remembered desktop "details open" choice and a selected task never
  // hide the conversation and composer when Chat opens on a phone.
  await page.setViewportSize({width: 1440, height: 1040})
  const toggle = page.locator('.mc-top .mc-toggle')
  await toggle.click()
  assert.equal(await toggle.getAttribute('aria-expanded'), 'true')
  await page.setViewportSize({width: 390, height: 844})
  await page.locator('#tab-map').click()
  await page.locator('#tab-chat').click()
  await page.locator('.mc-shell[data-panel="false"]').waitFor()
  assert.ok(await input.isVisible())
  await layout()
  // On a phone the recipients, the answer style and the send button share one row.
  await page.setViewportSize({width: 360, height: 800})
  const middles = await page.locator('.mc-target,.mc-style,.mc-actions .primary').evaluateAll(all =>
   all.map(el => {
    const {top, height} = el.getBoundingClientRect()
    return top + height / 2
   })
  )
  assert.equal(middles.length, 3)
  assert.ok(Math.max(...middles) - Math.min(...middles) < 8, 'The message box needs a second row')
  await layout()
  await jobs()
  await contest()
  if (studio) {
   // Planning-only Studio project: every role entry point of the Activity drawer's Agents tab (the
   // role button by click, Enter and Space, the task picker's Assign and a real pointer drag of the
   // role onto a map task) shows the verification hint, opens no Assign agent dialog and sends
   // nothing. The former map role shelf is gone.
   store.db.boards[0].check = ''
   await page.setViewportSize({width: 1440, height: 1040})
   await page.reload()
   await page.locator('#tab-map').click()
   const hint = (await page.locator('.planning-notice .space').innerText()).trim()
   assert.ok(hint)
   // The notice sits below the map toolbar, so the view switcher keeps the place it has on Chat.
   const place = () => page.locator('[data-view-switcher]').boundingBox()
   const onMap = await place()
   await page.locator('#tab-chat').click()
   await page.locator('#tab-chat[aria-selected="true"]').waitFor()
   const onChat = await place()
   assert.ok(onMap && onChat && Math.abs(onMap.x - onChat.x) <= 1 && Math.abs(onMap.y - onChat.y) <= 1, 'The notice moves the view switcher')
   await page.locator('#tab-map').click()
   await page.locator('#tab-map[aria-selected="true"]').waitFor()
   const notice = async () => {
    const toast = page.locator('.toast2').filter({hasText: hint})
    await toast.waitFor()
    assert.equal(await page.locator('dialog#deploy').count(), 0)
    await toast.click()
    await toast.waitFor({state: 'detached'})
   }
   assert.equal(await page.locator('.profile-strip,.profile-list').count(), 0, 'No role shelf on the map')
   const target = page.locator('.step-body').filter({hasText: 'Check keyboard navigation'})
   const drawer = page.locator('.map-column>.activity-drawer')
   assert.equal(await drawer.count(), 1)
   const planningBar = drawer.locator('.nx-activity-bar')
   assert.equal(await planningBar.getAttribute('aria-expanded'), 'false')
   await planningBar.click()
   await drawer.getByRole('tab', {name: 'Agents', exact: true}).click()
   await drawer.locator('.nx-activity-search input').fill('Developer')
   const developer = drawer.locator('.nx-activity-agent').filter({has: page.locator('.nx-activity-drag b', {hasText: /^Developer$/})})
   await developer.waitFor()
   const role = developer.locator('button.nx-activity-drag')
   assert.equal(await role.getAttribute('draggable'), 'true')
   const roleLabel = await role.getAttribute('aria-label')
   assert.ok(roleLabel !== null)
   assert.match(roleLabel, /^Assign Developer to /)
   // Click, Enter and Space on the role button.
   await role.click()
   await notice()
   for (const key of ['Enter', 'Space']) {
    await role.focus()
    await role.press(key)
    await notice()
   }
   // The non-drag alternative: the role's task picker with Assign.
   await developer.locator('select').selectOption({label: 'Check keyboard navigation'})
   await developer.getByRole('button', {name: 'Assign', exact: true}).click()
   await notice()
   // A genuine page-local pointer drag (Playwright dragTo, no synthetic dispatch) of the drawer role
   // onto the task. The drawer is lowered with its keyboard resize handle so the task stays uncovered.
   const handle = drawer.getByRole('separator', {name: 'Resize activity drawer'})
   await handle.press('PageDown')
   await handle.press('PageDown')
   await role.scrollIntoViewIfNeeded()
   assert.ok(
    await target.evaluate(el => {
     const box = el.getBoundingClientRect()
     const hit = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2)
     return !!hit && el.contains(hit)
    }),
    'Check keyboard navigation is not covered by the open drawer'
   )
   await role.dragTo(target)
   await notice()
   await drawer.locator('.nx-activity-search input').fill('')
   await planningBar.click()
   assert.equal(await planningBar.getAttribute('aria-expanded'), 'false')
  }
  // Project shows how many things wait for the owner, here a paused queue, and opens on them. With
  // nothing waiting it opens where it was left.
  const project = page.locator('.rail [data-section=project]')
  const board = store.db.boards[0]
  board.paused = true
  await page.reload()
  await project.locator('.pending-count').waitFor()
  assert.equal(await project.locator('.pending-count').innerText(), '1')
  await project.click()
  await page.locator('#tab-attention[aria-selected="true"]').waitFor()
  await page.locator('#tab-memory').click()
  // Another look at what waits does not replace Memory as the tab to go back to.
  await project.click()
  await page.locator('#tab-attention[aria-selected="true"]').waitFor()
  board.paused = false
  await page.reload()
  await page.locator('#tab-map').waitFor()
  assert.equal(await project.locator('.pending-count').count(), 0)
  await project.click()
  await page.locator('#tab-memory[aria-selected="true"]').waitFor()
  if (studio) {
   // Remote's Agents page keeps the active team in view. The role settings start folded and stay as they were left.
   const roles = page.getByRole('button', {name: /^Role settings \(\d+\)$/})
   const model = page.getByLabel('Developer model')
   const openAgents = async () => {
    await page.locator('.rail [data-section=agents]').click()
    await page.locator('.tp-current').waitFor()
   }
   await openAgents()
   assert.equal(await model.isVisible(), false)
   assert.equal(await roles.getAttribute('aria-expanded'), 'false')
   await roles.click()
   await model.waitFor()
   await page.reload()
   await openAgents()
   await model.waitFor()
   assert.equal(await roles.getAttribute('aria-expanded'), 'true')
   // Remote opens the project it was left on, although another one is first in the list.
   const second = 'Harbour'
   const secondRoot = path.resolve('fixture', second)
   const saved = {boards: [{name: second, root: secondRoot, ownerProject: {name: second, root: secondRoot}, mode: 'verified', check: 'fixture'}]}
   store.db.boards.push(...restore(JSON.stringify(saved), secondRoot).boards)
   // The first project a load shows. Showing another one before it would be a visible jump.
   const first = async () => {
    const seen = await page.waitForFunction(() => {
     const list = document.querySelector('#project')
     return list instanceof HTMLSelectElement && list.value
    })
    return seen.jsonValue()
   }
   /** @param {string} project */
   const change = async project => {
    await page.locator('#project option', {hasText: project}).waitFor({state: 'attached'})
    await page.selectOption('#project', project)
    await page.waitForFunction(project => {
     const list = document.querySelector('#project')
     return list instanceof HTMLSelectElement && list.value === project
    }, project)
   }
   await change(second)
   await page.reload()
   assert.equal(await first(), second)
   // An address names a project until another one is chosen.
   await page.goto(origin + '/orbit/app?board=' + name)
   assert.equal(await first(), name)
   await change(second)
   await page.reload()
   assert.equal(await first(), second)
   // Once that project is gone from the PC, the first one opens instead of a page that waits for the PC.
   store.db.boards.pop()
   await page.reload()
   assert.equal(await first(), name)
  }
  assert.equal(sent.length, actions.length)
  assert.equal(launches.length, 1)
  assert.equal(starts.length, 1)
  assert.deepEqual(errors, [])
  console.log('PASS', studio ? 'Studio' : 'Local', 'chat, draft, confirmed manual Map start, guidance receipts, search and mobile task details')
 } catch (error) {
  if (errors.length) console.error(errors)
  throw error
 } finally {
  await page.close()
 }
}
const browser = await chromium.launch({channel: 'msedge', headless: true})
try {
 await check(browser, false)
 await check(browser, true)
} finally {
 await browser.close()
}
