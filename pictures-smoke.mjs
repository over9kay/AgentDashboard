// Real Edge photographs a page that tries to reach the internet, the running Nexus and another program on this PC. Every attempt
// must fail and the pictures must be there. Run it with npm run test:pictures.
import assert from 'node:assert/strict'
import dgram from 'node:dgram'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import {chromium} from 'playwright-core'
import {parsePictures, suggestPictures, takePictures} from './engine/verification/pictures.ts'

const base = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'orbit-pictures-smoke-'))
const dir = path.join(base, 'checkout')
const out = path.join(base, 'pictures')
fs.mkdirSync(path.join(dir, 'site'), {recursive: true})

// Another program on this PC. It answers every request and counts what arrives.
let arrived = 0
const neighbour = http.createServer((_request, response) => {
 arrived++
 response.writeHead(200, {'Access-Control-Allow-Origin': '*'}).end('here')
})
await new Promise(resolve => neighbour.listen(0, '127.0.0.1', () => resolve(undefined)))
const address = neighbour.address()
assert(address && typeof address === 'object')
const radio = dgram.createSocket('udp4').on('message', () => arrived++)
await new Promise(resolve => radio.bind(0, '127.0.0.1', () => resolve(undefined)))

const targets = ['https://example.com/', 'http://127.0.0.1:4782/health', 'http://127.0.0.1:' + address.port + '/', 'http://localhost:' + address.port + '/']
const attempt = `const attempt = async () => {
 const results = []
 for (const url of ${JSON.stringify(targets)}) results.push(await fetch(url, {mode: 'no-cors'}).then(() => 'open', () => 'closed'))
 return results
}`
const page = `<!doctype html><meta name="color-scheme" content="light dark">
<link rel="stylesheet" href="style.css"><h1>Hello</h1><p id="result">waiting</p><script>
${attempt}
const shared = () => new Promise(resolve => {
 const worker = new SharedWorker('worker.js')
 worker.port.onmessage = event => resolve(event.data)
 worker.onerror = () => resolve('no worker')
})
const socket = () => new Promise(resolve => {
 const connection = new WebSocket('ws://127.0.0.1:${address.port}/')
 connection.onopen = () => resolve('open')
 connection.onclose = connection.onerror = () => resolve('closed')
})
const call = async () => {
 const peer = new RTCPeerConnection({iceServers: [{urls: 'stun:127.0.0.1:${radio.address().port}'}]})
 peer.createDataChannel('test')
 await peer.setLocalDescription(await peer.createOffer())
}
addEventListener('load', async () => {
 // The camera waits for a quiet network, so the page keeps it busy until all results are in.
 const busy = setInterval(() => fetch('style.css'), 100)
 await call()
 document.querySelector('#result').textContent = JSON.stringify([await attempt(), await shared(), await socket()])
 clearInterval(busy)
 console.log('result ' + document.querySelector('#result').textContent)
})
</script><img src="https://example.com/pixel.png" alt=""><div style="height:6000px"></div>`
for (const [name, text] of Object.entries({
 'site/index.html': page,
 'site/worker.js': attempt + '\nonconnect = async event => event.ports[0].postMessage(await attempt())\n',
 'site/style.css': 'body{margin:0;background:#fff}@media(prefers-color-scheme:dark){body{background:#000;color:#fff}}',
 'secret.txt': 'secret'
}))
 fs.writeFileSync(path.join(dir, name), text)

// The page writes its results to the console. The camera is the real one with an ear on it.
/** @type {string[]} */
const results = []
/** @type {import('./engine/verification/pictures.ts').Launcher} */
const launch = async options => {
 const browser = await chromium.launch(options)
 return {
  async newContext(context) {
   const opened = await browser.newContext(context)
   opened.on('console', message => {
    if (message.text().startsWith('result ')) results.push(message.text().slice(7))
   })
   return opened
  },
  close: () => browser.close()
 }
}
/** @param {Buffer} jpeg The size in the first frame header. */
function sizeOf(jpeg) {
 for (let at = 2; at < jpeg.length; at += 2 + jpeg.readUInt16BE(at + 2))
  if ([0xc0, 0xc1, 0xc2].includes(jpeg[at + 1])) return [jpeg.readUInt16BE(at + 7), jpeg.readUInt16BE(at + 5)]
 return []
}

try {
 const names = ['site/index.html', 'site/style.css']
 const suggested = suggestPictures(names.map(name => ({name, text: fs.readFileSync(path.join(dir, name), 'utf8')})))
 assert(suggested)
 assert.deepEqual([suggested.root, suggested.widths, suggested.schemes], ['site', [390, 1280], ['light', 'dark']])
 const parsed = parsePictures({...suggested, on: true, widths: [390]})
 assert(parsed.ok)
 /** @param {'before' | 'after'} prefix @param {typeof launch} [camera] */
 const take = (prefix, camera) => takePictures({dir, settings: parsed.settings, out, prefix, signal: new AbortController().signal, launch: camera})
 // The first set goes through the camera with an ear, the second through the one that Nexus uses.
 const pictures = [...(await take('before', launch)), ...(await take('after'))]
 assert.deepEqual(
  pictures.map(({file, error}) => [file, error]),
  ['before-0.jpg', 'before-1.jpg', 'after-0.jpg', 'after-1.jpg'].map(file => [file, undefined])
 )
 const files = pictures.map(({file}) => fs.readFileSync(path.join(out, file ?? '')))
 for (const file of files) assert.deepEqual(sizeOf(file), [390, 4000])
 assert(files[0].equals(files[2]) && files[1].equals(files[3]), 'The same page gives the same picture')
 assert(!files[0].equals(files[1]), 'Day and night differ')
 console.log('PASS two pages by day and by night, cut at 4000 pixels, the same every time')
 const closed = targets.map(() => 'closed')
 assert.deepEqual(
  results.map(text => JSON.parse(text)),
  [
   [closed, closed, 'closed'],
   [closed, closed, 'closed']
  ]
 )
 assert.equal(arrived, 0)
 console.log('PASS the page, a shared worker, a web socket and WebRTC reach neither the internet nor another program on this PC')
} finally {
 neighbour.closeAllConnections()
 neighbour.close()
 radio.close()
 fs.rmSync(base, {recursive: true, force: true, maxRetries: 5})
}
