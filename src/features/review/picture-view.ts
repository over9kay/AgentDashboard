// What the pictures of a change say in words.
import type {PicturePair} from '../../../engine/verification/picture-store.ts'

// The names stay the same from one attempt to the next, and a browser never asks twice for the same address.
export const pictureUrl = (run: {id: string; candidate?: string}, name: string) => '/pictures/' + run.id + '/' + name + '?' + (run.candidate ?? '').slice(0, 10)

export const captionOf = ({page, width, scheme}: PicturePair) => page + ' · ' + width + ' px · ' + (scheme === 'dark' ? 'night' : 'day')

export type Tag = 'Changed' | 'Not compared' | 'Moves by itself' | 'Same'
export function tagOf({before, after, moving, changed}: PicturePair): Tag {
 if (!before || !after) return 'Not compared'
 // A page that never stands still looks different every time, whether or not the change touched it.
 if (moving) return 'Moves by itself'
 return changed ? 'Changed' : 'Same'
}

/** What the owner should look at first. */
export function inOrder(pairs: PicturePair[]): PicturePair[] {
 const groups = Object.groupBy(pairs, tagOf)
 const order: Tag[] = ['Changed', 'Not compared', 'Moves by itself', 'Same']
 return order.flatMap(tag => groups[tag] ?? [])
}

/** One sentence about all pairs. */
export function viewsNote(pairs: PicturePair[]): string {
 const count = (tag: Tag) => pairs.filter(pair => tagOf(pair) === tag).length
 const [total, changed, same] = [pairs.length, count('Changed'), count('Same')]
 if (changed) {
  if (changed < total) return changed + ' of ' + total + ' views changed.'
  return total === 1 ? 'This view changed.' : total === 2 ? 'Both views changed.' : 'All ' + total + ' views changed.'
 }
 if (same) {
  if (same < total) return 'Nothing changed in ' + same + ' of ' + total + ' views.'
  return total === 1 ? 'Nothing changed in this view.' : 'Nothing changed in these views.'
 }
 return count('Moves by itself') ? 'These pages move by themselves, so their pictures always differ.' : 'These views could not be compared.'
}
