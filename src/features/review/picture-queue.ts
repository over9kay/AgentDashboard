// The pictures of a change on the owner's website. Each one travels as text through the single connection to the PC, which
// also carries every approval and every answer. So they come one after another, only while somebody looks, and only once.

export type Loaded = {src: string} | 'gone' | 'failed'
/** What the PC answered. Its data is null for a picture that is not kept any more. */
export type Sent = {data: string | null} | {error: string} | null
type Wish = {key: string; load: () => Promise<Sent>; done: (loaded: Loaded) => void}

// In characters. Enough to read back and forth in one change without loading anything twice.
const KEEP = 24_000_000

export function pictureQueue(limit = KEEP) {
 const kept = new Map<string, Loaded>()
 const waiting: Wish[] = []
 let busy = false
 const size = () => [...kept.values()].reduce((sum, loaded) => sum + (typeof loaded === 'object' ? loaded.src.length : 0), 0)
 async function ask({key, load}: Wish): Promise<Loaded> {
  const sent = await load().catch(() => null)
  if (!sent || 'error' in sent) return 'failed'
  const loaded: Loaded = sent.data ? {src: 'data:image/jpeg;base64,' + sent.data} : 'gone'
  kept.set(key, loaded)
  // A Map lists the oldest first.
  for (const old of kept.keys()) {
   if (old === key || size() <= limit) break
   kept.delete(old)
  }
  return loaded
 }
 async function work() {
  if (busy) return
  busy = true
  for (let wish = waiting.shift(); wish; wish = waiting.shift()) {
   const loaded = kept.get(wish.key) ?? (await ask(wish))
   wish.done(loaded)
  }
  busy = false
 }
 return {
  /** A picture that arrived before, or the fact that it is gone. */
  ready: (key: string) => kept.get(key),
  /** Asks for a picture when its turn comes. The function that comes back takes the wish back. */
  want(wish: Wish, first = false): () => void {
   const entry = {...wish}
   if (first) waiting.unshift(entry)
   else waiting.push(entry)
   void work()
   return () => {
    const at = waiting.indexOf(entry)
    if (at >= 0) waiting.splice(at, 1)
    // It is on its way already and will be kept, but nobody waits for it any more.
    else entry.done = () => {}
   }
  }
 }
}
