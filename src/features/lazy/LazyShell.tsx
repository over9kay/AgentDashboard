// Lazy mode: the map, one line per task and the coordinator, and nothing else. It uses the same map, chat and approvals as
// the full view. Only the parts around them are its own.
import {type ReactNode, useEffect, useMemo, useRef, useState} from 'react'
import {MessageCircle, Orbit} from 'lucide-react'
import {useOrbit} from '../../app/client'
import {studio} from '../../../integrations/remote/studio'
import type {Need} from '../../shared/needs.ts'
import MissionMap from '../mission-map/Map'
import {useAllowed} from './allowed'
import {LazyBar} from './LazyBar'
import {LazyList} from './LazyList'
import {LazyTalk, type Topic, topicOf} from './LazyTalk'
import {overview} from './overview'
import {type SheetAction, TaskSheet} from './TaskSheet'
import './lazy.css'

type Confirm = (options: {title: string; body: ReactNode; confirmLabel: string; danger?: boolean}) => Promise<boolean>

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

export default function LazyShell({full, confirm}: {full: (view?: string) => void; confirm: Confirm}) {
 const {db, b, send} = useOrbit()
 const narrow = useNarrow()
 const now = useNow()
 const {review} = useAllowed()
 const [tab, setTab] = useState<'see' | 'talk'>('see')
 const [open, setOpen] = useState('')
 const [topic, setTopic] = useState<Topic | null>(null)
 const box = useRef<{focus: () => void}>(null)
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
 const rows = [...view.open, ...view.done]
 const looks = new Map(rows.map(row => [row.id, row.look]))
 const row = rows.find(row => row.id === open)
 const task = row && b.tasks.find((t: {id: string}) => t.id === row.id)
 function talk() {
  setTab('talk')
  box.current?.focus()
  // On a phone the text box is only there after this change.
  requestAnimationFrame(() => box.current?.focus())
 }
 function about() {
  setTopic(topicOf(task, b.runs, review))
  setOpen('')
  talk()
 }
 const run = task && b.runs.find((r: {task?: string; main?: boolean}) => r.task === task.id && r.main)
 const actions: SheetAction[] = [{label: 'Ask or change something', run: about}]
 if (row?.look === 'work') {
  const target: string = task.contest?.attempts ? task.id : b.runs.find((r: {task?: string; live?: boolean}) => r.task === task.id && r.live)?.id
  if (target) actions.push({label: 'Stop it', tone: 'red', run: () => void send('stop', {id: target})})
 }
 if (row?.look === 'done' && run?.merge && !studio)
  actions.push({
   label: 'Undo this change',
   run: async () => {
    const sure = await confirm({
     title: 'Undo this change?',
     body: 'Nexus takes “' + task.title + '” out of the project again. It shows you the result first and asks before anything is final.',
     confirmLabel: 'Undo it'
    })
    if (sure && (await send('rollback', {id: run.id}))) setOpen('')
   }
  })
 return (
  <div className="lz" data-tab={tab}>
   <LazyBar full={() => full()} />
   <div className="lz-see">
    <MissionMap plain={{looks, open, onOpen: setOpen, windows: !narrow}} onChat={talk} onNew={nothing} onSettings={nothing} onDeploy={nothing} />
    {row ? (
     <TaskSheet
      key={row.id}
      row={row}
      about={run?.plain ? (row.look === 'done' ? 'The agent said: ' : 'The agent says: ') + run.plain : ''}
      actions={actions}
      close={() => setOpen('')}
     />
    ) : (
     <LazyList view={view} narrow={narrow} show={setOpen} />
    )}
   </div>
   <LazyTalk
    key={b.name}
    card={null}
    asked={undefined}
    working={view.open.some(row => row.look === 'work')}
    narrow={narrow}
    visible={!narrow || tab === 'talk'}
    topic={topic}
    setTopic={setTopic}
    box={box}
   />
   <nav className="lz-tabs" aria-label="Lazy mode">
    <button aria-pressed={tab === 'see'} onClick={() => setTab('see')}>
     <Orbit />
     Overview
    </button>
    <button aria-pressed={tab === 'talk'} onClick={() => setTab('talk')}>
     <MessageCircle />
     Talk
     {!!needs.length && tab === 'see' && <i className="lz-dot" data-look="owner" aria-label="Something needs you" />}
    </button>
   </nav>
  </div>
 )
}
