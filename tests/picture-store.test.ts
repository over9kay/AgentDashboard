import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test, {type TestContext} from 'node:test'
import type {Picture, PictureSettings, takePictures} from '../engine/verification/pictures.ts'
import {comparePictures, NoPictures, openPictures, pictureDir, prunePictures, readPicture} from '../engine/verification/picture-store.ts'

const settings: PictureSettings = {on: true, root: 'site', pages: ['/', '/about.html'], widths: [390], schemes: ['light']}
const [base, tip, next] = ['a', 'b', 'c'].map(letter => letter.repeat(40))
type Look = Partial<Picture> & {text?: string}

// Versions of a site by commit. The camera writes the text of each page as its picture and notes where it was used.
function fixture(t: TestContext, versions: Record<string, Look[]>) {
 const state = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'orbit-picture-store-'))
 t.after(() => fs.rmSync(state, {recursive: true, maxRetries: 5}))
 const seen: string[] = []
 const take: typeof takePictures = async ({dir, settings: {pages}, out, prefix, signal}) => {
  signal.throwIfAborted()
  seen.push(dir)
  fs.mkdirSync(out, {recursive: true})
  return pages.map((page, index) => {
   const {text, ...look} = versions[path.basename(dir)][index]
   const file = prefix + '-' + index + '.jpg'
   if (text !== undefined) fs.writeFileSync(path.join(out, file), text)
   return {page, width: 390, scheme: 'light', ...(text !== undefined && {file, bytes: text.length}), ...look}
  })
 }
 const checkout = (commit: string, use: (dir: string) => Promise<Picture[]>) => use(path.join('scratch', commit))
 const compare = (before: string, after: string, {runs = [randomUUID()], signal = new AbortController().signal, change = {}, dir = ''} = {}) =>
  comparePictures({state, runs, before, after, dir, settings: {...settings, ...change}, signal, checkout, take})
 const text = (run: string, id = '') => readPicture(state, run, id)?.toString()
 return {state, seen, compare, text}
}

test('a pair says whether its page changed, and every run of a batch has its own pictures', async t => {
 const {seen, compare, text} = fixture(t, {[base]: [{text: 'home'}, {text: 'about'}], [tip]: [{text: 'home'}, {text: 'about us'}]})
 const runs = [randomUUID(), randomUUID()]
 const view = {width: 390, scheme: 'light'}
 assert.deepEqual(await compare(base, tip, {runs}), [
  {page: '/', ...view, before: 'before-0.jpg', after: 'after-0.jpg', changed: false},
  {page: '/about.html', ...view, before: 'before-1.jpg', after: 'after-1.jpg', changed: true}
 ])
 for (const run of runs) assert.deepEqual([text(run, 'before-1.jpg'), text(run, 'after-1.jpg')], ['about', 'about us'])
 assert.deepEqual(seen, [path.join('scratch', tip), path.join('scratch', base)])
})

test('before-pictures are reused for the same base, and the pictures of a change are the before-pictures of the next', async t => {
 const looks = [{text: 'home'}, {text: 'about'}]
 const {state, seen, compare, text} = fixture(t, {[base]: looks, [tip]: [{text: 'home 2'}, {text: 'about'}], [next]: looks})
 await compare(base, tip)
 const run = randomUUID()
 // The candidate itself is photographed where it was tested.
 const pairs = await compare(base, next, {runs: [run], dir: path.join('candidate', next)})
 assert.deepEqual(
  pairs.map(pair => pair.changed),
  [false, false]
 )
 assert.equal(text(run, 'before-0.jpg'), 'home')
 await compare(tip, next, {runs: [run]})
 assert.equal(text(run, 'before-0.jpg'), 'home 2')
 assert.deepEqual(seen, [path.join('scratch', tip), path.join('scratch', base), path.join('candidate', next)])
 // Other pages or a lost file need new pictures.
 await compare(base, next, {change: {pages: ['/about.html', '/']}})
 assert.equal(seen.length, 5)
 const cache = path.join(state, '.state-pictures', 'cache')
 for (const set of fs.readdirSync(cache)) fs.rmSync(path.join(cache, set, fs.readdirSync(path.join(cache, set))[0]))
 await compare(base, next)
 assert.equal(seen.length, 7)
 // A new session starts without the sets of the last one. The pictures of the runs stay.
 openPictures(state)
 assert.deepEqual([fs.existsSync(cache), text(run, 'before-0.jpg')], [false, 'home 2'])
 await compare(base, next)
 assert.equal(seen.length, 9)
})

test('a missing picture says for which version, and is tried again for the next change', async t => {
 const gone = 'There is no page at this address.'
 const {seen, compare} = fixture(t, {[base]: [{error: gone}, {error: 'x'}], [tip]: [{text: 'new'}, {error: 'x'}]})
 const [added, broken] = await compare(base, tip)
 assert.deepEqual([added.before, added.after, added.changed, added.error], [undefined, 'after-0.jpg', true, 'Before: ' + gone])
 assert.deepEqual([broken.before, broken.after, broken.changed, broken.error], [undefined, undefined, false, 'x'])
 await compare(base, tip)
 assert.equal(seen.length, 4)
})

test('a page that never stands still is marked in its pair', async t => {
 const {compare} = fixture(t, {[base]: [{text: '1', moving: true}, {text: 'about'}], [tip]: [{text: '2'}, {text: 'about'}]})
 assert.deepEqual(
  (await compare(base, tip)).map(({changed, moving}) => [changed, moving]),
  [
   [true, true],
   [false, undefined]
  ]
 )
})

test('a version that cannot be prepared leaves the other one, and only a stop is thrown', async t => {
 const {state, compare} = fixture(t, {[tip]: [{text: 'home'}, {text: 'about'}]})
 const failing = (error: Error) => (commit: string, use: (dir: string) => Promise<Picture[]>) => (commit === base ? Promise.reject(error) : use(commit))
 const options = {state, runs: [randomUUID()], before: base, after: tip, dir: '', settings, signal: new AbortController().signal}
 const take: typeof takePictures = async ({out, prefix}) => {
  fs.mkdirSync(out, {recursive: true})
  return [0, 1].map(index => {
   fs.writeFileSync(path.join(out, prefix + '-' + index + '.jpg'), 'x')
   return {page: settings.pages[index], width: 390, scheme: 'light', file: prefix + '-' + index + '.jpg'}
  })
 }
 const reasons: unknown[] = []
 const pairs = await comparePictures({...options, take, checkout: failing(Error('C:\\private is locked')), failed: error => reasons.push(error)})
 assert.deepEqual(
  pairs.map(pair => [pair.before, pair.after, pair.error]),
  [0, 1].map(index => [undefined, 'after-' + index + '.jpg', 'Before: This version could not be prepared for pictures.'])
 )
 assert.match(String(reasons), /private is locked/)
 const [told] = await comparePictures({...options, take, checkout: failing(new NoPictures('The build failed.'))})
 assert.equal(told.error, 'Before: The build failed.')
 const stop = new AbortController()
 stop.abort(Error('Stopped by operator'))
 await assert.rejects(compare(base, tip, {signal: stop.signal}), {message: 'Stopped by operator'})
})

test('readPicture refuses an id outside the pattern', async t => {
 const {state, compare, text} = fixture(t, {[base]: [{text: 'home'}, {text: 'about'}]})
 const run = randomUUID()
 await compare(base, base, {runs: [run]})
 fs.writeFileSync(path.join(pictureDir(state, run), 'notes.txt'), 'x')
 fs.writeFileSync(path.join(state, '.state-pictures', 'after-0.jpg'), 'outside')
 assert.equal(text(run, 'after-1.jpg'), 'about')
 for (const id of ['', 'after-2.jpg', 'notes.txt', 'after-100.jpg', 'after-0.png', '../after-0.jpg', '..\\after-0.jpg', 'after-0.jpg\n', 'x/after-0.jpg'])
  assert.equal(readPicture(state, run, id), null, id)
 for (const other of ['', '.', '..', 'cache', run + '/', '../' + run, run.toUpperCase() + 'x']) {
  assert.equal(readPicture(state, other, 'after-0.jpg'), null, other)
  assert.throws(() => pictureDir(state, other))
 }
})

test('prune removes folders older than 30 days and holds 200 MB', async t => {
 const {state} = fixture(t, {})
 const now = Date.UTC(2026, 11, 24)
 const day = 24 * 60 * 60 * 1000
 const folder = (dir: string, days: number, megabytes: number) => {
  fs.mkdirSync(dir, {recursive: true})
  const file = path.join(dir, 'after-0.jpg')
  fs.writeFileSync(file, '')
  fs.truncateSync(file, megabytes * 1024 * 1024)
  fs.utimesSync(dir, new Date(now - days * day), new Date(now - days * day))
  return dir
 }
 const run = () => pictureDir(state, randomUUID())
 const [expired, kept] = [folder(run(), 31, 1), folder(run(), 29, 1)]
 prunePictures(state, now)
 assert.deepEqual([expired, kept].map(fs.existsSync), [false, true])
 const cached = folder(path.join(state, '.state-pictures', 'cache', 'old'), 20, 80)
 const [older, newer] = [folder(run(), 10, 80), folder(run(), 5, 80)]
 prunePictures(state, now)
 assert.deepEqual([kept, cached, older, newer].map(fs.existsSync), [false, false, true, true])
 // Without any pictures there is nothing to do.
 prunePictures(path.join(state, 'missing'), now)
})

test('a folder that cannot be read neither stops Nexus from starting nor costs a change its pictures', async t => {
 const {state, compare} = fixture(t, {[base]: [{text: 'home'}, {text: 'about'}], [tip]: [{text: 'home 2'}, {text: 'about'}]})
 const damaged = pictureDir(state, randomUUID())
 fs.mkdirSync(damaged, {recursive: true})
 // A link whose target is gone.
 fs.symlinkSync(path.join(state, 'gone'), path.join(damaged, 'after-0.jpg'), 'junction')
 openPictures(state)
 const [home] = await compare(base, tip)
 assert.deepEqual([home.changed, home.error], [true, undefined])
 assert.ok(fs.existsSync(damaged))
})
