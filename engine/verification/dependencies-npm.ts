import childProcess from 'node:child_process'
import {createRequire} from 'node:module'
import {lstat, mkdtemp, open, realpath, rmdir, unlink, writeFile} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import path from 'node:path'
import https from 'node:https'
import {Readable, Transform, Writable} from 'node:stream'
import {pipeline} from 'node:stream/promises'

const gitExe = 'C:\\Program Files\\Git\\cmd\\git.exe'
const nodeExe = 'C:\\Program Files\\nodejs\\node.exe'
const npmModules = 'C:\\Program Files\\nodejs\\node_modules\\npm\\node_modules\\'
const requireInstalled = createRequire(import.meta.url)
const invalid = 'Automatic cache fill needs a public registry.npmjs.org lockfile with SHA-512 integrity and no local dependencies.'
const missing = 'Commit package.json and a version 2 or 3 package-lock.json or npm-shrinkwrap.json before automatic dependency setup.'
const failed = 'Could not verify or cache public npm dependencies. Check network access and the committed lockfile.'
const registry = 'https://registry.npmjs.org/'
type Archive = {url: string; integrity: string}
type Json = Record<string, any>
const object = (value: unknown): value is Json => !!value && typeof value === 'object' && !Array.isArray(value)
function ensure(value: unknown): asserts value {
 if (!value) throw Error(invalid)
}
function packageName(name: unknown): name is string {
 return typeof name === 'string' && name.length <= 214 && /^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/i.test(name)
}
function validateArchive({url, integrity}: Archive) {
 ensure(
  typeof url === 'string' &&
   url.startsWith(registry) &&
   /^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*\/-\/[a-z0-9][a-z0-9._+-]*\.tgz$/i.test(url.slice(registry.length))
 )
 ensure(
  typeof integrity === 'string' &&
   /^sha512-[A-Za-z0-9+/]{86}==$/.test(integrity) &&
   Buffer.from(integrity.slice(7), 'base64').toString('base64') === integrity.slice(7)
 )
}

function metadata(pkg: unknown, source: 'project' | 'registry' = 'project'): asserts pkg is Json {
 const semver = requireInstalled(npmModules + 'semver')
 function specs(map: unknown) {
  if (map === undefined) return
  ensure(object(map))
  for (const [name, value] of Object.entries(map)) {
   ensure(packageName(name) && typeof value === 'string' && value.length <= 512 && value.trim())
   // npm aliases are common for optional platform-specific binaries.
   const alias = /^npm:(@?[^@]+)@(.+)$/.exec(value)
   if (alias) ensure(packageName(alias[1]))
   const range = alias ? alias[2] : value
   ensure(!/[\\/:#%]/.test(range) && semver.validRange(range))
  }
 }
 ensure(object(pkg) && !pkg.link && !pkg.inBundle && !pkg.overrides && !pkg.bundleDependencies && !pkg.bundledDependencies)
 // Published packages can describe their own source workspaces (e.g. ESLint).
 // Only the project root activates workspaces. Still check every dependency edge.
 ensure(source === 'registry' || !pkg.workspaces)
 for (const key of ['dependencies', 'devDependencies', 'optionalDependencies', 'peerDependencies']) specs(pkg[key])
}

// Validate the entire graph, even platform-incompatible optional packages,
// before making the first archive request. No manifest commands enter the worker.
export function lockedNpmArchives(manifest: unknown, lock: unknown): Archive[] {
 ensure(object(manifest) && object(lock) && [2, 3].includes(lock.lockfileVersion) && object(lock.packages))
 const semver = requireInstalled(npmModules + 'semver')
 const archives = new Map<string, Archive>()
 metadata(manifest)
 metadata(lock.packages[''])
 ensure(!lock.workspaces && !lock.overrides)
 for (const [key, pkg] of Object.entries(lock.packages)) {
  if (!key) continue
  const names = key.split('node_modules/')
  ensure(names.shift() === '' && names.length > 0 && names.length <= 64)
  const leaf = names.pop()
  ensure(packageName(leaf) && names.every(n => n.endsWith('/') && packageName(n.slice(0, -1))))
  metadata(pkg, 'registry')
  const name = pkg.name ?? leaf
  ensure(packageName(name) && typeof pkg.version === 'string' && /^[0-9][a-z0-9.+-]{0,127}$/i.test(pkg.version) && semver.valid(pkg.version))
  const url = registry + name + '/-/' + name.split('/').at(-1) + '-' + pkg.version + '.tgz'
  const integrity = pkg.integrity
  ensure(pkg.resolved === url)
  validateArchive({url, integrity})
  ensure(!archives.has(url) || archives.get(url)?.integrity === integrity)
  archives.set(url, {url, integrity})
 }
 // v2 carries a second legacy graph. It must reference the very same archives.
 function legacy(deps: unknown, depth: number) {
  if (deps === undefined) return
  ensure(object(deps) && depth < 64)
  for (const [key, pkg] of Object.entries(deps)) {
   ensure(
    packageName(key) &&
     object(pkg) &&
     !pkg.link &&
     typeof pkg.version === 'string' &&
     (semver.valid(pkg.version) || /^npm:[^:]+@[\w.+-]+$/.test(pkg.version)) &&
     archives.has(pkg.resolved) &&
     archives.get(pkg.resolved)?.integrity === pkg.integrity
   )
   metadata({dependencies: pkg.requires})
   legacy(pkg.dependencies, depth + 1)
  }
 }
 legacy(lock.dependencies, 0)
 ensure(archives.size <= 5000)
 return [...archives.values()]
}

function command(exe: string, args: string[], cwd: string, env: NodeJS.ProcessEnv, signal: AbortSignal, input = '') {
 signal.throwIfAborted()
 return new Promise<string>((resolve, reject) => {
  const child = childProcess.execFile(
   exe,
   args,
   {cwd, env, signal, windowsHide: true, timeout: exe === gitExe ? 15000 : 300000, encoding: 'utf8', maxBuffer: 12 * 1024 * 1024},
   (error, text) => (error ? reject(Error(failed)) : resolve(text))
  )
  child.stdin?.on('error', () => {})
  child.stdin?.end(input)
 })
}

async function committed(root: string, signal: AbortSignal) {
 const git = (...args: string[]) =>
  command(
   gitExe,
   ['--no-pager', '-c', 'core.fsmonitor=false', ...args],
   root,
   {
    SystemRoot: process.env.SystemRoot,
    GIT_CEILING_DIRECTORIES: path.dirname(path.resolve(root)),
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_CONFIG_GLOBAL: 'NUL',
    GIT_OPTIONAL_LOCKS: '0',
    GIT_NO_LAZY_FETCH: '1',
    GIT_NO_REPLACE_OBJECTS: '1',
    GIT_ALLOW_PROTOCOL: 'none',
    GIT_TERMINAL_PROMPT: '0'
   },
   signal
  )
 const tree = await git('ls-tree', '-z', 'HEAD', '--', 'package.json', 'package-lock.json', 'npm-shrinkwrap.json')
 const blobs = new Map<string, string>()
 for (const row of tree.split('\0').filter(Boolean)) {
  const match = /^100(?:644|755) blob ([a-f0-9]+)\t(.+)$/.exec(row)
  ensure(match)
  blobs.set(match[2], match[1])
 }
 const pkg = blobs.get('package.json'),
  lock = blobs.get('npm-shrinkwrap.json') || blobs.get('package-lock.json')
 if (!pkg) throw Error(missing)
 const read = async (oid: string) => JSON.parse((await git('cat-file', 'blob', oid)).replace(/^\uFEFF/, ''))
 return {manifest: await read(pkg), lock: lock ? await read(lock) : undefined}
}

// npm's pacote looks up locked tarballs by digest before consulting its HTTP
// cache. Use npm's own content store directly. Never unpack or install a tarball.
export async function fillNpmCache(archives: Archive[], cache: string) {
 archives.forEach(validateArchive)
 const cacache = requireInstalled(npmModules + 'cacache')
 let budget = 2 * 1024 ** 3
 const controller = new AbortController()
 async function next() {
  for (let item = archives.pop(); item; item = archives.pop()) {
   const {url, integrity} = item
   controller.signal.throwIfAborted()
   try {
    // byDigest verifies the bytes, unlike a cache existence check.
    await pipeline(
     cacache.get.stream.byDigest(cache, integrity),
     new Writable({
      write(_chunk, _enc, done) {
       done()
      }
     })
    )
    continue
   } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
   }
   const response = await new Promise<Readable>((resolve, reject) => {
    const request = https.get(url, {agent: false, timeout: 30000, rejectUnauthorized: true, signal: controller.signal}, res => {
     if (res.statusCode !== 200) {
      res.destroy()
      reject(Error(failed))
      return
     }
     resolve(res)
    })
    request.on('timeout', () => request.destroy(Error(failed)))
    request.on('error', reject)
   })
   let size = 0
   const limit = new Transform({
    transform(chunk, _, done) {
     size += chunk.length
     budget -= chunk.length
     if (size > 512 * 1024 ** 2 || budget < 0) done(Error(failed))
     else done(null, chunk)
    }
   })
   // cacache checks integrity before promoting temporary content to the cache.
   await pipeline(response, limit, cacache.put.stream(cache, 'orbit:' + integrity, {integrity}))
  }
 }
 try {
  await Promise.all(Array.from({length: 4}, next))
 } catch (error) {
  controller.abort()
  throw error
 }
}

function dependencyFields(pkg: Json) {
 const {dependencies, optionalDependencies, peerDependencies, peerDependenciesMeta} = pkg
 return {dependencies, optionalDependencies, peerDependencies, peerDependenciesMeta}
}

// Keep Arborist offline. Supply only registry metadata to its packument cache,
// never a URL, project config, script, or package file for npm to execute.
export async function resolveNpmTree(dir: string) {
 const Arborist = requireInstalled(npmModules + '@npmcli/arborist')
 const docs = new Map<string, Promise<Json>>()
 const controller = new AbortController()
 let budget = 128 * 1024 ** 2,
  running = 0
 const waiting: Array<() => void> = []
 async function fetchDoc(name: string) {
  if (running >= 6) await new Promise<void>(resolve => waiting.push(resolve))
  running++
  try {
   const url = registry + name.replace('/', '%2f')
   const response = await new Promise<Readable>((resolve, reject) => {
    const request = https.get(
     url,
     {agent: false, timeout: 20000, rejectUnauthorized: true, signal: controller.signal, headers: {accept: 'application/vnd.npm.install-v1+json'}},
     res => {
      if (res.statusCode !== 200) {
       res.destroy()
       reject(Error(failed))
       return
      }
      resolve(res)
     }
    )
    request.on('timeout', () => request.destroy(Error(failed)))
    request.on('error', reject)
   })
   const chunks: Buffer[] = []
   let size = 0
   for await (const chunk of response) {
    size += chunk.length
    budget -= chunk.length
    ensure(size <= 24 * 1024 ** 2 && budget >= 0)
    chunks.push(chunk)
   }
   const doc = JSON.parse(Buffer.concat(chunks).toString())
   ensure(doc.name === name && object(doc.versions))
   const versions: Json = Object.create(null)
   for (const [version, value] of Object.entries(doc.versions)) {
    if (!/^[0-9][a-z0-9.+-]{0,127}$/i.test(version)) continue
    // Keep an invalid historical version selectable, without passing its
    // unsafe edges to npm. If selected, its absent integrity fails validation.
    versions[version] = {name, version}
    try {
     ensure(object(value) && value.name === name && value.version === version && !value._hasShrinkwrap)
     const fields = dependencyFields(value)
     metadata({...value, devDependencies: undefined}, 'registry')
     const {tarball, integrity} = value.dist
     ensure(tarball === registry + name + '/-/' + name.split('/').at(-1) + '-' + version + '.tgz')
     validateArchive({url: tarball, integrity})
     const {os, cpu, libc, bin, engines, deprecated} = value
     versions[version] = {name, version, ...fields, os, cpu, libc, bin, engines, deprecated, dist: {tarball, integrity}}
    } catch {
     /* Historical versions can use unsupported dependency types or SHA-1. */
    }
   }
   return {name, versions, 'dist-tags': {latest: doc['dist-tags']?.latest}}
  } finally {
   running--
   waiting.shift()?.()
  }
 }
 const packumentCache = {
  has: () => true,
  get(key: string) {
   const url = key.replace(/^(?:full|corgi):/, '')
   const name = url.slice(registry.length).replace(/%2f/i, '/')
   ensure(url.startsWith(registry) && packageName(name))
   if (!docs.has(name)) {
    ensure(docs.size < 512)
    docs.set(name, fetchDoc(name))
   }
   return docs.get(name)
  }
 }
 try {
  const tree = await new Arborist({
   path: dir,
   cache: path.join(dir, 'cache'),
   packumentCache,
   registry,
   offline: true,
   packageLockOnly: true,
   lockfileVersion: 3,
   ignoreScripts: true,
   audit: false,
   fund: false,
   allowGit: 'none',
   allowFile: 'none',
   allowDirectory: 'none',
   allowRemote: 'none'
  }).buildIdealTree()
  await Promise.all(docs.values())
  const lock = tree.meta.toJSON()
  lockedNpmArchives(tree.package, lock)
  return lock
 } finally {
  controller.abort()
 }
}

async function worker(root: string, signal: AbortSignal, archives?: Archive[], manifest?: Json) {
 const temp = await realpath(tmpdir())
 const project = await realpath(root)
 const relative = path.relative(project, temp)
 ensure(path.isAbsolute(relative) || relative === '..' || relative.startsWith('..' + path.sep))
 const dir = await mkdtemp(path.join(temp, 'orbit-npm-'))
 const file = path.join(dir, 'package.json')
 let created = false
 try {
  const env = {
   SystemRoot: process.env.SystemRoot,
   TEMP: dir,
   TMP: dir,
   HOME: dir,
   USERPROFILE: dir,
   npm_config_userconfig: 'NUL',
   npm_config_globalconfig: 'NUL',
   npm_config_ignore_scripts: 'true'
  }
  const args = ['--no-global-search-paths', import.meta.filename]
  if (manifest) {
   const {devDependencies} = manifest
   const name = packageName(manifest.name) ? manifest.name : 'orbit-dependency-root'
   const version = (typeof manifest.version === 'string' && requireInstalled(npmModules + 'semver').valid(manifest.version)) || undefined
   await writeFile(file, JSON.stringify({name, version, ...dependencyFields(manifest), devDependencies}), {flag: 'wx'})
   created = true
   return await command(nodeExe, [...args, '--resolve-only'], dir, env, signal)
  }
  ensure(process.env.LOCALAPPDATA)
  const cache = path.join(process.env.LOCALAPPDATA, 'npm-cache', '_cacache')
  return await command(nodeExe, [...args, '--cache-only'], dir, {...env, ORBIT_NPM_CACHE: cache}, signal, JSON.stringify(archives))
 } finally {
  if (path.dirname(dir) === temp && (await realpath(dir)) === dir) {
   if (created) await unlink(file)
   await rmdir(dir)
  }
 }
}

export async function warmNpm(root: string, signal: AbortSignal): Promise<void> {
 signal.throwIfAborted()
 try {
  ensure(process.platform === 'win32' && process.env.LOCALAPPDATA)
  const {manifest, lock} = await committed(root, signal)
  if (lock === undefined) throw Error(missing)
  const archives = lockedNpmArchives(manifest, lock)
  if (archives.length) await worker(root, signal, archives)
 } catch (error) {
  signal.throwIfAborted()
  const reason = error instanceof Error ? error.message : ''
  throw Error([invalid, missing].includes(reason) ? reason : failed)
 }
}

const unlockedFailure = 'Could not prepare a temporary npm lock. Commit a public registry package-lock.json and retry.'
const changed = 'The temporary package-lock.json changed and was left in place for review.'
async function absent(file: string) {
 try {
  await lstat(file)
  return false
 } catch (error) {
  if ((error as NodeJS.ErrnoException).code === 'ENOENT') return true
  throw error
 }
}

// For fresh disposable worktrees only. The temporary file is not tracked.
export async function prepareUnlocked(root: string, signal: AbortSignal): Promise<() => Promise<void>> {
 signal.throwIfAborted()
 try {
  ensure(process.platform === 'win32' && process.env.LOCALAPPDATA)
  const project = await realpath(root)
  const file = path.join(project, 'package-lock.json')
  const shrink = path.join(project, 'npm-shrinkwrap.json')
  ensure((await absent(file)) && (await absent(shrink)))
  const {manifest, lock} = await committed(project, signal)
  ensure(lock === undefined)
  metadata(manifest)
  const generated = JSON.parse(await worker(project, signal, undefined, manifest))
  const archives = lockedNpmArchives(manifest, generated)
  ensure(archives.length)
  await worker(project, signal, archives)
  const data = Buffer.from(JSON.stringify(generated, null, 2) + '\n')
  ensure((await realpath(project)) === project && (await absent(shrink)))
  signal.throwIfAborted()
  const handle = await open(file, 'wx')
  const identity = await handle.stat({bigint: true}).catch(async error => {
   await handle.close()
   throw error
  })
  const same = (stat: typeof identity) => stat.isFile() && stat.dev === identity.dev && stat.ino === identity.ino && stat.nlink === 1n
  const cleanup = async () => {
   if (await absent(file)) return
   try {
    const info = await lstat(file, {bigint: true})
    ensure((await realpath(project)) === project && same(info) && info.size === BigInt(data.length))
    const current = await open(file, 'r')
    try {
     ensure(same(await current.stat({bigint: true})) && data.equals(await current.readFile()))
    } finally {
     await current.close()
    }
    const last = await lstat(file, {bigint: true})
    ensure(same(last) && last.mtimeNs === info.mtimeNs)
    await unlink(file)
   } catch {
    throw Error(changed)
   }
  }
  try {
   await handle.writeFile(data)
  } finally {
   await handle.close()
  }
  if (signal.aborted) {
   await cleanup()
   signal.throwIfAborted()
  }
  return cleanup
 } catch {
  signal.throwIfAborted()
  throw Error(unlockedFailure)
 }
}

if (import.meta.main && process.argv[2] === '--resolve-only') {
 try {
  process.stdout.write(JSON.stringify(await resolveNpmTree(process.cwd())))
 } catch {
  process.exitCode = 1
 }
}
if (import.meta.main && process.argv[2] === '--cache-only') {
 try {
  let input = ''
  for await (const chunk of process.stdin) input += chunk
  ensure(process.env.ORBIT_NPM_CACHE)
  await fillNpmCache(JSON.parse(input), process.env.ORBIT_NPM_CACHE)
 } catch {
  process.exitCode = 1
 }
}
