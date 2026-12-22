import assert from 'node:assert/strict'
import test from 'node:test'
import {prefKey, readPref, writePref, type PrefStorage} from '../src/shared/ui-prefs.ts'

function memory(seed: Record<string, string> = {}) {
 const data = new Map(Object.entries(seed))
 const store: PrefStorage = {
  getItem: key => (data.has(key) ? data.get(key)! : null),
  setItem: (key, value) => {
   data.set(key, String(value))
  },
  removeItem: key => {
   data.delete(key)
  }
 }
 return {data, store}
}
function denied(): PrefStorage {
 const fail = () => {
  throw new DOMException('The operation is insecure.', 'SecurityError')
 }
 return {getItem: fail, setItem: fail, removeItem: fail}
}
const isDensity = (value: unknown) => value === 'compact' || value === 'comfortable' || value === 'spacious'

test('keys are namespaced under orbit.* and invalid keys are rejected', () => {
 assert.equal(prefKey('density'), 'orbit.density')
 assert.equal(prefKey('orbit.appearance.v1'), 'orbit.appearance.v1')
 assert.equal(prefKey('  panel.width '), 'orbit.panel.width')
 assert.equal(prefKey(''), '')
 assert.equal(prefKey('orbit.'), '')
 assert.equal(prefKey(undefined as unknown as string), '')
 const {data, store} = memory()
 assert.equal(writePref('', 1, store), false)
 assert.equal(data.size, 0)
 assert.equal(readPref('', 'fallback', undefined, store), 'fallback')
})

test('values round-trip as JSON under the namespaced key', () => {
 const {data, store} = memory()
 assert.equal(writePref('density', 'compact', store), true)
 assert.equal(data.get('orbit.density'), '"compact"')
 assert.equal(readPref('density', 'comfortable', isDensity, store), 'compact')
 assert.equal(writePref('layout', {open: true, width: 320}, store), true)
 assert.deepEqual(readPref('layout', {open: false, width: 0}, undefined, store), {open: true, width: 320})
 assert.equal(writePref('count', 0, store), true)
 assert.equal(readPref('count', 5, undefined, store), 0)
 assert.equal(writePref('flag', false, store), true)
 assert.equal(readPref('flag', true, undefined, store), false)
})

test('missing entries return the default', () => {
 const {store} = memory()
 assert.equal(readPref('density', 'comfortable', isDensity, store), 'comfortable')
 const fallback = {open: true}
 assert.equal(readPref('layout', fallback, undefined, store), fallback)
})

test('denied storage never throws and falls back', () => {
 assert.equal(readPref('density', 'comfortable', isDensity, denied()), 'comfortable')
 assert.equal(writePref('density', 'compact', denied()), false)
 assert.equal(writePref('density', undefined, denied()), false)
 const throwingGetter = () => {
  throw new DOMException('Access is denied for this document.', 'SecurityError')
 }
 assert.equal(readPref('density', 'spacious', isDensity, throwingGetter), 'spacious')
 assert.equal(writePref('density', 'compact', throwingGetter), false)
 for (const missing of [null, () => null, () => undefined, {} as PrefStorage]) {
  assert.equal(readPref('density', 'comfortable', isDensity, missing), 'comfortable')
  assert.equal(writePref('density', 'compact', missing), false)
 }
})

test('quota errors on write are reported as false', () => {
 const {data, store} = memory()
 store.setItem = () => {
  throw new DOMException('Quota exceeded', 'QuotaExceededError')
 }
 assert.equal(writePref('density', 'compact', store), false)
 assert.equal(data.size, 0)
})

test('corrupt JSON returns the default', () => {
 const {store} = memory({
  'orbit.density': '{not json',
  'orbit.empty': '',
  'orbit.partial': '"compact',
  'orbit.undefined': 'undefined'
 })
 assert.equal(readPref('density', 'comfortable', isDensity, store), 'comfortable')
 assert.equal(readPref('empty', 'comfortable', undefined, store), 'comfortable')
 assert.equal(readPref('partial', 'comfortable', undefined, store), 'comfortable')
 assert.equal(readPref('undefined', 'comfortable', undefined, store), 'comfortable')
})

test('validation rejects wrong values and validators that throw', () => {
 const {store} = memory({'orbit.density': '"huge"', 'orbit.width': '"wide"', 'orbit.layout': 'null'})
 assert.equal(readPref('density', 'comfortable', isDensity, store), 'comfortable')
 const isWidth = (value: unknown) => typeof value === 'number' && value >= 200 && value <= 600
 assert.equal(readPref('width', 320, isWidth, store), 320)
 store.setItem('orbit.width', '9000')
 assert.equal(readPref('width', 320, isWidth, store), 320)
 store.setItem('orbit.width', '480')
 assert.equal(readPref('width', 320, isWidth, store), 480)
 const explode = (value: unknown) => (value as {open: boolean}).open
 assert.deepEqual(readPref('layout', {open: true}, explode, store), {open: true})
})

test('values that cannot be stored are rejected without throwing', () => {
 const {data, store} = memory()
 const loop: Record<string, unknown> = {}
 loop.self = loop
 assert.equal(writePref('loop', loop, store), false)
 assert.equal(writePref('big', 10n, store), false)
 assert.equal(
  writePref('fn', () => 1, store),
  false
 )
 assert.equal(data.size, 0)
})

test('writing undefined removes the entry', () => {
 const {data, store} = memory({'orbit.density': '"compact"'})
 assert.equal(writePref('density', undefined, store), true)
 assert.equal(data.has('orbit.density'), false)
 assert.equal(readPref('density', 'comfortable', isDensity, store), 'comfortable')
})

test('the default source is globalThis.localStorage and a throwing getter is safe', t => {
 const original = Object.getOwnPropertyDescriptor(globalThis, 'localStorage')
 if (original && !original.configurable) {
  t.skip('localStorage is not configurable in this runtime')
  return
 }
 const {data, store} = memory()
 try {
  Object.defineProperty(globalThis, 'localStorage', {configurable: true, get: () => store})
  assert.equal(writePref('density', 'spacious'), true)
  assert.equal(data.get('orbit.density'), '"spacious"')
  assert.equal(readPref('density', 'comfortable', isDensity), 'spacious')
  Object.defineProperty(globalThis, 'localStorage', {
   configurable: true,
   get: () => {
    throw new DOMException('Denied', 'SecurityError')
   }
  })
  assert.equal(readPref('density', 'comfortable', isDensity), 'comfortable')
  assert.equal(writePref('density', 'compact'), false)
 } finally {
  if (original) Object.defineProperty(globalThis, 'localStorage', original)
  else delete (globalThis as {localStorage?: unknown}).localStorage
 }
})
