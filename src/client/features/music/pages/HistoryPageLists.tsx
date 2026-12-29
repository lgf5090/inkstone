import { useMemo, type ReactElement } from 'react'
import { Trash2 } from 'lucide-react'
import { formatDuration, musicArtistNames } from '@shared/music/format'
import type { MusicRecentEntry, MusicTrack } from '@shared/music/model'
import { Empty } from '../../../components/feedback'
import { Button, IconButton } from '../../../components/primitives'
import { navigateToAddress } from '../../../lib/app-history'
import type { MusicHistoryItem } from '../store/library'
import { useMusicPlayer } from '../store/player'
import { musicPathFor } from '../music-address'
import { Cover } from '../components/Cover'
import { musicText } from '../components/labels'
import { MediaCard } from './parts/P2MediaCard'
import { QueryError, formatDateTime } from './parts/P2QueryState'

export interface PlayedItem {
  entry: MusicHistoryItem
  track: MusicTrack
}

export const RECENT_KIND_KEYS: Record<MusicRecentEntry['kind'], import('../components/labels').MusicMessageKey> = {
  playlist: 'music.page.playlist',
  album: 'music.page.album',
  radio: 'music.page.podcast',
  artist: 'music.page.artist',
}

export function dedupeConsecutive(items: readonly PlayedItem[]): PlayedItem[] {
  const out: PlayedItem[] = []
  let previousTrackId = ''
  for (const item of items) {
    if (item.track.id === previousTrackId) continue
    previousTrackId = item.track.id
    out.push(item)
  }
  return out
}

export function RecentGrid({
  entries,
  loading,
  error,
  onRetry,
  emptyTitle,
  emptyHint,
  discoverHref,
  searching,
  onClearSearch,
}: {
  entries: readonly MusicRecentEntry[]
  loading: boolean
  error: string | null
  onRetry: () => void
  emptyTitle: string
  emptyHint: string
  discoverHref: string
  searching: boolean
  onClearSearch: () => void
}): ReactElement {
  if (loading) {
    return (
      <div className="grid gap-[var(--sp-3)] sm:grid-cols-2 lg:grid-cols-3" role="status" aria-busy="true" aria-label={musicText('common.loading')}>
        {Array.from({ length: 3 }, (_, index) => (
          <div key={index} className="h-[74px] rounded-[var(--r-md)] bg-[var(--bg-sunken)]" />
        ))}
      </div>
    )
  }
  if (error) return <QueryError title={musicText('music.history.recent_error')} detail={error} onRetry={onRetry} />
  if (entries.length === 0) {
    return (
      <Empty
        art="folder"
        compact
        title={searching ? musicText('music.local.no_filter_match') : emptyTitle}
        description={searching ? musicText('music.local.no_filter_hint') : emptyHint}
        action={(
          <Button
            variant="secondary"
            onClick={searching ? onClearSearch : () => navigateToAddress(discoverHref)}
          >
            {searching ? musicText('music.local.clear_filters') : musicText('music.common.discover')}
          </Button>
        )}
      />
    )
  }
  return (
    <div className="music-card-grid">
      {entries.map((entry) => (
        <MediaCard
          key={entry.id}
          href={recentHref(entry)}
          title={entry.name}
          meta={musicText(RECENT_KIND_KEYS[entry.kind])}
          description={musicText('music.history.recent_meta', {
            date: formatDateTime(entry.lastPlayedAt),
            count: entry.playCount,
          })}
          coverUrl={entry.coverUrl}
        />
      ))}
    </div>
  )
}

export function HistoryList({
  items,
  loading,
  error,
  onRetry,
  onDelete,
  deletingId,
  emptyTitle,
  emptyHint,
  discoverHref,
  searching,
  onClearSearch,
}: {
  items: readonly PlayedItem[]
  loading: boolean
  error: string | null
  onRetry: () => void
  onDelete: (entry: MusicHistoryItem) => void
  deletingId: string | null
  emptyTitle: string
  emptyHint: string
  discoverHref: string
  searching: boolean
  onClearSearch: () => void
}): ReactElement {
  const queue = useMemo(() => items.map((item) => item.track), [items])
  const play = (track: MusicTrack): void => {
    void useMusicPlayer.getState().playTrack(track, { queue })
  }

  if (loading) {
    return (
      <ul className="flex flex-col gap-[var(--sp-0-5)]" role="status" aria-busy="true" aria-label={musicText('common.loading')}>
        {Array.from({ length: 6 }, (_, index) => (
          <li key={index} className="h-[52px] rounded-[var(--r-sm)] bg-[var(--bg-sunken)]" />
        ))}
      </ul>
    )
  }
  if (error) {
    return <QueryError title={musicText('music.history.error')} detail={error} onRetry={onRetry} />
  }
  if (items.length === 0) {
    return (
      <Empty
        art="archive"
        compact
        title={searching ? musicText('music.local.no_filter_match') : emptyTitle}
        description={searching ? musicText('music.local.no_filter_hint') : emptyHint}
        action={(
          <Button
            variant="secondary"
            onClick={searching ? onClearSearch : () => navigateToAddress(discoverHref)}
          >
            {searching ? musicText('music.local.clear_filters') : musicText('music.common.discover')}
          </Button>
        )}
      />
    )
  }

  return (
    <ul className="flex flex-col gap-[var(--sp-0-5)]">
      {items.map(({ entry, track }) => (
        <li
          key={entry.id}
          className="flex items-center gap-[var(--sp-1)] rounded-[var(--r-sm)] transition-colors duration-[var(--dur-fast)] hover:bg-[var(--bg-hover)]"
        >
          <button
            type="button"
            onClick={() => play(track)}
            className="flex min-w-0 flex-1 items-center gap-[var(--sp-3)] rounded-[var(--r-sm)] px-[var(--sp-2)] py-[var(--sp-1)] text-left focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-[var(--accent)]"
          >
            <Cover trackId={track.id} size="sm" />
            <span className="flex min-w-0 flex-1 flex-col gap-px">
              <span className="truncate text-[length:var(--text-13)] font-medium text-[var(--text-primary)]">
                {track.title}
              </span>
              <span className="truncate text-[length:var(--text-11)] text-[var(--text-tertiary)]">
                {musicText('music.history.row_meta', {
                  artist: musicArtistNames(track),
                  date: formatDateTime(entry.playedAt),
                })}
              </span>
            </span>
            <span className="shrink-0 text-[length:var(--text-11)] tabular text-[var(--text-quaternary)]">
              {formatDuration(track.durationMs)}
            </span>
          </button>
          <IconButton
            label={musicText('music.history.delete_track', { title: track.title })}
            size="sm"
            className="me-[var(--sp-1)]"
            disabled={deletingId === entry.id}
            onClick={() => onDelete(entry)}
          >
            <Trash2 size={14} />
          </IconButton>
        </li>
      ))}
    </ul>
  )
}

function recentHref(entry: MusicRecentEntry): string {
  switch (entry.kind) {
    case 'playlist':
      return musicPathFor({ kind: 'playlist', id: entry.providerId })
    case 'album':
      return musicPathFor({ kind: 'album', id: entry.providerId })
    case 'radio':
      return musicPathFor({ kind: 'podcastDetail', id: entry.providerId })
    case 'artist':
      return musicPathFor({ kind: 'artist', id: entry.providerId })
  }
}

export function recentOf(value: Record<string, unknown>): MusicRecentEntry | null {
  const kind = value.kind
  const providerId = value.providerId
  const name = value.name
  if (typeof kind !== 'string' || !Object.hasOwn(RECENT_KIND_KEYS, kind)) return null
  if (typeof providerId !== 'string' || !providerId) return null
  if (typeof name !== 'string' || !name) return null
  return {
    id: typeof value.id === 'string' ? value.id : `${kind}:${providerId}`,
    kind: kind as MusicRecentEntry['kind'],
    providerId,
    name,
    coverUrl: typeof value.coverUrl === 'string' ? value.coverUrl : '',
    lastPlayedAt: typeof value.lastPlayedAt === 'number' ? value.lastPlayedAt : 0,
    playCount: typeof value.playCount === 'number' ? value.playCount : 1,
  }
}
