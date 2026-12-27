// Lazy mode: the map, one line per task and the coordinator, and nothing else. It uses the same map, chat and approvals as
// the full view. Only the parts around them are its own.
import {useEffect, useMemo, useState} from 'react'
import {MessageCircle, Orbit} from 'lucide-react'
import {useOrbit} from '../../app/client'
import {studio} from '../../../integrations/remote/studio'
import type {Need} from '../../shared/needs.ts'
import MissionMap from '../mission-map/Map'
import {LazyBar} from './LazyBar'
import {LazyList} from './LazyList'
import {overview} from './overview'
import './lazy.css'

const NARROW = '(max-width:899px)'
function useNarrow() {
 const [narrow, set] = useState(() => matchMedia(NARROW).matches)
 useEffect(() => {
  const query = matchMedia(NARROW)
  const change = () => set(query.matches)
  query.addEventListener('change', change)
  return () => query.removeEventListener('change', change)
 }, [])
 return narrow
}
/** The times in the list move on, also while nothing else happens. */
function useNow() {
 const [, tick] = useState(0)
 useEffect(() => {
  const timer = setInterval(() => tick(n => n + 1), 20000)
  return () => clearInterval(timer)
 }, [])
 return Date.now()
}
const nothing = () => {}

export default function LazyShell({full}: {full: (view?: string) => void}) {
 const {db, b} = useOrbit()
 const narrow = useNarrow()
 const now = useNow()
 const [tab, setTab] = useState<'see' | 'talk'>('see')
 const [open, setOpen] = useState('')
 // The backup belongs to the whole program, not to a project, so the engine keeps it out of the points of one.
 const backup: string = (studio ? db.backups?.status : db.backupStatus)?.warning ?? ''
 const needs = useMemo<Need[]>(
  () => [
   ...(b.needs ?? []),
   ...(backup ? [{kind: 'elsewhere' as const, key: 'elsewhere:backup:' + backup, about: [], what: 'backup' as const, text: backup}] : [])
  ],
  [b.needs, backup]
 )
 const view = overview(b, needs, now)
 const looks = new Map([...view.open, ...view.done].map(row => [row.id, row.look]))
 function talk() {
  setTab('talk')
 }
 return (
  <div className="lz" data-tab={tab}>
   <LazyBar full={() => full()} />
   <div className="lz-see">
    <MissionMap plain={{looks, open, onOpen: setOpen, windows: !narrow}} onChat={talk} onNew={nothing} onSettings={nothing} onDeploy={nothing} />
    <LazyList view={view} narrow={narrow} show={setOpen} />
   </div>
   <div className="lz-talk" />
   <nav className="lz-tabs" aria-label="Lazy mode">
    <button aria-pressed={tab === 'see'} onClick={() => setTab('see')}>
     <Orbit />
     Overview
    </button>
    <button aria-pressed={tab === 'talk'} onClick={talk}>
     <MessageCircle />
     Talk
     {!!needs.length && tab === 'see' && <i className="lz-dot" data-look="owner" aria-label="Something needs you" />}
    </button>
   </nav>
  </div>
 )
}
