// The keyboard of a phone lies over the page. Lazy mode then uses only the part above it.
import {type CSSProperties, useEffect, useState} from 'react'

// Bars of the browser come and go too, but none is this tall.
const KEYBOARD = 140
/** The style that fits the screen above the keyboard, or nothing while there is none. */
export function useKeyboard(narrow: boolean): CSSProperties | undefined {
 const [free, setFree] = useState<{height: number; top: number} | null>(null)
 useEffect(() => {
  const view = window.visualViewport
  if (!narrow || !view) return setFree(null)
  const measure = () => {
   const {height, offsetTop: top, scale} = view
   // Someone who zooms in also sees less of the page.
   const open = scale < 1.05 && window.innerHeight - height > KEYBOARD
   setFree(old => (!open ? null : old?.height === height && old.top === top ? old : {height, top}))
  }
  measure()
  view.addEventListener('resize', measure)
  view.addEventListener('scroll', measure)
  return () => {
   view.removeEventListener('resize', measure)
   view.removeEventListener('scroll', measure)
  }
 }, [narrow])
 return free ? {height: free.height, translate: '0 ' + free.top + 'px'} : undefined
}
