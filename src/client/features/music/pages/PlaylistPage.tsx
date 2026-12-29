/**
 * One playlist: the header that says what it is, the toolbar that makes a long list usable, and the
 * rows themselves.
 *
 * Local playlists search on the server with `q` across every page; online provider playlists keep
 * the in-page filter over the fetched page. Compact rows and "locate current" are the other two
 * tools a long list needs; neither changes what the player queued, which remains the list the pressed
 * row came from.
 */
import { useEffect, useMemo, useRef, useState, type ReactElement } from 'react'
import { Headphones, LocateFixed, MoreHorizontal, Play, Rows3, Search, Trash2 } from 'lucide-react'
import { musicArtistNames } from '@shared/music/format'
import { Button, IconButton } from '../../../components/primitives'
import { Input } from '../../../components/form'
import type { MenuItem } from '../../../components/overlay'
import { navigateToAddress } from '../../../lib/app-history'
import { musicApi } from '../api'
import type { MusicTrack } from '@shared/music/model'
import { Pager } from '../components/Pager'
import { SectionHeader } from '../components/SectionHeader'
import { PlaylistMenu } from '../components/PlaylistMenu'
import { SongList } from '../components/SongList'
import { musicText } from '../components/labels'
import { useMusicQuery } from '../query'
import { useMusicLibrary } from '../store/library'
import { selectCurrentTrack, useMusicPlayer } from '../store/player'
import { useMusicListening } from '../store/listening'
import { similarPlaylists } from '../recommendations'
import { DetailHero, DetailHeroSkeleton } from './parts/Hero'
import { MusicCard } from './parts/MediaCards'
import { MusicPageBody, PageError, TrackListSkeleton } from './parts/PageState'
import { toastFailure } from './parts/P2QueryState'
import { playTracks } from './parts/playback'

const PAGE_SIZE = 100

export interface PlaylistPageProps {
  id: string
  source?: string
}

export function PlaylistPage({ id, source }: PlaylistPageProps): ReactElement {
  const [page, setPage] = useState(1)
  const [filter, setFilter] = useState('')
  const [debouncedFilter, setDebouncedFilter] = useState('')
  const [compact, setCompact] = useState(false)
  const [loadingAll, setLoadingAll] = useState(false)
  const [itemsByPlaylist, setItemsByPlaylist] = useState<Record<string, readonly MusicTrack[]>>({})
  const listRef = useRef<HTMLDivElement>(null)
  const playAllController = useRef<AbortController | null>(null)
  const recentRecorded = useRef<string | null>(null)
  const current = useMusicPlayer(selectCurrentTrack)
  const localPlaylists = useMusicLibrary((state) => state.playlists)
  const localPlaylist = localPlaylists.find((playlist) => playlist.id === id) ?? null
  const listeningPlaylistId = useMusicListening((state) => state.playlistId)
  const listeningLoading = useMusicListening((state) => state.loading)
  const loadListening = useMusicListening((state) => state.load)
  const startListening = useMusicListening((state) => state.start)
  const leaveListening = useMusicListening((state) => state.leave)
  // An explicit source param wins (QQ dissids are also numeric); otherwise fall back to a local
  // playlist or numeric Netease id so deep links resolve on the first render.
  const provider: 'netease' | 'local' | 'qq' = source === 'qq'
    ? 'qq'
    : localPlaylist
      ? 'local'
      : source === 'netease' || /^\d+$/.test(id) ? 'netease' : 'local'
  const query = useMusicQuery(
    (signal) => provider === 'local'
      ? musicApi.playlist(id, provider, page, PAGE_SIZE, signal, debouncedFilter)
      : musicApi.playlist(id, provider, page, PAGE_SIZE, signal),
    [id, page, provider, debouncedFilter],
  )

  useEffect(() => {
    setPage(1)
    setFilter('')
    setDebouncedFilter('')
    setCompact(false)
    playAllController.current?.abort()
    playAllController.current = null
    setLoadingAll(false)
  }, [id])

  useEffect(() => {
    const timer = window.setTimeout(() => {
      setDebouncedFilter(filter.trim())
    }, 250)
    return () => window.clearTimeout(timer)
  }, [filter])

  useEffect(() => {
    setPage(1)
  }, [debouncedFilter])

  useEffect(() => () => {
    playAllController.current?.abort()
    playAllController.current = null
  }, [])

  useEffect(() => {
    if (localPlaylist) void loadListening(localPlaylist.id, localPlaylist.role)
  }, [localPlaylist?.id, localPlaylist?.role, loadListening])

  useEffect(() => {
    if (!localPlaylist || localPlaylist.role !== 'editor' || listeningPlaylistId === localPlaylist.id) return
    const timer = window.setInterval(() => { void loadListening(localPlaylist.id, 'editor') }, 5_000)
    return () => window.clearInterval(timer)
  }, [localPlaylist?.id, localPlaylist?.role, listeningPlaylistId, loadListening])

  const detail = query.data?.playlist.id === id ? query.data : null
  const tracks = detail?.tracks ?? []
  const similarPlaylistCandidates = useMemo(
    () => localPlaylists.filter((playlist) => playlist.id !== id && playlist.trackCount > 0).slice(0, 12),
    [localPlaylists, id],
  )

  useEffect(() => {
    const controller = new AbortController()
    setItemsByPlaylist({})
    // This shelf is best-effort: one unavailable local playlist must not block or fail the page
    // being viewed, so each optional request settles independently and failures are omitted.
    void Promise.allSettled(similarPlaylistCandidates.map(async (playlist) => {
      const answer = await musicApi.playlist(playlist.id, 'local', 1, 100, controller.signal)
      return [playlist.id, answer.tracks] as const
    })).then((results) => {
      if (controller.signal.aborted) return
      const loaded: Record<string, readonly MusicTrack[]> = {}
      for (const result of results) {
        if (result.status === 'fulfilled') loaded[result.value[0]] = result.value[1]
      }
      setItemsByPlaylist(loaded)
    })
    return () => controller.abort()
  }, [similarPlaylistCandidates])

  const similarLocalPlaylists = useMemo(() => similarPlaylists(
    tracks.map((track) => track.id),
    [...new Set(tracks.flatMap((track) => track.artists.map((artist) => artist.id)).filter(Boolean))],
    similarPlaylistCandidates,
    itemsByPlaylist,
    12,
  ), [tracks, similarPlaylistCandidates, itemsByPlaylist])

  useEffect(() => {
    if (!detail || recentRecorded.current === detail.playlist.id) return
    recentRecorded.current = detail.playlist.id
    void useMusicLibrary.getState().touchRecent({
      kind: 'playlist',
      providerId: detail.playlist.id,
      name: detail.playlist.name,
      coverUrl: detail.playlist.coverUrl,
    })
  }, [detail?.playlist.id])
  const needle = provider === 'local' ? debouncedFilter.toLocaleLowerCase() : filter.trim().toLocaleLowerCase()
  const visibleTracks = useMemo(() => {
    if (!needle || provider === 'local') return tracks
    return tracks.filter((track) => (
      track.title.toLocaleLowerCase().includes(needle)
      || track.album.toLocaleLowerCase().includes(needle)
      || musicArtistNames(track).toLocaleLowerCase().includes(needle)
    ))
  }, [tracks, needle, provider])
  const currentInList = current !== null && visibleTracks.some((track) => track.id === current.id)

  const locateCurrent = (): void => {
    const row = listRef.current?.querySelector<HTMLElement>('.music-row--active')
    if (!row) return
    const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches
    row.scrollIntoView({ block: 'center', behavior: reduced ? 'auto' : 'smooth' })
  }

  const canReorder = Boolean(localPlaylist && !debouncedFilter && !needle && tracks.length > 1)
  const reorderTracks = (fromId: string, toId: string): void => {
    if (!localPlaylist || !canReorder) return
    const ids = tracks.map((track) => track.id)
    const fromIndex = ids.indexOf(fromId)
    const toIndex = ids.indexOf(toId)
    if (fromIndex < 0 || toIndex < 0 || fromIndex === toIndex) return
    const next = [...ids]
    const [moved] = next.splice(fromIndex, 1)
    next.splice(toIndex, 0, moved!)
    void musicApi.reorderPlaylist(localPlaylist.id, next).then(() => query.reload()).catch((error: unknown) => {
      toastFailure(musicText('music.playlist.reorder_failed'), error)
    })
  }
  const moveTrack = (trackId: string, direction: -1 | 1): void => {
    if (!localPlaylist || !canReorder) return
    const ids = tracks.map((track) => track.id)
    const index = ids.indexOf(trackId)
    const target = index + direction
    if (index < 0 || target < 0 || target >= ids.length) return
    const next = [...ids]
    const [moved] = next.splice(index, 1)
    next.splice(target, 0, moved!)
    void musicApi.reorderPlaylist(localPlaylist.id, next).then(() => query.reload()).catch((error: unknown) => {
      toastFailure(musicText('music.playlist.reorder_failed'), error)
    })
  }

  const playAll = async (): Promise<void> => {
    if (loadingAll) return
    const controller = new AbortController()
    playAllController.current = controller
    setLoadingAll(true)
    try {
      const allTracks = await musicApi.playlistAll(id, provider, PAGE_SIZE, { signal: controller.signal })
      if (!controller.signal.aborted) playTracks(allTracks)
    } catch (error) {
      if (!controller.signal.aborted) toastFailure(musicText('music.playlist.load_failed'), error)
    } finally {
      if (playAllController.current === controller) {
        playAllController.current = null
        setLoadingAll(false)
      }
    }
  }

  if (!detail) {
    if (query.status === 'error') {
      return (
        <MusicPageBody>
          <PageError error={query.error} onRetry={query.reload} />
        </MusicPageBody>
      )
    }
    return (
      <MusicPageBody>
        <DetailHeroSkeleton />
        <TrackListSkeleton />
      </MusicPageBody>
    )
  }

  const pageCount = Math.max(1, Math.ceil(detail.total / PAGE_SIZE))
  const shown = localPlaylist ?? detail.playlist
  const meta = (
    <>
      {detail.playlist.creator && (
        <span>{musicText('music.playlist.creator', { name: detail.playlist.creator })}</span>
      )}
      <span>{musicText('music.common.track_count', { count: shown.trackCount })}</span>
    </>
  )

  return (
    <MusicPageBody>
      {query.status === 'error' && (
        <PageError compact error={query.error} onRetry={query.reload} />
      )}

      <DetailHero
        key={id}
        coverSrc={shown.coverUrl}
        eyebrow={musicText('music.playlist.eyebrow')}
        title={shown.name}
        meta={meta}
        description={shown.description}
        actions={(
          <div className="flex flex-wrap items-center gap-2">
            <Button
              variant="primary"
              icon={<Play size={14} />}
              disabled={tracks.length === 0}
              loading={loadingAll}
              onClick={() => {
                void playAll()
              }}
            >
              {musicText('music.common.play_all')}
            </Button>
            {localPlaylist && (
              <Button
                variant="secondary"
                icon={<Headphones size={14} />}
                loading={listeningLoading}
                disabled={listeningPlaylistId !== id && localPlaylist.role === 'editor'}
                onClick={() => {
                  if (listeningPlaylistId === id) {
                    void leaveListening()
                    return
                  }
                  if (localPlaylist.role === 'owner') {
                    void startListening(id, currentInList ? current?.id ?? null : null).catch((error: unknown) => {
                      toastFailure(musicText('music.listening.start_failed'), error)
                    })
                  }
                }}
              >
                {musicText(listeningPlaylistId === id
                  ? 'music.listening.leave'
                  : localPlaylist.role === 'owner'
                    ? 'music.listening.start'
                    : 'music.listening.waiting')}
              </Button>
            )}
            {localPlaylist && (
              <PlaylistMenu
                playlist={localPlaylist}
                onDeleted={() => navigateToAddress('/music/playlists')}
                onChanged={query.reload}
              >
                {(trigger) => (
                  <Button variant="secondary" icon={<MoreHorizontal size={14} />} {...trigger}>
                    {musicText('music.playlist.more')}
                  </Button>
                )}
              </PlaylistMenu>
            )}
          </div>
        )}
      />

      <div className="flex flex-col gap-2 md:flex-row md:items-center md:justify-between">
        <div className="w-full md:max-w-[320px]">
          <Input
            value={filter}
            leading={<Search size={14} aria-hidden="true" />}
            placeholder={musicText('music.playlist.search_placeholder')}
            aria-label={musicText('music.playlist.search_placeholder')}
            onChange={(event) => setFilter(event.target.value)}
          />
        </div>
        <div className="flex items-center gap-1">
          <IconButton
            label={musicText('music.playlist.compact')}
            active={compact}
            onClick={() => setCompact((value) => !value)}
          >
            <Rows3 size={15} />
          </IconButton>
          <IconButton
            label={musicText('music.playlist.locate')}
            disabled={!currentInList}
            onClick={locateCurrent}
          >
            <LocateFixed size={15} />
          </IconButton>
        </div>
      </div>

      <div ref={listRef}>
        <SongList
          variant={compact ? 'compact' : 'list'}
          tracks={visibleTracks}
          loading={query.status === 'loading'}
          onPlay={(track, queue) => playTracks(queue, track)}
          reorderable={canReorder}
          onReorder={reorderTracks}
          onMoveTrack={moveTrack ? (trackId, direction) => moveTrack(trackId, direction) : undefined}
          extraMenuItemsFor={localPlaylist?.role === 'editor' ? (track): MenuItem[] => [{
            id: 'remove-from-playlist',
            label: musicText('music.playlist.remove_track'),
            icon: <Trash2 size={14} />,
            tone: 'danger',
            separatorBefore: true,
            onSelect: () => {
              void useMusicLibrary.getState().removePlaylistTrack(localPlaylist.id, track.id).then((removed) => {
                if (!removed) {
                  toastFailure(musicText('music.playlist.remove_track_failed'), new Error(musicText('music.library.error.playlist')))
                  return
                }
                query.reload()
              })
            },
          }] : undefined}
          emptyAction={needle ? (
            <Button size="sm" variant="secondary" onClick={() => setFilter('')}>
              {musicText('music.playlist.clear_filter')}
            </Button>
          ) : (
            <Button
              size="sm"
              variant="secondary"
              onClick={() => navigateToAddress('/music')}
            >
              {musicText('music.common.discover')}
            </Button>
          )}
        />
      </div>

      <Pager
        page={page}
        pageCount={pageCount}
        onChange={(next) => {
          setPage(next)
          const reduced = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false
          listRef.current?.scrollIntoView({ block: 'start', behavior: reduced ? 'auto' : 'smooth' })
        }}
      />

      {similarLocalPlaylists.length > 0 && (
        <section aria-label={musicText('music.similar.playlists.title')} className="flex flex-col gap-[var(--sp-3)]">
          <SectionHeader
            title={musicText('music.similar.playlists.title')}
            description={musicText('music.similar.playlists.description')}
          />
          <div className="music-card-grid">
            {similarLocalPlaylists.map(({ item, reason }) => (
              <MusicCard
                key={item.id}
                coverSrc={item.coverUrl}
                title={item.name}
                meta={musicText(reason)}
                href={`/music/playlist/${encodeURIComponent(item.id)}`}
                onOpen={() => navigateToAddress(`/music/playlist/${encodeURIComponent(item.id)}`)}
              />
            ))}
          </div>
        </section>
      )}
    </MusicPageBody>
  )
}
