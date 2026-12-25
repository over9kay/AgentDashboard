import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test, {type TestContext} from 'node:test'
import type {BrowserContextOptions, LaunchOptions, PageScreenshotOptions} from 'playwright-core'
import {parsePictures, suggestPictures, takePictures, type Camera, type Launcher, type PictureSettings} from '../engine/verification/pictures.ts'

const settings: PictureSettings = {on: true, root: 'site', pages: ['/'], widths: [390], schemes: ['light']}
type Route = Parameters<Parameters<Awaited<ReturnType<Camera['newContext']>>['route']>[1]>[0]
type Open = (url: URL) => Promise<{status(): number} | null>
type Shoot = (options: PageScreenshotOptions) => Buffer
type Settle = () => Promise<void>

// A project with two pages, and a camera that records what it is told. open and shoot decide what a page does.
function fixture(t: TestContext) {
 const base = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'orbit-pictures-'))
 t.after(() => fs.rmSync(base, {recursive: true, maxRetries: 5}))
 const dir = path.join(base, 'checkout')
 const out = path.join(base, 'state', 'run')
 fs.mkdirSync(path.join(dir, 'site'), {recursive: true})
 fs.writeFileSync(path.join(dir, 'site', 'index.html'), '<h1>Home</h1>')
 const seen = {
  launches: [] as LaunchOptions[],
  contexts: [] as BrowserContextOptions[],
  urls: [] as string[],
  shots: [] as PageScreenshotOptions[],
  routes: [] as ((route: Route) => unknown)[],
  sockets: [] as ((socket: {close(): unknown}) => unknown)[],
  open: 0,
  closed: 0
 }
 let open: Open = async () => ({status: () => 200})
 let shoot: Shoot = () => Buffer.from('picture')
 let settle: Settle = async () => {}
 const launch = async (options: LaunchOptions): Promise<Camera> => {
  seen.launches.push(options)
  return {
   async newContext(context) {
    seen.contexts.push(context)
    seen.open++
    return {
     async route(_pattern, handler) {
      seen.routes.push(handler)
     },
     async routeWebSocket(_pattern, handler) {
      seen.sockets.push(handler)
     },
     async newPage() {
      return {
       goto(url) {
        seen.urls.push(url)
        return open(new URL(url))
       },
       waitForLoadState: () => settle(),
       async waitForTimeout() {},
       async screenshot(shot) {
        seen.shots.push(shot)
        return shoot(shot)
       }
      }
     },
     async close() {
      seen.open--
     }
    }
   },
   async close() {
    seen.closed++
   }
  }
 }
 const take = (change: Partial<PictureSettings> = {}, signal = new AbortController().signal) =>
  takePictures({dir, settings: {...settings, ...change}, out, prefix: 'after', signal, launch})
 const set = (next: {open?: Open; shoot?: Shoot; settle?: Settle}) => {
  open = next.open ?? open
  shoot = next.shoot ?? shoot
  settle = next.settle ?? settle
 }
 return {base, dir, out, seen, take, set, port: () => Number(new URL(seen.urls[0]).port)}
}

test('one picture per page, width and scheme', async t => {
 const {out, seen, take, port} = fixture(t)
 const pictures = await take({pages: ['/', '/about.html?tab=2#top'], widths: [390, 1280], schemes: ['light', 'dark']})
 assert.deepEqual(
  pictures.map(({page, width, scheme, file}) => [page, width, scheme, file]),
  [
   ['/', 390, 'light', 'after-0.jpg'],
   ['/', 390, 'dark', 'after-1.jpg'],
   ['/', 1280, 'light', 'after-2.jpg'],
   ['/', 1280, 'dark', 'after-3.jpg'],
   ['/about.html?tab=2#top', 390, 'light', 'after-4.jpg'],
   ['/about.html?tab=2#top', 390, 'dark', 'after-5.jpg'],
   ['/about.html?tab=2#top', 1280, 'light', 'after-6.jpg'],
   ['/about.html?tab=2#top', 1280, 'dark', 'after-7.jpg']
  ]
 )
 for (const {file, bytes, error} of pictures) {
  assert.deepEqual([bytes, error], [7, undefined])
  assert.equal(fs.readFileSync(path.join(out, file ?? ''), 'utf8'), 'picture')
 }
 assert.equal(seen.urls[4], 'http://127.0.0.1:' + port() + '/about.html?tab=2#top')
 const common = {serviceWorkers: 'block', acceptDownloads: false, reducedMotion: 'reduce'}
 assert.deepEqual(seen.contexts.slice(0, 3), [
  {...common, viewport: {width: 390, height: 844}, colorScheme: 'light'},
  {...common, viewport: {width: 390, height: 844}, colorScheme: 'dark'},
  {...common, viewport: {width: 1280, height: 800}, colorScheme: 'light'}
 ])
 const {timeout, ...shot} = seen.shots[4]
 assert.ok(timeout && timeout <= 20000)
 assert.deepEqual(shot, {
  type: 'jpeg',
  quality: 80,
  fullPage: true,
  clip: {x: 0, y: 0, width: 1280, height: 4000},
  animations: 'disabled',
  caret: 'hide'
 })
 assert.deepEqual([seen.launches.length, seen.open, seen.closed], [1, 0, 1])
 await assert.rejects(fetch('http://127.0.0.1:' + port()), 'the page server ends with the pictures')
})

test('the route handler aborts an https request and a request to another loopback port', async t => {
 const {seen, take, port} = fixture(t)
 await take()
 const [{channel, headless, chromiumSandbox, args = []}] = seen.launches
 // Edge keeps its own sandbox, and its network can reach only the page server. That also covers requests no route handler sees.
 assert.deepEqual([channel, headless, chromiumSandbox], ['msedge', true, true])
 assert.ok(args.includes('--proxy-server=http://127.0.0.1:9'))
 assert.ok(args.includes('--proxy-bypass-list=<-loopback>;127.0.0.1:' + port()))
 assert.ok(args.includes('--webrtc-ip-handling-policy=disable_non_proxied_udp'))
 const decide = (url: string) => {
  const answers: string[] = []
  const answer = (name: string) => async () => void answers.push(name)
  seen.routes[0]({request: () => ({url: () => url}), abort: answer('abort'), continue: answer('continue')})
  return answers.join()
 }
 const origin = 'http://127.0.0.1:' + port()
 for (const url of [origin + '/', origin + '/app.js?x=https://example.com']) assert.equal(decide(url), 'continue', url)
 for (const url of [
  'https://example.com/',
  'http://127.0.0.1:4782/health',
  'http://127.0.0.1/',
  'http://localhost:' + port() + '/',
  'https://127.0.0.1:' + port() + '/',
  origin + '.example.com/',
  origin + '@example.com/',
  'file:///C:/Windows/win.ini',
  'not an address'
 ])
  assert.equal(decide(url), 'abort', url)
 let closed = 0
 seen.sockets[0]({close: () => closed++})
 assert.equal(closed, 1)
})

test('a failing page records its error and the rest continue', async t => {
 const {seen, take, set} = fixture(t)
 set({
  open: async ({pathname}) => {
   if (pathname === '/slow') throw Object.assign(Error('page.goto: Timeout 15000ms exceeded.\nCall log: C:\\private'), {name: 'TimeoutError'})
   if (pathname === '/broken') throw Error('page.goto: net::ERR_ABORTED at C:\\private')
   return {status: () => (pathname === '/gone' ? 404 : 200)}
  }
 })
 const pictures = await take({pages: ['/slow', '/broken', '/gone', '/']})
 assert.deepEqual(
  pictures.map(({page, file, error}) => [page, file, error]),
  [
   ['/slow', undefined, 'The page did not load within 15 seconds.'],
   ['/broken', undefined, 'The page could not be opened.'],
   ['/gone', undefined, 'There is no page at this address.'],
   ['/', 'after-3.jpg', undefined]
  ]
 )
 assert.deepEqual([seen.open, seen.closed], [0, 1])
})

test('a page that never gets quiet is photographed as it is', async t => {
 const {take, set} = fixture(t)
 set({settle: () => Promise.reject(Object.assign(Error('page.waitForLoadState: Timeout 5000ms exceeded.'), {name: 'TimeoutError'}))})
 assert.equal((await take())[0].file, 'after-0.jpg')
})

test('a page that draws late is photographed once it stands still', async t => {
 const {out, seen, take, set} = fixture(t)
 const drawn = ['empty', 'half', 'full', 'full', 'never taken']
 set({shoot: () => Buffer.from(drawn.shift() ?? '')})
 const [picture] = await take()
 assert.deepEqual([fs.readFileSync(path.join(out, 'after-0.jpg'), 'utf8'), picture.moving, seen.shots.length], ['full', undefined, 4])
})

test('a page that never stands still is marked, because its pictures always differ', async t => {
 const {seen, take, set} = fixture(t)
 set({shoot: () => Buffer.from('frame ' + seen.shots.length)})
 const [picture] = await take()
 assert.deepEqual([picture.file, picture.moving, picture.error], ['after-0.jpg', true, undefined])
 assert.equal(seen.shots.length, 6)
})

test('after three minutes the pictures that are left say so', async t => {
 const {seen, take, set} = fixture(t)
 t.mock.timers.enable({apis: ['Date'], now: Date.now()})
 set({
  open: async () => {
   t.mock.timers.tick(20_000)
   return null
  }
 })
 const pictures = await take({pages: ['/1', '/2', '/3', '/4', '/5', '/6'], widths: [390, 1280]})
 assert.equal(
  pictures.findIndex(picture => !picture.file),
  9
 )
 assert.deepEqual(
  pictures.slice(9).map(({error}) => error),
  Array(3).fill('There was no time left for this picture.')
 )
 assert.equal(seen.urls.length, 9)
})

// A frozen Edge neither answers nor closes. Changes that wait for their turn must not wait for it.
const never = () => new Promise<never>(() => {})
const frozen: Record<string, (closed: () => void) => Launcher> = {
 'while it starts': () => never,
 'later on': closed => async () => ({
  newContext: never,
  close() {
   closed()
   return never()
  }
 })
}
for (const [when, launcher] of Object.entries(frozen)) {
 test('a browser that freezes ' + when + ' is given up after three minutes', async t => {
  t.mock.timers.enable({apis: ['Date', 'setTimeout'], now: Date.now()})
  const {dir, out} = fixture(t)
  let closed = 0
  const job = {dir, settings: {...settings, widths: [390, 1280]}, out, prefix: 'after' as const, signal: new AbortController().signal}
  const taken = takePictures({...job, launch: launcher(() => closed++)})
  const clock = setInterval(() => t.mock.timers.tick(10_000), 5)
  t.after(() => clearInterval(clock))
  const pictures = await taken
  assert.ok(pictures.every(({file, error}) => !file && error))
  assert.equal(closed, when === 'later on' ? 1 : 0)
 })
 test('a stop does not wait for a browser that freezes ' + when, async t => {
  const {dir, out} = fixture(t)
  const stop = new AbortController()
  const taken = takePictures({dir, settings, out, prefix: 'after', signal: stop.signal, launch: launcher(() => {})})
  const timer = setTimeout(() => stop.abort(Error('Stopped by operator')), 50)
  t.after(() => clearTimeout(timer))
  const started = Date.now()
  await assert.rejects(taken, {message: 'Stopped by operator'})
  assert.ok(Date.now() - started < 8000)
 })
}

test('a browser that starts after it was given up is closed', async t => {
 const {dir, out} = fixture(t)
 const stop = new AbortController()
 const late = Promise.withResolvers<Camera>()
 const taken = takePictures({dir, settings, out, prefix: 'after', signal: stop.signal, launch: () => late.promise})
 setTimeout(() => stop.abort(Error('Stopped by operator')), 20)
 await assert.rejects(taken, {message: 'Stopped by operator'})
 const closed = Promise.withResolvers<void>()
 late.resolve({newContext: never, close: async () => closed.resolve()})
 await closed.promise
})

test('a picture that cannot be saved says so and the rest continue', async t => {
 const {out, take} = fixture(t)
 fs.mkdirSync(path.join(out, 'after-0.jpg'), {recursive: true})
 const [first, second] = await take({widths: [390, 1280]})
 assert.deepEqual([first.error, first.file, second.file], ['The picture could not be taken.', undefined, 'after-1.jpg'])
})

test('a picture that is too large is taken again, smaller', async t => {
 const {seen, take, set} = fixture(t)
 const large = Buffer.alloc(1_300_000)
 set({shoot: ({quality, clip}) => (quality === 60 && clip?.height === 2000 ? Buffer.from('small') : large)})
 assert.equal((await take())[0].bytes, 5)
 assert.deepEqual(
  seen.shots.map(({quality, clip}) => [quality, clip?.height]),
  [
   [80, 4000],
   [80, 4000],
   [60, 4000],
   [60, 2000]
  ]
 )
 set({shoot: () => large})
 assert.deepEqual(await take(), [{page: '/', width: 390, scheme: 'light', error: 'The picture is too large.'}])
})

test('abort closes the browser and the server', async t => {
 const {seen, take, set, port} = fixture(t)
 const stop = new AbortController()
 let fail = (_error: Error) => {}
 set({
  open: () => {
   queueMicrotask(() => stop.abort(Error('Stopped by operator')))
   return new Promise((_resolve, reject) => (fail = reject))
  }
 })
 // Closing the browser is what ends a page that still loads.
 const closing = setInterval(() => seen.closed && fail(Error('Target closed')), 5)
 t.after(() => clearInterval(closing))
 await assert.rejects(take({pages: ['/', '/second']}, stop.signal), {message: 'Stopped by operator'})
 assert.equal(seen.urls.length, 1, 'no further page is opened')
 assert.ok(seen.closed)
 await assert.rejects(fetch('http://127.0.0.1:' + port()))
 await assert.rejects(take({}, stop.signal), {message: 'Stopped by operator'})
 assert.equal(seen.launches.length, 1)
})

test('without a folder or a browser every picture says so and nothing is thrown', async t => {
 const {base, dir, out, seen, take} = fixture(t)
 const missing = 'This version has no folder dist.'
 assert.deepEqual(await take({root: 'dist', widths: [390, 1280]}), [
  {page: '/', width: 390, scheme: 'light', error: missing},
  {page: '/', width: 1280, scheme: 'light', error: missing}
 ])
 // A link that leads out of the checkout counts as no folder.
 fs.symlinkSync(base, path.join(dir, 'dist'), 'junction')
 assert.equal((await take({root: 'dist'}))[0].error, missing)
 assert.equal(seen.launches.length, 0)
 const failed = await takePictures({
  dir,
  settings,
  out,
  prefix: 'before',
  signal: new AbortController().signal,
  launch: () => Promise.reject(Error('spawn C:\\private ENOENT'))
 })
 assert.equal(failed[0].error, 'Edge could not be started on this PC.')
})

test("parsePictures rejects '..', 7 pages and width 100", () => {
 const full: PictureSettings = {on: true, root: 'apps/site', build: 'build', pages: ['/', '/a?b=1#c'], widths: [390, 1280], schemes: ['light', 'dark']}
 assert.deepEqual(parsePictures(full), {ok: true, settings: full})
 const {build: _build, ...plain} = full
 assert.deepEqual(parsePictures({...plain, root: ' apps\\site/ '}), {ok: true, settings: plain})
 assert.deepEqual(parsePictures({...full, build: '', root: './'}), {ok: true, settings: {...plain, root: '.'}})
 const refused = (change: object) => {
  const parsed = parsePictures({...full, ...change})
  assert.equal(parsed.ok, false, JSON.stringify(change))
  return parsed.ok ? '' : parsed.reason
 }
 for (const root of ['..', '../x', 'a/../b', 'a\\..\\b', 'C:\\x', 'C:x', '/x', '\\\\pc\\x', 'a//b', 'a\nb', '', 4, 'x'.repeat(201)])
  assert.match(refused({root}), /^The folder/, String(root))
 for (const pages of [[], ['/1', '/2', '/3', '/4', '/5', '/6', '/7'], ['x'], ['//example.com'], ['/\\example.com'], ['/a b'], ['/', '/'], [4], '/'])
  assert.match(refused({pages}), /^List one to six pages/, String(pages))
 for (const widths of [[], [100], [1921], [390.5], ['390'], [390, 390], [390, 800, 1280]])
  assert.match(refused({widths}), /^Choose one or two widths/, String(widths))
 for (const schemes of [[], ['night'], ['light', 'light'], 'light']) assert.match(refused({schemes}), /^Choose day, night or both/, String(schemes))
 for (const build of ['npm run build', 'Build', 4, null]) assert.match(refused({build}), /^The build/, String(build))
 for (const input of [null, 'x', [], {...full, on: 'yes'}, {...full, extra: 1}])
  assert.deepEqual(parsePictures(input), {ok: false, reason: 'Invalid picture settings'})
})

test('the suggestion takes the first folder with a page and night pictures only for pages that have a night look', () => {
 const page = (name: string, text = '') => ({name, text})
 const plain = {on: false, pages: ['/'], widths: [390, 1280], schemes: ['light']}
 assert.deepEqual(suggestPictures([page('index.html'), page('dist/index.html'), page('public/index.html')]), {...plain, root: 'public'})
 assert.deepEqual(suggestPictures([page('index.html'), page('site/index.html'), page('public/index.html')]), {...plain, root: 'site'})
 assert.deepEqual(suggestPictures([page('index.html'), page('styles.css', '@media (prefers-color-scheme:dark){}')]), {
  ...plain,
  root: '.',
  schemes: ['light', 'dark']
 })
 assert.equal(suggestPictures([page('docs/index.html'), page('index.htm'), page('package.json', '{}')]), null)
 // A page that loads its sources needs its build. Vite writes the finished page to dist.
 for (const source of ['<script type="module" src="/src/main.tsx"></script>', "<script type=module src='src/main.ts'>"])
  assert.deepEqual(suggestPictures([page('index.html', source)]), {...plain, root: 'dist', build: 'build'})
 assert.deepEqual(suggestPictures([page('index.html', '<script src="/src/plain.js"></script>')]), {...plain, root: '.'})
})
