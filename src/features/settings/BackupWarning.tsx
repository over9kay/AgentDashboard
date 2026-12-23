import {useEffect, useRef} from 'react'
import {ChevronRight, ShieldAlert} from 'lucide-react'
import {useOrbit} from '../../app/client'
import {studio} from '../../../integrations/remote/studio'

export function BackupWarning() {
 const {db, view, setView} = useOrbit()
 const status = studio ? db.backups?.status : db.backupStatus
 const warning = status?.warning
 const alertId = status?.failedAt || status?.scheduledAt || status?.attempt || 'missing'
 const sent = useRef('')
 useEffect(() => {
  if (!warning || sent.current === alertId || window.Notification?.permission !== 'granted') return
  try {
   if (localStorage.getItem('nexus.backupAlerts') !== 'yes' || localStorage.getItem('nexus.lastBackupAlert') === alertId) return
   const notice = new Notification('Nexus backup needs attention', {body: warning, tag: 'nexus-backup'})
   notice.onclick = () => setView('backups')
   sent.current = alertId
   localStorage.setItem('nexus.lastBackupAlert', alertId)
   return () => {
    notice.onclick = null
   }
  } catch {
   /* Windows notifications and the inline warning remain available. */
  }
 }, [warning, alertId, setView])
 if (!warning || view === 'backups') return null
 return (
  <div className="backup-warning" role="alert">
   <ShieldAlert />
   <span>{warning}</span>
   <button type="button" onClick={() => setView('backups')}>
    View backups
    <ChevronRight />
   </button>
  </div>
 )
}
