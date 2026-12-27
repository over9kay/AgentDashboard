// Which open point the card shows. A card stays until it is answered or no longer true, so nothing changes under the finger.
import {useEffect, useState} from 'react'
import type {Need} from '../../shared/needs.ts'
import {readPref, writePref} from '../../shared/ui-prefs.ts'

/** The place of the point that stays or comes next. New points wait behind the one that is shown. */
export const placeOf = (needs: readonly Need[], shown: string): number =>
 Math.max(
  0,
  needs.findIndex(need => need.key === shown)
 )

const isKeys = (value: unknown) => Array.isArray(value) && value.every(key => typeof key === 'string')
/** Points the owner put aside on this device. One that ends and comes back is shown again. */
export function useAside(board: string, all: readonly Need[]): {needs: Need[]; putAside: (key: string) => void} {
 const pref = 'lazy.aside.' + board
 const [aside, setAside] = useState(() => readPref<string[]>(pref, [], isKeys))
 const kept = aside.filter(key => all.some(need => need.key === key))
 const gone = kept.length < aside.length
 useEffect(() => {
  if (!gone) return
  setAside(kept)
  writePref(pref, kept)
 })
 return {
  needs: all.filter(need => !kept.includes(need.key)),
  putAside(key) {
   const next = [...kept, key].slice(-100)
   setAside(next)
   writePref(pref, next)
  }
 }
}
