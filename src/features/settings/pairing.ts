// Pairs this browser with the PC and confirms a yes with the key it made. The permission requests and Settings share it.

import {useEffect, useState, useSyncExternalStore} from 'react'
import {useOrbit} from '../../app/client'
import {decode, type DeviceKey, deviceLabel, deviceState, encode, keyProblem, type PairStart, pairingCode, parseKey} from './device-key.ts'

const STORE = 'orbit.device'
const TIMEOUT = 120_000
// Some browsers refuse storage. The device then stays paired until the page closes.
let own: DeviceKey | null | undefined
// Made a moment ago. The next list from the PC names it.
let recent = ''
const watchers = new Set<() => void>()
function watch(update: () => void) {
 watchers.add(update)
 return () => {
  watchers.delete(update)
 }
}
function read(): DeviceKey | null {
 if (own === undefined) {
  try {
   own = parseKey(localStorage.getItem(STORE))
  } catch {
   own = null
  }
 }
 return own
}
function keep(key: DeviceKey) {
 own = key
 recent = key.id
 try {
  localStorage.setItem(STORE, JSON.stringify(key))
 } catch {
  // It counts for as long as this page is open.
 }
 for (const update of watchers) update()
}

// Chrome on Android tells the model of the phone when asked. Other browsers know nothing of it.
async function model(): Promise<unknown> {
 const data: unknown = 'userAgentData' in navigator ? navigator.userAgentData : undefined
 if (typeof data !== 'object' || data === null || !('getHighEntropyValues' in data) || typeof data.getHighEntropyValues !== 'function') return ''
 try {
  const details: unknown = await data.getHighEntropyValues(['model'])
  return typeof details === 'object' && details !== null && 'model' in details ? details.model : ''
 } catch {
  return ''
 }
}

// Only the key of this device can answer. Without the transport the browser would also offer to ask another phone.
const known = (ids: string[]): PublicKeyCredentialDescriptor[] => ids.map(id => ({type: 'public-key', id: decode(id), transports: ['internal']}))

async function create({challenge, rpId, userId}: PairStart, taken: string[]) {
 const label = deviceLabel(await model(), navigator.userAgent)
 const made = await navigator.credentials.create({
  publicKey: {
   challenge: decode(challenge),
   rp: {id: rpId, name: 'Nexus'},
   user: {id: decode(userId), name: 'Nexus permissions', displayName: 'Nexus permissions'},
   pubKeyCredParams: [{type: 'public-key', alg: -7}],
   authenticatorSelection: {authenticatorAttachment: 'platform', residentKey: 'discouraged', userVerification: 'required'},
   attestation: 'none',
   excludeCredentials: known(taken),
   timeout: TIMEOUT
  }
 })
 if (!(made instanceof PublicKeyCredential) || !(made.response instanceof AuthenticatorAttestationResponse)) throw Error('No key was made')
 const {response} = made
 const publicKey = response.getPublicKey()
 if (!publicKey) throw Error('The key cannot be read')
 return {
  code: await pairingCode(new Uint8Array(publicKey)),
  registration: {
   id: made.id,
   publicKey: encode(publicKey),
   alg: response.getPublicKeyAlgorithm(),
   clientDataJSON: encode(response.clientDataJSON),
   label
  }
 }
}

async function sign({challenge, devices}: {challenge: string; devices: string[]}) {
 const made = await navigator.credentials.get({
  publicKey: {challenge: decode(challenge), allowCredentials: known(devices), userVerification: 'required', timeout: TIMEOUT}
 })
 if (!(made instanceof PublicKeyCredential) || !(made.response instanceof AuthenticatorAssertionResponse)) throw Error('No answer was signed')
 const {authenticatorData, clientDataJSON, signature} = made.response
 return {id: made.id, authenticatorData: encode(authenticatorData), clientDataJSON: encode(clientDataJSON), signature: encode(signature)}
}

/** The request an answer means. Its end belongs to it, because every worker process counts its requests from the start. */
export type Shown = {id: string; key: string; expiresAt: number}

export function useDevice() {
 const {db, send, notify} = useOrbit()
 const key = useSyncExternalStore(watch, read)
 const [busy, setBusy] = useState(false)
 const remote: {paired: string[]; waiting: string[]} | undefined = db.remoteControl
 const listed = !!key && !!remote && [...remote.paired, ...remote.waiting].includes(key.id)
 useEffect(() => {
  if (listed) recent = ''
 }, [listed])

 // Whatever goes wrong with the fingerprint is said once, here. A refusal of the PC was said by send.
 async function guarded(work: () => Promise<boolean>): Promise<boolean> {
  setBusy(true)
  try {
   return await work()
  } catch (error) {
   notify(keyProblem(error))
   return false
  } finally {
   setBusy(false)
  }
 }
 const pair = () =>
  guarded(async () => {
   const started: PairStart | null = await send('pairStart')
   if (!started) return false
   const {code, registration} = await create(started, remote ? [...remote.paired, ...remote.waiting] : [])
   const answer: {code: string} | null = await send('pairFinish', {registration})
   if (!answer) return false
   if (answer.code !== code) {
    notify('The numbers do not match. Do not allow this device on your PC.')
    return false
   }
   keep({id: registration.id, code})
   return true
  })
 /** Asks for the fingerprint, then sends the yes that it signed. */
 const allow = (request: Shown) =>
  guarded(async () => {
   const started: {challenge: string; devices: string[]} | null = await send('permitStart', request)
   if (!started) return false
   return !!(await send('permit', {...request, allow: true, assertion: await sign(started)}))
  })
 return {state: deviceState(key, remote, recent), code: key?.code ?? '', busy, pair, allow}
}
