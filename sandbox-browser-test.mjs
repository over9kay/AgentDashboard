// Can Edge run headless inside the Windows sandbox that Nexus uses for checks? Prints PASS with the browser flags that work, or
// FAIL with the stage that did not. Run it in a normal terminal with node sandbox-browser-test.mjs. The same steps run without the
// sandbox with --control, which tells a limit of the sandbox from a problem with the browser itself.
import {exec} from 'node:child_process'
import {once} from 'node:events'
import fs from 'node:fs'
import http from 'node:http'
import path from 'node:path'
import {promisify} from 'node:util'
import {chromium} from 'playwright-core'
import {runCheck} from './engine/git/git2.ts'

// Playwright adds --no-sandbox unless it is told to keep the browser's own sandbox.
/** @type {{flags: string, options: import('playwright-core').LaunchOptions}[]} */
const variants = [
 {flags: '--no-sandbox', options: {}},
 {flags: '--no-sandbox --disable-gpu', options: {args: ['--disable-gpu']}},
 {flags: 'default flags', options: {chromiumSandbox: true}}
]

// The part that runs inside the sandbox, with the workspace as its current folder.
/** @param {{flags: string, options: import('playwright-core').LaunchOptions}} variant */
async function inside({flags, options}) {
 let stage = 'launch'
 const server = http.createServer((_, res) => res.end('<title>Nexus</title><h1>Sandbox page</h1>')).listen(0, '127.0.0.1')
 await once(server, 'listening')
 const address = server.address()
 if (address === null || typeof address === 'string') throw Error('The test server has no port')
 // Playwright can wait without end for a browser that the sandbox stopped at its start.
 setTimeout(() => {
  console.log('FAIL ' + stage + ' ' + flags + ': no answer within a minute')
  process.exit()
 }, 60000)
 try {
  const browser = await chromium.launch({channel: 'msedge', headless: true, timeout: 30000, ...options})
  const page = await browser.newPage()
  stage = 'loopback'
  await page.goto('http://127.0.0.1:' + address.port, {timeout: 15000})
  if ((await page.locator('h1').innerText({timeout: 5000})) !== 'Sandbox page') throw Error('The page did not load')
  stage = 'write'
  await page.screenshot({path: 'page.png', timeout: 15000})
  if (fs.statSync('page.png').size < 1000) throw Error('The picture is empty')
  console.log('PASS ' + flags)
 } catch (error) {
  const reason = error instanceof Error ? error.message : String(error)
  console.log('FAIL ' + stage + ' ' + flags + ': ' + reason.replaceAll(/\s+/g, ' ').slice(0, 1200))
 }
}

async function probe() {
 const control = process.argv.includes('--control')
 const localAppData = process.env.LOCALAPPDATA
 if (localAppData === undefined) throw Error('LOCALAPPDATA is not set')
 // Outside the system temporary folder, like the worktrees Nexus checks.
 const parent = path.join(localAppData, 'Orbit')
 fs.mkdirSync(parent, {recursive: true})
 let passed = false
 for (const [index, {flags}] of variants.entries()) {
  const cwd = fs.mkdtempSync(path.join(parent, 'probe-'))
  // Like browser tests: no internet, and a TEMP of its own, because Playwright keeps the browser profile there.
  const temp = fs.mkdtempSync(cwd + '-temp-')
  fs.writeFileSync(path.join(cwd, 'probe.mjs'), 'import ' + JSON.stringify(import.meta.url) + '\n')
  const command = 'node probe.mjs --inside ' + index
  const env = {...process.env, TEMP: temp, TMP: temp}
  const run = control
   ? promisify(exec)(command, {cwd, env, windowsHide: true}).then(({stdout}) => stdout)
   : runCheck(cwd, command, undefined, undefined, {temp, offline: true})
  const answer = (await run.catch(error => 'FAIL sandbox ' + flags + ': ' + String(error))).trim()
  console.log(answer)
  if (answer.startsWith('PASS ')) passed = true
  // Files made by the sandbox account may refuse to go. They are small, so they may stay.
  for (const dir of [cwd, temp]) await fs.promises.rm(dir, {recursive: true, force: true, maxRetries: 3}).catch(() => {})
 }
 process.exitCode = passed ? 0 : 1
}

if (process.argv.includes('--inside')) {
 await inside(variants[Number(process.argv[process.argv.indexOf('--inside') + 1])])
 // Playwright ends the browser when this process exits. Waiting for that instead can take forever after a failed launch.
 process.exit()
} else await probe()
