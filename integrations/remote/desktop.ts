// The PC frame runs on loopback. No controller requests or project data cross
// this boundary. Only Studio can authenticate its parent via the paired relay.
const owner = 'https://stats.liquidbrain.games'
export const desktop = location.pathname === '/desktop' && location.hostname === '127.0.0.1'
export function tellStudio(type: string, fields: Record<string, unknown> = {}) {
 if (window !== parent) parent.postMessage({type, ...fields}, owner)
}
async function post(path: string, body: object) {
 const response = await fetch('/desktop/' + path, {
  method: 'POST',
  headers: {'Content-Type': 'application/json'},
  body: JSON.stringify(body),
  signal: AbortSignal.timeout(6000)
 })
 if (!response.ok) throw Error('Desktop access unavailable')
 return response.json()
}
export function startDesktop(mount: () => void) {
 if (!desktop) {
  mount()
  return
 }
 if (window === parent) return
 let mounted = false,
  busy = false,
  challenge = '',
  deadline = Date.now() + 30000,
  next = 0
 const expire = () => {
  tellStudio('orbit:disconnect')
  location.replace('about:blank')
 }
 const verify = async () => {
  if (Date.now() > deadline) return expire()
  if (busy || Date.now() < next) return
  busy = true
  next = Date.now() + 12000
  challenge = ''
  try {
   challenge = (await post('challenge', {})).challenge
   tellStudio('orbit:challenge', {challenge})
  } catch {
   next = 0
  } finally {
   busy = false
  }
 }
 addEventListener('message', async event => {
  const data = event.data
  if (event.source !== parent || event.origin !== owner || data?.type !== 'orbit:grant' || !challenge || challenge !== data.challenge) return
  challenge = ''
  busy = true
  try {
   if (!data.grant || !(await post('claim', {grant: data.grant, challenge: data.challenge})).ok) {
    next = 0
    return
   }
   if (Date.now() > deadline) return expire()
   deadline = Date.now() + 95000
   next = Date.now() + 30000
   if (!mounted) {
    mounted = true
    mount()
   }
   tellStudio('orbit:connected')
  } catch {
   /* Retry while the engine is restarting. */
  } finally {
   busy = false
  }
 })
 void verify()
 setInterval(verify, 3000)
 document.addEventListener('visibilitychange', () => {
  if (!document.hidden) void verify()
 })
}

// The session cookie stays on the stats origin. This bridge supports only the
// existing Cloudflare health panel, never arbitrary URLs or an ORBIT command.
export function monitorRequest(query = '', init: RequestInit = {}): Promise<Response> {
 if (!desktop) return fetch('/orbit/monitor' + query, init)
 return new Promise((resolve, reject) => {
  const id = crypto.randomUUID()
  const finish = () => {
   clearTimeout(timer)
   window.removeEventListener('message', receive)
  }
  function receive(event: MessageEvent) {
   const data = event.data
   if (event.origin !== owner || event.source !== parent || data?.type !== 'orbit:health' || data.id !== id) return
   finish()
   resolve(new Response(JSON.stringify(data.body), {status: data.status}))
  }
  const timer = setTimeout(() => {
   finish()
   reject(Error('Monitor timeout'))
  }, 31000)
  window.addEventListener('message', receive)
  tellStudio('orbit:monitor', {id, query, body: init.body})
 })
}
