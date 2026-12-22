// Build the actual ORBIT web client for Studio without publishing the local server,
// source maps, user data or any file supplied by the paired device.
import {build} from 'vite'
import {gzipSync} from 'node:zlib'
import {readFileSync, writeFileSync, mkdirSync} from 'node:fs'
import {resolve, join} from 'node:path'
import assert from 'node:assert/strict'
const worker = process.argv[2] === '--worker'
const target = resolve(worker ? '.state-cloud' : process.argv[2] || '../liquidbrain-start')
if (worker) mkdirSync(target, {recursive: true})
else assert.equal(JSON.parse(readFileSync(join(target, 'package.json'), 'utf8')).name, 'liquidbrain-start')
const result = await build({
 root: import.meta.dirname,
 mode: 'studio',
 base: '/orbit/',
 logLevel: 'error',
 publicDir: false,
 build: {write: false, sourcemap: false}
})
// One non-watch build config yields a single RolldownOutput.
assert('output' in result)
/** @type {Record<string, string>} */
const assets = {}
let html
for (const file of result.output) {
 if (file.fileName === 'index.html') {
  assert(file.type === 'asset')
  html = String(file.source)
  continue
 }
 assert(/^assets\/[\w.-]+\.(js|css)$/.test(file.fileName), file.fileName)
 const bytes = file.type === 'chunk' ? file.code : file.source
 assets['/orbit/' + file.fileName] = gzipSync(bytes, {level: 9}).toString('base64')
}
assert(html?.includes('src="/orbit/assets/'))
assert(Object.keys(assets).length > 2)
// The JSDoc types match src/shared/studio-assets.d.ts, so typechecks agree before and after a build.
const output =
 '// Generated from AgentDashboard by node studio-build.mjs. No runtime data.\n' +
 '/** @type {string} */\n' +
 'export const html = ' +
 JSON.stringify(html) +
 ';\n' +
 '/** @type {Record<string, string>} */\n' +
 'export const assets = ' +
 JSON.stringify(assets, null, 2) +
 ';\n'
writeFileSync(join(target, 'orbit-bundle.js'), output)
if (worker) {
 const {default: service} = await import('./orbit-worker.mjs')
 /** @param {string} p */
 const get = p => service.fetch(new Request('https://private.invalid' + p))
 assert.equal(await (await get('/orbit/app')).text(), html)
 for (const path of Object.keys(assets)) {
  const response = await get(path)
  assert.equal(response.status, 200)
  assert((await response.arrayBuffer()).byteLength > 0)
 }
 assert.equal((await get('/orbit/action')).status, 404)
 assert.equal((await get('/orbit/data')).status, 404)
}
console.log('Studio release built with', Object.keys(assets).length, 'assets and', output.length, 'bytes')
