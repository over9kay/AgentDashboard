// Run after npm run build and node studio-build.mjs --worker.
// Exercise both shipped bundles, with no external requests, workspace writes or real agents.
import assert from 'node:assert/strict'
import {join} from 'node:path'
import {chromium} from 'playwright-core'
import {ownerPayload, restore} from './engine/workspace/store.ts'
import {makeTask} from './engine/coordinator/core.ts'
import {remoteRequest} from './integrations/remote/remote-bridge.mjs'
import service from './orbit-worker.mjs'

/** @typedef {import('playwright-core').Browser} Browser */
/** @typedef {import('playwright-core').Locator} Locator */
/** @typedef {import('playwright-core').Page} Page */
/** @typedef {import('./engine/workspace/graph.ts').Message} Message */
/** @typedef {import('./engine/workspace/graph.ts').Task} Task */
/** @typedef {{x: number, y: number, width: number, height: number}} Box Screen rectangle in CSS pixels. */
/**
 * A visualizer node measured by geometry(): its world box, the map camera and its screen rectangle.
 * @typedef {object} NodeGeometry
 * @property {number} x World x.
 * @property {number} y World y.
 * @property {number} w World width.
 * @property {number} h World height.
 * @property {number} zoom Camera scale.
 * @property {number} tx Camera x translation in CSS pixels.
 * @property {number} ty Camera y translation in CSS pixels.
 * @property {number} left Screen x in CSS pixels.
 * @property {number} top Screen y in CSS pixels.
 * @property {number} width Screen width in CSS pixels.
 */
/** @typedef {[id: string, title: string, profile: string, status: string, depends: string[]]} TaskRow */
/** @typedef {[path: string, added: number, removed: number]} FileRow */
/** @typedef {Omit<Task, 'parent'> & {parent: string | null}} FixtureTask Top-level context nodes keep a null parent. */
/**
 * @typedef {object} WorkerRun
 * @property {string} task
 * @property {string} id
 * @property {string} role
 * @property {string} profile
 * @property {string} phase
 * @property {boolean} main
 * @property {boolean} live
 * @property {string} status
 * @property {number} time
 * @property {number} created
 * @property {number | null} finished
 * @property {number} last
 * @property {unknown[]} approvals
 * @property {number} attempt
 * @property {number} tokens
 * @property {string[]} workingFiles
 * @property {{path: string, added: number, removed: number}[]} fileStats
 * @property {string} [parentRun]
 */
/**
 * @typedef {object} CoordinatorTurn
 * @property {string} id
 * @property {string} role
 * @property {string} profile
 * @property {boolean} conversationTurn
 * @property {boolean} live
 * @property {string} status
 * @property {string} phase
 * @property {number} time
 * @property {number} created
 * @property {string} model
 * @property {string} effort
 * @property {unknown[]} approvals
 * @property {number} attempt
 */
/**
 * @typedef {object} FixtureEvent
 * @property {number} time
 * @property {number} seq
 * @property {string} type
 * @property {string} title
 * @property {string} msg
 * @property {string} task
 * @property {string} run
 */
/**
 * Board fields this smoke reads or rewrites. Every other saved field passes through unchanged.
 * @typedef {object} FixtureBoard
 * @property {string} name
 * @property {string} root
 * @property {string} mode
 * @property {string} check
 * @property {FixtureTask[]} tasks
 * @property {WorkerRun[] | CoordinatorTurn[]} runs Worker runs, or only the coordinator's planning turn.
 * @property {FixtureEvent[]} events
 * @property {Message[]} chat
 * @property {string[]} auto Saved with every board. The Remote dashboard reads it.
 */
/**
 * @typedef {object} Fixture
 * @property {ReturnType<typeof restore>} db The workspace as restore() returns it, so remoteRequest() reads it as on This PC. Steps type the board they edit as FixtureBoard.
 * @property {{name: string, levels: string[]}[]} choices
 * @property {() => string} payload Owner payload for the This PC stream.
 * @property {() => {at: number, history: never[], total: number}} resources The load of the PC, for the Remote dashboard.
 */
/**
 * Page globals the smoke installs before any app script runs.
 * @typedef {object} PageHooks
 * @property {new (url: string | URL) => {close(): void}} [EventSource] Replaced by an in-memory board stream.
 * @property {((value: string) => void) | null} [pushBoard] Delivers one owner payload to the open stream.
 * @property {Element | null} [__orbitPress] Element under the emulated touch press.
 */

const dist = process.env.ORBIT_TEST_DIST || 'dist'
const local = 'http://127.0.0.1:4782',
 studio = 'https://stats.liquidbrain.games'
const marker = 'PRIVATE_WORKTREE'
/** @returns {Fixture} */
function fixture() {
 const db = restore(null, import.meta.dirname)
 /** @type {FixtureBoard[]} */
 const [b] = db.boards
 // Use only an in-memory pairing, including on machines with no local project checkouts.
 for (const p of db.boards) p.ownerProject = {name: p.name, root: p.root}
 const choices = [{name: db.model, levels: [db.effort]}]
 const now = Date.now(),
  at = /** @param {number} delta */ delta => now - delta * 1000
 b.mode = 'verified'
 b.check = 'fixture'
 /** @type {TaskRow[]} */
 const rows = [
  ['Layout', 'Route layout', 'Architect', 'Succeeded', []],
  ['Track', 'Track geometry', 'Developer', 'Running', ['Layout']],
  ['Lights', 'Lighting and effects', 'Frontend', 'Running', ['Layout']],
  ['Tests', 'Collision tests', 'Integrator', 'Running', ['Layout']],
  ['Ship', 'Final integration', 'Integrator', 'Planned', ['Tests', 'Track', 'Lights']]
 ]
 b.tasks = rows.map(([id, title, profile, status, depends]) => ({...makeTask(title), id, created: at(300), profile, status, depends}))
 /**
  * @param {string} task
  * @param {number} age
  * @param {string} phase
  * @param {number} [end]
  * @param {FileRow[]} [files]
  * @returns {WorkerRun}
  */
 function run(task, age, phase, end = 0, files = []) {
  const t = b.tasks.find(t => t.id === task)
  assert(t, 'Unknown fixture task ' + task)
  return {
   task,
   id: 'run-' + task,
   role: 'Builder',
   profile: t.profile,
   phase,
   main: true,
   live: !end,
   status: end ? 'Succeeded' : 'Running',
   time: at(age),
   created: at(age),
   finished: end ? at(end) : null,
   last: at(end || 1),
   approvals: [],
   attempt: 1,
   tokens: 450,
   workingFiles: files.map(([path]) => path),
   fileStats: files.map(([path, added, removed]) => ({path, added, removed}))
  }
 }
 const shared = 'src/' + marker + '/course.ts'
 b.runs = [
  run('Track', 195, 'Implementing', 0, [
   [shared, 134, 32],
   ['src/mesh.ts', 70, 11],
   ['src/barriers.ts', 62, 12]
  ]),
  run('Lights', 186, 'Implementing', 0, [
   [shared, 12, 8],
   ['shaders/sky.glsl', 54, 12]
  ]),
  run('Tests', 155, 'Independent review', 0, [
   ['tests/course.test.ts', 50, 9],
   ['tests/race.test.ts', 38, 7]
  ]),
  run('Layout', 255, 'Succeeded', 210, [['docs/layout.md', 70, 14]])
 ]
 b.runs.push({...run('Tests', 23, 'Inspecting'), profile: 'Reviewer', id: 'review', main: false, role: 'Reviewer', parentRun: 'run-Tests'})
 let seq = 0
 /**
  * @param {WorkerRun} r
  * @param {number} age
  * @param {string} type
  * @param {string} msg
  */
 const log = (r, age, type, msg) => b.events.push({time: at(age), seq: ++seq, type, title: r.profile, msg, task: r.task, run: r.id})
 for (const r of b.runs) {
  const age = (now - r.time) / 1000,
   end = r.finished ? 210 : 0
  log(r, age, 'state', 'Started')
  log(r, age - 1, 'phase', r.role === 'Reviewer' ? 'Inspecting' : 'Implementing')
  for (let i = 1; i < Math.min(age - 2, 60); i += r.task === 'Track' ? 4 : 9) log(r, end + i, 'command', 'Command activity')
  if (r.workingFiles.length) log(r, end + 3, 'file', r.workingFiles.join('\n'))
  if (r.finished) log(r, end, 'state', 'Succeeded')
 }
 log(b.runs[2], 24, 'phase', 'Independent review')
 b.events
  .sort((a, b) => b.time - a.time)
  .forEach((e, i, list) => {
   e.seq = list.length - i
  })
 const resources = () => ({at: now, history: [], total: 1})
 const payload = () => ownerPayload(db, choices, resources())
 return {db, choices, payload, resources}
}

/**
 * Settings on This PC asks the engine what it would suggest for a project. These two questions change nothing.
 * @param {unknown} body
 */
function suggestion(body) {
 if (typeof body !== 'object' || body === null || !('action' in body) || body.action !== 'suggest' || !('op' in body)) return null
 return body.op === 'commands' ? {suggestions: []} : body.op === 'pictures' ? {suggestion: null} : null
}

/**
 * @param {Browser} browser
 * @param {boolean} remote
 */
async function setup(browser, remote) {
 const store = fixture(),
  origin = remote ? studio : local
 /** @type {string[]} */
 const errors = []
 const context = await browser.newContext({viewport: {width: 1540, height: 960}, serviceWorkers: 'block', reducedMotion: remote ? 'reduce' : 'no-preference'})
 await context.addInitScript(() => {
  Element.prototype.requestPointerLock = () => Promise.reject(Error('Pointer lock disabled'))
  /** @type {Window & PageHooks} */
  const hooks = window
  hooks.EventSource = class {
   /** @type {((event: {data: string}) => void) | undefined} */
   onmessage
   constructor() {
    hooks.pushBoard = value => {
     if (!this.onmessage) throw TypeError('The board stream has no message handler')
     this.onmessage({data: value})
    }
   }
   close() {
    hooks.pushBoard = null
   }
  }
 })
 await context.routeWebSocket('**/*', ws => ws.onMessage(() => errors.push('Unexpected WebSocket write')))
 await context.route('**/*', async route => {
  const req = route.request(),
   url = new URL(req.url()),
   path = url.pathname
  const answer = !remote && url.origin === origin && path === '/api' ? suggestion(req.postDataJSON()) : null
  if (answer) return route.fulfill({json: answer})
  if (req.method() !== 'GET' || url.origin !== origin) {
   errors.push(req.method() + ' ' + path)
   return route.abort()
  }
  if (!remote && (path === '/' || /^\/assets\/[\w.-]+$/.test(path))) return route.fulfill({path: join(dist, path === '/' ? 'index.html' : path)})
  if (remote && path === '/orbit/data') {
   // Saved tasks mark no parent with an empty string, as makeTask() does. Only local steps add null-parent context nodes.
   if (store.db.boards.some(/** @param {FixtureBoard} b */ b => b.tasks.some(t => t.parent === null))) errors.push('Null task parent in the Remote fixture')
   // A dashboard read returns before remoteRequest() forwards anything, so this stub is never called.
   /** @type {import('./integrations/remote/remote-bridge.mjs').RemoteEngine<never>} */
   const readOnlyEngine = {
    handle() {
     throw Error('Unexpected forwarding of a read-only dashboard request')
    }
   }
   const json = await remoteRequest(store, readOnlyEngine, {op: 'dashboard', board: url.searchParams.get('board')})
   if (!json.dashboard || JSON.stringify(json).includes(marker)) errors.push('Invalid remote projection')
   return route.fulfill({json})
  }
  if (remote && path === '/orbit/monitor') return route.fulfill({json: {events: []}})
  if (remote && /^\/orbit\/(app|assets\/)/.test(path)) {
   const res = await service.fetch(new Request(url))
   return route.fulfill({status: res.status, contentType: res.headers.get('content-type') ?? undefined, body: Buffer.from(await res.arrayBuffer())})
  }
  return route.fulfill({status: 404, body: ''})
 })
 const page = await context.newPage()
 page.on('pageerror', e => errors.push(e.message))
 page.setDefaultTimeout(7500)
 async function push() {
  await page.waitForFunction(() => {
   /** @type {Window & PageHooks} */
   const hooks = window
   return typeof hooks.pushBoard === 'function'
  })
  await page.evaluate(data => {
   /** @type {Window & PageHooks} */
   const hooks = window
   if (!hooks.pushBoard) throw TypeError('The board stream is closed')
   hooks.pushBoard(data)
  }, store.payload())
 }
 async function load() {
  await page.goto(origin + (remote ? '/orbit/app' : '/'))
  if (!remote) await push()
  await page.locator('.step-body[title="Track geometry"]').waitFor()
  await page.locator('.react-flow__edge-path').first().waitFor()
 }
 await load()
 return {page, context, errors, store, load, push}
}

/**
 * @param {Page} page
 * @param {string} target
 * @param {string} [observationId]
 */
async function menu(page, target, observationId) {
 const area = page.locator('.orbit-map')
 if (target === 'task') await page.locator('.step-body[title="Track geometry"]').click({button: 'right'})
 else if (target === 'hub') await page.locator('.react-flow__node-hub').click({button: 'right'})
 else if (target === 'keyboard') await page.locator('.step-body[title="Lighting and effects"]').press('Shift+F10')
 else {
  /** @type {[number, number] | undefined} */
  const point = await area.evaluate(
   (el, {target, observationId}) => {
    const r = el.getBoundingClientRect()
    if (target === 'edge') {
     for (const path of el.querySelectorAll('.react-flow__edge-path')) {
      const edge = path.closest('.react-flow__edge')
      if (!(edge instanceof SVGElement)) throw TypeError('An edge path is outside its map edge')
      if (observationId) {
       if (edge.dataset.id !== observationId) continue
      } else if (edge.dataset.id === undefined) throw TypeError('A map edge has no id')
      else if (!edge.dataset.id.includes('Track') || edge.dataset.id.includes('coordinator') || edge.classList.contains('react-flow__edge-observe')) continue
      if (!(path instanceof SVGGeometryElement)) throw TypeError('A map edge path is not an SVG shape')
      for (const ratio of [0.55, 0.35, 0.7, 0.2, 0.85, 0.1, 0.9]) {
       const p = path.getPointAtLength(path.getTotalLength() * ratio).matrixTransform(path.getScreenCTM() ?? undefined)
       if (document.elementFromPoint(p.x, p.y)?.closest('.react-flow__edge') === edge) return [p.x, p.y]
      }
     }
    } else {
     for (let x = r.right - 24; x > r.left; x -= 25)
      for (let y = r.top + 60; y < r.bottom; y += 30) {
       if (document.elementFromPoint(x, y)?.matches('.react-flow__pane')) return [x, y]
      }
    }
   },
   {target, observationId}
  )
  assert(point, 'No visible ' + target + ' target')
  await page.mouse.click(...point, {button: 'right'})
 }
 await page.getByRole('menuitem').first().waitFor()
}

// Use rendered world coordinates rather than a screenshot or a storage format.
// A floating screen overlay would not share the map's translation and scale.
/**
 * @param {Locator} node
 * @returns {Promise<NodeGeometry>}
 */
function geometry(node) {
 return node.evaluate(
  /** @param {HTMLElement} el */
  el => {
   /** @param {Element} n */
   const transform = n => new DOMMatrixReadOnly(getComputedStyle(n).transform)
   const viewport = el.closest('.react-flow__viewport')
   if (!viewport) throw TypeError('The node is outside the map viewport')
   const world = transform(el),
    camera = transform(viewport)
   const rect = el.getBoundingClientRect()
   return {
    x: world.e,
    y: world.f,
    w: el.offsetWidth,
    h: el.offsetHeight,
    zoom: camera.a,
    tx: camera.e,
    ty: camera.f,
    left: rect.x,
    top: rect.y,
    width: rect.width
   }
  }
 )
}
/**
 * @param {number} actual
 * @param {number} expected
 * @param {string} label
 * @param {number} [tolerance]
 */
function near(actual, expected, label, tolerance = 2) {
 assert(Math.abs(actual - expected) < tolerance, label + ': expected ' + expected + ', received ' + actual)
}
/**
 * @param {NodeGeometry} a
 * @param {NodeGeometry} b
 */
function sameLayout(a, b) {
 /** @type {('x' | 'y' | 'w' | 'h')[]} World box fields only. Camera and screen values may change. */
 const world = ['x', 'y', 'w', 'h']
 for (const key of world) near(a[key], b[key], 'world ' + key)
}
/**
 * @param {Page} page
 * @param {number} x
 * @param {number} y
 * @param {number} dx
 * @param {number} dy
 */
async function drag(page, x, y, dx, dy) {
 await page.mouse.move(x, y)
 await page.mouse.down()
 await page.mouse.move(x + dx, y + dy, {steps: 10})
 await page.mouse.up()
}
// Touch emulation: a primary touch pointer held still opens the context menu.
/**
 * @param {Page} page
 * @param {{x: number, y: number}} point
 */
async function longPress(page, {x, y}) {
 /** @param {'pointerdown' | 'pointerup'} type */
 const fire = type =>
  page.evaluate(
   ({type, x, y}) => {
    /** @type {Window & PageHooks} */
    const hooks = window
    if (type === 'pointerdown') hooks.__orbitPress = document.elementFromPoint(x, y)
    hooks.__orbitPress?.dispatchEvent(
     new PointerEvent(type, {bubbles: true, cancelable: true, composed: true, pointerType: 'touch', isPrimary: true, pointerId: 41, clientX: x, clientY: y})
    )
    if (type === 'pointerup') hooks.__orbitPress = null
   },
   {type, x, y}
  )
 await fire('pointerdown')
 await page.getByRole('menuitem').first().waitFor()
 await fire('pointerup')
}
/** @param {Locator} locator */
async function centre(locator) {
 const box = await locator.boundingBox()
 assert(box, 'No layout box to press')
 return {x: box.x + box.width / 2, y: box.y + box.height / 2}
}
/** @param {Locator} area */
function panePoint(area) {
 return area.evaluate(el => {
  const r = el.getBoundingClientRect()
  for (let x = r.right - 24; x > r.left; x -= 25)
   for (let y = r.top + 60; y < r.bottom; y += 30) {
    if (document.elementFromPoint(x, y)?.matches('.react-flow__pane')) return {x, y}
   }
 })
}
// World-space boxes of every rendered map node.
/** @param {Locator} area */
function worldBoxes(area) {
 return area.evaluate(el =>
  [...el.querySelectorAll('.react-flow__viewport .react-flow__node')].map(n => {
   if (!(n instanceof HTMLElement)) throw TypeError('A map node is not an HTML element')
   const m = new DOMMatrixReadOnly(getComputedStyle(n).transform)
   return {id: n.dataset.id, x: m.e, y: m.f, w: n.offsetWidth, h: n.offsetHeight}
  })
 )
}

/**
 * @param {Browser} browser
 * @param {boolean} remote
 */
async function verify(browser, remote) {
 const {page, context, store, errors, load, push} = await setup(browser, remote)
 try {
  const area = page.locator('.orbit-map')
  const nodes = area.locator('.react-flow__viewport .react-flow__node-visualizer')
  const observing = area.locator('.react-flow__edge-observe')
  const node = nodes.last(),
   win = node.locator('[data-vdock-window]')
  const expanded = area.locator('.vdock-win.is-expanded')
  const scope = win.locator('.vdock-select')
  /** @param {string} name */
  const tab = (name, root = win) => root.getByRole('tab', {name, exact: true})
  /** @param {string} label */
  const press = (label, root = win) => root.getByRole('button', {name: label, exact: true}).click()
  /** @param {string} name */
  const choice = name => page.getByRole('menuitem', {name, exact: true}).click()
  const settle = () => page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))))
  const fit = async () => {
   await area.locator('.map-tools [title="Fit map"]').click()
   await settle()
  }
  const close = async () => {
   const count = await nodes.count()
   await press('Close visualizer')
   await nodes.nth(count - 1).waitFor({state: 'detached'})
   await fit()
  }
  /** @param {string} target */
  const add = async (target, action = 'Add visualizer') => {
   const n = await nodes.count()
   await menu(page, target)
   await choice(action)
   await nodes.nth(n).waitFor()
   await fit()
   await win.locator('.vc-view-' + ({'Run timeline': 'timeline', 'File activity': 'files'}[action] || 'flow')).waitFor()
   assert.equal(await nodes.count(), n + 1)
   if (target !== 'canvas') await observing.first().waitFor({state: 'attached'})
  }
  /** @param {string} name */
  const task = name => area.locator('.step-body[title="' + name + '"]').locator('xpath=..')
  await page.waitForTimeout(500)
  assert.equal(await area.locator('.node-activity').count(), 5)
  assert.equal(await nodes.count(), 0, 'workload is visible without adding a chart')
  // Visualizers are added from context menus only. No persistent map button.
  assert.equal(await area.locator('.map-viz-add').count(), 0, 'no persistent Add visualizer button')
  assert.equal(await area.getByRole('button', {name: /add visualizer/i}).count(), 0, 'no persistent Add visualizer button')
  assert.equal(await area.locator('.node-activity-spark').count(), 5)
  assert.equal(await area.locator('.map-coordinator').getAttribute('data-load'), 'busy')
  // Bottom area: no role shelf, exactly one collapsed Activity bar, and no planning status while
  // the coordinator is idle (only workers are live in this fixture).
  const drawer = page.locator('.map-column>.activity-drawer'),
   bar = drawer.locator('.nx-activity-bar')
  assert.equal(await page.locator('.profile-strip,.profile-list').count(), 0, 'no role shelf on the map')
  assert.equal(await page.locator('.activity-drawer').count(), 1)
  assert.equal(await page.locator('.activity-drawer .nx-activity-bar').count(), 1)
  assert.equal(await bar.getAttribute('aria-expanded'), 'false')
  assert.equal(await page.locator('.planning-status').count(), 0, 'no planning status while the coordinator is idle')
  assert.match(await task('Track geometry').innerText(), /events\/min/i)
  if (!remote) assert.match(await task('Route layout').innerText(), /00:45\s+done/i)
  assert.equal(await task('Route layout').locator('.node-activity').getAttribute('data-frozen'), 'true')
  assert.match(await task('Final integration').innerText(), /waiting/i)
  /** @param {string} name */
  const trace = name => task(name).locator('.node-activity').getAttribute('aria-label')
  if (!remote) {
   const fixed = await trace('Route layout'),
    before = await trace('Track geometry')
   /** @type {FixtureBoard} */
   const board = store.db.boards[0]
   for (let i = 0; i < 5; i++)
    board.events.unshift({time: Date.now(), seq: 800 + i, run: 'run-Track', task: 'Track', type: 'file', title: 'Developer', msg: 'Edited'})
   await push()
   await page.waitForFunction(old => document.querySelector('[data-id="Track"] .node-activity')?.getAttribute('aria-label') !== old, before)
   assert.notEqual(await trace('Track geometry'), before)
   assert.equal(await trace('Route layout'), fixed)
   assert((await area.locator('.traveler').count()) > 0)
  } else assert.equal(await area.locator('.traveler').count(), 0)
  // On the coordinator, Add visualizer opens All threads; it is covered further below.
  for (const [key, expected] of [
   ['task', 'Track'],
   ['edge', '~'],
   ['keyboard', 'Lights']
  ]) {
   await add(key)
   assert.equal(await scope.inputValue(), expected, key + ' scope')
   if (key === 'task') {
    // Following another task is a local view change, never a dependency edit.
    const graph = () =>
     area.locator('.react-flow__node,.react-flow__edge:not(.react-flow__edge-observe)').evaluateAll(items => items.map(el => el.dataset.id).sort())
    const before = await graph()
    assert.equal(await observing.count(), 1)
    const original = await observing.first().getAttribute('data-id')
    const output = await area.locator('[data-id="Lights"] [data-handleid="depends"]').boundingBox()
    const body = await win.locator('.vdock-body').boundingBox()
    assert(output && body, 'The dependency handle and the visualizer body have layout boxes')
    const x = output.x + output.width / 2,
     y = output.y + output.height / 2
    await drag(page, x, y, body.x + body.width / 2 - x, body.y + body.height / 2 - y)
    await observing.nth(1).waitFor({state: 'attached'})
    assert.equal(await scope.inputValue(), '~')
    assert.equal(await observing.count(), 2)
    assert.deepEqual(await graph(), before)
    const added = await observing.evaluateAll((edges, id) => edges.find(e => e.dataset.id !== id)?.dataset.id, original)
    assert(added, 'New observation edge missing')
    await menu(page, 'edge', added)
    await page.getByRole('menuitem', {name: /^Stop following\b/}).click()
    await observing.nth(1).waitFor({state: 'detached'})
    assert.equal(await observing.count(), 1)
    assert.equal(await observing.first().getAttribute('data-id'), original)
    assert.equal(await scope.inputValue(), 'Track')
    assert.deepEqual(await graph(), before)
    assert.deepEqual(errors, [], 'following and unfollowing must not send writes')
   }
   await close()
   assert.equal(await observing.count(), 0, 'closing the last visualizer removes its observation edges')
  }
  await add('canvas')
  assert.equal(await scope.inputValue(), '*')
  const checkBounds = async (root = win) => {
   const [frame, pane] = await Promise.all([root.boundingBox(), area.boundingBox()])
   assert(frame && pane, 'The visualizer and the map have layout boxes')
   assert(
    frame.x >= pane.x - 2 && frame.y >= pane.y - 2 && frame.x + frame.width <= pane.x + pane.width + 2 && frame.y + frame.height <= pane.y + pane.height + 2,
    'visualizer outside fitted map: ' + JSON.stringify({frame, pane})
   )
   assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 2))
  }
  await checkBounds()
  if (remote) await win.locator('.vc-still').waitFor()
  await win.locator('.vc-flow').waitFor()
  assert((await win.locator('.vc-filaments').count()) > 0, 'thread bundles rendered')
  assert.equal((await win.locator('.vc-speck').count()) > 0, !remote, 'motion respects preferences')
  const original = await win.locator('.vc-inspect').innerText()
  await press('Next item')
  assert.notEqual(await win.locator('.vc-inspect').innerText(), original)
  await press('Previous item')
  const id = await node.getAttribute('data-id')
  await menu(page, 'keyboard')
  await choice('Focus in visualizer')
  await settle()
  assert.equal(await nodes.count(), 1)
  assert.equal(await node.getAttribute('data-id'), id)
  assert.equal(await scope.inputValue(), 'Lights')
  await observing.first().waitFor({state: 'attached'})
  await scope.selectOption('*')
  await fit()
  await tab('Run timeline').click()
  await win.locator('.vc-view-timeline').waitFor()
  assert.match(await win.locator('.vc-stage').innerText(), /Developer|Track geometry/i)
  await tab('File activity').click()
  await win.locator('.vc-view-files').waitFor()
  if (remote) {
   assert.doesNotMatch(await page.locator('body').innerText(), /PRIVATE_WORKTREE|course\.ts/)
   assert.match(await win.innerText(), /This PC/i)
  } else {
   assert.match(await win.innerText(), /course\.ts/)
   assert.match(await win.innerText(), /shared|overlap|worktrees/i)
  }
  await scope.selectOption('Lights')
  await tab('Run timeline').click()
  assert.equal(await scope.inputValue(), 'Lights')

  // Pan and zoom change the screen projection but never the node's saved position.
  await fit()
  const initial = await geometry(node)
  await area.locator('.map-tools [title="Zoom out"]').click()
  await settle()
  const zoomed = await geometry(node)
  assert(zoomed.zoom < initial.zoom)
  near(zoomed.width, (initial.width * zoomed.zoom) / initial.zoom, 'zoom scales chart')
  sameLayout(zoomed, initial)
  /** @type {[number, number] | undefined} */
  const point = await area.evaluate(el => {
   const r = el.getBoundingClientRect()
   for (let x = r.left + 40; x < r.right - 70; x += 25)
    for (let y = r.top + 60; y < r.bottom - 60; y += 30) {
     if (document.elementFromPoint(x, y)?.matches('.react-flow__pane')) return [x, y]
    }
  })
  assert(point, 'No visible pane to pan')
  await drag(page, ...point, 38, 12)
  await settle()
  const panned = await geometry(node)
  assert(panned.tx > zoomed.tx + 20, 'pane drag moves camera')
  near(panned.left - zoomed.left, panned.tx - zoomed.tx, 'visualizer moves with camera')
  near(panned.top - zoomed.top, panned.ty - zoomed.ty, 'vertical pan follows camera')
  sameLayout(panned, initial)
  await fit()
  await checkBounds()

  const moveTitle = async () => {
   const box = await win.locator('.vdock-title').boundingBox()
   assert(box, 'The visualizer title has a layout box')
   await drag(page, box.x + box.width / 2, box.y + box.height / 2, -38, 12)
   await settle()
  }
  const start = await geometry(node)
  await moveTitle()
  const moved = await geometry(node)
  near(moved.tx, start.tx, 'drag preserves camera')
  near(moved.ty, start.ty, 'drag preserves camera')
  near((moved.x - start.x) * start.zoom, -38, 'drag accounts for zoom', 3)
  near((moved.y - start.y) * start.zoom, 12, 'drag accounts for zoom', 3)
  await win.locator('.vdock-resize').press('ArrowRight')
  await settle()
  const resized = await geometry(node)
  assert(resized.w > moved.w, 'resize grip changes world width')
  await press('Pin window')
  await moveTitle()
  sameLayout(await geometry(node), resized)
  assert(!(await page.evaluate(() => JSON.stringify(localStorage))).includes(marker))
  await load()
  await win.locator('.vc-view-timeline').waitFor()
  await fit()
  assert.equal(await win.getByLabel('Pin window').getAttribute('aria-pressed'), 'true')
  assert.equal(await scope.inputValue(), 'Lights')
  sameLayout(await geometry(node), resized)
  await press('Pin window')

  // Restored nodes can have new IDs. Direct menu choices leave the first one intact.
  const restoredId = await node.getAttribute('data-id')
  for (const action of ['Thread flow', 'Run timeline', 'File activity']) {
   await add('canvas', action)
   assert.equal(await nodes.count(), 2)
   assert.equal(await nodes.first().locator('.vdock-select').inputValue(), 'Lights')
   assert.equal(await scope.inputValue(), '*')
   await close()
   assert.equal(await node.getAttribute('data-id'), restoredId)
  }
  // The wheel zooms the map while the pointer is over a docked chart, too. The scope list keeps the
  // wheel to itself, and so does a window at full size.
  /**
   * @param {Locator} target
   * @param {number} step
   */
  const wheelOver = async (target, step) => {
   const zoom = () => area.locator('.react-flow__viewport').evaluate(el => new DOMMatrixReadOnly(getComputedStyle(el).transform).a)
   const at = await centre(target)
   await page.mouse.move(at.x, at.y)
   const before = await zoom()
   await page.mouse.wheel(0, step)
   await settle()
   return (await zoom()) / before
  }
  await fit()
  const chart = win.locator('.vdock-body')
  assert((await wheelOver(chart, 120)) < 0.95, 'The wheel over a docked visualizer zooms the map out')
  assert((await wheelOver(chart, -120)) > 1.05, 'The wheel over a docked visualizer zooms the map in')
  assert.equal(await wheelOver(scope, 120), 1, 'The wheel over the scope list leaves the map alone')
  await press('Expand window')
  await expanded.waitFor()
  assert.equal(await wheelOver(expanded.locator('.vdock-body'), 120), 1, 'The wheel over a full-size visualizer leaves the map alone')
  await press('Restore window', expanded)
  await expanded.waitFor({state: 'hidden'})
  for (const width of [1366, 1024, 930, 770, 360]) {
   await page.setViewportSize({width, height: width === 1366 ? 768 : 842})
   await fit()
   await checkBounds()
   sameLayout(await geometry(node), resized)
   await press('Expand window')
   await expanded.waitFor()
   assert(await expanded.evaluate(el => !el.closest('.react-flow__viewport')), 'expanded view is independent of map zoom')
   await checkBounds(expanded)
   const [box, pane] = await Promise.all([expanded.boundingBox(), area.boundingBox()])
   assert(box && pane, 'The expanded chart and the map have layout boxes')
   assert(box.width > pane.width * 0.85 && box.height > pane.height * 0.85, 'expanded chart fills the pane')
   for (const name of ['Thread flow', 'Run timeline', 'File activity']) {
    await tab(name, expanded).click()
    assert.equal(await tab(name, expanded).getAttribute('aria-selected'), 'true')
   }
   await press('Restore window', expanded)
   await expanded.waitFor({state: 'hidden'})
   await win.locator('.vc-view-files').waitFor()
   sameLayout(await geometry(node), resized)
  }
  await close()
  assert.equal(await area.locator('.node-activity').count(), 5)

  await page.setViewportSize({width: 1540, height: 960})
  await fit()
  assert.equal(await nodes.count(), 0)
  /** @param {string} view */
  const viewOf = async view => {
   await win.locator('.vc-view-' + view).waitFor()
   await fit()
  }
  // Touch long-press still adds single-thread and blank-canvas visualizers.
  await longPress(page, await centre(area.locator('.step-body[title="Track geometry"]')))
  await choice('Add visualizer')
  await viewOf('flow')
  assert.equal(await scope.inputValue(), 'Track')
  await close()
  const blank = await panePoint(area)
  assert(blank, 'No visible pane for a long press')
  await longPress(page, blank)
  await choice('File activity')
  await viewOf('files')
  assert.equal(await scope.inputValue(), '*')
  await close()
  // A multi-selection menu adds one visualizer for the selected threads.
  await area.locator('.step-body[title="Track geometry"]').click({modifiers: ['Shift']})
  await area.locator('.step-body[title="Lighting and effects"]').click({modifiers: ['Shift']})
  await area.locator('.map-selection button').click()
  await choice('Add visualizer')
  await viewOf('flow')
  assert.equal(await scope.inputValue(), '~')
  assert.equal(await observing.count(), 2)
  await close()
  await area.press('Escape')
  await area.locator('.map-selection').waitFor({state: 'detached'})

  // The coordinator's single action reads "Add visualizer" with a visible
  // "All threads" hint, and its accessible name carries both. It creates
  // exactly one follow-all node beside the coordinator with no submenu,
  // linked from the coordinator and to every shown thread. Asking again
  // reveals the same node.
  const allThreadsItem = 'Add visualizer: All threads'
  const fromHub = area.locator('.react-flow__edge[data-id^="coordinator-all-"]')
  const scopeLabel = () => scope.evaluate(/** @param {HTMLSelectElement} el */ el => el.selectedOptions[0]?.textContent || '')
  const focusedNode = () => page.waitForFunction(() => !!document.activeElement?.closest('.react-flow [data-vdock-window]'))
  await menu(page, 'hub')
  const hubAdd = page.getByRole('menuitem', {name: allThreadsItem, exact: true})
  assert.equal(await hubAdd.getAttribute('class'), 'map-viz-primary')
  assert.equal((await hubAdd.locator('span').innerText()).trim(), 'Add visualizer')
  assert.equal((await hubAdd.locator('kbd').innerText()).trim(), 'All threads')
  assert.equal(await page.getByRole('menuitem', {name: /All threads/}).count(), 1, 'one All threads action, no submenu')
  await choice(allThreadsItem)
  await node.waitFor()
  assert.equal(await page.locator('.orbit-map-menu').count(), 0, 'no intermediate menu')
  await fromHub.waitFor({state: 'attached'})
  await observing.first().waitFor({state: 'attached'})
  await viewOf('flow')
  assert.equal(await nodes.count(), 1)
  const allId = await node.getAttribute('data-id')
  assert.equal(await fromHub.count(), 1)
  assert.equal(await fromHub.getAttribute('data-id'), 'coordinator-all-' + allId)
  assert.equal(await scope.getAttribute('data-follow'), 'all')
  assert.equal(await scope.inputValue(), '*')
  assert.equal(await scopeLabel(), 'All threads · 5')
  assert.equal(await observing.count(), 5)
  const boxes = await worldBoxes(area)
  const own = boxes.find(b => b.id === allId),
   hubBox = boxes.find(b => b.id === 'coordinator')
  assert(own && hubBox, 'All threads and the coordinator are rendered')
  for (const other of boxes)
   if (other !== own) {
    assert(
     own.x >= other.x + other.w || own.x + own.w <= other.x || own.y >= other.y + other.h || own.y + own.h <= other.y,
     'All threads overlaps ' + other.id + ': ' + JSON.stringify({own, other})
    )
   }
  const gap = Math.max(hubBox.x - own.x - own.w, own.x - hubBox.x - hubBox.w, hubBox.y - own.y - own.h, own.y - hubBox.y - hubBox.h)
  assert(gap >= 0 && gap <= 160, 'All threads sits next to the coordinator: ' + gap)
  await page.locator('.react-flow__node-hub .hub').press('Shift+F10')
  await page.getByRole('menuitem').first().waitFor()
  await choice('Run timeline')
  await focusedNode()
  await viewOf('timeline')
  assert.equal(await nodes.count(), 1)
  assert.equal(await node.getAttribute('data-id'), allId)
  await longPress(page, await centre(page.locator('.react-flow__node-hub .hub')))
  await choice(allThreadsItem)
  await focusedNode()
  await settle()
  assert.equal(await nodes.count(), 1)
  assert.equal(await fromHub.count(), 1)
  assert.deepEqual(errors, [], 'All threads never writes to the board')

  // Draggable, with its position saved and restored like other visualizers.
  await fit()
  const placed = await geometry(node)
  await moveTitle()
  const dragged = await geometry(node)
  near((dragged.x - placed.x) * placed.zoom, -38, 'All threads drags', 3)
  await load()
  await node.waitFor()
  await fromHub.waitFor({state: 'attached'})
  await fit()
  assert.equal(await nodes.count(), 1)
  assert.equal(await scope.getAttribute('data-follow'), 'all')
  sameLayout(await geometry(node), dragged)
  await tab('Thread flow').click()
  await viewOf('flow')

  // Hidden counts. The node's own status filter has Reveal on the node; map
  // filters have Reveal on the map. Neither changes the board.
  await scope.selectOption('@Running')
  assert.equal(await scopeLabel(), 'Running threads · 3')
  assert.equal(await win.locator('.vdock-chip').innerText(), '2 hidden')
  await win.locator('.vdock-reveal').click()
  await win.locator('.vdock-chip').waitFor({state: 'detached'})
  assert.equal(await scopeLabel(), 'All threads · 5')
  await area.getByLabel('Filter map by status').selectOption('Running')
  const mapReveal = area.locator('.map-reveal')
  await mapReveal.waitFor()
  const hiddenText = await win.locator('.vdock-chip').innerText()
  assert.match(hiddenText, /^[1-4] hidden$/)
  assert.equal((await mapReveal.locator('span').innerText()).trim(), hiddenText)
  assert.equal(await win.locator('.vdock-reveal').count(), 0)
  await mapReveal.click()
  await win.locator('.vdock-chip').waitFor({state: 'detached'})
  assert.equal(await mapReveal.count(), 0)
  assert.equal(await area.getByLabel('Filter map by status').inputValue(), 'All')
  assert.equal(await scopeLabel(), 'All threads · 5')
  // With the node's own filter and a map search both on, the map's count
  // equals the node's chip. The map's Reveal clears only the map filters.
  await scope.selectOption('@Running')
  await area.getByLabel('Filter by agent, step or path').fill('Track')
  await mapReveal.waitFor()
  const combined = await win.locator('.vdock-chip').innerText()
  assert.match(combined, /^[3-4] hidden$/)
  assert.equal((await mapReveal.locator('span').innerText()).trim(), combined)
  await mapReveal.click()
  await mapReveal.waitFor({state: 'detached'})
  assert.equal(await area.getByLabel('Filter by agent, step or path').inputValue(), '')
  assert.equal(await win.locator('.vdock-chip').innerText(), '2 hidden')
  assert.equal(await scopeLabel(), 'Running threads · 3')
  await win.locator('.vdock-reveal').click()
  await win.locator('.vdock-chip').waitFor({state: 'detached'})
  assert.equal(await scopeLabel(), 'All threads · 5')

  if (!remote) {
   // A new project task joins without interaction. Archived tasks never do.
   /** @type {FixtureBoard} */
   const board = store.db.boards[0]
   board.tasks.push(
    {...makeTask('Telemetry overlay'), id: 'Telemetry', created: Date.now(), profile: 'Frontend', status: 'Planned', depends: []},
    {...makeTask('Retired route'), id: 'Retired', created: Date.now(), profile: 'Developer', status: 'Succeeded', depends: [], archivedAt: Date.now()}
   )
   await push()
   const allNow = await node.getAttribute('data-id')
   await area.locator('.react-flow__edge-observe[data-id="watch-' + allNow + '-Telemetry"]').waitFor({state: 'attached'})
   assert.equal(await scopeLabel(), 'All threads · 6')
   assert.equal(await area.locator('.react-flow__edge-observe[data-id$="-Retired"]').count(), 0, 'archives are never followed')
   assert.equal(await nodes.count(), 1)
   board.tasks = board.tasks.filter(t => !['Telemetry', 'Retired'].includes(t.id))
   await push()
   await area.locator('.react-flow__edge-observe[data-id$="-Telemetry"]').waitFor({state: 'detached'})
   assert.equal(await scopeLabel(), 'All threads · 5')
  }
  await close()
  assert.equal(await fromHub.count(), 0)
  assert.equal(await nodes.count(), 0)
  // Low zoom keeps title and status only, drawn larger. Far zoom keeps the status color only.
  const detail = () => area.getAttribute('data-detail')
  /** @param {string} level */
  const zoomOutTo = async level => {
   for (let i = 0; i < 14 && (await detail()) !== level; i++) {
    await area.locator('.map-tools [title="Zoom out"]').click()
    await settle()
   }
   assert.equal(await detail(), level)
  }
  await zoomOutTo('low')
  assert.equal(await area.locator('.node-activity-spark').first().isVisible(), false)
  const title = area.locator('.step-body[title="Track geometry"] b')
  assert(await title.isVisible())
  assert((await title.evaluate(el => parseFloat(getComputedStyle(el).fontSize))) >= 19, 'larger titles at low zoom')
  await zoomOutTo('far')
  assert.equal(await title.isVisible(), false)
  await fit()
  if (!remote) {
   /** @type {FixtureBoard} */
   const b = store.db.boards[0]
   b.tasks.push(
    ...['group', 'milestone', 'decision', 'note', 'verification'].map(kind => ({
     ...makeTask(kind),
     id: 'Context-' + kind,
     kind,
     status: 'Planned',
     parent: kind === 'note' ? 'Track' : null,
     depends: ['milestone', 'decision'].includes(kind) ? ['Track', 'Layout'] : []
    }))
   )
   for (const t of b.tasks) if (['Track', 'Layout'].includes(t.id)) t.parent = 'Context-group'
   await push()
   // Attached rather than visible: below 50% zoom cards hide their strips.
   await area.locator('.context-activity').nth(3).waitFor({state: 'attached'})
   assert.equal(await area.locator('.node-activity-spark').count(), 6)
   for (const kind of ['group', 'milestone', 'decision', 'note']) {
    const label = await task(kind).locator('.context-activity').getAttribute('aria-label')
    assert(label !== null, kind + ' has no activity label')
    assert.match(label, kind === 'note' ? /Parent.*Running/ : kind === 'group' ? /1 of 2 steps complete, 1 active/ : /1 of 2 prerequisites complete/)
   }
  }
  /**
   * @param {Box | null} a
   * @param {Box | null} b
   */
  const overlaps = (a, b) => !!a && !!b && a.x < b.x + b.width - 1 && a.x + a.width - 1 > b.x && a.y < b.y + b.height - 1 && a.y + a.height - 1 > b.y
  if (!remote) {
   // Coordinator planning status: shown once while a planning turn is live, including before any
   // task exists, outside the transformed graph and clear of map controls, the header switcher
   // and the drawer bar at desktop and phone widths. It disappears when the coordinator is idle.
   /** @type {FixtureBoard} */
   const b = store.db.boards[0],
    kept = {tasks: b.tasks, runs: b.runs}
   const planning = page.locator('.planning-status')
   assert.equal(await planning.count(), 0)
   b.tasks = []
   b.runs = [
    {
     id: 'plan-turn',
     role: 'Coordinator',
     profile: 'Coordinator',
     conversationTurn: true,
     live: true,
     status: 'Running',
     phase: 'Planning',
     time: Date.now() - 4000,
     created: Date.now() - 4000,
     model: 'gpt-6.3-astra',
     effort: 'low',
     approvals: [],
     attempt: 1
    }
   ]
   await push()
   await planning.waitFor()
   assert.equal(await page.locator('.step-body').count(), 0, 'no task exists yet')
   assert.equal(await planning.count(), 1, 'exactly one planning status')
   assert.equal(await page.locator('.react-flow .planning-status').count(), 0, 'outside the transformed graph')
   assert.match(await planning.innerText(), /Coordinator planning/)
   for (const size of [
    {width: 1540, height: 960},
    {width: 360, height: 842},
    {width: 390, height: 820}
   ]) {
    await page.setViewportSize(size)
    await settle()
    assert(await planning.isVisible(), 'planning status visible at ' + size.width)
    // The collapsed Activity bar, with its accessible summary, stays fully on screen beside it.
    const bar = await page.locator('.map-column>.activity-drawer .nx-activity-bar').evaluate(el => {
     const r = el.getBoundingClientRect()
     return {top: r.top, bottom: r.bottom, height: r.height, view: innerHeight, label: el.getAttribute('aria-label') || ''}
    })
    assert(
     bar.top >= 0 && bar.bottom <= bar.view + 1 && bar.height <= 40 && bar.label.length > 0,
     'Activity bar fully on screen at ' + size.width + 'x' + size.height + ': ' + JSON.stringify(bar)
    )
    assert.equal(await planning.count(), 1)
    const box = await planning.boundingBox()
    const controls = await page
     .locator(
      '.map-tools,.map-tools button,.map-bar .view-switcher,.map-bar button,.map-column>.activity-drawer .nx-activity-bar,.flow-area .react-flow__panel'
     )
     .evaluateAll(list =>
      list
       .map(el => {
        const r = el.getBoundingClientRect()
        return {x: r.x, y: r.y, width: r.width, height: r.height, name: el.className}
       })
       .filter(r => r.width && r.height)
     )
    assert(controls.length >= 3, 'controls measured at ' + size.width)
    for (const control of controls) assert(!overlaps(box, control), 'planning status overlaps ' + control.name + ' at ' + size.width)
    assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 2), 'no page overflow at ' + size.width)
   }
   await page.setViewportSize({width: 1540, height: 960})
   b.runs = []
   await push()
   await planning.waitFor({state: 'detached'})
   assert.equal(await page.locator('.map-planning:not(:empty)').count(), 0, 'nothing left while idle')
   b.tasks = kept.tasks
   b.runs = kept.runs
   await push()
   await page.locator('.step-body[title="Track geometry"]').waitFor()
   assert.equal(await planning.count(), 0)
  } else {
   // Planning-only Studio project (no verification command): every role entry point in the Agents
   // tab (click, Enter, Space, a real pointer drag onto a task card and the drawer's Assign) shows
   // the verification hint and never opens the Assign agent dialog. Any write would fail `errors`.
   store.db.boards[0].check = ''
   await load()
   const hint = (await page.locator('.planning-notice .space').innerText()).trim()
   assert.ok(hint)
   const deploy = page.locator('dialog#deploy')
   /** @param {string} how */
   const notice = async how => {
    const toast = page.locator('.toast2').filter({hasText: hint})
    await toast.waitFor()
    assert.equal(await deploy.count(), 0, how + ' never opens the Assign agent dialog')
    await toast.click()
    await toast.waitFor({state: 'detached'})
   }
   assert.equal(await bar.getAttribute('aria-expanded'), 'false')
   await bar.click()
   await drawer.getByRole('tab', {name: 'Agents', exact: true}).click()
   const handle = drawer.getByRole('separator', {name: 'Resize activity drawer'})
   await handle.press('PageDown')
   await handle.press('PageDown')
   await drawer.locator('.nx-activity-search input').fill('Developer')
   const row = drawer.locator('.nx-activity-agent').filter({has: page.locator('.nx-activity-drag b', {hasText: /^Developer$/})})
   const role = row.locator('button.nx-activity-drag')
   await role.scrollIntoViewIfNeeded()
   await role.click()
   await notice('click')
   for (const key of ['Enter', 'Space']) {
    await role.focus()
    await role.press(key)
    await notice(key)
   }
   const target = page.locator('.step-body[title="Final integration"]')
   assert(
    await target.evaluate(el => {
     const r = el.getBoundingClientRect(),
      hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)
     return !!hit && el.contains(hit)
    }),
    'Final integration is not covered by the open drawer'
   )
   await role.dragTo(target)
   await notice('drop')
   await row.locator('select').selectOption({label: 'Final integration'})
   await row.getByRole('button', {name: 'Assign', exact: true}).click()
   await notice('Assign')
   await drawer.locator('.nx-activity-search input').fill('')
   await bar.click()
   assert.equal(await bar.getAttribute('aria-expanded'), 'false')
   store.db.boards[0].check = 'fixture'
  }
  assert.deepEqual(errors, [])
  console.log(
   'PASS',
   remote ? 'Remote' : 'This PC',
   'graph visualizers, scoped edges, focus, camera, drag, pin, resize, persistence, expanded charts and small screens'
  )
 } finally {
  await context.close()
 }
}

// Optional release checks reuse the same in-memory board and isolated transports.
/** @param {Browser} browser */
async function scaleSmoke(browser) {
 {
  const remote = false
  const {page, context, errors, store, push} = await setup(browser, remote)
  page.setDefaultTimeout(15500)
  try {
   /** @type {FixtureBoard} */
   const b = store.db.boards[0],
    now = Date.now(),
    base = b.tasks[1],
    run = b.runs[0],
    event = b.events[0]
   assert('tokens' in run, 'The fixture starts with worker runs')
   b.tasks = Array.from({length: 144}, (_, i) => ({
    ...base,
    id: 'g' + i,
    title: 'Step ' + (i + 1),
    status: i < 12 ? 'Running' : 'Planned',
    depends: i >= 12 ? ['g' + (i - 12)] : []
   }))
   Object.assign(b.tasks[142], {title: 'Polish the levels', kind: 'group'})
   Object.assign(b.tasks[143], {title: 'First playable level', kind: 'milestone'})
   b.runs = Array.from({length: 12}, (_, i) => ({...run, task: 'g' + i, id: 'r' + i}))
   b.events = Array.from({length: 360}, (_, i) => ({...event, run: 'r' + (i % 12), task: 'g' + (i % 12), seq: 360 - i, time: now - i * 1000}))
   const start = Date.now()
   await push()
   await page.waitForFunction(() => document.querySelectorAll('.react-flow__node').length >= 145)
   await page.waitForFunction(() => document.querySelectorAll('.react-flow__edge').length >= 144)
   await page.evaluate(/** @returns {Promise<void>} */ () => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(() => r()))))
   console.log('144 tasks, 12 agents, 360 events: first render', Date.now() - start, 'ms including payload, layout and test transport')
   const count = await page.locator('.react-flow__node').count()
   const first = await page.locator('.react-flow__node').first().elementHandle()
   for (let i = 0; i < 8; i++) {
    b.runs[i].tokens += 77
    await push()
   }
   await page.waitForTimeout(500)
   assert.ok(await first.evaluate(el => el.isConnected))
   assert.equal(await page.locator('.react-flow__node').count(), count)
   await farZoomSmoke(page)
   await page.getByText('Chat', {exact: true}).first().click()
   await page.getByText('Map', {exact: true}).first().click()
   await page.waitForFunction(() => document.querySelectorAll('.react-flow__node').length >= 145)
   assert.deepEqual(errors, [])
   console.log('passed live updates, node retention and return to Map')
  } finally {
   await context.close()
  }
 }
}

// Wheels out over a large map until the zoom stops, and back in. Far out, tasks are plain blocks in
// their status color, groups and milestones keep a title one can read, and the globe is three times
// its size. The frames of the whole sweep are timed, because every step restyles the map.
/** @param {Page} page */
async function farZoomSmoke(page) {
 const look = () =>
  page.evaluate(() => {
   /** @param {string} selector */
   const find = selector => {
    const el = document.querySelector(selector)
    if (!el) throw Error('Missing on the map: ' + selector)
    return el
   }
   const zoom = new DOMMatrixReadOnly(getComputedStyle(find('.react-flow__viewport')).transform).a
   /** @param {string} title */
   const card = title => {
    const body = find('.step-body[title="' + title + '"]')
    const step = body.closest('.step')
    const text = body.querySelector('b')
    if (!step || !text) throw Error('Missing card: ' + title)
    const style = getComputedStyle(text)
    return {
     fill: getComputedStyle(step).backgroundColor,
     // The height of the letters on the screen, or 0 while the title is not drawn.
     letters: style.display === 'none' ? 0 : parseFloat(style.fontSize) * zoom,
     whole: text.scrollWidth <= text.clientWidth + 1
    }
   }
   return {
    zoom,
    detail: find('.orbit-map').getAttribute('data-detail'),
    globe: find('.hub').getBoundingClientRect().width,
    running: card('Step 1'),
    planned: card('Step 140'),
    group: card('Polish the levels'),
    milestone: card('First playable level')
   }
  })
 const settle = () => page.evaluate(/** @returns {Promise<void>} */ () => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(() => r()))))
 /** @param {number} step */
 const wheel = async step => {
  let zoom = (await look()).zoom
  for (let i = 0; i < 60; i++) {
   await page.mouse.wheel(0, step)
   await settle()
   const next = (await look()).zoom
   if (next === zoom) return
   zoom = next
  }
  throw Error('The zoom never stops')
 }
 const area = await page.locator('.react-flow__pane').boundingBox()
 assert.ok(area)
 await page.mouse.move(area.x + area.width / 2, area.y + 24)
 await page.evaluate(() => {
  /** @type {Window & {frameTimes?: number[]}} */
  const hooks = window
  /** @type {number[]} */
  const frames = []
  hooks.frameTimes = frames
  let last = performance.now()
  requestAnimationFrame(function tick(now) {
   if (hooks.frameTimes !== frames) return
   frames.push(now - last)
   last = now
   requestAnimationFrame(tick)
  })
 })
 await wheel(-240)
 const near = await look()
 assert.ok(Math.abs(near.zoom - 2.25) < 0.001, 'Closest zoom: ' + near.zoom)
 assert.equal(near.detail, 'full')
 assert.ok(Math.abs(near.globe - 248 * near.zoom) < 1, 'The globe keeps its size up close: ' + near.globe)
 await wheel(240)
 const far = await look()
 assert.ok(far.zoom <= 0.031, 'Farthest zoom: ' + far.zoom)
 assert.equal(far.detail, 'far')
 assert.ok(far.globe >= 248 * far.zoom * 2.9, 'The globe grows on the far map: ' + far.globe + ' px at ' + far.zoom)
 assert.equal(far.running.letters + far.planned.letters, 0, 'Tasks show no title from far away')
 assert.notEqual(far.running.fill, far.planned.fill, 'Tasks show their status color')
 assert.notEqual(far.running.fill, 'rgba(0, 0, 0, 0)')
 for (const card of [far.group, far.milestone]) assert.ok(card.letters >= 10 && card.whole, 'Groups and milestones stay readable: ' + JSON.stringify(card))
 const frames = await page.evaluate(() => {
  /** @type {Window & {frameTimes?: number[]}} */
  const hooks = window
  const frames = hooks.frameTimes ?? []
  hooks.frameTimes = undefined
  return frames.sort((a, b) => a - b)
 })
 const typical = frames[Math.floor(frames.length / 2)],
  slow = frames[Math.floor(frames.length * 0.95)]
 assert.ok(typical < 100, 'Zooming over the whole range stutters: ' + typical + ' ms per frame')
 console.log('zoom from 225% to 3%:', frames.length, 'frames,', typical.toFixed(1), 'ms typical,', slow.toFixed(1), 'ms for the slowest 5%')
 // On a phone the fitted map is far out, so the globe is larger than its place. It still stays clear of the edges.
 const size = page.viewportSize()
 assert.ok(size)
 await page.setViewportSize({width: 360, height: 800})
 await page.getByTitle('Fit map').click()
 await settle()
 const room = await page.evaluate(() => {
  const map = document.querySelector('.react-flow__pane')?.getBoundingClientRect(),
   globe = document.querySelector('.orb')?.getBoundingClientRect()
  return map && globe ? {left: globe.left - map.left, right: map.right - globe.right, width: globe.width} : null
 })
 assert.ok(room && room.left >= 8 && room.right >= 8, 'The globe is clear of the edges on a phone: ' + JSON.stringify(room))
 await page.setViewportSize(size)
 await page.getByTitle('Fit map').click()
 await settle()
}

/** @param {Browser} browser */
async function historyWindowSmoke(browser) {
 const {page, context, errors, store, push} = await setup(browser, false)
 page.setDefaultTimeout(10500)
 /** @type {FixtureBoard} */
 const b = store.db.boards[0]
 b.chat = Array.from({length: 325}, (_, i) => ({who: 'Coordinator', text: 'Turn ' + (i + 1), time: Date.now() - (325 - i) * 4000}))
 try {
  const prev = [...b.tasks]
  b.tasks = prev.slice(0, 2)
  await push()
  await page.waitForFunction(() => document.querySelectorAll('.react-flow__node').length === 3)
  b.tasks = prev
  await push()
  await page.locator('.step-body[title="Lighting and effects"]').waitFor()
  await page.locator('.step-body[title="Lighting and effects"]').click({button: 'right'})
  await page.getByText('Add visualizer', {exact: true}).first().waitFor()
  await page.keyboard.press('Escape')
  console.log('Passed task removal and re-add with a working context menu')
  await page.getByText('Chat', {exact: true}).first().click()
  /** @param {number} n */
  const check = async n => await page.waitForFunction(n => document.querySelectorAll('.cf-message').length === n, n)
  await check(120)
  await page.locator('.cf-earlier').click()
  await check(220)
  await page.getByRole('button', {name: 'Search conversation', exact: true}).click()
  const input = page.getByRole('searchbox', {name: 'Search this conversation', exact: true})
  await input.fill('Turn 325')
  await check(1)
  await input.fill('')
  await check(120)
  await page.getByText('Turn 325', {exact: true}).waitFor()
  assert.deepEqual(errors, [])
  console.log('Passed 325-message conversation with 120 rendered, 220 expanded, 1 search result and 120 after reset')
 } finally {
  await context.close()
 }
}

/** @param {Browser} browser */
async function chunkRecoverySmoke(browser) {
 for (const remote of [false, true]) {
  const {page, context, errors} = await setup(browser, remote)
  page.setDefaultTimeout(15500)
  try {
   await page.locator('.rail [data-section="settings"]').click()
   await page.locator('#tab-help').waitFor()
   let blocked = 0,
    offline = true
   await page.route(/\/assets\/Tutorial[^/]*\.js$/, route => {
    blocked++
    if (offline) {
     return route.abort('failed')
    }
    return route.fallback()
   })
   await page.locator('#tab-help').click()
   const retry = page.getByRole('button', {name: /retry|try again/i}).first()
   await retry.waitFor({timeout: 5000})
   await page.getByRole('button', {name: 'Copy error'}).first().waitFor()
   offline = false
   await retry.click()
   await page.locator('#tutorial-open').waitFor()
   assert.ok(blocked >= 2, 'the failed request was retried after reconnecting')
   assert.deepEqual(errors, [])
   console.log(remote ? 'Remote' : 'This PC', 'recovered from interrupted Help download without reloading')
  } finally {
   await context.close()
  }
 }
}

const browser = await chromium.launch({channel: 'msedge', headless: true, args: ['--mute-audio']})
try {
 if (process.argv.includes('--scale')) {
  await scaleSmoke(browser)
  await historyWindowSmoke(browser)
  await chunkRecoverySmoke(browser)
 } else {
  await verify(browser, false)
  await verify(browser, true)
 }
} finally {
 await browser.close()
}
