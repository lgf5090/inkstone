/**
 * One track in a list, a compact stack or a card grid.
 *
 * The row is a `<li>` holding a real `<button>`: the button is the press target that starts the
 * track, and the favourite and overflow controls are its siblings rather than children, so the row
 * never nests one control inside another. A right-click on the row opens the same menu at the
 * pointer; the overflow button opens it under itself.
 *
 * Playback activation is left entirely to the native button's click event; Enter and Space are
 * never re-handled in script, which would double-fire in browsers.
 */
import { memo, useRef, useState, type DragEvent, type ReactElement } from 'react'
import {
  AudioLines,
  Check,
  GripVertical,
  Heart,
  MoreHorizontal,
  Pin,
  Square,
} from 'lucide-react'
import { formatBytes, formatDuration, musicArtistNames, musicTrackAccess } from '@shared/music/format'
import type { MusicTrack } from '@shared/music/model'
import { isTrackLikelyPreview } from '@shared/music/preview'
import { cn } from '../../../lib/cn'
import { copyText } from '../../../lib/clipboard'
import { IconButton } from '../../../components/primitives'
import { Menu, Tooltip, confirm, useContextMenu, type MenuItem } from '../../../components/overlay'
import { useMusicLibrary } from '../store/library'
import { isTrackBlocked } from '../blocklist'
import { useMusicSettings } from '../store/settings'
import { useUi } from '../../../store/ui'
import { Cover } from './Cover'
import { musicText } from './labels'
import { trackSource } from '../track-order'
import { logger } from '../logger'
import { SongRowDialogs } from './SongRowDialogs'
import { buildSongRowMenu } from './song-row-menu'
import { useSongRowActions } from './song-row-actions'

export type SongRowVariant = 'list' | 'compact' | 'card'

export interface SongRowProps {
  track: MusicTrack
  /** Zero-based position in the list the row was rendered from. */
  index?: number
  variant?: SongRowVariant
  /** The track the player is pointed at, whether or not it is sounding. */
  active?: boolean
  /** The player is loading or sounding this track, which the state cell shows. */
  playing?: boolean
  /** A row a page cannot offer right now, with the sentence that explains why. */
  disabledReason?: string
  /** Extra or replacement menu rows. Omitted means the built-in "play next" row. */
  menuItems?: MenuItem[]
  extraMenuItems?: MenuItem[]
  offline?: boolean
  onPlay: (track: MusicTrack) => void
  /** Starts playback with the current list from this row onward; falls back to onPlay. */
  onPlayFromHere?: (track: MusicTrack) => void
  /** A page that owns an edit dialog can add the metadata action to the default menu. */
  onEditTrack?: (track: MusicTrack) => void
  /** A page that can remove a library row adds the destructive action to the default menu. */
  onRemoveTrack?: (track: MusicTrack) => void
  /** The library table's selection mode: pressing a row toggles it instead of starting playback. */
  selectionMode?: boolean
  selected?: boolean
  onToggleSelect?: () => void
  /** Show the source and size cells used by the merged "all music" table. */
  columns?: { source?: boolean; size?: boolean; format?: boolean }
  /** The library table's drag handle; keyboard users get the move actions in the menu. */
  reorderable?: boolean
  onDragStart?: (event: DragEvent<HTMLElement>) => void
  onDragEnd?: () => void
  onDragOver?: (event: DragEvent<HTMLLIElement>) => void
  onDrop?: (event: DragEvent<HTMLLIElement>) => void
  dragging?: boolean
  dropTarget?: boolean
  onMoveTrack?: (direction: -1 | 1) => void
  className?: string
}

function SongRowInner({
  track,
  index,
  variant = 'list',
  active = false,
  playing = false,
  disabledReason,
  menuItems,
  extraMenuItems,
  offline = false,
  onPlay,
  onPlayFromHere,
  onEditTrack,
  onRemoveTrack,
  selectionMode = false,
  selected = false,
  onToggleSelect,
  columns,
  reorderable = false,
  onDragStart,
  onDragEnd,
  onDragOver,
  onDrop,
  dragging = false,
  dropTarget = false,
  onMoveTrack,
  className,
}: SongRowProps): ReactElement {
  const favoriteEntry = useMusicLibrary((state) => state.favorites.find((entry) => entry.id === track.id))
  const favorite = Boolean(favoriteEntry)
  const toggleFavorite = useMusicLibrary((state) => state.toggleFavorite)
  const playlists = useMusicLibrary((state) => state.playlists)
  const addPlaylistTracks = useMusicLibrary((state) => state.addPlaylistTracks)
  const settings = useMusicSettings((state) => state.server)
  const context = useContextMenu()
  const [moreOpen, setMoreOpen] = useState(false)
  const [playlistOpen, setPlaylistOpen] = useState(false)
  const [lyricOpen, setLyricOpen] = useState(false)
  const moreRef = useRef<HTMLButtonElement>(null)
  const actions = useSongRowActions({
    track,
    settings,
    ...(onRemoveTrack ? { onRemoveTrack } : {}),
  })

  const requestPlay = (action: () => void): void => {
    if (!isTrackBlocked(track)) {
      action()
      return
    }
    void confirm({
      title: musicText('music.song.blocked_play_title'),
      description: musicText('music.song.blocked_play_desc', { title: track.title }),
      confirmLabel: musicText('music.song.blocked_play_confirm'),
      tone: 'default',
    }).then((approved) => {
      if (approved) action()
    }).catch((error: unknown) => {
      logger.warn('music/components/SongRow', '[inkstone] Blocked-track play confirmation failed:', error)
    })
  }

  const sourceKind = trackSource(track)
  const localDevice = sourceKind === 'local-device'
  const sourceLabel = sourceKind === 'upload'
    ? musicText('music.song.source_r2')
    : sourceKind === 'local-device'
      ? musicText('music.song.source_local_device')
      : sourceKind === 'webdav'
        ? musicText('music.song.source_webdav')
        : sourceKind === 'alist'
          ? musicText('music.song.source_alist')
          : musicText('music.song.source_online')
  const access = musicTrackAccess(track.fee)
  const accessLabel = musicText(`music.songlist.access_${access}`)

  const addToPlaylist = (playlistId: string): void => {
    void addPlaylistTracks(playlistId, [track]).then(() => {
      useUi.getState().toast({ title: musicText('music.song.added_to_playlist'), tone: 'success' })
      setPlaylistOpen(false)
    }).catch((error: unknown) => actions.fail(musicText('music.song.action_failed'), error))
  }
  const copy = (text: string): void => {
    void copyText(text).then((copied) => {
      useUi.getState().toast({
        title: musicText(copied ? 'music.song.copied' : 'music.song.copy_failed'),
        tone: copied ? 'success' : 'danger',
      })
    })
  }

  const items = buildSongRowMenu({
    track,
    favoriteEntry,
    favorite,
    playlists,
    ...(menuItems ? { menuItems } : {}),
    ...(extraMenuItems ? { extraMenuItems } : {}),
    onPlay,
    ...(onPlayFromHere ? { onPlayFromHere } : {}),
    ...(onEditTrack ? { onEditTrack } : {}),
    ...(onRemoveTrack ? { onRemoveTrack } : {}),
    ...(onMoveTrack ? { onMoveTrack } : {}),
    requestPlay,
    copy,
    actions,
    openPlaylist: () => setPlaylistOpen(true),
    openLyrics: () => setLyricOpen(true),
  })
  const hasMenu = items.length > 0
  const menuOpen = moreOpen || context.point !== null

  const rowButton = (
    <button
      type="button"
      className="music-row__main"
      aria-disabled={disabledReason ? true : undefined}
      aria-pressed={selectionMode ? selected : undefined}
      onClick={() => {
        if (selectionMode) {
          onToggleSelect?.()
          return
        }
        if (!disabledReason) requestPlay(() => onPlay(track))
      }}
    >
      <span
        className={cn(
          'music-row__state',
          active && !selectionMode && 'music-row__state--active',
          selectionMode && selected && 'music-row__state--selected',
        )}
        aria-hidden="true"
      >
        {selectionMode ? (
          selected ? <Check size={15} /> : <Square size={15} />
        ) : active ? (
          <AudioLines size={14} className={playing ? undefined : 'opacity-50'} />
        ) : index === undefined ? (
          '-'
        ) : (
          index + 1
        )}
      </span>
      <Cover trackId={track.id} src={track.coverUrl || undefined} version={track.updatedAt} size="sm" radius="sm" />
      <span className="music-row__text">
        <span className="music-row__title" title={track.title}>
          {track.title}
          {favoriteEntry?.pinnedAt && (
            <Pin
              size={11}
              role="img"
              aria-label={musicText('music.song.pinned')}
              className="ms-1 inline-block text-[var(--accent)] align-[-1px]"
            />
          )}
          {offline && (
            <span className="ms-1 inline-block rounded-[var(--r-sm)] bg-[var(--accent-soft)] px-1 align-[1px] text-[length:var(--text-9)] font-medium text-[var(--accent-on-soft)]">
              {musicText('music.offline.available')}
            </span>
          )}
        </span>
        <span className="music-row__meta" title={musicArtistNames(track)}>{musicArtistNames(track)}</span>
      </span>
      <span className="music-row__album" title={track.album}>{track.album}</span>
      {variant === 'list' && (
        <span className="music-row__access" data-access={access}>{accessLabel}{columns?.format && isTrackLikelyPreview(track) ? ' \u00b7 ' + musicText("music.song.access_preview_estimate") : ""}</span>
      )}
      {columns?.source && (
        <span className="music-row__source" data-source={sourceKind}>
          <span className="music-row__source-dot" aria-hidden="true" />
          {sourceLabel}
        </span>
      )}
      {columns?.size && (
        <span className="music-row__size">{columns?.format ? track.format.toUpperCase() + ' / ' : ''}{track.size === null ? '—' : formatBytes(track.size)}</span>
      )}
      <span className="music-row__duration">{formatDuration(track.durationMs)}</span>
    </button>
  )

  return (
    <li
      className={cn(
        'music-row',
        `music-row--${variant}`,
        (columns?.source || columns?.size || columns?.format) && 'music-row--library',
        selected && 'music-row--selected',
        dragging && 'music-row--dragging',
        dropTarget && 'music-row--drop-target',
        active && 'music-row--active',
        disabledReason && 'music-row--disabled',
        className,
      )}
      onContextMenu={hasMenu ? context.onContextMenu : undefined}
      onDragOver={onDragOver}
      onDrop={onDrop}
    >
      {reorderable && !selectionMode && (
        <span
          className="music-row__grip"
          draggable
          onDragStart={onDragStart}
          onDragEnd={onDragEnd}
          aria-hidden="true"
        >
          <GripVertical size={14} />
        </span>
      )}
      {disabledReason ? <Tooltip label={disabledReason}>{rowButton}</Tooltip> : rowButton}

      <div className="music-row__actions">
        {!localDevice && (
          <IconButton
            label={musicText(favorite ? 'music.song.unfavorite' : 'music.song.favorite')}
            size="xs"
            active={favorite}
            onClick={() => {
              void toggleFavorite(track)
            }}
          >
            <Heart size={14} className={favorite ? 'fill-current' : undefined} />
          </IconButton>
        )}
        {hasMenu && (
          <IconButton
            ref={moreRef}
            label={musicText('music.song.more')}
            size="xs"
            aria-haspopup="menu"
            aria-expanded={menuOpen}
            onClick={() => setMoreOpen(true)}
          >
            <MoreHorizontal size={15} />
          </IconButton>
        )}
      </div>

      {hasMenu && (
        <Menu
          anchor={context.point ?? moreRef}
          open={menuOpen}
          onClose={() => {
            setMoreOpen(false)
            context.close()
          }}
          items={items}
          align="end"
          width={220}
          label={musicText('music.song.menu')}
        />
      )}
      <SongRowDialogs
        track={track}
        lyricOpen={lyricOpen}
        onCloseLyric={() => setLyricOpen(false)}
        playlistOpen={playlistOpen}
        onClosePlaylist={() => setPlaylistOpen(false)}
        playlists={playlists}
        onPickPlaylist={addToPlaylist}
      />
    </li>
  )
}

export const SongRow = memo(SongRowInner)
