// The cf runner returns unwrapped JSON. Keep this transport limited to the
// build operations actually used by the dashboard, including preview lookup.
export async function cliOps(path: string, method: string, body: any, run: (args: string[], stdin?: string) => Promise<any>): Promise<any> {
 const worker = /^\/builds\/workers\/([a-zA-Z0-9][\w-]*)\/builds(\?per_page=50)?$/.exec(path)
 if (worker) {
  if (method === 'GET') return run(['builds', 'list', '--worker', worker[1], '--per-page', '50'])
  if (method === 'POST' && !worker[2] && body?.branch === 'orbit-deploy') return run(['builds', 'create', worker[1], '--branch', 'orbit-deploy'])
 }
 const build = /^\/builds\/builds\/([a-zA-Z0-9][\w-]*)(\/logs(?:\?cursor=([^&]+))?)?$/.exec(path)
 if (build && method === 'GET') {
  if (!build[2]) return run(['builds', 'get', build[1]])
  const args = ['builds', 'logs', build[1]]
  if (build[3]) args.push('--cursor=' + decodeURIComponent(build[3]))
  return run(args)
 }
 throw Error('Unsupported Cloudflare build operation')
}
