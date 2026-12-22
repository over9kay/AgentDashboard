import {assets, html} from './.state-cloud/orbit-bundle.js'

// This Worker is reachable only through the stats service binding. No user
// credentials or device requests are forwarded here.
export default {
 /** @param {Request} request */
 async fetch(request) {
  const {pathname} = new URL(request.url)
  const headers = {'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff'}
  if (request.method !== 'GET') return new Response(null, {status: 405})
  if (pathname === '/orbit/app') return new Response(html, {headers: {...headers, 'Content-Type': 'text/html; charset=utf-8'}})
  if (!Object.hasOwn(assets, pathname)) return new Response(null, {status: 404})
  const bytes = Uint8Array.from(atob(assets[pathname]), c => c.charCodeAt(0))
  return new Response(new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip')), {
   headers: {...headers, 'Content-Type': pathname.endsWith('.css') ? 'text/css; charset=utf-8' : 'text/javascript; charset=utf-8'}
  })
 }
}
