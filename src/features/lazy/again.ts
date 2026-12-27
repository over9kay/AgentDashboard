// Letting an agent try once more: where that may be done, and what is sent for it.
import {STUCK, TRY_AGAIN} from '../../shared/needs.ts'

type Task = {id: string; status: string; profile?: string; contest?: {attempts?: readonly unknown[]}}
type Run = {id: string; mode?: string; merge?: string; cleaned?: boolean}
export type Request = {op: string; data: object}

/** What this device may do: the website needs the review switch for a change, and a verified project for new work. */
export type Here = {website: boolean; review: boolean; canRun: boolean}
/** Nothing when it cannot be done from here. Work whose folder is gone begins from the start, everything else goes on where it stopped. */
export function tryAgain(task: Task | undefined, run: Run | undefined, {website, review, canRun}: Here): Request | undefined {
 if (!task || task.contest?.attempts || !STUCK.includes(task.status)) return
 const goesOn = !!run && !run.cleaned && !run.merge
 if (website && !(goesOn ? review && (run.mode === 'manual' || canRun) : canRun)) return
 return goesOn ? {op: 'resume', data: {id: run.id, text: TRY_AGAIN}} : {op: 'deploy', data: {id: task.id, profile: task.profile}}
}
