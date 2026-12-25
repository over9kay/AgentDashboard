// Answers to permission requests that the owner gives on the website. A no always counts. A yes counts when it is
// confirmed as the owner chose on This PC: with the fingerprint of a phone paired with this PC, or by the website
// sign-in alone.

import {createHash, randomBytes} from 'node:crypto'
import {challengeIn, issueChallenge, RP_ID, takeChallenge, verifyAssertion, verifyRegistration, type ChallengeStore} from './passkey.ts'
import {MAX_DEVICES, REFUSALS, remoteApproval, remoteControlOf, type Device, type RemoteControl, type Request} from './remote-control.ts'

const PAIRING = 'pair'

/** Challenges live only as long as Nexus runs. The phones are part of the settings in db, and the caller saves them. */
export function remoteAnswers(db: {remoteControl?: RemoteControl}) {
 const challenges: ChallengeStore = new Map()
 function settings() {
  const current = remoteControlOf(db)
  if (!current.approvals) throw Error('Permission answers from the website are switched off on this PC.')
  return current
 }
 // Request ids repeat, so a challenge is tied to everything the owner sees of the request as well.
 const bindingOf = (run: string, request: Request) => run + '|' + createHash('sha256').update(JSON.stringify(request)).digest('hex')

 return {
  pairStart() {
   settings()
   return {challenge: issueChallenge(challenges, PAIRING, Date.now()), rpId: RP_ID, userId: randomBytes(16).toString('base64url')}
  },
  /** Stores a new phone, still without any right. */
  pairFinish(registration: unknown): Device {
   const current = settings()
   const challenge = challengeIn(registration)
   const result = takeChallenge(challenges, challenge, PAIRING, Date.now()) && verifyRegistration(registration, challenge, Date.now())
   // Two phones with the same number could not be told apart on This PC.
   if (!result || !result.ok || current.devices.some(({id, code}) => id === result.device.id || code === result.device.code))
    throw Error(REFUSALS.pairingFailed)
   if (current.devices.length >= MAX_DEVICES) throw Error(REFUSALS.tooManyDevices)
   db.remoteControl = {...current, devices: [...current.devices, result.device]}
   return result.device
  },
  permitStart(run: string, request: Request) {
   const devices = settings()
    .devices.filter(device => device.allowed)
    .map(device => device.id)
   if (!remoteApproval(request).complete) throw Error(REFUSALS.answerAtPc)
   if (!devices.length) throw Error(REFUSALS.notPaired)
   return {challenge: issueChallenge(challenges, bindingOf(run, request), Date.now()), devices}
  },
  /** Who gave this answer, for the history. Throws for a yes that is not confirmed. */
  answeredBy(run: string, request: Request, allow: boolean, assertion: unknown): string {
   const current = settings()
   if (!allow) return 'the website'
   if (!remoteApproval(request).complete) throw Error(REFUSALS.answerAtPc)
   if (current.confirm === 'signin') return 'the website, sign-in only'
   const challenge = challengeIn(assertion)
   if (!takeChallenge(challenges, challenge, bindingOf(run, request), Date.now())) throw Error(REFUSALS.notConfirmed)
   for (const device of current.devices) {
    const result = device.allowed && verifyAssertion(assertion, device, challenge)
    if (!result || !result.ok) continue
    device.signCount = result.signCount
    db.remoteControl = current
    return device.label
   }
   throw Error(REFUSALS.notConfirmed)
  },
  /** The owner's decision about a phone, made on This PC. */
  decide(id: unknown, action: unknown): Device {
   const current = remoteControlOf(db)
   const device = current.devices.find(known => known.id === id)
   if (!device || (action !== 'allow' && action !== 'remove')) throw Error('Unknown phone or action')
   if (action === 'allow') device.allowed = true
   else current.devices = current.devices.filter(known => known !== device)
   db.remoteControl = current
   return device
  }
 }
}
