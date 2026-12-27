import test from 'node:test'
import assert from 'node:assert/strict'
import {spawnSync} from 'node:child_process'
import {DatabaseSync} from 'node:sqlite'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

// The store opens its database in the working folder, so it runs in a process of its own inside an empty one.
const code = (body: string) => `
 import {openStore} from ${JSON.stringify(new URL('../engine/workspace/store.ts', import.meta.url).href)}
 import {project} from ${JSON.stringify(new URL('../engine/coordinator/core.ts', import.meta.url).href)}
 const store = openStore(process.cwd())
 if (!store.db.boards.length) store.db.boards.push(project('Alpha', process.cwd()))
 const b = store.db.boards[0]
 ${body}
`

test('a line of a worker is stored at once, and the workspace with it after a crash or a normal end', t => {
 const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nx-store-'))
 t.after(() => fs.rmSync(dir, {recursive: true, maxRetries: 3}))
 const run = (body: string) => {
  const done = spawnSync(process.execPath, ['--input-type=module', '-e', code(body)], {cwd: dir, encoding: 'utf8'})
  assert.equal(done.status, 0, done.stderr)
 }
 const saved = () => {
  const db = new DatabaseSync(path.join(dir, '.state-orbit.sqlite'))
  try {
   const doc = JSON.parse(String(db.prepare('SELECT doc FROM workspace WHERE id=1').get()?.doc))
   return {
    memory: doc.boards[0].memory,
    lines: db
     .prepare('SELECT doc FROM events')
     .all()
     .map(row => JSON.parse(String(row.doc)).msg)
   }
  } finally {
   db.close()
  }
 }
 run(`b.memory = 'first'; store.flush(); b.memory = 'second'; store.log(b, 'Developer', 'npm test', undefined, 'command', undefined, true); process.exit(0)`)
 const crashed = saved()
 assert.equal(crashed.memory, 'first')
 assert.ok(crashed.lines.includes('npm test'))
 run(`b.memory = 'third'; store.log(b, 'Developer', 'npm run build', undefined, 'command', undefined, true); store.close()`)
 assert.equal(saved().memory, 'third')
 run(`b.memory = 'fourth'; store.log(b, 'Developer', 'Started', undefined, 'state'); process.exit(0)`)
 assert.equal(saved().memory, 'fourth')
 // The website asks for the load of the PC alone and gets what the full answer holds.
 run(
  `const {history, total} = store.resources(); if (JSON.stringify({history, total}) !== JSON.stringify((({history, total}) => ({history, total}))(JSON.parse(store.payload()).resources))) throw Error('differs'); store.close()`
 )
})
