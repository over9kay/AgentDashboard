// The key with which this browser confirms a yes to a permission request. The phone keeps the key itself behind its screen
// lock. Stored here are only its id and the number the owner compares on the PC.

export type DeviceKey = {id: string; code: string}
export type DeviceState = 'none' | 'waiting' | 'paired'
export type PairStart = {challenge: string; rpId: string; userId: string}
type Ids = {paired: string[]; waiting: string[]}

/** recent is the id of a key made a moment ago, which the PC's next list will name. */
export function deviceState(key: DeviceKey | null, remote: Ids | undefined, recent = ''): DeviceState {
 if (!key || !remote) return 'none'
 if (remote.paired.includes(key.id)) return 'paired'
 return remote.waiting.includes(key.id) || key.id === recent ? 'waiting' : 'none'
}

export function encode(data: ArrayBuffer | Uint8Array): string {
 const bytes = data instanceof Uint8Array ? data : new Uint8Array(data)
 return btoa(Array.from(bytes, byte => String.fromCharCode(byte)).join(''))
  .replaceAll('+', '-')
  .replaceAll('/', '_')
  .replaceAll('=', '')
}
export function decode(text: string): Uint8Array<ArrayBuffer> {
 return Uint8Array.from(atob(text.replaceAll('-', '+').replaceAll('_', '/')), char => char.charCodeAt(0))
}

/** The number both screens show. The PC makes it from the same public key, so a phone that slipped in between has another one. */
export async function pairingCode(publicKey: Uint8Array<ArrayBuffer>): Promise<string> {
 const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', publicKey))
 const number = hash.reduce((sum, byte) => (sum * 256n + BigInt(byte)) % 1_000_000n, 0n)
 return number.toString().padStart(6, '0')
}
export const spaced = (code: string) => code.slice(0, 3) + ' ' + code.slice(3)

export function parseKey(text: string | null): DeviceKey | null {
 try {
  const saved: unknown = JSON.parse(text ?? '')
  if (typeof saved !== 'object' || saved === null || !('id' in saved) || !('code' in saved)) return null
  const {id, code} = saved
  if (typeof id !== 'string' || typeof code !== 'string') return null
  return /^[\w-]{1,1024}$/.test(id) && /^\d{6}$/.test(code) ? {id, code} : null
 } catch {
  return null
 }
}

const KINDS: [RegExp, string][] = [
 [/Android/, 'Android phone'],
 [/iPhone/, 'iPhone'],
 [/iPad/, 'iPad'],
 [/Windows/, 'Windows PC'],
 [/Macintosh/, 'Mac']
]
/** The name under which the PC lists this device. Chrome tells the model when asked. */
export function deviceLabel(model: unknown, agent: string): string {
 const name = typeof model === 'string' ? model.replace(/\s+/g, ' ').trim() : ''
 return (name || KINDS.find(([kind]) => kind.test(agent))?.[1] || 'This device').slice(0, 60)
}

/** What went wrong with the fingerprint, in the owner's words. */
export function keyProblem(error: unknown): string {
 const name = error instanceof DOMException ? error.name : ''
 if (name === 'NotAllowedError') return 'The confirmation was cancelled or took too long. Nothing was sent to your PC.'
 if (name === 'InvalidStateError') return 'This phone already has a key for your PC. Remove it in Nexus on the PC, then pair the phone again.'
 return 'This browser cannot confirm with a fingerprint. Use Chrome on a phone that has a screen lock.'
}
