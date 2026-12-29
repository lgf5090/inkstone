/** The account's favourites: one table, sorting, search and removal with an undo toast. */
import { useEffect, useId, useMemo, useState, type ReactElement } from 'react'
import { Download, Play, Shuffle, WifiOff } from 'lucide-react'
import type { MusicFavoriteTrack, MusicTrack } from '@shared/music/model'
import { Empty } from '../../../components/feedback'
import { Button } from '../../../components/primitives'
import { Select } from '../../../components/form'
import { useSession } from '../../../store/session'
import { listOfflineTracks } from '../offline/store'
import { getLocale } from '../../../lib/i18n'
import { useDebounced } from '../../../lib/hooks'
import { navigateToAddress } from '../../../lib/app-history'
import { useUi } from '../../../store/ui'
import { useMusicQuery } from '../query'
import { musicPathFor } from '../music-address'
import { useMusicLibrary } from '../store/library'
import { useMusicPlayer } from '../store/player'
import { useMusicSettings } from '../store/settings'
import { SongList } from '../components/SongList'
import { MusicSearchField } from '../components/MusicSearchField'
import { M3UActions } from '../components/M3UActions'
import { musicText } from '../components/labels'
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
import type { MusicMessageKey } from '../components/labels'
import { runBatch, uniqueTracksByIdentity } from '../player/batch-run'
import { QueryError } from './parts/P2QueryState'
import { MusicPageBody } from './parts/PageState'

const ORDER_KEY = 'inkstone.music.favoriteOrder'
const SOURCE_LABEL_KEYS: Record<MusicTrackSource, MusicMessageKey> = {
  upload: 'music.song.source_r2',
  'local-device': 'music.song.source_local_device',
  webdav: 'music.song.source_webdav',
  alist: 'music.song.source_alist',
  online: 'music.song.source_online',
}

/** One in-flight library load for this page; StrictMode mounts its effect twice. */
let libraryLoad: Promise<void> | null = null

function waitForLibrary(): Promise<void> {
  if (useMusicLibrary.getState().status !== 'loading') return Promise.resolve()
  return new Promise((resolve) => {
    const unsubscribe = useMusicLibrary.subscribe((state) => {
      if (state.status === 'loading') return
      unsubscribe()
      resolve()
    })
  })
}

function loadLibrary(): Promise<void> {
  const status = useMusicLibrary.getState().status
  if (status === 'ready') return Promise.resolve()
  if (status === 'loading') return waitForLibrary()
  if (!libraryLoad) {
    libraryLoad = useMusicLibrary.getState().load().finally(() => {
      libraryLoad = null
    })
  }
  return libraryLoad
}

function pinnedFirst(left: MusicFavoriteTrack, right: MusicFavoriteTrack): number {
  return Number(Boolean(right.pinnedAt)) - Number(Boolean(left.pinnedAt))
}

function matchesKeyword(track: MusicTrack, keyword: string): boolean {
  if (!keyword) return true
  const haystack = `${track.title} ${track.artists.map((artist) => artist.name).join(' ')} ${track.album}`.toLowerCase()
  return haystack.includes(keyword)
}

export function FavoritesPage(): ReactElement {
  const [sort, setSort] = useState<MusicTrackSort | null>(null)
  const [manualOrder, setManualOrder] = useState<string[]>(() => readTrackOrder(ORDER_KEY))
  const [search, setSearch] = useState('')
  const settledSearch = useDebounced(search, 200)
  const [artistFilter, setArtistFilter] = useState('')
  const [sourceFilter, setSourceFilter] = useState('')
  const [formatFilter, setFormatFilter] = useState('')
  const [offlineOnly, setOfflineOnly] = useState(false)
  const [genreFilter, setGenreFilter] = useState('')
  const [yearFilter, setYearFilter] = useState('')
  const [downloading, setDownloading] = useState(false)
  const userId = useSession((state) => state.user?.id ?? null)
  const offlineQuery = useMusicQuery(() => listOfflineTracks(userId ?? ''), [userId])
  const offlineIds = useMemo(
    () => new Set((offlineQuery.data ?? []).map((item) => item.trackId)),
    [offlineQuery.data],
  )
  const [renderLimit, setRenderLimit] = useState(200)
  const headingId = useId()
  const favorites = useMusicLibrary((state) => state.favorites)
  const favoritesTotal = useMusicLibrary((state) => state.favoritesTotal)
  const favoritesComplete = useMusicLibrary((state) => state.favoritesComplete)
  const requestDownload = useMusicLibrary((state) => state.requestDownload)
  const settings = useMusicSettings((state) => state.server)

  // The library store is the write authority; this query only drives the initial load and the
  // retry so a removed favourite disappears from every page at once.
  const query = useMusicQuery(async () => {
    await loadLibrary()
    const current = useMusicLibrary.getState()
    if (current.status === 'error') {
      throw new Error(current.errorDetail ?? musicText(current.error ?? 'music.library.error.load'))
    }
    await current.loadAllFavorites()
    return useMusicLibrary.getState().favorites
  }, [])

  const artistOptions = useMemo(
    () => [...new Set(favorites.flatMap((track) => track.artists.map((artist) => artist.name.trim())).filter(Boolean))]
      .sort((left, right) => left.localeCompare(right)),
    [favorites],
  )
  const sourceOptions = useMemo(
    () => [...new Set(favorites.map((track) => trackSource(track)))].sort(),
    [favorites],
  )
  const formatOptions = useMemo(
    () => [...new Set(favorites.map((track) => track.format.trim()).filter(Boolean))].sort((left, right) => left.localeCompare(right)),
    [favorites],
  )
  const genreOptions = useMemo(
    () => [...new Set(favorites.map((track) => track.genre?.trim()).filter((value): value is string => Boolean(value)))]
      .sort((left, right) => left.localeCompare(right)),
    [favorites],
  )
  const yearOptions = useMemo(
    () => [...new Set(favorites.map((track) => track.year).filter((value): value is number => typeof value === 'number'))]
      .sort((left, right) => right - left),
    [favorites],
  )
  const hasFilters = Boolean(settledSearch.trim() || artistFilter || sourceFilter || formatFilter || offlineOnly || genreFilter || yearFilter)
  const clearFilters = (): void => {
    setSearch('')
    setArtistFilter('')
    setSourceFilter('')
    setFormatFilter('')
    setOfflineOnly(false)
    setGenreFilter('')
    setYearFilter('')
  }

  const sorted = useMemo(() => {
    const keyword = settledSearch.trim().toLowerCase()
    const filtered = favorites.filter((track) => {
      if (keyword && !matchesKeyword(track, keyword)) return false
      if (artistFilter && !track.artists.some((artist) => artist.name.trim() === artistFilter)) return false
      if (sourceFilter && trackSource(track) !== sourceFilter) return false
      if (formatFilter && track.format.trim() !== formatFilter) return false
      if (offlineOnly && !offlineIds.has(track.id)) return false
      if (genreFilter && (track.genre ?? '').trim() !== genreFilter) return false
      if (yearFilter && String(track.year ?? '') !== yearFilter) return false
      return true
    })
    const ordered = sort
      ? sortTracks(filtered, sort, getLocale())
      : manualOrder.length > 0
        ? orderByManualIds(filtered, manualOrder)
        : filtered
    // Pinning is a separate shelf rule: a header sort and a drag both stay inside the pinned block.
    return ordered.toSorted(pinnedFirst)
  }, [favorites, settledSearch, sort, manualOrder, artistFilter, sourceFilter, formatFilter, offlineOnly, offlineIds, genreFilter, yearFilter])

  const shown = useMemo(() => sorted.slice(0, renderLimit), [sorted, renderLimit])

  useEffect(() => {
    setRenderLimit(200)
  }, [settledSearch, sort, artistFilter, sourceFilter, formatFilter, offlineOnly, genreFilter, yearFilter])

  const shuffleAll = (): void => {
    if (sorted.length === 0) return
    const shuffled = [...sorted]
    for (let index = shuffled.length - 1; index > 0; index--) {
      const swap = Math.floor(Math.random() * (index + 1))
      ;[shuffled[index], shuffled[swap]] = [shuffled[swap]!, shuffled[index]!]
    }
    playTrack(shuffled[0]!, shuffled)
  }

  const playAll = (): void => {
    const first = sorted[0]
    if (!first) return
    void useMusicPlayer.getState().playTrack(first, { queue: sorted })
  }

  const downloadable = sorted.filter((track) => track.provider === 'netease')

  const downloadAll = async (): Promise<void> => {
    if (downloadable.length === 0) {
      useUi.getState().toast({ title: musicText('music.favorites.download_none'), tone: 'warning' })
      return
    }
    setDownloading(true)
    try {
      const queue = uniqueTracksByIdentity(downloadable)
      const result = await runBatch(queue, {
        concurrency: settings.downloadConcurrency,
        run: async (track) => {
          await requestDownload(track, settings.downloadQuality, settings.downloadFormat)
        },
      })
      const started = result.completed
      const failed = result.failed.length
      useUi.getState().toast({
        title: started > 0
          ? musicText('music.favorites.download_started', { count: started })
          : musicText('music.favorites.download_failed'),
        description: failed > 0 && started > 0
          ? musicText('music.favorites.download_partial', { count: failed })
          : undefined,
        tone: started === 0 ? 'danger' : failed > 0 ? 'warning' : 'success',
      })
    } finally {
      setDownloading(false)
    }
  }

  const playTrack = (track: MusicTrack, queue: readonly MusicTrack[]): void => {
    void useMusicPlayer.getState().playTrack(track, { queue })
  }

  const cycleSort = (key: MusicTrackSortKey): void => {
    setSort((current) => nextTrackSort(current, key))
  }

  const applyOrder = (reorderedVisible: string[]): void => {
    const base = sorted.map((track) => track.id)
    const merged = mergeVisibleOrder(
      base,
      shown.map((track) => track.id),
      reorderedVisible,
    )
    setSort(null)
    setManualOrder(merged)
    saveTrackOrder(ORDER_KEY, merged)
  }

  const reorder = (fromId: string, toId: string): void => {
    const fromTrack = shown.find((track) => track.id === fromId)
    const toTrack = shown.find((track) => track.id === toId)
    if (!fromTrack || !toTrack || Boolean(fromTrack.pinnedAt) !== Boolean(toTrack.pinnedAt)) return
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
    if (Boolean(shown[index]?.pinnedAt) !== Boolean(shown[target]?.pinnedAt)) return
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

  const discoverHref = musicPathFor({ kind: 'home' })
  const total = favoritesTotal || favorites.length
  const searchingOrFiltering = hasFilters

  return (
    <MusicPageBody as="section" aria-labelledby={headingId}>
      <header className="music-section-header">
        <div className="music-section-header__text">
          <h1 id={headingId} className="music-section-header__title">
            {musicText('music.page.favorites')}
          </h1>
          <p className="music-section-header__description">
            {musicText('music.favorites.count', { count: total })}
          </p>
        </div>
        <div className="music-favorites__toolbar">
          <Button
            variant="primary"
            icon={<Play size={14} />}
            disabled={sorted.length === 0}
            onClick={playAll}
          >
            {musicText('music.common.play_all')}
          </Button>
          <div className="flex flex-wrap items-center gap-[var(--sp-2)]" role="group" aria-label={musicText('music.favorites.export_group')}>
            <M3UActions tracks={sorted} />
            <Button
              variant="secondary"
              icon={<Download size={14} />}
              loading={downloading}
              disabled={downloadable.length === 0}
              onClick={() => {
                void downloadAll()
              }}
            >
              {musicText('music.favorites.download_all')}
            </Button>
          </div>
          <Button
            variant="secondary"
            icon={<Shuffle size={14} />}
            disabled={sorted.length === 0}
            onClick={shuffleAll}
          >
            {musicText('music.mode.shuffle')}
          </Button>
        </div>
      </header>

      <div className="flex flex-wrap items-center gap-[var(--sp-2)]">
        <MusicSearchField
          value={search}
          onChange={setSearch}
          label={musicText('music.local.filter_placeholder')}
          placeholder={musicText('music.local.filter_placeholder')}
        />
        <span className="text-[length:var(--text-11)] tabular-nums text-[var(--text-tertiary)]">
          {musicText('music.local.filter_count', { shown: sorted.length, total })}
        </span>
        {(sort || manualOrder.length > 0) && (
          <Button size="sm" variant="ghost" onClick={resetOrder}>
            {musicText('music.local.reset_order')}
          </Button>
        )}
      </div>

      <div className="flex flex-wrap items-center gap-[var(--sp-2)]">
        <Select
          density="sm"
          aria-label={musicText('music.favorites.filter_artist')}
          value={artistFilter}
          wrapperClassName="w-auto min-w-[120px]"
          onChange={(event) => setArtistFilter(event.target.value)}
        >
          <option value="">{musicText('music.favorites.all_artists')}</option>
          {artistOptions.map((artist) => <option key={artist} value={artist}>{artist}</option>)}
        </Select>
        <Select
          density="sm"
          aria-label={musicText('music.favorites.filter_source')}
          value={sourceFilter}
          wrapperClassName="w-auto min-w-[110px]"
          onChange={(event) => setSourceFilter(event.target.value)}
        >
          <option value="">{musicText('music.favorites.all_sources')}</option>
          {sourceOptions.map((source) => (
            <option key={source} value={source}>{musicText(SOURCE_LABEL_KEYS[source])}</option>
          ))}
        </Select>
        <Select
          density="sm"
          aria-label={musicText('music.favorites.filter_format')}
          value={formatFilter}
          wrapperClassName="w-auto min-w-[100px]"
          onChange={(event) => setFormatFilter(event.target.value)}
        >
          <option value="">{musicText('music.favorites.all_formats')}</option>
          {formatOptions.map((format) => <option key={format} value={format}>{format.toUpperCase()}</option>)}
        </Select>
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
        <Button
          size="sm"
          variant={offlineOnly ? 'primary' : 'secondary'}
          aria-pressed={offlineOnly}
          icon={<WifiOff size={14} aria-hidden="true" />}
          onClick={() => setOfflineOnly((current) => !current)}
        >
          {musicText('music.favorites.filter_offline')}
        </Button>
        {hasFilters && (
          <Button size="sm" variant="ghost" onClick={clearFilters}>
            {musicText('music.favorites.clear_filters')}
          </Button>
        )}
      </div>

      {query.status === 'error' && favorites.length > 0 && (
        <QueryError
          title={musicText('music.favorites.error')}
          detail={query.error}
          onRetry={query.reload}
        />
      )}

      {!favoritesComplete && (
        <p role="status" className="text-[length:var(--text-11)] text-[var(--text-tertiary)]">
          {musicText('music.favorites.partial', { loaded: favorites.length, total: favoritesTotal })}
        </p>
      )}

      {query.status === 'loading' && favorites.length === 0 ? (
        <SongList loading onPlay={() => undefined} />
      ) : query.status === 'error' && favorites.length === 0 ? (
        <QueryError
          title={musicText('music.favorites.error')}
          detail={query.error}
          onRetry={query.reload}
        />
      ) : favorites.length === 0 ? (
        <Empty
          art="starred"
          title={musicText('music.favorites.empty')}
          description={musicText('music.favorites.empty_hint')}
          action={(
            <Button variant="primary" onClick={() => navigateToAddress(discoverHref)}>
              {musicText('music.common.discover')}
            </Button>
          )}
        />
      ) : sorted.length === 0 ? (
        <Empty
          art="search"
          compact
          title={musicText('music.local.no_filter_match')}
          description={musicText('music.local.no_filter_hint')}
          action={(
            <Button variant="secondary" onClick={searchingOrFiltering ? clearFilters : resetOrder}>
              {searchingOrFiltering ? musicText('music.local.clear_filters') : musicText('music.local.reset_order')}
            </Button>
          )}
        />
      ) : (
        <>
          <SongList
            tracks={shown}
            onPlay={playTrack}
            columns={{ source: true, size: true }}
            sort={sort}
            onSort={cycleSort}
            reorderable
            onReorder={reorder}
            onMoveTrack={moveTrack}
          />
          {shown.length < sorted.length && (
            <Button
              variant="secondary"
              onClick={() => setRenderLimit((limit) => limit + 200)}
            >
              {musicText('music.favorites.load_more', { count: sorted.length - shown.length })}
            </Button>
          )}
        </>
      )}
    </MusicPageBody>
  )
}
