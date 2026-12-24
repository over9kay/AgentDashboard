// Checks what a phone sends when the owner confirms with a fingerprint. All of it passed through the website, so nothing
// counts until it is verified here, against the key this PC stored when the phone was paired. The rules are those of
// Web Authentication (https://www.w3.org/TR/webauthn-3/), sections 5.8.1, 6.1 and 7.

import {createHash, createPublicKey, randomBytes, verify} from 'node:crypto'
import {readDevice, writeOut, type Device} from './remote-control.ts'

export const RP_ID = 'stats.liquidbrain.games'
export const ORIGIN = 'https://stats.liquidbrain.games'

// A challenge belongs to one purpose, works once and expires.
export type ChallengeStore = Map<string, {binding: string; until: number}>
const CHALLENGE_MS = 120_000
const MAX_CHALLENGES = 32

export function issueChallenge(store: ChallengeStore, binding: string, now: number): string {
 for (const [challenge, {until}] of store) if (until <= now || store.size >= MAX_CHALLENGES) store.delete(challenge)
 const challenge = randomBytes(32).toString('base64url')
 store.set(challenge, {binding, until: now + CHALLENGE_MS})
 return challenge
}
/** Ends the challenge, whatever the answer. True only for the purpose it was issued for, and in time. */
export function takeChallenge(store: ChallengeStore, challenge: string, binding: string, now: number): boolean {
 const issued = store.get(challenge)
 store.delete(challenge)
 return issued?.binding === binding && now < issued.until
}

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)
const sha256 = (data: string | Buffer) => createHash('sha256').update(data).digest()
const refuse = (reason: string) => ({ok: false as const, reason})
// Base64url as browsers send it. No field of a phone's answer is longer.
const bytes = (value: unknown) => Buffer.from(typeof value === 'string' && /^[\w-]{1,2048}$/.test(value) ? value : '', 'base64url')
function clientData(raw: Buffer): Record<string, unknown> {
 try {
  const data: unknown = JSON.parse(raw.toString('utf8'))
  if (isRecord(data)) return data
 } catch {}
 return {}
}
/** The challenge an answer was signed for, or nothing. */
export function challengeIn(input: unknown): string {
 const {challenge} = clientData(bytes(isRecord(input) ? input.clientDataJSON : ''))
 return typeof challenge === 'string' ? challenge : ''
}
// The browser states what was asked, by which site, and whether another site had embedded that page.
function answers(raw: Buffer, type: string, challenge: string) {
 const data = clientData(raw)
 return data.type === type && data.challenge === challenge && data.origin === ORIGIN && data.crossOrigin !== true
}
function isP256(key: Buffer) {
 try {
  const {asymmetricKeyType, asymmetricKeyDetails} = createPublicKey({key, format: 'der', type: 'spki'})
  return asymmetricKeyType === 'ec' && asymmetricKeyDetails?.namedCurve === 'prime256v1'
 } catch {
  return false
 }
}

/** Reads a new phone. It stays without effect until the owner allows it on This PC. */
export function verifyRegistration(input: unknown, challenge: string, now: number): {ok: true; device: Device} | {ok: false; reason: string} {
 if (!isRecord(input) || !answers(bytes(input.clientDataJSON), 'webauthn.create', challenge)) return refuse('The registration belongs to another request.')
 const key = bytes(input.publicKey)
 // -7 is ES256, the one kind of key the website asks for.
 if (input.alg !== -7 || !isP256(key)) return refuse('The key has another form.')
 const code = (BigInt('0x' + sha256(key).toString('hex')) % 1_000_000n).toString().padStart(6, '0')
 const name = typeof input.label === 'string' ? writeOut(input.label.replace(/\s+/g, ' ').trim()).slice(0, 60) : ''
 // The same reader checks the saved settings, so a phone can never store what would switch everything off.
 const device = readDevice({id: input.id, label: name || 'Paired device', publicKey: input.publicKey, added: now, allowed: false, signCount: 0, code})
 return device ? {ok: true, device} : refuse('The registration is unreadable.')
}

const PRESENT_AND_VERIFIED = 0x01 | 0x04
/** Whether this phone signed exactly this challenge, with a fingerprint or its screen lock. */
export function verifyAssertion(input: unknown, device: Device, challenge: string): {ok: true; signCount: number} | {ok: false; reason: string} {
 if (!isRecord(input) || input.id !== device.id) return refuse('The answer comes from another device.')
 const raw = bytes(input.clientDataJSON)
 if (!answers(raw, 'webauthn.get', challenge)) return refuse('The answer belongs to another request.')
 // The first 32 bytes name the site, then follow the flags and the counter of the key.
 const data = bytes(input.authenticatorData)
 if (data.length < 37 || !data.subarray(0, 32).equals(sha256(RP_ID))) return refuse('The answer was made for another site.')
 if ((data[32] & PRESENT_AND_VERIFIED) !== PRESENT_AND_VERIFIED) return refuse('The device did not check who answered.')
 const signCount = data.readUInt32BE(33)
 if (signCount < device.signCount) return refuse('The answer is older than the last one.')
 try {
  const key = {key: bytes(device.publicKey), format: 'der' as const, type: 'spki' as const}
  if (verify('sha256', Buffer.concat([data, sha256(raw)]), key, bytes(input.signature))) return {ok: true, signCount}
 } catch {}
 return refuse('The signature does not match.')
}
