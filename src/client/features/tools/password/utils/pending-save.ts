/**
 * Readers leave an account form through many exits: tab switch, account switch, page hide, or the
 * auto-lock timer. The form debounces saves for 300 ms, so each exit has to ask the form to flush
 * while the vault key is still in memory instead of letting the last keystrokes disappear.
 */

type SaveFlusher = () => Promise<void>

const flushers = new Set<SaveFlusher>()

export function registerPendingSaveFlusher(flusher: SaveFlusher): () => void {
  flushers.add(flusher)
  return () => {
    flushers.delete(flusher)
  }
}

export async function flushPendingPasswordSaves(): Promise<void> {
  const running = [...flushers].map((flush) =>
    flush().catch((error: unknown) => {
      // Best effort before a lock or page hide: the form itself already showed the save error.
      console.warn('password: pending save flush failed', error)
    }),
  )
  await Promise.all(running)
}