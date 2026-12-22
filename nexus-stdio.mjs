// Configure a local MCP client to launch: node <absolute path>/nexus-stdio.mjs
// This transport only accepts newline-framed JSON-RPC on stdin. The engine
// checks the local connector grant again for every call.
import {once} from 'node:events'

/** @typedef {string | number | null} RpcId */
/** @typedef {{jsonrpc: '2.0', id: RpcId, result?: unknown, error?: {code: number, message: string}}} RpcResponse */
/** @typedef {(url: string, init: RequestInit) => Promise<Response>} Fetch */

const endpoint = 'http://127.0.0.1:4782/nexus-local'
const maxBytes = 32768
/**
 * @param {RpcId} id
 * @param {number} code
 * @param {string} message
 * @returns {RpcResponse}
 */
const failure = (id, code, message) => ({jsonrpc: '2.0', id, error: {code, message}})

/**
 * @param {string} line
 * @param {Fetch} request
 * @returns {Promise<RpcResponse | null>}
 */
async function forward(line, request) {
 let rpc
 try {
  rpc = JSON.parse(line)
 } catch {
  return failure(null, -32700, 'Parse error')
 }
 const notification = rpc?.jsonrpc === '2.0' && typeof rpc.method === 'string' && !Object.hasOwn(rpc, 'id')
 const id = typeof rpc?.id === 'string' || Number.isSafeInteger(rpc?.id) ? rpc.id : null
 try {
  const res = await request(endpoint, {
   method: 'POST',
   redirect: 'error',
   signal: AbortSignal.timeout(20000),
   headers: {'Content-Type': 'application/json', 'X-Nexus-Transport': 'stdio'},
   body: line
  })
  if (notification) return null
  if (!res.ok) throw Error()
  const response = await res.json()
  if (response?.jsonrpc !== '2.0' || response.id !== id || (!response.result && !response.error)) throw Error()
  return response
 } catch {
  return notification ? null : failure(id, -32000, 'Nexus did not confirm the request. Check the local engine before retrying.')
 }
}

// Bound storage even if a client sends an unterminated or oversized frame.
/**
 * @param {AsyncIterable<string | Uint8Array>} input
 * @param {NodeJS.WritableStream} output
 * @param {Fetch} [request]
 */
export async function serve(input, output, request = fetch) {
 let buf = Buffer.alloc(0),
  discard = false
 /** @param {RpcResponse | null} value */
 const send = async value => {
  if (value && !output.write(JSON.stringify(value) + '\n')) await once(output, 'drain')
 }
 for await (const chunk of input) {
  const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
  let pos = 0
  while (pos < bytes.length) {
   const eol = bytes.indexOf(10, pos)
   const part = bytes.subarray(pos, eol < 0 ? bytes.length : eol)
   if (buf.length + part.length > maxBytes) discard = true
   if (!discard) buf = Buffer.concat([buf, part])
   if (eol < 0) break
   if (discard) await send(failure(null, -32600, 'Request too large'))
   else if (buf.length) await send(await forward(buf.toString('utf8'), request))
   buf = Buffer.alloc(0)
   discard = false
   pos = eol + 1
  }
 }
}
if (import.meta.main) await serve(process.stdin, process.stdout)
