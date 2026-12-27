// The words of the card. Pure, so that every sentence can be tested.
import type {Elsewhere, Need} from '../../shared/needs.ts'
import type {View} from '../../app/sections.ts'
import {words} from '../../shared/task-line.ts'
import {capital} from './overview.ts'

const quote = (title: string) => '“' + title + '”'
const small = (text: string) => text.charAt(0).toLowerCase() + text.slice(1)

export function finishedText(
 {title, undoes}: Pick<Need & {kind: 'finished'}, 'title' | 'undoes'>,
 tested: boolean
): {title: string; note: string; add: string; drop: string} {
 if (undoes)
  return {
   title: 'Undoing ' + quote(undoes) + ' is ready',
   note:
    'This takes it out of the project again. Everything else stays.' + (tested ? ' Nexus tests the project first, and undoes it only if the test passes.' : ''),
   add: 'Undo it',
   drop: 'Keep it as it is'
  }
 return {
  title: quote(title) + ' is finished',
  note: tested ? 'Nexus tests it after you press Add it, and adds it only if the test passes.' : 'This project has no test, so Nexus adds it just as it is.',
  add: 'Add it',
  drop: 'Throw it away'
 }
}

/** The line of the task, made into one sentence about it. */
export const stuckTitle = (title: string, why: string): string => quote(title) + (/^(?:The|Stopped by) /.test(why) ? ': ' + why : ' ' + small(why))
export function stuckNote(failure: string | undefined): string {
 if (failure === 'provider') return 'This often passes by itself. Try again in a while.'
 if (failure === 'permission') return 'If you try again, the agent looks for another way.'
 return 'A new try often helps. The agent gets to see what went wrong.'
}

export function pausedText(waiting: number): {title: string; note: string} {
 return {title: 'The project is paused', note: capital(words(waiting)) + (waiting === 1 ? ' task waits' : ' tasks wait') + ' to go on.'}
}

/** One sentence and one button that opens the exact place in the full view. */
export const ELSEWHERE: Record<Elsewhere, {title: string; note: string; open: string; view: View}> = {
 limit: {title: 'This project has used up its limit', note: 'Nothing new starts until you raise it.', open: 'Change the limit', view: 'settings'},
 test: {title: 'This project has no test yet', note: 'Without one, nothing the agents make can be added to it.', open: 'Choose a test', view: 'settings'},
 browser: {title: 'This project comes with browser tests', note: 'Nexus can run them on every change.', open: 'Decide this', view: 'attention'},
 website: {title: 'Your website needs a look', note: '', open: 'Look at it', view: 'deployments'},
 backup: {title: 'Your backup needs a look', note: '', open: 'Look at it', view: 'backups'}
}
