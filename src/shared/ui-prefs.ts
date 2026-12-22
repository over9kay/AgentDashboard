// Storage-safe UI preference helpers. Every key lives under the existing
// orbit.* convention, values are JSON, and no call ever throws: blocked
// storage, quota errors, corrupt entries and failed validation all fall back.

export type PrefStorage = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>
/** A storage object, or a getter for one. Getters cover browsers that throw on `window.localStorage` access. */
export type PrefSource = PrefStorage | (() => PrefStorage | null | undefined) | null | undefined

export const prefNamespace = 'orbit.'

/** `density` becomes `orbit.density`; keys already under `orbit.` are kept. Invalid keys yield ''. */
export function prefKey(key: string) {
 if (typeof key !== 'string') return ''
 const trimmed = key.trim()
 if (!trimmed || trimmed === prefNamespace) return ''
 return trimmed.startsWith(prefNamespace) ? trimmed : prefNamespace + trimmed
}

function resolve(source: PrefSource): PrefStorage | null {
 try {
  const store = source === undefined ? globalThis.localStorage : typeof source === 'function' ? source() : source
  return store && typeof store.getItem === 'function' && typeof store.setItem === 'function' && typeof store.removeItem === 'function' ? store : null
 } catch {
  return null
 }
}

/**
 * Read a JSON preference. Returns `fallback` when storage is unavailable or
 * denied, the entry is missing or corrupt, or `validate` rejects (or throws).
 */
export function readPref<T>(key: string, fallback: T, validate?: (value: unknown) => boolean, source?: PrefSource): T {
 const name = prefKey(key)
 const store = name ? resolve(source) : null
 if (!store) return fallback
 let raw: string | null
 try {
  raw = store.getItem(name)
 } catch {
  return fallback
 }
 if (typeof raw !== 'string') return fallback
 let value: unknown
 try {
  value = JSON.parse(raw)
 } catch {
  return fallback
 }
 if (value === undefined) return fallback
 if (validate) {
  try {
   if (!validate(value)) return fallback
  } catch {
   return fallback
  }
 }
 return value as T
}

/**
 * Write a JSON preference. `undefined` removes the entry. Returns false,
 * without throwing, when storage is denied, full, or the value cannot be serialized.
 */
export function writePref(key: string, value: unknown, source?: PrefSource): boolean {
 const name = prefKey(key)
 const store = name ? resolve(source) : null
 if (!store) return false
 try {
  if (value === undefined) {
   store.removeItem(name)
   return true
  }
  const text = JSON.stringify(value)
  if (typeof text !== 'string') return false
  store.setItem(name, text)
  return true
 } catch {
  return false
 }
}
