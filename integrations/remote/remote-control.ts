// What the owner's website may do with this PC beyond watching and queueing work. Everything is off until the owner
// switches it on in This PC mode, and Remote can never change it. A missing or damaged record means off.

import {redactSecrets} from '../../engine/coordinator/failure-class.ts'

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

function readDevice(value: unknown): Device | null {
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

// Why an approval from the website is refused. The bridge tells these two apart, because the owner's next step differs.
export const CANDIDATE_CHANGED = 'Candidate changed. Review it again.'
export const APPROVE_AT_PC = 'Approve this change at the PC.'

// Long enough for a command, its folder and its reason. The text travels with every refresh of the website.
export const APPROVAL_LIMIT = 8000
const MAX_APPROVALS = 4
// complete is false when something in the text was hidden or cut. Such a request can be denied from the website, never allowed.
export type RemoteApproval = {id: string; expiresAt: number; text: string; complete: boolean}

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

type Request = {id: string; expiresAt?: number; text: string}
/** A permission request as the website shows it. */
export function remoteApproval({id, expiresAt, text}: Request): RemoteApproval {
 const plain = text.replaceAll('\r\n', '\n')
 const safe = redactSecrets(plain)
 const shown = writeOut(safe)
 return {id, expiresAt: expiresAt ?? 0, text: shown.slice(0, APPROVAL_LIMIT), complete: safe === plain && shown.length <= APPROVAL_LIMIT}
}
// The website names a request by its id, so an id outside its pattern could never be answered from there.
const isRequest = (value: unknown): value is Request => isRecord(value) && isText(value.id, /^[\w-]{1,80}$/) && typeof value.text === 'string'
/** The open requests of one run that the website can name and show. */
export function remoteApprovals(list: unknown): RemoteApproval[] {
 return Array.isArray(list) ? list.filter(isRequest).slice(0, MAX_APPROVALS).map(remoteApproval) : []
}
