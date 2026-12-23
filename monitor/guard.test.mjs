import {test} from 'node:test'
import assert from 'node:assert/strict'
import {guardedRollback, latestPair} from './guard.mjs'

/** @typedef {import('./guard.mjs').AccountRequest} AccountRequest */
/** @typedef {import('./guard.mjs').RollbackRequest} RollbackRequest */
/**
 * A deployment version as the fake API stores it. The percentage stays unknown, since tests store invalid values.
 * @typedef {{version_id: string, percentage: unknown}} FixtureVersion
 */
/**
 * A deployment as the fake API stores and returns it. Tests corrupt its fields to exercise validation.
 * @typedef {{id: string, created_on: string, source: string, strategy: string, versions: FixtureVersion[]}} FixtureDeployment
 */
/**
 * The body guardedRollback posts to redeploy a version.
 * @typedef {{strategy: string, versions: FixtureVersion[]}} RollbackBody
 */
/** @typedef {[method: string, path: string] | [method: string, path: string, body: object]} Call */
/** @typedef {{beforeRead?: (n: number, list: FixtureDeployment[]) => void, write?: (body: object | undefined, list: FixtureDeployment[]) => unknown}} CloudHooks */
/** @typedef {(path: string, method?: string, body?: object) => Promise<unknown>} FakeApi */
/**
 * guardedRollback as plain JavaScript may call it: the runtime checks must reject options that the types forbid.
 * @typedef {{guardedRollback(options?: Partial<Record<keyof RollbackRequest, unknown>>): Promise<unknown>}} UncheckedGuard
 */

/** @param {number} n */
const uuid = n => 'd0e5' + String(n).padStart(4, '0') + '-7c1a-4b2e-9f3d-5a6b7c8d9e0f'
const V = {old: uuid(1), good: uuid(2), bad: uuid(3)}
const D = {old: uuid(11), good: uuid(12), bad: uuid(13), restore: uuid(14), other: uuid(15)}
const PATH = '/workers/scripts/app/deployments'
const SECRET = 'cfut_upstream_secret'
/** @param {number} minute */
const at = minute => '2026-12-21T10:' + String(minute).padStart(2, '0') + ':00.123456Z'
// A version ID serves 100%; [versionId,percentage] pairs describe a split.
/**
 * @param {string} id
 * @param {number} minute
 * @param {...(string | [string, number])} versions
 * @returns {FixtureDeployment}
 */
const dep = (id, minute, ...versions) => ({
 id,
 created_on: at(minute),
 source: 'wrangler',
 strategy: 'percentage',
 versions: versions.map(v => (Array.isArray(v) ? {version_id: v[0], percentage: v[1]} : {version_id: v, percentage: 100}))
})
const history = () => [dep(D.bad, 3, V.bad), dep(D.good, 2, V.good), dep(D.old, 1, V.old)]
/**
 * @param {AccountRequest} request
 * @returns {RollbackRequest}
 */
const options = request => ({worker: 'app', currentId: D.bad, previousId: D.good, previousVersion: V.good, request})
/**
 * @param {string} message
 * @returns {(error: unknown) => boolean}
 */
const safe = message => error => error instanceof Error && error.message === message && !('cause' in error)
/** @type {UncheckedGuard} */
const unchecked = {guardedRollback}

/**
 * Serves a fake account API to the monitor. As with the real client, whose results are parsed JSON,
 * each caller names the result shape it expects, which the fake cannot prove.
 * @param {FakeApi} api
 * @returns {AccountRequest}
 */
function account(api) {
 /**
  * @template Result
  * @overload
  * @param {string} path
  * @param {string} [method]
  * @param {object} [body]
  * @returns {Promise<Result>}
  */
 /**
  * @param {string} path
  * @param {string} [method]
  * @param {object} [body]
  */
 function request(path, method, body) {
  return api(path, method, body)
 }
 return request
}

/**
 * @param {unknown} value
 * @returns {value is FixtureVersion}
 */
const isVersion = value => typeof value === 'object' && value !== null && 'version_id' in value && typeof value.version_id === 'string'
/**
 * @param {unknown} body
 * @returns {body is RollbackBody}
 */
function isRollbackBody(body) {
 if (typeof body !== 'object' || body === null || !('strategy' in body) || !('versions' in body)) return false
 return typeof body.strategy === 'string' && Array.isArray(body.versions) && body.versions.every(isVersion)
}

// In-memory deployments API. beforeRead(n,list) runs before the nth GET; write(body,list) replaces the default POST.
/**
 * @param {FixtureDeployment[]} [list]
 * @param {CloudHooks} [hooks]
 */
function cloud(list = history(), {beforeRead, write} = {}) {
 /** @type {Call[]} */
 const calls = []
 let reads = 0
 /**
  * @param {string} path
  * @param {string} [method]
  * @param {object} [body]
  */
 async function request(path, method = 'GET', body) {
  calls.push(body === undefined ? [method, path] : [method, path, body])
  if (path !== PATH) throw Error('Unexpected path ' + SECRET)
  if (method === 'POST') {
   if (write) return write(body, list)
   if (!isRollbackBody(body)) throw Error('Unexpected body ' + SECRET)
   list.unshift({id: D.restore, created_on: at(4), source: 'api', strategy: body.strategy, versions: structuredClone(body.versions)})
   return structuredClone(list[0])
  }
  beforeRead?.(++reads, list)
  return structuredClone({deployments: list})
 }
 return {request: account(request), calls, methods: () => calls.map(call => call[0])}
}

test('latestPair returns the raw newest pair ordered by instant', () => {
 const list = [dep(D.old, 1, V.old), dep(D.bad, 3, V.bad), dep(D.good, 2, V.good)]
 const pair = latestPair({deployments: list})
 assert.equal(pair.current, list[1])
 assert.equal(pair.previous, list[2])
 assert.deepEqual(
  list.map(d => d.id),
  [D.old, D.bad, D.good]
 )
 // Offsets and fractional seconds compare as instants, not strings.
 const mixed = ['2026-12-21T11:30:00+01:00', '2026-12-21T10:30:01Z', '2026-12-21T10:30:01.5Z'].map((created_on, i) => ({
  ...dep(uuid(20 + i), 0, V.good),
  created_on
 }))
 assert.deepEqual(latestPair({deployments: mixed}), {current: mixed[2], previous: mixed[1]})
 // Older entries never affect the pair.
 const {current, previous} = latestPair({deployments: [...history(), dep(uuid(30), 0, [V.old, 50], [V.good, 50]), dep(uuid(31), 0, V.old)]})
 assert.deepEqual([current.id, previous?.id], [D.bad, D.good])
 const first = dep(D.bad, 3, V.bad)
 assert.deepEqual(latestPair({deployments: [first]}), {current: first, previous: null})
})

test('latestPair rejects malformed, ambiguous or split history', () => {
 /** @param {(list: FixtureDeployment[]) => void} change */
 const edit = change => {
  const list = history()
  change(list)
  return {deployments: list}
 }
 const cases = [
  [undefined, /^Invalid/],
  [null, /^Invalid/],
  [[], /^Invalid/],
  [{deployments: []}, /^Invalid/],
  [{deployments: {}}, /^Invalid/],
  [edit(/** @param {Array<FixtureDeployment | null>} l */ l => l.push(null)), /^Invalid/],
  [
   edit(l => {
    l[2].id = '../../secrets'
   }),
   /^Invalid/
  ],
  [
   edit(l => {
    l[0].id = l[0].id.toUpperCase()
   }),
   /^Invalid/
  ],
  [
   edit(l => {
    l[2].created_on = '1'
   }),
   /^Invalid/
  ],
  [
   edit(l => {
    l[1].created_on = '2026-12-21T10:02:00'
   }),
   /^Invalid/
  ],
  [edit(/** @param {Partial<FixtureDeployment>[]} l */ l => delete l[0].created_on), /^Invalid/],
  [
   edit(l => {
    l[2].id = l[0].id
   }),
   /^Ambiguous/
  ],
  [
   edit(l => {
    l[1].created_on = l[0].created_on
   }),
   /^Ambiguous/
  ],
  [
   edit(l => {
    l[2].created_on = l[1].created_on
   }),
   /^Ambiguous/
  ],
  [
   edit(l => {
    l[0] = dep(D.bad, 3, V.bad, [V.good, 0])
   }),
   /single version/
  ],
  [
   edit(l => {
    l[1] = dep(D.good, 2, [V.good, 50], [V.old, 50])
   }),
   /single version/
  ],
  [
   edit(l => {
    l[0].versions[0].percentage = '100'
   }),
   /single version/
  ],
  [
   edit(l => {
    l[1].versions[0].version_id = 'latest'
   }),
   /single version/
  ],
  [edit(/** @param {Partial<FixtureDeployment>[]} l */ l => delete l[0].versions), /single version/]
 ]
 cases.forEach(([input, message], i) => {
  assert.throws(() => latestPair(input), {message}, 'case ' + i)
 })
})

test('guardedRollback restores the exact previous version and verifies it is live', async () => {
 const {request, calls} = cloud()
 assert.deepEqual(await guardedRollback(options(request)), {deploymentId: D.restore, version: V.good})
 const body = {strategy: 'percentage', versions: [{version_id: V.good, percentage: 100}]}
 assert.deepEqual(calls, [
  ['GET', PATH],
  ['GET', PATH],
  ['POST', PATH, body],
  ['GET', PATH]
 ])
})

test('guardedRollback rejects unsafe names and IDs before any request', async () => {
 const {request, calls} = cloud()
 const cases = [
  {worker: '../app'},
  {worker: 'app/x'},
  {worker: 'app?x=1'},
  {worker: '-app'},
  {worker: 'App'},
  {worker: ''},
  {worker: 'a'.repeat(64)},
  {worker: ['app']},
  {currentId: 'latest'},
  {previousId: D.bad},
  {previousId: D.good.toUpperCase()},
  {previousVersion: V.good + '/..'},
  {previousVersion: undefined},
  {request: 'GET'}
 ]
 for (const change of cases) await assert.rejects(unchecked.guardedRollback({...options(request), ...change}), {message: 'Invalid rollback request'})
 await assert.rejects(guardedRollback(), {message: 'Invalid rollback request'})
 assert.deepEqual(calls, [])
})

test('guardedRollback refuses unless the live pair matches exactly', async () => {
 /** @type {Array<[(list: FixtureDeployment[]) => void, RegExp]>} */
 const cases = [
  [l => l.unshift(dep(D.other, 4, V.old)), /changed/], // newer deployment
  [
   l => {
    l[1].id = D.other
   },
   /changed/
  ], // different previous deployment
  [l => l.splice(1), /changed/], // no previous deployment
  [
   l => {
    l[1].versions[0].version_id = V.old
   },
   /^Previous deployment is not/
  ],
  [
   l => {
    l[0].versions[0].version_id = V.good
   },
   /already serves/
  ],
  [
   l => {
    l[0] = dep(D.bad, 3, [V.bad, 90], [V.good, 10])
   },
   /single version/
  ],
  [
   l => {
    l[1].versions[0].percentage = 99
   },
   /single version/
  ]
 ]
 for (const [change, message] of cases) {
  const list = history()
  change(list)
  const {request, methods} = cloud(list)
  await assert.rejects(guardedRollback(options(request)), {message})
  assert.deepEqual(methods(), ['GET'])
 }
})

test('guardedRollback aborts when deployments change before the write', async () => {
 const {request, methods} = cloud(history(), {
  beforeRead: (n, list) => {
   if (n === 2) list.unshift(dep(D.other, 4, V.old))
  }
 })
 await assert.rejects(guardedRollback(options(request)), {message: /changed/})
 assert.deepEqual(methods(), ['GET', 'GET'])
})

test('guardedRollback never leaks upstream errors or responses', async () => {
 const fail = async () => {
  throw Error(SECRET)
 }
 await assert.rejects(guardedRollback(options(fail)), safe('Could not read Worker deployments'))
 const malformed = account(async () => ({deployments: [{id: SECRET, created_on: SECRET}]}))
 await assert.rejects(guardedRollback(options(malformed)), safe('Invalid Worker deployment list'))
 const {request, methods} = cloud(history(), {write: fail})
 await assert.rejects(guardedRollback(options(request)), safe('Cloudflare did not confirm the rollback'))
 assert.deepEqual(methods(), ['GET', 'GET', 'POST'])
})

test('guardedRollback reports a restore that is not live directly above the failed deployment', async () => {
 const restore = () => dep(D.restore, 5, V.good)
 /** @type {CloudHooks[]} */
 const cases = [
  {write: () => ({})}, // accepted but never applied
  {
   write: (_, l) => {
    l.unshift(restore(), dep(D.other, 4, V.old))
   }
  }, // another deploy landed before the restore
  {
   write: (_, l) => {
    l.unshift(restore(), dep(D.other, 6, V.old))
   }
  }, // another deploy landed after the restore
  {
   beforeRead: n => {
    if (n === 3) throw Error(SECRET)
   }
  } // verification read failed
 ]
 for (const hooks of cases) {
  const {request, methods} = cloud(history(), hooks)
  await assert.rejects(guardedRollback(options(request)), safe('Rollback sent but not verified'))
  assert.deepEqual(methods(), ['GET', 'GET', 'POST', 'GET'])
 }
})
