// Guarded rollback for Cloudflare Worker deployments. Runtime-neutral ES module:
// all API access goes through the injected account-scoped request(path,method,body).

/**
 * Account-scoped Cloudflare API call resolving to the response `result`. A caller that reads the result
 * names the documented shape of its endpoint; otherwise it stays unknown until validated.
 * @typedef {<Result = unknown>(path: string, method?: string, body?: object) => Promise<Result>} AccountRequest
 */
/** @typedef {{version_id: string, percentage: number}} DeploymentVersion */
/**
 * A Worker deployment accepted by latestPair: UUID id, zoned ISO 8601 created_on and one version at 100%.
 * @typedef {{id: string, created_on: string, versions: DeploymentVersion[], source?: unknown, annotations?: {[key: string]: unknown} | null}} Deployment
 */
/** @typedef {{current: Deployment, previous: Deployment | null}} DeploymentPair */
/** @typedef {{worker: string, currentId: string, previousId: string, previousVersion: string, request: AccountRequest}} RollbackRequest */

const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/
const NAME = /^[a-z0-9_][a-z0-9_-]{0,62}$/
// ISO 8601 with an explicit zone; Date.parse alone accepts loose, locale-dependent input.
const TIME = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,9})?(?:Z|[+-]\d\d:\d\d)$/

/**
 * @param {RegExp} pattern
 * @param {unknown} value
 * @returns {value is string}
 */
const valid = (pattern, value) => typeof value === 'string' && pattern.test(value)
/** @param {{versions?: unknown}} d */
const single = d => Array.isArray(d.versions) && d.versions.length === 1 && d.versions[0]?.percentage === 100 && valid(UUID, d.versions[0].version_id)
/** @param {Deployment} d */
const versionOf = d => d.versions[0].version_id

// Newest deployment and the one immediately before it, as the original objects. Malformed,
// duplicate, tied or split state throws; previous is null for a first release.
/**
 * @param {unknown} result
 * @returns {DeploymentPair}
 */
export function latestPair(result) {
 const list = typeof result === 'object' && result !== null && 'deployments' in result ? result.deployments : undefined
 if (!Array.isArray(list) || !list.length) throw Error('Invalid Worker deployment list')
 const rows = Array.from(list, d => {
  const at = valid(TIME, d?.created_on) ? Date.parse(d.created_on) : NaN
  if (!valid(UUID, d?.id) || !Number.isFinite(at)) throw Error('Invalid Worker deployment list')
  return {d, at}
 }).sort((a, b) => b.at - a.at)
 if (new Set(rows.map(r => r.d.id)).size < rows.length || rows.slice(1, 3).some((r, i) => r.at === rows[i].at)) throw Error('Ambiguous Worker deployment order')
 const current = rows[0].d,
  previous = rows[1]?.d ?? null
 if (!single(current) || (previous && !single(previous))) throw Error('Latest Worker deployments must each serve a single version at 100%')
 return {current, previous}
}

// Redeploys previousVersion at 100% only while the live history starts with currentId then previousId,
// previousId serves exactly previousVersion and currentId serves a different version.
/** @param {Partial<RollbackRequest>} [options] */
export async function guardedRollback({worker, currentId, previousId, previousVersion, request} = {}) {
 if (
  typeof request !== 'function' ||
  !valid(NAME, worker) ||
  currentId === previousId ||
  !valid(UUID, currentId) ||
  !valid(UUID, previousId) ||
  !valid(UUID, previousVersion)
 )
  throw Error('Invalid rollback request')
 const path = '/workers/scripts/' + worker + '/deployments'
 const read = async () => {
  let result
  try {
   result = await request(path)
  } catch {
   throw Error('Could not read Worker deployments')
  }
  return latestPair(result)
 }
 const check = async () => {
  const {current, previous} = await read()
  if (current.id !== currentId || previous?.id !== previousId) throw Error('Worker deployments changed; rollback skipped')
  if (versionOf(previous) !== previousVersion) throw Error('Previous deployment is not the last known good version')
  if (versionOf(current) === previousVersion) throw Error('Current deployment already serves the last known good version')
 }
 await check()
 await check() // Recheck immediately before writing; a deploy landing in between aborts.
 try {
  await request(path, 'POST', {strategy: 'percentage', versions: [{version_id: previousVersion, percentage: 100}]})
 } catch {
  throw Error('Cloudflare did not confirm the rollback')
 }
 // Verified only when a new deployment serving previousVersion sits directly above currentId.
 const after = await read().catch(() => null)
 if (after?.previous?.id !== currentId || versionOf(after.current) !== previousVersion) throw Error('Rollback sent but not verified')
 return {deploymentId: after.current.id, version: previousVersion}
}
