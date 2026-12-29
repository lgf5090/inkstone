/**
 * The phone-sized transport: artwork, title and the two presses a thumb needs.
 *
 * It is mounted instead of the desktop bar on a narrow shell (the stylesheet keeps it hidden above
 * the phone breakpoint, so a shell that renders both never shows two bars). The body is one button
 * that asks the shell to open the Now Playing layer; the play and next controls sit beside it so
 * neither gesture swallows the other.
 */
import type { ReactElement } from 'react'
import { Car, ChevronUp, Pause, PictureInPicture2, Play, SkipForward } from 'lucide-react'
import { formatDuration, musicArtistNames } from '@shared/music/format'
import { IconButton } from '../../../components/primitives'
import { selectCurrentTrack, useMusicPlayer } from '../store/player'
import { useMusicUi } from '../store/ui'
import { Cover } from './Cover'
import { musicText } from './labels'
import { openMusicPip, supportsDocumentPip } from '../player/pip'

export interface MiniPlayerProps {
  /** Opens the Now Playing layer; the shell decides which tab it starts on. */
  onOpenNowPlaying: () => void
}

export function MiniPlayer({ onOpenNowPlaying }: MiniPlayerProps): ReactElement | null {
  const current = useMusicPlayer(selectCurrentTrack)
  const status = useMusicPlayer((state) => state.status)
  const positionMs = useMusicPlayer((state) => state.positionMs)
  const durationMs = useMusicPlayer((state) => state.durationMs)
  const preview = useMusicPlayer((state) => state.preview)
  const toggle = useMusicPlayer((state) => state.toggle)
  const next = useMusicPlayer((state) => state.next)

  // With nothing in the queue the bar has no body to offer; the empty state belongs to the page and
  // to the desktop bar, not to a 64px strip that would only say "nothing".
  if (!current) return null

  const playing = status === 'playing'
  const total = durationMs || current.durationMs
  const position = total > 0 ? Math.min(total, Math.max(0, positionMs)) : 0
  const previewText = preview ? ` · ${musicText('music.playbar.preview')}` : ''
  const artistText = musicArtistNames(current)
  const durationText = formatDuration(current.durationMs)
  const expandLabel = `${musicText('music.miniplayer.expand')}: ${current.title}${previewText}, ${artistText} · ${durationText}`

  return (
    <div role="region" aria-label={musicText('music.miniplayer.label')} className="music-miniplayer">
      <progress
        className="music-miniplayer__progress"
        max={total > 0 ? total : 1}
        value={position}
        aria-hidden="true"
      />
      <button
        type="button"
        className="music-miniplayer__body"
        aria-label={expandLabel}
        onClick={onOpenNowPlaying}
      >
        <Cover trackId={current.id} src={current.coverUrl || undefined} version={current.updatedAt} size="sm" radius="sm" />
        <span className="music-miniplayer__text">
          <span className="music-miniplayer__title">
            {current.title}
            {previewText}
          </span>
          <span className="music-miniplayer__artist">
            {artistText} · {durationText}
          </span>
        </span>
        <ChevronUp size={14} aria-hidden="true" className="music-miniplayer__chevron" />
      </button>
      <IconButton
        label={musicText(playing ? 'music.playbar.pause' : 'music.playbar.play')}
        size="lg"
        active={playing}
        onClick={() => {
          void toggle()
        }}
      >
        {playing ? <Pause size={16} /> : <Play size={16} />}
      </IconButton>
      <IconButton
        label={musicText('music.driving.open')}
        size="lg"
        onClick={() => useMusicUi.getState().setDrivingModeOpen(true)}
      >
        <Car size={16} />
      </IconButton>
      {supportsDocumentPip() && (
        <IconButton
          label={musicText('music.miniplayer.pip')}
          size="lg"
          onClick={() => { void openMusicPip() }}
        >
          <PictureInPicture2 size={16} />
        </IconButton>
      )}
      <IconButton
        label={musicText('music.playbar.next')}
        size="lg"
        onClick={() => {
          void next()
        }}
      >
        <SkipForward size={16} />
      </IconButton>
    </div>
  )
}
