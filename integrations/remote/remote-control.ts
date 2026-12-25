// What the owner's website may do with this PC beyond watching and queueing work. Everything is off until the owner
// switches it on in This PC mode, and Remote can never change it. A missing or damaged record means off.

import {redactSecrets} from '../../engine/coordinator/failure-class.ts'
import {namesPrivate} from '../../engine/workspace/project-files.ts'

// A browser that paired itself with this PC. It counts only once the owner has allowed it on the PC.
// code is the number both screens show, publicKey the SPKI key that checks its answers.
export type Device = {id: string; label: string; publicKey: string; added: number; allowed: boolean; signCount: number; code: string}
// confirm says what a yes to a permission request needs: a signed answer from a paired device, or the website sign-in alone.
export type RemoteControl = {review: boolean; approvals: boolean; confirm: 'passkey' | 'signin'; waitMinutes: number; devices: Device[]}

export const MAX_DEVICES = 8
export const MIN_WAIT = 5
export const MAX_WAIT = 120
export const remoteDefaults: RemoteControl = {review: false, approvals: false, confirm: 'passkey', waitMinutes: 30, devices: []}

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)
const isConfirm = (value: unknown): value is RemoteControl['confirm'] => value === 'passkey' || value === 'signin'
const isWait = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value >= MIN_WAIT && value <= MAX_WAIT
const isCount = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
const isText = (value: unknown, pattern: RegExp): value is string => typeof value === 'string' && pattern.test(value)

/** A device as it may be stored, or null. */
export function readDevice(value: unknown): Device | null {
 if (!isRecord(value)) return null
 const {id, label, publicKey, added, allowed, signCount, code} = value
 if (!isText(id, /^[\w-]{1,1024}$/) || !isText(label, /^.{0,60}$/) || !isText(publicKey, /^[\w-]{1,2048}$/) || !isText(code, /^\d{6}$/)) return null
 if (!isCount(added) || !isCount(signCount) || typeof allowed !== 'boolean') return null
 return {id, label, publicKey, added, allowed, signCount, code}
}

/** The stored settings. A record with any damaged part switches everything off instead of guessing what the owner meant. */
export function remoteControlOf(db: {remoteControl?: unknown}): RemoteControl {
 const off = (): RemoteControl => ({...remoteDefaults, devices: []})
 const saved = db.remoteControl
 if (!isRecord(saved)) return off()
 // Values saved before the choice existed need the stronger confirmation.
 const {review, approvals, confirm = 'passkey', waitMinutes, devices} = saved
 if (typeof review !== 'boolean' || typeof approvals !== 'boolean' || !isConfirm(confirm) || !isWait(waitMinutes)) return off()
 if (!Array.isArray(devices) || devices.length > MAX_DEVICES) return off()
 const known = devices.map(readDevice).filter(device => device !== null)
 if (known.length !== devices.length || new Set(known.map(device => device.id)).size !== known.length) return off()
 return {review, approvals, confirm, waitMinutes, devices: known}
}

const FIELDS = new Set(['op', 'board', 'review', 'approvals', 'confirm', 'waitMinutes'])
/** Reads the owner's request. Paired devices stay as they are: only pairing and the device list change them. */
export function parseRemoteControl(input: unknown, current: RemoteControl): {ok: true; value: RemoteControl} | {ok: false; reason: string} {
 if (!isRecord(input)) return {ok: false, reason: 'Invalid remote control settings.'}
 const unknown = Object.keys(input).find(key => !FIELDS.has(key))
 if (unknown) return {ok: false, reason: 'Remote control has no setting named ' + unknown.slice(0, 40) + '.'}
 const {review, approvals, confirm, waitMinutes} = input
 if (typeof review !== 'boolean' || typeof approvals !== 'boolean') return {ok: false, reason: 'Switch each part of remote control on or off.'}
 if (!isConfirm(confirm)) return {ok: false, reason: 'Choose how to confirm a yes from the website.'}
 if (!isWait(waitMinutes)) return {ok: false, reason: 'Choose a waiting time from ' + MIN_WAIT + ' to ' + MAX_WAIT + ' minutes.'}
 return {ok: true, value: {review, approvals, confirm, waitMinutes, devices: current.devices}}
}

// Refusals with a next step for the owner. The website receives only the code, and has its own text for each.
export const REFUSALS = {
 candidateChanged: 'Candidate changed. Review it again.',
 approveAtPc: 'Approve this change at the PC.',
 requestExpired: 'Request has expired',
 answerAtPc: 'Answer this request at the PC.',
 notPaired: 'Pair this phone and allow it at the PC first.',
 notConfirmed: 'The answer was not confirmed by an allowed phone.',
 pairingFailed: 'The phone could not be paired.',
 tooManyDevices: 'This PC already knows ' + MAX_DEVICES + ' phones. Remove one first.'
}
export function refusalCode(error: unknown): string | undefined {
 return Object.entries(REFUSALS).find(([, text]) => error instanceof Error && error.message === text)?.[0]
}

// Long enough for a command, its folder and its reason together. They travel with every refresh of the website.
export const APPROVAL_LIMIT = 8000
const MAX_APPROVALS = 4
// What a worker asks for: a command, or with patch the list of its file changes, whose names are in files. The reason is
// the worker's own text and proves nothing. text is all of it in one piece and only for a page of This PC that was open
// before these parts existed. Without it, such a page would ask for a yes to an empty card.
export type Request = {id: string; expiresAt?: number; patch: boolean; reason: string; folder: string; action: string; files?: string[]; text?: string}
// complete is false when something in the request was hidden or cut. It can then be denied from the website, never allowed.
export type RemoteApproval = {id: string; expiresAt: number; patch: boolean; reason: string; folder: string; action: string; complete: boolean}

// Control characters, invisible characters, unusual spaces and those that reverse the direction of the text. Written
// out, a command cannot look different on the phone from what runs on the PC.
const UNSEEN = /[\p{C}\p{Z}\p{Default_Ignorable_Code_Point}\u2800]/gu
export function writeOut(text: string): string {
 return text.replace(UNSEEN, char => {
  if (char === ' ' || char === '\n' || char === '\t') return char
  const code = (char.codePointAt(0) ?? 0).toString(16).padStart(4, '0')
  return code.length > 4 ? '\\u{' + code + '}' : '\\u' + code
 })
}

const lines = (text: string) => text.replaceAll('\r\n', '\n')
// In one line a reason cannot look like a folder and a command of its own.
const oneLine = (text: string) => text.replace(/\s+/g, ' ').trim()
/** A permission request as This PC shows it, with nothing left out. */
export function localRequest({reason, folder, action}: Request): {action: string; folder: string; reason: string} {
 return {action: writeOut(lines(action)), folder: writeOut(folder), reason: writeOut(oneLine(reason))}
}
/** A permission request as the website shows it. */
export function remoteApproval({id, expiresAt, patch, reason, folder, action, files = []}: Request): RemoteApproval {
 const hidden = files.some(namesPrivate)
 let left = APPROVAL_LIMIT
 let complete = !hidden
 function part(text: string, tidy: (text: string) => string = lines): string {
  // Only the beginning can be shown, so no more of it is searched. It ends at a space, because nobody would recognise
  // the first letters of a key as one.
  const start = text.slice(0, 2 * APPROVAL_LIMIT)
  const read = start === text ? text : start.slice(0, Math.max(start.lastIndexOf(' '), start.lastIndexOf('\n')) + 1)
  const plain = tidy(read)
  const safe = redactSecrets(plain)
  const shown = writeOut(safe)
  const kept = shown.slice(0, left)
  left -= kept.length
  if (read !== text || safe !== plain || kept !== shown) complete = false
  return kept
 }
 // The command comes first, so nothing else can take its room.
 const shown = {
  action: part(hidden ? ['This patch changes a private file. Its content stays on the PC.', ...files].join('\n') : action),
  folder: part(folder),
  reason: part(hidden ? '' : reason, oneLine)
 }
 return {id, expiresAt: expiresAt ?? 0, patch, ...shown, complete}
}
// The website names a request by its id, so an id outside its pattern could never be answered from there.
const isFiles = (value: unknown) => value === undefined || (Array.isArray(value) && value.every(file => typeof file === 'string'))
const isRequest = (value: unknown): value is Request =>
 isRecord(value) &&
 isText(value.id, /^[\w-]{1,80}$/) &&
 typeof value.patch === 'boolean' &&
 [value.reason, value.folder, value.action].every(text => typeof text === 'string') &&
 isFiles(value.files)
/** The open requests of one run that the website can name and show. */
export function remoteApprovals(list: unknown): RemoteApproval[] {
 return Array.isArray(list) ? list.filter(isRequest).slice(0, MAX_APPROVALS).map(remoteApproval) : []
}
