// Lazy mode: the map, one line per task and the coordinator, and nothing else. It uses the same map, chat and approvals as
// the full view. Only the parts around them are its own.
import {type ReactNode, useEffect, useMemo, useRef, useState} from 'react'
import {MessageCircle, Orbit} from 'lucide-react'
import {useOrbit} from '../../app/client'
import {studio} from '../../../integrations/remote/studio'
import type {Need} from '../../shared/needs.ts'
import MissionMap from '../mission-map/Map'
import {useAllowed} from './allowed'
import {useKeyboard} from './keyboard.ts'
import {LazyBar} from './LazyBar'
import {LazyList} from './LazyList'
import {LazyTalk, type Topic, topicOf} from './LazyTalk'
import {overview} from './overview'
import {tryAgain} from './again.ts'
import {BeforeAfter, NeedCard} from './NeedCard'
import {type SheetAction, TaskSheet} from './TaskSheet'
import {placeOf, useAside} from './turn.ts'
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
 const above = useKeyboard(narrow)
 const {review} = useAllowed()
 const [tab, setTab] = useState<'see' | 'talk'>('see')
 const [open, setOpen] = useState('')
 const [topic, setTopic] = useState<Topic | null>(null)
 const box = useRef<{focus: () => void}>(null)
 // The backup belongs to the whole program, not to a project, so the engine keeps it out of the points of one.
 const backup: string = (studio ? db.backups?.status : db.backupStatus)?.warning ?? ''
 const all = useMemo<Need[]>(
  () => [
   ...(b.needs ?? []),
   ...(backup ? [{kind: 'elsewhere' as const, key: 'elsewhere:backup:' + backup, about: [], what: 'backup' as const, text: backup}] : [])
  ],
  [b.needs, backup]
 )
 const {needs, putAside} = useAside(b.name, all)
 const [shown, setShown] = useState('')
 const at = placeOf(needs, shown)
 const need = needs.at(at)
 // Whatever is on the card now stays there, also when something more urgent comes in.
 const current = need?.key ?? ''
 useEffect(() => setShown(current), [current])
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
 function about(id: string) {
  const subject = b.tasks.find((t: {id: string}) => t.id === id)
  if (!subject) return
  setTopic(topicOf(subject, b.runs, review))
  setOpen('')
  talk()
 }
 /** Opens a task. What it needs from the owner comes to the card, and on a phone the card is all there is to see. */
 function pick(id: string) {
  const point = needs.find(need => need.about.includes(id))
  if (point) {
   setShown(point.key)
   setTopic(null)
  }
  if (point && narrow) setTab('talk')
  else setOpen(id)
 }
 const run = task && b.runs.find((r: {task?: string; main?: boolean}) => r.task === task.id && r.main)
 const actions: SheetAction[] = [{label: 'Ask or change something', run: () => about(row?.id ?? '')}]
 if (row?.look === 'work') {
  const target: string = task.contest?.attempts ? task.id : b.runs.find((r: {task?: string; live?: boolean}) => r.task === task.id && r.live)?.id
  if (target) actions.push({label: 'Stop it', tone: 'red', run: () => void send('stop', {id: target})})
 }
 const again = row?.look === 'rest' ? tryAgain(task, run, {website: studio, review, canRun: !!b.canRun}) : undefined
 if (again) actions.push({label: 'Try again', run: () => void send(again.op, again.data)})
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
  <div className="lz" data-tab={tab} data-keyboard={!!above || undefined} style={above}>
   <LazyBar full={() => full()} />
   <div className="lz-see">
    <MissionMap plain={{looks, open, onOpen: pick, windows: !narrow}} onChat={talk} onNew={nothing} onSettings={nothing} onDeploy={nothing} />
    {row ? (
     <TaskSheet
      key={row.id}
      row={row}
      about={run?.plain ? (row.look === 'done' ? 'The agent said: ' : 'The agent says: ') + run.plain : ''}
      pictures={run?.pictures?.length > 0 && <BeforeAfter run={run} pictures={run.pictures} />}
      actions={actions}
      close={() => setOpen('')}
     />
    ) : (
     <LazyList view={view} narrow={narrow} show={pick} />
    )}
   </div>
   <LazyTalk
    key={b.name}
    card={
     need &&
     (ports => (
      <NeedCard
       need={need}
       place={{at, of: needs.length, next: () => setShown(needs[(at + 1) % needs.length].key)}}
       ports={{...ports, change: about, aside: putAside, full, confirm, done: () => !narrow && box.current?.focus()}}
      />
     ))
    }
    asked={need?.kind === 'question' ? need.asked : undefined}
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
