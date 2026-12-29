/**
 * Loads the floating music runtime only when it can be heard: the reader is in the music app, has a
 * persisted queue to resume, or explicitly activates the runtime (for example from an assistant tool).
 */
import { lazy, Suspense, useEffect, useState, type ReactElement } from 'react'
import { usePathname } from '../../lib/app-history'
import { IS_DEMO_MODE } from '../../lib/runtime'

const FloatingMusicPlayer = lazy(() =>
  import('./components/FloatingMusicPlayer').then((module) => ({ default: module.FloatingMusicPlayer })),
)

const RUNTIME_EVENT = 'inkstone:music-runtime-open'
const PLAYER_STORAGE_KEY = IS_DEMO_MODE ? 'inkstone.demo.music.player' : 'inkstone.music.player'

function hasPersistedQueue(): boolean {
  if (typeof localStorage === 'undefined') return false
  try {
    const raw = localStorage.getItem(PLAYER_STORAGE_KEY)
    if (!raw) return false
    const parsed = JSON.parse(raw) as { queue?: { tracks?: unknown } } | null
    return Boolean(parsed && Array.isArray(parsed.queue?.tracks) && parsed.queue.tracks.length > 0)
  } catch {
    // A corrupted snapshot is ignored by the player too; the reader can still enter the music app.
    return false
  }
}

/** Ask the global gate to mount the floating player, e.g. for a queued voice command. */
export function activateMusicRuntime(): void {
  if (typeof window !== 'undefined') window.dispatchEvent(new Event(RUNTIME_EVENT))
}

export function MusicRuntimeGate(): ReactElement | null {
  const pathname = usePathname()
  const inMusic = pathname.startsWith('/music') || pathname.startsWith('/m/')
  const [activated, setActivated] = useState(() => hasPersistedQueue())
  useEffect(() => {
    const onOpen = (): void => setActivated(true)
    window.addEventListener(RUNTIME_EVENT, onOpen)
    return () => window.removeEventListener(RUNTIME_EVENT, onOpen)
  }, [])
  if (!inMusic && !activated) return null
  return (
    <Suspense fallback={null}>
      <FloatingMusicPlayer />
    </Suspense>
  )
}
