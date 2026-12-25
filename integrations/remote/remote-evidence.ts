// What the owner's website may read of one run, once the owner switched reviews on in This PC mode: the facts of its
// result and the text of its change. Folders, prompts and raw output stay on the PC.

import {redactSummary, redactText} from '../../engine/coordinator/failure-class.ts'
import {changedFiles, plainName} from '../../engine/git/names.ts'
import {namesPrivate} from '../../engine/workspace/project-files.ts'
import {writeOut} from './remote-control.ts'

export const PATCH_LIMIT = 400_000
// The website closes the connection to this PC at an answer of 2,000,000 characters, and a character can take six in it.
const ENCODED_LIMIT = 1_300_000
const NAME_LIMIT = 300
const MAX_NAMES = 200
const MAX_HIDDEN = 50
// The line git2.ts adds when it cuts a patch. Text inside a file cannot imitate it, because Git puts a sign or a space before it.
const SHORTENED = '\n[Diff truncated. Inspect the remaining files in Git.]\n'

const nameOf = (value: string) => writeOut(value).slice(0, NAME_LIMIT)

// The part of a section before its first change. Every line of it names the file in some form.
function headOf(section: string): string {
 const end = section.indexOf('\n@@ ')
 return end < 0 ? section : section.slice(0, end)
}
// Git may quote a name, and a setting can change what stands before it, so each part of each line is tested on its own.
const isPrivate = (head: string) => namesPrivate(head.replace(/"(?:[^"\\\n]|\\.)*"/g, plainName))

function pathOf(head: string): string {
 const lines = head.split('\n').map(line => line.replace(/\t$/, ''))
 const after = (label: string) => {
  const line = lines.find(text => text.startsWith(label))
  return line === undefined ? '' : plainName(line.slice(label.length))
 }
 const moved = after('rename to ') || after('copy to ')
 if (moved) return moved
 const sides = [after('+++ '), after('--- ')].filter(side => side && side !== '/dev/null')
 const names = lines[0].slice('diff --git '.length)
 // Without these lines both names in the header are the same.
 const second = /"(?:[^"\\]|\\.)*"$/.exec(names)?.[0] ?? names.slice((names.length + 1) / 2)
 return (sides[0] ?? plainName(second)).replace(/^[a-z]\//, '')
}

// All that Git prints about a file whose text did not change, or that is empty. The two numbers are those of an empty file.
const EMPTY = '(?:e69de29|473a0f4)[0-9a-f]*'
const TEXTLESS = new RegExp(
 '^(?:diff --git .*|(?:old|new|new file|deleted file) mode \\d+|(?:dis)?similarity index \\d+%|(?:rename|copy) (?:from|to) .*|index (?:0+\\.\\.' +
  EMPTY +
  '|' +
  EMPTY +
  '\\.\\.0+))$'
)
// Another repository is named only by its version, and a large file of Git LFS only by its number.
const REPOSITORY = /^(?:index \S+|(?:old|new|new file|deleted file) mode) 160000$/m
const LARGE_FILE = /^[+-]oid sha256:[0-9a-f]{64}\r?$/m
/** Whether a section shows what is in the file. One zero byte is enough for Git to say only that the file differs. */
function isReadable(section: string, head: string): boolean {
 if (REPOSITORY.test(head) || LARGE_FILE.test(section)) return false
 return (
  section !== head ||
  head
   .trimEnd()
   .split('\n')
   .every(line => TEXTLESS.test(line))
 )
}

/**
 * The text of a change without its private files. It is complete only if nothing was cut and nothing hidden, and if no
 * file is unreadable: the text then says that the file changed, but not what is in it.
 */
export function remotePatch(patch: string): {patch: string; truncated: boolean; hidden: string[]; unreadable: string[]} {
 let truncated = patch.endsWith(SHORTENED)
 const text = truncated ? patch.slice(0, -SHORTENED.length) : patch
 const kept: string[] = []
 const hidden: string[] = []
 const unreadable: string[] = []
 let size = 0,
  encoded = 0
 // Only a line feed ends a line in Git. Other line breaks belong to the content, so they cannot start a section.
 for (const section of text.split(/(?<=\n)(?=diff --git )/)) {
  if (!section) continue
  if (!section.startsWith('diff --git ')) {
   // Text that belongs to no file cannot be judged by a name.
   truncated = true
   continue
  }
  const head = headOf(section)
  if (isPrivate(head)) {
   if (hidden.length < MAX_HIDDEN) hidden.push(nameOf(pathOf(head)))
   continue
  }
  if (!isReadable(section, head) && unreadable.length < MAX_HIDDEN) unreadable.push(nameOf(pathOf(head)))
  size += section.length
  encoded += JSON.stringify(section).length
  if (size > PATCH_LIMIT || encoded > ENCODED_LIMIT) truncated = true
  else kept.push(section)
 }
 return {patch: kept.join(''), truncated, hidden, unreadable}
}

export type RemoteCheck = {name: string; ok: boolean; seconds: number; at: number}
export type RemotePicture = {
 page: string
 width: number
 scheme: 'light' | 'dark'
 before?: string
 after?: string
 changed: boolean
 moving?: true
 error?: string
}
export type RemoteRun = {
 id: string
 task: string
 status: string
 mode: string
 role: string
 model: string
 checkStatus: string
 reviewStatus: string
 browserStatus: string
 candidate: string
 files: string[]
 conflicts: string[]
 warning: string
 result: string
 checkTail: string
 selfChecks: RemoteCheck[]
 pictures: RemotePicture[]
 /** How many changes the pictures show, when they were tested together. */
 together?: number
}
// A saved run, read field by field. An older run lacks some of these, and a damaged one still gets an answer.
type Fact = 'task' | 'status' | 'mode' | 'role' | 'model' | 'checkStatus' | 'reviewStatus' | 'browserStatus' | 'candidate'
type Detail = 'files' | 'conflicts' | 'warning' | 'result' | 'checkOutput' | 'selfChecks' | 'pictures'
export type RunRecord = {id: string} & {[K in Fact | Detail]?: unknown}

const TEXT_LIMIT = 4000
const MAX_CHECKS = 50
const MAX_PICTURES = 64
const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)
const isCount = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
const fact = (value: unknown) => (typeof value === 'string' && /^[\w. :/[\]-]{1,80}$/.test(value) ? value : '')
export const commitId = (value: unknown): string => (typeof value === 'string' && /^[a-f0-9]{40,64}$/.test(value) ? value : '')
/** The id of a stored picture. Nothing else may ever name a file to send. */
export const isPictureId = (value: unknown): value is string => typeof value === 'string' && /^(?:before|after)-\d{1,2}\.jpg$/.test(value)

// Colors of a terminal, then every other character that is no text.
const COLOR = /\p{Cc}\[[\d;?]*[A-Za-z]/gu
const CONTROL = /[^\P{Cc}\n\t]/gu
// The beginning of a text, or the end of one, without secrets and paths. A cut is marked.
function excerpt(value: unknown, end = false): string {
 if (typeof value !== 'string') return ''
 // More than is shown gets cleaned, and never from the middle of a word, so that a key at the cut is still recognized as one.
 const part = end ? value.slice(-5 * TEXT_LIMIT) : value.slice(0, 5 * TEXT_LIMIT)
 const cut = part.length < value.length
 const gap = end && cut ? part.search(/\s/) : 0
 const whole = gap < 0 ? '' : part.slice(gap)
 const text = redactText(whole.replaceAll('\r\n', '\n').replace(COLOR, '').replace(CONTROL, '')).trim()
 if (!cut && text.length <= TEXT_LIMIT) return text
 return end ? '…' + text.slice(1 - TEXT_LIMIT) : text.slice(0, TEXT_LIMIT - 1) + '…'
}

function readCheck(value: unknown): RemoteCheck | null {
 if (!isRecord(value)) return null
 const {name, ok, seconds, at} = value
 return typeof name === 'string' && typeof ok === 'boolean' && isCount(seconds) && isCount(at) ? {name: writeOut(name).slice(0, 80), ok, seconds, at} : null
}
function readPair(value: unknown): RemotePicture | null {
 if (!isRecord(value)) return null
 const {page, width, scheme, before, after, changed, moving, error} = value
 if (typeof page !== 'string' || !isCount(width) || (scheme !== 'light' && scheme !== 'dark') || typeof changed !== 'boolean') return null
 return {
  page: nameOf(page),
  width,
  scheme,
  ...(isPictureId(before) ? {before} : {}),
  ...(isPictureId(after) ? {after} : {}),
  changed,
  ...(moving === true ? {moving} : {}),
  ...(typeof error === 'string' ? {error: redactSummary(error)} : {})
 }
}
const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : [])
const names = (values: unknown[]) =>
 values
  .filter(value => typeof value === 'string')
  .slice(0, MAX_NAMES)
  .map(nameOf)

/** The facts of a run for the website. A field that is missing or damaged is empty. */
export function remoteRun(r: RunRecord): RemoteRun {
 return {
  id: r.id,
  task: fact(r.task),
  status: fact(r.status),
  mode: fact(r.mode),
  role: fact(r.role),
  model: fact(r.model),
  checkStatus: fact(r.checkStatus),
  reviewStatus: fact(r.reviewStatus),
  browserStatus: fact(r.browserStatus),
  candidate: commitId(r.candidate),
  files: names(typeof r.files === 'string' ? changedFiles(r.files) : []),
  conflicts: names(list(r.conflicts).map(value => (typeof value === 'string' ? plainName(value) : value))),
  warning: excerpt(r.warning),
  result: excerpt(r.result),
  checkTail: excerpt(r.checkOutput, true),
  selfChecks: list(r.selfChecks)
   .map(readCheck)
   .filter(check => check !== null)
   .slice(-MAX_CHECKS),
  pictures: list(r.pictures)
   .map(readPair)
   .filter(pair => pair !== null)
   .slice(0, MAX_PICTURES)
 }
}
