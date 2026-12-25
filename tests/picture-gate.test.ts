import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import test, {type TestContext} from 'node:test'
import {commitOf, fixture, until, windows, type Runner} from './wiring.ts'
import {readPicture} from '../engine/verification/picture-store.ts'
import type {PictureSettings, takePictures} from '../engine/verification/pictures.ts'
import {PHASES} from '../src/shared/delivery.ts'

const settings: PictureSettings = {on: true, root: 'site', pages: ['/'], widths: [390], schemes: ['light']}
const view = {page: '/', width: 390, scheme: 'light'}
const pair = {...view, before: 'before-0.jpg', after: 'after-0.jpg', changed: true}

// A project with one page. A builder adds a file beside it, and the picture of a version is the list of its files.
async function project(t: TestContext, {runner = async () => 'fine', shoot = () => {}}: {runner?: Runner; shoot?: (dir: string) => unknown} = {}) {
 const taken: string[] = []
 const camera: typeof takePictures = async ({dir, settings: {root}, out, prefix, signal}) => {
  signal.throwIfAborted()
  taken.push(commitOf(dir))
  await shoot(dir)
  signal.throwIfAborted()
  fs.mkdirSync(out, {recursive: true})
  const file = prefix + '-0.jpg'
  fs.writeFileSync(path.join(out, file), fs.readdirSync(path.join(dir, root)).sort().join(' '))
  return [{page: '/', width: 390, scheme: 'light', file}]
 }
 const f = fixture(t, {folder: 'site', runner, camera})
 fs.mkdirSync(path.join(f.b.root, 'site'))
 fs.writeFileSync(path.join(f.b.root, 'site', 'index.html'), 'home')
 f.git('add', '-A')
 f.git('commit', '-qm', 'Add a page')
 Object.assign(f.b, {mode: 'verified', check: 'npm.cmd test', autoRepair: false, pictures: settings})
 const picture = (run: any, id: string) => readPicture(path.dirname(f.b.root), run.id, id)?.toString()
 const review = (run: any) => f.jobs.find(j => !j.options.write && f.b.runs.find((r: any) => r.dir === j.options.cwd)?.parentRun === run.id)
 // Runs one builder up to its review, or to its end.
 async function change(title: string) {
  const {run, job} = await f.build(title)
  job.finish('DONE')
  await until(() => review(run) || !run.live, 'the review of ' + title)
  return {run, reviewer: review(run)}
 }
 // Every checkout but the project and the retained ones of its builders is gone.
 const checkouts = () => f.git('worktree', 'list').split('\n').length - 1
 return {...f, taken, picture, change, checkouts}
}

test('suggested picture settings come from the committed files and change nothing', windows, async t => {
 const {b, git, send} = await project(t)
 const suggestion = {on: false, root: 'site', pages: ['/'], widths: [390, 1280], schemes: ['light']}
 fs.writeFileSync(path.join(b.root, 'site', 'night.css'), '@media (prefers-color-scheme: dark) {}')
 assert.deepEqual(await send('pictures', {action: 'suggest'}), {suggestion})
 git('add', '-A')
 git('commit', '-qm', 'Add a night look')
 assert.deepEqual(await send('pictures', {action: 'suggest'}), {suggestion: {...suggestion, schemes: ['light', 'dark']}})
 assert.deepEqual(b.pictures, {on: true, root: 'site', pages: ['/'], widths: [390], schemes: ['light']})
})

// Both merge paths: one candidate at a time, and the train of projects that review in parallel.
for (const [way, delivery] of [
 ['one at a time', {}],
 ['with parallel reviews', {review: {parallel: 2}}]
] satisfies [string, object][])
 test('pictures run after a passed check and before review, merging ' + way, windows, async t => {
  const steps: string[] = []
  const {b, send, taken, picture, change, checkouts, merged, names, git} = await project(t, {
   runner: async () => {
    steps.push('check')
    return 'fine'
   },
   shoot: () => {
    assert.ok(b.runs.some((r: any) => r.live && r.phase === PHASES.pictures))
    steps.push('picture')
   }
  })
  await send('delivery', {settings: delivery})
  const start = git('rev-parse', 'HEAD')
  const first = await change('first')
  assert.ok(first.reviewer, first.run.result)
  assert.deepEqual(steps, ['check', 'picture', 'picture'])
  assert.deepEqual(taken, [first.run.candidate, start])
  assert.deepEqual(first.run.pictures, [pair])
  assert.equal(picture(first.run, 'before-0.jpg'), 'index.html')
  assert.equal(picture(first.run, 'after-0.jpg'), [first.run.id + '.txt', 'index.html'].sort().join(' '))
  assert.ok(first.run.timings.spans.some((span: any) => span.stage === 'pictures'))
  // The reviewer finds them in its own copy, where Git does not see them.
  const {prompt, cwd} = first.reviewer.options
  const [shown] = prompt.match(/\.nexus-\w+\/after-0\.jpg/) ?? ['']
  assert.equal(fs.readFileSync(path.join(cwd, shown), 'utf8'), picture(first.run, 'after-0.jpg'))
  first.reviewer.finish('Checked\nAPPROVE')
  await until(() => !first.run.live, 'the first change to end')
  assert.equal(first.run.status, 'Succeeded', first.run.result)
  assert.equal(first.run.warning, undefined)

  // What the first change made is what the second one starts from, so only one version is new.
  const second = await change('second')
  assert.deepEqual(taken, [first.run.candidate, start, second.run.candidate])
  assert.equal(picture(second.run, 'before-0.jpg'), picture(first.run, 'after-0.jpg'))
  second.reviewer?.finish('Checked\nAPPROVE')
  await until(() => !second.run.live, 'the second change to end')

  b.pictures = {...settings, on: false}
  const off = await change('off')
  assert.equal('pictures' in off.run, false)
  assert.doesNotMatch(off.reviewer?.options.prompt ?? '', /\.nexus-/)
  off.reviewer?.finish('Checked\nAPPROVE')
  await until(() => !off.run.live, 'the last change to end')
  assert.equal(taken.length, 3)
  assert.deepEqual(merged(), names(first.run, second.run, off.run))
  assert.equal(checkouts(), 0)
 })

for (const [way, delivery] of [
 ['one at a time', {}],
 ['with parallel reviews', {review: {parallel: 2}}]
] satisfies [string, object][])
 test('files that only a check leaves behind are on neither picture, merging ' + way, windows, async t => {
  const {b, send, picture, change, checkouts, git} = await project(t, {
   runner: async cwd => {
    fs.writeFileSync(path.join(cwd, 'site', 'made.css'), 'x')
    return 'fine'
   }
  })
  fs.writeFileSync(path.join(b.root, '.gitignore'), 'made.css\n')
  git('add', '-A')
  git('commit', '-qm', 'Ignore what the check makes')
  await send('delivery', {settings: delivery})
  const {run, reviewer} = await change('unseen')
  assert.equal(picture(run, 'before-0.jpg'), 'index.html')
  assert.equal(picture(run, 'after-0.jpg'), [run.id + '.txt', 'index.html'].sort().join(' '))
  reviewer?.finish('Checked\nAPPROVE')
  await until(() => !run.live, 'the change to end')
  assert.equal(run.status, 'Succeeded', run.result)
  assert.equal(checkouts(), 0)
 })

test('a picture error does not block the merge', windows, async t => {
 const {change, checkouts, logs} = await project(t, {
  shoot: () => {
   throw Error('C:\\private\\profile is locked')
  }
 })
 const {run, reviewer} = await change('unseen')
 assert.deepEqual(run.pictures, [{...view, changed: false, error: 'This version could not be prepared for pictures.'}])
 assert.equal(run.checkStatus, 'passed')
 assert.ok(reviewer)
 assert.doesNotMatch(reviewer.options.prompt, /\.nexus-/)
 reviewer.finish('Checked\nAPPROVE')
 await until(() => !run.live, 'the change to end')
 assert.equal(run.status, 'Succeeded', run.result)
 assert.equal(checkouts(), 0)
 assert.equal(logs.filter(text => /pictures/i.test(text) && !text.includes('private')).length > 0, true)
})

test('pages that must be built first come from the approved check, in a copy of their own', windows, async t => {
 const built: {cwd: string; minutes?: number; offline?: boolean}[] = []
 let breaks = false
 const {b, taken, picture, change, checkouts} = await project(t, {
  runner: async (cwd, command, _signal, minutes, options) => {
   if (command !== 'npm.cmd run pages') return 'fine'
   built.push({cwd, minutes, offline: options?.offline})
   if (breaks) throw Error('Configured check failed (1)')
   fs.mkdirSync(path.join(cwd, 'dist'))
   fs.writeFileSync(path.join(cwd, 'dist', 'built.html'), 'x')
   return 'built'
  }
 })
 Object.assign(b, {pictures: {...settings, root: 'dist', build: 'pages'}, commands: [{name: 'pages', command: 'npm.cmd run pages', minutes: 7}]})
 const finish = async ({run, reviewer}: Awaited<ReturnType<typeof change>>) => {
  reviewer?.finish('Checked\nAPPROVE')
  await until(() => !run.live, 'the change to end')
  assert.equal(run.status, 'Succeeded', run.result)
 }
 const first = await change('first')
 assert.deepEqual(first.run.pictures, [{...pair, changed: false}])
 assert.equal(picture(first.run, 'after-0.jpg'), 'built.html')
 // Both versions were built, and neither in the copy that is tested, reviewed and merged.
 assert.equal(built.length, 2)
 assert.deepEqual(
  built.map(({minutes, offline}) => [minutes, offline]),
  [
   [7, true],
   [7, true]
  ]
 )
 assert.ok(built.every(({cwd}) => cwd !== first.reviewer?.options.cwd))
 await finish(first)

 breaks = true
 const broken = await change('broken')
 assert.equal(broken.run.pictures[0].error, 'After: The approved check pages did not finish, so there is no page to photograph.')
 assert.equal(broken.run.pictures[0].before, 'before-0.jpg')
 await finish(broken)

 delete b.commands
 const refused = await change('refused')
 assert.equal(built.length, 3)
 assert.match(refused.run.pictures[0].error, /The check pages, which makes the pages, is not approved any more\./)
 await finish(refused)
 assert.equal(taken.length, 2)
 assert.equal(checkouts(), 0)
})

test('a change that waits for approval already has its pictures', windows, async t => {
 const {b, send, taken, picture, change, checkouts, git} = await project(t)
 b.mode = 'manual'
 const {run} = await change('manual')
 assert.equal(run.status, 'Awaiting approval', run.result)
 assert.deepEqual(run.pictures, [pair])
 assert.equal(taken.length, 2)
 assert.match(picture(run, 'after-0.jpg') ?? '', /index\.html/)
 await send('approve', {id: run.id, candidate: run.candidate})
 await until(() => !run.live, 'the approved change to end')
 assert.equal(run.status, 'Succeeded', run.result)
 assert.equal(git('rev-parse', 'HEAD'), run.merge)
 // The owner has seen them, so they are not taken again.
 assert.equal(taken.length, 2)
 assert.deepEqual(run.pictures, [pair])
 assert.equal(checkouts(), 0)
})

test('a stop during the pictures ends the run without them', windows, async t => {
 const waits = Promise.withResolvers<void>()
 const {b, send, taken, build, checkouts} = await project(t, {shoot: () => waits.promise})
 const {run, job} = await build('stopped')
 job.finish('DONE')
 await until(() => taken.length, 'the first picture')
 await send('stop', {id: run.id})
 waits.resolve()
 await until(() => !run.live, 'the stopped run to end')
 assert.equal(run.status, 'Stopped')
 assert.equal('pictures' in run, false)
 assert.equal(b.runs.length, 1)
 // Only the builder's own copy is left, for the owner.
 assert.equal(checkouts(), 1)
})
