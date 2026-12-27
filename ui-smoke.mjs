import {copyEngine} from './tests/copy-engine.mjs'
// After npm run build, run with node ui-smoke.mjs. No Codex installation or
// credentials are copied. The fixture and its SQLite database stay in TEMP.
import assert from 'node:assert/strict'
import {ChildProcess, execFileSync, spawn} from 'node:child_process'
import {randomUUID} from 'node:crypto'
import {once} from 'node:events'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {DatabaseSync} from 'node:sqlite'
import {PassThrough} from 'node:stream'
import {pathToFileURL} from 'node:url'
import {chromium} from 'playwright-core'
import {remoteRequest} from './integrations/remote/remote-bridge.mjs'
import {sections} from './src/app/sections.ts'
/** @typedef {import('playwright-core').Page} Page */
/** @typedef {import('playwright-core').Locator} Locator */
const liveGitHub = process.argv.includes('--github')

const origin = 'http://127.0.0.1:15782'
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'orbit-ui-test-'))
const app = path.join(tmp, 'AgentDashboard')
const repo = path.join(tmp, 'Kugelbrause')
const extra = path.join(tmp, 'Extra project')
const linked = path.join(tmp, 'Existing checkout')
const fresh = path.join(tmp, 'New project')
const freshRemote = 'https://github.com/orbit-smoke/new-project'
// In-process engine fixtures for mocked agent runs. They never become Studio or server projects.
const engineMain = path.join(tmp, 'Engine main')
const engineOther = path.join(tmp, 'Engine other')
console.log('Fixture:', tmp)
for (const dir of [app, repo, extra, linked, engineMain, engineOther]) fs.mkdirSync(dir)
copyEngine(app)
const uiDist = path.resolve(import.meta.dirname, process.env.ORBIT_TEST_DIST || 'dist')
fs.cpSync(uiDist, path.join(app, 'dist'), {recursive: true})
fs.cpSync(path.join(import.meta.dirname, 'node_modules/ws'), path.join(app, 'node_modules/ws'), {recursive: true})
const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^GIT_/i.test(key)))
Object.assign(env, {
 ORBIT_PORT: '15782',
 GIT_CONFIG_GLOBAL: path.join(tmp, 'empty.gitconfig'),
 GIT_CONFIG_NOSYSTEM: '1',
 GIT_AUTHOR_NAME: 'UI Test',
 GIT_AUTHOR_EMAIL: 'ui@example.invalid',
 GIT_COMMITTER_NAME: 'UI Test',
 GIT_COMMITTER_EMAIL: 'ui@example.invalid'
})
if (!liveGitHub) Object.assign(env, {GIT_ALLOW_PROTOCOL: 'file', GIT_TERMINAL_PROMPT: '0'})
/**
 * @param {string} cwd
 * @param {...string} args
 */
function git(cwd, ...args) {
 return execFileSync('git.exe', args, {cwd, env, windowsHide: true, encoding: 'utf8'}).trim()
}
git(repo, 'init', '-b', 'main')
git(repo, 'commit', '--allow-empty', '-m', 'Fixture')
git(repo, 'remote', 'add', 'origin', 'git@github.com:orbit-smoke/example.git')
fs.writeFileSync(path.join(extra, 'keep.txt'), 'untracked\n')
git(linked, 'init', '-b', 'existing')
git(linked, 'commit', '--allow-empty', '-m', 'Existing checkout')
const linkedHead = git(linked, 'rev-parse', 'HEAD')
const linkedOrigin = 'git@github.com:orbit-smoke/existing.git'
git(linked, 'remote', 'add', 'origin', linkedOrigin)
fs.writeFileSync(path.join(linked, 'private.txt'), 'untracked\n')

/** @type {import('node:child_process').ChildProcessByStdio<null, import('node:stream').Readable, null> | undefined} */
let server
/** @type {import('playwright-core').Browser | undefined} */
let browser
// Opened once the browser is up. Every check runs after that.
/** @type {Page} */
let page
// The same page for the failure screenshot. Startup can fail before it opens.
/** @type {Page | undefined} */
let openedPage
/** @type {string[]} */
const failures = []
async function start() {
 server = spawn(process.execPath, ['server.mjs'], {cwd: app, env, windowsHide: true, stdio: ['ignore', 'pipe', 'inherit']})
 const [message] = await Promise.race([
  once(server.stdout, 'data'),
  once(server, 'exit').then(([code]) => {
   throw Error('Server exited at startup: ' + code)
  })
 ])
 assert.equal(String(message).trim(), origin)
 const health = await (await fetch(origin + '/health')).json()
 assert.equal(health.pid, server.pid)
 assert.equal(health.active, 0)
}
async function stop() {
 if (!server || server.exitCode !== null || server.signalCode !== null) return
 const ended = once(server, 'exit')
 server.kill()
 await ended
}
/**
 * A value a check reads. A missing value fails here, as reading from it would.
 * @template T
 * @param {T | null | undefined} value
 * @param {string} label
 * @returns {T}
 */
function present(value, label) {
 assert(value !== null && value !== undefined, label + ' is missing')
 return value
}
/** @param {string} name */
const button = name => page.getByRole('button', {name, exact: true})
/** @param {string} name */
const click = name => button(name).click()
/** @type {Record<string, string[]>} */
const groups = {
 mission: ['map', 'tasks', 'chat'],
 project: ['attention', 'review', 'merged', 'files', 'resources', 'memory'],
 agents: ['agents', 'active'],
 timeline: ['timeline', 'scheduled', 'execution', 'history'],
 settings: ['settings', 'backups', 'connections', 'appearance', 'help']
}
/** @param {string} section */
const rail = section => page.locator('.rail [data-section="' + section + '"]')
/** @param {string} view */
const tab = view => page.locator('.section-tabs [data-view="' + view + '"]')
/** @param {string} key */
async function view(key) {
 const section = Object.keys(groups).find(name => groups[name].includes(key))
 if (!(await tab(key).count())) await rail(present(section, key + ' section')).click()
 if ((await tab(key).getAttribute('aria-selected')) !== 'true') await tab(key).click()
 await page.locator('#tab-' + key + '[aria-selected="true"]').waitFor()
}

async function navigationChecks() {
 await page.locator('#tab-map').waitFor()
 const railKeys = await page.locator('.rail button').evaluateAll(/** @param {HTMLElement[]} list */ list => list.map(el => el.dataset.section))
 assert.deepEqual(railKeys, ['mission', 'project', 'agents', 'timeline', 'search', 'settings'])
 const pin = page.locator('.rail-pin')
 await rail('agents').hover()
 await rail('agents').locator('strong').waitFor()
 await pin.click()
 await page.mouse.move(650, 140)
 assert(await rail('mission').locator('strong').isVisible())
 await view('active')
 await page.locator('.active-runs').waitFor()
 await view('appearance')
 for (const [name, value] of [
  ['Theme', 'Dusk'],
  ['Accent color', 'Iris'],
  ['Graph density', 'Sparse'],
  ['Animation intensity', 'Reduced'],
  ['Interface scale', 'Roomy'],
  ['Font size', 'Large']
 ]) {
  await page.getByRole('group', {name, exact: true}).getByRole('button', {name: value, exact: true}).click()
 }
 await page.reload()
 await page.locator('.rail[data-pinned=true]').waitFor()
 await rail('settings').click()
 await page.locator('#tab-appearance[aria-selected="true"]').waitFor()
 await page
  .locator(
   'html[data-orbit-theme=dusk][data-orbit-accent=Iris][data-orbit-font=large][data-orbit-scale=roomy][data-orbit-grid=sparse][data-orbit-motion=reduced]'
  )
  .waitFor()
 await click('Reset appearance')
 await page.locator('html[data-orbit-theme=orbit][data-orbit-accent=Mint][data-orbit-grid=default]').waitFor()
 await densityChecks()
 await pin.click()
 await rail('agents').click()
 await page.locator('#tab-active[aria-selected="true"]').waitFor()
 await page.keyboard.press('Control+k')
 const box = page.locator('#workspace-tools')
 await box.locator('input').fill('resources')
 await box.locator('.tool-choice').filter({hasText: 'Resources'}).click()
 await page.locator('#tab-resources[aria-selected="true"]').waitFor()
 await view('map')
 await switcherChecks()
 await tab('map').press('ArrowRight')
 await page.locator('#tab-tasks:focus').waitFor()
 await tab('tasks').press('ArrowRight')
 await page.locator('#tab-chat:focus').waitFor()
 await tab('chat').press('ArrowLeft')
 await page.locator('#tab-tasks:focus').waitFor()
 await tab('tasks').press('ArrowLeft')
 await page.locator('#tab-map:focus').waitFor()
 await tab('map').press('End')
 await page.locator('#tab-chat:focus').waitFor()
 await page.locator('#tab-chat[aria-selected="true"]').waitFor()
 await tab('chat').press('ArrowRight')
 await page.locator('#tab-map:focus').waitFor()
 await tab('map').press('ArrowLeft')
 await page.locator('#tab-chat:focus').waitFor()
 await tab('chat').press('Home')
 await page.locator('#tab-map:focus').waitFor()
 await page.locator('#tab-map[aria-selected="true"]').waitFor()
 // Keyboard focus on the switcher is visible.
 assert.equal(await tab('map').evaluate(el => el.matches(':focus-visible') && getComputedStyle(el).outlineStyle), 'solid')
 await page.mouse.move(650, 140)
 console.log('PASS grouped sidebar, pinning, remembered tabs, appearance persistence, keyboard and search')
}

// Mission Control has no tab row. Map, Task Board and Chat each start with the same bar, and the
// compact Map / Task Board / Chat switcher is its first control. Other sections keep their tab row.
/** @type {Record<string, string>} */
const headers = {map: '.map-bar', tasks: '#section-panel>.board-bar', chat: '.mc-top'}
async function switcherChecks() {
 for (const key of ['tasks', 'chat', 'map']) {
  await tab(key).click()
  await page.locator('#tab-' + key + '[aria-selected="true"]').waitFor()
  assert.equal(await page.locator('.section-shell>.section-switcher').count(), 0, 'No Mission Control row on ' + key)
  const switcher = page.locator(headers[key] + '>[data-view-switcher][role=tablist]')
  assert(await switcher.evaluate(el => el === el.parentElement?.firstElementChild), 'The switcher is the first control on ' + key)
  assert.equal(await switcher.getAttribute('aria-label'), 'Mission Control views')
  assert.deepEqual(await switcher.locator('[role=tab]').allTextContents(), ['Map', 'Task Board', 'Chat'])
  assert.deepEqual(
   await switcher.locator('[role=tab]').evaluateAll(tabs => tabs.map(t => t.tabIndex)),
   ['map', 'tasks', 'chat'].map(view => (view === key ? 0 : -1)),
   'Roving tabindex on ' + key
  )
  assert.equal(await page.locator('.section-tabs [role=tab][aria-selected="true"]').count(), 1)
  // The switcher lives inside the panel it changes, so it does not point at that panel.
  assert.equal(await switcher.locator('[role=tab][aria-controls]').count(), 0)
  assert.equal(await page.locator('#section-panel[role=tabpanel]').count(), 0)
 }
 await switcherStaysPut()
 await tab('tasks').click()
 assert.equal(await page.locator('#section-panel .views>.heading h1').innerText(), 'Task board')
 await tab('tasks').press('ArrowLeft')
 await page.locator('.map-bar #tab-map:focus').waitFor()
 await tab('map').press('ArrowRight')
 await page.locator(headers.tasks + ' #tab-tasks:focus').waitFor()
 await tab('tasks').press('ArrowRight')
 await page.locator('.mc-top #tab-chat:focus').waitFor()
 await tab('chat').press('ArrowLeft')
 await page.locator(headers.tasks + ' #tab-tasks:focus').waitFor()
 await view('map')
 // Activity drawer: Map only, docked outside the graph and collapsed by default.
 const drawer = page.locator('.map-column>.activity-drawer')
 await drawer.waitFor()
 assert.equal(await drawer.locator('.nx-activity-bar').getAttribute('aria-expanded'), 'false')
 assert.equal(await drawer.locator('.nx-activity-body').count(), 0)
 assert.equal(await page.locator('.react-flow .activity-drawer').count(), 0)
 // The bottom area is one collapsed Activity line: no role shelf, a single drawer bar.
 assert.equal(await page.locator('.profile-strip,.profile-list').count(), 0, 'No role shelf on the map')
 assert.equal(await page.locator('.activity-drawer').count(), 1)
 assert.equal(await page.locator('.activity-drawer .nx-activity-bar').count(), 1)
 await oneLine(drawer.locator('.nx-activity-bar'))
 // Other sections keep their own tab row.
 await rail('timeline').click()
 await page.locator('.section-shell>.section-switcher .section-tabs[role=tablist]').waitFor()
 assert.equal(await page.locator('.view-switcher,.activity-drawer').count(), 0)
 await view('map')
 // Phones: the switcher stays in each header, fully visible, without sideways scrolling.
 await page.setViewportSize({width: 360, height: 740})
 for (const key of ['map', 'tasks', 'chat']) {
  await tab(key).click()
  await page.locator('#tab-' + key + '[aria-selected="true"]').waitFor()
  const header = page.locator(headers[key])
  assert(await header.evaluate(el => el.scrollWidth <= el.clientWidth + 1), 'Header fits at 360px on ' + key)
  for (const view of ['map', 'tasks', 'chat']) assert(await inViewport(header.locator('#tab-' + view)), view + ' reachable on ' + key)
  assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), 'No page overflow on ' + key)
 }
 await tab('map').click()
 await page.locator('#tab-map[aria-selected="true"]').waitFor()
 assert.equal(await page.locator('.profile-strip,.profile-list').count(), 0, 'No role shelf at 360px')
 await oneLine(page.locator('.map-column>.activity-drawer .nx-activity-bar'))
 // Phones in portrait: the whole collapsed bar is on screen without scrolling the workspace.
 for (const size of [
  {width: 360, height: 740},
  {width: 390, height: 820}
 ]) {
  await page.setViewportSize(size)
  const bar = page.locator('.map-column>.activity-drawer .nx-activity-bar')
  const fit = await bar.evaluate(el => {
   const box = el.getBoundingClientRect(),
    work = el.closest('.workspace')
   if (!work) throw Error('Missing workspace')
   return {top: box.top, bottom: box.bottom, height: innerHeight, scroll: work.scrollTop}
  })
  assert(
   fit.scroll === 0 && fit.top >= 0 && fit.bottom <= fit.height + 1,
   'Activity bar fully on screen at ' + size.width + 'x' + size.height + ': ' + JSON.stringify(fit)
  )
  await oneLine(bar)
 }
 // Very short landscape screens keep a usable map height and scroll the workspace to the bar.
 await page.setViewportSize({width: 844, height: 390})
 const short = await page.locator('.workspace').evaluate(el => {
  const column = el.querySelector('.map-column')
  if (!column) throw Error('Missing map column')
  return {column: column.getBoundingClientRect().height, scrolls: el.scrollHeight > el.clientHeight + 1}
 })
 assert(short.column >= 439 && short.scrolls, 'Short landscape keeps a minimum map height and scrolls: ' + JSON.stringify(short))
 await page.setViewportSize({width: 1440, height: 940})
}
// Clicking through Map, Task Board and Chat never moves the switcher or one of its three tabs, on a
// desktop or on a phone. It stays at the top left of the page, also on a Task Board that is scrolled.
async function switcherStaysPut() {
 const spots = () =>
  page.locator('[data-view-switcher]').evaluate(el => {
   const panel = el.closest('#section-panel')?.getBoundingClientRect()
   if (!panel) throw Error('The switcher is outside the page')
   return {
    left: el.getBoundingClientRect().x - panel.x,
    top: el.getBoundingClientRect().y - panel.y,
    places: [el, ...el.children].map(part => part.getBoundingClientRect()).map(r => [r.x, r.y])
   }
  })
 for (const size of [
  {width: 1440, height: 900},
  {width: 360, height: 800}
 ]) {
  await page.setViewportSize(size)
  /** @type {number[][] | undefined} */
  let first
  for (const key of ['map', 'tasks', 'chat', 'map']) {
   await tab(key).click()
   await page.locator('#tab-' + key + '[aria-selected="true"]').waitFor()
   const {left, top, places} = await spots()
   assert(left >= 0 && left <= 24 && top >= 0 && top <= 24, 'Switcher at the top left on ' + key + ': ' + JSON.stringify({left, top}))
   first ??= places
   const moved = Math.max(...places.flatMap((place, i) => place.map((value, axis) => Math.abs(value - present(first, 'First place')[i][axis]))))
   assert(moved <= 1, 'The switcher moves ' + moved + ' px on ' + key + ' at ' + size.width + 'x' + size.height)
  }
 }
 await page.setViewportSize({width: 360, height: 420})
 await tab('tasks').click()
 await page.locator('#tab-tasks[aria-selected="true"]').waitFor()
 const before = await spots()
 const scrolled = await page.locator('#section-panel').evaluate(el => {
  el.scrollTop = 200
  return el.scrollTop
 })
 assert(scrolled > 100, 'The Task Board scrolls on a small screen')
 assert.deepEqual(await spots(), before, 'The switcher stays put while the Task Board scrolls')
 await page.setViewportSize({width: 1440, height: 940})
 console.log('PASS switcher stays put')
}
// The collapsed Activity bar is a single line: every visible part sits inside its height, and
// zero counts are left out rather than shown.
/** @param {Locator} bar */
async function oneLine(bar) {
 assert.equal(await bar.getAttribute('aria-expanded'), 'false')
 const state = await bar.evaluate(el => {
  if (!(el instanceof HTMLElement)) throw Error('Activity bar is not an HTML element')
  const box = el.getBoundingClientRect()
  const parts = [...el.querySelectorAll(':scope>*')].map(child => child.getBoundingClientRect()).filter(r => r.width && r.height)
  return {
   height: box.height,
   inside: parts.every(r => r.top >= box.top - 1 && r.bottom <= box.bottom + 1),
   text: el.innerText,
   label: el.getAttribute('aria-label')
  }
 })
 assert(state.height <= 40, 'Activity bar height ' + state.height)
 assert(state.inside, 'Activity bar content stays on one line')
 assert.doesNotMatch(state.text, /(^|\s)0 (active|needs? attention|slots)/, 'No zero-count segments: ' + state.text)
 assert.doesNotMatch(present(state.label, 'Activity bar label'), /(^|\s)0 /, 'No zero counts in the bar label: ' + state.label)
}

// Density scales spacing through html[data-density] and persists. Comfortable keeps the original spacing.
async function densityChecks() {
 const padding = () => page.locator('#tab-appearance').evaluate(el => getComputedStyle(el).paddingLeft)
 const density = page.getByRole('group', {name: 'Density', exact: true})
 await page.locator('html[data-density=comfortable]').waitFor()
 assert.equal(await padding(), '12px')
 await density.getByRole('button', {name: 'Compact', exact: true}).click()
 await page.locator('html[data-density=compact]').waitFor()
 assert.equal(await padding(), '9.6px')
 await page.reload()
 await page.locator('html[data-density=compact]').waitFor()
 await view('appearance')
 assert.equal(await padding(), '9.6px')
 assert.equal(await density.getByRole('button', {name: 'Compact', exact: true}).getAttribute('aria-pressed'), 'true')
 await density.getByRole('button', {name: 'Comfortable', exact: true}).click()
 await page.locator('html[data-density=comfortable]').waitFor()
 assert.equal(await padding(), '12px')
}
/** @param {string} title */
const task = title => page.locator('.step-body').filter({hasText: title})
/** @param {string} text */
const status = text => page.locator('#stats').filter({hasText: text})
/**
 * @param {string} op
 * @param {() => Promise<unknown>} action
 * @param {RegExp} [error]
 */
async function act(op, action, error) {
 const [res] = await Promise.all([page.waitForResponse(r => r.url() === origin + '/api' && r.request().postDataJSON().op === op), action()])
 const result = await res.json()
 assert.equal(res.status(), error ? 400 : 200, op + ' ' + JSON.stringify(result))
 if (error) {
  assert.match(result.error, error)
  const alert = page.getByRole('alert').filter({hasText: error})
  if (op === 'project') await alert.waitFor()
  else await alert.click()
 }
 return result
}
// Answers a confirmation: the shared in-app ConfirmDialog (Map, task and chat actions) or a
// native prompt from screens that still use one. Cancel is always the first action.
/**
 * @param {RegExp} pattern
 * @param {() => Promise<unknown>} action
 * @param {boolean} [accept]
 */
async function confirmAction(pattern, action, accept = true) {
 /** @type {string | undefined} */
 let message
 /** @param {import('playwright-core').Dialog} d */
 const answer = async d => {
  message = d.message()
  if (accept && pattern.test(message)) await d.accept()
  else await d.dismiss()
 }
 page.once('dialog', answer)
 await action()
 if (message === undefined) {
  page.off('dialog', answer)
  const dialog = page.locator('dialog.ds-dialog[open]')
  await dialog.waitFor()
  message = await dialog.innerText()
  const choices = dialog.locator('.ds-dialog-actions button')
  await (accept && pattern.test(message) ? choices.last() : choices.first()).click()
  await dialog.waitFor({state: 'detached'})
 }
 assert.match(message, pattern)
}
/**
 * @param {string} title
 * @param {string} [op]
 * @returns {Promise<string>} The saved task id.
 */
async function saveTask(title, op = 'add') {
 const inChat = (await tab('chat').getAttribute('aria-selected')) === 'true'
 await page.fill('#title', title)
 const result = await act(op, () => page.click('#editor .primary'))
 await page.locator('#modal').waitFor({state: 'hidden'})
 if (inChat) await details(title)
 else {
  await page.locator('#tab-map[aria-selected="true"]').waitFor()
  await task(title).waitFor()
 }
 return result.id
}
/** @param {string} title */
async function details(title) {
 await page.locator('#tab-chat[aria-selected="true"]').waitFor()
 await page.locator('#inspector .task-info h2').filter({hasText: title}).waitFor()
}
/**
 * @param {Locator} node
 * @param {number} steps
 */
async function dragAndUndo(node, steps) {
 // Fast input can deliver the entire drag in one mousemove. Check the actual
 // displacement as well as the save so dropping the first delta fails the test.
 await node.hover()
 const p = present(await node.boundingBox(), 'Node box before the drag')
 const x = p.x + p.width / 2,
  y = p.y + p.height / 2
 await act('graph', async () => {
  await page.mouse.move(x, y)
  await page.mouse.down()
  await page.mouse.move(x + 42, y + 10, {steps})
  await page.mouse.up()
 })
 const end = present(await node.boundingBox(), 'Node box after the drag')
 assert(Math.abs(end.x - p.x - 42) < 2 && Math.abs(end.y - p.y - 10) < 2, JSON.stringify({p, end, steps}))
 await act('graph', () => page.locator('button[title^="Undo layout"]').click())
}
async function taskChecks() {
 assert.equal(await page.inputValue('#model'), 'gpt-6.3-astra')
 assert.equal(await page.inputValue('#effort'), 'low')
 await act('settings', () => page.selectOption('#effort', 'medium'))
 assert.equal(await page.locator('#message,#inspector').count(), 0)
 assert(await page.locator('.map-column').evaluate(el => el.parentElement !== null && el.clientWidth >= el.parentElement.clientWidth - 1))
 await page.locator('.hub').click()
 await page.locator('#tab-chat[aria-selected="true"]').waitFor()
 await page.locator('#message:focus').waitFor()
 assert.equal(await page.inputValue('#coordinator-effort'), 'low')
 await page.getByTitle('Hide task details').click()
 await page.locator('#inspector').waitFor({state: 'detached'})
 await page.getByTitle('Show task details').click()
 await page.locator('#inspector .mc-work').waitFor()
 await button('Search conversation').click()
 await page.getByLabel('Search this conversation').fill('Missing message')
 await page.getByText('No matching messages in this conversation.').waitFor()
 await page.getByLabel('Search this conversation').press('Escape')
 await page.fill('#message', 'Keep this draft')
 await view('map')
 await dragAndUndo(page.locator('.graph-action').first(), 1)
 await dragAndUndo(page.locator('.hub'), 10)
 await page.locator('[aria-label="Actions for Coordinator"]').click()
 await page.getByText('Coordinator model and effort', {exact: true}).click()
 const options = page.locator('dialog#coordinator-options')
 await options.waitFor()
 assert.equal(await options.locator('#map-coordinator-model').inputValue(), 'gpt-6.3-astra')
 await act('coordinator', () => options.locator('#map-coordinator-effort').selectOption('high'))
 await options.getByText('Done', {exact: true}).click()
 await view('chat')
 assert.equal(await page.inputValue('#message'), 'Keep this draft')
 assert.equal(await page.inputValue('#coordinator-effort'), 'high')
 assert.equal(await page.inputValue('#effort'), 'medium')
 await act('coordinator', () => page.selectOption('#coordinator-effort', 'low'))
 const sonnet = () => page.selectOption('#coordinator-model', 'claude-sonnet')
 await confirmAction(/Anthropic/, sonnet, false)
 assert.equal(await page.inputValue('#coordinator-model'), 'gpt-6.3-astra')
 await act('coordinator', () => confirmAction(/Anthropic/, sonnet))
 await act('coordinator', () => page.selectOption('#coordinator-effort', 'high'))
 // The box stays unchecked until the in-app confirmation is accepted, so click rather than check.
 await act('coordinator', () => confirmAction(/Anthropic/, () => page.click('#coordinator-mixed')))
 assert.equal(await page.inputValue('#model'), 'gpt-6.3-astra')
 assert.equal(await page.inputValue('#effort'), 'medium')
 await act('settings', () => confirmAction(/Anthropic/, () => page.selectOption('#model', 'claude-opus')))
 await act('settings', () => page.selectOption('#effort', 'max'))
 assert.equal(await page.inputValue('#coordinator-model'), 'claude-sonnet')
 assert.equal(await page.inputValue('#coordinator-effort'), 'high')
 assert(await page.isChecked('#coordinator-mixed'))
 await act('settings', () => page.selectOption('#effort', 'medium'))
 await act('settings', () => page.selectOption('#model', 'gpt-6.3-astra'))
 await view('map')
 await page.locator('.graph-action').first().click()
 // The graph opens the coordinator and focuses it on the next animation frame.
 await page.waitForFunction(() => document.activeElement?.id === 'message', null, {timeout: 3000})
 await click('Plan a new feature')
 assert.match(await page.inputValue('#message'), /Plan/)
 await page.fill('#message', '')
 await view('map')
 console.log('PASS full-width map, coordinator shortcuts, draft preservation, chat search and collapsible inspector')
 await page.click('[data-op=new]')
 await page.fill('#detail', 'Initial requirements')
 const first = await saveTask('Design')
 // The new task graph first replaces the idle shortcuts, then ELK fits it.
 await page.locator('.map-tools .mono').filter({hasText: '115%'}).waitFor()
 await dragAndUndo(task('Design'), 1)
 await task('Design').click()
 await page.locator('.map-bar').getByRole('button', {name: 'Task details'}).click()
 await details('Design')
 await click('Add subtask')
 assert.equal(await page.inputValue('[name=parent]'), first)
 await page.check('[name=depends][value="' + first + '"]')
 const second = await saveTask('Implement')
 await click('Edit')
 await page.fill('[name=scope]', 'src/web')
 await page.fill('[name=criteria]', 'All tests pass')
 await saveTask('Build interface', 'edit')
 await page.getByText('All tests pass', {exact: true}).waitFor()
 await click('All tasks')
 await page.getByLabel('Find a task', {exact: true}).fill('Build')
 assert.deepEqual(await page.locator('.mc-list button b').allTextContents(), ['Build interface'])
 await page.locator('.mc-list button').click()
 await details('Build interface')
 await view('map')
 await page.locator('.fold').click()
 await task('Build interface').waitFor({state: 'hidden'})
 await click('Expand all')
 await task('Build interface').waitFor()
 // ELK is repositioning nodes after expansion. Exercise keyboard activation
 // here, after the pointer selection check above, without chasing a moving node.
 await task('Design').press('Enter')
 await page.locator('.step.chosen .step-body').filter({hasText: 'Design'}).waitFor()
 await view('chat')
 await details('Design')
 await click('Edit')
 await page.check('[name=depends][value="' + second + '"]')
 await act('edit', () => page.click('#editor .primary'), /Circular/)
 await page.uncheck('[name=depends][value="' + second + '"]')
 await page.selectOption('[name=parent]', second)
 await act('edit', () => page.click('#editor .primary'), /Circular/)
 await click('Cancel')
 await act('remove', () => confirmAction(/Remove this task/, () => click('Remove task')), /references/)
 await act('move', () => click('Move later'))
 await view('tasks')
 const cards = page.locator('.lane .panel')
 await cards.first().filter({hasText: 'Build interface'}).waitFor()
 await page.getByText('Waiting for Design').waitFor()
 await page.getByPlaceholder('Filter by title or agent').fill('interface')
 assert.equal(await cards.count(), 1)
 await view('map')
 await task('Build interface').hover()
 await page.getByLabel('Filter by agent, step or path').fill('Build')
 await task('Design').waitFor({state: 'hidden'})
 await page.locator('.map-tools .mono').filter({hasText: '115%'}).waitFor()
 await page.getByTitle('Zoom out', {exact: true}).click()
 const zoom = await page.locator('.map-tools .mono').innerText()
 assert.notEqual(zoom, '115%')
 const transform = () => page.locator('.react-flow__viewport').evaluate(el => el.style.transform)
 const before = await transform()
 await view('tasks')
 assert.equal(await page.getByPlaceholder('Filter by title or agent').inputValue(), 'interface')
 await view('map')
 await task('Build interface').hover()
 assert.equal(await page.getByLabel('Filter by agent, step or path').inputValue(), 'Build')
 assert.equal(await page.locator('.map-tools .mono').innerText(), zoom)
 assert.equal(await transform(), before)
 await page.getByLabel('Filter by agent, step or path').clear()
 await view('tasks')
 await page.getByPlaceholder('Filter by title or agent').fill('')
 await cards.nth(1).filter({hasText: 'Design'}).waitFor()
 await act('move', () => cards.first().dragTo(cards.nth(1), {steps: 8}))
 await cards.first().filter({hasText: 'Design'}).waitFor()
 await click('Design')
 await details('Design')
 await act('done', () => click('Mark done'))
 await view('map')
 await status('1 / 2 completed').waitFor()
 await page.selectOption('[aria-label="Filter map by status"]', 'Succeeded')
 await task('Build interface').waitFor({state: 'hidden'})
 await page.selectOption('[aria-label="Filter map by status"]', 'All')
 await view('chat')
 await details('Design')
 await act('reset', () => click('Reopen'))
 await view('map')
 await status('0 / 2 completed').waitFor()
 await page.click('[data-op=new]')
 await saveTask('Discard')
 await view('chat')
 await details('Discard')
 await act('remove', () => confirmAction(/Remove this task/, () => click('Remove task')))
 await view('map')
 await task('Discard').waitFor({state: 'hidden'})
 await confirmAction(/Run independent/, () => click('Run parallel'), false)
 await confirmAction(/Run planned/, () => click('Run in order'), false)
 console.log('PASS tasks, references, cycle rejection, drag reorder, filters and canceled launches')
}

/**
 * The button that folds one part of a page, such as "Role settings (7)".
 * @param {string} name
 */
const fold = name => page.getByRole('button', {name: new RegExp('^' + name + ' \\(\\d+\\)$')})

async function agentChecks() {
 await view('agents')
 // The working team stays in view. The team library and the role settings start folded, open with
 // one click and stay as they were left.
 const role = page.locator('.role-line').first()
 const folds = () => Promise.all(['Team library', 'Role settings'].map(name => fold(name).getAttribute('aria-expanded')))
 assert.equal(await workingName(), 'Default')
 assert(await working().isVisible())
 assert.deepEqual(await folds(), ['false', 'false'])
 for (const part of [library(), button('Import JSON file'), role, page.locator('textarea[name=prompt]')]) assert.equal(await part.isVisible(), false)
 await button('Team library (' + builtinPresets.length + ')').click()
 await library().waitFor()
 assert(await button('Import JSON file').isVisible())
 await page.reload()
 await view('agents')
 await library().waitFor()
 assert.deepEqual(await folds(), ['true', 'false'])
 assert.equal(await role.isVisible(), false)
 await button('Role settings (' + defaultProfiles.length + ')').click()
 await role.waitFor()
 await click('New profile')
 await page.fill('[name=name]', 'Inspector')
 await page.selectOption('[name=role]', 'Reviewer')
 await page.fill('[name=prompt]', 'Check for regressions')
 await page.fill('[name=scope]', 'tests')
 await page.fill('[name=minutes]', '12')
 // Folding the role settings away keeps what is typed there.
 await fold('Role settings').click()
 await role.waitFor({state: 'hidden'})
 await fold('Role settings').click()
 assert.equal(await page.inputValue('[name=prompt]'), 'Check for regressions')
 await confirmAction(/Anthropic/, () => page.locator('.pair select').first().selectOption('claude-opus'))
 await page.selectOption('[name=effort]', 'medium')
 await act('profile', () => click('Save to working team'))
 await page.locator('.role-line').filter({hasText: 'Inspector'}).waitFor()
 await page.fill('[name=prompt]', 'Check for accessibility regressions')
 await act('profile', () => click('Save to working team'))
 await view('map')
 const deployDialog = page.locator('dialog#deploy')
 const closeDeploy = async () => {
  await deployDialog.locator('.modal-bar').getByRole('button', {name: 'Close', exact: true}).click()
  await deployDialog.waitFor({state: 'detached'})
 }
 // A drop target must really be under the pointer: nothing (including the open drawer) covers it.
 /** @param {Locator} target */
 const uncovered = target =>
  target.evaluate(el => {
   const box = el.getBoundingClientRect()
   const hit = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2)
   return !!hit && el.contains(hit)
  })
 // The map's former role shelf is gone. The Activity drawer's Agents tab carries its actions: it
 // lists every worker role of the working team (never the Coordinator), each role is a button
 // (click, Enter or Space) and a drag source, and its task picker with Assign is the non-drag
 // alternative. Every path opens the Assign agent dialog; nothing is sent until it is confirmed.
 assert.equal(await page.locator('.profile-strip,.profile-list').count(), 0, 'No role shelf on the map')
 const drawer = page.locator('.map-column>.activity-drawer')
 const bar = drawer.locator('.nx-activity-bar')
 assert.equal(await bar.getAttribute('aria-expanded'), 'false')
 await bar.click()
 await drawer.getByRole('tab', {name: 'Agents', exact: true}).click()
 const inspector = drawer.locator('.nx-activity-agent').filter({hasText: 'Inspector'})
 await inspector.waitFor()
 assert.equal(
  await drawer
   .locator('.nx-activity-agent')
   .filter({hasText: /^Coordinator/})
   .count(),
  0
 )
 const inspectorRole = inspector.locator('button.nx-activity-drag')
 assert.equal(await inspectorRole.getAttribute('draggable'), 'true')
 assert.match(present(await inspectorRole.getAttribute('aria-label'), 'Inspector role label'), /^Assign Inspector to /)
 // The same model and effort the shelf showed, as tooltip and as accessible description.
 assert.match(
  present(await inspectorRole.getAttribute('title'), 'Inspector role title'),
  /^Reviewer · Claude Opus · Medium override · Assign Inspector to .+ · Drag onto a task to assign$/
 )
 const description = await inspectorRole.evaluate(el => {
  const id = el.getAttribute('aria-describedby')
  return (id && document.getElementById(id)?.textContent) || ''
 })
 assert.match(description, /^Reviewer · Claude Opus · Medium override\. /)
 await inspector.locator('select').selectOption({label: 'Design'})
 await inspector.getByRole('button', {name: 'Assign', exact: true}).click()
 await deployDialog.waitFor()
 assert.equal(await deployDialog.locator('select').last().inputValue(), 'Inspector')
 await closeDeploy()
 // Click, Enter and Space run the role's quick action: the Assign agent dialog for Inspector.
 await inspectorRole.click()
 await deployDialog.waitFor()
 assert.equal(await deployDialog.locator('select').last().inputValue(), 'Inspector')
 await closeDeploy()
 for (const key of ['Enter', 'Space']) {
  await inspectorRole.focus()
  await inspectorRole.press(key)
  await deployDialog.waitFor()
  assert.equal(await deployDialog.locator('select').last().inputValue(), 'Inspector', key)
  await closeDeploy()
 }
 // A real pointer drag (Playwright dragTo, no synthetic events) from the open drawer onto a map
 // task. The drawer is first lowered with its keyboard resize handle so the task stays visible.
 const handle = drawer.getByRole('separator', {name: 'Resize activity drawer'})
 await handle.press('PageDown')
 await handle.press('PageDown')
 await drawer.locator('.nx-activity-search input').fill('Inspector')
 await inspectorRole.scrollIntoViewIfNeeded()
 assert(await uncovered(task('Build interface')), 'Build interface is not covered by the open drawer')
 await inspectorRole.dragTo(task('Build interface'))
 await deployDialog.waitFor()
 assert.notEqual(await deployDialog.locator('select').first().inputValue(), '')
 assert.equal(await deployDialog.locator('select').last().inputValue(), 'Inspector')
 await act('assign', () => click('Assign only'))
 await deployDialog.waitFor({state: 'detached'})
 await task('Build interface').filter({hasText: 'Inspector'}).waitFor()
 assert(await uncovered(task('Design')), 'Design is not covered by the open drawer')
 await inspectorRole.dragTo(task('Design'))
 await deployDialog.waitFor()
 assert.equal(await deployDialog.locator('select').last().inputValue(), 'Inspector')
 await closeDeploy()
 await drawer.locator('.nx-activity-search input').fill('')
 await bar.click()
 assert.equal(await bar.getAttribute('aria-expanded'), 'false')
 await view('memory')
 for (const note of ['First note', 'Revised note']) {
  await page.fill('.views textarea', note)
  await act('memory', () => click('Save notes'))
  await page.getByRole('alert').filter({hasText: 'Project memory saved'}).click()
 }
 await page.locator('.views summary').first().click()
 await click('Restore to editor')
 assert.equal(await page.inputValue('.views textarea'), 'First note')
 console.log('PASS agent creation, editing and assignment, memory and restore preview')
}
/** @param {boolean} mobile */
async function tutorialChecks(mobile) {
 await view('help')
 const help = page.locator('#tutorial-open')
 const guide = page.locator('dialog#orbit-tutorial')
 const search = page.getByLabel('Search help topics')
 await search.fill('roadmap')
 await page
  .locator('.help-hub button')
  .filter({hasText: /Roadmap/i})
  .first()
  .waitFor()
 await search.clear()
 await help.click()
 await guide.waitFor()
 assert.match(await guide.locator('#tutorial-title').innerText(), /first change/)
 const picker = guide.locator('#tutorial-contents')
 assert.equal(await picker.isVisible(), mobile)
 const topics = await picker.locator('option').allTextContents()
 const areas = [
  'Add a project',
  'Map & dependencies',
  'Roles & assignment',
  'Models & effort',
  'Tests & setup',
  'First tests',
  'Run the plan',
  'Review & merge',
  'Trace & recovery',
  'Activity',
  'Git & sync',
  'Budget & history',
  'Studio & the PC',
  'Connections',
  'Troubleshooting'
 ]
 for (const name of areas) {
  const index = topics.findIndex(text => text.endsWith('. ' + name))
  assert(index >= 0, name)
  if (mobile) await picker.selectOption(String(index))
  else await guide.locator('nav button').filter({hasText: name}).click()
  assert.equal(await picker.inputValue(), String(index))
  assert(await guide.locator('figure .lesson-scene').isVisible())
  assert((await guide.locator('ol li').count()) >= 2)
  assert(
   await guide.evaluate(el => [el, el.querySelector('article'), el.querySelector('figure')].every(node => !!node && node.scrollWidth <= node.clientWidth + 1)),
   name
  )
  if (name === 'Map & dependencies') assert.match(await guide.innerText(), /Run after/)
  if (name === 'Tests & setup') assert.match(await guide.innerText(), /public npm or Python/)
  if (name === 'First tests') assert.match(await guide.innerText(), /Ask coordinator/)
  if (name === 'Budget & history') assert(await guide.locator('figure svg').isVisible())
  if (name === 'Activity') assert.match(await guide.innerText(), /60 seconds/)
  if (name === 'Connections') assert.match(await guide.innerText(), /Approve once/)
 }
 await guide.locator('#tutorial-previous').click()
 assert.match(await guide.locator('#tutorial-title').innerText(), /chat to use Nexus/)
 await guide.locator('#tutorial-previous').click()
 assert.match(await guide.locator('#tutorial-title').innerText(), /owner dashboard/)
 await guide.locator('#tutorial-next').click()
 assert.match(await guide.locator('#tutorial-title').innerText(), /chat to use Nexus/)
 await guide.locator('#tutorial-next').click()
 assert.equal(await guide.locator('#tutorial-next').innerText(), 'Done')
 await guide.locator('#tutorial-next').click()
 await page.locator('#tutorial-open:focus').waitFor()
 await help.press('Enter')
 await guide.waitFor()
 if (mobile) await guide.locator('#tutorial-close').click()
 else await page.keyboard.press('Escape')
 await guide.waitFor({state: 'detached'})
 await page.locator('#tutorial-open:focus').waitFor()
}
// What a part of the screen calls its visible controls and headings: their texts, labels and tooltips, and the entries of lists.
/** @param {Locator} region */
const namesIn = region =>
 region.evaluate(root => {
  /** @type {Set<string>} */
  const names = new Set()
  /** @param {string | null} text */
  const add = text => names.add((text || '').replace(/\s+/g, ' ').trim())
  for (const el of [root, ...root.querySelectorAll('*')]) {
   if (!(el.closest('select') || el).checkVisibility()) continue
   add([...el.childNodes].map(node => (node.nodeType === Node.TEXT_NODE ? node.textContent : '')).join(''))
   for (const label of ['aria-label', 'title', 'label']) add(el.getAttribute(label))
  }
  return [...names]
 })
// Where the help lessons send their reader. Each one opens a page, dialog or menu and returns that part of the screen.
/** @type {Record<string, () => Promise<Locator>>} */
const helpPlaces = {
 ...Object.fromEntries(
  ['map', 'tasks', 'chat', 'attention', 'files', 'resources', 'memory', 'active', 'timeline', 'execution', 'history', 'settings', 'appearance'].map(key => [
   key,
   async () => {
    await view(key)
    return page.locator('body')
   }
  ])
 ),
 agents: async () => {
  await view('agents')
  for (const title of ['Team library', 'Role settings']) {
   const part = page.locator('.fold-part button').filter({hasText: title})
   if ((await part.getAttribute('aria-expanded')) === 'false') await part.click()
  }
  return page.locator('body')
 },
 lazy: async () => {
  await click('Lazy mode')
  return page.locator('.lz')
 },
 scheduled: async () => {
  await view('scheduled')
  await click('New job')
  return page.locator('body')
 },
 connections: async () => {
  await view('connections')
  // How a yes is confirmed can be chosen only while the website may answer requests.
  const answers = page.getByRole('switch', {name: 'Answer permission requests from the website'})
  if ((await answers.getAttribute('aria-checked')) === 'false') {
   await act('remoteControl', () => confirmAction(/permission requests/, () => answers.click()))
   await page.locator('#devices').waitFor()
  }
  return page.locator('body')
 },
 search: async () => {
  await page.click('#command-search')
  return page.locator('#workspace-tools')
 },
 addProject: async () => {
  await page.getByRole('combobox', {name: 'Project', exact: true}).selectOption({value: ''})
  return page.locator('#add-project')
 },
 newTask: async () => {
  await click('New task')
  return page.locator('#modal')
 },
 taskDetails: async () => {
  await view('map')
  await task('Build interface').click()
  await click('Task details')
  return page.locator('#inspector')
 },
 mapMenu: async () => {
  await view('map')
  await click('Map menu')
  return page.locator('[role=menu]')
 },
 taskMenu: async () => {
  await view('map')
  await task('Build interface').click({button: 'right'})
  return page.locator('[role=menu]')
 },
 coordinatorMenu: async () => {
  await view('map')
  await page.locator('.map-coordinator').click({button: 'right'})
  return page.locator('[role=menu]')
 },
 drawer: async () => {
  await view('map')
  await page.locator('.nx-activity-bar').click()
  return page.locator('.activity-drawer')
 },
 visualizer: async () => {
  const menu = await helpPlaces.coordinatorMenu()
  await menu.getByRole('menuitem', {name: 'Add visualizer: All threads', exact: true}).click()
  return page.locator('.vdock')
 }
}
// Every help lesson, and the controls it names in the place where they are. A lesson has to print these names itself, so
// renaming or moving a control fails here until its lesson is corrected.
/** @type {Record<string, Record<string, string[]>>} */
const lessonTargets = {
 'Start here': {chat: ['Start proposed tasks automatically'], map: ['Run parallel', 'Run in order']},
 'Lazy mode': {map: ['Lazy mode'], lazy: ['Full view']},
 'What’s new in 3.9': {
  map: ['Map', 'Task Board', 'Chat', 'Project'],
  chat: ['Technical'],
  settings: ['Checks workers may run', 'Browser tests', 'Pictures of changes'],
  scheduled: ['New job'],
  newTask: ['Try with several models']
 },
 Navigation: {
  attention: ['Pin sidebar', 'Attention', 'Changes', 'Merged', 'Files', 'Resources', 'Memory', 'Agents', 'Timeline', 'Search and bookmarks'],
  settings: ['General', 'Deployments', 'Backups', 'Connections', 'Appearance', 'Help & Tutorial']
 },
 'Same project': {map: ['+ Add project']},
 'Search & bookmarks': {map: ['Search and bookmarks'], search: ['Manage nodes'], taskMenu: ['Pin node']},
 Appearance: {appearance: ['Interface scale', 'Font size', 'Density', 'Compact', 'Spacious', 'Sparse', 'Reduced', 'Reset appearance']},
 Conversations: {chat: ['New conversation', 'History'], coordinatorMenu: ['Start fresh'], history: ['Conversations']},
 'Answer style': {chat: ['Simple', 'Technical']},
 'Say it in Chat': {attention: ['Attention']},
 'Worker guidance': {active: ['Active Runs']},
 'Add a project': {addProject: ['Open local folder', 'Import from GitHub', 'Create new project']},
 Files: {files: ['Largest', 'Recent', 'Folder', 'Dependencies', 'Build output', 'Git storage']},
 'Storage change': {files: ['Rescan', 'Storage change', 'Agent worktrees']},
 Deployments: {settings: ['Deployments', 'Automatic publishing']},
 'Map & dependencies': {map: ['New task'], newTask: ['Parent task', 'Run after'], taskMenu: ['Link existing node', 'Add prerequisite', 'Add follow-up']},
 'Node types': {map: ['Node'], newTask: ['Task', 'Note', 'Group', 'Verification', 'Decision', 'Milestone'], coordinatorMenu: ['Manage nodes']},
 Layout: {map: ['Auto-arrange', 'Fit map'], taskMenu: ['Focus on node', 'Add to selection']},
 'Zoom far out': {map: ['Zoom out', 'Fit map']},
 Templates: {mapMenu: ['Use template'], coordinatorMenu: ['Use template'], taskMenu: ['Save as template']},
 'Roles & assignment': {drawer: ['Agents'], taskDetails: ['Assign or deploy agent']},
 'Models & effort': {map: ['Mixed'], agents: ['Role settings']},
 'Several models': {newTask: ['Try with several models'], attention: ['Attention']},
 'Team presets': {agents: ['Team library', 'Preview & apply', 'Default']},
 'Folded lists': {agents: ['Team library', 'Role settings']},
 'Built-in teams': {
  agents: [
   'Default',
   'Quick fixes',
   'Feature development',
   'Complex engineering',
   'UI & design',
   'Game development',
   'Debugging',
   'Research & planning',
   'Economy'
  ]
 },
 'Manage teams': {agents: ['Reset to Default', 'Team library', 'Save as new preset', 'Duplicate', 'Export', 'Import JSON file']},
 'Mixed & Reviewer': {map: ['Mixed'], agents: ['Reviewer']},
 'Claude Fable': {map: ['Claude Fable']},
 'Exact Claude version': {map: ['Claude · follows Claude Code', 'Claude · exact version']},
 'Effort by risk': {settings: ['Adaptive effort']},
 'Tests & setup': {settings: ['Project verification', 'Detect tests', 'Test now']},
 'Approved checks': {settings: ['Checks workers may run', 'Add a check', 'Save checks']},
 'Browser tests': {attention: ['Attention'], settings: ['Browser tests', 'Run them on every change']},
 'First tests': {settings: ['Project verification']},
 'Run the plan': {map: ['Run parallel', 'Run in order'], tasks: ['Task Board'], settings: ['Scheduling', 'Time limits']},
 'Scheduled jobs': {
  scheduled: [
   'New job',
   'Text for the coordinator',
   'When',
   'Only when I press Run now',
   'Tasks that come out of it',
   'Propose the tasks and wait for me',
   'Start the tasks automatically'
  ]
 },
 'Review & merge': {settings: ['Verified automatic', 'Direct automatic', 'Manual approval']},
 'Pictures of changes': {settings: ['Pictures of changes', 'Made by', 'Take pictures of every change']},
 'Faster delivery': {settings: ['Faster verified delivery', 'Verified automatic', 'Parallel reviews', 'Batch integration']},
 'Trace & recovery': {map: ['Activity'], execution: ['Execution']},
 'Failures & recovery': {settings: ['Maximum retries', 'Return failed checks to the builder for repair']},
 'Model & effort used': {active: ['Active Runs'], drawer: ['Agent runs']},
 'Run history': {history: ['Agent runs', 'Changes'], taskMenu: ['View history', 'View changes']},
 'After a restart': {settings: ['Recovery · resume interrupted runs after reconciliation', 'Maximum retries']},
 Activity: {taskMenu: ['Add visualizer']},
 'Activity drawer': {drawer: ['Agent runs', 'Execution trace', 'Agents', 'Search', 'Choose a task', 'Assign']},
 'Open visualizers': {taskMenu: ['Add visualizer', 'Focus in visualizer', 'Thread flow', 'Run timeline', 'File activity']},
 'All threads': {coordinatorMenu: ['Add visualizer', 'All threads', 'Thread flow', 'Run timeline', 'File activity']},
 'Follow tasks': {taskMenu: ['Add to selection'], visualizer: ['All threads']},
 'Visualizer nodes': {visualizer: ['Previous item', 'Next item']},
 'Thread flow': {visualizer: ['Thread flow', 'Dependency', 'Parent']},
 'Run timeline': {visualizer: ['Run timeline']},
 'File activity': {visualizer: ['File activity']},
 'Limits & privacy': {appearance: ['Reduced', 'System']},
 'Estimates & waiting': {active: ['Active Runs'], drawer: ['Agent runs']},
 'Git & sync': {settings: ['Detect GitHub origin']},
 Roadmap: {timeline: ['Day', 'Week', 'Month', 'All', 'Fit roadmap']},
 Milestones: {timeline: ['Milestone', 'Suggest milestones'], newTask: ['Target date', 'Run after'], coordinatorMenu: ['Create roadmap']},
 'Budget & history': {resources: ['Resources'], settings: ['Scheduling']},
 'Archive tasks': {tasks: ['Archive completed'], history: ['Auto-archive']},
 'Studio & the PC': {settings: ['General']},
 'Review anywhere': {
  connections: [
   'Review and approve changes from the website',
   'Answer permission requests from the website',
   'Confirm each yes with a fingerprint on a paired device',
   'The website sign-in is enough',
   'How long a worker waits for your answer'
  ]
 },
 'Pair your phone': {connections: ['Answer permission requests from the website', 'Paired devices']},
 Compatibility: {settings: ['Version and compatibility']},
 Connections: {settings: ['Connections'], map: ['+ Add project']},
 Troubleshooting: {settings: ['Test now', 'Version and compatibility']}
}
// Shown only for a project with a local pair. The test project has none.
const pairOnly = 'Settings → General → Local Git sync'
async function helpChecks() {
 await view('help')
 await page.locator('.help-list button b').first().waitFor()
 const lessons = await page.locator('.help-list button b').allTextContents()
 /** @type {string[]} */
 const wrong = []
 /** @type {Record<string, [lesson: string, name: string][]>} */
 const wanted = Object.fromEntries(Object.keys(helpPlaces).map(place => [place, []]))
 for (const lesson of lessons) {
  await page
   .locator('.help-list button')
   .filter({has: page.getByText(lesson, {exact: true})})
   .click()
  const guide = page.locator('dialog#orbit-tutorial')
  const text = [lesson, ...(await guide.locator('#tutorial-title,figcaption,article>ol').allTextContents())].join(' ').replace(/\s+/g, ' ')
  const paths = (await guide.locator('article>ol b').allTextContents()).filter(name => name.includes('→') && name !== pairOnly)
  await guide.press('Escape')
  await guide.waitFor({state: 'detached'})
  if (!lessonTargets[lesson]) wrong.push(lesson + ': add its controls to lessonTargets')
  for (const [place, names] of Object.entries(lessonTargets[lesson] || {})) {
   for (const name of names) {
    if (!text.includes(name)) wrong.push(lesson + ': does not mention ' + name)
    wanted[place].push([lesson, name])
   }
  }
  // A path such as Settings → General → Scheduling: a section, one of its tabs, then something on that page.
  for (const path of paths) {
   const [first, second, ...rest] = path.split('→').flatMap(part => (part.trim() === 'This PC' ? [] : part.trim()))
   const section = sections.find(each => each.label === first)
   const target = section?.tabs.find(each => each.label === second)
   if (!section || !target) wrong.push(lesson + ': there is no ' + path)
   else for (const name of [second, ...rest]) wanted[target.view in helpPlaces ? target.view : section.tabs[0].view].push([lesson, name])
  }
 }
 for (const lesson of Object.keys(lessonTargets)) if (!lessons.includes(lesson)) wrong.push(lesson + ': there is no such lesson')
 for (const [place, open] of Object.entries(helpPlaces)) {
  if (!wanted[place].length) continue
  const region = await open()
  // Some pages load their content a moment after they open.
  let missing = wanted[place]
  for (let i = 0; i < 30 && missing.length; i++) {
   if (i) await page.waitForTimeout(100)
   const names = await namesIn(region)
   missing = missing.filter(([, name]) => !names.some(each => each === name || each.startsWith(name + ' ')))
  }
  for (const [lesson, name] of missing) wrong.push(lesson + ': ' + name + ' is not in ' + place)
  if (place === 'drawer') await page.locator('.nx-activity-bar').click()
  else if (place === 'visualizer') await page.getByRole('button', {name: 'Close visualizer'}).click()
  else if (place === 'lazy') await click('Full view')
  else if (await region.evaluate(el => el.matches('dialog,[role=menu]'))) {
   await region.press('Escape')
   await region.waitFor({state: 'hidden'})
  }
 }
 assert.deepEqual(wrong, [], 'every lesson target resolves')
 console.log('PASS every lesson target resolves in ' + lessons.length + ' help lessons')
}
async function addProjectChecks() {
 const project = page.getByRole('combobox', {name: 'Project', exact: true})
 const modal = page.locator('dialog[open]')
 /** @param {string} name */
 const choose = name => modal.getByRole('button', {name, exact: true}).click()
 const open = () => project.selectOption({value: ''})
 const root = modal.locator('input[name=root]')
 const displayName = modal.locator('input[name=name]')
 /**
  * @param {string} name
  * @param {boolean} [settings]
  */
 const active = async (name, settings = false) => {
  await modal.waitFor({state: 'hidden'})
  await page.waitForFunction(n => {
   const select = document.querySelector('#project')
   return select instanceof HTMLSelectElement && select.value === n
  }, name)
  if (settings) await page.locator('#tab-settings[aria-selected="true"]').waitFor()
  else await status('0 / 0 completed').waitFor()
 }
 assert.equal(await page.locator('#project option[value=""]').innerText(), '+ Add project')
 assert.equal(await page.locator('[name=root]').count(), 0)
 await click('Add project')
 for (const name of ['Open local folder', 'Import from GitHub', 'Create new project']) {
  await choose(name)
  if (name === 'Import from GitHub') await modal.locator('#github-url').waitFor()
  else await root.waitFor()
  await choose('Back')
 }
 await modal.press('Escape')
 await modal.waitFor({state: 'hidden'})
 assert.equal(await project.inputValue(), 'Kugelbrause')
 assert(!fs.existsSync(fresh))

 // Creating a project must never reuse or initialize an existing folder.
 await open()
 await choose('Create new project')
 await root.fill(extra)
 await act('project', () => choose('Create project'), /already exists/i)
 assert.deepEqual(fs.readdirSync(extra), ['keep.txt'])
 assert.equal(fs.readFileSync(path.join(extra, 'keep.txt'), 'utf8'), 'untracked\n')
 await root.fill(fresh)
 const link = modal.getByLabel('GitHub connection')
 await link.selectOption('private')
 await modal.locator('[name=privateRepo]').fill('orbit-smoke')
 await confirmAction(/Create a private GitHub repository/, () => choose('Create project'), false)
 assert(!fs.existsSync(fresh))
 await link.selectOption('auto')
 await act('project', () => choose('Create project'))
 await active('New project')
 assert.equal(git(fresh, 'branch', '--show-current'), 'main')
 assert.equal(git(fresh, 'rev-list', '--count', 'HEAD'), '1')
 assert.equal(git(fresh, 'ls-files'), '')
 assert.equal(git(fresh, 'remote'), '')
 await view('settings')
 await click('Connect GitHub')
 await page.fill('input[name=githubUrl]', freshRemote)
 await act('connectGitHub', () => confirmAction(/as the Git origin/, () => click('Connect GitHub')))
 await page.locator('a[href="' + freshRemote + '"]').waitFor()
 assert.equal(git(fresh, 'remote', 'get-url', 'origin'), freshRemote + '.git')
 assert.equal(git(fresh, 'rev-list', '--count', 'HEAD'), '1')

 // An existing checkout is used directly, even with spaces in its path.
 await open()
 await choose('Open local folder')
 await root.fill('"' + linked + '"')
 await displayName.fill('Linked')
 await modal.locator('[name=review]').check()
 const result = await act('project', () => choose('Add project'))
 await active('Linked', true)
 assert.equal(result.github, 'https://github.com/orbit-smoke/existing')
 assert.equal(git(linked, 'remote', 'get-url', 'origin'), linkedOrigin)
 assert.equal(git(linked, 'branch', '--show-current'), 'existing')
 assert.equal(git(linked, 'rev-parse', 'HEAD'), linkedHead)
 assert.equal(git(linked, 'status', '--porcelain'), '?? private.txt')
 await page.locator('a[href="https://github.com/orbit-smoke/existing"]').waitFor()

 await open()
 await choose('Open local folder')
 await root.fill(repo)
 await act('project', () => choose('Add project'), /already added/i)
 await root.fill(extra)
 await displayName.fill('Scratch')
 await act('project', () => choose('Add project'), /initialize/i)
 await modal.locator('[name=init]').check()
 await confirmAction(/If Git is absent/, () => choose('Add project'), false)
 assert(!fs.existsSync(path.join(extra, '.git')))
 await act('project', () => confirmAction(/If Git is absent/, () => choose('Add project')))
 await active('Scratch')
 assert.equal(git(extra, 'ls-files'), '')
 assert.equal(git(extra, 'status', '--porcelain'), '?? keep.txt')
 await project.selectOption('Kugelbrause')
 await status('0 / 2 completed').waitFor()
 console.log('PASS three project choices, Back, cancel, folder safety, origin detection and isolated project creation')

 await page.setViewportSize({width: 360, height: 740})
 await open()
 for (const name of ['Open local folder', 'Create new project', 'Import from GitHub']) {
  assert(await modal.evaluate(d => d.scrollWidth <= d.clientWidth + 1 && d.getBoundingClientRect().right <= innerWidth))
  await choose(name)
  assert(await modal.evaluate(d => d.scrollWidth <= d.clientWidth + 1 && d.getBoundingClientRect().right <= innerWidth), name)
  if (name !== 'Import from GitHub') await choose('Back')
 }
 await page.setViewportSize({width: 1440, height: 940})
}
// The checks workers may run by name: suggestions from the committed package.json, the trust question, saving and removal.
async function approvedChecks() {
 const panel = page.locator('#approved-checks')
 const rows = panel.locator('tbody tr')
 const save = () => panel.getByRole('button', {name: 'Save checks', exact: true})
 /** @param {string} name */
 const offer = name => panel.getByRole('button', {name: 'Add ' + name, exact: true})
 /** @param {string} name */
 const field = name => rows.last().getByLabel(name, {exact: true})
 // Nothing is approved before the first save, not even the test command saved above.
 await panel.getByText('Workers run no checks yet.').waitFor()
 assert.equal(await rows.count(), 0)
 assert(await save().isDisabled())
 await offer('check').click()
 assert.match(await rows.first().innerText(), /^check\s+node --version\s+10/)
 await act('commands', () => confirmAction(/Trust these commands for Kugelbrause\?[\s\S]*check: node --version/, () => save().click()))
 await page.getByText('Checks saved', {exact: true}).waitFor()
 await panel.getByRole('button', {name: 'Remove check', exact: true}).click()
 await act('commands', () => save().click())
 await panel.getByText('Workers run no checks yet.').waitFor()
 await offer('lint').waitFor()
 assert.equal(await offer('npm-check').count(), 1)
 assert.equal(await panel.getByText('pretend').count(), 0)
 await offer('lint').click()
 assert.equal(await offer('lint').count(), 0)
 // The test command is part of every list.
 assert.match(await rows.first().innerText(), /^check\s+node --version\s+10/)
 assert.equal(await field('Command').inputValue(), 'npm.cmd run lint')
 await field('Minutes').fill('5')
 await confirmAction(/Trust these commands for Kugelbrause\?[\s\S]*check: node --version[\s\S]*npm\.cmd run lint/, () => save().click(), false)
 await act('commands', () => confirmAction(/Trust these/, () => save().click()))
 await page.getByText('Checks saved', {exact: true}).waitFor()
 assert(await save().isDisabled())
 // The engine's reason is shown where the check was entered, and nothing is saved.
 await click('Add a check')
 await field('Name').fill('lint')
 await field('Command').fill('node --version')
 await act('commands', () => confirmAction(/Trust these/, () => save().click()), /Two checks are named lint/)
 await panel.getByRole('alert').filter({hasText: 'Could not save'}).waitFor()
 await field('Name').fill('Not a name')
 assert(await field('Name').evaluate(/** @param {HTMLInputElement} el */ el => !el.checkValidity()))
 await rows
  .last()
  .getByRole('button', {name: /^Remove/})
  .click()
 for (const width of [360, 900, 1440]) {
  await page.setViewportSize({width, height: 940})
  assert(await panel.evaluate(el => el.scrollWidth <= el.clientWidth + 1 && el.getBoundingClientRect().right <= innerWidth), 'Approved checks fit at ' + width)
 }
 await page.reload()
 await view('settings')
 await rows.nth(1).waitFor()
 assert.equal(await field('Name').inputValue(), 'lint')
 assert.equal(await field('Minutes').inputValue(), '5')
 // Taking a check away needs no trust question.
 await panel.getByRole('button', {name: 'Remove lint', exact: true}).click()
 await act('commands', () => save().click())
 await offer('lint').waitFor()
 assert.equal(await rows.count(), 1)
 console.log('PASS approved checks: suggestions, trust question, saving, refusal and removal')
}
// The question about a project's own browser tests: asked once in Attention, then a switch in Settings.
async function browserTests() {
 const question = page.getByText('This project has browser tests. Run them on every change?', {exact: true})
 const toggle = page.locator('#browser-tests').getByRole('checkbox', {name: 'Run them on every change', exact: true})
 await view('attention')
 await question.waitFor()
 await page.getByText('npm.cmd run test:e2e', {exact: true}).waitFor()
 for (const width of [360, 900, 1440]) {
  await page.setViewportSize({width, height: 940})
  assert(await question.evaluate(el => el.getBoundingClientRect().right <= innerWidth), 'The question about browser tests fits at ' + width)
 }
 await act('browser', () => click('Leave them off'))
 await question.waitFor({state: 'detached'})
 await view('settings')
 assert.equal(await toggle.isChecked(), false)
 await act('browser', () => toggle.click())
 await page.getByText('Browser tests run on every change', {exact: true}).waitFor()
 assert.equal(await toggle.isChecked(), true)
 await act('browser', () => toggle.click())
 await page.getByText('Browser tests are off', {exact: true}).waitFor()
 assert.equal(await toggle.isChecked(), false)
 await view('attention')
 assert.equal(await question.count(), 0)
 await view('settings')
 console.log('PASS browser tests: asked once, answered and switched in Settings')
}
// Pictures of changes: the pages Nexus found, the engine's reason for a refusal, the switch and what stays saved.
async function pictureSettings() {
 const panel = page.locator('#change-pictures')
 /** @param {string} name */
 const box = name => panel.getByRole('checkbox', {name, exact: true})
 /** @param {string} name */
 const field = name => panel.locator('[name=' + name + ']')
 const save = () => panel.getByRole('button', {name: 'Save', exact: true})
 const toggle = box('Take pictures of every change')
 const entries = async () => [
  await field('folder').inputValue(),
  await field('build').inputValue(),
  await field('pages').inputValue(),
  ...(await Promise.all(['Phone, 390 px', 'Desktop, 1280 px', 'Day', 'Night'].map(name => box(name).isChecked())))
 ]
 // The committed page loads its own sources, so a build has to make the finished one, and its style knows the night.
 await toggle.waitFor()
 assert.deepEqual(await entries(), ['dist', 'build', '/', true, true, true, true])
 assert(await save().isDisabled())
 await panel.getByText('Approve the check build above first.').waitFor()
 await act('pictures', () => toggle.click(), /Approve the check build first/)
 await panel.getByRole('alert').filter({hasText: 'Could not save'}).waitFor()
 assert.equal(await toggle.isChecked(), false)
 await field('build').selectOption('check')
 await box('Desktop, 1280 px').click()
 // The switch takes along what the fields show.
 await act('pictures', () => toggle.click())
 await page.getByText('Nexus takes pictures of every change', {exact: true}).waitFor()
 assert(await toggle.isChecked())
 await field('pages').fill('/\nabout.html')
 await act('pictures', () => save().click(), /Each starts with a slash/)
 await field('pages').fill('/\n\n /about.html ')
 await act('pictures', () => save().click())
 await page.getByText('Picture settings saved', {exact: true}).waitFor()
 for (const width of [360, 900, 1440]) {
  await page.setViewportSize({width, height: 940})
  assert(await panel.evaluate(el => el.scrollWidth <= el.clientWidth + 1 && el.getBoundingClientRect().right <= innerWidth), 'Picture settings fit at ' + width)
 }
 await page.reload()
 await view('settings')
 await toggle.waitFor()
 assert.deepEqual(await entries(), ['dist', 'check', '/\n/about.html', true, false, true, true])
 await act('pictures', () => toggle.click())
 await page.getByText('Pictures are off', {exact: true}).waitFor()
 assert.equal(await toggle.isChecked(), false)
 console.log('PASS pictures of changes: suggestion, refusal, switch and saved settings')
}
async function projectChecks() {
 // Suggestions come from what is committed, so the scripts below reach Settings only through this commit.
 fs.writeFileSync(
  path.join(repo, 'package.json'),
  JSON.stringify({scripts: {lint: 'node --version', check: 'node --version', pretend: 'node --version', 'test:e2e': 'node --version'}})
 )
 fs.writeFileSync(path.join(repo, 'index.html'), '<link rel="stylesheet" href="/style.css"><script type="module" src="/src/main.js"></script>')
 fs.writeFileSync(path.join(repo, 'style.css'), '@media (prefers-color-scheme: dark) {body {background: #000}}')
 git(repo, 'add', '.')
 git(repo, 'commit', '-m', 'Add scripts and a page')
 await view('review')
 // One section holds everything about the project. On a phone all six tabs stay on the screen.
 await page.setViewportSize({width: 360, height: 740})
 for (const key of groups.project) assert(await inViewport(tab(key)), key + ' reachable at 360px')
 assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), 'No page overflow on Project')
 await page.setViewportSize({width: 1440, height: 940})
 await view('merged')
 await page.fill('[aria-label="Search reviews"]', 'missing')
 assert.equal(await page.locator('.rv-record').count(), 0)
 await view('attention')
 await page.getByText('No outstanding run decisions.').waitFor()
 await page.locator('.performance-strip').click()
 await page.locator('.metrics .panel').first().waitFor()
 assert.equal(await page.locator('.metrics .panel').count(), 7)
 const strip = page.locator('.performance-strip')
 assert.equal(await strip.locator('svg').count(), 3)
 assert.deepEqual(await strip.locator('b').allTextContents(), ['CPU', 'GPU', 'RAM'])
 await strip.locator('svg[aria-label^="CPU"][aria-label*="%"] g').first().waitFor({state: 'attached'})
 const readings = await strip.locator('svg').evaluateAll(nodes => nodes.map(node => node.getAttribute('aria-label')))
 assert.match(present(readings[0], 'CPU reading'), /^CPU, \d+%/)
 assert.match(present(readings[1], 'GPU reading'), /^GPU, (\d+%|unavailable)/)
 assert.match(present(readings[2], 'RAM reading'), /^RAM, \d+%, \d+\.\d GB/)
 for (const width of [360, 390, 512, 768, 775, 930, 1024, 1135, 1440]) {
  await page.setViewportSize({width, height: 940})
  if (width === 360 || width === 1440) await tutorialChecks(width === 360)
  assert(
   await strip.evaluate(
    el =>
     [el, ...el.children].every(box => box.scrollWidth <= box.clientWidth) &&
     el.closest('.topbar') &&
     el.getBoundingClientRect().right <= innerWidth &&
     el.previousElementSibling?.matches('.project') &&
     el.nextElementSibling?.matches('.online') &&
     el.clientHeight <= 44
   ),
   'Compact header at ' + width
  )
 }
 await page.locator('.performance-strip').click()
 await act('resetBudget', () => confirmAction(/Reset the local/, () => click('Reset project counter')))
 await click('Configure limits')
 await page.selectOption('[name=mode]', 'verified')
 assert(await page.locator('[name=check]').evaluate(/** @param {HTMLInputElement} el */ el => !el.checkValidity()))
 await page.fill('[name=check]', 'node --version')
 await page.fill('[name=budget]', '9700')
 await page.fill('[name=slots]', '2')
 await page.fill('[name=globalSlots]', '3')
 await page.uncheck('[name=autoRepair]')
 await act('config', () => confirmAction(/Trust these/, () => click('Save execution settings')))
 await approvedChecks()
 await browserTests()
 await pictureSettings()
 await act('github', () => click('Detect GitHub origin'))
 await page.locator('a[href="https://github.com/orbit-smoke/example"]').waitFor()
 console.log('PASS resources, review and attention, settings and origin detection')
 await addProjectChecks()
 await page.fill('#github-url', 'https://github.com/octocat/Hello-World?token=forbidden')
 await click('Import repository')
 await page.locator('#github-import [role=alert]').filter({hasText: 'HTTPS'}).waitFor()
 if (liveGitHub) {
  await page.fill('#github-url', 'https://github.com/octocat/Hello-World.git')
  const result = await act('importGitHub', () => click('Import repository'))
  assert.match(result.id, /^[a-f0-9-]{36}$/)
  await page.waitForFunction(
   () => {
    const select = document.querySelector('#project')
    return (select instanceof HTMLSelectElement && select.value === 'Hello-World') || document.querySelector('#github-import [role=alert]')
   },
   null,
   {timeout: 85000}
  )
  const alerts = await page.locator('#github-import [role=alert]').allTextContents()
  assert.equal(await page.inputValue('#project'), 'Hello-World', alerts.join(' '))
  const root = path.join(tmp, 'GitHub', 'octocat', 'Hello-World')
  assert.equal(git(root, 'remote', 'get-url', 'origin'), 'https://github.com/octocat/Hello-World.git')
  assert.equal(git(root, 'status', '--porcelain'), '')
  assert.match(git(root, 'rev-parse', 'HEAD'), /^[a-f0-9]{40}$/)
  await page.selectOption('#project', 'Kugelbrause')
  console.log('PASS real GitHub URL import, automatic selection and clean default checkout')
 } else {
  await page.fill('#github-url', 'https://github.com/orbit-smoke/demo.git')
  await page.fill('#github-name', 'Sample import')
  await click('Import repository')
  await page.locator('#github-import [role=alert]').filter({hasText: 'Offline fixture'}).waitFor()
  await page.locator('#github-url').press('Escape')
  await page.locator('#github-import').waitFor({state: 'hidden'})
  assert.equal(await page.inputValue('#project'), 'Kugelbrause')
  console.log('PASS mobile project choices, URL validation and offline GitHub import request')
 }
}

// Team settings and engine requests as the checks read and send them.
/** @typedef {{model: string, effort: string}} Routing */
/** @typedef {Routing & {mixed: boolean}} CoordinatorRouting */
/** @typedef {Routing & {name: string, role: string, prompt: string, minutes: number}} Profile */
/** @typedef {Routing & {coordinator: CoordinatorRouting, profiles: Profile[]}} TeamSettings */
/** @typedef {TeamSettings & {id: string, name: string, builtin?: boolean}} Team */
/** @typedef {{format: string, version: number, name: string, team: TeamSettings}} TeamExport */
/** @typedef {{action: string, presetId?: string, name?: string, confirm?: unknown, team?: unknown}} PresetRequest */
/** @typedef {{board: string, op: string} & Record<string, unknown>} EngineRequest */

// ORBIT 3.5 team presets. Every scenario runs on the isolated Linked fixture project through
// page-scoped controls and the fixture engine. No agent or provider is ever started.
const presetIds = [
 'default',
 'quick-fixes',
 'feature-development',
 'complex-engineering',
 'ui-design',
 'game-development',
 'debugging',
 'research-planning',
 'maximum-quality',
 'economy'
]
const builtinPresets = [
 'Default',
 'Quick fixes',
 'Feature development',
 'Complex engineering',
 'UI & design',
 'Game development',
 'Debugging',
 'Research & planning',
 'Maximum quality',
 'Economy'
]
const defaultProfiles = ['Coordinator', 'Developer', 'Architect', 'Frontend', 'Researcher', 'Reviewer', 'QA Engineer', 'Integrator', 'Performance Engineer']
const fableLevels = ['low', 'medium', 'high', 'xhigh', 'max']
const fableOptions = [
 ['low', 'Low', false],
 ['medium', 'Medium', false],
 ['high', 'High', false],
 ['xhigh', 'Extra high', false],
 ['max', 'Max', false]
]
const defaultDeveloper = 'Implement a focused change using the existing conventions. Verify it.'
const privateMarkers = ['LINKED_PRIVATE_PROMPT', 'src/linked-private', 'IMPORT_PRIVATE', 'Imported crew', 'Game development focus', 'presets']
/** @type {string[]} */
const presetActions = []
let customPrompt = ''
const library = () => page.locator('ul.tp-list[aria-label="Preset library"]')
const presetNames = () => library().locator(':scope > li .tp-name').allTextContents()
/** @param {string} name */
const presetGroup = name => library().locator('[role=group][aria-label="Actions for ' + name + '"]')
const working = () => page.locator('.tp-current')
const workingName = () => working().locator('.tp-name').innerText()
const badge = () => working().locator('.tp-badge').allTextContents()
const presetDialog = () => page.locator('dialog.tp-dialog[open]')
const chip = () => page.locator('.team-chip')
const chipState = () => chip().locator('.team-chip-state').allTextContents()
/** @param {string} selector */
const optionsOf = selector =>
 page.locator(selector + ' option').evaluateAll(/** @param {HTMLOptionElement[]} list */ list => list.map(o => [o.value, o.textContent, o.disabled]))
/** @param {Routing} value */
const routing = value => ({model: value.model, effort: value.effort})
/**
 * @template T
 * @param {() => Promise<T>} read
 * @param {T} expected
 * @param {string} [label]
 */
async function until(read, expected, label) {
 let value
 for (let i = 0; i < 100; i++) {
  value = await read()
  if (JSON.stringify(value) === JSON.stringify(expected)) return
  await page.waitForTimeout(100)
 }
 assert.deepEqual(value, expected, label)
}
/** @param {Locator} locator */
async function inViewport(locator) {
 return locator.evaluate(el => {
  const box = el.getBoundingClientRect()
  return box.width > 0 && box.height > 0 && box.left >= 0 && box.right <= innerWidth + 1
 })
}
// Direct same-origin engine requests from the page, for inputs the UI never sends.
/** @param {EngineRequest} body */
async function api(body) {
 return page.evaluate(async data => {
  const res = await fetch('/api', {method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify(data)})
  return {status: res.status, body: await res.json()}
 }, body)
}
// Worker roles listed in the Activity drawer's Agents tab, compared with the working team's roles.
// The map has no role shelf any more. In a project without executable tasks, a role's click, Enter
// and Space start a new task for that role, as the shelf did. `routes` checks role tooltips.
// The drawer is closed again afterwards so it never covers map controls in later steps.
/**
 * @param {string[]} expected
 * @param {Record<string, RegExp>} [routes]
 */
async function drawerRoles(expected, routes = {}) {
 assert.equal(await page.locator('.profile-strip,.profile-list').count(), 0, 'No role shelf on the map')
 const drawer = page.locator('.map-column>.activity-drawer')
 const bar = drawer.locator('.nx-activity-bar')
 if ((await bar.getAttribute('aria-expanded')) === 'false') await bar.click()
 await drawer.getByRole('tab', {name: 'Agents', exact: true}).click()
 const names = () => drawer.locator('.nx-activity-agent .nx-activity-drag b').allTextContents()
 await until(names, expected, 'Agents tab roles')
 assert.equal(await drawer.locator('.nx-activity-agent .nx-activity-drag[draggable=true]').count(), expected.length)
 assert.equal(await drawer.locator('.nx-activity-agent button.nx-activity-drag').count(), expected.length)
 assert.equal(await drawer.locator('.nx-activity-agent button:text-is("Assign")').count(), expected.length)
 /** @param {string} name */
 const role = name =>
  drawer
   .locator('.nx-activity-agent')
   .filter({has: page.locator('.nx-activity-drag b', {hasText: new RegExp('^' + name + '$')})})
   .locator('button.nx-activity-drag')
 for (const [name, pattern] of Object.entries(routes)) assert.match(present(await role(name).getAttribute('title'), 'Role title'), pattern, name + ' routing')
 const editor = page.locator('dialog#modal')
 /** @type {[number, string][]} */
 const activations = [
  [0, 'click'],
  [1, 'Enter'],
  [2, 'Space']
 ]
 for (const [index, how] of activations) {
  const name = expected[index],
   button = role(name)
  assert.equal(await button.getAttribute('aria-label'), 'New task for ' + name)
  if (how === 'click') await button.click()
  else {
   await button.focus()
   await button.press(how)
  }
  await editor.waitFor()
  assert.equal(await editor.locator('select[name=profile]').inputValue(), name, how + ' starts a task for ' + name)
  await editor.getByRole('button', {name: 'Cancel', exact: true}).click()
  await editor.waitFor({state: 'detached'})
 }
 await bar.click()
 assert.equal(await bar.getAttribute('aria-expanded'), 'false')
}
/**
 * @param {string} name
 * @param {string} tasks
 */
async function switchProject(name, tasks) {
 await page.selectOption('#project', name)
 await page.waitForFunction(n => {
  const select = document.querySelector('#project')
  return select instanceof HTMLSelectElement && select.value === n
 }, name)
 await status(tasks).waitFor()
}
// A browser may block the storage of a page that another site shows, as the stats site does with This PC.
// The engine then knows which project was open.
/**
 * @param {import('playwright-core').Browser} browser
 * @param {(route: import('playwright-core').Route) => unknown} guard
 */
async function keptChoiceChecks(browser, guard) {
 const context = await browser.newContext({viewport: {width: 1440, height: 940}, reducedMotion: 'reduce'})
 try {
  await context.addInitScript(() => {
   Object.defineProperty(window, 'localStorage', {
    get() {
     throw new DOMException('Storage is blocked', 'SecurityError')
    }
   })
  })
  await context.route(origin + '/api', guard)
  const tab = await context.newPage()
  tab.setDefaultTimeout(10000)
  tab.on('pageerror', e => failures.push(e.message))
  // The first project a load shows. Showing another one before it would be a visible jump.
  const first = async () => {
   const seen = await tab.waitForFunction(() => {
    const list = document.querySelector('#project')
    return list instanceof HTMLSelectElement && list.value
   })
   return seen.jsonValue()
  }
  await tab.goto(origin)
  await first()
  for (const name of ['Linked', 'Kugelbrause', 'Linked']) {
   await Promise.all([tab.waitForResponse(origin + '/api'), tab.selectOption('#project', name)])
   await tab.reload()
   assert.equal(await first(), name)
  }
  // The answer style counts for every project, so it stays when another one is opened.
  const technical = tab.getByRole('radio', {name: 'Technical', exact: true})
  await tab.locator('#tab-chat').click()
  assert.equal(await technical.isChecked(), false)
  await Promise.all([tab.waitForResponse(origin + '/api'), technical.check()])
  await tab.reload()
  await tab.selectOption('#project', 'Kugelbrause')
  await tab.locator('#tab-chat').click()
  assert.ok(await technical.isChecked())
 } finally {
  await context.close()
 }
 console.log('PASS the project and the answer style stay after a reload when the browser keeps nothing')
}
const crew = (extra = {}) => ({
 name: 'API crew',
 model: 'gpt-6.3-astra',
 effort: 'low',
 coordinator: {model: 'gpt-6.3-astra', effort: 'low', mixed: false},
 profiles: [
  {name: 'Coordinator', role: 'Coordinator', prompt: 'Plan.'},
  {name: 'Developer', role: 'Builder', prompt: 'Build.'},
  {name: 'Reviewer', role: 'Reviewer', prompt: 'Review.'}
 ],
 ...extra
})

async function teamChecks() {
 const dialog = presetDialog()
 await switchProject('Linked', '0 / 0 completed')
 // The mission map names the active preset of this project only.
 await chip().filter({hasText: 'Default'}).waitFor()
 assert.deepEqual(await chipState(), [])
 assert.match(present(await chip().getAttribute('title'), 'Team chip title'), /Active team for Linked/)
 assert(await inViewport(chip()))
 // The Activity drawer's Agents tab offers this project's worker roles and follows team switches below.
 await drawerRoles(defaultProfiles.slice(1), {Developer: /^Builder · .+ team default · New task for Developer · Drag onto a task to assign$/})
 await chip().click()
 await page.locator('#tab-agents[aria-selected="true"]').waitFor()
 await until(presetNames, builtinPresets, 'ten built-in presets')
 assert.equal(await library().locator(':scope > li').filter({hasText: 'Built-in'}).count(), 10)
 assert.equal(await library().locator('button[aria-label^="Rename "],button[aria-label^="Delete "]').count(), 0)
 assert.equal(await workingName(), 'Default')
 await until(badge, ['Saved'])
 // Default is the original configuration of this workspace.
 const defaults = await library().locator(':scope > li').first().locator('.tp-facts li').allTextContents()
 assert.deepEqual(defaults.slice(0, 3), ['Coordinator gpt-6.3-astra · Lite', 'Workers gpt-6.3-astra · Lite', 'Mixed off'])

 // Built-ins are immutable and invalid input is rejected without changing anything.
 /** @type {[PresetRequest, RegExp][]} */
 const rejected = [
  [{action: 'rename', presetId: 'default', name: 'Mine'}, /Built-in/],
  [{action: 'delete', presetId: 'default'}, /Built-in/],
  [{action: 'save', presetId: 'default', name: 'Default'}, /Built-in/],
  [{action: 'save', presetId: 'economy'}, /Built-in/],
  [{action: 'explode'}, /Unsupported team action/],
  [{action: 'apply', presetId: 'missing'}, /Unknown team preset/],
  [{action: 'apply', presetId: 'economy', confirm: 'yes'}, /Confirm with true or false/],
  [{action: 'import', team: 'x'}, /Choose a team to import/],
  [{action: 'import', team: crew({name: 'Bad\u0007name'})}, /control characters/],
  [{action: 'import', team: crew({model: 'gpt-unknown'})}, /Unsupported model or effort/],
  [{action: 'import', team: crew({coordinator: {model: 'claude-fable', effort: 'ultra', mixed: true}})}, /Unsupported model or effort for the coordinator/],
  [{action: 'import', team: crew({profiles: crew().profiles.filter(p => p.name !== 'Developer')})}, /Developer profile/],
  [
   {action: 'import', team: crew({profiles: crew().profiles.map(p => (p.name === 'Developer' ? {...p, enforce: true, scope: '../outside'} : p))})},
   /project-relative paths/
  ],
  [{action: 'import', team: crew({name: 'economy'})}, /already exists/]
 ]
 for (const [body, error] of rejected) {
  const result = await api({...body, op: 'preset', board: 'Linked'})
  assert.equal(result.status, 400, JSON.stringify(body))
  assert.match(result.body.error, error)
 }
 await until(presetNames, builtinPresets, 'rejected requests leave the library unchanged')
 assert.equal(await workingName(), 'Default')
 console.log('PASS ten built-ins, immutable Default, original configuration and rejected preset input')

 // Preview and consent. Cancelling changes nothing.
 /** @param {string} name */
 const preview = name => presetGroup(name).getByRole('button', {name: 'Preview & apply', exact: true}).click()
 const applyButton = dialog.getByRole('button', {name: 'Apply preset', exact: true})
 const acks = dialog.locator('.tp-acks input[type=checkbox]')
 await preview('Game development')
 await dialog.waitFor()
 assert.equal(await dialog.locator('.modal-bar h2').innerText(), 'Apply Game development')
 const summary = await dialog.innerText()
 assert.match(summary, /Replaces the working team for Linked only/)
 assert.match(summary, /Claude Fable · Max/)
 assert.match(summary, /Mixed routing/)
 assert.equal(await acks.count(), 1)
 assert.match(await dialog.locator('.tp-acks').innerText(), /Anthropic[\s\S]*Allow Claude for coordinator, Mixed routing, Reviewer in Linked/)
 assert(await applyButton.isDisabled())
 await dialog.getByRole('button', {name: 'Cancel', exact: true}).click()
 await dialog.waitFor({state: 'hidden'})
 assert.equal(await workingName(), 'Default')
 await preview('Game development')
 await acks.check()
 await act('preset', () => applyButton.click())
 await dialog.waitFor({state: 'hidden'})
 await until(workingName, 'Game development')
 await until(badge, ['Saved'])
 await presetGroup('Game development').getByRole('button', {name: 'Preview', exact: true}).waitFor()
 // Reviewer settings and Mixed routing follow the applied team.
 await page.locator('.role-line').filter({hasText: 'Reviewer'}).filter({hasText: 'Claude Opus · High · override'}).waitFor()
 await page.locator('.role-line').filter({hasText: 'QA Engineer'}).filter({hasText: 'team default or Mixed'}).waitFor()
 await page.locator('.role-line').filter({hasText: 'Claude Fable · Max · coordinator'}).waitFor()

 // Mission map label, Fable coordinator and its five effort choices.
 await view('map')
 await chip().filter({hasText: 'Game development'}).waitFor()
 await until(chipState, ['Mixed'])
 // Presets derive from Default, so the applied team keeps the same worker roles in the same order.
 // Role tooltips show the same routing as the agent settings above.
 await drawerRoles(defaultProfiles.slice(1), {
  Reviewer: /^Reviewer · Claude Opus · High override · New task for Reviewer · /,
  'QA Engineer': /^Reviewer · .+ team default or Mixed · New task for QA Engineer · /
 })
 await view('chat')
 await until(() => page.inputValue('#coordinator-model'), 'claude-fable')
 assert.equal(await page.inputValue('#coordinator-effort'), 'max')
 assert(await page.isChecked('#coordinator-mixed'))
 assert.equal(await page.locator('#coordinator-model option[value="claude-fable"]').innerText(), 'Claude Fable')
 assert.deepEqual(await optionsOf('#coordinator-effort'), fableOptions)
 await view('map')
 for (const [width, height] of [
  [360, 740],
  [1440, 940]
 ]) {
  await page.setViewportSize({width, height})
  await chip().filter({hasText: 'Game development'}).waitFor()
  assert(await inViewport(chip()), 'Team label at ' + width)
 }
 // Claude Fable as the worker default needs consent, then offers exactly five efforts.
 await confirmAction(/Anthropic[\s\S]*Claude Fable[\s\S]*Linked/, () => page.selectOption('#model', 'claude-fable'), false)
 assert.equal(await page.inputValue('#model'), 'gpt-6.3-astra')
 await act('settings', () => confirmAction(/Claude Fable/, () => page.selectOption('#model', 'claude-fable')))
 await until(() => page.inputValue('#model'), 'claude-fable')
 assert.deepEqual(await optionsOf('#effort'), fableOptions)
 await until(chipState, ['Modified', 'Mixed'])
 for (const effort of fableLevels) {
  await page.locator('#effort:enabled').waitFor()
  if ((await page.inputValue('#effort')) !== effort) await act('settings', () => page.selectOption('#effort', effort))
  await until(() => page.inputValue('#effort'), effort)
 }
 await page.locator('#model:enabled').waitFor()
 await act('settings', () => page.selectOption('#model', 'gpt-6.3-astra'))
 await page.locator('#effort:enabled').waitFor()
 await act('settings', () => page.selectOption('#effort', 'medium'))
 await until(chipState, ['Mixed'])
 console.log('PASS preview, consent, apply, Reviewer, Mixed, Fable efforts and the map label on desktop and mobile')

 // Project-specific profile customization marks only this team as modified.
 await view('agents')
 await page.locator('.role-line[aria-pressed="true"]').filter({hasText: 'Developer'}).waitFor()
 const prompt = page.locator('textarea[name=prompt]')
 const developerPrompt = await prompt.inputValue()
 assert.match(developerPrompt, /Game development focus/)
 customPrompt = developerPrompt + '\nLINKED_PRIVATE_PROMPT keep scope tidy.'
 await prompt.fill(customPrompt)
 await page.fill('[name=scope]', 'src/linked-private')
 await act('profile', () => click('Save to working team'))
 await until(badge, ['Modified'])
 await working().getByText('Built-in presets are protected. Save as a new preset to keep these changes.').waitFor()
 assert.equal(await working().getByRole('button', {name: 'Update Game development'}).count(), 0)
 await working().getByRole('button', {name: 'Review 2 changes', exact: true}).click()
 await dialog.waitFor()
 assert.equal(await dialog.locator('.modal-bar h2').innerText(), 'Changes since Game development')
 assert.match(await dialog.innerText(), /Instructions[\s\S]*File scope/)
 await dialog.locator('.tp-dialog-actions').getByRole('button', {name: 'Close', exact: true}).click()
 await dialog.waitFor({state: 'hidden'})

 // Unsaved drafts never follow a project switch, and other projects keep their own teams.
 await prompt.fill('UNSAVED_DRAFT')
 await switchProject('Kugelbrause', '0 / 2 completed')
 await chip().filter({hasText: 'Default'}).waitFor()
 await until(chipState, ['Modified', 'Mixed'])
 await view('agents')
 assert.equal(await workingName(), 'Default')
 await until(badge, ['Modified'])
 await until(() => page.locator('textarea[name=prompt]').inputValue(), defaultDeveloper)
 await switchProject('Linked', '0 / 0 completed')
 await view('agents')
 await until(() => page.locator('textarea[name=prompt]').inputValue(), customPrompt)
 console.log('PASS project-specific customization, modified indicators, stale-form prevention and board isolation')

 // Save as, duplicate, rename, update and delete custom presets.
 await working().getByRole('button', {name: 'Save as new preset', exact: true}).click()
 await dialog.waitFor()
 const presetName = dialog.getByLabel('Preset name')
 assert.equal(await presetName.inputValue(), 'Game development variant')
 await presetName.fill('Economy')
 await dialog.getByText('A preset with this name already exists.').waitFor()
 assert(await dialog.getByRole('button', {name: 'Save preset', exact: true}).isDisabled())
 await presetName.fill('Linked team')
 await act('preset', () => dialog.getByRole('button', {name: 'Save preset', exact: true}).click())
 await dialog.waitFor({state: 'hidden'})
 await until(presetNames, [...builtinPresets, 'Linked team'])
 await until(workingName, 'Linked team')
 await until(badge, ['Saved'])
 await library().locator('[aria-label="Duplicate Linked team"]').click()
 await dialog.waitFor()
 assert.equal(await presetName.inputValue(), 'Linked team copy')
 assert.match(await dialog.innerText(), /Duplicate of Linked team/)
 await act('preset', () => dialog.getByRole('button', {name: 'Add to library', exact: true}).click())
 await dialog.waitFor({state: 'hidden'})
 await until(presetNames, [...builtinPresets, 'Linked team', 'Linked team copy'])
 assert.equal(await workingName(), 'Linked team')
 await library().locator('[aria-label="Rename Linked team copy"]').click()
 await dialog.waitFor()
 await presetName.fill('Shared team')
 await act('preset', () => dialog.getByRole('button', {name: 'Rename', exact: true}).click())
 await dialog.waitFor({state: 'hidden'})
 await until(presetNames, [...builtinPresets, 'Linked team', 'Shared team'])
 await page.fill('[name=minutes]', '30')
 await act('profile', () => click('Save to working team'))
 await until(badge, ['Modified'])
 await working().getByRole('button', {name: 'Update Linked team', exact: true}).click()
 await dialog.waitFor()
 const updateButton = dialog.getByRole('button', {name: 'Update preset', exact: true})
 assert(await updateButton.isDisabled())
 await acks.check()
 await act('preset', () => updateButton.click())
 await dialog.waitFor({state: 'hidden'})
 await until(badge, ['Saved'])
 await library().locator('[aria-label="Delete Shared team"]').click()
 await dialog.waitFor()
 await act('preset', () => dialog.getByRole('button', {name: 'Delete preset', exact: true}).click())
 await dialog.waitFor({state: 'hidden'})
 await until(presetNames, [...builtinPresets, 'Linked team'])
 console.log('PASS saving as, duplicating, renaming, updating and deleting custom presets')

 // Exports carry only team settings. Imports drop unknown fields and invalid files change nothing.
 const [download] = await Promise.all([page.waitForEvent('download'), library().locator('[aria-label="Export Linked team"]').click()])
 assert.equal(download.suggestedFilename(), 'linked-team.orbit-team.json')
 /** @type {TeamExport} */
 const exported = JSON.parse(fs.readFileSync(await download.path(), 'utf8'))
 assert.equal(exported.format, 'orbit-team-preset')
 assert.equal(exported.version, 1)
 assert.equal(exported.name, 'Linked team')
 assert.deepEqual(Object.keys(exported.team).sort(), ['coordinator', 'effort', 'model', 'profiles'])
 assert.deepEqual(exported.team.coordinator, {model: 'claude-fable', effort: 'max', mixed: true})
 for (const p of exported.team.profiles) assert.deepEqual(Object.keys(p).sort(), ['effort', 'enforce', 'minutes', 'model', 'name', 'prompt', 'role', 'scope'])
 assert.equal(
  present(
   exported.team.profiles.find(p => p.name === 'Developer'),
   'Exported Developer'
  ).minutes,
  30
 )
 assert.doesNotMatch(JSON.stringify(exported), /orbit-ui-test-|"id"|builtin/)
 const imported = {
  ...exported,
  name: 'Imported crew',
  team: {
   ...exported.team,
   id: 'default',
   builtin: true,
   apiKey: 'IMPORT_PRIVATE_TOKEN',
   root: 'C:\\IMPORT_PRIVATE',
   profiles: exported.team.profiles.map(p => ({...p, token: 'IMPORT_PRIVATE_TOKEN'}))
  }
 }
 /** @param {Partial<TeamSettings>} change */
 const variant = change => JSON.stringify({...imported, team: {...imported.team, ...change}})
 await page.locator('.team-presets summary').filter({hasText: 'Paste JSON instead'}).click()
 const paste = page.getByLabel('Preset JSON')
 const sentBefore = presetActions.length
 /** @type {[string, RegExp][]} */
 const invalidImports = [
  ['{not json', /The file is not valid JSON/],
  [JSON.stringify({...imported, format: 'other'}), /Unsupported file format/],
  [variant({profiles: imported.team.profiles.filter(p => p.name !== 'Developer')}), /exactly one profile named .Developer/],
  [variant({model: 'gpt-unknown'}), /unavailable on this PC/],
  [variant({coordinator: {model: 'claude-fable', effort: 'ultra', mixed: true}}), /not supported by Claude Fable/],
  [
   variant({profiles: imported.team.profiles.map(p => (p.name === 'Developer' ? {...p, prompt: 'Use api_key = abcd1234efgh5678 here'} : p))}),
   /appears to contain a credential/
  ]
 ]
 for (const [source, message] of invalidImports) {
  await paste.fill(source)
  await page.getByRole('button', {name: 'Check import', exact: true}).click()
  await page.locator('.tp-error').filter({hasText: message}).waitFor()
  assert.equal(await dialog.count(), 0)
 }
 assert.equal(presetActions.length, sentBefore, 'invalid imports are never sent')
 await until(presetNames, [...builtinPresets, 'Linked team'])
 await paste.fill(JSON.stringify(imported))
 await page.getByRole('button', {name: 'Check import', exact: true}).click()
 await dialog.waitFor()
 assert.equal(await presetName.inputValue(), 'Imported crew')
 assert.match(await dialog.innerText(), /Credentials, identifiers, provider settings and other data are discarded/)
 const sent = page.waitForRequest(r => r.url() === origin + '/api' && r.method() === 'POST' && r.postDataJSON()?.action === 'import')
 await act('preset', () => dialog.getByRole('button', {name: 'Add to library', exact: true}).click())
 assert.doesNotMatch(present((await sent).postData(), 'Import request body'), /IMPORT_PRIVATE|builtin|"id"/)
 await dialog.waitFor({state: 'hidden'})
 await until(presetNames, [...builtinPresets, 'Linked team', 'Imported crew'])
 assert.equal(await workingName(), 'Linked team')
 console.log('PASS sanitized export, sanitized import and invalid import handling')

 // Resetting restores Default and refreshes open forms. Applying a custom preset asks for consent again.
 await working().getByRole('button', {name: 'Reset to Default', exact: true}).click()
 await dialog.waitFor()
 assert.equal(await dialog.locator('.tp-acks').count(), 0)
 await act('preset', () => dialog.getByRole('button', {name: 'Reset team', exact: true}).click())
 await dialog.waitFor({state: 'hidden'})
 await until(workingName, 'Default')
 await until(badge, ['Saved'])
 await until(() => page.locator('textarea[name=prompt]').inputValue(), defaultDeveloper)
 await preview('Linked team')
 await dialog.waitFor()
 assert(await applyButton.isDisabled())
 await acks.check()
 await act('preset', () => applyButton.click())
 await dialog.waitFor({state: 'hidden'})
 await until(workingName, 'Linked team')
 await until(badge, ['Saved'])
 await until(() => page.locator('textarea[name=prompt]').inputValue(), customPrompt)

 // Reload keeps the project team, its label and the other project's team.
 await page.reload()
 await page.waitForFunction(() => {
  const select = document.querySelector('#project')
  return select instanceof HTMLSelectElement && select.value === 'Linked'
 })
 await chip().filter({hasText: 'Linked team'}).waitFor()
 await until(chipState, ['Mixed'])
 await switchProject('Kugelbrause', '0 / 2 completed')
 await chip().filter({hasText: 'Default'}).waitFor()
 await until(chipState, ['Modified', 'Mixed'])
 console.log('PASS resetting, reapplying with consent and team persistence after reload')
}

async function teamPersistenceChecks() {
 await switchProject('Linked', '0 / 0 completed')
 await chip().filter({hasText: 'Linked team'}).waitFor()
 await until(chipState, ['Mixed'])
 await view('agents')
 await until(presetNames, [...builtinPresets, 'Linked team', 'Imported crew'])
 assert.equal(await workingName(), 'Linked team')
 await until(badge, ['Saved'])
 await until(() => page.locator('textarea[name=prompt]').inputValue(), customPrompt)
 assert.equal(await page.inputValue('[name=minutes]'), '30')
 await switchProject('Kugelbrause', '0 / 2 completed')
 console.log('PASS team presets and project teams persist after an engine restart')
}

// Engine records as the engine checks and the saved workspace read them, built on the shared
// workspace records. The controller's record() and occupy() set each run's routing, team, time,
// status and live fields. The checks read a run's result only after it ends.
/** @typedef {import('./engine/workspace/graph.ts').Board} GraphBoard */
/** @typedef {import('./engine/workspace/graph.ts').Task} GraphTask */
/** @typedef {import('./engine/workspace/graph.ts').Run} GraphRun */
/** @typedef {GraphTask & {retryAt?: number, model?: string, effort?: string}} Task */
/** @typedef {GraphRun & Routing & {live: boolean, status: string, result: string, time: number, teamId: string}} Run */
/**
 * @typedef {object} Board
 * @property {string} name
 * @property {string} root
 * @property {Team} team
 * @property {Task[]} tasks
 * @property {Run[]} runs
 * @property {string[]} auto
 * @property {GraphBoard['chat']} chat
 * @property {GraphBoard['events']} events
 * @property {Record<string, TeamSettings>} snapshots
 * @property {{name: string, root: string}} [ownerProject]
 */
/**
 * A GitHub import as engine/workspace/projects.ts saves it.
 * @typedef {object} ImportJob
 * @property {string} id
 * @property {string} source
 * @property {string} name
 * @property {'cloning' | 'failed' | 'ready'} status
 * @property {string} error
 */
/**
 * @typedef {object} Workspace
 * @property {string} model
 * @property {string} effort
 * @property {CoordinatorRouting} coordinator
 * @property {(Board & import('./integrations/remote/remote-bridge.mjs').SavedBoard)[]} boards
 * @property {Team[]} presets
 * @property {{id: string, name: string, status: string, error: string}[]} imports
 */
/** @typedef {{name: string, levels: string[]}} ModelChoice */
/**
 * The store members the controller reads, as control.ts declares them in ControlStore.
 * @typedef {object} EngineStore
 * @property {Workspace} db
 * @property {ModelChoice[]} choices
 * @property {() => void} flush
 * @property {(board: Board, title: string, msg: string, run: Run | undefined, type: string, task?: string) => void} log
 */
/**
 * The engine side of the Remote bridge. The bridge forwards checked requests and awaits each reply.
 * @typedef {{handle: (request: Record<string, unknown>, remote?: boolean) => Promise<unknown>}} BridgeEngine
 */
/** @typedef {import('./engine/providers/runtime.ts').AgentRun} AgentRun */
/** @typedef {import('./engine/providers/runtime.ts').RuntimeOptions} RuntimeOptions */
/** @typedef {import('./engine/providers/runtime.ts').RuntimeResult} RuntimeResult */
/**
 * A mocked Codex run that the checks complete or fail by hand.
 * @typedef {AgentRun & {options: RuntimeOptions, emit: RuntimeOptions['onEvent'], complete: (text?: string) => void, fail: (reason: string) => void}} Job
 */
/** @typedef {import('node:child_process').ChildProcessWithoutNullStreams} ChildProcessWithoutNullStreams */
/**
 * @typedef {object} CliInit
 * @property {'system'} type
 * @property {'init'} subtype
 * @property {string} model
 * @property {string} permissionMode
 * @property {string[]} tools
 * @property {string[]} skills
 * @property {string[]} slash_commands
 * @property {string[]} mcp_servers
 * @property {{name: string, source: string}[]} plugins
 */
/**
 * @typedef {object} CliResult
 * @property {'result'} type
 * @property {'success'} subtype
 * @property {boolean} is_error
 * @property {string} result
 * @property {string} session_id
 * @property {{input_tokens: number, output_tokens: number}} usage
 */
/** @typedef {typeof import('./engine/coordinator/control.ts')} ControlModule */
/** @typedef {typeof import('./engine/coordinator/core.ts')} CoreModule */
/** @typedef {typeof import('./engine/coordinator/team-presets.ts')} PresetModule */
/** @typedef {typeof import('./engine/providers/claude.ts')} ClaudeModule */

// Engine scenarios with mocked providers on in-memory fixtures. The sources are loaded from the
// temporary copy, so a missing source in the copy list fails here too.
async function engineChecks() {
 /** @param {string} file */
 const load = file => import(pathToFileURL(path.join(app, file)).href)
 /** @type {[ControlModule, CoreModule, PresetModule, ClaudeModule]} */
 const [{controller}, core, presetModule, {claudeModels, runClaude}] = await Promise.all([
  load('engine/coordinator/control.ts'),
  load('engine/coordinator/core.ts'),
  load('engine/coordinator/team-presets.ts'),
  load('engine/providers/claude.ts')
 ])
 const {migrate, migrateTeams} = core
 // team-presets.ts declares teamFor with any. This is the team the checks read from it.
 /** @type {(workspace: Workspace, board: Board) => Team} */
 const teamFor = presetModule.teamFor
 assert.deepEqual(claudeModels().find(m => m.name === 'claude-fable')?.levels, fableLevels)

 // Original configuration migration. Default captures the legacy setup once and every board owns a copy.
 const legacy = {
  model: 'gpt-6.3-astra',
  effort: 'medium',
  coordinator: {model: 'claude-sonnet', effort: 'high', mixed: true},
  profiles: core.profiles().map(p => (p.name === 'Reviewer' ? {...p, model: 'claude-opus', effort: 'high'} : p)),
  boards: [
   {name: 'Engine main', root: engineMain},
   {name: 'Engine other', root: engineOther}
  ]
 }
 /** @type {Workspace} */
 const db = migrateTeams(migrate(structuredClone(legacy), app))
 const [main, other] = db.boards
 const base = db.presets[0]
 assert.deepEqual(
  db.presets.map(p => p.id),
  presetIds
 )
 assert(db.presets.every(p => p.builtin === true && Object.isFrozen(p)))
 assert.deepEqual([base.name, base.model, base.effort], ['Default', 'gpt-6.3-astra', 'medium'])
 assert.deepEqual(base.coordinator, {model: 'claude-sonnet', effort: 'high', mixed: true})
 assert.deepEqual(
  routing(
   present(
    base.profiles.find(p => p.name === 'Reviewer'),
    'Default Reviewer'
   )
  ),
  {model: 'claude-opus', effort: 'high'}
 )
 assert.deepEqual(
  base.profiles.map(p => p.name),
  defaultProfiles
 )
 for (const b of [main, other]) {
  assert.deepEqual(b.team, base)
  assert.notEqual(b.team, base)
 }
 assert.notEqual(main.team.profiles, other.team.profiles)
 /** @type {Workspace} */
 const later = JSON.parse(JSON.stringify(db))
 Object.assign(later, {model: 'claude-opus', effort: 'max'})
 /** @type {Workspace} */
 const reloaded = migrateTeams(migrate(later, app))
 assert.deepEqual(reloaded.presets, db.presets, 'Default is never regenerated from later global settings')
 assert.deepEqual(
  reloaded.boards.map(b => b.team),
  db.boards.map(b => b.team)
 )

 // Mocked Codex runs and a mocked native Claude Code CLI that reports Fable as unavailable.
 /** @type {Job[]} */
 const jobs = []
 /** @type {string[][]} */
 const cli = []
 /** @param {RuntimeOptions} options */
 function codex(options) {
  /** @type {PromiseWithResolvers<RuntimeResult>} */
  const task = Promise.withResolvers()
  /** @type {Job} */
  const job = {
   options,
   result: task.promise,
   emit: options.onEvent,
   complete(text = 'Report ready') {
    task.resolve({text, tokens: 0, backend: 'cli'})
   },
   fail(reason) {
    task.reject(Error(reason))
   },
   stop() {
    task.reject(Error('Stopped'))
   },
   async steer() {},
   async approve() {}
  }
  jobs.push(job)
  return job
 }
 const help =
  '--restricted --safe-mode --strict-mcp-config --disable-slash-commands --no-session-persistence --permission-prompts --permission-mode --tools --effort'
 const plugins = ['cc-plugin-agents-md', 'cc-plugin-telemetry', 'cc-plugin-privacy', 'cc-plugin-plugin-authoring', 'cc-plugin-verbs'].map(name => ({
  name,
  source: name + '@builtin'
 }))
 /**
  * The mocked CLI launcher. Its child process object has piped streams and is never spawned.
  * @param {string} _cwd
  * @param {string[]} args
  * @returns {ChildProcessWithoutNullStreams}
  */
 function claudeCli(_cwd, args) {
  cli.push(args)
  const stdin = new PassThrough(),
   stdout = new PassThrough(),
   stderr = new PassThrough()
  /** @type {ChildProcessWithoutNullStreams['stdio']} */
  const stdio = [stdin, stdout, stderr, undefined, undefined]
  let closed = false
  const child = Object.assign(new ChildProcess(), {
   stdin,
   stdout,
   stderr,
   stdio,
   kill() {
    end(1)
   }
  })
  function end(code = 0) {
   if (closed) return
   closed = true
   stdout.end()
   stderr.end('private-detail')
   child.emit('close', code)
  }
  /** @param {CliInit | CliResult} packet */
  const write = packet => stdout.write(JSON.stringify(packet) + '\n')
  if (args[0] === '--help')
   queueMicrotask(() => {
    stdout.write(help + '\n')
    end()
   })
  else
   setImmediate(() => {
    write({
     type: 'system',
     subtype: 'init',
     model: 'claude-fable-5-2',
     permissionMode: 'dontAsk',
     tools: ['Read', 'Glob', 'Grep'],
     skills: [],
     slash_commands: [],
     mcp_servers: [],
     plugins
    })
    write({
     type: 'result',
     subtype: 'success',
     is_error: true,
     result: 'not_found_error: private-model',
     session_id: 'private-session',
     usage: {input_tokens: 1, output_tokens: 1}
    })
   })
  return child
 }
 const choices = [{name: 'gpt-6.3-astra', levels: ['low', 'medium', 'high', 'xhigh', 'max', 'ultra']}, ...claudeModels()]
 /** @type {EngineStore} */
 const store = {
  db,
  choices,
  flush() {},
  log(b, title, msg, r, type) {
   b.events.unshift({title, msg: String(msg), type, run: r?.id, time: Date.now()})
  }
 }
 /** @param {RuntimeOptions} options */
 const launch = options => (options.model.startsWith('claude-') ? runClaude(options, claudeCli) : codex(options))
 const c = controller(store, launch)
 /**
  * @param {string} op
  * @param {Record<string, unknown>} [fields]
  * @returns {Promise<Record<string, unknown>>}
  */
 const send = (op, fields = {}) => c.handle({board: main.name, op, ...fields})
 /** @param {string} title */
 const add = async title => (await send('add', {title, profile: 'Researcher'})).id
 /** @param {string} name */
 const member = name =>
  present(
   teamFor(db, main).profiles.find(p => p.name === name),
   name + ' profile'
  )
 /**
  * @param {() => boolean} test
  * @param {string} label
  */
 const settle = async (test, label) => {
  for (let i = 0; i < 400 && !test(); i++) await new Promise(resolve => setTimeout(resolve, 5))
  assert(test(), label)
 }
 const remoteStore = {db, choices, resources: () => ({history: []})}
 /** @type {BridgeEngine} */
 const remoteEngine = {
  handle(d, remote) {
   failures.push('Remote request reached the engine: ' + d.op)
   return c.handle(d, remote)
  }
 }
 main.ownerProject = {name: main.name, root: main.root}
 try {
  await send('profile', {
   name: 'Researcher',
   role: 'Researcher',
   prompt: 'ENGINE_PRIVATE original focus',
   scope: 'docs/engine-private',
   minutes: 5,
   model: '',
   effort: ''
  })
  const first = await add('Inspect retained configuration')
  await send('deploy', {id: first, profile: 'Researcher'})
  assert.equal(jobs.length, 1)
  assert.deepEqual(routing(jobs[0].options), {model: 'gpt-6.3-astra', effort: 'medium'})
  assert.match(jobs[0].options.prompt, /ENGINE_PRIVATE original focus/)
  const run = present(
   main.runs.find(r => r.task === first),
   'First run'
  )

  // Management stays on This PC. Remote requests are rejected before reaching the engine.
  await assert.rejects(c.handle({board: main.name, op: 'preset', action: 'reset'}, true), /This PC/)
  for (const action of ['apply', 'reset', 'save', 'rename', 'delete', 'import']) {
   assert.deepEqual(
    await remoteRequest(remoteStore, remoteEngine, {op: 'preset', board: main.name, action, presetId: 'economy', name: 'Remote', team: crew()}),
    {error: 'invalid'}
   )
  }
  assert.equal(
   present(
    teamFor(db, main).profiles.find(p => p.name === 'Researcher'),
    'Researcher profile'
   ).prompt,
   'ENGINE_PRIVATE original focus'
  )

  // Switching teams while the job runs keeps the job's configuration.
  await send('preset', {action: 'apply', presetId: 'maximum-quality'})
  const applied = teamFor(db, main)
  assert.equal(applied.name, 'Maximum quality')
  assert.deepEqual(applied.coordinator, {model: 'claude-fable', effort: 'max', mixed: true})
  assert.deepEqual(routing(applied), {model: 'gpt-6.3-astra', effort: 'max'})
  assert.deepEqual(routing(member('Reviewer')), {model: 'claude-fable', effort: 'max'})
  assert.deepEqual(routing(member('QA Engineer')), {model: '', effort: ''})
  assert.equal(run.live, true)
  assert.deepEqual(routing(run), {model: 'gpt-6.3-astra', effort: 'medium'})
  assert.equal(
   present(
    main.snapshots[run.teamId].profiles.find(p => p.name === 'Researcher'),
    'Retained profile'
   ).prompt,
   'ENGINE_PRIVATE original focus'
  )
  assert.deepEqual(other.team, db.presets[0])
  jobs[0].emit({type: 'thread', text: 'engine-session'})
  jobs[0].fail('temporary connection failure')
  const firstTask = present(
   main.tasks.find(t => t.id === first),
   'First task'
  )
  await settle(() => firstTask.status === 'Retrying', 'transient failure schedules a retry')
  firstTask.retryAt = Date.now() - 1
  c.monitor()
  assert.equal(jobs.length, 2)
  assert.deepEqual(routing(jobs[1].options), {model: 'gpt-6.3-astra', effort: 'medium'})
  assert.equal(jobs[1].options.threadId, 'engine-session')
  assert.match(jobs[1].options.prompt, /ENGINE_PRIVATE original focus/)
  assert.doesNotMatch(jobs[1].options.prompt, /Maximum quality focus/)
  // The original 5 minute Researcher limit applies. The applied team would allow the 45 minute project default.
  assert.equal(member('Researcher').minutes, 0)
  run.time -= 60_000 * 6
  c.monitor()
  await settle(() => !run.live, 'the retained runtime limit stops the retry')
  assert.equal(run.status, 'Stopped')
  assert.match(run.result, /Runtime limit/)
  const second = await add('Inspect with the applied team')
  await send('deploy', {id: second, profile: 'Researcher'})
  assert.deepEqual(routing(jobs[2].options), {model: 'gpt-6.3-astra', effort: 'max'})
  assert.match(jobs[2].options.prompt, /Maximum quality focus/)
  assert.doesNotMatch(jobs[2].options.prompt, /ENGINE_PRIVATE/)
  jobs[2].complete('Fresh evidence')
  await settle(() => !main.runs.some(r => r.live), 'new work finishes')
  console.log('PASS running jobs, retries and runtime limits keep their configuration after a team switch')

  // Reviewer settings accept every Fable effort and reject unadvertised ones.
  for (const effort of fableLevels) {
   await send('workerModel', {profile: 'Reviewer', model: 'claude-fable', effort})
   assert.deepEqual(routing(member('Reviewer')), {model: 'claude-fable', effort})
  }
  await assert.rejects(send('workerModel', {profile: 'Reviewer', model: 'claude-fable', effort: 'ultra'}), /Unsupported/)
  await assert.rejects(send('coordinator', {model: 'claude-fable', effort: 'ultra', mixed: true}), /Unsupported/)
  assert.deepEqual(routing(member('Reviewer')), {model: 'claude-fable', effort: 'max'})

  // Mixed routing offers Fable with its five efforts and rejects invalid plans atomically.
  await send('coordinator', {model: 'gpt-6.3-astra', effort: 'high', mixed: true})
  await send('chat', {text: 'Plan Fable research'})
  const planner = present(jobs.at(-1), 'Planner job')
  assert.equal(planner.options.coordinator, true)
  assert.deepEqual(routing(planner.options), {model: 'gpt-6.3-astra', effort: 'high'})
  assert.match(planner.options.prompt, /Mixed routing is enabled/)
  assert.match(planner.options.prompt, /"claude-fable","levels":\["low","medium","high","xhigh","max"\]/)
  planner.complete(
   JSON.stringify({reply: 'Ready', steps: fableLevels.map(effort => ({title: 'Fable ' + effort, profile: 'Researcher', model: 'claude-fable', effort}))})
  )
  await settle(() => main.tasks.filter(t => t.model === 'claude-fable').length === 5, 'Mixed plan routes five Fable steps')
  for (const effort of fableLevels)
   assert.equal(
    present(
     main.tasks.find(t => t.title === 'Fable ' + effort),
     'Fable ' + effort
    ).effort,
    effort
   )
  await settle(() => !main.runs.some(r => r.live), 'planner finishes')
  const count = main.tasks.length
  await send('chat', {text: 'Plan an unsupported Fable effort'})
  present(jobs.at(-1), 'Second planner job').complete(
   JSON.stringify({
    reply: 'Ready',
    steps: [
     {title: 'Fable valid', profile: 'Researcher', model: 'claude-fable', effort: 'high'},
     {title: 'Fable ultra', profile: 'Researcher', model: 'claude-fable', effort: 'ultra'}
    ]
   })
  )
  await settle(() => !main.runs.some(r => r.live), 'invalid plan finishes')
  assert.equal(main.runs[0].status, 'Failed')
  assert.match(main.runs[0].result, /Unsupported model or effort/)
  assert.equal(main.tasks.length, count)

  // An unavailable model fails explicitly without falling back to another model.
  const target = present(
   main.tasks.find(t => t.title === 'Fable xhigh'),
   'Fable xhigh task'
  )
  const launched = jobs.length
  await send('deploy', {id: target.id, profile: 'Researcher'})
  const attempt = main.runs[0]
  assert.deepEqual(routing(attempt), {model: 'claude-fable', effort: 'xhigh'})
  await settle(() => !attempt.live, 'unavailable model run ends')
  assert.equal(attempt.status, 'Failed')
  assert.match(attempt.result, /Claude Fable is unavailable/)
  assert.match(attempt.result, /never falls back to another model/)
  assert.doesNotMatch(attempt.result, /private-/)
  assert.equal(target.status, 'Failed')
  assert.equal(cli.length, 2)
  assert.deepEqual(cli[0], ['--help'])
  assert.equal(cli[1][cli[1].indexOf('--model') + 1], 'fable')
  assert.equal(cli[1][cli[1].indexOf('--effort') + 1], 'xhigh')
  assert.equal(jobs.length, launched, 'no other model was launched')
  assert.equal(main.runs.filter(r => r.task === target.id).length, 1)
  console.log('PASS Reviewer settings, Mixed routing, Claude Fable efforts and unavailable-model errors without fallback')

  // Remote payloads carry only the label and routing, never prompts, scopes or the library.
  const {dashboard} = await remoteRequest(remoteStore, remoteEngine, {op: 'dashboard', board: main.name})
  const {state} = await remoteRequest(remoteStore, remoteEngine, {op: 'state', board: main.name})
  assert(dashboard && state, 'Remote dashboard and state')
  assert.equal(dashboard.team, 'Maximum quality')
  assert.equal(state.team, 'Maximum quality')
  assert.equal('presets' in dashboard, false)
  for (const p of dashboard.profiles) assert.deepEqual(Object.keys(p).sort(), ['effort', 'model', 'name', 'role'])
  for (const text of [JSON.stringify(dashboard), JSON.stringify(state)]) {
   for (const secret of ['ENGINE_PRIVATE', 'engine-private', 'Maximum quality focus', 'private-']) assert(!text.includes(secret), secret)
  }
  // Persistence after reload keeps the project team and the snapshot of retained runs.
  /** @type {Workspace} */
  const restored = migrateTeams(migrate(JSON.parse(JSON.stringify(db)), app))
  assert.deepEqual(restored.presets, JSON.parse(JSON.stringify(db.presets)))
  assert.deepEqual(restored.boards[0].team, JSON.parse(JSON.stringify(teamFor(db, main))))
  assert.equal(
   present(
    restored.boards[0].snapshots[run.teamId].profiles.find(p => p.name === 'Researcher'),
    'Restored profile'
   ).prompt,
   'ENGINE_PRIVATE original focus'
  )
  assert.deepEqual(restored.boards[1].team, JSON.parse(JSON.stringify(db.presets[0])))
  assert.equal(other.runs.length, 0)
  console.log('PASS protected remote payloads, rejected remote management and engine persistence')
 } finally {
  c.shutdown()
 }
}

// Jobs stay switched off or manual here, so none can start an agent.
async function scheduleChecks() {
 await view('scheduled')
 const job = page.locator('.sj-job')
 const form = page.locator('.sj-form')
 const next = job.locator('.sj-next')
 const power = page.getByRole('switch', {name: 'Morning check', exact: true})
 /** @param {string} label */
 const field = label => form.getByLabel(label, {exact: true})
 /** @param {string} name */
 const pick = name => form.getByRole('combobox', {name, exact: true})
 await page.getByText('No scheduled jobs yet').waitFor()
 await click('New job')
 await field('Name').fill('Morning check')
 await field('Text for the coordinator').fill('Look for failing tests and propose fixes.')
 assert.equal(await pick('When').inputValue(), 'daily')
 assert(await field('Propose the tasks and wait for me').isChecked())
 await field('Time').fill('09:00')
 await act('job', () => click('Save job'))
 await form.waitFor({state: 'detached'})
 await job.getByText('Every day at 09:00', {exact: true}).waitFor()
 assert.match(await next.innerText(), /09:00$/)
 assert.equal(await power.getAttribute('aria-checked'), 'true')
 await act('job', () => power.click())
 await next.filter({hasText: 'Switched off'}).waitFor()
 assert.equal(await power.getAttribute('aria-checked'), 'false')
 // An edit shows the saved values. Leaving it changes nothing.
 await click('Edit')
 assert.equal(await field('Name').inputValue(), 'Morning check')
 assert.equal(await field('Time').inputValue(), '09:00')
 await field('Name').fill('Discarded')
 await click('Cancel')
 await job.getByText('Morning check', {exact: true}).waitFor()
 await click('Edit')
 await pick('When').selectOption('weekly')
 await pick('Day').selectOption('Friday')
 await field('Time').fill('18:30')
 await field('Start the tasks automatically').check()
 await act('job', () => click('Save job'))
 await job.getByText('Every Friday at 18:30', {exact: true}).waitFor()
 await next.filter({hasText: 'Switched off'}).waitFor()
 // A one-time job in the past is refused by its own field.
 await click('New job')
 await field('Name').fill('Once')
 await field('Text for the coordinator').fill('Summarize the week.')
 await pick('When').selectOption('once')
 await field('Date and time').fill('2020-01-01T09:00')
 await click('Save job')
 assert(await field('Date and time').evaluate(el => el.matches(':invalid')))
 await pick('When').selectOption('manual')
 await act('job', () => click('Save job'))
 const once = job.filter({hasText: 'Only when you press Run now'})
 await once.waitFor()
 assert.equal(await once.getByRole('switch').count(), 0)
 await page.setViewportSize({width: 360, height: 800})
 for (const open of [false, true]) {
  if (open) await job.first().getByRole('button', {name: 'Edit', exact: true}).click()
  assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'Scheduled fits 360 px')
  assert.deepEqual(
   await page
    .locator('.scheduled')
    .evaluate(root => [...root.querySelectorAll('*')].filter(el => el.getBoundingClientRect().right > innerWidth).map(el => el.className)),
   []
  )
 }
 await click('Cancel')
 await page.setViewportSize({width: 1440, height: 940})
 // Its first own time switches a job on, although nobody could see that it was off.
 await job.first().getByRole('button', {name: 'Edit', exact: true}).click()
 await pick('When').selectOption('manual')
 await act('job', () => click('Save job'))
 await job.first().getByRole('button', {name: 'Edit', exact: true}).click()
 await pick('When').selectOption('hourly')
 await field('Minutes past the hour').fill('15')
 await act('job', () => click('Save job'))
 await job.getByText('Every hour at :15', {exact: true}).waitFor()
 assert.match(await next.innerText(), /:15$/)
 await act('job', () => power.click())
 await confirmAction(/Remove the job “Once”/, () => once.getByRole('button', {name: 'Remove', exact: true}).click(), false)
 await act('job', () => confirmAction(/Remove the job “Once”/, () => once.getByRole('button', {name: 'Remove', exact: true}).click()))
 await once.waitFor({state: 'detached'})
 console.log('PASS scheduled jobs: create, switch, edit, refuse a past time, remove and phone width')
}

// Several models for one step: the form offers them and says what they cost, and the cost is said again before the start.
async function contestChecks() {
 const several = page.getByRole('checkbox', {name: 'Try with several models', exact: true})
 /** @param {string} name */
 const pick = name => page.locator('#editor').getByRole('combobox', {name, exact: true})
 /** @param {number} count */
 const usage = count => page.locator('dialog[open]').getByText('Uses about ' + count + ' times the usage of one attempt.')
 const wish = task('Compare models').getByText('Tries 2 models', {exact: true})
 const mixed = () => page.click('#coordinator-mixed')
 await view('chat')
 await act('coordinator', mixed)
 await view('map')
 await page.click('[data-op=new]')
 // Only a worker that changes files can be compared.
 await pick('Agent profile').selectOption('Reviewer')
 await several.waitFor({state: 'detached'})
 await pick('Agent profile').selectOption('Developer')
 await several.check()
 // The step's own model comes first, then one of another provider.
 assert.deepEqual([await pick('Model 1').inputValue(), await pick('Effort 1').inputValue()], ['gpt-6.3-astra', 'medium'])
 assert.match(await pick('Model 2').inputValue(), /^claude-/)
 await usage(2).waitFor()
 await click('Add a third model')
 await usage(3).waitFor()
 assert.equal(await button('Add a third model').count(), 0)
 await pick('Model 3').selectOption('gpt-6.3-astra')
 await pick('Effort 3').selectOption('medium')
 await page.fill('#title', 'Compare models')
 await click('Save task')
 await page.getByText('Choose a different model or effort for each attempt.', {exact: true}).waitFor()
 await page.setViewportSize({width: 360, height: 800})
 assert.deepEqual(
  await page.locator('#editor').evaluate(form => {
   const {right} = form.getBoundingClientRect()
   return [...form.querySelectorAll('*')].filter(el => el.getBoundingClientRect().right > right + 1).map(el => el.className)
  }),
  []
 )
 await page.setViewportSize({width: 1440, height: 940})
 await click('Remove model 3')
 // No worker of this project uses Claude yet, so the form asks before it saves.
 await confirmAction(/Anthropic/, () => click('Save task'), false)
 await act('contest', () => confirmAction(/Anthropic/, () => click('Save task')))
 await page.locator('#modal').waitFor({state: 'hidden'})
 await wish.waitFor()
 await confirmAction(/1 task is tried with 2 models\. It uses about 2 times the usage of one attempt\./, () => click('Run parallel'), false)
 await task('Compare models').click()
 await page.locator('.map-bar').getByRole('button', {name: 'Task details'}).click()
 await details('Compare models')
 await page.locator('#inspector').getByText('Tries 2 models', {exact: true}).waitFor()
 await click('Assign or deploy agent')
 await usage(2).waitFor()
 await page.locator('#deploy').getByRole('button', {name: 'Close', exact: true}).click()
 // The form shows what is saved, and switching it off goes back to one model.
 await click('Edit')
 assert(await several.isChecked())
 assert.match(await pick('Model 2').inputValue(), /^claude-/)
 await several.uncheck()
 await act('contest', () => saveTask('Compare models', 'edit'))
 await page.locator('#inspector').getByText('Tries 2 models', {exact: true}).waitFor({state: 'detached'})
 await act('remove', () => confirmAction(/Remove this task/, () => click('Remove task')))
 await act('coordinator', () => confirmAction(/Anthropic/, mixed))
 await view('map')
 await task('Compare models').waitFor({state: 'hidden'})
 console.log('PASS several models: offered for workers, refused twice, their usage, saved, shown and switched off')
}
async function workspaceChecks() {
 await view('timeline')
 await page.locator('.road-graph').waitFor()
 await page.locator('.road-dot').first().click()
 await page.locator('.road-details').waitFor()
 await view('map')
 await task('Build interface').click({button: 'right'})
 /** @param {string} name */
 const menu = name => page.getByRole('menuitem', {name, exact: true}).click()
 await menu('Add linked note')
 assert.equal(await page.inputValue('#node-kind'), 'note')
 await saveTask('Consider narrow layouts', 'graph')
 await task('Consider narrow layouts').click({button: 'right'})
 await menu('Pin node')
 await page.keyboard.press('Control+k')
 await page.locator('.tool-choice').filter({hasText: 'Consider narrow layouts'}).first().click()
 await page.locator('.map-bar').getByRole('button', {name: 'Task details'}).click()
 await details('Consider narrow layouts')
 await view('map')
 await task('Consider narrow layouts').click({button: 'right'})
 await act('archive', () => confirmAction(/Archive this node/, () => menu('Archive node')))
 await task('Consider narrow layouts').waitFor({state: 'hidden'})
 await view('history')
 await page.locator('.history-row').filter({hasText: 'Consider narrow layouts'}).click()
 await act('archive', () => click('Restore task'))
 await view('map')
 await task('Consider narrow layouts').waitFor()
 await task('Design').click({button: 'right'})
 await menu('Save as template')
 await page.locator('#workspace-tools input').fill('Study design')
 await act('graph', () => click('Save template'))
 await page.click('#command-search')
 await page.locator('.tool-choice').filter({hasText: 'Use a workflow template'}).click()
 await page.locator('.tool-template').filter({hasText: 'Study design'}).waitFor()
 await page.keyboard.press('Escape')
 await page.selectOption('#project', 'Scratch')
 await view('files')
 const tile = page.locator('.files-tile').filter({hasText: 'keep.txt'}).first()
 await tile.click({button: 'right'})
 await act('graph', () => click('Bookmark file'))
 await page.click('#command-search')
 await page.locator('.tool-choice').filter({hasText: 'keep.txt'}).first().waitFor()
 await page.keyboard.press('Escape')
 await page.selectOption('#project', 'Kugelbrause')
 console.log('PASS roadmap, menus, connected note, pin, archive, restore, templates and Files')
}

// Checkpoint history as the execution view requests it. Each frame lists [id, title, status, depends] per task.
/** @typedef {[string, string, string, string[]]} TaskFrame */
/** @typedef {{time: number, title: string, type: string, frame?: TaskFrame[]}} HistoryEvent */
/** @typedef {{events: HistoryEvent[]}} HistoryReply */
async function historyChecks() {
 /** @type {HistoryReply} */
 const history = await act('history', () => view('execution'))
 assert(history.events.some(e => e.frame?.some(t => t[2] === 'Succeeded')))
 const slider = page.getByLabel('Select checkpoint')
 const firstTask = history.events
  .filter(e => e.frame)
  .reverse()
  .findIndex(e => e.frame?.length)
 await page.locator('input[type=range]:enabled').waitFor()
 await slider.press('Home')
 for (let i = 0; i < firstTask; i++) await slider.press('ArrowRight')
 await page.locator('.chip').filter({hasText: 'Design / Planned'}).waitFor()
 await click('Replay')
 await page.waitForFunction(i => {
  const range = document.querySelector('input[type=range]')
  if (!(range instanceof HTMLInputElement)) throw Error('Missing checkpoint slider')
  return Number(range.value) > i
 }, firstTask)
 await act('history', () => click('Live'))
 await page.locator('.chip').first().waitFor({state: 'hidden'})
 await page.fill('[placeholder="Filter events"]', 'Build interface')
 await page.locator('details summary').first().click()
 assert.match(await page.locator('details pre').first().innerText(), /Build interface/)
 await act('history', () => click('Load older'))
 console.log('PASS timeline checkpoints, playback, live view, filtering and pagination request')
}

// The pictures of a merged change, saved the way the engine saves them. No agent runs for this fixture.
async function pictureChecks() {
 await page.goto('about:blank')
 await stop()
 const id = randomUUID()
 const folder = path.join(app, '.state-pictures', id)
 fs.mkdirSync(folder, {recursive: true})
 const camera = await present(browser, 'Browser').newPage()
 for (const {name, width, color} of [
  {name: 'before-0', width: 390, color: 'teal'},
  {name: 'after-0', width: 390, color: 'teal'},
  {name: 'before-1', width: 1280, color: 'navy'},
  {name: 'after-1', width: 1280, color: 'purple'}
 ]) {
  await camera.setViewportSize({width, height: 844})
  await camera.setContent('<body style="background:' + color + '">')
  await camera.screenshot({type: 'jpeg', path: path.join(folder, name + '.jpg')})
 }
 await camera.close()
 const pictures = [
  {page: '/', width: 390, scheme: 'light', before: 'before-0.jpg', after: 'after-0.jpg', changed: false},
  {page: '/gone', width: 390, scheme: 'light', before: 'before-9.jpg', after: 'after-9.jpg', changed: false},
  {page: '/', width: 1280, scheme: 'dark', before: 'before-1.jpg', after: 'after-1.jpg', changed: true}
 ]
 const sql = new DatabaseSync(path.join(app, '.state-orbit.sqlite'))
 try {
  const row = sql.prepare('SELECT doc FROM workspace WHERE id=1').get()
  assert(typeof row?.doc === 'string', 'Saved workspace')
  /** @type {Workspace} */
  const db = JSON.parse(row.doc)
  const board = present(
   db.boards.find(b => b.name === 'Kugelbrause'),
   'Kugelbrause'
  )
  const built = present(
   board.tasks.find(t => t.title === 'Build interface'),
   'The task Build interface'
  )
  const run = {
   id,
   task: built.id,
   role: 'Builder',
   profile: 'Developer',
   model: 'claude-sonnet',
   effort: 'low',
   teamId: board.team.id,
   main: true,
   live: false,
   status: 'Succeeded',
   result: 'Done.',
   time: Date.now() - 60000,
   finished: Date.now(),
   cleaned: true,
   pictures
  }
  board.runs.unshift(run)
  sql.prepare('UPDATE workspace SET doc=? WHERE id=1').run(JSON.stringify(db))
 } finally {
  sql.close()
 }
 await start()
 await page.goto(origin)
 await page.selectOption('#project', 'Kugelbrause')
 await view('tasks')
 // The camera on the card opens the pictures, and what changed comes first.
 await page.locator('.kanban .panel').filter({hasText: 'Build interface'}).getByRole('button', {name: 'Show pictures', exact: true}).click()
 const detail = page.locator('#run-detail')
 const first = detail.locator('.rv-tabs button').first()
 assert.deepEqual([await first.innerText(), await first.getAttribute('aria-pressed')], ['Pictures', 'true'])
 const views = detail.locator('figure')
 const captions = await views.locator('figcaption').allInnerTexts()
 assert.deepEqual(
  captions.map(text => text.split('\n')),
  [
   ['/ · 1280 px · night', 'Changed'],
   ['/ · 390 px · day', 'Same'],
   ['/gone · 390 px · day', 'Same']
  ]
 )
 /** @param {Locator} list */
 const shown = list =>
  list.evaluateAll(
   /** @param {HTMLImageElement[]} images */ images =>
    Promise.all(
     images.map(async image => {
      await image.decode()
      const {x, y, width} = image.getBoundingClientRect()
      return {path: new URL(image.src).pathname, x, y, width, natural: image.naturalWidth}
     })
    )
  )
 for (const size of [
  {width: 1440, height: 940},
  {width: 360, height: 800}
 ]) {
  await page.setViewportSize(size)
  const [before, after] = await shown(views.first().locator('img'))
  assert.deepEqual([before.path, before.natural], ['/pictures/' + id + '/before-1.jpg', 1280])
  assert.deepEqual([after.path, after.natural], ['/pictures/' + id + '/after-1.jpg', 1280])
  if (size.width > 700) assert(before.y === after.y && before.x + before.width < after.x, 'Side by side: ' + JSON.stringify([before, after]))
  else assert(before.x === after.x && before.y < after.y, 'Below each other: ' + JSON.stringify([before, after]))
  assert(await detail.locator('.rv-content').evaluate(el => el.scrollWidth <= el.clientWidth + 1), 'Pictures fit at ' + size.width)
 }
 assert.equal(await views.nth(2).getByText('This picture is no longer kept.', {exact: true}).count(), 2)
 // One click shows a picture in its real size, where Before and After take turns in the same place.
 const full = page.locator('.pic-dialog')
 await views.first().getByRole('button').last().click()
 for (const [name, file] of [
  ['After', 'after-1.jpg'],
  ['Before', 'before-1.jpg']
 ]) {
  const choice = full.getByRole('button', {name, exact: true})
  if (name === 'Before') await choice.click()
  assert.equal(await choice.getAttribute('aria-pressed'), 'true')
  const [image] = await shown(full.locator('img:visible'))
  assert.deepEqual([image.path, image.width], ['/pictures/' + id + '/' + file, 1280])
 }
 await page.keyboard.press('Escape')
 await full.waitFor({state: 'detached'})
 assert(await detail.isVisible(), 'The change stays open behind a closed picture')
 console.log('PASS pictures: camera on the card, first tab, order, both layouts, full size and a removed picture')
}

try {
 await start()
 browser = await chromium.launch({channel: 'msedge', headless: true})
 const context = await browser.newContext({viewport: {width: 1440, height: 940}, reducedMotion: 'reduce'})
 await context.addInitScript(() => {
  Element.prototype.requestPointerLock = () => Promise.resolve()
  Document.prototype.exitPointerLock = () => {}
  Object.defineProperty(Document.prototype, 'pointerLockElement', {get: () => null})
 })
 // Pass through real calls, but fail closed if a control starts an agent.
 /** @param {import('playwright-core').Route} route */
 const guard = route => {
  const {op, privateRepo, root, url, name, githubUrl, board, action} = route.request().postDataJSON()
  if (op === 'preset') {
   // Team presets are only managed on the isolated Linked fixture project.
   presetActions.push(action)
   if (board !== 'Linked') {
    failures.push('Unexpected team preset project: ' + board)
    return route.abort()
   }
   return route.continue()
  }
  if (op === 'connectGitHub' && !privateRepo && githubUrl === freshRemote && board === 'New project') return route.continue()
  if (op === 'project' && (privateRepo || ![fresh, repo, extra, linked].includes(root))) {
   failures.push('Unexpected project destination')
   return route.abort()
  }
  if (op === 'importGitHub') {
   if (liveGitHub) return route.continue()
   if (url !== 'https://github.com/orbit-smoke/demo.git' || name !== 'Sample import') failures.push('Unexpected import request')
   return route.fulfill({status: 400, json: {error: 'Offline fixture'}})
  }
  if (
   [
    'graph',
    'archive',
    'files',
    'roadmap',
    'add',
    'assign',
    'commands',
    'browser',
    'pictures',
    'evidence',
    'config',
    'contest',
    'coordinator',
    'done',
    'edit',
    'github',
    'history',
    'job',
    'memory',
    'move',
    'opened',
    'chatStyle',
    'profile',
    'project',
    'remoteControl',
    'remove',
    'reset',
    'resetBudget',
    'settings'
   ].includes(op)
  ) {
   return route.continue()
  }
  failures.push('Unexpected request: ' + op)
  return route.abort()
 }
 await context.route(origin + '/api', guard)
 page = await context.newPage()
 openedPage = page
 page.setDefaultTimeout(10000)
 page.on('pageerror', e => failures.push(e.message))
 await page.goto(origin)
 await navigationChecks()
 await taskChecks()
 await agentChecks()
 await projectChecks()
 await helpChecks()
 await teamChecks()
 await keptChoiceChecks(browser, guard)
 await historyChecks()
 await scheduleChecks()
 await contestChecks()
 await page.goto('about:blank')
 await stop()
 await start()
 await page.goto(origin)
 await status('0 / 2 completed').waitFor()
 assert.equal(await page.inputValue('#effort'), 'medium')
 await view('chat')
 assert.equal(await page.inputValue('#coordinator-model'), 'claude-sonnet')
 assert.equal(await page.inputValue('#coordinator-effort'), 'high')
 assert(await page.isChecked('#coordinator-mixed'))
 assert.equal(await page.inputValue('#model'), 'gpt-6.3-astra')
 await view('map')
 assert.deepEqual(await page.locator('.step-body b').allTextContents(), ['Design', 'Build interface'])
 await task('Build interface').filter({hasText: 'Inspector'}).waitFor()
 await view('settings')
 assert.equal(await page.inputValue('[name=mode]'), 'verified')
 assert.equal(await page.inputValue('[name=budget]'), '9700')
 assert.equal(await page.inputValue('[name=globalSlots]'), '3')
 assert(!(await page.isChecked('[name=autoRepair]')))
 await view('memory')
 assert.equal(await page.inputValue('.views textarea'), 'Revised note')
 await view('agents')
 await page.locator('.role-line').filter({hasText: 'Inspector'}).click()
 assert.equal(await page.locator('.pair select').first().inputValue(), 'claude-opus')
 assert.equal(await page.inputValue('[name=effort]'), 'medium')
 assert.equal(await page.inputValue('[name=prompt]'), 'Check for accessibility regressions')
 await historyChecks()
 await view('scheduled')
 await page.locator('.sj-job').getByText('Every hour at :15', {exact: true}).waitFor()
 await workspaceChecks()
 await teamPersistenceChecks()
 const sql = new DatabaseSync(path.join(app, '.state-orbit.sqlite'), {readOnly: true})
 try {
  const row = sql.prepare('SELECT doc FROM workspace WHERE id=1').get()
  assert(typeof row?.doc === 'string', 'Saved workspace')
  /** @type {Workspace} */
  const db = JSON.parse(row.doc)
  assert(db.boards.every(b => !b.runs.length && !b.auto.length))
  assert(db.boards.some(b => b.name === 'Scratch' && b.tasks.length === 0))
  // The saved library, Default and each project's own team after restart.
  const astraLow = {model: 'gpt-6.3-astra', effort: 'low', mixed: false}
  assert.deepEqual(db.presets.map(p => p.id).slice(0, 10), presetIds)
  assert.deepEqual(
   db.presets.map(p => p.name),
   [...builtinPresets, 'Linked team', 'Imported crew']
  )
  const base = db.presets[0]
  assert.deepEqual([base.model, base.effort, base.coordinator], ['gpt-6.3-astra', 'low', astraLow])
  assert.deepEqual(
   base.profiles.map(p => p.name),
   defaultProfiles
  )
  assert.deepEqual([db.model, db.effort, db.coordinator], ['gpt-6.3-astra', 'low', astraLow], 'project changes never edit global settings')
  assert(!JSON.stringify(db).includes('IMPORT_PRIVATE'))
  /** @param {string} name */
  const saved = name =>
   present(
    db.boards.find(b => b.name === name),
    'Saved ' + name
   )
  const linkedTeam = saved('Linked').team
  assert.deepEqual([linkedTeam.id, linkedTeam.name], [db.presets[10].id, 'Linked team'])
  assert.deepEqual(linkedTeam.coordinator, {model: 'claude-fable', effort: 'max', mixed: true})
  assert.deepEqual(
   routing(
    present(
     linkedTeam.profiles.find(p => p.name === 'Reviewer'),
     'Linked Reviewer'
    )
   ),
   {model: 'claude-opus', effort: 'high'}
  )
  assert.equal(
   present(
    linkedTeam.profiles.find(p => p.name === 'Developer'),
    'Linked Developer'
   ).prompt,
   customPrompt
  )
  assert.deepEqual([saved('Kugelbrause').team.id, saved('Kugelbrause').team.coordinator], ['default', {model: 'claude-sonnet', effort: 'high', mixed: true}])
  for (const name of ['AgentDashboard', 'Scratch', 'New project']) assert.deepEqual(saved(name).team, base, name)
  console.log('PASS saved library, immutable Default and isolated project teams after restart')
  const store = {db, resources: () => ({history: []})}
  // Remote reads are answered by the bridge alone. As with no engine at all, any call is declined.
  /** @type {import('./integrations/remote/remote-bridge.mjs').RemoteEngine<never>} */
  const noEngine = {
   async handle() {
    throw Error('Remote reads never reach the engine')
   }
  }
  const added = ['Scratch', 'New project', 'Linked']
  if (liveGitHub) added.push('Hello-World')
  for (const board of added) {
   const {dashboard} = await remoteRequest(store, noEngine, {op: 'dashboard', board})
   assert(dashboard, 'Remote dashboard for ' + board)
   assert.equal(dashboard.board, board)
   const listed = dashboard.boards.find(/** @param {{name: string}} b */ b => b.name === board)
   assert(listed, 'Remote board entry for ' + board)
   assert.equal(listed.canRun, false)
   assert(!JSON.stringify(dashboard).includes('orbit-ui-test-'))
  }
  if (liveGitHub) assert.equal(db.imports[0].status, 'ready')
  console.log('PASS newly added projects still visible to Studio after restart')
  // Remote views of the Linked project expose only the active label and routing.
  const {dashboard: linkedView} = await remoteRequest(store, noEngine, {op: 'dashboard', board: 'Linked'})
  const {state: linkedState} = await remoteRequest(store, noEngine, {op: 'state', board: 'Linked'})
  assert(linkedView && linkedState, 'Remote views of Linked')
  assert.equal(linkedView.team, 'Linked team')
  assert.equal(linkedState.team, 'Linked team')
  assert.deepEqual(linkedView.coordinator, {model: 'claude-fable', effort: 'max', mixed: true})
  for (const p of linkedView.profiles) assert.deepEqual(Object.keys(p).sort(), ['effort', 'model', 'name', 'role'])
  for (const text of [JSON.stringify(linkedView), JSON.stringify(linkedState)]) {
   for (const marker of privateMarkers) assert(!text.includes(marker), marker)
  }
  /** @type {import('./integrations/remote/remote-bridge.mjs').RemoteEngine<void>} */
  const refuse = {
   async handle() {
    failures.push('Remote team preset request reached the engine')
   }
  }
  for (const action of ['apply', 'reset', 'save', 'rename', 'delete', 'import']) {
   assert.deepEqual(await remoteRequest(store, refuse, {op: 'preset', board: 'Linked', action, presetId: 'economy', name: 'Remote', team: crew()}), {
    error: 'invalid'
   })
  }
  console.log('PASS protected remote views and rejected remote team management')
  assert.deepEqual(db.boards[0].tasks[1].depends, [db.boards[0].tasks[0].id])
  assert.equal(db.boards[0].tasks[1].parent, db.boards[0].tasks[0].id)
 } finally {
  sql.close()
 }
 await engineChecks()
 await pictureChecks()
 assert.deepEqual(failures, [])
 console.log('PASS restart persistence and zero agent runs')
} catch (error) {
 console.error(failures)
 await openedPage?.screenshot({path: path.join(tmp, 'failure.png')}).catch(() => {})
 throw error
} finally {
 try {
  await browser?.close()
 } finally {
  await stop()
 }
}
