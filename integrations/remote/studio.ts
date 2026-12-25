// The standard build keeps its loopback SSE/WebSocket transport. Only the Studio
// build can use the owner routes, and only the owner can load that build.
import {desktop, tellStudio} from './desktop'
export const studio = import.meta.env.MODE === 'studio'
export const hosted = studio || desktop
export function toggleStudio() {
 if (desktop) return tellStudio('orbit:toggle-studio')
 if (window.parent === window) location.assign('/orbit')
 else window.parent.postMessage({type: 'orbit:toggle-studio'}, location.origin)
}
function expired() {
 if (window.parent !== window) window.parent.postMessage({type: 'orbit:expired'}, location.origin)
 location.replace('/')
}
export function watchStudio(project: string, update: (value: any) => void, connect: (value: boolean) => void, notice: (value: string) => void) {
 let timer: ReturnType<typeof setTimeout>,
  current: AbortController,
  closed = false
 const refresh = async () => {
  if (closed) return
  clearTimeout(timer)
  current?.abort()
  const controller = new AbortController()
  current = controller
  const timeout = setTimeout(() => controller.abort(), 11000)
  try {
   const url = '/orbit/data?' + new URLSearchParams({board: project || ''})
   const response = await fetch(url, {signal: controller.signal, cache: 'no-store'})
   if (response.status === 403) {
    expired()
    return
   }
   const {dashboard} = await response.json()
   if (closed || controller !== current) return
   if (!response.ok || !dashboard?.boards?.length) throw Error()
   update(dashboard)
   connect(true)
   notice('')
  } catch {
   if (closed || controller !== current) return
   connect(false)
   notice('PC offline · Waiting for the paired engine to reconnect.')
  } finally {
   clearTimeout(timeout)
   if (!closed && controller === current) timer = setTimeout(refresh, document.hidden ? 15000 : 2000)
  }
 }
 const resume = () => {
  if (!document.hidden) void refresh()
 }
 document.addEventListener('visibilitychange', resume)
 void refresh()
 return {
  refresh,
  close() {
   closed = true
   clearTimeout(timer)
   current?.abort()
   document.removeEventListener('visibilitychange', resume)
  }
 }
}

export async function studioAction(request: any) {
 if (
  ![
   'cloud',
   'graph',
   'files',
   'roadmap',
   'archive',
   'add',
   'chat',
   'chatStyle',
   'job',
   'choose',
   'deploy',
   'stop',
   'queue',
   'pause',
   'resumeQueue',
   'coordinator',
   'workerModel',
   'importGitHub',
   'verification',
   'publishing',
   'evidence',
   'picture',
   'approve',
   'decline',
   'retryMerge',
   'resume',
   'pairStart',
   'pairFinish',
   'permitStart',
   'permit'
  ].includes(request.op)
 )
  throw Error('This action is available on the PC only.')
 let response: Response
 try {
  response = await fetch('/orbit/action', {
   method: 'POST',
   headers: {'Content-Type': 'application/json'},
   body: JSON.stringify(request),
   signal: AbortSignal.timeout(request.op === 'cloud' ? 97000 : 12000)
  })
 } catch {
  throw Error('No confirmation. Check activity before trying again.')
 }
 if (response.status === 403) {
  expired()
  return null
 }
 // A failed answer carries its HTTP status, also when its body is not JSON. The message stays as it is.
 try {
  const answer = await response.json()
  if (!response.ok || !answer.ok) throw Error(answer.error || 'Nexus could not confirm this action.')
  return answer.data ?? answer
 } catch (e) {
  throw Object.assign(e instanceof Error ? e : Error(String(e)), {status: response.status})
 }
}
