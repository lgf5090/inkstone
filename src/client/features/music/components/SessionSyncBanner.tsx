import type { ReactElement } from 'react'
import { Button } from '../../../components/primitives'
import { useMusicSessionSync } from '../player/session-sync'
import { musicText } from './labels'

/** Non-blocking banner offering manual take-over of another device's playback session. */
export function SessionSyncBanner(): ReactElement | null {
  const peer = useMusicSessionSync((state) => state.peer)
  const dismiss = useMusicSessionSync((state) => state.dismiss)
  const takeOver = useMusicSessionSync((state) => state.takeOver)
  if (!peer || !peer.track) return null

  return (
    <section
      aria-label={musicText('music.session.banner_label')}
      className="flex shrink-0 flex-wrap items-center gap-2 border-t border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-4 py-2 text-[length:var(--text-12)] text-[var(--text-primary)]"
    >
      <p className="min-w-0 flex-1 truncate">
        {musicText('music.session.other_playing', { device: peer.deviceLabel, title: peer.track.title })}
      </p>
      <Button size="sm" variant="secondary" onClick={takeOver}>
        {musicText('music.session.take_over')}
      </Button>
      <Button size="sm" variant="ghost" onClick={dismiss}>
        {musicText('music.session.dismiss')}
      </Button>
    </section>
  )
}
