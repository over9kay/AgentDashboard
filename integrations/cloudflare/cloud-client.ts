import {installRoot} from '../../engine/root.ts'
import {execFile} from 'node:child_process'
import {join} from 'node:path'
import {existsSync} from 'node:fs'
import type {CF} from './cloud-types.ts'
import {cliOps} from './cf-cli-ops.ts'

// Non-secret identifiers for this installation. Authority comes from the
// operator's local login, never from a board, repository or browser payload.
const account = process.env.ORBIT_CF_ACCOUNT || '79fa085ad59d06bdef3f25f0d6ca490c'
const tokenId = process.env.ORBIT_CF_BUILD_TOKEN_ID || '7f4ee719-9d4d-4f3e-9787-c3a907fb5a6a'
const cli = join(installRoot, 'node_modules/cf/bin/cf')
const wrangler = join(installRoot, 'node_modules/wrangler/bin/wrangler.js')
export const direct = !!process.env.ORBIT_CF_TOKEN
export const installed = direct || (existsSync(cli) && existsSync(wrangler))
function invoke(tool: string, args: string[], input?: string): Promise<any> {
 return new Promise((resolve, reject) => {
  const child = execFile(
   process.execPath,
   [tool, ...args],
   {
    cwd: installRoot,
    windowsHide: true,
    timeout: 30000,
    maxBuffer: 8 * 1024 * 1024,
    env: {...process.env, CLOUDFLARE_ACCOUNT_ID: account, CI: 'true', WRANGLER_SEND_METRICS: 'false'}
   },
   (err, out, stderr) => {
    if (err) return reject(Object.assign(Error('Cloudflare command failed. Check sign-in and permissions.'), {code: Number(/\[(\d+)\]/.exec(stderr)?.[1])}))
    try {
     resolve(JSON.parse(out))
    } catch {
     reject(Error('Cloudflare returned an unexpected response.'))
    }
   }
  )
  child.stdin?.on('error', () => {})
  child.stdin?.end(input)
 })
}
export const run = (args: string[], input?: string) => invoke(cli, args, input)
let login: Promise<string>,
 until = 0
async function credential() {
 if (direct) return process.env.ORBIT_CF_TOKEN
 if (!login || until < Date.now()) {
  until = Date.now() + 240000
  login = invoke(wrangler, ['auth', 'token', '--json'])
   .then(r => {
    if (typeof r.token !== 'string' || !r.token) throw Error('Sign in to Wrangler.')
    return r.token
   })
   .catch(e => {
    until = 0
    throw e
   })
 }
 return login
}
export const cf: CF = {
 account,
 tokenId,
 async request(path, method = 'GET', body?, full = false) {
  if (!/^\/(?:workers|zones|builds)[/?]/.test(path) || path.includes('..') || path.includes('\\')) throw Error('Invalid Cloudflare path')
  // Wrangler's OAuth grant can list zones but does not include DNS reads.
  // Use the signed-in cf profile for this one exact, read-only collision check.
  const record = /^\/zones\/([0-9a-f]{32})\/dns_records\?name=([a-z0-9][a-z0-9.-]{0,252})$/.exec(path)
  if (!direct && record && method === 'GET' && !full) {
   return run(['dns', 'records', 'list', '--zone', record[1], '--name', record[2], '--per-page', '1'])
  }
  if (!direct && path.startsWith('/builds/')) {
   const result = await cliOps(path, method, body, run)
   return full ? {result} : result
  }
  const url = 'https://api.cloudflare.com/client/v4' + (path.startsWith('/zones') ? '' : '/accounts/' + account) + path
  const res = await fetch(url, {
   method,
   headers: {Authorization: 'Bearer ' + (await credential()), 'Content-Type': 'application/json'},
   body: body === undefined ? undefined : JSON.stringify(body),
   redirect: 'error',
   signal: AbortSignal.timeout(18000)
  })
  const envelope: any = await res.json().catch(() => ({}))
  if (!res.ok || !envelope.success) {
   if ([401, 403].includes(res.status)) until = 0
   throw Object.assign(Error('Cloudflare request declined (' + res.status + '). Check permissions and connection.'), {
    status: res.status,
    code: envelope.errors?.[0]?.code
   })
  }
  return full ? envelope : envelope.result
 }
}
