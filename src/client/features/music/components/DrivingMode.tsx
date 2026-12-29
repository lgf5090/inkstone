/**
 * Optional simplified driving surface: large high-contrast transport buttons and a short honest note
 * that this is a web UI, not a native CarPlay / Android Auto integration.
 */
import type { ReactElement } from 'react'
import { Car, Pause, Play, SkipBack, SkipForward, X } from 'lucide-react'
import { formatDuration, musicArtistNames } from '@shared/music/format'
import { Button } from '../../../components/primitives'
import { Modal } from '../../../components/overlay'
import { selectCurrentTrack, useMusicPlayer } from '../store/player'
import { useMusicUi } from '../store/ui'
import { Cover } from './Cover'
import { musicText } from './labels'

export function DrivingMode(): ReactElement | null {
  const open = useMusicUi((state) => state.drivingModeOpen)
  const close = (): void => useMusicUi.getState().setDrivingModeOpen(false)
  const current = useMusicPlayer(selectCurrentTrack)
  const status = useMusicPlayer((state) => state.status)
  const positionMs = useMusicPlayer((state) => state.positionMs)
  const durationMs = useMusicPlayer((state) => state.durationMs)
  const toggle = useMusicPlayer((state) => state.toggle)
  const next = useMusicPlayer((state) => state.next)
  const prev = useMusicPlayer((state) => state.prev)
  const seek = useMusicPlayer((state) => state.seek)
  if (!open) return null

  const playing = status === 'playing'
  const totalMs = durationMs || current?.durationMs || 0
  const position = totalMs > 0 ? Math.min(totalMs, Math.max(0, positionMs)) : 0
  const seekBy = (deltaMs: number): void => {
    if (!current) return
    seek(Math.max(0, Math.min(totalMs, positionMs + deltaMs)))
  }

  return (
    <Modal
      open
      onClose={close}
      variant="fullscreen"
      ariaLabel={musicText('music.driving.title')}
      bodyClassName="p-0"
    >
      <div className="flex h-full min-h-0 flex-col gap-[var(--sp-4)] bg-[var(--bg-base)] p-[var(--sp-4)] text-[var(--text-primary)]">
        <header className="flex items-center justify-between gap-[var(--sp-3)]">
          <div className="flex items-center gap-[var(--sp-2)]">
            <Car size={24} aria-hidden="true" />
            <h2 className="font-[family-name:var(--font-display)] text-[length:var(--text-22)] font-semibold">
              {musicText('music.driving.title')}
            </h2>
          </div>
          <Button variant="secondary" size="sm" icon={<X size={16} />} onClick={close}>
            {musicText('music.driving.exit')}
          </Button>
        </header>

        <p className="rounded-[var(--r-md)] border border-[var(--border-strong)] bg-[var(--bg-elevated)] px-[var(--sp-3)] py-[var(--sp-2)] text-[length:var(--text-12)] leading-relaxed text-[var(--text-secondary)]">
          {musicText('music.driving.web_note')}
        </p>

        {!current ? (
          <div className="flex flex-1 items-center justify-center text-center text-[length:var(--text-16)] text-[var(--text-secondary)]">
            {musicText('music.driving.empty')}
          </div>
        ) : (
          <>
            <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-[var(--sp-3)] text-center">
              <Cover
                trackId={current.id}
                src={current.coverUrl || undefined}
                version={current.updatedAt}
                size="xl"
                radius="lg"
              />
              <div className="flex max-w-full flex-col gap-[var(--sp-1)]">
                <p className="line-clamp-2 text-[length:var(--text-22)] font-semibold leading-tight">
                  {current.title}
                </p>
                <p className="line-clamp-1 text-[length:var(--text-15)] text-[var(--text-secondary)]">
                  {musicArtistNames(current)}
                </p>
              </div>
              <div className="w-full max-w-[560px]">
                <progress
                  max={totalMs > 0 ? totalMs : 1}
                  value={position}
                  aria-label={musicText('music.playbar.progress')}
                  className="h-3 w-full"
                />
                <div className="mt-[var(--sp-1)] flex justify-between text-[length:var(--text-12)] tabular text-[var(--text-secondary)]">
                  <span>{formatDuration(positionMs)}</span>
                  <span>{formatDuration(totalMs)}</span>
                </div>
              </div>
            </div>

            <div className="flex items-center justify-center gap-[var(--sp-3)]">
              <Button
                variant="secondary"
                className="min-h-16 min-w-16 rounded-full text-[length:var(--text-15)]"
                aria-label={musicText('music.driving.seek_back')}
                onClick={() => seekBy(-15_000)}
              >
                {musicText('music.driving.seek_back_short')}
              </Button>
              <Button
                variant="secondary"
                className="min-h-20 min-w-20 rounded-full"
                aria-label={musicText('music.playbar.previous')}
                onClick={() => { void prev() }}
              >
                <SkipBack size={28} aria-hidden="true" />
              </Button>
              <Button
                variant="primary"
                className="min-h-24 min-w-24 rounded-full"
                aria-label={musicText(playing ? 'music.playbar.pause' : 'music.playbar.play')}
                onClick={() => { void toggle() }}
              >
                {playing ? <Pause size={36} aria-hidden="true" /> : <Play size={36} aria-hidden="true" />}
              </Button>
              <Button
                variant="secondary"
                className="min-h-20 min-w-20 rounded-full"
                aria-label={musicText('music.playbar.next')}
                onClick={() => { void next() }}
              >
                <SkipForward size={28} aria-hidden="true" />
              </Button>
              <Button
                variant="secondary"
                className="min-h-16 min-w-16 rounded-full text-[length:var(--text-15)]"
                aria-label={musicText('music.driving.seek_forward')}
                onClick={() => seekBy(15_000)}
              >
                {musicText('music.driving.seek_forward_short')}
              </Button>
            </div>
          </>
        )}
      </div>
    </Modal>
  )
}
