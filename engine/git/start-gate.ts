// Lets starts through one after another. Each waits until the one before it has settled or had its time.

/** The returned function resolves when it is the caller's turn, with the function that reports its start as settled. */
export function startGate(limit: number) {
 let last = Promise.resolve()
 return async (signal?: AbortSignal): Promise<() => void> => {
  const before = last
  const turn = Promise.withResolvers<void>()
  last = turn.promise
  const cancelled = Promise.withResolvers<never>()
  const cancel = () => cancelled.reject(signal?.reason)
  signal?.addEventListener('abort', cancel, {once: true})
  try {
   signal?.throwIfAborted()
   await Promise.race([before, cancelled.promise])
  } catch (error) {
   // Whoever comes next still waits for the start before this one.
   before.then(turn.resolve)
   throw error
  } finally {
   signal?.removeEventListener('abort', cancel)
  }
  const timer = setTimeout(turn.resolve, limit)
  return () => {
   clearTimeout(timer)
   turn.resolve()
  }
 }
}
