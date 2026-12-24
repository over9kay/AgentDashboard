import {createHash, generateKeyPairSync, randomBytes, sign} from 'node:crypto'
import {ORIGIN, RP_ID} from '../integrations/remote/passkey.ts'

const sha256 = (data: string | Buffer) => createHash('sha256').update(data).digest()
type Changes = {flags?: number; counter?: number; rpId?: string; client?: object}

// A phone with a fingerprint key, in software. It sends what a browser would send, and a test can change any part of it.
export function phone(label = 'Pixel') {
 const {publicKey, privateKey} = generateKeyPairSync('ec', {namedCurve: 'P-256'})
 const id = randomBytes(16).toString('base64url')
 const clientData = (type: string, challenge: string, fields: object = {}) =>
  Buffer.from(JSON.stringify({type, challenge, origin: ORIGIN, crossOrigin: false, ...fields}))
 return {
  id,
  register: (challenge: string, fields: object = {}, client: object = {}) => ({
   id,
   publicKey: publicKey.export({type: 'spki', format: 'der'}).toString('base64url'),
   alg: -7,
   clientDataJSON: clientData('webauthn.create', challenge, client).toString('base64url'),
   label,
   ...fields
  }),
  confirm(challenge: string, {flags = 0x05, counter = 1, rpId = RP_ID, client = {}}: Changes = {}) {
   const data = Buffer.alloc(37)
   sha256(rpId).copy(data)
   data[32] = flags
   data.writeUInt32BE(counter, 33)
   const clientDataJSON = clientData('webauthn.get', challenge, client)
   return {
    id,
    authenticatorData: data.toString('base64url'),
    clientDataJSON: clientDataJSON.toString('base64url'),
    signature: sign('sha256', Buffer.concat([data, sha256(clientDataJSON)]), privateKey).toString('base64url')
   }
  }
 }
}
