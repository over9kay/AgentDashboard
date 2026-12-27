// What lazy mode says about a project: one line per task, one sentence about all of them, and one word for each project.
import type {Need} from '../../shared/needs.ts'
import {runnable, taskLine, type LineBoard, type LineTask} from '../../shared/task-line.ts'

/** owner: something needs the owner. rest: it stands still and the owner knows. */
export type Look = 'owner' | 'work' | 'next' | 'rest' | 'done'
export type Row = {id: string; title: string; look: Look; text: string; time: string}
export type Overview = {sentence: string; open: Row[]; done: Row[]}

const SMALL = ['no', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten']
export const words = (n: number) => SMALL[n] ?? String(n)
export const capital = (text: string) => text.charAt(0).toUpperCase() + text.slice(1)

const LOOKS = {calm: 'next', work: 'work', owner: 'owner', trouble: 'owner', done: 'done'} as const
/** A task in trouble needs the owner only while one of the open points speaks for it. */
export function rowOf(t: LineTask, board: LineBoard, about: ReadonlySet<string>, now: number): Row {
 const {text, tone, time} = taskLine(t, board, now)
 const look = tone === 'owner' || tone === 'trouble' ? (about.has(t.id) ? 'owner' : 'rest') : LOOKS[tone]
 const since = time && t.status === 'Running' && time !== 'just now' ? 'for ' + time : time
 return {id: t.id, title: t.title, look, text, time: look === 'rest' ? '' : since}
}

export const covered = (needs: readonly Need[]): ReadonlySet<string> => new Set(needs.flatMap(need => need.about))

const ORDER: Look[] = ['owner', 'work', 'next', 'rest']
export function overview(board: LineBoard, needs: readonly Need[], now: number): Overview {
 const about = covered(needs)
 const status = new Map(board.tasks.map(t => [t.id, t.status]))
 const ended = new Map(board.runs.toReversed().map(r => [r.task, r.finished ?? 0]))
 const rows = board.tasks.filter(runnable).map(t => rowOf(t, board, about, now))
 // What tries again in a while stands behind what is worked on right now.
 const rank = (row: Row) => ORDER.indexOf(row.look) + (status.get(row.id) === 'Retrying' ? 0.5 : 0)
 const open = rows.filter(row => row.look !== 'done').sort((a, b) => rank(a) - rank(b))
 const done = rows.filter(row => row.look === 'done').sort((a, b) => (ended.get(b.id) ?? 0) - (ended.get(a.id) ?? 0))
 const working = open.filter(row => row.look === 'work' && status.get(row.id) === 'Running').length
 const planned = open.filter(row => row.look === 'next').length
 return {sentence: sentence({working, planned, needed: needs.length, resting: open.length, done: done.length, paused: !!board.paused}), open, done}
}

type Counts = {working: number; planned: number; needed: number; resting: number; done: number; paused: boolean}
function sentence({working, planned, needed, resting, done, paused}: Counts): string {
 const work = working ? words(working) + (working === 1 ? ' agent is working' : ' agents are working') : ''
 const need = needed ? words(needed) + (needed === 1 ? ' thing needs you' : ' things need you') : ''
 if (paused) return 'Paused' + (work && ', but ' + work.replace(/ working$/, ' still finishing')) + (need ? ', and ' + need : '') + '.'
 if (work || need) return capital([work, need].filter(Boolean).join(', and ')) + '.'
 if (planned) return 'Nothing is running right now.'
 if (resting) return 'Nothing is running, and nothing needs you.'
 return done ? 'Everything is done.' : 'Nothing here yet. Say what you want to have done.'
}

/** One word for a project in the list of projects. */
export function projectWord(needed: number, working: number, paused: boolean): {text: string; look: Look} {
 if (needed) return {text: needed === 1 ? 'Needs you' : 'Needs you, ' + needed + ' things', look: 'owner'}
 if (working) return {text: working + ' working', look: 'work'}
 return {text: paused ? 'Paused' : 'Quiet', look: 'rest'}
}
