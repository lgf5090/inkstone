import { useCallback, useEffect, useMemo, useState } from 'react'
import { ExternalLink, ListVideo, PanelLeft, RefreshCw } from 'lucide-react'
import type { SortKey, TimeRange, YouTubeVideo } from '@shared/youtube/model'
import {
  youtubeSearchParams,
  youtubeViewKey,
  youtubeViewPath,
} from '@shared/youtube/model'
import { t } from '../../lib/i18n'
import { useBreakpoint } from '../../lib/hooks'
import { navigateToAddress, replaceAddress } from '../../lib/app-history'
import { IS_DEMO_MODE } from '../../lib/runtime'
import { IconButton, Button } from '../../components/primitives'
import { Drawer, Tooltip, confirm } from '../../components/overlay'
import { Empty } from '../../components/feedback'
import { useUi } from '../../store/ui'
import { Resizer } from "@/features/shell/Resizer"
import { useYouTubeAddress } from './address'
import { fetchVideo } from './api'
import { useYoutubeStore } from './store'
import { YOUTUBE_SIDEBAR_WIDTH, YOUTUBE_SPLIT_RATIO, RANGE_LABELS } from './prefs'
import { YoutubeSidebar } from './sidebar/YoutubeSidebar'
import { DiscoverToolbar } from './discover/DiscoverToolbar'
import { RangeChips } from './discover/RangeChips'
import { VideoList } from './discover/VideoList'
import { SubscriptionFeed } from './discover/SubscriptionFeed'
import { VideoDetail } from './detail/VideoDetail'
import { clearNoteDraft, hasNoteDraft } from './detail/notes-draft'
import { QuotaDialog } from './quota/QuotaDialog'
import { YouTubeSettingsModal } from './settings/YouTubeSettingsModal'
import { SplitPane } from '../../components/split-pane'
import { YOUTUBE_MAX_QUERY_LENGTH } from '@shared/youtube/validate'
import './youtube.css'

export function YoutubeApp() {
  const address = useYouTubeAddress()
  const breakpoint = useBreakpoint()
  const isDesktop = breakpoint === 'desktop'
  const isMobile = breakpoint === 'mobile'

  const ensureLibrary = useYoutubeStore((state) => state.ensureLibrary)
  const reloadLibrary = useYoutubeStore((state) => state.reloadLibrary)
  const library = useYoutubeStore((state) => state.library)
  const libraryStatus = useYoutubeStore((state) => state.libraryStatus)
  const sidebarWidth = useYoutubeStore((state) => state.sidebarWidth)
  const sidebarCollapsed = useYoutubeStore((state) => state.sidebarCollapsed)
  const toggleSidebar = useYoutubeStore((state) => state.toggleSidebar)
  const setSidebarWidth = useYoutubeStore((state) => state.setSidebarWidth)
  const splitRatio = useYoutubeStore((state) => state.splitRatio)
  const setSplitRatio = useYoutubeStore((state) => state.setSplitRatio)
  const sort = useYoutubeStore((state) => state.sort)
  const range = useYoutubeStore((state) => state.range)
  const setPrefs = useYoutubeStore((state) => state.setPrefs)
  const showComments = useYoutubeStore((state) => state.showComments)

  const [drawerOpen, setDrawerOpen] = useState(false)
  const [quotaOpen, setQuotaOpen] = useState(false)
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [refreshKey, setRefreshKey] = useState(0)
  const [listBusy, setListBusy] = useState(false)
  const [summary, setSummary] = useState<{ shown: number; total: number } | null>(null)
  const [foundVideo, setFoundVideo] = useState<YouTubeVideo | null>(null)
  const [linkedVideoState, setLinkedVideoState] = useState<{
    videoId: string
    status: 'loading' | 'error' | 'ready'
    video: YouTubeVideo | null
    error: string | null
  } | null>(null)
  const [linkedRetry, setLinkedRetry] = useState(0)

  const viewKey = youtubeViewKey(address.view)

  useEffect(() => {
    if (!IS_DEMO_MODE) ensureLibrary()
  }, [ensureLibrary])

  useEffect(() => {
    setSummary(null)
    setFoundVideo(null)
    setLinkedVideoState(null)
    setListBusy(false)
  }, [viewKey])

  const handleSummary = useCallback((shown: number, total: number) => setSummary({ shown, total }), [])
  const handleBusy = useCallback((busy: boolean) => setListBusy(busy), [])
  const handleFound = useCallback((video: YouTubeVideo | null) => setFoundVideo(video), [])

  const writeAddress = useCallback(
    (next: { q: string; sort: SortKey; range: TimeRange; videoId: string | null; category?: string | null; pageToken?: string | null }) => {
      replaceAddress(
        youtubeViewPath(address.view),
        youtubeSearchParams({
          q: next.q,
          sort: next.sort,
          range: next.range,
          videoId: next.videoId,
          category: next.category,
          pageToken: next.pageToken,
          prefs: { sort, range },
        }),
      )
    },
    [address.view, sort, range],
  )

  const confirmDiscardDraft = useCallback(async (videoId: string | null): Promise<boolean> => {
    if (!videoId || !hasNoteDraft(videoId)) return true
    const discard = await confirm({
      title: t('youtube.detail.notes_discard_title'),
      description: t('youtube.detail.notes_discard_desc'),
      confirmLabel: t('youtube.detail.notes_discard_confirm'),
      tone: 'danger',
    })
    if (discard) clearNoteDraft(videoId)
    return discard
  }, [])

  const selectVideo = async (video: YouTubeVideo) => {
    if (address.videoId === video.id) return
    if (!await confirmDiscardDraft(address.videoId)) return
    setFoundVideo(video)
    navigateToAddress(
      youtubeViewPath(address.view),
      youtubeSearchParams({
        q: address.q,
        sort: address.sort,
        range: address.range,
        videoId: video.id,
        category: address.category,
        pageToken: address.pageToken,
        prefs: { sort, range },
      }),
    )
  }

  const backToList = async () => {
    if (!await confirmDiscardDraft(address.videoId)) return
    writeAddress({ q: address.q, sort: address.sort, range: address.range, videoId: null, category: address.category, pageToken: address.pageToken })
  }

  const changeQuery = (query: string) => {
    writeAddress({
      q: query.slice(0, YOUTUBE_MAX_QUERY_LENGTH),
      sort: address.sort,
      range: address.range,
      videoId: address.view.kind === 'explore' ? null : address.videoId,
      category: address.category,
      pageToken: null,
    })
  }

  const changeSort = (next: SortKey) => {
    writeAddress({ q: address.q, sort: next, range: address.range, videoId: address.videoId, category: address.category, pageToken: null })
    setPrefs({ sort: next })
  }

  const changeRange = (next: TimeRange) => {
    writeAddress({ q: address.q, sort: address.sort, range: next, videoId: address.videoId, category: address.category, pageToken: null })
    setPrefs({ range: next })
  }

  const changeCategory = (category: string | null) => {
    writeAddress({ q: address.q, sort: address.sort, range: address.range, videoId: address.videoId, category, pageToken: null })
  }

  const changePage = useCallback((pageToken: string | null) => {
    writeAddress({ q: address.q, sort: address.sort, range: address.range, videoId: address.videoId, category: address.category, pageToken })
  }, [address.q, address.sort, address.range, address.videoId, address.category, writeAddress])

  const refresh = () => {
    if (address.view.kind === 'library' || address.view.kind === 'tag') {
      void reloadLibrary().catch((error) => {
        useUi.getState().toast({
          title: t('youtube.failed'),
          description: error instanceof Error ? error.message : String(error),
          tone: 'danger',
        })
      })
      return
    }
    setRefreshKey((value) => value + 1)
  }

  const hasLibraryVideo = Boolean(address.videoId && library.videos.some((video) => video.id === address.videoId))
  const linkedVideo = linkedVideoState?.videoId === address.videoId ? linkedVideoState.video : null

  const selectedVideo = useMemo(() => {
    if (!address.videoId) return null
    if (foundVideo?.id === address.videoId) return foundVideo
    if (linkedVideo) return linkedVideo
    return library.videos.find((video) => video.id === address.videoId)?.data ?? null
  }, [address.videoId, foundVideo, linkedVideo, library.videos])

  useEffect(() => {
    const videoId = address.videoId
    if (!videoId || foundVideo?.id === videoId || hasLibraryVideo) {
      setLinkedVideoState(null)
      return
    }
    const controller = new AbortController()
    let active = true
    setLinkedVideoState({ videoId, status: 'loading', video: null, error: null })
    void fetchVideo(videoId, controller.signal)
      .then(({ video }) => {
        if (active) setLinkedVideoState({ videoId, status: 'ready', video: video ?? null, error: null })
      })
      .catch((cause: unknown) => {
        if (!active || (cause instanceof Error && cause.name === 'AbortError')) return
        setLinkedVideoState({
          videoId,
          status: 'error',
          video: null,
          error: cause instanceof Error ? cause.message : String(cause),
        })
      })
    return () => {
      active = false
      controller.abort()
    }
  }, [address.videoId, foundVideo, hasLibraryVideo, linkedRetry])

  const view = address.view
  const viewTitle = (() => {
    if (view.kind === 'explore') {
      return address.q
        ? t('youtube.view.search', { query: address.q })
        : t('youtube.view.popular', { range: t(RANGE_LABELS[address.range]) })
    }
    if (view.kind === 'library') {
      if (view.filter === 'pinned') return t('youtube.view.pinned')
      if (view.filter === 'favorites') return t('youtube.view.favorites')
      return t('youtube.view.all')
    }
    if (view.kind === 'tag') {
      const tag = library.tags.find((entry) => entry.id === view.tagId)
      return tag ? `${t('youtube.view.tag')} · ${tag.name}` : t('youtube.view.tag')
    }
    if (view.kind === 'feed') return t('youtube.feed.title')
    if (view.kind === 'channel') {
      return library.channels.find((entry) => entry.id === view.channelId)?.data.title ?? t('youtube.view.channel')
    }
    return library.playlists.find((entry) => entry.id === view.playlistId)?.data.title ?? t('youtube.view.playlist')
  })()

  const externalLink =
    view.kind === 'channel'
      ? {
          href: `https://www.youtube.com/channel/${encodeURIComponent(view.channelId)}`,
          label: t('youtube.view.view_channel'),
        }
      : view.kind === 'playlist'
        ? {
            href: `https://www.youtube.com/playlist?list=${encodeURIComponent(view.playlistId)}`,
            label: t('youtube.view.view_playlist'),
          }
        : null

  const favoritePlaylists = useMemo(
    () => library.playlists.filter((playlist) => playlist.favorited),
    [library.playlists],
  )

  const busy = listBusy || libraryStatus === 'loading'
    const showListChrome = !isMobile || !address.videoId

  if (IS_DEMO_MODE) {
    return (
      <div className="flex h-full items-center justify-center p-8 text-center text-[length:var(--text-12)] text-[var(--text-tertiary)]">
        {t('youtube.demo_unavailable')}
      </div>
    )
  }

  const list = (
    <div className="flex h-full min-h-0 flex-col">
      {view.kind === 'library' && view.filter === 'favorites' && favoritePlaylists.length > 0 && (
        <section className="shrink-0 border-b border-[var(--border-subtle)] bg-[var(--bg-sunken)] p-[var(--sp-3)]">
          <h3 className="text-[length:var(--text-11)] font-semibold text-[var(--text-secondary)]">
            {t('youtube.sidebar.favorite_playlists')}
          </h3>
          <ul className="mt-[var(--sp-2)] flex flex-wrap gap-[var(--sp-1-5)]">
            {favoritePlaylists.map((playlist) => (
              <li key={playlist.id}>
                <Button
                  size="sm"
                  variant="secondary"
                  icon={<ListVideo size={13} />}
                  onClick={() => navigateToAddress(
                    youtubeViewPath({ kind: 'playlist', playlistId: playlist.id }),
                    youtubeSearchParams({
                      q: address.q,
                      sort: address.sort,
                      range: address.range,
                      category: address.category,
                      prefs: { sort, range },
                    }),
                  )}
                >
                  {playlist.data.title || playlist.id}
                </Button>
              </li>
            ))}
          </ul>
        </section>
      )}
      <div className="min-h-0 flex-1">
        {view.kind === 'feed' ? (
          <SubscriptionFeed
            key={viewKey}
            query={address.q}
            refreshKey={refreshKey}
            selectedId={address.videoId}
            onSelect={selectVideo}
            onSummary={handleSummary}
            onBusyChange={handleBusy}
          />
        ) : (
          <VideoList
            key={viewKey}
            address={address}
            refreshKey={refreshKey}
            selectedId={address.videoId}
            onSelect={selectVideo}
            onSummary={handleSummary}
            onBusyChange={handleBusy}
            onVideoFound={handleFound}
            onPageChange={changePage}
          />
        )}
      </div>
    </div>
  )

  const linkedStatus = linkedVideoState?.videoId === address.videoId ? linkedVideoState.status : 'loading'
  const detail = address.videoId && !selectedVideo ? (
    <div className="flex h-full min-h-0 flex-col items-center justify-center gap-3 p-6 text-center" role="status" aria-live="polite">
      {linkedStatus === 'error' ? (
        <>
          <p className="text-[length:var(--text-13)] font-medium text-[var(--danger)]">{t('youtube.failed')}</p>
          {linkedVideoState?.error && <p className="max-w-[60ch] text-[length:var(--text-11)] text-[var(--text-tertiary)]">{linkedVideoState.error}</p>}
          <Button size="sm" variant="secondary" icon={<RefreshCw size={13} />} onClick={() => setLinkedRetry((value) => value + 1)}>
            {t('common.retry')}
          </Button>
        </>
      ) : linkedStatus === 'ready' ? (
        <Empty art="select" title={t('youtube.error.not_found')} compact />
      ) : (
        <div className="flex items-center gap-2 text-[length:var(--text-12)] text-[var(--text-tertiary)]">
          <RefreshCw size={14} className="animate-[ink-spin_0.7s_linear_infinite]" />
          {t('common.loading')}
        </div>
      )}
    </div>
  ) : (
    <VideoDetail video={selectedVideo} onBack={isMobile ? backToList : undefined} showComments={showComments} />
  )

  return (
    <div
      data-youtube-app=""
      className="relative flex h-full min-h-0 w-full flex-col overflow-hidden bg-[var(--bg-base)]"
    >
      <div className="flex min-h-0 min-w-0 flex-1">
        {isDesktop && (
          <aside aria-label={t('app.tabs.youtube')} className="flex shrink-0">
            <div
              style={{ width: sidebarCollapsed ? YOUTUBE_SIDEBAR_WIDTH.collapsed : sidebarWidth }}
              className="shrink-0 overflow-hidden transition-[width] duration-[var(--dur-slow)] ease-[var(--ease-out)]"
            >
              <YoutubeSidebar
                activeView={address.view}
                sort={address.sort}
                range={address.range}
                collapsed={sidebarCollapsed}
                onCollapse={toggleSidebar}
                onOpenSettings={() => setSettingsOpen(true)}
              />
            </div>
            {!sidebarCollapsed && (
              <Resizer
                label={t('youtube.sidebar.resize')}
                value={sidebarWidth}
                min={YOUTUBE_SIDEBAR_WIDTH.min}
                max={YOUTUBE_SIDEBAR_WIDTH.max}
                onChange={setSidebarWidth}
                onReset={() => setSidebarWidth(YOUTUBE_SIDEBAR_WIDTH.default)}
              />
            )}
          </aside>
        )}

        <main className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-[var(--bg-base)]">
          <h1 className="sr-only">{t('app.tabs.youtube')}</h1>
          {!isDesktop && (
            <div className="flex h-11 shrink-0 items-center gap-2 border-b border-[var(--border-subtle)] bg-[var(--bg-sunken)] px-3">
              <Tooltip label={t('youtube.sidebar.expand')} side="bottom">
                <IconButton
                  label={t('youtube.sidebar.expand')}
                  size="sm"
                  onClick={() => setDrawerOpen(true)}
                >
                  <PanelLeft size={16} />
                </IconButton>
              </Tooltip>
              <span className="truncate text-[length:var(--text-14)] font-semibold text-[var(--text-primary)]">
                {t('app.tabs.youtube')}
              </span>
            </div>
          )}

          {showListChrome && (
            <>
              <DiscoverToolbar
                address={address}
                busy={busy}
                onQueryChange={changeQuery}
                onSortChange={changeSort}
                onCategoryChange={changeCategory}
                onRefresh={refresh}
                onOpenQuota={() => setQuotaOpen(true)}
              />
              {view.kind === 'explore' && <RangeChips value={address.range} onChange={changeRange} />}
              <div className="flex shrink-0 flex-wrap items-center gap-x-2 gap-y-1 border-b border-[var(--border-subtle)] px-3 py-1.5">
                <h2 className="min-w-0 truncate text-[length:var(--text-13)] font-semibold text-[var(--text-primary)]">
                  {viewTitle}
                </h2>
                {externalLink && (
                  <a
                    href={externalLink.href}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex shrink-0 items-center gap-1 text-[length:var(--text-11)] text-[var(--accent)] hover:underline"
                  >
                    <ExternalLink size={11} aria-hidden="true" />
                    {externalLink.label}
                  </a>
                )}
                {summary !== null && (
                  <span className="tabular ml-auto text-[length:var(--text-11)] text-[var(--text-tertiary)]">
                    {t('youtube.view.count', { count: summary.shown })}
                    {summary.total > summary.shown && ` · ${t('youtube.view.total', { count: summary.total })}`}
                  </span>
                )}
              </div>
              {view.kind === 'explore' && !address.q.trim() && (
                <p className="shrink-0 border-b border-[var(--border-subtle)] bg-[var(--bg-sunken)] px-3 py-1 text-[length:var(--text-11)] text-[var(--text-tertiary)]">
                  {t('youtube.popular_limit')}
                </p>
              )}
            </>
          )}

          <div className="min-h-0 flex-1">
            {isMobile ? (
              address.videoId ? (
                detail
              ) : (
                list
              )
            ) : (
              <SplitPane
                orientation="horizontal"
                ratio={splitRatio}
                onChange={setSplitRatio}
                min={YOUTUBE_SPLIT_RATIO.min}
                max={YOUTUBE_SPLIT_RATIO.max}
                label={t('youtube.detail.resize')}
                first={list}
                second={detail}
              />
            )}
          </div>
        </main>
      </div>

      <Drawer
        open={!isDesktop && drawerOpen}
        onClose={() => setDrawerOpen(false)}
        side="left"
        width={sidebarWidth}
        title={t('app.tabs.youtube')}
      >
        <YoutubeSidebar
          activeView={address.view}
          sort={address.sort}
          range={address.range}
          hideHeader
          onOpenSettings={() => setSettingsOpen(true)}
          onNavigate={() => setDrawerOpen(false)}
        />
      </Drawer>

      <QuotaDialog open={quotaOpen} onClose={() => setQuotaOpen(false)} />
      <YouTubeSettingsModal open={settingsOpen} onClose={() => setSettingsOpen(false)} />
    </div>
  )
}
