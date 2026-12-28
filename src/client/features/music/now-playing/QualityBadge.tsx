/**
 * The badge that names the level the stream actually served and opens a transparency card.
 *
 * The requested quality is not the answer: a provider may fall back to a lower level or return a
 * short preview. The card separates the request, the served quality and the preview flag so the
 * reader can tell why playback sounds different from the setting.
 */
import { useState, type ReactElement } from 'react'
import { musicQualityLabelKey } from '@shared/music/format'
import type { MusicQuality } from '@shared/music/model'
import { musicText } from '../components/labels'
import { selectCurrentTrack, useMusicPlayer } from '../store/player'
import { useMusicUi } from '../store/ui'
import { useMusicSettings } from '../store/settings'

const BADGED = new Set(['lossless', 'hires', 'jyeffect', 'sky', 'jymaster'])

function qualityLabel(value: string | undefined): string {
  if (!value) return musicText('music.quality.unknown')
  if (value === 'original' || value === 'standard' || value === 'higher' || value === 'exhigh'
    || value === 'lossless' || value === 'hires' || value === 'jyeffect' || value === 'sky' || value === 'jymaster') {
    return musicText(musicQualityLabelKey(value as MusicQuality))
  }
  return value.toUpperCase()
}

export function NowPlayingQualityBadge(): ReactElement | null {
  const [open, setOpen] = useState(false)
  const quality = useMusicPlayer((state) => state.streamQuality)
  const preview = useMusicPlayer((state) => state.preview)
  const track = useMusicPlayer(selectCurrentTrack)
  const requested = useMusicUi((state) => state.quality)
  const accountQuality = useMusicSettings((state) => state.server.quality)
  if (!quality || !track) return null
  const key = BADGED.has(quality) ? musicQualityLabelKey(quality as MusicQuality) : quality.toUpperCase()
  const actualLabel = BADGED.has(quality) ? musicText(key) : qualityLabel(quality)
  const requestedValue = track.provider === 'netease' ? requested : (track.sourceQuality || accountQuality)

  return (
    <span className="relative inline-flex">
      <button
        type="button"
        className="music-np__quality cursor-pointer"
        aria-expanded={open}
        aria-haspopup="dialog"
        aria-label={musicText('music.quality.card.open', { quality: actualLabel })}
        title={musicText('music.quality.card.open', { quality: actualLabel })}
        onClick={() => setOpen((value) => !value)}
      >
        {actualLabel}
      </button>
      {open && (
        <div
          role="dialog"
          aria-label={musicText('music.quality.card.title')}
          className="absolute end-0 top-full z-[var(--z-popover)] mt-2 w-64 rounded-[var(--r-md)] border border-[var(--border-subtle)] bg-[var(--bg-overlay)] p-3 text-left text-[length:var(--text-12)] text-[var(--text-secondary)] shadow-[var(--shadow-pop)]"
        >
          <p className="mb-2 font-semibold text-[var(--text-primary)]">{musicText('music.quality.card.title')}</p>
          <dl className="m-0 grid grid-cols-[auto_1fr] gap-x-3 gap-y-1">
            <dt className="text-[var(--text-tertiary)]">{musicText('music.quality.card.provider')}</dt>
            <dd className="m-0 truncate text-[var(--text-primary)]">{track.provider}</dd>
            <dt className="text-[var(--text-tertiary)]">{musicText('music.quality.card.requested')}</dt>
            <dd className="m-0 text-[var(--text-primary)]">{qualityLabel(requestedValue)}</dd>
            <dt className="text-[var(--text-tertiary)]">{musicText('music.quality.card.actual')}</dt>
            <dd className="m-0 text-[var(--text-primary)]">{actualLabel}</dd>
            <dt className="text-[var(--text-tertiary)]">{musicText('music.quality.card.format')}</dt>
            <dd className="m-0 text-[var(--text-primary)]">{track.format ? track.format.toUpperCase() : musicText('music.quality.unknown')}</dd>
          </dl>
          {preview && (
            <p className="mt-2 rounded-[var(--r-sm)] bg-[var(--bg-hover)] px-2 py-1 text-[length:var(--text-11)] text-[var(--text-tertiary)]">
              {musicText('music.quality.card.preview')}
            </p>
          )}
          <p className="mt-2 text-[length:var(--text-11)] leading-relaxed text-[var(--text-tertiary)]">
            {musicText('music.quality.card.hint')}
          </p>
        </div>
      )}
    </span>
  )
}