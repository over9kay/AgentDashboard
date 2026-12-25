import {lstat, opendir, realpath} from 'node:fs/promises'
import path from 'node:path'
import {homedir} from 'node:os'
import {setImmediate as yieldTurn} from 'node:timers/promises'

const types = new Map<string, string>()
for (const [type, extensions] of Object.entries({
 Code:
  'js ts tsx jsx mts cts mjs cjs vue svelte astro css scss less html htm py ipynb c h cc cpp hpp cs java go rs rb php swift kt sql sh ps1 bat cmd lua gd glsl wgsl shader dart',
 Images: 'png jpg jpeg webp svg avif gif bmp tiff tif ico psd exr hdr ktx2',
 Models: 'glb gltf fbx obj blend stl dae usdz',
 Audio: 'wav flac mp3 ogg m4a aac opus',
 Video: 'mp4 mov webm mkv avi m4v',
 Data: 'csv json jsonl xml toml yaml yml ini conf cfg lock db sqlite parquet',
 Docs: 'txt md mdx rst pdf doc docx xlsx pptx log',
 Fonts: 'ttf otf woff woff2 eot',
 Archives: 'zip tgz gz tar xz rar 7z bz2 br',
 Binary: 'exe bin dll so wasm dylib pdb o class jar a pak'
}))
 for (const ext of extensions.split(' ')) types.set(ext, type)

type Group = 'project' | 'dependencies' | 'build' | 'git'
type Item = {path: string; size: number; type: string; modified: number; group: Group; count: number; parts?: Record<string, number>}
type Summary = {at: number; size: number; count: number; worktrees: number}
type Budget = {left: number; until: number; partial: boolean}
const pageSize = 40
const dependencies = new Set(['node_modules', 'vendor', 'venv', '.venv', 'site-packages', 'bower_components', '.pnpm', '.yarn'])
const builds = new Set([
 'dist',
 'out',
 'build',
 'coverage',
 'target',
 '.next',
 '.nuxt',
 '.output',
 '.cache',
 '.vite',
 '__pycache__',
 '.pytest_cache',
 '.parcel-cache',
 '.turbo',
 'intermediate',
 'deriveddatacache'
])
const groupOf = (name: string): Group => (name === '.git' ? 'git' : dependencies.has(name) ? 'dependencies' : builds.has(name) ? 'build' : 'project')
const unsafe = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\\/:]/u
// One part of a path that usually holds secrets.
const privateName =
 /(?:^|[_. -])(?:secrets?|credentials?|passwords?|passwd|tokens?|api[-_]?keys?|private(?:[-_]?keys?)?|auth\.json|keyfiles?|kubeconfig|id_(?:rsa|dsa|ecdsa|ed25519)|service[-_]?account)(?:[_. -]|$)|\.(?:env|dev\.vars|npmrc|pypirc|htpasswd|pgpass|pem|pfx|p12|key|keystore|jks|kdbx)(?:\.|$)|^[._]netrc(?:\.|$)|(?:github_pat_|gh[pousr]_|sk-[a-zA-Z0-9_-]{16,}|AKIA[A-Z0-9]{16})/i
/** Whether any part of a path, or of a text that names paths, looks private. */
export const namesPrivate = (text: string): boolean => text.split(/[\\/\s"]+/).some(part => privateName.test(part))
function safeSegment(name: string) {
 if (!name || name === '.' || name === '..' || unsafe.test(name) || privateName.test(name)) return false
 return !name.startsWith('.') || groupOf(name.toLowerCase()) !== 'project'
}
function validPath(value: unknown) {
 return (
  value === undefined ||
  value === '' ||
  (typeof value === 'string' && Buffer.byteLength(value) <= 512 && value.split('/').every(s => s.toLowerCase() !== '.git' && safeSegment(s)))
 )
}

const same = (a: string, b: string) => path.relative(a, b) === ''
async function directory(dir: string) {
 const info = await lstat(dir)
 if (!info.isDirectory() || info.isSymbolicLink() || !same(dir, await realpath(dir))) throw Error('Folder unavailable')
 return info
}
function full(b: Budget) {
 if (b.left <= 0 || Date.now() > b.until) b.partial = true
 return b.partial
}

// Only the registered board and ORBIT's own builder slots supply filesystem roots.
// Path, type, and search inputs are selectors on the finished in-memory index.
async function walk(root: string, budget: Budget, exclude: string, add: (file: Item) => void) {
 // Index sources before generated trees so large dependencies cannot exhaust
 // the scan budget before we reach the project's own files.
 const queues: Record<Group, {dir: string; prefix: string; group: Group}[]> = {
  project: [{dir: root, prefix: '', group: 'project'}],
  build: [],
  dependencies: [],
  git: []
 }
 let skipped = 0
 while (!full(budget)) {
  const next = queues.project.pop() || queues.build.pop() || queues.dependencies.pop() || queues.git.pop()
  if (!next) break
  const {dir, prefix, group} = next
  try {
   const before = await directory(dir)
   const handle = await opendir(dir, {bufferSize: 128})
   const batch: Promise<void>[] = [],
    found: Item[] = []
   try {
    const after = await directory(dir)
    if (before.dev !== after.dev || before.ino !== after.ino) throw Error('Folder changed')
    while (!full(budget)) {
     const entry = await handle.read()
     if (!entry) break
     budget.left--
     if (entry.isSymbolicLink() || unsafe.test(entry.name)) continue
     const name = entry.name.toLowerCase()
     const kind = group === 'git' || name === '.git' ? 'git' : group === 'project' && entry.isDirectory() ? groupOf(name) : group
     if (kind !== 'git' && !safeSegment(entry.name)) continue
     const relative = prefix + entry.name
     if (Buffer.byteLength(relative) > 512) {
      skipped++
      continue
     }
     const file = path.join(dir, entry.name)
     if (entry.isDirectory()) {
      if (!same(file, exclude)) queues[kind].push({dir: file, prefix: relative + '/', group: kind})
     } else if (entry.isFile()) {
      batch.push(
       lstat(file)
        .then(info => {
         if (!info.isFile() || info.isSymbolicLink()) return
         const type = kind === 'git' ? 'Git' : types.get(path.extname(name).slice(1)) || 'Other'
         found.push({path: kind === 'git' ? '.git' : relative, type, group: kind, size: info.size, count: 1, modified: Math.trunc(info.mtimeMs)})
        })
        .catch(() => {
         skipped++
        })
      )
     }
     if (batch.length === 32) await Promise.all(batch.splice(0))
    }
   } finally {
    await Promise.all(batch)
    await handle.close()
   }
   // Discard the directory if a move or a junction swap raced enumeration.
   const end = await directory(dir)
   if (before.dev !== end.dev || before.ino !== end.ino) throw Error('Folder changed')
   for (const file of found) add(file)
  } catch {
   if (dir === root) throw Error('Project folder unavailable')
   skipped++
  }
 }
 return skipped
}
// Stored history is untrusted. Keep entries whose totals are whole, non-negative numbers.
const whole = (n: unknown) => typeof n === 'number' && Number.isSafeInteger(n) && n >= 0
function summaries(b: any): Summary[] {
 if (!Array.isArray(b.fileHistory)) return []
 return b.fileHistory
  .slice(-24)
  .filter((x: Partial<Record<keyof Summary, unknown>> | null) => x && [x.at, x.size, x.count, x.worktrees].every(whole))
  .map(({at, size, count, worktrees}: Summary) => ({at, size, count, worktrees}))
}
async function scan(b: any, store: any) {
 const root = b.root
 if (typeof root !== 'string' || !path.isAbsolute(root) || same(root, path.parse(root).root)) throw Error('Project folder unavailable')
 const base = path.resolve(process.env.ORBIT_WORKTREES || path.join(process.env.LOCALAPPDATA || path.join(homedir(), '.local', 'share'), 'Orbit', 'worktrees'))
 const files: Item[] = [],
  trees: {id: string; size: number; count: number}[] = []
 const git: Item = {path: '.git', type: 'Git', group: 'git', size: 0, count: 0, modified: 0}
 const totals = {project: 0, dependencies: 0, build: 0, git: 0}
 let size = 0,
  count = 0
 const budget = {left: 180000, until: Date.now() + 30000, partial: false}
 const skipped = await walk(root, budget, base, file => {
  totals[file.group] += file.size
  size += file.size
  count++
  if (file.group !== 'git') files.push(file)
  else {
   git.size += file.size
   git.count++
   git.modified = Math.max(git.modified, file.modified)
  }
 })
 if (git.count) files.push(git)

 const treeBudget = {left: 180000, until: Date.now() + 20000, partial: false}
 const seen = new Set<string>()
 let treeSkipped = 0
 for (const r of b.runs || []) {
  if (
   r.role !== 'Builder' ||
   r.cleaned ||
   typeof r.id !== 'string' ||
   r.branch !== 'orbit/' + r.id ||
   typeof r.dir !== 'string' ||
   !/^[a-f0-9-]{36}$/i.test(r.id) ||
   seen.has(r.id)
  )
   continue
  const slot = path.join(base, r.id)
  if (!same(r.dir, slot) || same(root, slot)) continue
  seen.add(r.id)
  if (full(treeBudget) || trees.length >= 64) {
   treeBudget.partial = true
   break
  }
  try {
   // A registered run alone cannot authorize an arbitrary external folder.
   // Git creates this matching entry when ORBIT adds a linked worktree.
   await directory(path.join(root, '.git', 'worktrees', r.id))
   await directory(slot)
   if (!(await lstat(path.join(slot, '.git'))).isFile()) continue
   const tree = {id: r.id, count: 0, size: 0}
   treeSkipped += await walk(slot, treeBudget, base, file => {
    tree.size += file.size
    tree.count++
   })
   trees.push(tree)
  } catch (error) {
   // Older run records can outlive a manually removed worktree.
   if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) treeSkipped++
  }
 }
 if (root !== b.root) throw Error('Project folder changed')
 const worktrees = trees.reduce((total, t) => total + t.size, 0)
 const at = Date.now(),
  history = summaries(b)
 const last = history.at(-1),
  partial = budget.partial || skipped > 0,
  treesPartial = treeBudget.partial || treeSkipped > 0
 if (!partial && !treesPartial && (!last || last.size !== size || last.count !== count || last.worktrees !== worktrees || at - last.at >= 86400000)) {
  history.push({at, size, count, worktrees})
  b.fileHistory = history.slice(-24)
  store.flush()
 }
 return {files, overview: {at, size, count, totals, partial, treesPartial, trees, worktrees, history: history.slice(-24)}}
}

type Index = Awaited<ReturnType<typeof scan>>
type Cache = {root: string; pending: Promise<Index>; finished?: number}
const cache = new Map<object, Cache>()
async function index(b: any, store: any, refresh: boolean) {
 let entry = cache.get(b)
 if (!entry || entry.root !== b.root || (entry.finished && (refresh || Date.now() - entry.finished > 60000))) {
  for (const [key, old] of cache) if (old.finished && (cache.size >= 3 || Date.now() - old.finished > 60000)) cache.delete(key)
  if (cache.size >= 4 && !cache.has(b)) throw Error('Other scans are active. Please try again shortly.')
  entry = {root: b.root, pending: scan(b, store)}
  cache.set(b, entry)
  const current = entry
  const finish = () => {
   current.finished = Date.now()
  }
  entry.pending.then(finish, finish)
 }
 let timer: ReturnType<typeof setTimeout> | undefined
 try {
  return await Promise.race([
   entry.pending,
   new Promise<null>(resolve => {
    timer = setTimeout(() => resolve(null), 1300)
   })
  ])
 } catch {
  throw Error('Could not scan this project. Check the project folder on the PC.')
 } finally {
  clearTimeout(timer)
 }
}
function promote(list: Item[], item: Item, key: 'size' | 'modified') {
 if (list.length === 20 && item[key] <= list.at(-1)![key]) return
 const i = list.findIndex(candidate => candidate[key] < item[key])
 list.splice(i < 0 ? list.length : i, 0, item)
 if (list.length > 20) list.pop()
}
async function search(files: Item[], query: string) {
 const matches: Item[] = [],
  other: Item[] = []
 for (let i = 0; i < files.length && matches.length < 24; i++) {
  if (i % 4096 === 0) await yieldTurn()
  const file = files[i]
  if (file.group === 'git' || !file.path.toLowerCase().includes(query)) continue
  if (file.group === 'project') matches.push(file)
  else if (other.length < 24) other.push(file)
 }
 return {scanning: false, matches: matches.concat(other).slice(0, 24)}
}

export async function projectFiles(b: any, d: any, store: any) {
 if (
  !['search', 'view'].includes(d.action) ||
  !validPath(d.path) ||
  !validPath(d.focus) ||
  (d.query !== undefined && (typeof d.query !== 'string' || d.query.length > 160)) ||
  (d.type !== undefined && (typeof d.type !== 'string' || d.type.length > 32)) ||
  (d.offset !== undefined && (!Number.isSafeInteger(d.offset) || d.offset < 0 || d.offset > 180000))
 )
  throw Error('Invalid Files request')
 const result = await index(b, store, d.refresh === true)
 if (!result) return {scanning: true, matches: []}
 const {files, overview} = result
 const query = (d.query || '').trim().toLowerCase()
 if (d.action === 'search') return search(files, query)

 const focus = d.focus ? files.find(f => f.group !== 'git' && f.path === d.focus) : undefined
 const folder = focus ? path.posix.dirname(focus.path).replace(/^\.$/, '') : d.path || ''
 const prefix = folder ? folder + '/' : ''
 const groups = {project: true, dependencies: d.dependencies === true, build: d.build === true, git: d.git === true}
 if (focus) groups[focus.group] = true
 const largest: Item[] = [],
  recent: Item[] = []
 const breakdown: Record<string, number> = {}
 const children = new Map<string, Item>()
 let size = 0,
  count = 0
 for (let i = 0; i < files.length; i++) {
  if (i % 4096 === 0) await yieldTurn()
  const f = files[i]
  if (!groups[f.group] || !f.path.startsWith(prefix) || (!focus && query && !f.path.toLowerCase().includes(query))) continue
  breakdown[f.type] = (breakdown[f.type] || 0) + f.size
  if (!focus && d.type && d.type !== f.type) continue
  size += f.size
  count += f.count
  if (f.group !== 'git') {
   promote(largest, f, 'size')
   promote(recent, f, 'modified')
  }
  const slash = f.path.indexOf('/', prefix.length)
  if (slash < 0) {
   children.set(f.path, f)
   continue
  }
  const name = f.path.slice(0, slash)
  let sub = children.get(name)
  if (!sub) {
   sub = {path: name, type: 'Folder', group: f.group, count: 0, size: 0, modified: 0, parts: {}}
   children.set(name, sub)
  }
  // Prefix keys belong to folder entries, which always carry a type breakdown.
  const parts = sub.parts
  if (!parts) throw Error('Project folder changed')
  sub.count += f.count
  sub.size += f.size
  sub.modified = Math.max(sub.modified, f.modified)
  parts[f.type] = (parts[f.type] || 0) + f.size
 }
 const sorted = [...children.values()].sort((a, b) => b.size - a.size || (a.path < b.path ? -1 : a.path > b.path ? 1 : 0))
 const offset = d.offset < sorted.length ? d.offset : 0
 const tiles = sorted.slice(0, 80)
 const remainder = size - tiles.reduce((total, x) => total + x.size, 0)
 return {
  scanning: false,
  overview,
  folder,
  size,
  count,
  groups,
  breakdown,
  largest,
  recent,
  focus,
  tiles,
  remainder,
  total: sorted.length,
  offset,
  pageSize,
  entries: sorted.slice(offset, offset + pageSize)
 }
}
