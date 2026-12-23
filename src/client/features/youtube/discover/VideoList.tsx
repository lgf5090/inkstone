import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { CheckSquare, ChevronLeft, ChevronRight, Tags, Trash2 } from 'lucide-react'
import type { MessageKey } from '@shared/locales/en-US'
import type { YouTubeAddress, YouTubeTag, YouTubeTagNode, YouTubeVideo } from '@shared/youtube/model'
import { buildTagTree, rangeCutoff } from '@shared/youtube/model'
import { t } from '../../../lib/i18n'
import { Button } from '../../../components/primitives'
import { Empty, LoadingBlock, Skeleton } from '../../../components/feedback'
import { confirm, Menu, type MenuItem } from '../../../components/overlay'
import { useUi } from '../../../store/ui'
import { fetchChannelVideos, fetchDiscover, fetchPlaylistVideos } from '../api'
import { messageOf } from '../errors'
import { useYoutubeStore } from '../store'
import { LibraryMetadataRefreshButton } from '../LibraryMetadataRefreshButton'
import { filterPopular, matchesVideoQuery } from './popular-filter'
import { VideoRow } from './VideoRow'

type ListMode = 'popular' | 'search' | 'channel' | 'playlist' | 'library' | 'feed'
type LoadStatus = 'loading' | 'ready' | 'error'

export function VideoList({
  address,
  refreshKey,
  selectedId,
  onSelect,
  onSummary,
  onBusyChange,
  onVideoFound,
  onPageChange,
}: {
  address: YouTubeAddress
  refreshKey: number
  selectedId: string | null
  onSelect: (video: YouTubeVideo) => void
  onSummary: (count: number, total: number) => void
  onBusyChange: (busy: boolean) => void
  onVideoFound: (video: YouTubeVideo | null) => void
  onPageChange?: (pageToken: string | null) => void
}) {
  const view = address.view
  const mode: ListMode =
    view.kind === 'explore'
      ? address.q.trim()
        ? 'search'
        : 'popular'
      : view.kind === 'library' || view.kind === 'tag'
        ? 'library'
        : view.kind
  const submittedQuery = mode === 'search' ? address.q.trim() : ''
  const channelId = view.kind === 'channel' ? view.channelId : ''
  const playlistId = view.kind === 'playlist' ? view.playlistId : ''
  const { sort, range } = address
  const rangeNow = useMemo(() => Date.now(), [range])
  const searchAfter = range === 'all' ? null : new Date(rangeCutoff(range, rangeNow)!).toISOString()

  const library = useYoutubeStore((state) => state.library)
  const libraryStatus = useYoutubeStore((state) => state.libraryStatus)
  const libraryError = useYoutubeStore((state) => state.libraryError)
  const reloadLibrary = useYoutubeStore((state) => state.reloadLibrary)
  const saveVideo = useYoutubeStore((state) => state.saveVideo)
  const deleteVideos = useYoutubeStore((state) => state.deleteVideos)

  const [status, setStatus] = useState<LoadStatus>(mode === 'library' ? 'ready' : 'loading')
  const [error, setError] = useState<string | null>(null)
  const [remote, setRemote] = useState<YouTubeVideo[]>([])
  const [total, setTotal] = useState(0)
  const [pager, setPager] = useState<{ tokens: string[]; index: number }>({ tokens: [''], index: 0 })
  const [nextToken, setNextToken] = useState<string | null>(null)
  const [selectionActive, setSelectionActive] = useState(false)
  const [checkedIds, setCheckedIds] = useState<Set<string>>(() => new Set())
  const [batchBusy, setBatchBusy] = useState(false)
  const [batchProgress, setBatchProgress] = useState<{ completed: number; total: number } | null>(null)
  const [tagMenuOpen, setTagMenuOpen] = useState(false)
  const tagMenuAnchor = useRef<HTMLButtonElement>(null)
  const generationRef = useRef(0)
  const abortRef = useRef<AbortController | null>(null)
  const onPageChangeRef = useRef(onPageChange)
  onPageChangeRef.current = onPageChange
  const requestKeyRef = useRef('')
  const lastRequestKeyRef = useRef('')

  const load = useCallback(
    async (token: string, generation: number, signal: AbortSignal) => {
      setStatus('loading')
      setError(null)
      try {
        let items: YouTubeVideo[] = []
        let next: string | null = null
        let resultTotal = 0
        if (mode === 'popular') {
          const result = await fetchDiscover({ q: '', sort, range, category: address.category }, signal)
          items = result.items
          resultTotal = result.total
        } else if (mode === 'search') {
          const result = await fetchDiscover(
            { q: submittedQuery, sort, range, pageToken: token || undefined, publishedAfter: searchAfter ?? undefined },
            signal,
          )
          items = result.items
          next = result.nextPageToken
          resultTotal = result.total
        } else if (mode === 'channel') {
          const result = await fetchChannelVideos(channelId, token || undefined, signal)
          items = result.items
          next = result.nextPageToken
          resultTotal = result.total
        } else if (mode === 'playlist') {
          const result = await fetchPlaylistVideos(playlistId, token || undefined, signal)
          items = result.items
          next = result.nextPageToken
          resultTotal = result.total
        } else {
          setStatus('ready')
          return
        }
        if (generation !== generationRef.current) return
        setRemote(items)
        setTotal(resultTotal)
        setNextToken(next)
        setStatus('ready')
      } catch (cause) {
        if (generation !== generationRef.current || signal.aborted) return
        setError(messageOf(cause))
        setStatus('error')
      }
    },
    [mode, submittedQuery, sort, range, rangeNow, searchAfter, address.category, channelId, playlistId],
  )

  const loadRef = useRef(load)
  loadRef.current = load

  const requestPage = useCallback(
    (tokens: string[], index: number, syncAddress = true) => {
      const generation = ++generationRef.current
      abortRef.current?.abort()
      const controller = new AbortController()
      abortRef.current = controller
      setPager({ tokens, index })
      if (syncAddress) {
        lastRequestKeyRef.current = requestKeyRef.current
        onPageChangeRef.current?.(tokens[index] || null)
      }
      void loadRef.current(tokens[index] ?? '', generation, controller.signal)
    },
    [],
  )

  const queryKey = mode === 'search' ? submittedQuery : ''
  const sortKey = mode === 'search' ? sort : ''
  const rangeKey = mode === 'search' ? range : ''
  const categoryKey = mode === 'popular' ? address.category ?? '' : ''
  requestKeyRef.current = [mode, queryKey, sortKey, rangeKey, categoryKey, refreshKey, channelId, playlistId].join('|')

  useEffect(() => {
    if (mode === 'library') {
      lastRequestKeyRef.current = ''
      generationRef.current++
      abortRef.current?.abort()
      setRemote([])
      setTotal(0)
      setNextToken(null)
      setPager({ tokens: [''], index: 0 })
      setStatus('ready')
      setError(null)
      return
    }
    const token = address.pageToken ?? ''
    const requestKey = `${requestKeyRef.current}|${token}`
    if (lastRequestKeyRef.current === requestKey) return
    lastRequestKeyRef.current = requestKey
    setRemote([])
    setTotal(0)
    setNextToken(null)
    requestPage(token ? [token] : [''], 0, false)
    return () => {
      generationRef.current++
      abortRef.current?.abort()
      if (lastRequestKeyRef.current === requestKey) lastRequestKeyRef.current = ''
    }
  }, [mode, queryKey, sortKey, rangeKey, categoryKey, refreshKey, channelId, playlistId, address.pageToken, requestPage])

  useEffect(() => {
    onBusyChange(status === 'loading')
  }, [status, onBusyChange])

  useEffect(() => () => onBusyChange(false), [onBusyChange])

  const visible = useMemo(() => {
    if (mode === 'library') {
      const filter = view.kind === 'library' ? view.filter : null
      const tagId = view.kind === 'tag' ? view.tagId : null
      const needle = address.q.trim().toLowerCase()
      const rows = library.videos.filter((row) => {
        if (filter === 'pinned' && !row.pinned) return false
        if (filter === 'favorites' && !row.favorited) return false
        if (tagId && !row.tagIds.includes(tagId)) return false
        if (!needle) return true
        return matchesVideoQuery(row.data, needle)
      })
      rows.sort((left, right) => right.updatedAt - left.updatedAt)
      return rows.map((row) => row.data)
    }
    if (mode === 'popular') return filterPopular(remote, range, sort, rangeNow)
    if (mode === 'search') return remote
    const needle = address.q.trim().toLowerCase()
    if (!needle) return remote
    return remote.filter((video) => matchesVideoQuery(video, needle))
  }, [mode, view, address.q, library.videos, remote, range, rangeNow, sort])

  const sourceVideos = useMemo(
    () => (mode === 'library' ? library.videos.map((row) => row.data) : remote),
    [mode, library.videos, remote],
  )

  useEffect(() => {
    onSummary(visible.length, mode === 'library' ? library.videos.length : total)
  }, [visible.length, mode, library.videos.length, total, onSummary])

  useEffect(() => {
    if (!selectedId) {
      onVideoFound(null)
      return
    }
    const found = sourceVideos.find((video) => video.id === selectedId)
    if (found) onVideoFound(found)
    else if (mode === 'library') onVideoFound(null)
  }, [selectedId, sourceVideos, mode, onVideoFound])

  const savedById = useMemo(
    () => new Map(library.videos.map((row) => [row.id, row])),
    [library.videos],
  )
  const selectedRows = useMemo(
    () => library.videos.filter((row) => checkedIds.has(row.id)),
    [checkedIds, library.videos],
  )

  useEffect(() => {
    setCheckedIds((current) => {
      const next = new Set([...current].filter((id) => library.videos.some((row) => row.id === id)))
      return next.size === current.size ? current : next
    })
  }, [library.videos])

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing || event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return
      if (event.key !== 'j' && event.key !== 'k') return
      const target = event.target instanceof HTMLElement ? event.target : null
      if (target?.closest('input, textarea, select, [contenteditable="true"], [role="dialog"], [role="menu"], [data-youtube-tag-picker]')) return
      if (!visible.length) return
      event.preventDefault()
      const current = selectedId ? visible.findIndex((video) => video.id === selectedId) : -1
      const next = event.key === 'j'
        ? Math.min(visible.length - 1, current + 1)
        : current < 0 ? visible.length - 1 : Math.max(0, current - 1)
      const video = visible[next]!
      onSelect(video)
      document.getElementById(`youtube-video-${video.id}`)?.scrollIntoView({ block: 'nearest' })
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [onSelect, selectedId, visible])

  const toggleChecked = (id: string, checked: boolean) => {
    setCheckedIds((current) => {
      const next = new Set(current)
      if (checked) next.add(id)
      else next.delete(id)
      return next
    })
  }

  const assignTag = async (tagId: string | null) => {
    if (!selectedRows.length || batchBusy) return
    const rows = selectedRows
    const remove = tagId === null || rows.every((row) => row.tagIds.includes(tagId))
    setBatchBusy(true)
    setBatchProgress({ completed: 0, total: rows.length })
    let completed = 0
    const failures: Array<{ id: string; title: string }> = []
    await runPool(rows, 5, async (row) => {
      const tagIds = tagId === null
        ? []
        : remove
          ? row.tagIds.filter((id) => id !== tagId)
          : row.tagIds.includes(tagId) ? row.tagIds : [...row.tagIds, tagId]
      try {
        await saveVideo(row.data, { tagIds })
      }
      catch {
        failures.push({ id: row.id, title: row.title || row.id })
      }
      finally {
        completed += 1
        setBatchProgress({ completed, total: rows.length })
      }
    })
    setBatchBusy(false)
    setBatchProgress(null)
    if (failures.length) {
      setCheckedIds(new Set(failures.map((failure) => failure.id)))
      setSelectionActive(true)
      useUi.getState().toast({
        title: t('youtube.batch.partial'),
        description: t('youtube.batch.failed_detail', {
          count: failures.length,
          items: failures.slice(0, 3).map((failure) => `${failure.title} (${failure.id})`).join(', '),
        }),
        tone: 'warning',
      })
      return
    }
    setCheckedIds(new Set())
    setSelectionActive(false)
    const messageKey: MessageKey = tagId === null
      ? 'youtube.batch.cleared'
      : remove ? 'youtube.batch.removed' : 'youtube.batch.tagged'
    useUi.getState().toast({ title: t(messageKey, { count: rows.length }), tone: 'success' })
  }

  const removeSelected = async () => {
    if (!selectedRows.length || batchBusy) return
    const confirmed = await confirm({
      title: t('youtube.batch.delete_title'),
      description: t('youtube.batch.delete_desc', { count: selectedRows.length }),
      confirmLabel: t('youtube.batch.delete'),
      tone: 'danger',
    })
    if (!confirmed) return
    setBatchBusy(true)
    const result = await deleteVideos(selectedRows.map((row) => row.id))
    setBatchBusy(false)
    setCheckedIds(new Set())
    setSelectionActive(false)
    if (result.failures.length) {
      useUi.getState().toast({
        title: t('youtube.batch.partial'),
        description: t('youtube.batch.failed', { count: result.failures.length }),
        tone: 'warning',
      })
    }
    else {
      useUi.getState().toast({ title: t('youtube.batch.deleted', { count: result.deleted.length }), tone: 'success' })
    }
  }

  const orderedTags = useMemo(() => flattenTags(buildTagTree(library.tags)), [library.tags])

  const tagItems: MenuItem[] = [
    ...orderedTags.map(({ tag, depth }): MenuItem => {
      const contained = selectedRows.filter((row) => row.tagIds.includes(tag.id)).length
      const all = contained > 0 && contained === selectedRows.length
      return {
        id: tag.id,
        label: tag.name,
        indent: depth,
        checked: all,
        mixed: contained > 0 && !all,
        onSelect: () => { void assignTag(tag.id) },
      }
    }),
    {
      id: '__clear_tags__',
      label: t('youtube.batch.clear_tags'),
      separatorBefore: true,
      disabled: !selectedRows.some((row) => row.tagIds.length > 0) || batchBusy,
      onSelect: () => { void assignTag(null) },
    },
  ]

  const retry = () => requestPage(pager.tokens, pager.index, false)
  const retryLibrary = () => {
    void reloadLibrary().catch((cause) => {
      useUi.getState().toast({
        title: t('youtube.failed'),
        description: messageOf(cause),
        tone: 'danger',
      })
    })
  }

  const libraryInitialLoading =
    mode === 'library' && (libraryStatus === 'idle' || libraryStatus === 'loading') && library.videos.length === 0
  if (libraryInitialLoading) return <LoadingBlock />

  if (mode === 'library' && libraryStatus === 'error' && library.videos.length === 0) {
    return (
      <Empty
        art="select"
        title={t('youtube.failed')}
        description={libraryError ?? undefined}
        action={
          <Button size="sm" onClick={retryLibrary}>
            {t('youtube.retry')}
          </Button>
        }
      />
    )
  }

  if (mode !== 'library' && status === 'loading') return <RowsSkeleton />

  if (mode !== 'library' && status === 'error') {
    return (
      <Empty
        art="search"
        title={t('youtube.failed')}
        description={error ?? undefined}
        action={
          <Button size="sm" onClick={retry}>
            {t('youtube.retry')}
          </Button>
        }
      />
    )
  }

  const truncationNotice = mode === 'library' && library.truncated ? (
    <div className="shrink-0 border-b border-[var(--border-subtle)] bg-[var(--bg-sunken)] px-3 py-1.5 text-[length:var(--text-11)] text-[var(--text-tertiary)]">
      {t('youtube.truncated')}
    </div>
  ) : null

  const selectionControls = mode === 'library' && (
    <div role="toolbar" aria-label={t('youtube.batch.title')} className="flex shrink-0 flex-wrap items-center gap-[var(--sp-2)] border-b border-[var(--border-subtle)] bg-[var(--bg-sunken)] px-3 py-1.5">
      {selectionActive ? (
        <>
          <span role="status" className="text-[length:var(--text-11-5)] text-[var(--text-secondary)]">
            {batchBusy && batchProgress
              ? t('youtube.batch.progress', batchProgress)
              : t('youtube.batch.selected', { count: checkedIds.size })}
          </span>
          <Button size="sm" variant="ghost" disabled={batchBusy} onClick={() => {
            setSelectionActive(false)
            setCheckedIds(new Set())
          }}>
            {t('common.cancel')}
          </Button>
          <Button
            ref={tagMenuAnchor}
            size="sm"
            variant="secondary"
            icon={<Tags size={13} />}
            disabled={!checkedIds.size || !library.tags.length || batchBusy}
            onClick={() => setTagMenuOpen(true)}
          >
            {t('youtube.batch.tag')}
          </Button>
          <Button size="sm" variant="danger" icon={<Trash2 size={13} />} loading={batchBusy} disabled={!checkedIds.size} onClick={() => void removeSelected()}>
            {t('youtube.batch.delete')}
          </Button>
        </>
      ) : (
        <>
          <Button size="sm" variant="ghost" icon={<CheckSquare size={13} />} onClick={() => setSelectionActive(true)}>
            {t('youtube.batch.select_action')}
          </Button>
          {(library.videos.length > 0 || library.channels.length > 0 || library.playlists.length > 0) && (
            <LibraryMetadataRefreshButton />
          )}
        </>
      )}
      {tagMenuOpen && (
        <Menu anchor={tagMenuAnchor} open onClose={() => setTagMenuOpen(false)} items={tagItems} />
      )}
    </div>
  )

  const paginationControls = (mode === 'search' || mode === 'channel' || mode === 'playlist') && (
    <div className="flex shrink-0 items-center justify-between gap-2 border-t border-[var(--border-subtle)] px-3 py-2">
      <Button
        size="sm"
        variant="secondary"
        icon={<ChevronLeft size={13} />}
        disabled={pager.index === 0 || status === 'loading'}
        onClick={() => requestPage(pager.tokens, pager.index - 1)}
      >
        {t('youtube.pagination.prev')}
      </Button>
      <Button
        size="sm"
        variant="secondary"
        trailing={<ChevronRight size={13} />}
        disabled={!nextToken || status === 'loading'}
        onClick={() => {
          if (!nextToken) return
          requestPage([...pager.tokens.slice(0, pager.index + 1), nextToken], pager.index + 1)
        }}
      >
        {t('youtube.pagination.next')}
      </Button>
    </div>
  )

  if (visible.length === 0) {
    return (
      <div className="flex h-full min-h-0 flex-col">
        {truncationNotice}
        {selectionControls}
        <div className="flex min-h-0 flex-1 items-center justify-center">
          <Empty art={emptyArt(mode)} title={t(emptyCopy(mode))} />
        </div>
        {paginationControls}
      </div>
    )
  }

  return (
    <div className="flex h-full min-h-0 flex-col">
      {truncationNotice}
      {selectionControls}
      <div className="min-h-0 flex-1 overflow-y-auto @container">
        <ul role="list" className="divide-y divide-[var(--border-subtle)]">
          {visible.map((video) => (
            <VideoRow
              key={video.id}
              video={video}
              saved={savedById.get(video.id)}
              allTags={library.tags}
              selected={video.id === selectedId}
              checked={checkedIds.has(video.id)}
              onCheckedChange={mode === 'library' && selectionActive ? (checked) => toggleChecked(video.id, checked) : undefined}
              onSelect={onSelect}
            />
          ))}
        </ul>
        {paginationControls}
      </div>
    </div>
  )
}

function emptyCopy(mode: ListMode): MessageKey {
  if (mode === 'popular') return 'youtube.empty.explore'
  if (mode === 'search') return 'youtube.empty.search'
  if (mode === 'channel') return 'youtube.empty.channel'
  if (mode === 'playlist') return 'youtube.empty.playlist'
  return 'youtube.empty.library'
}

function emptyArt(mode: ListMode): 'search' | 'subscriptions' | 'folder' | 'select' {
  if (mode === 'channel') return 'subscriptions'
  if (mode === 'playlist') return 'folder'
  if (mode === 'library') return 'select'
  return 'search'
}

async function runPool<T>(items: readonly T[], concurrency: number, worker: (item: T) => Promise<void>): Promise<void> {
  let cursor = 0
  const run = async () => {
    while (cursor < items.length) {
      const item = items[cursor++]!
      await worker(item)
    }
  }
  await Promise.all(Array.from({ length: Math.min(concurrency, items.length) }, run))
}

function flattenTags(nodes: YouTubeTagNode[], depth = 0): { tag: YouTubeTag; depth: number }[] {
  return nodes.flatMap((node) => [
    { tag: node, depth },
    ...flattenTags(node.children, depth + 1),
  ])
}

function RowsSkeleton() {
  return (
    <div role="status" aria-live="polite" className="space-y-1 p-2">
      {[0, 1, 2].map((index) => (
        <div key={index} className="flex gap-3 p-2" style={{ opacity: 1 - index * 0.18 }}>
          <Skeleton className="aspect-video w-32 shrink-0 rounded-[var(--r-sm)]" />
          <div className="min-w-0 flex-1 space-y-2 pt-1">
            <Skeleton className="h-3.5 w-4/5" />
            <Skeleton className="h-3 w-2/5" />
            <Skeleton className="h-2.5 w-3/5" />
          </div>
        </div>
      ))}
    </div>
  )
}
