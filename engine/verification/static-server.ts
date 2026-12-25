// Serves the finished pages of a project to the browser that photographs them. Only this PC can reach it, only for reading, and
// only regular files inside the folder.
import {createReadStream} from 'node:fs'
import {realpath, stat} from 'node:fs/promises'
import http from 'node:http'
import path from 'node:path'
import {pipeline} from 'node:stream'

// Everything else is sent as plain bytes, which a page can still use as data.
const types: Record<string, string> = {
 '.html': 'text/html; charset=utf-8',
 '.css': 'text/css; charset=utf-8',
 '.js': 'text/javascript; charset=utf-8',
 '.mjs': 'text/javascript; charset=utf-8',
 '.json': 'application/json',
 '.webmanifest': 'application/manifest+json',
 '.txt': 'text/plain; charset=utf-8',
 '.svg': 'image/svg+xml',
 '.png': 'image/png',
 '.jpg': 'image/jpeg',
 '.jpeg': 'image/jpeg',
 '.gif': 'image/gif',
 '.webp': 'image/webp',
 '.avif': 'image/avif',
 '.ico': 'image/x-icon',
 '.woff': 'font/woff',
 '.woff2': 'font/woff2',
 '.wasm': 'application/wasm',
 '.mp3': 'audio/mpeg',
 '.mp4': 'video/mp4',
 '.webm': 'video/webm'
}

type Answer = {file: string; size: number} | {location: string}
/** The file behind a request, or the address of a folder that was asked for without its slash. Throws for everything else. */
async function find(root: string, url: string): Promise<Answer> {
 const [address] = url.split(/[?#]/, 1)
 const name = decodeURIComponent(address)
 const parts = name.split('/').filter(Boolean)
 // Windows also reads backslashes, drive letters and file streams in a path. Names that start with a dot are never part of a page.
 if (!name.startsWith('/') || /[\\:\0]/.test(name) || parts.some(part => part.startsWith('.'))) throw Error('Refused')
 let file = await realpath(path.join(root, ...parts))
 let info = await stat(file)
 if (info.isDirectory()) {
  file = await realpath(path.join(file, 'index.html'))
  info = await stat(file)
  if (!name.endsWith('/')) return {location: address + '/'}
 }
 // The real path counts, so a link or a device name cannot lead out of the folder.
 const inside = path.relative(root, file)
 if (inside.startsWith('..') || path.isAbsolute(inside) || !info.isFile()) throw Error('Refused')
 return {file, size: info.size}
}

export async function serveFolder(folder: string): Promise<{port: number; close(): Promise<void>}> {
 const root = await realpath(folder)
 const server = http.createServer(async (request, response) => {
  if (request.method !== 'GET' && request.method !== 'HEAD') return response.writeHead(405, {Allow: 'GET, HEAD'}).end()
  const answer = await find(root, request.url ?? '').catch(() => null)
  if (!answer) return response.writeHead(404).end()
  if ('location' in answer) return response.writeHead(301, {Location: answer.location}).end()
  const type = types[path.extname(answer.file).toLowerCase()] ?? 'application/octet-stream'
  response.writeHead(200, {'Content-Type': type, 'Content-Length': answer.size, 'Cache-Control': 'no-store'})
  if (request.method === 'HEAD') return response.end()
  // Closes the file as well when the browser stops loading it.
  pipeline(createReadStream(answer.file), response, () => {})
 })
 const {promise, resolve, reject} = Promise.withResolvers<void>()
 server.once('error', reject).listen(0, '127.0.0.1', resolve)
 await promise
 const address = server.address()
 if (address === null || typeof address === 'string') throw Error('The page server has no port')
 return {
  port: address.port,
  async close() {
   server.closeAllConnections()
   if (server.listening) await new Promise(done => server.close(done))
  }
 }
}
