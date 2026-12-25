import test, {type TestContext} from 'node:test'
import assert from 'node:assert/strict'
import {mkdir, mkdtemp, rm, symlink, utimes, writeFile} from 'node:fs/promises'
import path from 'node:path'
import {tmpdir} from 'node:os'
import {randomUUID} from 'node:crypto'
import {namesPrivate, projectFiles} from '../engine/workspace/project-files.ts'

// File and folder entries reported by the Files view, limited to the fields these tests read.
type Entry = {path: string; size: number}

test('files that usually hold secrets count as private wherever they lie', () => {
 const names = ['.env', '.env.local', '.dev.vars', '.dev.vars.production', '.npmrc', '.netrc', '_netrc', '.pypirc', '.htpasswd', '.pgpass', 'site.pem']
 for (const name of names) for (const file of [name, name.toUpperCase(), 'config/' + name, 'C:\\Work\\' + name]) assert.equal(namesPrivate(file), true, file)
 for (const file of ['src/env.ts', 'docs/npmrc.md', 'dev.vars.ts', 'game.p8', '.nvmrc', 'src/netrc.ts']) assert.equal(namesPrivate(file), false, file)
})

async function fixture(t: TestContext) {
 const base = await mkdtemp(path.join(tmpdir(), 'orbit-files-'))
 t.after(() => rm(base, {force: true, recursive: true}))
 const root = path.join(base, 'project')
 await mkdir(root)
 const b = {root, runs: [] as any[], fileHistory: [] as any[]}
 let flushes = 0
 const store = {
  flush() {
   flushes++
  }
 }
 async function add(name: string, size: number, cwd = root) {
  const filename = path.join(cwd, name)
  await mkdir(path.dirname(filename), {recursive: true})
  await writeFile(filename, 'X'.repeat(size))
  return filename
 }
 async function view(data: any = {}) {
  const d = {op: 'files', action: 'view', ...data}
  let answer: any
  do {
   answer = await projectFiles(b, d, store)
   d.refresh = false
  } while (answer.scanning)
  return answer
 }
 return {base, b, add, root, view, flushes: () => flushes}
}
test('Files groups contents by size and type, drills down, and ranks by size or mtime', async t => {
 const {view, add} = await fixture(t)
 await add('src/app.ts', 25)
 await add('src/lib/helper.ts', 50)
 await add('src/picture.webp', 100)
 const latest = await add('README.md', 2)
 await utimes(latest, 2000000000, 2000000000)
 await add('node_modules/example/dist/index.js', 225)
 await add('dist/bundle.js', 400)
 await add('.git/objects/ff/privateGitObject', 800)
 const res = await view()
 assert.equal(res.overview.size, 1602)
 assert.deepEqual(res.overview.totals, {project: 177, dependencies: 225, build: 400, git: 800})
 assert.equal(res.size, 177)
 assert.equal(res.count, 4)
 assert.equal(res.tiles[0].path, 'src')
 assert.equal(res.tiles[0].count, 3)
 assert.deepEqual(res.tiles[0].parts, {Code: 75, Images: 100})
 assert.equal(res.largest[0].path, 'src/picture.webp')
 assert.equal(res.recent[0].path, 'README.md')
 assert.equal((await view({path: 'src', type: 'Code'})).size, 75)
 assert.equal((await view({path: 'src/lib'})).tiles[0].path, 'src/lib/helper.ts')
 assert.equal((await view({query: 'HELPER'})).count, 1)
 assert.equal((await view({dependencies: true})).size, 402)
 assert.equal((await view({build: true})).size, 577)
 const all = await view({dependencies: true, build: true, git: true})
 assert.equal(all.size, 1602)
 assert.equal(all.tiles[0].type, 'Git')
 assert(!JSON.stringify(all).includes('privateGitObject'))
 const selected = await view({focus: 'node_modules/example/dist/index.js'})
 assert.equal(selected.focus.size, 225)
 assert.equal(selected.groups.dependencies, true)
 assert.equal(selected.folder, 'node_modules/example/dist')
 assert.deepEqual(
  (await view({action: 'search', query: 'index'})).matches.map((f: Entry) => f.path),
  ['node_modules/example/dist/index.js']
 )
})
test('Files declines traversal and never exposes links, private paths, file contents or untrusted history', async t => {
 const {view, base, root, add, b} = await fixture(t)
 await add('actual.txt', 111)
 await add('.env.local', 111)
 await add('.state-orbit.sqlite', 111)
 await add('my_secrets.json', 111)
 await add('public/id_rsa', 111)
 await add('tls.key', 111)
 await add('.ssh/config', 111)
 await add('outside/forbidden.txt', 111, base)
 await symlink(path.join(base, 'outside'), path.join(root, 'escape'), 'junction')
 b.fileHistory = [
  {at: 1, size: 2, count: 3, worktrees: 0, path: base},
  {at: 1, size: base, count: 3, worktrees: 0}
 ]
 for (const v of ['../outside', '/etc', 'a/../../', 'C:/Users', 'a\\escape', 'z\0x', '.env', 'a//b', '.git/objects']) {
  await assert.rejects(view({path: v}), /Invalid Files/)
  await assert.rejects(view({focus: v}), /Invalid Files/)
 }
 const result = await view({root: base, dependencies: true, build: true, git: true})
 assert.equal(result.size, 111)
 assert(!JSON.stringify(result).includes('XXXXX'))
 assert(!JSON.stringify(result).includes('outside'))
 assert(!JSON.stringify(result).includes(JSON.stringify(base).slice(1, -1)))
 assert.equal((await view({action: 'search', query: 'forbidden'})).matches.length, 0)
 b.root = path.join(root, 'escape')
 await assert.rejects(view(), /Could not scan this project/)
})
test('Storage snapshots are bounded and persist only totals, with separate ORBIT worktrees', async t => {
 const {view, base, add, b, flushes} = await fixture(t)
 const old = process.env.ORBIT_WORKTREES
 const slots = path.join(base, 'trees')
 process.env.ORBIT_WORKTREES = slots
 t.after(() => {
  if (old === undefined) delete process.env.ORBIT_WORKTREES
  else process.env.ORBIT_WORKTREES = old
 })
 const id = randomUUID(),
  dir = path.join(slots, id)
 const run = {id, dir, branch: 'orbit/' + id, role: 'Builder'}
 await mkdir(path.join(b.root, '.git', 'worktrees', id), {recursive: true})
 await add('.git', 5, dir)
 await add('separate.ts', 95, dir)
 const other = randomUUID()
 const wrongDir = path.join(base, 'unrelated')
 await add('outside.ts', 500, wrongDir)
 const unregistered = path.join(slots, other)
 await add('.git', 5, unregistered)
 await add('unrelated.txt', 1024, unregistered)
 b.runs = [run, run, {...run, id: other, dir: wrongDir, branch: 'orbit/' + other}, {...run, id: other, dir: unregistered, branch: 'orbit/' + other}]
 const empty = await view()
 assert.equal(empty.size, 0)
 assert.equal(empty.overview.worktrees, 100)
 assert.deepEqual(empty.overview.trees, [{id, count: 2, size: 100}])
 assert(!JSON.stringify(empty).includes('separate.ts'))
 await add('code.ts', 123)
 assert.equal((await view()).size, 0)
 const next = await view({refresh: true})
 assert.equal(next.overview.size, 123)
 assert.equal(next.overview.history.length, 2)
 assert.equal(flushes(), 2)
 assert.deepEqual(Object.keys(b.fileHistory[1]).sort(), ['at', 'count', 'size', 'worktrees'])
 await view({refresh: true})
 assert.equal(flushes(), 2)
 b.fileHistory = Array(24).fill(b.fileHistory[0])
 await view({refresh: true})
 assert.equal(b.fileHistory.length, 24)
})
test('Large folder pages preserve total area and handle empty files', async t => {
 const {add, view} = await fixture(t)
 for (let i = 0; i < 122; i++) await add('x'.repeat(160) + '/' + i + '.txt', i)
 const folder = 'x'.repeat(160)
 const res = await view({path: folder})
 assert.equal(res.total, 122)
 assert.equal(res.entries.length, 40)
 assert.equal(res.tiles.length, 80)
 assert.equal(res.tiles.reduce((n: number, x: Entry) => n + x.size, 0) + res.remainder, res.size)
 assert.equal((await view({path: folder, offset: 120})).entries.at(-1).size, 0)
 assert(Buffer.byteLength(JSON.stringify(res)) < 350000)
})
