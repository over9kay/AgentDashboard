import {copyEngine} from './tests/copy-engine.mjs'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {spawn, execFileSync} from 'node:child_process'
import {randomUUID} from 'node:crypto'
import assert from 'node:assert/strict'
import {setTimeout as wait} from 'node:timers/promises'
import {prepare, integrate} from './engine/git/git2.ts'
import {DatabaseSync} from 'node:sqlite'
/** @typedef {import('./engine/git/git2.ts').IntegrationOptions} IntegrationOptions */
/**
 * A builder run that prepare() and integrate() complete in place.
 * @typedef {{id: string, dir?: string, merge?: string, cleaned?: boolean}} BuilderRun
 */
/** @typedef {{id: string, title: string}} SavedTask */
/**
 * The saved run fields this script reads.
 * @typedef {object} SavedRun
 * @property {string} id
 * @property {string} [task]
 * @property {string} [role]
 * @property {string} [profile]
 * @property {string} [phase]
 * @property {string} [status]
 * @property {boolean} [live]
 * @property {string} [model]
 * @property {string} [effort]
 * @property {unknown[]} [approvals]
 * @property {string} [result]
 * @property {string} [action]
 * @property {string} [checkStatus]
 * @property {string} [reviewStatus]
 * @property {string} [dir] Builder worktree, set once prepare() runs.
 * @property {string} [base]
 * @property {string} [commit]
 * @property {string} [merge]
 * @property {boolean} [cleaned]
 * @property {string} [files] Changed files, one per line.
 * @property {number} [time] Start time.
 * @property {number | null} [finished] End time. Null while the run is active.
 */
/**
 * The first board of the saved workspace document, limited to the fields this script reads.
 * @typedef {object} SavedBoard
 * @property {string} mode
 * @property {string[]} auto
 * @property {SavedTask[]} tasks
 * @property {SavedRun[]} runs
 */
/** @type {IntegrationOptions} */
const direct = {mode: 'direct', check: '', log: () => {}}
const gitOnly = process.argv.includes('--git-only')
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'orbit-test-'))
console.log(tmp)
const root = path.join(tmp, 'Kugelbrause'),
 app = path.join(tmp, 'AgentDashboard')
fs.mkdirSync(root)
fs.mkdirSync(app)
fs.symlinkSync(path.resolve('node_modules'), path.join(app, 'node_modules'), 'junction')
/** @param {...string} args */
function git(...args) {
 return execFileSync('git.exe', args, {cwd: root, windowsHide: true, encoding: 'utf8'}).trim()
}
git('init', '-b', 'main')
const names = ['alpha', 'beta']
const suffix = gitOnly ? 'verified' : randomUUID().slice(0, 8)
for (const x of [...names, 'conflict']) fs.writeFileSync(path.join(root, x + '.txt'), 'initial-' + suffix + '\n')
git('add', '.')
git('commit', '-m', 'Fixture')
copyEngine(app)
fs.cpSync(process.env.ORBIT_TEST_DIST || 'dist', path.join(app, 'dist'), {recursive: true})
const server = spawn(process.execPath, ['server.mjs'], {
 cwd: app,
 env: {...process.env, ORBIT_PORT: '14782'},
 windowsHide: true,
 stdio: ['ignore', 'pipe', 'inherit']
})
const origin = 'http://127.0.0.1:14782'
/** @type {DatabaseSync | undefined} */
let sql
/** @returns {SavedBoard} */
const board = () => {
 const doc = sql?.prepare('SELECT doc FROM workspace WHERE id=1').get()?.doc
 if (typeof doc !== 'string') throw Error('The saved workspace document is unavailable')
 return JSON.parse(doc).boards[0]
}
let browser
try {
 await new Promise((ok, fail) => {
  server.stdout.once('data', ok)
  server.once('exit', () => fail(Error('Server unavailable')))
 })
 if (process.argv.includes('--workflow')) {
  const {chromium} = await import('playwright-core')
  browser = await chromium.launch({channel: 'msedge', headless: true})
  const page = await browser.newPage({viewport: {width: 1440, height: 940}})
  page.setDefaultTimeout(20000)
  page.on('pageerror', console.error)
  page.on('dialog', d => d.accept())
  page.on('response', async r => {
   if (r.status() >= 400) console.error(r.status(), await r.text())
  })
  await page.goto(origin)
  sql = new DatabaseSync(path.join(app, '.state-orbit.sqlite'), {readOnly: true})
  /**
   * @param {string} section
   * @param {string} view
   */
  async function go(section, view) {
   await page.click('.rail [data-section="' + section + '"]')
   await page.click('#tab-' + view)
   await page.locator('#tab-' + view + '[aria-selected="true"]').waitFor()
  }
  /** @param {string} name */
  const btn = name => page.getByRole('button', {name, exact: true})
  /**
   * @param {IntegrationOptions['mode']} mode
   * @param {string} cmd
   */
  async function configure(mode, cmd) {
   await go('settings', 'settings')
   await page.selectOption('#execution select[name=mode]', mode)
   await page.fill('#execution input[name=check]', cmd)
   await page.fill('#execution input[name=retries]', '0')
   await page.click('#execution .primary')
   await page.getByText('Execution settings saved').waitFor()
   assert.equal(board().mode, mode)
   await go('mission', 'map')
  }
  await configure('verified', 'findstr approved- alpha.txt')
  await page.click('#tab-chat')
  await page.fill(
   '#message',
   'Create exactly one Developer task. Replace the word initial in alpha.txt with approved, preserving the hyphen and suffix. Use simple Get-Content and Set-Content commands. No other changes. No extra tasks.'
  )
  await page.getByRole('checkbox', {name: 'Start proposed tasks automatically'}).check()
  const [submitted] = await Promise.all([
   page.waitForResponse(r => r.url() === origin + '/api' && r.request().postDataJSON().op === 'chat'),
   btn('Send message').click()
  ])
  assert.ok(submitted.ok())
  assert.equal(submitted.request().postDataJSON().auto, true)
  await page.click('#tab-map')
  await page.waitForFunction(() => document.querySelectorAll('#runs .run').length > 0)
  for (let i = 0; i < 240; i++) {
   const state = board()
   if (!state.runs.some(r => r.live) && !state.auto.length) break
   if (i % 10 === 0) console.log(state.runs.map(r => [r.profile, r.phase, r.approvals?.length]))
   await wait(1000)
  }
  const state = board()
  console.log(state.runs.map(r => [r.profile, r.status, r.result?.slice(-500)]))
  const builder = state.runs.find(r => r.role === 'Builder')
  assert.equal(state.tasks.length, 1)
  if (!builder) throw Error('No Builder run was saved')
  assert.equal(builder.checkStatus, 'passed')
  assert.equal(builder.reviewStatus, 'passed')
  assert.equal(builder.merge, git('rev-parse', 'HEAD'))
  assert.equal(fs.readFileSync(path.join(root, 'alpha.txt'), 'utf8').trim(), 'approved-' + suffix)
  await configure('manual', '')
  await page.locator('#runs .run').filter({hasText: 'Developer'}).first().click()
  await btn('Changes').click()
  await page.waitForSelector('.rv-gutter')
  await page.screenshot({path: '.state-review.png', fullPage: true})
  await btn('Prepare rollback').click()
  await page.waitForFunction(() => document.querySelector('#run-detail')?.textContent.includes('Awaiting approval'))
  await btn('Changes').click()
  await btn('Approve and merge').click()
  for (let i = 0; i < 60 && !board().runs[0].merge; i++) await wait(500)
  assert(board().runs[0].merge)
  assert.equal(fs.readFileSync(path.join(root, 'alpha.txt'), 'utf8').trim(), 'initial-' + suffix)
  assert.equal(git('status', '--porcelain'), '')
  console.log('PASS coordinator -> verified candidate -> independent review -> auto merge -> manual rollback')
 } else {
  if (gitOnly) {
   const runs = await Promise.all(
    ['alpha', 'beta'].map(async x => {
     /** @type {BuilderRun} */
     const r = {id: randomUUID()}
     fs.writeFileSync(path.join(await prepare(root, r), x + '.txt'), x + '-verified\n')
     return r
    })
   )
   for (const r of runs) {
    await integrate(root, r, direct)
    assert(r.merge && r.cleaned)
   }
  } else {
   const {chromium} = await import('playwright-core')
   browser = await chromium.launch({channel: 'msedge', headless: true})
   const page = await browser.newPage({viewport: {width: 1440, height: 940}})
   sql = new DatabaseSync(path.join(app, '.state-orbit.sqlite'), {readOnly: true})
   page.setDefaultTimeout(25000)
   page.on('pageerror', console.error)
   await page.goto(origin)
   await page.waitForSelector('#model')
   assert.equal(await page.inputValue('#model'), 'gpt-6.3-astra')
   assert.equal(await page.inputValue('#effort'), 'low')
   for (const x of names) {
    await page.click('header [data-op=new]')
    await page.fill('#title', 'Edit ' + x + '.txt')
    await page.fill(
     '#detail',
     'Read ' +
      x +
      '.txt in this worktree. Replace only the word initial with ' +
      x +
      '. Preserve the hyphen and unique suffix. For this concurrency test, after saving wait 15 seconds with Start-Sleep, then verify by reading the changed file. Edit no other files. Do not commit.'
    )
    await page.click('#editor .primary')
    await page.locator('#modal').waitFor({state: 'hidden'})
   }
   page.once('dialog', d => (d.message().startsWith('Run independent') ? d.accept() : d.dismiss()))
   await page.getByRole('button', {name: 'Run parallel'}).click()
   await page.waitForFunction(() => document.querySelectorAll('#runs .run').length === 2)
   const runs = board().runs
   assert.equal(runs.length, 2)
   assert(runs.every(r => r.live && r.effort === 'low' && r.model === 'gpt-6.3-astra'))
   console.log(
    'Concurrent builders',
    runs.map(r => r.id)
   )
   let simultaneous = false
   for (let i = 0; i < 1200; i++) {
    const state = board()
    if (!state.runs.some(r => r.live)) break
    if (!simultaneous && state.runs.every(r => r.live && r.dir)) {
     const edited = state.runs.every(r => {
      if (!r.dir) return false
      const task = state.tasks.find(t => t.id === r.task)
      if (!task) throw Error('No saved task for run ' + r.id)
      const filename = task.title.slice(5)
      try {
       return fs.readFileSync(path.join(r.dir, filename), 'utf8').trim() === filename.split('.')[0] + '-' + suffix
      } catch (e) {
       const code = typeof e === 'object' && e !== null && 'code' in e ? e.code : undefined
       if (code === 'ENOENT' || code === 'EBUSY') return false
       throw e
      }
     })
     if (edited && board().runs.every(r => r.live)) {
      simultaneous = true
      console.log(new Date().toISOString(), 'Both edited worktrees observed while both builders were active')
      await page.screenshot({path: '.state-parallel.png', fullPage: true})
     }
    }
    await wait(250)
   }
   const state = board()
   for (const r of state.runs) console.log(r.status, r.result || r.action)
   assert(state.runs.every(r => r.status === 'Succeeded' && r.merge && r.cleaned))
   assert.notEqual(state.runs[0].dir, state.runs[1].dir)
   assert.equal(state.runs[0].base, state.runs[1].base)
   assert(simultaneous, 'No concurrent edits observed before the first merge')
   assert(Math.min(...state.runs.map(r => Number(r.finished))) > Math.max(...state.runs.map(r => Number(r.time))))
   assert.deepEqual(state.runs.map(r => r.files).sort(), ['alpha.txt', 'beta.txt'])
   for (const r of state.runs) {
    assert.equal(git('rev-parse', r.commit + '^'), r.base)
    assert.equal(git('rev-parse', r.merge + '^2'), r.commit)
    if (r.dir === undefined) throw Error('Run ' + r.id + ' saved no builder worktree')
    assert(!fs.existsSync(r.dir))
   }
   await page.waitForFunction(() => {
    const stats = document.querySelector('#stats')
    if (!stats) throw Error('#stats is missing')
    return stats.textContent === '2 / 2 completed'
   })
   await page.screenshot({path: '.state-merged.png', fullPage: true})
  }
  for (const x of names) assert.equal(fs.readFileSync(path.join(root, x + '.txt'), 'utf8').trim(), x + '-' + suffix)
  assert.equal(git('rev-list', '--count', '--merges', 'HEAD'), '2')
  assert.equal(git('status', '--porcelain'), '')
  console.log(git('log', '--graph', '--oneline'))
  /** @type {BuilderRun} */
  const a = {id: randomUUID()}
  /** @type {BuilderRun} */
  const b = {id: randomUUID()}
  for (const r of [a, b]) fs.writeFileSync(path.join(await prepare(root, r), 'conflict.txt'), r.id + '\n')
  await integrate(root, a, direct)
  const before = git('rev-parse', 'HEAD')
  await assert.rejects(() => integrate(root, b, direct), /conflict/i)
  assert.equal(before, git('rev-parse', 'HEAD'))
  assert.equal(git('status', '--porcelain'), '')
  if (b.dir === undefined) throw Error('prepare() did not record the builder worktree')
  assert.equal(fs.readFileSync(path.join(b.dir, 'conflict.txt'), 'utf8').trim(), b.id)
  git('worktree', 'remove', b.dir)
  console.log('Conflict isolated, original clean. PASS')
 }
} finally {
 sql?.close()
 await browser?.close()
 server.kill()
}
