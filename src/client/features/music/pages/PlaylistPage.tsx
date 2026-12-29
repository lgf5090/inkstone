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
import { Headphones, ListChecks, ListPlus, LocateFixed, MoreHorizontal, Play, Rows3, Search, Trash2 } from 'lucide-react'
import { musicArtistNames } from '@shared/music/format'
import { Button, IconButton } from '../../../components/primitives'
import { Input, Select } from '../../../components/form'
import { Modal, confirm, type MenuItem } from '../../../components/overlay'
import { getLocale } from '../../../lib/i18n'
import { useUi } from '../../../store/ui'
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
import { sortTracks, type MusicTrackSort } from '../track-order'

const PAGE_SIZE = 100
const VIEW_SORTS: ReadonlyArray<{ value: string; key: 'music.playlist.sort_default' | 'music.playlist.sort_title' | 'music.playlist.sort_duration' | 'music.playlist.sort_source' | 'music.playlist.sort_genre' | 'music.playlist.sort_year' | 'music.playlist.sort_rating'; sort: MusicTrackSort | null }> = [
  { value: 'default', key: 'music.playlist.sort_default', sort: null },
  { value: 'title', key: 'music.playlist.sort_title', sort: { key: 'title', direction: 'asc' } },
  { value: 'duration', key: 'music.playlist.sort_duration', sort: { key: 'duration', direction: 'asc' } },
  { value: 'source', key: 'music.playlist.sort_source', sort: { key: 'source', direction: 'asc' } },
  { value: 'genre', key: 'music.playlist.sort_genre', sort: { key: 'genre', direction: 'asc' } },
  { value: 'year', key: 'music.playlist.sort_year', sort: { key: 'year', direction: 'desc' } },
  { value: 'rating', key: 'music.playlist.sort_rating', sort: { key: 'rating', direction: 'desc' } },
]

export interface PlaylistPageProps {
  id: string
  source?: string
}

export function PlaylistPage({ id, source }: PlaylistPageProps): ReactElement {
  const [page, setPage] = useState(1)
  const [filter, setFilter] = useState('')
  const [debouncedFilter, setDebouncedFilter] = useState('')
  const [compact, setCompact] = useState(false)
  const [viewSort, setViewSort] = useState<MusicTrackSort | null>(null)
  const [selectionMode, setSelectionMode] = useState(false)
  const [selectedIds, setSelectedIds] = useState<ReadonlySet<string>>(new Set())
  const [moveOpen, setMoveOpen] = useState(false)
  const [moveTarget, setMoveTarget] = useState('')
  const [batchBusy, setBatchBusy] = useState(false)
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
    setViewSort(null)
    setSelectionMode(false)
    setSelectedIds(new Set())
    setMoveOpen(false)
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
  const displayedTracks = useMemo(
    () => viewSort ? sortTracks(visibleTracks, viewSort, getLocale()) : visibleTracks,
    [visibleTracks, viewSort],
  )
  const selectedTracks = useMemo(
    () => displayedTracks.filter((track) => selectedIds.has(track.id)),
    [displayedTracks, selectedIds],
  )
  const moveTargets = useMemo(
    () => localPlaylists.filter((playlist) => playlist.id !== id),
    [localPlaylists, id],
  )
  const allDisplayedSelected = displayedTracks.length > 0 && displayedTracks.every((track) => selectedIds.has(track.id))
  const currentInList = current !== null && visibleTracks.some((track) => track.id === current.id)
  const sortSelectValue = VIEW_SORTS.find((option) => (
    option.sort !== null && viewSort !== null && option.sort.key === viewSort.key && option.sort.direction === viewSort.direction
  ))?.value ?? 'default'

  const toggleSelected = (trackId: string): void => {
    setSelectedIds((previous) => {
      const next = new Set(previous)
      if (next.has(trackId)) next.delete(trackId)
      else next.add(trackId)
      return next
    })
  }

  const exitSelection = (): void => {
    setSelectionMode(false)
    setSelectedIds(new Set())
    setMoveOpen(false)
  }

  const enqueueSelected = (): void => {
    for (const track of selectedTracks) useMusicPlayer.getState().appendToQueue(track)
    useUi.getState().toast({ title: musicText('music.playlist.batch_enqueued', { count: selectedTracks.length }), tone: 'success' })
    exitSelection()
  }

  const removeSelected = async (): Promise<void> => {
    if (!localPlaylist || selectedTracks.length === 0) return
    const approved = await confirm({
      title: musicText('music.playlist.batch_remove_title'),
      description: musicText('music.playlist.batch_remove_body', { count: selectedTracks.length, name: localPlaylist.name }),
      confirmLabel: musicText('music.playlist.batch_remove'),
      tone: 'danger',
    })
    if (!approved) return
    setBatchBusy(true)
    let removed = 0
    try {
      for (const track of selectedTracks) {
        if (await useMusicLibrary.getState().removePlaylistTrack(localPlaylist.id, track.id)) removed += 1
      }
      useUi.getState().toast({ title: musicText('music.playlist.batch_removed', { count: removed }), tone: 'success' })
      query.reload()
      exitSelection()
    } catch (error) {
      toastFailure(musicText('music.playlist.batch_remove_failed'), error)
    } finally {
      setBatchBusy(false)
    }
  }

  const moveSelected = async (): Promise<void> => {
    if (!localPlaylist || !moveTarget || moveTarget === localPlaylist.id || selectedTracks.length === 0) return
    setBatchBusy(true)
    try {
      await musicApi.addPlaylistItems(moveTarget, selectedTracks)
      for (const track of selectedTracks) {
        await useMusicLibrary.getState().removePlaylistTrack(localPlaylist.id, track.id)
      }
      useUi.getState().toast({ title: musicText('music.playlist.batch_moved', { count: selectedTracks.length }), tone: 'success' })
      query.reload()
      exitSelection()
    } catch (error) {
      toastFailure(musicText('music.playlist.batch_move_failed'), error)
    } finally {
      setBatchBusy(false)
    }
  }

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
      {localPlaylist?.tags && localPlaylist.tags.length > 0 && <span>{localPlaylist.tags.join(' · ')}</span>}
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
        <div className="flex flex-wrap items-center gap-1">
          <Select
            density="sm"
            aria-label={musicText('music.playlist.view_sort')}
            value={sortSelectValue}
            wrapperClassName="w-auto min-w-[120px]"
            onChange={(event) => {
              const option = VIEW_SORTS.find((entry) => entry.value === event.target.value)
              if (option) setViewSort(option.sort)
            }}
          >
            {VIEW_SORTS.map((option) => (
              <option key={option.value} value={option.value}>{musicText(option.key)}</option>
            ))}
          </Select>
          {localPlaylist && (
            <IconButton
              label={musicText('music.playlist.select_mode')}
              active={selectionMode}
              onClick={() => {
                if (selectionMode) exitSelection()
                else setSelectionMode(true)
              }}
            >
              <ListChecks size={15} />
            </IconButton>
          )}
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

      {selectionMode && localPlaylist && (
        <div className="flex flex-wrap items-center gap-[var(--sp-2)] rounded-[var(--r-md)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-[var(--sp-3)] py-[var(--sp-2)]">
          <Button
            size="sm"
            variant="secondary"
            onClick={() => setSelectedIds(allDisplayedSelected ? new Set() : new Set(displayedTracks.map((track) => track.id)))}
            disabled={displayedTracks.length === 0}
          >
            {musicText(allDisplayedSelected ? 'music.playlist.select_none' : 'music.playlist.select_all')}
          </Button>
          <span className="text-[length:var(--text-11)] tabular-nums text-[var(--text-tertiary)]">
            {musicText('music.playlist.selected_count', { count: selectedTracks.length })}
          </span>
          <Button size="sm" variant="secondary" icon={<ListPlus size={14} />} disabled={selectedTracks.length === 0} onClick={enqueueSelected}>
            {musicText('music.playlist.batch_enqueue')}
          </Button>
          <Button
            size="sm"
            variant="secondary"
            disabled={selectedTracks.length === 0 || moveTargets.length === 0 || batchBusy}
            onClick={() => {
              setMoveTarget(moveTargets[0]?.id ?? '')
              setMoveOpen(true)
            }}
          >
            {musicText('music.playlist.batch_move')}
          </Button>
          <Button
            size="sm"
            variant="secondary"
            icon={<Trash2 size={14} />}
            disabled={selectedTracks.length === 0 || batchBusy}
            onClick={() => { void removeSelected() }}
          >
            {musicText('music.playlist.batch_remove')}
          </Button>
          <Button size="sm" variant="ghost" onClick={exitSelection}>
            {musicText('common.cancel')}
          </Button>
        </div>
      )}

      <div ref={listRef}>
        <SongList
          variant={compact ? 'compact' : 'list'}
          tracks={displayedTracks}
          loading={query.status === 'loading'}
          onPlay={(track, queue) => playTracks(queue, track)}
          selectionMode={selectionMode}
          selectedIds={selectedIds}
          onToggleSelect={(track) => toggleSelected(track.id)}
          reorderable={canReorder && !selectionMode}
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

      <Modal
        open={moveOpen}
        onClose={() => { if (!batchBusy) setMoveOpen(false) }}
        title={musicText('music.playlist.batch_move_title')}
        width={420}
        dismissible={!batchBusy}
      >
        <div className="flex flex-col gap-[var(--sp-3)]">
          <p className="text-[length:var(--text-12)] text-[var(--text-secondary)]">
            {musicText('music.playlist.batch_move_body', { count: selectedTracks.length })}
          </p>
          <Select
            value={moveTarget}
            aria-label={musicText('music.playlist.batch_move_target')}
            onChange={(event) => setMoveTarget(event.target.value)}
            disabled={batchBusy}
          >
            {moveTargets.map((playlist) => (
              <option key={playlist.id} value={playlist.id}>{playlist.name}</option>
            ))}
          </Select>
          <div className="flex justify-end gap-2">
            <Button type="button" size="sm" variant="ghost" disabled={batchBusy} onClick={() => setMoveOpen(false)}>
              {musicText('common.cancel')}
            </Button>
            <Button type="button" size="sm" variant="primary" loading={batchBusy} disabled={!moveTarget} onClick={() => { void moveSelected() }}>
              {musicText('music.playlist.batch_move_confirm')}
            </Button>
          </div>
        </div>
      </Modal>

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
