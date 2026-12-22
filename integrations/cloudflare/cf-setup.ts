import {installRoot} from '../../engine/root.ts'
import {execFile} from 'node:child_process'
import {promisify} from 'node:util'
import {parseGitHub} from '../github/import-github.ts'
import type {CF, Plan} from './cloud-types.ts'

const execute = promisify(execFile)
const pending = new Set<string>()
async function github(repo: string) {
 try {
  const {stdout} = await execute(process.platform === 'win32' ? 'gh.exe' : 'gh', ['api', '--hostname', 'github.com', 'repos/' + repo], {
   cwd: installRoot,
   windowsHide: true,
   timeout: 20000,
   env: {...process.env, GH_PROMPT_DISABLED: '1', GH_NO_UPDATE_NOTIFIER: '1'}
  })
  return JSON.parse(stdout)
 } catch {
  // Use the system Git login on machines without gh. The project cannot
  // choose a credential helper, host or redirect the authenticated request.
  const password = await new Promise<string>((resolve, reject) => {
   const child = execFile(
    process.platform === 'win32' ? 'C:/Program Files/Git/cmd/git.exe' : 'git',
    ['-c', 'credential.interactive=false', 'credential', 'fill'],
    {
     cwd: installRoot,
     windowsHide: true,
     timeout: 12000,
     env: {...process.env, GIT_TERMINAL_PROMPT: '0', GCM_INTERACTIVE: 'never'}
    },
    (err, out) => {
     const value = /^password=(.+)$/m.exec(out)?.[1]?.trim()
     if (err || !value) reject(Error('GitHub login required'))
     else resolve(value)
    }
   )
   child.stdin?.on('error', () => {})
   child.stdin?.end('protocol=https\nhost=github.com\n\n')
  })
  const response = await fetch('https://api.github.com/repos/' + repo, {
   headers: {Authorization: 'Bearer ' + password, 'User-Agent': 'ORBIT'},
   redirect: 'error',
   signal: AbortSignal.timeout(10000)
  })
  if (response.ok) return response.json()
 }
}

async function list(cf: CF, path: string) {
 const items: any[] = []
 for (let page = 1; page <= 100; page++) {
  const {result, result_info: info} = await cf.request(path + (path.includes('?') ? '&' : '?') + 'per_page=50&page=' + page, 'GET', undefined, true)
  if (!Array.isArray(result)) throw Error('Cloudflare returned an incomplete list.')
  items.push(...result)
  if (info?.total_pages != null ? page >= info.total_pages : info?.total_count != null ? items.length >= info.total_count : result.length < 50) return items
  if (!result.length) break
 }
 throw Error('Could not verify the full Cloudflare list.')
}

// Only attach an unused hostname in the selected account. Never replace a
// different Worker, an existing DNS record, or a disabled domain.
async function checkDomain(cf: CF, hostname: string, worker: string) {
 const domains = await cf.request('/workers/domains?hostname=' + encodeURIComponent(hostname))
 if (domains.length) {
  if (domains.length !== 1 || domains[0].hostname !== hostname || domains[0].service !== worker || domains[0].enabled !== true)
   throw new SetupError('That hostname is already reserved. Choose another domain.')
  return
 }
 const labels = hostname.split('.')
 while (labels.length >= 2) {
  const name = labels.join('.')
  const zones = await cf.request('/zones?account.id=' + cf.account + '&name=' + name)
  if (zones.length) {
   const zone = zones[0]
   if (zones.length !== 1 || zone.name !== name || zone.account?.id !== cf.account || zone.status !== 'active')
    throw new SetupError('Check the Cloudflare zone and account for this hostname.')
   const records = await cf.request('/zones/' + zone.id + '/dns_records?name=' + hostname)
   if (!Array.isArray(records) || records.length) throw new SetupError('This hostname has DNS records. Choose an unused hostname.')
   return {hostname, service: worker, zone_id: zone.id}
  }
  labels.shift()
 }
 throw new SetupError('No active Cloudflare zone found for this hostname.')
}

function matches(pattern: string, branch: string) {
 // Workers Builds uses * wildcards. Escape all other characters.
 return new RegExp(
  '^' +
   pattern
    .split('*')
    .map(part => part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
    .join('.*') +
   '$'
 ).test(branch)
}
function overlapping(t: any, branch: string) {
 const test = (pattern: string) => matches(pattern, branch)
 return (!t.branch_includes.length || t.branch_includes.some(test)) && !t.branch_excludes.some(test)
}
function sameRepo(connection: any, repo: any) {
 return (
  connection?.provider_type === 'github' &&
  !connection.deleted_on &&
  connection.repo_id === repo.repo_id &&
  connection.provider_account_id === repo.provider_account_id
 )
}

export type Status = {
 connected: boolean
 message: string
 workers: string[]
 trigger?: string
 tag?: string
 url?: string
 githubUrl?: string
 ready?: boolean
 previewTag?: string
}
export async function setup(cf: CF, plan: Plan, apply: boolean, lookup = github, previewOnly = false): Promise<Status> {
 const {worker, domain, repo} = plan
 const status: Status = {connected: false, message: '', workers: []}
 const stop = (message: string) => ({...status, message})
 const keys = [cf.account + '/' + worker, ...(domain ? ['domain/' + domain] : [])]
 if (apply && keys.some(key => pending.has(key))) return stop('Worker setup is in progress. Refresh when it finishes.')
 if (apply)
  keys.forEach(key => {
   pending.add(key)
  })
 let step = 'listing Workers'
 try {
  const all = await list(cf, '/workers/workers')
  status.workers = all.map(w => w.name)
  if (!/^[a-z0-9_][a-z0-9_-]{0,62}$/.test(worker)) return stop('Choose a valid Worker name.')
  if (domain && (domain.length > 253 || !/^([a-z0-9][a-z0-9-]{0,62}\.)+[a-z]{2,63}$/.test(domain))) return stop('Enter a valid hostname.')
  if (plan.private && (domain || plan.preview)) return stop('Remove the public domain and previews for a private Worker.')
  let w = all.find(w => w.name === worker)
  if (plan.tag && plan.tag !== w?.id) return stop('Worker identity changed. Select the Worker again.')
  if (plan.existing && !w) return stop('Choose an existing Worker in this account.')
  if (w && previewOnly && (!w.subdomain?.enabled || w.references?.domains?.length !== 0))
   return stop('The preview Worker needs workers.dev enabled and no custom domains.')
  if (w && plan.private && (w.subdomain?.enabled !== false || w.subdomain?.previews_enabled !== false || w.references?.domains?.length !== 0))
   return stop('Check workers.dev, previews and custom domains before connecting a private Worker.')
  if (w && plan.preview && !w.subdomain?.previews_enabled) return stop('Enable preview URLs on this Worker first.')
  step = 'checking GitHub access'
  const parsed = parseGitHub('https://github.com/' + repo)
  if (repo !== parsed.owner + '/' + parsed.repo) return stop('Select a GitHub repository.')
  const gh = await lookup(repo).catch(() => null)
  if (
   gh?.full_name?.toLowerCase() !== repo.toLowerCase() ||
   gh.name?.toLowerCase() !== parsed.repo.toLowerCase() ||
   gh.owner?.login?.toLowerCase() !== parsed.owner.toLowerCase() ||
   !Number.isSafeInteger(gh.id) ||
   !Number.isSafeInteger(gh.owner?.id)
  )
   return stop('Check GitHub sign-in and access to the selected repository.')
  const connection = {
   provider_type: 'github',
   provider_account_id: String(gh.owner.id),
   provider_account_name: gh.owner.login,
   repo_id: String(gh.id),
   repo_name: gh.name
  }
  const triggers = async () => (await cf.request('/builds/workers/' + encodeURIComponent(w.id) + '/triggers')).filter((t: any) => !t.deleted_on)
  step = 'checking build triggers'
  const current: any[] = w ? await triggers() : []
  const desired = (previewOnly ? ['orbit-preview'] : ['orbit-deploy', ...(plan.preview ? ['orbit-preview'] : [])]).map(branch => ({
   trigger_name: worker + '-' + branch,
   build_command: plan.build,
   root_directory: plan.root,
   deploy_command: previewOnly || branch === 'orbit-deploy' ? plan.deploy : 'npx wrangler versions upload',
   branch_includes: [branch],
   branch_excludes: [],
   path_includes: ['*'],
   path_excludes: []
  }))
  const missing = []
  for (const spec of desired) {
   const branch = spec.branch_includes[0]
   const hits = current.filter(t => overlapping(t, branch))
   if (!hits.length) {
    missing.push(spec)
    continue
   }
   const t = hits[0]
   if (
    hits.length !== 1 ||
    !sameRepo(t.repo_connection, connection) ||
    t.external_script_id !== w.id ||
    (!t.trigger_uuid && !t.productionConfig) ||
    !t.build_token_uuid ||
    t.branch_includes.length !== 1 ||
    t.branch_includes[0] !== branch ||
    t.branch_excludes.length ||
    t.path_includes.length !== 1 ||
    t.path_includes[0] !== '*' ||
    t.path_excludes.length ||
    t.root_directory !== spec.root_directory ||
    t.build_command !== spec.build_command ||
    t.deploy_command !== spec.deploy_command
   )
    return stop('A conflicting Cloudflare trigger covers ' + branch + '. Review its repository, commands and filters.')
   if (branch === 'orbit-deploy') status.trigger = t.trigger_uuid
  }
  if (w && !plan.existing && !plan.tag && missing.length) return stop('This Worker already exists. Select it explicitly to connect it.')
  if (missing.length) {
   step = 'checking the build token'
   if (!cf.tokenId || !(await list(cf, '/builds/tokens')).some(t => t.build_token_uuid === cf.tokenId))
    return stop('Select an available Cloudflare Builds token for this account.')
  }
  step = 'checking the domain'
  const attach = domain ? await checkDomain(cf, domain, worker) : undefined
  // Cloudflare rejects domain attachment before a Worker's first deployment
  // (100124). Generated Wrangler builds already bind this exact hostname.
  // Keep the DNS collision check on setup and every manual publish.
  const bindOnDeploy = !!attach && plan.deploy.includes(JSON.stringify({pattern: domain, custom_domain: true}))
  if (!apply && ((attach && !bindOnDeploy) || missing.length))
   return {...stop('Ready to connect. Cloudflare will check GitHub app access during setup.'), ready: true}
  if (missing.length) {
   let saved = current.find(t => sameRepo(t.repo_connection, connection))?.repo_connection
   if (!saved) {
    // The Builds API supports idempotent PUT, but no list endpoint for connections.
    saved = await cf.request('/builds/repos/connections', 'PUT', connection).catch(() => null)
    if (!sameRepo(saved, connection) || !saved.repo_connection_uuid)
     return {
      ...stop('Grant the Cloudflare GitHub app access to this repository and check Workers Builds permissions.'),
      githubUrl: 'https://github.com/settings/installations'
     }
   }
   if (!w) {
    step = 'creating the Worker'
    w = await cf.request('/workers/workers', 'POST', {name: worker, subdomain: {enabled: !plan.private && !domain, previews_enabled: !!plan.preview}})
    if (!w?.id || w.name !== worker) return stop('Cloudflare did not confirm the new Worker.')
    status.workers.push(worker)
   }
   step = 'creating build triggers'
   for (const spec of missing) {
    const branch = spec.branch_includes[0]
    if ((await triggers()).some((t: any) => overlapping(t, branch))) return stop('Build triggers changed. Refresh before continuing.')
    const created = await cf.request('/builds/triggers', 'POST', {
     ...spec,
     external_script_id: w.id,
     build_token_uuid: cf.tokenId,
     repo_connection_uuid: saved.repo_connection_uuid
    })
    if (!created?.trigger_uuid && !created?.productionConfig) return stop('Cloudflare did not confirm the build trigger. Refresh setup.')
    if (branch === 'orbit-deploy') status.trigger = created.trigger_uuid
   }
  }
  if (attach && !bindOnDeploy) {
   step = 'attaching the domain'
   if (await checkDomain(cf, domain, worker)) {
    const result = await cf.request('/workers/domains', 'PUT', attach)
    if (result?.service !== worker || result.hostname !== domain || result.enabled !== true) return stop('Cloudflare did not confirm the domain.')
   }
  }
  status.tag = w.id
  if (domain && !bindOnDeploy) status.url = 'https://' + domain
  else if (!plan.private && w.subdomain?.enabled && /^https:\/\/[a-z0-9_-]+\.[a-z0-9-]+\.workers\.dev\/?$/.test(w.subdomain.url)) status.url = w.subdomain.url
  return {
   ...status,
   connected: true,
   message: 'Cloudflare Builds is connected to orbit-deploy.' + (bindOnDeploy ? ' The custom domain will attach on the first successful release.' : '')
  }
 } catch (error) {
  if (error instanceof SetupError) return stop(error.message)
  return stop('Cloudflare setup stopped while ' + step + '. Check access and refresh before retrying.')
 } finally {
  if (apply)
   keys.forEach(key => {
    pending.delete(key)
   })
 }
}
export class SetupError extends Error {}
