/** The tracks this deployment owns: uploads first, then remote WebDAV references, as real library rows. */
import { useEffect, useId, useMemo, useState, type ReactElement } from 'react'
import { formatBytes, formatDuration } from '@shared/music/format'
import { MUSIC_LIMITS } from '@shared/music/constants'
import type { MusicTrack } from '@shared/music/model'
import { Clock3, Download, HardDrive, ListChecks, Music, Pencil, Search, Trash2, WifiOff } from 'lucide-react'
import { Button } from '../../../components/primitives'
import { Checkbox, Input, Segmented, Select } from '../../../components/form'
import { Empty } from '../../../components/feedback'
import { Modal, confirm, type MenuItem } from '../../../components/overlay'
import { navigateToAddress } from '../../../lib/app-history'
import { useSession } from '../../../store/session'
import { useUi } from '../../../store/ui'
import { musicApi } from '../api'
import { useMusicQuery } from '../query'
import { pinyinKeysOf, usePinyinVersion } from '../../../lib/pinyin'
import { useMusicLibrary } from '../store/library'
import { useMusicPlayer } from '../store/player'
import { useMusicSettings } from '../store/settings'
import { listOfflineTracks, removeOfflineTrack, saveOfflineTrackFromStream } from '../offline/store'
import { OfflineLibraryPanel } from '../components/OfflineLibraryPanel'
import { SongList } from '../components/SongList'
import {
  mergeVisibleOrder,
  nextTrackSort,
  orderByManualIds,
  readTrackOrder,
  saveTrackOrder,
  sortTracks,
  trackSource,
  type MusicTrackSort,
  type MusicTrackSortKey,
  type MusicTrackSource,
} from '../track-order'
import { EditTrackDialog } from '../components/EditTrackDialog'
import { BatchEditTracksDialog } from '../components/BatchEditTracksDialog'
import { M3UActions } from '../components/M3UActions'
import { MusicStatCard } from './parts/StatCard'
import { LibraryHealthPanel } from '../components/LibraryHealthPanel'
import { LocalDevicePanel } from '../components/LocalDevicePanel'
import { SectionHeader } from '../components/SectionHeader'
import { useLocalDeviceStore, isLocalDeviceTrackId } from '../local-device/store'
import { LOCAL_DEVICE_SOURCE } from '../local-device/types'
import { musicText, type MusicMessageKey } from '../components/labels'
import { MusicPageBody, PageError } from './parts/PageState'
import { toastFailure } from './parts/P2QueryState'

type SourceFilter = 'all' | MusicTrackSource

const ORDER_KEY = 'inkstone.music.localOrder'
const SOURCE_OPTIONS: ReadonlyArray<{
  value: SourceFilter
  key: 'music.local.source_all' | 'music.song.source_r2' | 'music.song.source_local_device' | 'music.song.source_webdav' | 'music.song.source_alist'
}> = [
  { value: 'all', key: 'music.local.source_all' },
  { value: 'upload', key: 'music.song.source_r2' },
  { value: 'local-device', key: 'music.song.source_local_device' },
  { value: 'webdav', key: 'music.song.source_webdav' },
  { value: 'alist', key: 'music.song.source_alist' },
]

const SORT_PRESETS: ReadonlyArray<{ value: string; labelKey: MusicMessageKey; sort: MusicTrackSort | null }> = [
  { value: 'default', labelKey: 'music.local.sort_default', sort: null },
  { value: 'title', labelKey: 'music.local.sort_title', sort: { key: 'title', direction: 'asc' } },
  { value: 'album', labelKey: 'music.local.sort_album', sort: { key: 'album', direction: 'asc' } },
  { value: 'genre', labelKey: 'music.local.sort_genre', sort: { key: 'genre', direction: 'asc' } },
  { value: 'year', labelKey: 'music.local.sort_year', sort: { key: 'year', direction: 'desc' } },
  { value: 'rating', labelKey: 'music.local.sort_rating', sort: { key: 'rating', direction: 'desc' } },
  { value: 'duration', labelKey: 'music.local.sort_duration', sort: { key: 'duration', direction: 'asc' } },
  { value: 'size', labelKey: 'music.local.sort_size', sort: { key: 'size', direction: 'asc' } },
  { value: 'source', labelKey: 'music.local.sort_source', sort: { key: 'source', direction: 'asc' } },
]

export function LocalMusicPage(): ReactElement {
  const headingId = useId()
  const [editing, setEditing] = useState<MusicTrack | null>(null)
  const [filter, setFilter] = useState('')
  const pinyinVersion = usePinyinVersion()
  const [source, setSource] = useState<SourceFilter>('all')
  const [genreFilter, setGenreFilter] = useState('')
  const [yearFilter, setYearFilter] = useState('')
  const [ratingFilter, setRatingFilter] = useState('')
  const [offlineOnly, setOfflineOnly] = useState(false)
  const [offlineRevision, setOfflineRevision] = useState(0)
  const [savingIds, setSavingIds] = useState<ReadonlySet<string>>(new Set())
  const [sort, setSort] = useState<MusicTrackSort | null>(null)
  const [manualOrder, setManualOrder] = useState<string[]>(() => readTrackOrder(ORDER_KEY))
  const [selectionMode, setSelectionMode] = useState(false)
  const [selectedIds, setSelectedIds] = useState<ReadonlySet<string>>(new Set())
  const [playlistOpen, setPlaylistOpen] = useState(false)
  const [batchEditOpen, setBatchEditOpen] = useState(false)
  const [batchBusy, setBatchBusy] = useState(false)
  const [renderLimit, setRenderLimit] = useState(200)
  const [moreTracks, setMoreTracks] = useState<MusicTrack[]>([])
  const [morePage, setMorePage] = useState(1)
  const [moreHasMore, setMoreHasMore] = useState(false)
  const [loadingMore, setLoadingMore] = useState(false)
  const trackRevision = useMusicLibrary((state) => state.trackRevision)
  const userId = useSession((state) => state.user?.id ?? null)
  const offlineLimitMb = useMusicSettings((state) => state.local.offlineLimitMb)
  const playlists = useMusicLibrary((state) => state.playlists)
  const addPlaylistTracks = useMusicLibrary((state) => state.addPlaylistTracks)
  const query = useMusicQuery(async () => {
    const [uploads, downloads, webdav, alist] = await Promise.all([
      musicApi.tracks('upload', 1, MUSIC_LIMITS.trackListMax),
      musicApi.tracks('download', 1, MUSIC_LIMITS.trackListMax),
      musicApi.tracks('webdav', 1, MUSIC_LIMITS.trackListMax),
      musicApi.tracks('alist', 1, MUSIC_LIMITS.trackListMax),
    ])
    const answers = [uploads, downloads, webdav, alist]
    return {
      tracks: answers.flatMap((answer) => answer.items),
      hasMore: answers.some((answer) => answer.hasMore),
      total: answers.reduce((sum, answer) => sum + (answer.total ?? answer.items.length), 0),
    }
  }, [trackRevision])
  const localTracks = useLocalDeviceStore((state) => state.tracks)
  useEffect(() => {
    void useLocalDeviceStore.getState().initialize()
  }, [])
  const offlineQuery = useMusicQuery(() => listOfflineTracks(userId ?? ''), [userId, offlineRevision])
  const offlineIds = useMemo(() => new Set((offlineQuery.data ?? []).map((item) => item.trackId)), [offlineQuery.data])
  const serverTracks = useMemo(() => query.data?.tracks ?? [], [query.data])
  const baseTracks = useMemo(() => [...serverTracks, ...localTracks], [serverTracks, localTracks])
  const tracks = useMemo(() => {
    if (moreTracks.length === 0) return baseTracks
    const seen = new Set(baseTracks.map((track) => track.id))
    return [...baseTracks, ...moreTracks.filter((track) => !seen.has(track.id))]
  }, [baseTracks, moreTracks])
  const healthTracks = useMemo(
    () => tracks.filter((track) => track.source !== LOCAL_DEVICE_SOURCE),
    [tracks],
  )
  const totalCount = (query.data?.total ?? serverTracks.length) + localTracks.length
  // The first page's `hasMore` describes the server snapshot, not the page the reader has already
  // fetched: once every row is here, the button must go away even though that snapshot was short.
  const hasMore = moreHasMore || tracks.length < totalCount || (morePage === 1 && query.data?.hasMore === true)

  useEffect(() => {
    setMoreTracks([])
    setMorePage(1)
    setMoreHasMore(false)
  }, [query.data])
  const totalDuration = tracks.reduce((sum, track) => sum + track.durationMs, 0)
  const totalSize = tracks.reduce((sum, track) => sum + (track.size ?? 0), 0)
  const genreOptions = useMemo(
    () => [...new Set(tracks.map((track) => track.genre?.trim()).filter((value): value is string => Boolean(value)))]
      .sort((left, right) => left.localeCompare(right)),
    [tracks],
  )
  const yearOptions = useMemo(
    () => [...new Set(tracks.map((track) => track.year).filter((value): value is number => typeof value === 'number'))]
      .sort((left, right) => right - left),
    [tracks],
  )
  const sortSelectValue = useMemo(() => {
    if (!sort) return 'default'
    return SORT_PRESETS.find((preset) => preset.sort?.key === sort.key && preset.sort.direction === sort.direction)?.value ?? 'custom'
  }, [sort])

  const visible = useMemo(() => {
    const keyword = filter.trim().toLowerCase()
    const compactKeyword = keyword.replace(/\s+/g, '')
    let list = source === 'all' ? tracks : tracks.filter((track) => trackSource(track) === source)
    if (genreFilter) list = list.filter((track) => (track.genre ?? '') === genreFilter)
    if (yearFilter) list = list.filter((track) => String(track.year ?? '') === yearFilter)
    if (ratingFilter) {
      const minimum = Number(ratingFilter)
      list = list.filter((track) => (track.rating ?? 0) >= minimum)
    }
    if (offlineOnly) list = list.filter((track) => offlineIds.has(track.id))
    if (keyword) {
      list = list.filter((track) => {
        const haystack = `${track.title} ${track.artists.map((artist) => artist.name).join(' ')} ${track.album}`
        const foldedHaystack = haystack.toLowerCase()
        if (foldedHaystack.includes(keyword)) return true
        const keys = pinyinKeysOf(haystack)
        if (!keys) return false
        return keys.initials.includes(compactKeyword)
          || keys.full.replace(/\s+/g, '').includes(compactKeyword)
      })
    }
    if (sort) return sortTracks(list, sort)
    if (manualOrder.length > 0) return orderByManualIds(list, manualOrder)
    return list
  }, [tracks, filter, source, genreFilter, yearFilter, ratingFilter, offlineOnly, offlineIds, sort, manualOrder, pinyinVersion])

  const m3uTracks = useMemo(
    () => visible.filter((track) => track.source !== LOCAL_DEVICE_SOURCE),
    [visible],
  )
  const shown = useMemo(() => visible.slice(0, renderLimit), [visible, renderLimit])

  const selectedTracks = useMemo(
    () => shown.filter((track) => selectedIds.has(track.id)),
    [shown, selectedIds],
  )
  const serverSelectedTracks = useMemo(
    () => selectedTracks.filter((track) => track.source !== LOCAL_DEVICE_SOURCE),
    [selectedTracks],
  )
  const allVisibleSelected = shown.length > 0 && shown.every((track) => selectedIds.has(track.id))
  const someVisibleSelected = shown.some((track) => selectedIds.has(track.id))

  useEffect(() => {
    setSelectedIds(new Set())
    setRenderLimit(200)
  }, [filter, source, genreFilter, yearFilter, ratingFilter, offlineOnly, sort])

  // Deleting, filtering or changing pages must not leave invisible ids in the selection count.
  useEffect(() => {
    setSelectedIds((current) => {
      if (current.size === 0) return current
      const visibleIds = new Set(visible.map((track) => track.id))
      let changed = false
      const next = new Set<string>()
      for (const id of current) {
        if (visibleIds.has(id)) next.add(id)
        else changed = true
      }
      return changed ? next : current
    })
  }, [visible])

  const play = (track: MusicTrack, queue: readonly MusicTrack[]): void => {
    void useMusicPlayer.getState().playTrack(track, { queue })
  }

  const toggleOffline = async (track: MusicTrack): Promise<void> => {
    if (!userId || track.source === LOCAL_DEVICE_SOURCE) return
    const saved = offlineIds.has(track.id)
    if (saved) {
      const approved = await confirm({
        title: musicText('music.offline.remove'),
        description: musicText('music.offline.remove_body', { name: track.title }),
        confirmLabel: musicText('music.offline.remove'),
        tone: 'danger',
      })
      if (!approved) return
    }
    setSavingIds((current) => new Set(current).add(track.id))
    try {
      if (saved) {
        await removeOfflineTrack(userId, track.id)
        useUi.getState().toast({ title: musicText('music.offline.removed'), tone: 'success' })
      } else {
        await saveOfflineTrackFromStream(userId, track, musicApi.streamUrl(track.id), offlineLimitMb * 1024 * 1024)
        useUi.getState().toast({ title: musicText('music.offline.saved'), tone: 'success' })
      }
      setOfflineRevision((revision) => revision + 1)
    } catch (error) {
      toastFailure(musicText('music.offline.failed'), error)
    } finally {
      setSavingIds((current) => {
        const next = new Set(current)
        next.delete(track.id)
        return next
      })
    }
  }

  const offlineMenuItems = (track: MusicTrack): MenuItem[] => {
    if (track.source === LOCAL_DEVICE_SOURCE) return []
    return [{
      id: 'offline',
      label: musicText(savingIds.has(track.id) ? 'music.offline.saving' : offlineIds.has(track.id) ? 'music.offline.remove' : 'music.offline.save'),
      icon: offlineIds.has(track.id) ? <Trash2 size={14} /> : <Download size={14} />,
      disabled: savingIds.has(track.id),
      onSelect: () => { void toggleOffline(track) },
    }]
  }

  const loadMore = async (): Promise<void> => {
    const nextPage = morePage + 1
    setLoadingMore(true)
    try {
      const answers = await Promise.all([
        musicApi.tracks('upload', nextPage, MUSIC_LIMITS.trackListMax),
        musicApi.tracks('download', nextPage, MUSIC_LIMITS.trackListMax),
        musicApi.tracks('webdav', nextPage, MUSIC_LIMITS.trackListMax),
        musicApi.tracks('alist', nextPage, MUSIC_LIMITS.trackListMax),
      ])
      setMoreTracks((current) => [...current, ...answers.flatMap((answer) => answer.items)])
      setMorePage(nextPage)
      setMoreHasMore(answers.some((answer) => answer.hasMore))
    } catch (error) {
      toastFailure(musicText('music.local.load_more_failed'), error)
    } finally {
      setLoadingMore(false)
    }
  }

  const cycleSort = (key: MusicTrackSortKey): void => {
    setSort((current) => nextTrackSort(current, key))
  }

  const applyOrder = (reorderedVisible: string[]): void => {
    // `reorderedVisible` is only the filtered, rendered slice. Replace those ids inside the full
    // order so hidden tracks keep the positions the reader left them in.
    const base = sort
      ? sortTracks(tracks, sort)
      : manualOrder.length > 0
        ? orderByManualIds(tracks, manualOrder)
        : tracks
    const merged = mergeVisibleOrder(
      base.map((track) => track.id),
      shown.map((track) => track.id),
      reorderedVisible,
    )
    setSort(null)
    setManualOrder(merged)
    saveTrackOrder(ORDER_KEY, merged)
  }

  const reorder = (fromId: string, toId: string): void => {
    const ids = shown.map((track) => track.id)
    const from = ids.indexOf(fromId)
    const to = ids.indexOf(toId)
    if (from < 0 || to < 0) return
    const next = ids.slice()
    const [moved] = next.splice(from, 1)
    if (!moved) return
    next.splice(to, 0, moved)
    applyOrder(next)
  }

  const moveTrack = (trackId: string, direction: -1 | 1): void => {
    const ids = shown.map((track) => track.id)
    const index = ids.indexOf(trackId)
    const target = index + direction
    if (index < 0 || target < 0 || target >= ids.length) return
    const next = ids.slice()
    const [moved] = next.splice(index, 1)
    if (!moved) return
    next.splice(target, 0, moved)
    applyOrder(next)
  }

  const resetOrder = (): void => {
    setSort(null)
    setManualOrder([])
    saveTrackOrder(ORDER_KEY, [])
  }

  const toggleSelection = (track: MusicTrack): void => {
    setSelectedIds((current) => {
      const next = new Set(current)
      if (next.has(track.id)) next.delete(track.id)
      else next.add(track.id)
      return next
    })
  }

  const toggleSelectAll = (): void => {
    setSelectedIds(allVisibleSelected ? new Set() : new Set(shown.map((track) => track.id)))
  }

  const leaveSelection = (): void => {
    setSelectionMode(false)
    setSelectedIds(new Set())
  }

  const removeSelected = async (): Promise<void> => {
    const ids = [...selectedIds]
    if (ids.length === 0) return
    const localIds = ids.filter(isLocalDeviceTrackId)
    const serverIds = ids.filter((id) => !isLocalDeviceTrackId(id))
    const descriptionKey = localIds.length > 0 && serverIds.length === 0
      ? 'music.local.batch_remove_local_body'
      : localIds.length > 0
        ? 'music.local.batch_remove_mixed_body'
        : 'music.local.batch_remove_body'
    const approved = await confirm({
      title: musicText('music.local.batch_remove_title'),
      description: musicText(descriptionKey, {
        count: ids.length,
        local: localIds.length,
        server: serverIds.length,
      }),
      confirmLabel: musicText('music.local.remove_selected'),
      tone: 'danger',
    })
    if (!approved) return
    setBatchBusy(true)
    if (localIds.length > 0) {
      await useMusicPlayer.getState().removeTracksByIds(localIds)
      useLocalDeviceStore.getState().removeTracks(localIds)
    }
    const removed: string[] = []
    const skipped: Array<{ id: string }> = []
    try {
      // The route caps one request; a select-all action must not turn into a 400 after the first
      // hundred rows.
      for (let start = 0; start < serverIds.length; start += MUSIC_LIMITS.trackBatchMax) {
        const answer = await musicApi.deleteTracks(serverIds.slice(start, start + MUSIC_LIMITS.trackBatchMax))
        removed.push(...answer.removed)
        skipped.push(...answer.skipped)
      }
      if (removed.length > 0) await useMusicPlayer.getState().removeTracksByIds(removed)
      if (serverIds.length > 0) useMusicLibrary.getState().bumpTrackRevision()
      setSelectedIds(new Set())
      useUi.getState().toast({
        title: musicText('music.local.batch_removed', { count: localIds.length + removed.length }),
        description: skipped.length > 0
          ? musicText('music.local.batch_remove_partial', { count: skipped.length })
          : undefined,
        tone: skipped.length > 0 ? 'warning' : 'success',
      })
    } catch (error) {
      if (removed.length > 0) await useMusicPlayer.getState().removeTracksByIds(removed)
      if (serverIds.length > 0) {
        useMusicLibrary.getState().bumpTrackRevision()
        query.reload()
      }
      useUi.getState().toast({
        title: musicText('music.local.batch_remove_failed'),
        description: error instanceof Error ? error.message : String(error),
        tone: 'danger',
      })
    } finally {
      setBatchBusy(false)
    }
  }

  const addSelectedToPlaylist = (playlistId: string): void => {
    const playlistTracks = selectedTracks.filter((track) => track.source !== LOCAL_DEVICE_SOURCE)
    if (playlistTracks.length === 0) return
    void addPlaylistTracks(playlistId, playlistTracks)
      .then(() => {
        useUi.getState().toast({ title: musicText('music.song.added_to_playlist'), tone: 'success' })
        setPlaylistOpen(false)
        setSelectedIds(new Set())
      })
      .catch((error: unknown) => {
        useUi.getState().toast({
          title: musicText('music.song.action_failed'),
          description: error instanceof Error ? error.message : String(error),
          tone: 'danger',
        })
      })
  }

  const clearFilters = (): void => {
    setFilter('')
    setSource('all')
    setGenreFilter('')
    setYearFilter('')
    setRatingFilter('')
    setOfflineOnly(false)
  }

  const sourceOptions = SOURCE_OPTIONS.map((option) => ({ value: option.value, label: musicText(option.key) }))

  return (
    <MusicPageBody as="section" aria-labelledby={headingId}>
      <SectionHeader
        level={1}
        id={headingId}
        title={musicText('music.page.local')}
        description={musicText('music.local.description', { count: totalCount })}
      />

      <LocalDevicePanel />

      <div className="flex flex-wrap items-center gap-[var(--sp-2)]">
        <Input
          value={filter}
          leading={<Search size={14} aria-hidden="true" />}
          onClear={() => setFilter('')}
          clearLabel={musicText('music.local.clear_filter')}
          placeholder={musicText('music.local.filter_placeholder')}
          aria-label={musicText('music.local.filter_placeholder')}
          wrapperClassName="w-full sm:max-w-[280px]"
          onChange={(event) => setFilter(event.target.value)}
        />
        <Segmented
          value={source}
          options={sourceOptions}
          onChange={(value) => setSource(value)}
          size="sm"
          label={musicText('music.local.source_filter')}
        />
        <Button
          size="sm"
          variant={offlineOnly ? 'primary' : 'secondary'}
          aria-pressed={offlineOnly}
          icon={<WifiOff size={14} aria-hidden="true" />}
          onClick={() => setOfflineOnly((current) => !current)}
        >
          {musicText('music.offline.filter')}
        </Button>
        <Select
          density="sm"
          aria-label={musicText('music.local.filter_genre')}
          value={genreFilter}
          wrapperClassName="w-auto min-w-[110px]"
          onChange={(event) => setGenreFilter(event.target.value)}
        >
          <option value="">{musicText('music.local.all_genres')}</option>
          {genreOptions.map((genre) => <option key={genre} value={genre}>{genre}</option>)}
        </Select>
        <Select
          density="sm"
          aria-label={musicText('music.local.filter_year')}
          value={yearFilter}
          wrapperClassName="w-auto min-w-[100px]"
          onChange={(event) => setYearFilter(event.target.value)}
        >
          <option value="">{musicText('music.local.all_years')}</option>
          {yearOptions.map((year) => <option key={year} value={String(year)}>{year}</option>)}
        </Select>
        <Select
          density="sm"
          aria-label={musicText('music.local.filter_rating')}
          value={ratingFilter}
          wrapperClassName="w-auto min-w-[110px]"
          onChange={(event) => setRatingFilter(event.target.value)}
        >
          <option value="">{musicText('music.local.all_ratings')}</option>
          {[1, 2, 3, 4, 5].map((rating) => (
            <option key={rating} value={String(rating)}>
              {musicText('music.local.rating_at_least', { count: rating })}
            </option>
          ))}
        </Select>
        <Select
          density="sm"
          aria-label={musicText('music.local.sort_by')}
          value={sortSelectValue}
          wrapperClassName="w-auto min-w-[120px]"
          onChange={(event) => {
            const preset = SORT_PRESETS.find((entry) => entry.value === event.target.value)
            if (preset) setSort(preset.sort)
          }}
        >
          {sortSelectValue === 'custom' && <option value="custom">{musicText('music.local.sort_custom')}</option>}
          {SORT_PRESETS.map((preset) => (
            <option key={preset.value} value={preset.value}>{musicText(preset.labelKey)}</option>
          ))}
        </Select>
        <span className="text-[length:var(--text-11)] tabular-nums text-[var(--text-tertiary)]">
          {musicText('music.local.filter_count', { shown: visible.length, total: totalCount })}
        </span>
        {(sort || manualOrder.length > 0) && (
          <Button size="sm" variant="ghost" onClick={resetOrder}>
            {musicText('music.local.reset_order')}
          </Button>
        )}
        <div className="ms-auto flex items-center gap-[var(--sp-1)]">
          {selectionMode ? (
            <>
              <Checkbox
                checked={allVisibleSelected}
                indeterminate={someVisibleSelected && !allVisibleSelected}
                disabled={visible.length === 0}
                onChange={toggleSelectAll}
                label={musicText(allVisibleSelected ? 'music.local.clear_selection' : 'music.local.select_all')}
              />
              <Button size="sm" variant="ghost" onClick={leaveSelection}>
                {musicText('music.local.leave_selection')}
              </Button>
            </>
          ) : (
            <Button size="sm" variant="secondary" onClick={() => setSelectionMode(true)}>
              <ListChecks size={14} aria-hidden="true" />
              {musicText('music.local.select')}
            </Button>
          )}
        </div>
      </div>

      {tracks.length > 0 && (
        <div className="grid gap-[var(--sp-3)] sm:grid-cols-3">
          <MusicStatCard icon={<Music size={16} aria-hidden="true" />} label={musicText('music.local.stats.songs')} value={String(tracks.length)} />
          <MusicStatCard icon={<Clock3 size={16} aria-hidden="true" />} label={musicText('music.local.stats.duration')} value={formatDuration(totalDuration)} />
          <MusicStatCard icon={<HardDrive size={16} aria-hidden="true" />} label={musicText('music.local.stats.size')} value={formatBytes(totalSize)} />
        </div>
      )}

      <LibraryHealthPanel tracks={healthTracks} />
      {userId && (
        <OfflineLibraryPanel
          userId={userId}
          revision={offlineRevision}
          onChange={() => setOfflineRevision((revision) => revision + 1)}
        />
      )}

      <div className="flex flex-wrap items-center justify-between gap-[var(--sp-2)]">
        <M3UActions tracks={m3uTracks} />
        <Button variant="secondary" size="sm" onClick={() => navigateToAddress('/music/uploads')}>
          {musicText('music.cloud.manage_uploads')}
        </Button>
      </div>

      {selectionMode && (
        <div className="flex flex-wrap items-center gap-[var(--sp-2)] rounded-[var(--r-md)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-[var(--sp-3)] py-[var(--sp-2)]">
          <span className="text-[length:var(--text-12)] font-medium text-[var(--text-secondary)]">
            {musicText('music.local.selected_count', { count: selectedTracks.length })}
          </span>
          <Button
            size="sm"
            variant="secondary"
            disabled={serverSelectedTracks.length === 0 || batchBusy}
            onClick={() => setBatchEditOpen(true)}
          >
            <Pencil size={14} aria-hidden="true" />
            {musicText('music.local.batch_edit')}
          </Button>
          <Button
            size="sm"
            variant="secondary"
            disabled={serverSelectedTracks.length === 0 || playlists.length === 0}
            onClick={() => setPlaylistOpen(true)}
          >
            {musicText('music.local.add_selected_playlist')}
          </Button>
          <Button
            size="sm"
            variant="secondary"
            disabled={selectedTracks.length === 0 || batchBusy}
            loading={batchBusy}
            onClick={() => { void removeSelected() }}
          >
            <Trash2 size={14} aria-hidden="true" />
            {musicText('music.local.remove_selected')}
          </Button>
          <span className="text-[length:var(--text-11)] text-[var(--text-tertiary)]">
            {musicText('music.local.selection_hint')}
          </span>
        </div>
      )}

      {query.status === 'error' && !query.data ? (
        <PageError error={query.error} onRetry={query.reload} />
      ) : query.status === 'loading' && !query.data ? (
        <SongList loading onPlay={() => undefined} />
      ) : tracks.length === 0 ? (
        <Empty
          art="folder"
          title={musicText('music.local.empty')}
          description={musicText('music.local.empty_hint')}
          action={<Button variant="primary" onClick={() => navigateToAddress('/music/uploads')}>{musicText('music.cloud.manage_uploads')}</Button>}
        />
      ) : visible.length === 0 ? (
        <Empty
          art="search"
          compact
          title={musicText('music.local.no_filter_match')}
          description={musicText('music.local.no_filter_hint')}
          action={<Button variant="secondary" onClick={clearFilters}>{musicText('music.local.clear_filters')}</Button>}
        />
      ) : (
        <>
          <SongList
            tracks={shown}
            onPlay={play}
            onEditTrack={setEditing}
            onRemoveTrack={() => setSelectedIds(new Set())}
            extraMenuItemsFor={offlineMenuItems}
            offlineIds={offlineIds}
            columns={{ source: true, size: true }}
            sort={sort}
            onSort={cycleSort}
            selectionMode={selectionMode}
            selectedIds={selectedIds}
            onToggleSelect={toggleSelection}
            reorderable
            onReorder={reorder}
            onMoveTrack={moveTrack}
          />
          {hasMore && (
            <Button
              variant="secondary"
              loading={loadingMore}
              onClick={() => {
                void loadMore().then(() => setRenderLimit((limit) => limit + 200))
              }}
            >
              {musicText('music.local.load_more_server', { count: Math.max(0, totalCount - tracks.length) })}
            </Button>
          )}
          {shown.length < visible.length && (
            <Button
              variant="secondary"
              onClick={() => setRenderLimit((limit) => limit + 200)}
            >
              {musicText('music.local.load_more', { count: visible.length - shown.length })}
            </Button>
          )}
        </>
      )}

      <Modal
        open={playlistOpen}
        onClose={() => setPlaylistOpen(false)}
        title={musicText('music.local.add_selected_playlist')}
        width={420}
      >
        {playlists.length === 0 ? (
          <p className="text-[length:var(--text-12)] text-[var(--text-tertiary)]">{musicText('music.song.playlist_empty')}</p>
        ) : (
          <div className="flex flex-col gap-1">
            {playlists.map((playlist) => (
              <Button key={playlist.id} variant="ghost" className="justify-start" onClick={() => addSelectedToPlaylist(playlist.id)}>
                {playlist.name}
              </Button>
            ))}
          </div>
        )}
      </Modal>

      <BatchEditTracksDialog
        tracks={serverSelectedTracks}
        open={batchEditOpen}
        onClose={() => setBatchEditOpen(false)}
        onBusyChange={setBatchBusy}
        onCompleted={({ updated, failed }) => {
          useMusicLibrary.getState().bumpTrackRevision()
          useUi.getState().toast({
            title: failed > 0
              ? musicText('music.batch_edit.partial_title')
              : musicText('music.batch_edit.done_title', { count: updated }),
            description: failed > 0
              ? musicText('music.batch_edit.result_counts', { updated, failed })
              : undefined,
            tone: failed > 0 ? (updated > 0 ? 'warning' : 'danger') : 'success',
          })
        }}
      />

      <EditTrackDialog
        track={editing}
        open={editing !== null}
        onClose={() => setEditing(null)}
        onSaved={() => {
          setEditing(null)
          useMusicLibrary.getState().bumpTrackRevision()
        }}
      />
    </MusicPageBody>
  )
}
