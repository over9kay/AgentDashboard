import {memo, useEffect, useMemo, useState} from 'react'
import {deliveryStatus} from './delivery-status'
import './delivery-status.css'

// Estimates are shown in minutes, so between board updates the clock refreshes them at this pace.
const REFRESH_MS = 10_000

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

function DeliveryStatus({board}: {board: unknown}) {
 // Derived once per board update. The clock only moves the estimate on while no update arrives.
 const latest = useMemo(() => {
  const at = Date.now()
  return {at, status: deliveryStatus(board, at)}
 }, [board])
 const now = useSecondClock(latest.status !== null)
 const steps = Math.max(0, Math.floor((now - latest.at) / REFRESH_MS))
 const status = useMemo(() => (steps === 0 ? latest.status : deliveryStatus(board, latest.at + steps * REFRESH_MS)), [board, latest, steps])
 if (!status) return null
 return (
  <div className="delivery-status" role="status" aria-label={status.label}>
   {status.parts.map(part => (
    <span key={part.key} data-part={part.key} className={part.tone} title={part.title}>
     {part.text}
    </span>
   ))}
  </div>
 )
}

export default memo(DeliveryStatus)
