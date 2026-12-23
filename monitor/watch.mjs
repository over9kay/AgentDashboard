import {latestPair, guardedRollback} from './guard.mjs'
import {probe, classify, validateProbe} from './probes.mjs'

/** @typedef {import('./guard.mjs').AccountRequest} AccountRequest */
/** @typedef {import('./guard.mjs').Deployment} Deployment */
/** @typedef {import('./guard.mjs').DeploymentPair} DeploymentPair */
/** @typedef {import('./probes.mjs').ProbeInput} ProbeInput */
/** @typedef {import('./probes.mjs').Sample} Sample */
/** @typedef {'DASHBOARD' | 'GAME'} ServiceName */
/** @typedef {{fetch(request: Request): Promise<Response>}} ServiceBinding */
/**
 * Worker bindings the monitor reads: API credentials and the service bindings of private targets.
 * @typedef {{CF_TOKEN?: string, ACCOUNT: string} & Record<ServiceName, ServiceBinding>} MonitorEnv
 */
/** @typedef {'pending' | 'healthy' | 'degraded' | 'down' | 'disabled'} Health */
/** @typedef {'recovery' | 'warning' | 'failure' | 'skipped' | 'rollback' | 'restored'} IncidentKind */
/** @typedef {{at: number, kind: IncidentKind, message: string}} Incident */
/**
 * Fields a target is created from; private and autoRollback count only when exactly true.
 * @typedef {{worker: string, tag: string, url: string, label?: string, private?: boolean, binding?: ServiceName, path?: string, expect?: string, autoRollback?: unknown}} TargetInput
 */
/**
 * @typedef {{
 *  worker: string, tag: string, label: string, private: boolean, binding?: ServiceName, url: string, path: string, expect: string, status: number,
 *  enabled: boolean, autoRollback: boolean, revision: number, incidents: Incident[], state: Health, checkedAt: number, version: string
 * }} Target
 */
/** @typedef {{id: string, version: string, at: number}} Baseline */
/**
 * A target as its Watch object stores it. armedAt is set on storing; the other added fields appear once checks run.
 * @typedef {Target & {armedAt: number, good?: Baseline | null, failures?: number, successes?: number, outage?: boolean, deployment?: string, attempt?: string, error?: string}} State
 */
/**
 * Unvalidated registration request from a device.
 * @typedef {{worker?: unknown, tag?: unknown, domain?: unknown, repo?: unknown, private?: unknown, autoRollback?: unknown}} Registration
 */
/**
 * Unvalidated settings change from the dashboard.
 * @typedef {ProbeInput & {revision?: unknown, enabled?: unknown, autoRollback?: unknown}} SettingsChange
 */
/** @typedef {{request: AccountRequest, sample: () => Promise<Sample>, save: () => Promise<void>}} CheckDeps */
/**
 * Cloudflare API results read below. Values the monitor relies on are compared before use.
 * @typedef {{default_environment?: {script?: {tag?: unknown} | null} | null}} CloudService
 * @typedef {{hostname?: unknown, service?: unknown, enabled?: unknown, environment?: unknown}} CloudDomain
 * @typedef {{subdomain?: unknown}} CloudSubdomain
 * @typedef {{enabled?: unknown}} CloudScriptSubdomain
 * @typedef {{created_on: string, running_on?: string | null, stopped_on: string, build_outcome?: unknown, build_trigger_metadata?: {branch?: unknown} | null}} Build
 */

const minute = 60000
/** @type {TargetInput[]} */
export const defaults = [
 {
  worker: 'orbit-studio-private',
  label: 'AgentDashboard',
  tag: '45b07df35a244e81b15eca50078c7000',
  private: true,
  url: '',
  binding: 'DASHBOARD',
  path: '/orbit/app',
  expect: 'id="root"'
 },
 {
  worker: 'kugelbrause',
  label: 'Super Funky Ball',
  tag: '257ea5a616b045c79fff3c3de443650e',
  private: false,
  url: 'https://superfunkyball.liquidbrain.games',
  binding: 'GAME',
  path: '/api/lobbies',
  expect: '"rooms"'
 }
]
/**
 * @param {MonitorEnv} env
 * @returns {AccountRequest}
 */
export function cloud(env) {
 return async (path, method = 'GET', body) => {
  if (!env.CF_TOKEN || !/^\/(workers|builds)\//.test(path) || path.includes('..')) throw Error('Missing monitoring configuration')
  const response = await fetch('https://api.cloudflare.com/client/v4/accounts/' + env.ACCOUNT + path, {
   method,
   redirect: 'manual',
   headers: {Authorization: 'Bearer ' + env.CF_TOKEN, 'Content-Type': 'application/json'},
   body: body && JSON.stringify(body),
   signal: AbortSignal.timeout(6000)
  })
  if (!response.ok) throw Error('Cloudflare declined the request (' + response.status + ')')
  const data = await response.json()
  if (!data.success) throw Error('Cloudflare could not confirm the request')
  return data.result
 }
}

/**
 * @param {TargetInput} input
 * @returns {Target}
 */
export function target(input) {
 return {
  worker: input.worker,
  tag: input.tag,
  label: input.label || input.worker,
  private: input.private === true,
  binding: input.binding,
  url: input.url,
  path: input.path || '/',
  expect: input.expect || '',
  status: 200,
  enabled: true,
  autoRollback: input.autoRollback === true,
  revision: 1,
  incidents: [],
  state: 'pending',
  checkedAt: 0,
  version: ''
 }
}

// Device registration can select only an existing production build on this account.
// New private services need a deliberately provisioned service binding.
/**
 * @param {Registration} input
 * @param {AccountRequest} request
 * @returns {Promise<Target>}
 */
export async function register(input, request) {
 const {worker, tag, domain, repo} = input
 if (
  typeof tag !== 'string' ||
  typeof repo !== 'string' ||
  typeof worker !== 'string' ||
  !/^[a-z0-9][a-z0-9-]{0,62}$/.test(worker) ||
  worker.endsWith('-preview') ||
  ['orbit-watch-private', 'liquidbrain-start'].includes(worker) ||
  !/^[a-f0-9]{32}$/.test(tag) ||
  !/^[\w.-]+\/[\w.-]+$/.test(repo)
 )
  throw Error('Invalid production target')
 const fixed = defaults.find(item => item.worker === worker)
 if (fixed) {
  if (tag !== fixed.tag) throw Error('Worker identity changed')
  return target(fixed)
 }
 if (input.private) throw Error('Private binding required')
 /** @type {CloudService} */
 const service = await request('/workers/services/' + worker)
 if (service.default_environment?.script?.tag !== tag) throw Error('Worker identity changed')
 let url
 if (domain) {
  if (typeof domain !== 'string' || !/^(?:[a-z0-9-]{1,63}\.)+[a-z]{2,63}$/.test(domain)) throw Error('Invalid hostname')
  /** @type {CloudDomain[]} */
  const domains = await request('/workers/domains?hostname=' + domain)
  if (!domains.some(d => d.hostname === domain && d.service === worker && d.enabled && d.environment === 'production')) throw Error('Unverified domain')
  url = 'https://' + domain
 } else {
  /** @type {CloudSubdomain} */
  const {subdomain} = await request('/workers/subdomain')
  if (typeof subdomain !== 'string' || !/^[a-z0-9-]{1,63}$/.test(subdomain)) throw Error('No public endpoint')
  /** @type {CloudScriptSubdomain} */
  const script = await request('/workers/scripts/' + worker + '/subdomain')
  if (!script.enabled) throw Error('No public endpoint')
  url = 'https://' + worker + '.' + subdomain + '.workers.dev'
 }
 return target({worker, tag, url, label: repo.split('/')[1], autoRollback: input.autoRollback})
}

/**
 * @param {State} s
 * @param {SettingsChange} d
 */
export function change(s, d) {
 if (s.revision !== d.revision || typeof d.autoRollback !== 'boolean' || typeof d.enabled !== 'boolean') throw Error('Refresh and try again')
 const fields = validateProbe(d)
 const reset = s.enabled !== d.enabled || s.path !== fields.path || s.expect !== fields.expect || s.status !== fields.status
 if (reset) {
  s.good = null
  s.failures = s.successes = 0
  s.state = d.enabled ? 'pending' : 'disabled'
  s.checkedAt = 0
  s.error = ''
 }
 Object.assign(s, fields, {enabled: d.enabled, autoRollback: d.enabled && d.autoRollback, revision: s.revision + 1})
 // A change of policy never arms an already deployed release.
 s.armedAt = Date.now()
 return reset
}

/**
 * @param {Build[]} builds
 * @param {Deployment} current
 */
export function matches(builds, current) {
 const at = Date.parse(current.created_on)
 const latest = builds.slice().sort((a, b) => Date.parse(b.created_on) - Date.parse(a.created_on))[0]
 return (
  current.source === 'wrangler' &&
  current.annotations?.['workers/triggered_by'] === 'deployment' &&
  latest?.build_trigger_metadata?.branch === 'orbit-deploy' &&
  latest.build_outcome === 'success' &&
  Date.parse(latest.running_on || latest.created_on) <= at &&
  at <= Date.parse(latest.stopped_on) + 1000
 )
}

/**
 * @param {Target} s
 * @param {IncidentKind} kind
 * @param {string} message
 */
function incident(s, kind, message) {
 if (s.incidents[0]?.message === message && s.incidents[0]?.kind === kind) return
 s.incidents.unshift({at: Date.now(), kind, message})
 s.incidents.length = Math.min(40, s.incidents.length)
}

/**
 * @param {State} s
 * @param {CheckDeps} deps
 */
export async function check(s, {request, sample, save}) {
 if (!s.enabled) return
 const path = '/workers/scripts/' + s.worker + '/deployments'
 const pair = await request(path)
  .then(latestPair)
  .catch(() => null)
 /** @type {Partial<DeploymentPair>} */
 const {current, previous} = pair || {}
 if (s.deployment !== current?.id) {
  s.deployment = current?.id
  s.version = current?.versions[0].version_id || ''
  s.successes = s.failures = 0
 }
 const result = await sample()
 s.checkedAt = result.at
 const failure = classify(result)
 if (result.ok) {
  if (s.outage) incident(s, 'recovery', 'Probe recovered with HTTP ' + result.code + '.')
  s.outage = false
  s.failures = 0
  s.successes = (s.successes ?? 0) + 1
  // Require independent healthy samples after edge propagation. Preserve the
  // prior baseline during a new release until this one has settled.
  if (current && s.successes >= 2 && result.at - Date.parse(current.created_on) >= 45000) {
   s.good = {id: current.id, version: s.version, at: result.at}
  }
  s.state = pair ? 'healthy' : 'degraded'
  s.error = pair ? '' : 'Serving traffic. Cannot verify a single active Worker version.'
  if (!pair) incident(s, 'warning', s.error)
  else if (s.incidents[0]?.message === 'Serving traffic. Cannot verify a single active Worker version.')
   incident(s, 'recovery', 'Cloudflare confirmed the active Worker version.')
  return
 }
 s.successes = 0
 const mismatch = failure === 'assertion' && result.code === s.status && s.expect && result.reason.includes('was not found')
 s.failures = failure === 'server' || mismatch ? (s.failures ?? 0) + 1 : 0
 s.state = 'down'
 s.error = result.reason || 'Health check failed.'
 if (!s.outage) incident(s, 'failure', s.error)
 s.outage = true
 if (!s.autoRollback || !current || s.failures < 3 || s.attempt === current.id) return
 const created = Date.parse(current.created_on)
 const age = result.at - created
 if (
  !previous ||
  s.good?.id !== previous.id ||
  s.good.version !== previous.versions[0].version_id ||
  created < s.armedAt ||
  age < 0 ||
  age > 10 * minute ||
  created - s.good.at > 5 * minute ||
  created < s.good.at
 ) {
  incident(s, 'skipped', 'No recent, healthy predecessor for this release. Deployment unchanged.')
  return
 }
 /** @type {Build[]} */
 const builds = await request('/builds/workers/' + s.tag + '/builds?per_page=5')
 if (!matches(builds, current)) {
  incident(s, 'skipped', 'Waiting for a matching successful orbit-deploy build. Deployment unchanged.')
  return
 }
 // Revalidate public custom domains in case a hostname moved since setup.
 if (!s.binding && !s.url.endsWith('.workers.dev')) {
  const hostname = new URL(s.url).hostname
  /** @type {CloudDomain[]} */
  const list = await request('/workers/domains?hostname=' + hostname)
  if (!list.some(d => d.hostname === hostname && d.enabled && d.service === s.worker && d.environment === 'production')) {
   incident(s, 'skipped', 'The custom domain is no longer verified for this Worker.')
   return
  }
 }
 // Durable write before the first possible side effect. A lost response must
 // never lead to a second write for this deployment.
 s.attempt = current.id
 incident(s, 'rollback', 'Restoring the last healthy version after three failed checks.')
 await save()
 try {
  const restored = await guardedRollback({worker: s.worker, currentId: current.id, previousId: previous.id, previousVersion: s.good.version, request})
  s.version = restored.version
  s.deployment = restored.deploymentId
  s.failures = s.successes = 0
  s.state = 'pending'
  s.error = 'Waiting for the restored version to pass its probe.'
  incident(s, 'restored', 'Restored ' + s.version.slice(0, 8) + '. Checking recovery.')
 } catch (error) {
  s.error = error instanceof Error ? error.message : String(error)
  incident(s, 'warning', s.error)
 }
}

/**
 * @param {Target} s
 * @param {MonitorEnv} env
 */
export function measure(s, env) {
 return probe(s, req => (s.binding ? env[s.binding].fetch(req) : fetch(req)))
}
