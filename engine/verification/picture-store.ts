// The pictures that show what a change does to the pages of a project. They stay on this PC, outside every backup, and only for a
// while. One set shows one version: the set of a change that has landed is the "before" of the next one.
import {randomUUID} from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import {startGate} from '../git/start-gate.ts'
import {takePictures, type Picture, type PictureSettings} from './pictures.ts'

/** One page before and after a change. moving: the page never stands still, so its pictures always differ. */
export type PicturePair = {
 page: string
 width: number
 scheme: 'light' | 'dark'
 before?: string
 after?: string
 changed: boolean
 moving?: boolean
 error?: string
}
/** Its message is shown in place of the pictures. Any other error only says that a version could not be prepared. */
export class NoPictures extends Error {}

const RUN = /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/
const PICTURE = /^(?:before|after)-\d{1,2}\.jpg$/
const KEEP_MS = 30 * 24 * 60 * 60 * 1000
const MAX_TOTAL = 200 * 1024 * 1024
const MAX_SETS = 40

// Git ignores every name that starts like this, and a backup never includes the folder.
const allPictures = (state: string) => path.join(state, '.state-pictures')
const cacheDir = (state: string) => path.join(allPictures(state), 'cache')
/** state is the folder of the workspace database. */
export function pictureDir(state: string, run: string): string {
 if (!RUN.test(run)) throw Error('Invalid run ID')
 return path.join(allPictures(state), run)
}

/** A picture of a run by its file name, or null. */
export function readPicture(state: string, run: string, id: string): Buffer | null {
 if (!RUN.test(run) || !PICTURE.test(id)) return null
 try {
  return fs.readFileSync(path.join(pictureDir(state, run), id))
 } catch {
  return null
 }
}

const foldersIn = (dir: string) => {
 try {
  return fs
   .readdirSync(dir, {withFileTypes: true})
   .filter(item => item.isDirectory())
   .map(item => path.join(dir, item.name))
 } catch {
  return []
 }
}
// A file that is in use may stay behind. A later round removes it.
const remove = (dir: string) => {
 try {
  fs.rmSync(dir, {recursive: true, force: true, maxRetries: 3})
 } catch {}
}
/** Removes run folders older than 30 days, then the oldest until the total is under 200 MB. Sets kept for comparisons count as well. */
export function prunePictures(state: string, now: number): void {
 const folders = [...foldersIn(allPictures(state)).filter(dir => dir !== cacheDir(state)), ...foldersIn(cacheDir(state))].flatMap(dir => {
  try {
   const bytes = fs.readdirSync(dir).reduce((sum, name) => sum + fs.statSync(path.join(dir, name)).size, 0)
   return [{dir, bytes, at: fs.statSync(dir).mtimeMs}]
  } catch {
   // A folder that cannot be read now is left for a later round.
   return []
  }
 })
 let total = folders.reduce((sum, {bytes}) => sum + bytes, 0)
 for (const {dir, bytes, at} of folders.sort((a, b) => a.at - b.at)) {
  if (now - at <= KEEP_MS && total <= MAX_TOTAL) break
  remove(dir)
  total -= bytes
 }
}
/** Call once when Nexus starts. The sets of an earlier session are not known any more. */
export function openPictures(state: string) {
 remove(cacheDir(state))
 prunePictures(state, Date.now())
}

type Shot = Picture & {data?: Buffer}
// The complete sets of this session by version and settings, the newest last.
const sets = new Map<string, {dir: string; pictures: Picture[]}>()
const load = ({dir, pictures}: {dir: string; pictures: Picture[]}): Shot[] =>
 pictures.map(picture => ({...picture, ...(picture.file && {data: fs.readFileSync(path.join(dir, picture.file))})}))
// Edge is heavy, so only one set is taken at a time on this PC.
const nextSet = startGate(4 * 60_000)

type Comparison = {
 state: string
 /** The runs that get the pictures. A batch shows the same ones on each of its tasks. */
 runs: string[]
 before: string
 after: string
 /** A checkout of the version after the change that is ready to be photographed, or an empty text. */
 dir: string
 settings: PictureSettings
 signal: AbortSignal
 /** Opens a version in a checkout of its own, with its finished pages, and removes it afterwards. */
 checkout: (commit: string, use: (dir: string) => Promise<Picture[]>) => Promise<Picture[]>
 take?: typeof takePictures
 /** Hears why pictures are missing, for the activity log on this PC. */
 failed?: (error: unknown) => void
}
/** Photographs both versions, keeps the pictures for every run and compares them byte for byte. Only a stop is thrown. */
export async function comparePictures(job: Comparison): Promise<PicturePair[]> {
 const {state, runs, before, after, dir, settings, signal, checkout, take = takePictures, failed} = job
 const {on: _on, ...look} = settings
 const views = settings.pages.flatMap(page => settings.widths.flatMap(width => settings.schemes.map(scheme => ({page, width, scheme}))))
 const none = (error: string) => views.map(view => ({...view, error}))

 async function setOf(commit: string, ready: string): Promise<Shot[]> {
  const key = JSON.stringify([state, commit, look])
  const known = sets.get(key)
  try {
   if (known) return load(known)
  } catch {
   // Its files are gone, so the pictures are taken again.
  }
  const out = path.join(cacheDir(state), randomUUID())
  let kept = false
  try {
   const photograph = async (cwd: string) => {
    const done = await nextSet(signal)
    try {
     return await take({dir: cwd, settings, out, prefix: 'after', signal})
    } finally {
     done()
    }
   }
   const set = {dir: out, pictures: await (ready ? photograph(ready) : checkout(commit, photograph))}
   const shots = load(set)
   // A picture that is missing now may work the next time.
   kept = shots.every(({data}) => data)
   if (kept) {
    sets.delete(key)
    sets.set(key, set)
   }
   return shots
  } catch (error) {
   signal.throwIfAborted()
   failed?.(error)
   return none(error instanceof NoPictures ? error.message : 'This version could not be prepared for pictures.')
  } finally {
   if (!kept) remove(out)
  }
 }

 // The version after the change comes first. Changes that are tested side by side build on each other, so each then finds the
 // pictures of the one before it.
 const second = await setOf(after, dir)
 const first = await setOf(before, '')
 for (const [oldest, {dir: old}] of sets) {
  if (sets.size <= MAX_SETS) break
  sets.delete(oldest)
  remove(old)
 }
 try {
  const folders = runs.map(run => pictureDir(state, run))
  for (const folder of folders) {
   remove(folder)
   fs.mkdirSync(folder, {recursive: true})
  }
  const save = (name: string, data: Buffer | undefined) => {
   if (data) for (const folder of folders) fs.writeFileSync(path.join(folder, name), data)
   return data && name
  }
  const pairs = views.map((view, index): PicturePair => {
   const [was, is] = [first[index], second[index]]
   const file = {before: save('before-' + index + '.jpg', was.data), after: save('after-' + index + '.jpg', is.data)}
   const errors = was.error === is.error ? [is.error] : [was.error && 'Before: ' + was.error, is.error && 'After: ' + is.error]
   const error = errors.filter(Boolean).join(' ')
   return {
    ...view,
    ...(file.before && {before: file.before}),
    ...(file.after && {after: file.after}),
    changed: was.data && is.data ? !was.data.equals(is.data) : was.data !== is.data,
    ...((was.moving || is.moving) && {moving: true}),
    ...(error && {error})
   }
  })
  prunePictures(state, Date.now())
  return pairs
 } catch (error) {
  failed?.(error)
  return none('The pictures could not be saved on this PC.').map(view => ({...view, changed: false}))
 }
}
