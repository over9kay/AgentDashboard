import assert from 'node:assert/strict'
import {execFileSync} from 'node:child_process'
import {mkdtempSync, rmSync, writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import path from 'node:path'
import test from 'node:test'
import {roadmap} from '../engine/workspace/roadmap.ts'

// One changed file in a commit detail, as the roadmap reports it.
type ChangedFile = {file: string; added: string; removed: string}

test('roadmap follows both merge parents, tags and linked task history, hiding private paths', async t => {
 const root = mkdtempSync(path.join(tmpdir(), 'orbit-history-'))
 t.after(() => rmSync(root, {recursive: true, force: true}))
 const git = (...args: string[]) =>
  execFileSync(
   'git',
   [
    '-c',
    'user.name=Fixture',
    '-c',
    'user.email=test@example.invalid',
    '-c',
    'commit.gpgsign=false',
    '-c',
    'tag.gpgsign=false',
    '-c',
    'core.hooksPath=disabled',
    ...args
   ],
   {cwd: root, windowsHide: true, encoding: 'utf8'}
  ).trim()
 const add = (name: string) => {
  writeFileSync(path.join(root, name), 'sample\n')
  git('add', '-f', '--', name)
  git('commit', '-qm', 'Fixture change')
 }
 git('init', '-q', '-b', 'main')
 add('base.txt')
 git('switch', '-q', '-c', 'feature')
 add('.env.local')
 git('switch', '-q', 'main')
 add('other.txt')
 git('merge', '-q', '--no-ff', 'feature', '-m', 'Integrate feature')
 git('tag', 'v1')
 const merge = git('rev-parse', 'HEAD')
 const b = {
  root,
  tasks: [{id: 'one', status: 'Succeeded', title: 'Feature', archivedAt: 1, depends: []}],
  runs: [{merge, id: 'run', task: 'one', profile: 'Developer', status: 'Succeeded'}]
 }
 const req = (action: string, data = {}) => roadmap(b, {op: 'roadmap', board: 'Project', action, ...data}) as Promise<any>
 const page = await req('page')
 assert.equal(page.items.length, 4)
 assert.equal(page.items[0].parents.length, 2)
 assert.equal(page.items[0].task, 'one')
 assert.ok(page.items[0].refs.includes('tag: v1'))
 assert.deepEqual((await req('page', {offset: 1})).items, page.items.slice(1))
 const diff = await req('commit', {id: merge})
 assert.deepEqual(
  diff.files.map((f: ChangedFile) => f.file),
  ['[private file]']
 )
 const task = (await req('tasks')).items[0]
 assert.equal(task.archived, true)
 assert.equal(task.runs[0].merge, merge)
 await assert.rejects(req('commit', {id: '--all'}), /Invalid roadmap/)
 await assert.rejects(req('commit', {id: '0'.repeat(40)}))
})

test('the roadmap lists a step once, with the runs of all its attempts', async () => {
 const b = {
  root: '',
  tasks: [
   {id: 'step', status: 'Running', title: 'Fix', parent: '', depends: [], contest: {models: [], attempts: ['step-a1']}},
   {id: 'step-a1', status: 'Running', title: 'Fix', kind: 'attempt', parent: 'step', depends: []}
  ],
  runs: [{id: 'run', task: 'step-a1', profile: 'Developer', status: 'Running'}]
 }
 const {total, items}: any = await roadmap(b, {op: 'roadmap', board: 'Project', action: 'tasks'})
 assert.deepEqual([total, items.length, items[0].id, items[0].runs.map((r: {id: string}) => r.id)], [1, 1, 'step', ['run']])
})
