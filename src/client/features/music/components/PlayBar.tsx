/**
 * The persistent transport, in three zones: what is playing, the transport and progress, and the
 * toolbar that cycles the play mode and opens the rate menu, volume, lyrics, queue, equalizer, sleep
 * timer and source picker.
 *
 * The progress slider is `immediate`: a drag has to reach the audio element as it moves, and the
 * component's own coalescing would swallow the last value when the reader lets go. Times are printed
 * beside the slider instead of its numeric readout (hidden by the stylesheet), and the element keeps
 * the range semantics and the keyboard arrows for free.
 *
 * The favourite only returns on wide windows; the volume button opens the level popover and toggles
 * mute in the press itself. The mode control is a cycle rather than a menu, so one press always
 * changes the mode and the icon follows the store. On a phone the MiniPlayer and the full-screen
 * layer are the surfaces instead of this bar.
 */
import { useRef, useState, type ReactElement } from 'react'
import {
  Car,
  Heart,
  ListMusic,
  Mic2,
  Moon,
  MoreHorizontal,
  Music,
  Radio,
  SlidersHorizontal,
  Cast,
  Gauge,
  Pause,
  Play,
  FastForward,
  Repeat,
  Repeat1,
  Rewind,
  RotateCcw,
  Shuffle,
  Sparkles,
  SkipBack,
  SkipForward,
  Volume2,
  VolumeX,
  Wrench,
} from 'lucide-react'
import { formatDuration, musicArtistNames } from '@shared/music/format'
import { MUSIC_PLAY_MODES } from '@shared/music/model'
import { Badge, Button, IconButton, Spinner } from '../../../components/primitives'
import { Slider } from '../../../components/form'
import { Drawer, Menu, MenuSubmenuList, Tooltip } from '../../../components/overlay'
import { navigateToAddress } from '../../../lib/app-history'
import { Z_INDEX } from '../../../lib/z-index'
import { useMusicLibrary } from '../store/library'
import { selectCurrentTrack, useMusicPlayer } from '../store/player'
import { MUSIC_RATE_RANGE } from '../store/settings'
import { useMusicUi } from '../store/ui'
import { Cover } from './Cover'
import { EqPanel } from './EqPanel'
import { MusicToolboxDialog } from './MusicToolboxDialog'
import { SleepTimer } from './SleepTimer'
import { SourcePicker } from './SourcePicker'
import { useRemotePlayback } from './RemotePlaybackButton'
import { musicText } from './labels'

const RATE_STEPS: readonly number[] = [0.5, 0.75, 1, 1.25, 1.5, 2].filter(
  (rate) => rate >= MUSIC_RATE_RANGE.min && rate <= MUSIC_RATE_RANGE.max,
)

export function PlayBar(): ReactElement {
  const current = useMusicPlayer(selectCurrentTrack)
  const status = useMusicPlayer((state) => state.status)
  const positionMs = useMusicPlayer((state) => state.positionMs)
  const durationMs = useMusicPlayer((state) => state.durationMs)
  const volume = useMusicPlayer((state) => state.volume)
  const muted = useMusicPlayer((state) => state.muted)
  const rate = useMusicPlayer((state) => state.rate)
  const mode = useMusicPlayer((state) => state.queue.mode)
  const awaitingGesture = useMusicPlayer((state) => state.awaitingGesture)
  const preview = useMusicPlayer((state) => state.preview)
  const fallbackOriginal = useMusicPlayer((state) => state.fallbackOriginal)
  const restoreOriginalTrack = useMusicPlayer((state) => state.restoreOriginalTrack)
  const streamQuality = useMusicPlayer((state) => state.streamQuality)
  const error = useMusicPlayer((state) => state.error)
  const toggle = useMusicPlayer((state) => state.toggle)
  const next = useMusicPlayer((state) => state.next)
  const prev = useMusicPlayer((state) => state.prev)
  const seek = useMusicPlayer((state) => state.seek)
  const setVolume = useMusicPlayer((state) => state.setVolume)
  const toggleMute = useMusicPlayer((state) => state.toggleMute)
  const setRate = useMusicPlayer((state) => state.setRate)
  const setMode = useMusicPlayer((state) => state.setMode)
  const favorites = useMusicLibrary((state) => state.favorites)
  const toggleFavorite = useMusicLibrary((state) => state.toggleFavorite)
  const queueOpen = useMusicUi((state) => state.queueOpen)
  const nowPlayingOpen = useMusicUi((state) => state.nowPlayingOpen)
  const nowPlayingTab = useMusicUi((state) => state.nowPlayingTab)
  const toggleQueue = useMusicUi((state) => state.toggleQueue)
  const setNowPlayingOpen = useMusicUi((state) => state.setNowPlayingOpen)

  const [moreOpen, setMoreOpen] = useState(false)
  const [toolboxOpen, setToolboxOpen] = useState(false)
  const [panel, setPanel] = useState<'eq' | 'sleep' | 'source' | null>(null)
  const moreRef = useRef<HTMLButtonElement>(null)
  const remote = useRemotePlayback()

  const favorite = current ? favorites.some((entry) => entry.id === current.id) : false
  const playing = status === 'playing'
  const failed = status === 'error' && current !== null
  const loading = status === 'loading'
  const totalMs = durationMs || current?.durationMs || 0
  const totalSeconds = Math.max(1, Math.round(totalMs / 1000))
  const positionSeconds = Math.min(totalSeconds, Math.max(0, Math.round(positionMs / 1000)))
  // The slider shows the level a drag would restore, not 0: muting is a separate toggle.
  const volumePercent = Math.round(volume * 100)
  const qualityText = current ? `${current.format.toUpperCase()}${streamQuality ? ` · ${streamQuality}` : ''}` : ''
  const openArtist = (artistId: string): void => {
    setNowPlayingOpen(false)
    navigateToAddress(`/music/artist/${encodeURIComponent(artistId)}?source=${encodeURIComponent(current?.provider ?? '')}`)
  }

  const playLabel = failed
    ? 'music.playbar.retry'
    : playing
      ? 'music.playbar.pause'
      : 'music.playbar.play'
  const seekBy = (deltaMs: number): void => {
    if (!current) return
    seek(Math.max(0, Math.min(totalMs, positionMs + deltaMs)))
  }
  const ModeIcon = mode === 'shuffle'
    ? Shuffle
    : mode === 'repeatOne'
      ? Repeat1
      : mode === 'repeat'
        ? Repeat
        : mode === 'intelligence'
          ? Sparkles
          : ListMusic

  const playButton = (
    <IconButton
      className="music-playbar__play"
      size="lg"
      label={musicText(playLabel)}
      active={playing}
      aria-busy={loading || undefined}
      onClick={() => {
        void toggle()
      }}
    >
      {loading ? (
        <Spinner size={15} />
      ) : failed ? (
        <RotateCcw size={16} />
      ) : playing ? (
        <Pause size={16} />
      ) : (
        <Play size={16} />
      )}
    </IconButton>
  )

  if (!current) {
    return (
      <div
        role="region"
        aria-label={musicText('music.playbar.label')}
        className="music-playbar music-playbar--empty"
      >
        <div className="music-playbar__empty">
          <Music size={18} aria-hidden="true" />
          <span className="music-playbar__empty-text">
            <span className="music-playbar__empty-title">{musicText('music.playbar.empty')}</span>
            <span className="music-playbar__empty-hint">{musicText('music.playbar.hint')}</span>
          </span>
        </div>
      </div>
    )
  }

  return (
    <div
      role="region"
      aria-label={musicText('music.playbar.label')}
      className="music-playbar"
    >
      <div className="music-playbar__left">
        <button
          type="button"
          className="music-playbar__cover-button"
          aria-label={musicText('music.playbar.open_nowplaying')}
          onClick={() => setNowPlayingOpen(true, 'stage')}
        >
          <Cover trackId={current.id} src={current.coverUrl || undefined} version={current.updatedAt} size="sm" radius="sm" className="music-playbar__cover" />
        </button>
        <span className="music-playbar__meta">
          <span className="music-playbar__title">
            <button
              type="button"
              className="music-playbar__title-button"
              onClick={() => setNowPlayingOpen(true, 'stage')}
            >
              {current.title}
            </button>
            {preview && <Badge tone="warning">{musicText('music.playbar.preview')}</Badge>}
            {fallbackOriginal && (
              <>
                <Badge tone="warning">{musicText('music.player.fallback_source_badge')}</Badge>
                <Button size="sm" variant="ghost" onClick={() => { void restoreOriginalTrack() }}>
                  {musicText('music.player.restore_original_track')}
                </Button>
              </>
            )}
            <Button
              size="sm"
              variant="ghost"
              className="ms-1"
              aria-label={`${musicText('music.quality.open_card')}: ${qualityText}`}
              onClick={() => setPanel('source')}
            >
              {qualityText}
            </Button>
          </span>
          <span className="music-playbar__artist">
            {awaitingGesture
              ? musicText('music.playbar.resume')
              : current.artists.length > 0
                ? current.artists.map((artist, index) => (
                  <span key={`${artist.id}-${index}`}>
                    {artist.id
                      ? (
                        <button
                          type="button"
                          className="music-playbar__artist-link"
                          onClick={() => openArtist(artist.id)}
                        >
                          {artist.name}
                        </button>
                      )
                      : artist.name}
                    {index < current.artists.length - 1 ? ' / ' : ''}
                  </span>
                ))
                : musicArtistNames(current)}
          </span>
        </span>
        <IconButton
          className="music-playbar__favorite"
          label={musicText(favorite ? 'music.song.unfavorite' : 'music.song.favorite')}
          size="sm"
          active={favorite}
          onClick={() => {
            void toggleFavorite(current)
          }}
        >
          <Heart size={15} className={favorite ? 'fill-current' : undefined} />
        </IconButton>
      </div>

      <div className="music-playbar__center">
        <div className="music-playbar__transport">
          <Tooltip label={musicText('music.playbar.mode_cycle', { mode: musicText(`music.mode.${mode}`) })}>
            <IconButton
              label={musicText('music.playbar.mode_cycle', { mode: musicText(`music.mode.${mode}`) })}
              size="sm"
              onClick={() => {
                const index = MUSIC_PLAY_MODES.indexOf(mode)
                setMode(MUSIC_PLAY_MODES[(index + 1) % MUSIC_PLAY_MODES.length] ?? 'order')
              }}
            >
              <ModeIcon size={15} />
            </IconButton>
          </Tooltip>
          <span className="sr-only" role="status" aria-live="polite">{musicText(`music.mode.${mode}`)}</span>
          <Tooltip label={musicText('music.playbar.previous')}>
            <IconButton
              label={musicText('music.playbar.previous')}
              onClick={() => {
                void prev()
              }}
            >
              <SkipBack size={16} />
            </IconButton>
          </Tooltip>
          <IconButton label={musicText('music.playbar.rewind')} size="sm" onClick={() => seekBy(-10_000)}>
            <Rewind size={15} />
          </IconButton>
          {failed ? <Tooltip label={musicText(error ?? 'music.player.error.playback')}>{playButton}</Tooltip> : playButton}
          <IconButton label={musicText('music.playbar.forward')} size="sm" onClick={() => seekBy(10_000)}>
            <FastForward size={15} />
          </IconButton>
          <Tooltip label={musicText('music.playbar.next')}>
            <IconButton
              label={musicText('music.playbar.next')}
              onClick={() => {
                void next()
              }}
            >
              <SkipForward size={16} />
            </IconButton>
          </Tooltip>
        </div>
        <div className="music-playbar__progress">
          <span className="music-playbar__time">{formatDuration(positionMs)}</span>
          <Slider
            className="music-playbar__slider"
            label={musicText('music.playbar.progress')}
            value={positionSeconds}
            min={0}
            max={totalSeconds}
            step={1}
            suffix="s"
            immediate
            onChange={(value) => seek(value * 1000)}
          />
          <span className="music-playbar__time music-playbar__time--end">{formatDuration(totalMs)}</span>
        </div>
      </div>

      <div className="music-playbar__right">
        <div className="music-playbar__volume-wrap">
          <IconButton
            label={musicText(muted ? 'music.playbar.unmute' : 'music.playbar.mute')}
            size="sm"
            active={muted}
            onClick={() => toggleMute()}
          >
            {muted ? <VolumeX size={15} /> : <Volume2 size={15} />}
          </IconButton>
          <Slider
            className="music-playbar__volume"
            label={musicText('music.playbar.volume')}
            value={volumePercent}
            min={0}
            max={100}
            step={1}
            onChange={(value) => setVolume(value / 100)}
          />
        </div>
        <Tooltip label={musicText('music.playbar.lyrics')}>
          <IconButton
            label={musicText('music.playbar.lyrics')}
            size="sm"
            active={nowPlayingOpen && nowPlayingTab === 'lyrics'}
            onClick={() => setNowPlayingOpen(true, 'lyrics')}
          >
            <Mic2 size={15} />
          </IconButton>
        </Tooltip>
        <Tooltip label={musicText('music.playbar.queue')}>
          <IconButton
            label={musicText('music.playbar.queue')}
            size="sm"
            active={queueOpen}
            onClick={() => toggleQueue()}
          >
            <ListMusic size={15} />
          </IconButton>
        </Tooltip>
        <Button
          ref={moreRef}
          variant="ghost"
          size="sm"
          aria-label={musicText('music.playbar.more')}
          aria-haspopup="menu"
          aria-expanded={moreOpen}
          onClick={() => setMoreOpen(true)}
        >
          <MoreHorizontal size={15} />
        </Button>
        <Menu
          anchor={moreRef}
          open={moreOpen}
          onClose={() => setMoreOpen(false)}
          items={[
            {
              id: 'more-rate',
              label: `${musicText('music.playbar.rate', { rate })} · ${rate}×`,
              icon: <Gauge size={14} />,
              subItems: RATE_STEPS.map((value) => ({
                id: `rate-${value}`,
                label: `${value}×`,
                checked: Math.abs(rate - value) < 0.001,
              })),
              submenu: () => (
                <MenuSubmenuList
                  label={musicText('music.playbar.rate', { rate })}
                  items={RATE_STEPS.map((value) => ({
                    id: `rate-${value}`,
                    label: `${value}×`,
                    checked: Math.abs(rate - value) < 0.001,
                    onSelect: () => {
                      setRate(value)
                      setMoreOpen(false)
                    },
                  }))}
                />
              ),
            },
            ...(remote.available
              ? [{
                  id: 'more-remote',
                  label: remote.label,
                  icon: <Cast size={14} />,
                  disabled: remote.busy,
                  onSelect: () => { setMoreOpen(false); remote.prompt() },
                }]
              : []),
            {
              id: 'more-eq',
              label: musicText('music.panel.eq'),
              icon: <SlidersHorizontal size={14} />,
              onSelect: () => { setMoreOpen(false); setPanel('eq') },
            },
            {
              id: 'more-sleep',
              label: musicText('music.panel.sleep'),
              icon: <Moon size={14} />,
              onSelect: () => { setMoreOpen(false); setPanel('sleep') },
            },
            {
              id: 'more-source',
              label: musicText('music.panel.source'),
              icon: <Radio size={14} />,
              onSelect: () => { setMoreOpen(false); setPanel('source') },
            },
            {
              id: 'more-toolbox',
              label: musicText('music.toolbox.title'),
              icon: <Wrench size={14} />,
              onSelect: () => { setMoreOpen(false); setToolboxOpen(true) },
            },
            {
              id: 'more-driving',
              label: musicText('music.driving.open'),
              icon: <Car size={14} />,
              onSelect: () => { setMoreOpen(false); useMusicUi.getState().setDrivingModeOpen(true) },
            },
          ]}
          align="end"
          width={200}
          label={musicText('music.playbar.more')}
        />
        <MusicToolboxDialog open={toolboxOpen} onClose={() => setToolboxOpen(false)} />
        <Drawer
          open={panel !== null}
          onClose={() => setPanel(null)}
          side="right"
          width={340}
          title={panel ? musicText(`music.panel.${panel}`) : ''}
          bodyClassName="p-4"
          // The assistant dock lives at `--z-panel`; a panel the reader opened from the bar must sit
          // above it rather than under the column it may be covering.
          zIndex={Z_INDEX.workspace}
        >
          {panel === 'eq' && <EqPanel />}
          {panel === 'sleep' && <SleepTimer />}
          {panel === 'source' && <SourcePicker />}
        </Drawer>
      </div>
    </div>
  )
}
