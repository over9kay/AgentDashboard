import assert from 'node:assert/strict'
import fs from 'node:fs'
import http from 'node:http'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import test, {type TestContext} from 'node:test'
import {setTimeout as delay} from 'node:timers/promises'
import {serveFolder} from '../engine/verification/static-server.ts'

async function fixture(t: TestContext, files: Record<string, string>) {
 const base = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'orbit-static-'))
 t.after(() => fs.rmSync(base, {recursive: true, maxRetries: 5}))
 const root = path.join(base, 'site')
 for (const [name, text] of Object.entries({'../secret.txt': 'secret', ...files})) {
  fs.mkdirSync(path.dirname(path.join(root, name)), {recursive: true})
  fs.writeFileSync(path.join(root, name), text)
 }
 const server = await serveFolder(root)
 t.after(() => server.close())
 // Paths leave exactly as they are written here. fetch would tidy them first.
 const request = (url: string, method = 'GET') =>
  new Promise<{status?: number; headers: http.IncomingHttpHeaders; text: string}>((resolve, reject) => {
   const call = http.request({host: '127.0.0.1', port: server.port, path: url, method}, async response => {
    const text = (await response.toArray()).join('')
    resolve({status: response.statusCode, headers: response.headers, text})
   })
   call.on('error', reject).end()
  })
 return {root, server, request}
}

test('serves index.html for /', async t => {
 const {request} = await fixture(t, {'index.html': '<h1>Hello</h1>', 'app.css': 'h1{}', 'app.js': '1', 'pic.svg': '<svg/>', 'data.bin': 'x'})
 const page = await request('/')
 assert.deepEqual([page.status, page.headers['content-type'], page.text], [200, 'text/html; charset=utf-8', '<h1>Hello</h1>'])
 const head = await request('/index.html?v=1', 'HEAD')
 assert.deepEqual([head.status, head.headers['content-length'], head.text], [200, '14', ''])
 for (const [name, type] of [
  ['app.css', 'text/css; charset=utf-8'],
  ['app.js', 'text/javascript; charset=utf-8'],
  ['pic.svg', 'image/svg+xml'],
  ['data.bin', 'application/octet-stream']
 ])
  assert.equal((await request('/' + name)).headers['content-type'], type)
 assert.equal((await request('/missing.html')).status, 404)
})

test('refuses /../ and %2e%2e', async t => {
 const {root, request} = await fixture(t, {'index.html': 'page', 'deep/index.html': 'deep', '.env': 'secret'})
 const outside = path.dirname(root)
 fs.symlinkSync(outside, path.join(root, 'link'), 'junction')
 for (const url of [
  '/../secret.txt',
  '/%2e%2e/secret.txt',
  '/%2E%2E%2Fsecret.txt',
  '/deep/../../secret.txt',
  '/..%5csecret.txt',
  '/..\\secret.txt',
  '/link/secret.txt',
  '/' + path.join(outside, 'secret.txt').replaceAll('\\', '/'),
  '//localhost/c$/Windows/win.ini',
  '/index.html::$DATA',
  '/NUL',
  '/.env',
  '/%00',
  '/%zz',
  'http://127.0.0.1/index.html'
 ]) {
  const {status, text} = await request(url)
  assert.deepEqual([url, status, text], [url, 404, ''])
 }
})

test('refuses POST', async t => {
 const {request} = await fixture(t, {'index.html': 'page'})
 for (const method of ['POST', 'PUT', 'DELETE', 'OPTIONS']) {
  const {status, headers, text} = await request('/', method)
  assert.deepEqual([method, status, headers.allow, text], [method, 405, 'GET, HEAD', ''])
 }
})

test('binds 127.0.0.1 only', async t => {
 const {server} = await fixture(t, {'index.html': 'page'})
 const others = Object.values(os.networkInterfaces()).flatMap(list => list ?? [])
 const reachable = (host: string) =>
  new Promise<boolean>(resolve => {
   const socket = net.connect({host, port: server.port, timeout: 2000})
   const settle = (open: boolean) => {
    socket.destroy()
    resolve(open)
   }
   socket
    .on('connect', () => settle(true))
    .on('error', () => settle(false))
    .on('timeout', () => settle(false))
  })
 assert.equal(await reachable('127.0.0.1'), true)
 for (const {address, scopeid} of others) {
  if (address === '127.0.0.1') continue
  assert.equal(await reachable(scopeid ? address + '%' + scopeid : address), false, address)
 }
})

test('gives no listing for a folder without index.html', async t => {
 const {request} = await fixture(t, {'index.html': 'page', 'assets/private-name.txt': 'x', 'docs/index.html': 'docs'})
 assert.deepEqual([(await request('/assets/')).status, (await request('/assets/')).text], [404, ''])
 assert.equal((await request('/assets')).status, 404)
 // A folder with a page opens under its own address, so the links inside it lead to the right place.
 const folder = await request('/docs?day=1')
 assert.deepEqual([folder.status, folder.headers.location], [301, '/docs/'])
 assert.equal((await request('/docs/')).text, 'docs')
})

test('a file that the browser stops loading is closed', async t => {
 const {root, server} = await fixture(t, {'index.html': 'page'})
 fs.writeFileSync(path.join(root, 'film.mp4'), Buffer.alloc(30_000_000))
 // A new file gets the lowest free number, so files that stay open push it up.
 const number = () => {
  const fd = fs.openSync(path.join(root, 'index.html'), 'r')
  fs.closeSync(fd)
  return fd
 }
 const start = number()
 const leave = () =>
  new Promise<void>(resolve => {
   const call = http.get({host: '127.0.0.1', port: server.port, path: '/film.mp4'}, response => {
    response.on('error', () => {}).on('close', resolve)
    call.destroy()
   })
   call.on('error', () => {})
  })
 for (let i = 0; i < 10; i++) await leave()
 for (let i = 0; i < 100 && number() > start; i++) await delay(20)
 assert.equal(number(), start)
})

test('closing ends connections that are still open', async t => {
 const {server} = await fixture(t, {'index.html': 'page'})
 const socket = net.connect({host: '127.0.0.1', port: server.port})
 await new Promise(resolve => socket.once('connect', resolve))
 const ended = new Promise(resolve => socket.once('close', resolve))
 socket.on('error', () => {})
 await server.close()
 await ended
 await assert.rejects(fetch('http://127.0.0.1:' + server.port))
})
