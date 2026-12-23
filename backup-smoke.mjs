import {copyEngine} from './tests/copy-engine.mjs'
// Real loopback UI, simulated cloud CLI, dedicated Windows key, disposable Nexus DB.
// No owner files, cloud sessions, system notifications, or live database restores.
import {strict as assert} from 'node:assert'
import {fork, execFileSync} from 'node:child_process'
import {once} from 'node:events'
import os from 'node:os'
import fs from 'node:fs'
import path from 'node:path'
import {gunzipSync} from 'node:zlib'
import {chromium} from 'playwright-core'
import {DatabaseSync} from 'node:sqlite'
import {html, assets} from './.state-cloud/orbit-bundle.js'
import {backupStatus} from './backup/dashboard.mjs'

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'nx-recovery-ui-'))
const app = path.join(tmp, 'Test'),
 home = path.join(tmp, 'NexusBackup'),
 local = path.join(tmp, 'local')
const cli = path.join(home, 'node_modules', 'cf', 'bin', 'cf')
const port = '16781',
 origin = 'http://127.0.0.1:' + port
/**
 * The server from the latest launch(). The finally block clears it, so stopping that server does not start another.
 * @type {import('node:child_process').ChildProcess | null | undefined}
 */
let child
let browser
/** @type {string[]} */
let errors = []
/** @param {string} name */
const state = name => path.join(home, name)
/** @param {Record<string, unknown>} data Fields merged over the default backup request. */
const request = async data => {
 const r = await fetch(origin + '/api', {
  method: 'POST',
  headers: {origin, 'content-type': 'application/json'},
  body: JSON.stringify({op: 'backup', board: 'Test', ...data})
 })
 return r.json()
}
/** @param {Record<string, unknown>} data Message for the server's test hook. */
async function rpc(data) {
 if (!child) throw Error('Nexus server is not running')
 const p = once(child, 'message')
 child.send(data)
 return (await p)[0]
}
/** @returns {import('node:child_process').ChildProcess} The new server. Callers store it in child. */
function launch() {
 const s = fork('server.mjs', [], {cwd: app, windowsHide: true, silent: true, env: {...process.env, ORBIT_PORT: port, LOCALAPPDATA: tmp}})
 // silent: true pipes the server's output.
 if (!s.stderr) throw Error('Nexus server output is not piped')
 s.stderr.on('data', v => process.stderr.write(v))
 s.on('exit', code => {
  if (child === s && code === 0) child = launch()
 })
 return s
}
/** @param {import('playwright-core').Page} page */
async function settings(page) {
 await page.locator('.rail [data-section="settings"]').click()
 await page.locator('#tab-backups').click()
 await page.locator('.bk-summary').waitFor()
}
try {
 for (const d of [app, home, local, path.dirname(cli)]) fs.mkdirSync(d, {recursive: true})
 fs.writeFileSync(state('automatic-success.json'), '{}')
 const old = backupStatus(home, false, Date.now() + 70 * 60000)
 assert.ok(old.stale && old.warning)
 fs.writeFileSync(state('automatic-failure.json'), '{}')
 assert.ok(backupStatus(home).failedAt)
 copyEngine(app)
 for (const [src, dest] of [
  ['backup', 'backup'],
  [process.env.ORBIT_TEST_DIST || 'dist', 'dist'],
  ['node_modules/ws', 'node_modules/ws']
 ])
  fs.cpSync(src, path.join(app, dest), {recursive: true})
 fs.writeFileSync(
  path.join(app, '.state.json'),
  JSON.stringify({boards: [{name: 'Test', root: app, ownerProject: {name: 'Test', root: app}, chat: [{who: 'You', text: 'Original saved conversation'}]}]})
 )
 const server = path.join(app, 'server.mjs')
 const code = fs
  .readFileSync(server, 'utf8')
  .replace(/^const installed\s*=.*$/m, 'const installed=true')
  .replace(/if\s*\(installed\)\s*remote\s*=\s*startRemote\(store,\s*engine\)/, '// fixture has no relay')
 assert.match(code, /^const installed=true$/m)
 assert.doesNotMatch(code, /\bstartRemote\s*\(/)
 fs.writeFileSync(
  server,
  code +
   '\nimport {remoteRequest} from "./integrations/remote/remote-bridge.mjs"\n' +
   'process.on("message",async m=>{if(m.busy!==undefined){store.db.boards[0].auto=m.busy?["paused"]:[];store.db.boards[0].paused=m.busy;store.flush();return process.send(true)}process.send(await remoteRequest(store,engine,m))})'
 )
 const keyId = execFileSync(
  'powershell.exe',
  [
   '-NoProfile',
   '-NonInteractive',
   '-Command',
   "$ErrorActionPreference='Stop';Add-Type -AssemblyName System.Security;$k=New-Object byte[] 32;[Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($k);[IO.File]::WriteAllBytes((Join-Path $PWD 'backup.dpapi'),[Security.Cryptography.ProtectedData]::Protect($k,$null,'CurrentUser'));[BitConverter]::ToString([Security.Cryptography.SHA256]::Create().ComputeHash($k)).Replace('-','').ToLowerInvariant()"
  ],
  {cwd: home, encoding: 'utf8', windowsHide: true}
 ).trim()
 fs.writeFileSync(state('host.json'), JSON.stringify({cli, account: '1'.repeat(32), namespace: '2'.repeat(32), keyId, local, source: app, recovery: home}))
 // This CLI only handles the synthetic archives in this temp folder.
 fs.writeFileSync(
  cli,
  [
   'const fs=require("node:fs"),path=require("node:path"),args=process.argv.slice(2);',
   'const dir=path.resolve(__dirname,"../../.."),f=path.join(dir,args[3]);',
   'if(fs.existsSync(path.join(dir,"offline")))process.exit(1);',
   'if(args[2]==="list")console.log(JSON.stringify(fs.readdirSync(dir).filter(n=>n.endsWith(".nxb")).map(name=>({name}))));',
   'else if(args[2]==="put")fs.copyFileSync(args[args.indexOf("--file")+1],f);',
   'else if(args[2]==="get")console.log(fs.readFileSync(f,"utf8"));else process.exit(1)'
  ].join('\n')
 )
 child = launch()
 if (!child.stdout) throw Error('Nexus server output is not piped')
 await once(child.stdout, 'data')
 browser = await chromium.launch({channel: 'msedge', headless: true})
 const page = await browser.newPage({viewport: {width: 1360, height: 840}})
 page.setDefaultTimeout(25000)
 page.on('pageerror', err => errors.push(err.message))
 await page.goto(origin)
 await page.getByRole('button', {name: 'View backups'}).click()
 await page.getByText('Automatic backup failed', {exact: true}).waitFor()
 fs.unlinkSync(state('automatic-failure.json'))
 await page.getByText('Awaiting first backup', {exact: true}).waitFor()
 const make = page.getByRole('button', {name: 'Back up now'})
 await make.click()
 await page.locator('.bk-points li').first().waitFor()
 await page.getByText('Backups up to date').waitFor()
 const first = (await request({action: 'list'})).items[0]
 assert.ok(first.local && first.cloud)
 const id = first.id
 const file = fs.readdirSync(local).find(n => n.endsWith('.nxb'))
 assert.ok(file)
 assert.ok((await request({action: 'preview', id, file: 'unrelated'})).error)
 assert.ok((await request({action: 'restore', id, token: 'missing', confirm: 'RESTORE'})).error)
 assert.ok((await rpc({op: 'backup', action: 'restore', board: 'Test', id})).error)
 const db = new DatabaseSync(path.join(app, '.state-orbit.sqlite'), {readOnly: true})
 // String() is the conversion JSON.parse applies itself to a missing or non-text value.
 const count = () => JSON.parse(String(db.prepare('SELECT doc FROM workspace').get()?.doc)).boards[0].tasks.length
 assert.equal(count(), 0)
 const change = await request({op: 'add', title: 'Newer task', profile: 'Developer', detail: 'Changed', scope: '', criteria: '', priority: 0, depends: []})
 assert.ok(change.id, JSON.stringify(change))
 assert.equal(count(), 1)
 await make.click()
 await page.locator('.bk-points li').nth(1).waitFor()
 await page.waitForFunction(() => document.querySelector('.bk-head button.primary:enabled'))
 await page.screenshot({path: '.state-backups-desktop.png'})
 await page.setViewportSize({width: 390, height: 844})
 await page.screenshot({path: '.state-backups-mobile.png'})
 assert.ok(await page.locator('.bk-view').evaluate(el => el.scrollWidth <= el.clientWidth + 1))
 await page.setViewportSize({width: 1360, height: 840})
 console.log('PASS automatic failure banner, manual copies on both destinations, local and mobile layout')
 const {token} = await request({action: 'preview', id})
 assert.ok(token)
 assert.ok((await request({action: 'restore', id, token, confirm: 'NO'})).error)
 await rpc({busy: true})
 const refused = await request({action: 'restore', id, token, confirm: 'RESTORE'})
 assert.match(refused.error, /idle/)
 await rpc({busy: false})
 assert.ok((await request({action: 'restore', id, token, confirm: 'RESTORE'})).error)
 const next = await request({action: 'preview', id})
 fs.writeFileSync(state('offline'), '1')
 assert.match((await request({action: 'restore', id, token: next.token, confirm: 'RESTORE'})).error, /safety backup/)
 assert.equal(count(), 1)
 fs.unlinkSync(state('offline'))
 db.close()
 console.log('PASS restore refuses typed mismatch, queue, replay, unverified safety backup and Remote commands')
 fs.unlinkSync(path.join(local, file))
 await page.getByRole('button', {name: 'Refresh'}).click()
 const point = page.locator('.bk-points li').last()
 await point.locator('.local').waitFor({state: 'detached'})
 await point.getByRole('button', {name: 'Restore', exact: true}).click()
 const dialog = page.locator('dialog.bk-dialog')
 await dialog.locator('.bk-counts').waitFor()
 assert.match(await dialog.innerText(), /Cloudflare/)
 const confirm = dialog.getByRole('button', {name: 'Restore workspace'})
 assert.ok(await confirm.isDisabled())
 await dialog.getByRole('textbox').fill('RESTORE')
 await page.screenshot({path: '.state-backups-preview.png'})
 const previous = child
 await confirm.click()
 await once(previous, 'exit')
 await page.waitForFunction(() => !document.querySelector('.bk-dialog') && !!document.querySelector('.rail'))
 assert.notEqual(previous.pid, child.pid)
 const reopened = new DatabaseSync(path.join(app, '.state-orbit.sqlite'), {readOnly: true})
 const restored = JSON.parse(String(reopened.prepare('SELECT doc FROM workspace').get()?.doc))
 assert.equal(restored.boards[0].tasks.length, 0)
 assert.equal(restored.boards[0].chat[0].text, 'Original saved conversation')
 reopened.close()
 const list = await request({action: 'list'})
 assert.ok(list.items.length >= 4 && list.items[0].local && list.items[0].cloud)
 console.log('PASS cloud-only restore, pre-restore safety snapshot and automatic restart into old workspace')
 const remote = await browser.newPage({viewport: {width: 1180, height: 840}})
 remote.on('pageerror', e => errors.push(e.message))
 let latest = await rpc({op: 'dashboard'})
 assert.ok(latest.dashboard.backups.items.length >= 4)
 assert.doesNotMatch(JSON.stringify(latest.dashboard.backups), /\.nxb|dpapi|Original saved conversation|[a-f0-9]{64}/)
 await remote.route('**/*', async route => {
  const u = new URL(route.request().url()),
   p = u.pathname
  if (p === '/orbit/app') return route.fulfill({body: html, contentType: 'text/html'})
  if (assets[p]) return route.fulfill({body: gunzipSync(Buffer.from(assets[p], 'base64')), contentType: p.endsWith('.css') ? 'text/css' : 'text/javascript'})
  if (p === '/orbit/data') return route.fulfill({json: latest})
  return route.fulfill({json: {events: []}})
 })
 await remote.goto(origin + '/orbit/app')
 await settings(remote)
 await remote.locator('.bk-points li').first().waitFor()
 assert.equal(await remote.getByRole('button', {name: /Restore|Back up now/}).count(), 0)
 await remote.screenshot({path: '.state-backups-remote.png'})
 assert.deepEqual(errors, [])
 console.log('PASS Studio read-only history with sanitized dates, size and locations')
} finally {
 await browser?.close()
 const last = child
 child = null
 if (last && last.exitCode === null) {
  const exited = once(last, 'exit')
  last.kill()
  await exited
 }
 assert.equal(path.dirname(tmp), os.tmpdir())
 assert.match(path.basename(tmp), /^nx-recovery-ui-[a-zA-Z0-9]{6}$/)
 fs.rmSync(tmp, {recursive: true, maxRetries: 4})
}
