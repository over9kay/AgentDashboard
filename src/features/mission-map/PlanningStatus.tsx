import {memo, useEffect, useMemo, useState} from 'react'
import {Clock3, ListChecks, LoaderCircle, Orbit, Search, Terminal} from 'lucide-react'
import {agentCounts, formatElapsed, planningStatus, type PlanningStatus as Status} from './planning-status'
import './planning-status.css'

const ICONS = {starting: LoaderCircle, reading: Search, tool: Terminal, 'waiting-for-plan': Clock3, proposing: ListChecks, unknown: Orbit}

function phaseText(s: Status) {
 switch (s.phase) {
  case 'starting':
   return 'Starting'
  case 'reading':
   return 'Reading project'
  case 'tool':
   return s.activity ? 'Using ' + s.activity : 'Using a tool'
  case 'waiting-for-plan':
   return 'Waiting for a plan'
  case 'proposing':
   return 'Proposing a plan'
  default:
   return 'Phase not reported'
 }
}

// Owns a one-second clock that runs only while mounted, active and visible.
function useSecondClock(active: boolean) {
 const [now, setNow] = useState(Date.now)
 useEffect(() => {
  if (!active) return
  let timer: ReturnType<typeof setInterval> | undefined
  const tick = () => setNow(Date.now())
  const stop = () => {
   if (timer !== undefined) {
    clearInterval(timer)
    timer = undefined
   }
  }
  const start = () => {
   if (timer !== undefined || document.visibilityState === 'hidden') return
   tick()
   timer = setInterval(tick, 1000)
  }
  const visibility = () => (document.visibilityState === 'hidden' ? stop() : start())
  start()
  document.addEventListener('visibilitychange', visibility)
  return () => {
   stop()
   document.removeEventListener('visibilitychange', visibility)
  }
 }, [active])
 return now
}

function PlanningStatus({board}: {board: any}) {
 // Derived once per board update; the ticking clock does not redo this work.
 const status = useMemo(() => planningStatus(board, Date.now()), [board])
 const counts = useMemo(() => (status ? agentCounts(board) : null), [board, status])
 const now = useSecondClock(!!status)
 if (!status) return null
 const Icon = ICONS[status.phase] || Orbit
 const phase = phaseText(status)
 const elapsed = status.startedAt === null ? null : Math.max(0, now - status.startedAt)
 const showCounts = !!counts && counts.preparing + counts.working > 0
 return (
  <div className="planning-status" data-phase={status.phase}>
   <span className="planning-status-icon" aria-hidden="true">
    <Icon />
    <i className="planning-status-dot" />
   </span>
   <b className="planning-status-label">Coordinator planning</b>
   <span className="planning-status-phase" role="status" aria-live="polite" aria-atomic="true">
    <span className="planning-status-sr">Coordinator: </span>
    {phase}
   </span>
   <span className="planning-status-model" title={[status.model, status.effort].filter(Boolean).join(' · ') || undefined}>
    <span className="planning-status-sr">Model </span>
    {status.model ?? '—'}
    <span aria-hidden="true"> · </span>
    <span className="planning-status-sr">effort </span>
    {status.effort ?? '—'}
   </span>
   <span className="planning-status-time" aria-hidden="true">
    {formatElapsed(elapsed)}
   </span>
   {showCounts && (
    <span className="planning-status-counts">
     {counts.preparing} preparing · {counts.working} working
    </span>
   )}
  </div>
 )
}

export default memo(PlanningStatus)
