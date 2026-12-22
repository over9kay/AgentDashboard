import {useLayoutEffect, useSyncExternalStore} from 'react'
import {Check, Palette, RotateCcw, SlidersHorizontal} from 'lucide-react'
import {Heading} from '../../app/client'
import './appearance.css'

const themes = {orbit: 'Nexus', dusk: 'Dusk', contrast: 'Contrast'}
const accents = {Mint: '#6ae9c8', Sky: '#80ceff', Iris: '#c1acff', Rose: '#ffa9cd', Amber: '#ffd28b'}
const sizes = {compact: 'Compact', default: 'Default', roomy: 'Roomy'}
const fonts = {small: 'Small', default: 'Default', large: 'Large'}
const graphDensity = {sparse: 'Sparse', default: 'Default', dense: 'Dense'}
const animation = {system: 'System', reduced: 'Reduced'}
// Interface density drives the design-system spacing tokens through
// html[data-density]. Comfortable matches the original layout, so saved
// preferences from before this option load unchanged.
const densities = {compact: 'Compact', comfortable: 'Comfortable', spacious: 'Spacious'}
const choices = {theme: themes, accent: accents, scale: sizes, font: fonts, grid: graphDensity, motion: animation, density: densities}
type Options = {[K in keyof typeof choices]: keyof (typeof choices)[K]}
export type Density = Options['density']
const defaults: Options = {theme: 'orbit', accent: 'Mint', scale: 'default', font: 'default', grid: 'default', motion: 'system', density: 'comfortable'}
const optionKeys = Object.keys(choices) as (keyof Options)[]
const storageKey = 'orbit.appearance.v1'
const systemMotion = window.matchMedia('(prefers-reduced-motion: reduce)')

function read() {
 const prefs = {...defaults}
 let raw: string | null
 try {
  raw = localStorage.getItem(storageKey)
 } catch {
  return {prefs, local: false}
 }
 try {
  const saved = JSON.parse(raw || '{}')
  for (const key of optionKeys) {
   const value = saved?.[key]
   if (typeof value === 'string' && Object.hasOwn(choices[key], value)) Object.assign(prefs, {[key]: value})
  }
 } catch {
  /* A malformed entry can be replaced with a fresh selection. */
 }
 return {prefs, local: true}
}

// A single snapshot keeps the canvas, shell and settings in sync, even when
// the browser blocks storage. Other tabs receive the native storage event.
let current = read()
const subscribers = new Set<() => void>()
function publish(next: typeof current) {
 current = next
 subscribers.forEach(update => {
  update()
 })
}
function subscribe(update: () => void) {
 subscribers.add(update)
 return () => {
  subscribers.delete(update)
 }
}
function save(prefs: Options) {
 let local = true
 try {
  if (prefs === defaults) localStorage.removeItem(storageKey)
  else localStorage.setItem(storageKey, JSON.stringify(prefs))
 } catch {
  local = false
 }
 publish({prefs, local})
}
function subscribeMotion(update: () => void) {
 systemMotion.addEventListener('change', update)
 return () => systemMotion.removeEventListener('change', update)
}
export function useAppearanceSettings() {
 const {prefs, local} = useSyncExternalStore(subscribe, () => current)
 const reduced = useSyncExternalStore(subscribeMotion, () => systemMotion.matches)
 return {...prefs, local, reducedMotion: reduced || prefs.motion === 'reduced', gridGap: {sparse: 38, default: 24, dense: 14}[prefs.grid]}
}

export function useAppearance() {
 const settings = useAppearanceSettings()
 const {theme, accent, scale, font, grid, density, reducedMotion} = settings
 useLayoutEffect(() => {
  function refresh(event: StorageEvent) {
   if (event.key === storageKey || event.key === null) publish(read())
  }
  window.addEventListener('storage', refresh)
  return () => window.removeEventListener('storage', refresh)
 }, [])
 useLayoutEffect(() => {
  const root = document.documentElement
  Object.assign(root.dataset, {
   orbitTheme: theme,
   orbitAccent: accent,
   orbitScale: scale,
   orbitFont: font,
   orbitGrid: grid,
   orbitMotion: reducedMotion ? 'reduced' : 'full',
   density
  })
  root.style.setProperty('--mint', accents[accent])
 }, [theme, accent, scale, font, grid, density, reducedMotion])
 return settings
}

function OptionRow({prefs, name, title, detail}: {prefs: Options; name: 'scale' | 'font' | 'motion' | 'grid' | 'density'; title: string; detail: string}) {
 const value = prefs[name]
 return (
  <div className="appearance-option">
   <div>
    <h3>{title}</h3>
    <small>{detail}</small>
   </div>
   <div className="appearance-switch" role="group" aria-label={title}>
    {Object.entries(choices[name]).map(([id, label]) => (
     <button key={id} aria-pressed={value === id} onClick={() => save({...current.prefs, [name]: id})}>
      {label}
     </button>
    ))}
   </div>
  </div>
 )
}

export default function Appearance() {
 const settings = useAppearanceSettings()
 const {theme, accent, local, reducedMotion} = settings
 const unchanged = optionKeys.every(key => settings[key] === defaults[key])
 return (
  <section className="appearance">
   <div className="appearance-heading">
    <Heading caption="These preferences apply to all projects in this browser.">Appearance</Heading>
    <button disabled={unchanged} onClick={() => save(defaults)}>
     <RotateCcw />
     Reset appearance
    </button>
   </div>
   <div role="status">{!local && <p className="gold">Browser storage is unavailable. Changes last until you reload.</p>}</div>
   <div className="appearance-grid">
    <section className="panel appearance-palette">
     <h2 className="row">
      <Palette />
      Colors
     </h2>
     <h3>Theme</h3>
     <div className="appearance-themes" role="group" aria-label="Theme">
      {(Object.keys(themes) as Options['theme'][]).map(id => (
       <button key={id} aria-pressed={theme === id} onClick={() => save({...current.prefs, theme: id})}>
        <span className="appearance-sample" data-orbit-theme={id} aria-hidden="true">
         <i />
         <i />
         <i />
         {theme === id && <Check />}
        </span>
        {themes[id]}
       </button>
      ))}
     </div>
     <h3>Accent color</h3>
     <div className="appearance-accents" role="group" aria-label="Accent color">
      {(Object.keys(accents) as Options['accent'][]).map(id => (
       <button key={id} aria-pressed={accent === id} onClick={() => save({...current.prefs, accent: id})}>
        <span style={{background: accents[id]}}>{accent === id && <Check aria-hidden="true" />}</span>
        {id}
       </button>
      ))}
     </div>
    </section>
    <section className="panel appearance-layout">
     <h2 className="row">
      <SlidersHorizontal />
      Layout &amp; motion
     </h2>
     <OptionRow prefs={settings} name="density" title="Density" detail="Fit more on screen or add breathing room between rows and controls." />
     <OptionRow prefs={settings} name="scale" title="Interface scale" detail="Adjust control sizes and panel spacing." />
     <OptionRow prefs={settings} name="font" title="Font size" detail="Resize dashboard text and labels." />
     <OptionRow prefs={settings} name="grid" title="Graph density" detail="Change the dot spacing on Map and Roadmap." />
     <OptionRow
      prefs={settings}
      name="motion"
      title="Animation intensity"
      detail={reducedMotion ? 'Globe rotation and moving connectors are paused.' : 'System follows your device’s reduced motion setting.'}
     />
    </section>
   </div>
  </section>
 )
}
