import {readFileSync, lstatSync, readdirSync} from 'node:fs'
import {join} from 'node:path'
import type {Plan} from './cloud-types.ts'

const wrangler = 'npx --yes wrangler@4.176.0'
const owners: Record<string, Partial<Plan>> = {
 'over9kay/AgentDashboard': {
  worker: 'orbit-studio-private',
  private: true,
  template: 'private',
  build: 'npm run check && node studio-build.mjs --worker',
  deploy: wrangler + ' deploy',
  tag: '45b07df35a244e81b15eca50078c7000',
  trigger: 'eb9b9da2-5800-44a5-b900-342cc4465c00'
 },
 'over9kay/SuperFunkyBall': {
  worker: 'kugelbrause',
  template: 'game',
  domain: 'superfunkyball.liquidbrain.games',
  build: 'npm run verify:orbit && node tools/cloud-release.mjs build',
  deploy: 'node tools/cloud-release.mjs deploy',
  tag: '257ea5a616b045c79fff3c3de443650e',
  trigger: '058f35d5-ab14-4dfe-aac8-b34d1bc23506'
 }
}
export function preset(repo: string): Plan | undefined {
 if (Object.hasOwn(owners, repo))
  return {repo, root: '/', autoRollback: false, preview: false, existing: true, domain: '', private: false, ...owners[repo]} as Plan
}
function files(root: string) {
 const path = (name: string) => {
  let p = root
  for (const part of name.split('/')) {
   p = join(p, part)
   if (lstatSync(p).isSymbolicLink()) throw Error('Link')
  }
  return p
 }
 const read = (name: string) => {
  try {
   const p = path(name),
    s = lstatSync(p)
   if (s.isFile() && s.size < 512000) return readFileSync(p, 'utf8')
  } catch {}
  return ''
 }
 const list = (name: string) => {
  try {
   return readdirSync(path(name))
  } catch {
   return [] as string[]
  }
 }
 return {read, list}
}
export function detect(root: string, repo: string, options: Partial<Plan> = {}) {
 const {read, list} = files(root)
 let pkg: any = {}
 try {
  pkg = JSON.parse(read('package.json')) || {}
 } catch {}
 const deps = {...pkg.dependencies, ...pkg.devDependencies}
 const known = preset(repo)
 const warnings: string[] = []
 let reason = ''
 const native = read('wrangler.json') || read('wrangler.jsonc')
 let config: any
 if (native)
  try {
   config = JSON.parse(native)
  } catch {
   reason = 'Review the commented Wrangler configuration with the coordinator.'
  }
 const api = ['src/worker.ts', 'src/worker.js', 'worker.ts', 'worker.js', 'worker.mjs'].find(p => /export\s+default|addEventListener\s*\(/.test(read(p)))
 const template = options.template || known?.template || 'auto'
 const worker =
  options.worker ||
  known?.worker ||
  (/^[a-z0-9][a-z0-9-]{0,62}$/.test(config?.name || '')
   ? config.name
   : repo
      .split('/')[1]
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-|-$/g, '')
      .slice(0, 54))
 const domain = options.domain || ''
 const restricted = options.private ?? (template === 'private' || config?.workers_dev === false)
 const framework = known?.private
  ? 'Nexus Studio'
  : known
    ? 'Super Funky Ball'
    : config
      ? 'Wrangler'
      : deps.vite
        ? 'Vite'
        : deps.astro
          ? 'Astro'
          : deps['react-scripts']
            ? 'Create React App'
            : api
              ? 'Worker API'
              : 'Static assets'
 const folder = deps['react-scripts']
  ? 'build'
  : deps.vite || deps.astro
    ? 'dist'
    : read('public/index.html')
      ? 'public'
      : read('site/index.html')
        ? 'site'
        : ''
 const scripts = pkg.scripts || {}
 const runner = read('pnpm-lock.yaml') ? 'pnpm' : read('yarn.lock') ? 'yarn' : 'npm'
 const checks = ['verify:orbit', 'test', 'check'].find(k => typeof scripts[k] === 'string' && !scripts[k].includes('no test specified'))
 const build = [checks && runner + ' run ' + checks, scripts.build && runner + ' run build'].filter(Boolean).join(' && ')
 const entry = template === 'api' || (template === 'auto' && api && !folder) ? api : undefined
 // Generated configs only reference fixed relative paths. Never publish the repository root.
 const deploy = (name: string, preview = false) => {
  const spec = {
   name,
   compatibility_date: '2026-10-01',
   workers_dev: preview || (!restricted && !domain),
   preview_urls: false,
   ...(entry
    ? {main: entry}
    : {assets: {directory: './' + folder, ...(deps.react || deps.vue || template === 'game' ? {not_found_handling: 'single-page-application'} : {})}}),
   ...(domain && !preview ? {routes: [{pattern: domain, custom_domain: true}]} : {})
  }
  return "printf '%s' '" + JSON.stringify(spec) + "' > .orbit-worker.json && " + wrangler + ' deploy --config .orbit-worker.json'
 }
 if (!known) {
  if (!folder && !entry && !native && !api && read('index.html'))
   warnings.push('Move public files into public/ or site/ so credentials and source files stay out of the release.')
  if (read('cloudflare.config.ts') || read('wrangler.toml')) reason = 'Custom Cloudflare configuration needs review before connecting.'
  else if (config) {
   if (
    config.name !== worker ||
    config.routes ||
    config.route ||
    config.account_id ||
    config.build ||
    config.env ||
    config.zone_id ||
    config.triggers ||
    config.workers_dev !== !restricted ||
    (restricted && config.preview_urls !== false)
   )
    reason = 'Review the Worker name, visibility and routing in the existing configuration.'
   if (domain || options.preview) reason = 'Use automatic domain and preview setup with generated configurations only.'
  } else if (!entry && (!folder || template === 'api' || (['dist', 'build'].includes(folder) && !scripts.build)))
   reason = 'No supported build output or Worker entry point. Ask the coordinator to identify a safe output directory.'
  if (!worker || (template === 'private' && !restricted)) reason = 'Choose a Worker name and a compatible visibility.'
  if (options.preview && worker.length > 55) reason = 'Shorten the Worker name to leave space for the preview suffix.'
  if (list('.github/workflows').some(f => /\.ya?ml$/.test(f) && /orbit-deploy|wrangler.*deploy|cloudflare\/|cf deploy/i.test(read('.github/workflows/' + f))))
   reason = 'A GitHub deployment workflow may overlap. Review it before enabling Cloudflare Builds.'
  if (!checks) warnings.push('No recognized cloud test command. Check local verification before publishing.')
 }
 const plan: Plan = known || {
  repo,
  worker,
  domain,
  root: '/',
  existing: !!options.existing,
  private: restricted,
  template,
  build,
  deploy: config ? wrangler + ' deploy' : deploy(worker),
  preview: !!options.preview,
  autoRollback: !!options.autoRollback,
  ...(!config && options.preview ? {previewDeploy: deploy(worker + '-preview', true)} : {})
 }
 if (known) {
  if (
   options.worker &&
   (options.worker !== known.worker || options.domain !== known.domain || options.private !== known.private || options.preview || !options.existing)
  )
   reason = 'Keep the protected production target and visibility for this project.'
  plan.autoRollback = !!options.autoRollback && !known.private
 }
 if (reason) warnings.push(reason)
 return {framework, warnings, supported: !reason, plan}
}
