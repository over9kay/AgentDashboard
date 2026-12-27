// When the workspace is written to disk and when the screens hear about a change. Pure timing, without a database.
//
// Writing takes longer the more history a workspace has, and nothing else in the engine runs meanwhile. What a worker
// says and does arrives many times a second, so for that alone the workspace is written less often. The screens still
// hear of it at once, and every line of the activity log has its own row, which is stored right away.

/** The screens hear of a change after this time, together with everything else that happened in it. */
export const TELL_MS = 150
/** The bounds of the pause between two writes while workers only report what they do. */
export const PAUSE_MS = [1000, 5000] as const
/** Writing may take one part in this many of the time. */
const SHARE = 20

/** How long the next write may wait after one that took this long. */
export const pause = (cost: number) => Math.min(PAUSE_MS[1], Math.max(PAUSE_MS[0], cost * SHARE))

export function savePace(write: () => void, tell: () => void, now: () => number = () => performance.now()) {
 let writing: NodeJS.Timeout | undefined, telling: NodeJS.Timeout | undefined
 let due = 0,
  cost = 0
 function save() {
  clearTimeout(writing)
  writing = undefined
  const from = now()
  write()
  cost = now() - from
 }
 function announce() {
  clearTimeout(telling)
  telling = undefined
  tell()
 }
 return {
  /** Writes and tells now. A change of state is safe on disk before anything follows from it. */
  flush() {
   save()
   announce()
  },
  /** Tells soon and writes soon. With `chatter`, the write may wait until it is worth its time. */
  soon(chatter = false) {
   telling ??= setTimeout(announce, TELL_MS)
   const wait = chatter ? pause(cost) : TELL_MS
   if (writing && due <= now() + wait) return
   clearTimeout(writing)
   due = now() + wait
   writing = setTimeout(save, wait)
  }
 }
}
