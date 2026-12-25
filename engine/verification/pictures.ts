// Photographs the finished pages of a project, so that a change can be judged by its looks. The pages are the project's own code:
// Edge opens them in its own sandbox and can reach nothing but the small server that hands them out.
import {mkdir, realpath, stat, writeFile} from 'node:fs/promises'
import path from 'node:path'
import type {BrowserContextOptions, LaunchOptions, PageScreenshotOptions} from 'playwright-core'
import {COMMAND_NAME} from './commands.ts'
import {serveFolder} from './static-server.ts'

type Scheme = 'light' | 'dark'
type View = {page: string; width: number; scheme: Scheme}
export type PictureSettings = {
 on: boolean
 /** The folder with the finished pages, relative to the project. */
 root: string
 /** The approved command that makes those pages. */
 build?: string
 pages: string[]
 widths: number[]
 schemes: Scheme[]
}
/** moving: the page never stood still, so two pictures of it always differ. */
export type Picture = View & {file?: string; bytes?: number; moving?: boolean; error?: string}

const SCHEMES: readonly Scheme[] = ['light', 'dark']
const MAX_PAGES = 6
const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)
/** The list when it holds between one and most different values that all pass, otherwise null. */
function listOf<T>(value: unknown, most: number, passes: (item: unknown) => item is T): T[] | null {
 if (!Array.isArray(value) || !value.length || value.length > most || !value.every(passes)) return null
 return new Set(value).size === value.length ? value : null
}
// An address on the page server. Two slashes at the start would name another host.
const isPage = (value: unknown): value is string => typeof value === 'string' && value.length <= 200 && /^\/(?!\/)[^\s\\\p{C}]*$/u.test(value)
const isWidth = (value: unknown): value is number => Number.isInteger(value) && Number(value) >= 320 && Number(value) <= 1920
const isScheme = (value: unknown): value is Scheme => SCHEMES.some(scheme => scheme === value)

/** The folder in one spelling, or null when it could lead out of the project. */
function folderName(value: unknown) {
 if (typeof value !== 'string' || value.length > 200) return null
 const name = value.trim().replaceAll('\\', '/').replace(/^\.\//, '').replace(/\/$/, '')
 if (!name) return /^\.[\\/]$/.test(value.trim()) ? '.' : null
 if (name === '.') return name
 return /[:\p{C}]/u.test(name) || name.split('/').some(part => !part || part === '.' || part === '..') ? null : name
}

/** Strict parser. Returns a normalized copy or the first problem in plain words. */
export function parsePictures(input: unknown): {ok: true; settings: PictureSettings} | {ok: false; reason: string} {
 const refuse = (reason: string) => ({ok: false as const, reason})
 if (!isRecord(input)) return refuse('Invalid picture settings')
 const {on, root, build = '', pages, widths, schemes, ...rest} = input
 if (typeof on !== 'boolean' || Object.keys(rest).length) return refuse('Invalid picture settings')
 const folder = folderName(root)
 if (!folder) return refuse('The folder must be inside the project, such as site or dist. Enter a single dot for the project folder itself.')
 if (typeof build !== 'string' || (build && !COMMAND_NAME.test(build))) return refuse('The build must be the name of an approved check.')
 const addresses = listOf(pages, MAX_PAGES, isPage)
 if (!addresses) return refuse('List one to six pages. Each starts with a slash, such as / or /about.html.')
 const sizes = listOf(widths, 2, isWidth)
 if (!sizes) return refuse('Choose one or two widths from 320 to 1920 pixels.')
 const looks = listOf(schemes, SCHEMES.length, isScheme)
 if (!looks) return refuse('Choose day, night or both.')
 return {ok: true, settings: {on, root: folder, ...(build && {build}), pages: addresses, widths: sizes, schemes: looks}}
}

// A page that loads its own sources is a template. Its build writes the finished page to dist.
const loadsSources = (html: string) =>
 [...html.matchAll(/<script\b[^>]*>/gi)].some(([tag]) => /\btype\s*=\s*["']?module\b/i.test(tag) && /\bsrc\s*=\s*["']?\.?\/?src\//i.test(tag))

/** Suggestions only. Nothing is photographed until the owner switches it on. */
export function suggestPictures(files: {name: string; text: string}[]): PictureSettings | null {
 const pageIn = (root: string) => files.find(file => file.name === (root === '.' ? '' : root + '/') + 'index.html')
 const found = ['site', 'public', 'dist', '.'].find(pageIn)
 if (!found) return null
 const template = found === '.' && loadsSources(pageIn('.')?.text ?? '')
 const night = files.some(file => file.text.includes('prefers-color-scheme'))
 return {
  on: false,
  ...(template ? {root: 'dist', build: 'build'} : {root: found}),
  pages: ['/'],
  widths: [390, 1280],
  schemes: night ? ['light', 'dark'] : ['light']
 }
}

// The parts of Playwright that a picture needs. Tests put their own in their place.
type Route = {request(): {url(): string}; abort(): Promise<void>; continue(): Promise<void>}
type Page = {
 goto(url: string, options: {timeout: number}): Promise<{status(): number} | null>
 waitForLoadState(state: 'networkidle', options: {timeout: number}): Promise<void>
 waitForTimeout(ms: number): Promise<void>
 screenshot(options: PageScreenshotOptions): Promise<Buffer>
}
type Context = {
 route(pattern: string, handler: (route: Route) => unknown): Promise<unknown>
 routeWebSocket(pattern: string, handler: (socket: {close(): unknown}) => unknown): Promise<unknown>
 newPage(): Promise<Page>
 close(): Promise<void>
}
export type Camera = {newContext(options: BrowserContextOptions): Promise<Context>; close(): Promise<void>}
export type Launcher = (options: LaunchOptions) => Promise<Camera>
// Playwright takes a moment to load, and most projects never need it.
const launchEdge: Launcher = async options => (await import('playwright-core')).chromium.launch(options)

const LOAD_MS = 15_000
const QUIET_MS = 5_000
const PICTURE_MS = 20_000
const TOTAL_MS = 180_000
const CLOSE_MS = 5_000
const MAX_BYTES = 1_200_000
type Format = {quality: number; height: number}
const FORMAT: Format = {quality: 80, height: 4000}
// For a picture that is too large: first coarser, then only the upper half.
const SMALLER: Format[] = [
 {quality: 60, height: 4000},
 {quality: 60, height: 2000}
]
const STILL_MS = 400
const STILL_TRIES = 5

/** One picture, or in plain words why there is none. */
async function photograph(camera: Camera, origin: string, {page: address, width, scheme}: View, end: number): Promise<{data: Buffer; still: boolean} | string> {
 const left = (most: number) => Math.max(1, Math.min(most, end - Date.now()))
 const context = await camera.newContext({
  viewport: {width, height: width < 600 ? 844 : 800},
  colorScheme: scheme,
  reducedMotion: 'reduce',
  serviceWorkers: 'block',
  acceptDownloads: false
 })
 try {
  await context.route('**/*', route => (URL.parse(route.request().url())?.origin === origin ? route.continue() : route.abort()))
  await context.routeWebSocket('**/*', socket => socket.close())
  const page = await context.newPage()
  let status: number | undefined
  try {
   status = (await page.goto(origin + address, {timeout: left(LOAD_MS)}))?.status()
  } catch (error) {
   return error instanceof Error && error.name === 'TimeoutError' ? 'The page did not load within 15 seconds.' : 'The page could not be opened.'
  }
  if (status && status >= 400) return 'There is no page at this address.'
  // A page that keeps asking for news never gets quiet. It is photographed as it is.
  await page.waitForLoadState('networkidle', {timeout: left(QUIET_MS)}).catch(() => {})
  const shoot = ({quality, height}: Format) =>
   page.screenshot({
    type: 'jpeg',
    quality,
    fullPage: true,
    clip: {x: 0, y: 0, width, height},
    animations: 'disabled',
    caret: 'hide',
    timeout: left(PICTURE_MS)
   })
  let data = await shoot(FORMAT)
  // What a page draws late could be in the picture before a change and missing in the one after it. So the camera waits until
  // two pictures in a row are the same.
  let still = false
  for (let tries = 0; !still && tries < STILL_TRIES && Date.now() < end; tries++) {
   await page.waitForTimeout(STILL_MS)
   const next = await shoot(FORMAT)
   still = next.equals(data)
   data = next
  }
  for (const format of SMALLER) if (data.length > MAX_BYTES) data = await shoot(format)
  return data.length > MAX_BYTES ? 'The picture is too large.' : {data, still}
 } finally {
  await context.close().catch(() => {})
 }
}

/** The folder with the pages, or an empty text when this version has none or it lies outside the checkout. */
async function pagesIn(dir: string, root: string) {
 try {
  const base = await realpath(dir)
  const folder = await realpath(path.join(base, root))
  const inside = path.relative(base, folder)
  return !inside.startsWith('..') && !path.isAbsolute(inside) && (await stat(folder)).isDirectory() ? folder : ''
 } catch {
  return ''
 }
}

/** Ends the browser and with it a page that is still loading. One that froze is not waited for. */
async function closeCamera(camera: Camera) {
 const {promise, resolve} = Promise.withResolvers<void>()
 const timer = setTimeout(resolve, CLOSE_MS)
 await Promise.race([camera.close().catch(() => {}), promise])
 clearTimeout(timer)
}

type PictureJob = {
 /** The checkout to photograph. */
 dir: string
 settings: PictureSettings
 /** The folder for the pictures. */
 out: string
 prefix: 'before' | 'after'
 signal: AbortSignal
 launch?: Launcher
}
/** One entry for each page, width and scheme. A picture that could not be taken says why. Only a stop is thrown. */
export async function takePictures({dir, settings, out, prefix, signal, launch = launchEdge}: PictureJob): Promise<Picture[]> {
 signal.throwIfAborted()
 const views = settings.pages.flatMap(page => settings.widths.flatMap(width => settings.schemes.map(scheme => ({page, width, scheme}))))
 const none = (error: string) => views.map(view => ({...view, error}))
 const folder = await pagesIn(dir, settings.root)
 if (!folder) return none('This version has no folder ' + settings.root + '.')
 const pictures: Picture[] = []
 const server = await serveFolder(folder)
 let camera: Camera | undefined
 // A browser that froze answers nothing, so no step waits for it after a stop or after the time for all pictures.
 const over = Promise.withResolvers<never>()
 over.promise.catch(() => {})
 const giveUp = () => over.reject(Error('The camera was given up'))
 const inTime = <T>(step: Promise<T>) => Promise.race([step, over.promise])
 const end = Date.now() + TOTAL_MS
 const timer = setTimeout(giveUp, TOTAL_MS)
 signal.addEventListener('abort', giveUp, {once: true})
 if (signal.aborted) giveUp()
 try {
  const origin = 'http://127.0.0.1:' + server.port
  const launching = launch({
   channel: 'msedge',
   headless: true,
   chromiumSandbox: true,
   timeout: 30_000,
   args: [
    // Nothing listens on this port, so every address but the page server's is dead. Shared workers and WebRTC pass by the route
    // handler, and Chromium would connect to other programs on this PC directly.
    '--proxy-server=http://127.0.0.1:9',
    '--proxy-bypass-list=<-loopback>;127.0.0.1:' + server.port,
    '--webrtc-ip-handling-policy=disable_non_proxied_udp'
   ]
  })
  try {
   camera = await inTime(launching)
  } catch {
   // One that still starts after this has nothing left to do.
   launching.then(late => late.close()).catch(() => {})
   signal.throwIfAborted()
   return none('Edge could not be started on this PC.')
  }
  await mkdir(out, {recursive: true})
  for (const [index, view] of views.entries()) {
   signal.throwIfAborted()
   if (Date.now() >= end) {
    pictures.push({...view, error: 'There was no time left for this picture.'})
    continue
   }
   try {
    const taken = await inTime(photograph(camera, origin, view, Math.min(end, Date.now() + PICTURE_MS)))
    if (typeof taken === 'string') pictures.push({...view, error: taken})
    else {
     const file = prefix + '-' + index + '.jpg'
     await writeFile(path.join(out, file), taken.data)
     pictures.push({...view, file, bytes: taken.data.length, ...(!taken.still && {moving: true})})
    }
   } catch {
    pictures.push({...view, error: 'The picture could not be taken.'})
   }
  }
  signal.throwIfAborted()
  return pictures
 } finally {
  clearTimeout(timer)
  signal.removeEventListener('abort', giveUp)
  if (camera) await closeCamera(camera)
  await server.close()
 }
}
