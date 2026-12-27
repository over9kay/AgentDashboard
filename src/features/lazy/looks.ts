import {Activity, CircleCheck, CircleDashed, Hand, Pause, type LucideIcon} from 'lucide-react'
import type {Look} from './overview.ts'

/** The icon and the plain word for each state. The colors are the --look-… values in lazy.css. */
export const LOOKS: Record<Look, {icon: LucideIcon; name: string}> = {
 owner: {icon: Hand, name: 'Needs you'},
 work: {icon: Activity, name: 'Working'},
 next: {icon: CircleDashed, name: 'Next'},
 rest: {icon: Pause, name: 'Stopped'},
 done: {icon: CircleCheck, name: 'Done'}
}
