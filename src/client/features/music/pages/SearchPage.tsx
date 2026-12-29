/**
 * Search: the box, the two lists that make an empty box useful, and one result panel per kind.
 *
 * The address owns the term. Typing replaces `?q=` after a 250 ms pause — a press of back after three
 * keystrokes must not land in the editor one character ago — while Enter, a hot word or a history row
 * commit immediately and record the term in the device's history. Results are always fetched for the
 * committed term, never for the half-typed one.
 *
 * The five result kinds share the page state but not a shape: songs are rows, everything else is a
 * card grid. Both keep the same Play and card semantics as the pages they open.
 */
import { useCallback, useEffect, useId, useMemo, useRef, useState, type ReactElement } from 'react'
import { Mic, Search, X } from 'lucide-react'
import { formatDuration } from '@shared/music/format'
import type { MusicSearchSuggestion } from '@shared/music/api'
import { MUSIC_SEARCH_TYPES, type MusicSearchType, type MusicTrack } from '@shared/music/model'
import { Badge, Button, IconButton } from '../../../components/primitives'
import { Switch } from '../../../components/form'
import { isTrackLikelyPreview } from '@shared/music/preview'
import { Empty, Skeleton } from '../../../components/feedback'
import { confirm } from '../../../components/overlay'
import { navigateToAddress, replaceAddress } from '../../../lib/app-history'
import { musicApi } from '../api'
import { MusicSearchBox } from '../components/MusicSearchBox'
import { RecognizeMusicDialog } from '../components/RecognizeMusicDialog'
import { MusicTabs } from '../components/Tabs'
import { Pager } from '../components/Pager'
import { SectionHeader } from '../components/SectionHeader'
import { SongList } from '../components/SongList'
import { musicText } from '../components/labels'
import { musicPathFor } from '../music-address'
import { useMusicQuery } from '../query'
import { useMusicUi } from '../store/ui'
import { CardGridSkeleton, MusicCard } from './parts/MediaCards'
import { MusicPageBody, PageError, TrackListSkeleton } from './parts/PageState'
import { playTracks } from './parts/playback'
import { createPagedQueueContinuation } from '../player/queue-continuation'
import { nextTrackSort, sortTracks, type MusicTrackSort } from '../track-order'

const DEBOUNCE_MS = 250
const PAGE_SIZE = 30
const PROVIDER_LABEL_KEYS: Record<string, import('../components/labels').MusicMessageKey> = {
  netease: 'music.provider.netease',
  qq: 'music.provider.qq',
  kugou: 'music.provider.kugou',
  kuwo: 'music.provider.kuwo',
  migu: 'music.provider.migu',
  bilibili: 'music.provider.bilibili',
  subsonic: 'music.provider.subsonic',
  custom: 'music.provider.custom',
}

function providerLabel(id: string): string {
  const key = PROVIDER_LABEL_KEYS[id]
  return key ? musicText(key) : id.toUpperCase()
}

const SEARCH_TYPE_KEYS: Record<MusicSearchType, import('../components/labels').MusicMessageKey> = {
  song: 'music.search.type.song',
  lyric: 'music.search.type.lyric',
  artist: 'music.search.type.artist',
  album: 'music.search.type.album',
  playlist: 'music.search.type.playlist',
  mv: 'music.search.type.mv',
  radio: 'music.search.type.radio',
  user: 'music.search.type.user',
}

function HotSearchesSkeleton(): ReactElement {
  return (
    <div
      role="status"
      aria-busy="true"
      aria-label={musicText('common.loading')}
      className="flex flex-wrap gap-2"
    >
      {Array.from({ length: 8 }, (_, index) => (
        <Skeleton key={index} className="h-8 w-24 rounded-full" />
      ))}
    </div>
  )
}

export interface SearchPageProps {
  query: string
  type?: string
  page?: number
  sources?: string
}

function searchAddressOf(term: string, type: MusicSearchType, page: number, sources: string[]): string {
  const params = new URLSearchParams()
  if (term) params.set('q', term)
  if (type !== 'song') params.set('type', type)
  if (page > 1) params.set('page', String(page))
  if (sources.length > 0) params.set('sources', sources.join(','))
  const text = params.toString()
  return text ? `/music/search?${text}` : '/music/search'
}

export function SearchPage({ query, type: initialType, page: initialPage, sources: initialSources }: SearchPageProps): ReactElement {
  const [text, setText] = useState(query)
  const [term, setTerm] = useState(query.trim())
  const [type, setType] = useState<MusicSearchType>(() => (
    initialType && (MUSIC_SEARCH_TYPES as readonly string[]).includes(initialType)
      ? initialType as MusicSearchType
      : 'song'
  ))
  const [page, setPage] = useState(initialPage && initialPage >= 1 ? initialPage : 1)
  const [sources, setSources] = useState<string[]>(() => {
    const raw = initialSources || (typeof window === 'undefined'
      ? ''
      : new URLSearchParams(window.location.search).get('sources') || '')
    return raw ? raw.split(',').map((value) => value.trim()).filter(Boolean) : []
  })
  /** The trimmed term whose address this box wrote last, so its own address echo cannot reset typing. */
  const addressed = useRef(query.trim())
  const hotId = useId()
  const historyId = useId()
  const history = useMusicUi((state) => state.searchHistory)
  const pushSearchHistory = useMusicUi((state) => state.pushSearchHistory)
  const removeSearchHistory = useMusicUi((state) => state.removeSearchHistory)
  const clearSearchHistory = useMusicUi((state) => state.clearSearchHistory)
  const searching = term.length > 0
  const providersQuery = useMusicQuery(() => musicApi.providers(), [])
  const providerOptions = (providersQuery.data?.items ?? []).filter(
    (item) => item.enabled && item.capabilities.search !== false,
  )
  const activeSources = sources.length > 0 ? sources : ['netease']
  const [onlyPlayable, setOnlyPlayable] = useState(false)
  const [sort, setSort] = useState<MusicTrackSort | null>(null)
  const [recognizeOpen, setRecognizeOpen] = useState(false)
  const openEntity = (kind: 'album' | 'artist', item: { id: string; name: string; provider?: string }): void => {
    const provider = item.provider ?? (activeSources.length === 1 ? activeSources[0] : 'netease')
    const info = providersQuery.data?.items.find((entry) => entry.id === provider)
    const supported = info ? info.capabilities[kind === 'album' ? 'albums' : 'artists'] !== false : provider === 'netease'
    if (!supported) {
      navigateToAddress(`/music/search?q=${encodeURIComponent(item.name)}&sources=${encodeURIComponent(provider)}`)
      return
    }
    navigateToAddress(musicPathFor({ kind, id: item.id, ...(provider !== 'netease' ? { source: provider } : {}) }))
  }
  const toggleSource = (id: string): void => {
    const next = (() => {
      const base = sources.length > 0 ? sources : ['netease']
      if (base.includes(id)) {
        if (base.length <= 1) return base
        return base.filter((value) => value !== id)
      }
      return [...base, id]
    })()
    setPage(1)
    setSources(next)
    replaceAddress(searchAddressOf(term, type, 1, next))
  }
  const hot = useMusicQuery(() => musicApi.hot(), [], { enabled: !searching })
  const selectedSources = sources.length > 0 ? sources : undefined
  const resultQuery = useMusicQuery(
    (signal) => (selectedSources
      ? musicApi.search(type, term, page, PAGE_SIZE, signal, selectedSources)
      : musicApi.search(type, term, page, PAGE_SIZE, signal)),
    [term, type, page, selectedSources?.join(',') ?? ''],
    { enabled: searching, keepPreviousData: false },
  )

  // Back/forward and a pasted link are the only writers of `query` the box did not produce itself.
  // The ref comparison is what keeps this effect from clipping the character a reader types between
  // the debounce's address write and the render that answers it.
  useEffect(() => {
    const next = query.trim()
    if (next === addressed.current) return
    addressed.current = next
    setText(query)
    setTerm(next)
    setPage(1)
  }, [query])

  useEffect(() => {
    if (!addressed.current) return
    replaceAddress(searchAddressOf(addressed.current, type, page, sources))
  }, [type, page, sources.join(',')])

  useEffect(() => {
    const next = text.trim()
    if (next === term) return
    const timer = window.setTimeout(() => {
      addressed.current = next
      setTerm(next)
      setPage(1)
      replaceAddress(searchAddressOf(next, type, 1, sources))
    }, DEBOUNCE_MS)
    return () => window.clearTimeout(timer)
  }, [text, term, type, sources])

  const sourcesKey = sources.join(',')
  useEffect(() => {
    setSort(null)
  }, [term, type, page, sourcesKey])

  const applyTerm = useCallback((value: string, remember: boolean): void => {
    const next = value.trim()
    addressed.current = next
    setText(next)
    setTerm(next)
    setPage(1)
    replaceAddress(searchAddressOf(next, type, 1, sources))
    if (remember && next) pushSearchHistory(next)
  }, [pushSearchHistory, type, sources])

  const pickSuggestion = useCallback((suggestion: MusicSearchSuggestion): void => {
    if (suggestion.kind === 'song') {
      applyTerm(suggestion.name, true)
      return
    }
    if (suggestion.kind === 'artist') {
      navigateToAddress(musicPathFor({ kind: 'artist', id: suggestion.id }))
      return
    }
    if (suggestion.kind === 'album') {
      navigateToAddress(musicPathFor({ kind: 'album', id: suggestion.id }))
      return
    }
    navigateToAddress(musicPathFor({ kind: 'playlist', id: suggestion.id }))
  }, [applyTerm])

  const clearHistory = (): void => {
    void confirm({
      title: musicText('music.search.history.clear_title'),
      description: musicText('music.search.history.clear_description'),
      confirmLabel: musicText('music.search.history.clear'),
      tone: 'danger',
    }).then((accepted) => {
      if (accepted) clearSearchHistory()
    })
  }

  const hotItems = hot.data?.items ?? []
  const hotLoading = hot.status === 'idle' || hot.status === 'loading'
  const result = resultQuery.data
  const searchingIdle = resultQuery.status === 'idle'
  const resultLabel = musicText(SEARCH_TYPE_KEYS[type])
  const failedSources = Object.keys(result?.sourceErrors ?? {})
  const orderedResultTracks = useMemo(() => {
    const tracks = result?.tracks ?? []
    const visible = type === 'song' && onlyPlayable
      ? tracks.filter((track) => !isTrackLikelyPreview(track))
      : tracks
    return sort ? sortTracks(visible, sort) : visible
  }, [result, type, onlyPlayable, sort])

  const playSearchResult = (track: MusicTrack, queue: readonly MusicTrack[]): void => {
    const continuation = result?.hasMore && queue[0]
      ? createPagedQueueContinuation({
          firstTrackId: queue[0].id,
          initialPage: page,
          initialHasMore: result.hasMore,
          fetchPage: (nextPage) => (selectedSources
            ? musicApi.search(type, term, nextPage, PAGE_SIZE, undefined, selectedSources)
            : musicApi.search(type, term, nextPage, PAGE_SIZE)),
        })
      : undefined
    playTracks(queue, track, continuation)
  }

  const noResults = (
    <Empty
      art="search"
      title={musicText('music.search.no_results.title')}
      description={musicText('music.search.no_results.description', { query: term })}
      action={(
        <Button variant="secondary" onClick={() => applyTerm('', false)}>
          {musicText('music.search.clear')}
        </Button>
      )}
    />
  )

  const renderCards = (): ReactElement => {
    if (!result) return <CardGridSkeleton />
    const hasError = resultQuery.status === 'error'
    const errorBar = hasError ? (
      <PageError compact error={resultQuery.error} onRetry={resultQuery.reload} />
    ) : null

    if (type === 'song' || type === 'lyric') {
      if (result.tracks.length === 0) return noResults
      const visibleTracks = orderedResultTracks
      const hiddenCount = result.tracks.length - visibleTracks.length
      return (
        <>
          {errorBar}
          {type === 'song' && (
            <div className="mb-[var(--sp-2)] flex flex-wrap items-center gap-[var(--sp-2)] text-[length:var(--text-12)] text-[var(--text-secondary)]">
              <Switch checked={onlyPlayable} onChange={setOnlyPlayable} label={musicText('music.search.only_playable')} />
              <span>{musicText('music.search.only_playable')}</span>
              {onlyPlayable && hiddenCount > 0 && (
                <span className="text-[var(--text-tertiary)]">{musicText('music.search.playable_hidden_count', { count: hiddenCount })}</span>
              )}
            </div>
          )}
          {visibleTracks.length === 0 ? noResults : (
            <SongList
              tracks={visibleTracks}
              columns={type === 'song' ? { source: true, size: true, format: true } : undefined}
              sort={sort}
              onSort={(key) => setSort((current) => nextTrackSort(current, key))}
              onPlay={(track, queue) => playSearchResult(track, queue)}
            />
          )}
        </>
      )
    }

    if (type === 'album') {
      if (result.albums.length === 0) return noResults
      return (
        <>
          {errorBar}
          <div className="music-card-grid">
            {result.albums.map((item) => (
              <MusicCard
                key={item.id}
                coverSrc={item.coverUrl}
                title={item.name}
                meta={item.artists.join(' / ') || musicText('music.common.track_count', { count: item.trackCount })}
                onOpen={() => openEntity('album', item)}
              />
            ))}
          </div>
        </>
      )
    }

    if (type === 'playlist') {
      if (result.playlists.length === 0) return noResults
      return (
        <>
          {errorBar}
          <div className="music-card-grid">
            {result.playlists.map((item) => (
              <MusicCard
                key={item.id}
                coverSrc={item.coverUrl}
                title={item.name}
                meta={item.creator || musicText('music.common.track_count', { count: item.trackCount })}
                onOpen={() => navigateToAddress(musicPathFor({ kind: 'playlist', id: item.id }))}
              />
            ))}
          </div>
        </>
      )
    }

    if (type === 'artist') {
      if (result.artists.length === 0) return noResults
      return (
        <>
          {errorBar}
          <div className="music-card-grid">
            {result.artists.map((item) => (
              <MusicCard
                key={item.id}
                round
                coverSrc={item.coverUrl}
                title={item.name}
                meta={musicText('music.common.albums', { count: item.albumCount })}
                onOpen={() => openEntity('artist', item)}
              />
            ))}
          </div>
        </>
      )
    }

    if (type === 'user') {
      if (result.users.length === 0) return noResults
      return (
        <>
          {errorBar}
          <div className="music-card-grid">
            {result.users.map((item) => (
              <MusicCard
                key={item.id}
                round
                coverSrc={item.avatarUrl}
                title={item.nickname}
                meta={item.signature}
                onOpen={() => navigateToAddress(musicPathFor({ kind: 'user', id: item.id }))}
              />
            ))}
          </div>
        </>
      )
    }

    if (type === 'mv') {
      if (result.mvs.length === 0) return noResults
      return (
        <>
          {errorBar}
          <div className="music-card-grid">
            {result.mvs.map((item) => (
              <MusicCard
                key={item.id}
                coverSrc={item.coverUrl}
                title={item.name}
                meta={item.artist}
                badge={<Badge>{formatDuration(item.durationMs)}</Badge>}
                onOpen={() => navigateToAddress(musicPathFor({ kind: 'mvDetail', id: item.id }))}
              />
            ))}
          </div>
        </>
      )
    }

    if (result.radios.length === 0) return noResults
    return (
      <>
        {errorBar}
        <div className="music-card-grid">
          {result.radios.map((item) => (
            <MusicCard
              key={item.id}
              coverSrc={item.coverUrl}
              title={item.name}
              meta={musicText('music.search.radio_programs', { count: item.programCount })}
              onOpen={() => navigateToAddress(musicPathFor({ kind: 'podcastDetail', id: item.id }))}
            />
          ))}
        </div>
      </>
    )
  }

  const loadingSkeleton = type === 'song' || type === 'lyric' ? <TrackListSkeleton /> : <CardGridSkeleton />

  const renderResults = (): ReactElement => {
    if (searchingIdle || resultQuery.status === 'loading') return loadingSkeleton
    if (resultQuery.status === 'error' && !result) {
      return <PageError error={resultQuery.error} onRetry={resultQuery.reload} />
    }
    if (!result) return loadingSkeleton

    const totalPages = Math.max(1, Math.ceil(result.total / PAGE_SIZE))
    return (
      <>
        {renderCards()}
        <Pager page={page} pageCount={totalPages} onChange={(next) => {
          setPage(next)
          replaceAddress(searchAddressOf(term, type, next, sources))
        }} />
      </>
    )
  }

  return (
    <MusicPageBody>
      <h1 className="sr-only">{musicText('music.page.search')}</h1>

      <form
        role="search"
        className="flex flex-col gap-2 md:flex-row md:items-center"
        onSubmit={(event) => {
          event.preventDefault()
          applyTerm(text, true)
        }}
      >
        <div className="w-full md:max-w-[560px]">
          <MusicSearchBox
            value={text}
            onChange={setText}
            onCommit={(value) => applyTerm(value, true)}
            onPickSuggestion={pickSuggestion}
          />
        </div>
        <Button type="submit" variant="primary" icon={<Search size={14} />}>
          {musicText('music.search.submit')}
        </Button>
        <Button
          type="button"
          variant="secondary"
          icon={<Mic size={14} />}
          title={musicText('music.recognize.ambient_only')}
          aria-description={musicText('music.recognize.humming_unavailable')}
          onClick={() => setRecognizeOpen(true)}
        >
          {musicText('music.recognize.open')}
        </Button>
      </form>

      <RecognizeMusicDialog open={recognizeOpen} onClose={() => setRecognizeOpen(false)} />

      {providerOptions.length > 1 && (
        <div role="group" aria-label={musicText('music.search.sources.label')} className="flex flex-wrap items-center gap-2">
          <span className="text-[length:var(--text-12)] text-[var(--text-tertiary)]">
            {musicText('music.search.sources.label')}
          </span>
          {providerOptions.map((item) => {
            const active = activeSources.includes(item.id)
            return (
              <Button
                key={item.id}
                size="sm"
                variant={active ? 'primary' : 'secondary'}
                aria-pressed={active}
                onClick={() => toggleSource(item.id)}
              >
                {providerLabel(item.id)}
              </Button>
            )
          })}
        </div>
      )}

      {searching ? (
        <>
          <MusicTabs
            value={type}
            items={MUSIC_SEARCH_TYPES.map((value) => ({
              value,
              label: musicText(SEARCH_TYPE_KEYS[value]),
            }))}
            onChange={(next) => {
              setType(next)
              setPage(1)
              replaceAddress(searchAddressOf(term, next, 1, sources))
            }}
            label={musicText('music.search.tabs.label')}
            idPrefix="music-search-tabs"
            panelId="music-search-panel"
          />
          {failedSources.length > 0 && (
            <div
              role="status"
              className="flex flex-wrap items-center justify-between gap-2 rounded-[var(--r-md)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 py-2"
            >
              <span className="text-[length:var(--text-12)] text-[var(--text-secondary)]">
                {failedSources.map((id) => musicText('music.search.source_failed', { source: providerLabel(id) })).join(', ')}
              </span>
              <Button size="sm" variant="ghost" onClick={resultQuery.reload}>
                {musicText('music.search.source_retry')}
              </Button>
            </div>
          )}
          <section role="tabpanel" id="music-search-panel" aria-labelledby={`music-search-tabs-tab-${type}`} aria-label={resultLabel} aria-busy={resultQuery.status === 'loading'}>
            {renderResults()}
          </section>
        </>
      ) : (
        <>
          {hot.status === 'error' && !hot.data && (
            <PageError compact error={hot.error} onRetry={hot.reload} />
          )}

          {hotLoading && !hot.data && <HotSearchesSkeleton />}

          {hotItems.length > 0 && (
            <section aria-labelledby={hotId}>
              <SectionHeader id={hotId} title={musicText('music.search.hot.title')} />
              <div className="flex flex-wrap gap-2">
                {hotItems.map((item, index) => (
                  <Button
                    key={`${item}-${index}`}
                    size="sm"
                    variant="secondary"
                    onClick={() => applyTerm(item, true)}
                  >
                    {item}
                  </Button>
                ))}
              </div>
            </section>
          )}

          {history.length > 0 && (
            <section aria-labelledby={historyId}>
              <SectionHeader
                id={historyId}
                title={musicText('music.search.history.title')}
                action={{ label: musicText('music.search.history.clear'), onClick: clearHistory }}
              />
              <ul className="m-0 flex list-none flex-wrap gap-2 p-0">
                {history.map((item) => (
                  <li
                    key={item}
                    className="flex items-center overflow-hidden rounded-full border border-[var(--border-subtle)] bg-[var(--bg-surface)]"
                  >
                    <button
                      type="button"
                      className="max-w-[220px] truncate px-3 py-1.5 text-[length:var(--text-12)] text-[var(--text-secondary)] transition-colors duration-[var(--dur-fast)] hover:text-[var(--text-primary)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-[var(--accent)]"
                      onClick={() => applyTerm(item, true)}
                    >
                      {item}
                    </button>
                    <IconButton
                      size="sm"
                      label={musicText('music.search.history.remove', { term: item })}
                      onClick={() => removeSearchHistory(item)}
                    >
                      <X size={12} />
                    </IconButton>
                  </li>
                ))}
              </ul>
            </section>
          )}

          {hot.status === 'ready' && hotItems.length === 0 && history.length === 0 && (
            <Empty
              art="search"
              title={musicText('music.search.empty.title')}
              description={musicText('music.search.empty.description')}
            />
          )}
        </>
      )}
    </MusicPageBody>
  )
}
