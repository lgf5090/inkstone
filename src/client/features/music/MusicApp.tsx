/**
 * The music container's frame: a second navigation rail, the screen area and the play bar.
 *
 * The frame owns what never changes between screens — the rail, the address mirror, the player
 * restore and the library's first load. The screen itself is chosen by `page.kind`; pages below own
 * their own loading, empty, error and ready answers.
 */
import { lazy, Suspense, useEffect, useMemo, type ComponentType, type ReactElement } from 'react'
import { CalendarDays, Cloud, Compass, Disc3, Download, HardDrive, Library, ListMusic, ListOrdered, Radio, Search, Settings, Sparkles, Upload, UserRound, Video } from 'lucide-react'
import type { MessageKey } from '@shared/locales/en-US'
import { cn } from '../../lib/cn'
import { navigateToAddress, replaceAddress, usePathname, useSearch } from '../../lib/app-history'
import { t } from '../../lib/i18n'
import { useUi } from '../../store/ui'
import { parseMusicAddress, type MusicPage } from './music-address'
import { LoadingBlock } from '../../components/feedback'
import './pages/music-pages.css'

const AlbumPage = lazy(() => import('./pages/AlbumPage').then((module) => ({ default: module.AlbumPage })))
const ArtistPage = lazy(() => import('./pages/ArtistPage').then((module) => ({ default: module.ArtistPage })))
const DownloadsPage = lazy(() => import('./pages/DownloadsPage').then((module) => ({ default: module.DownloadsPage })))
const FavoritesPage = lazy(() => import('./pages/FavoritesPage').then((module) => ({ default: module.FavoritesPage })))
const HistoryPage = lazy(() => import('./pages/HistoryPage').then((module) => ({ default: module.HistoryPage })))
const HomePage = lazy(() => import('./pages/HomePage').then((module) => ({ default: module.HomePage })))
const LoginPage = lazy(() => import('./pages/LoginPage').then((module) => ({ default: module.LoginPage })))
const MusicSettingsPage = lazy(() => import('./pages/MusicSettingsPage').then((module) => ({ default: module.MusicSettingsPage })))
const CloudDrivePage = lazy(() => import('./pages/CloudDrivePage').then((module) => ({ default: module.CloudDrivePage })))
const DailyPage = lazy(() => import('./pages/DailyPage').then((module) => ({ default: module.DailyPage })))
const LocalMusicPage = lazy(() => import('./pages/LocalMusicPage').then((module) => ({ default: module.LocalMusicPage })))
const AlbumsPage = lazy(() => import('./pages/BrowsePages').then((module) => ({ default: module.AlbumsPage })))
const PlaylistsPage = lazy(() => import('./pages/BrowsePages').then((module) => ({ default: module.PlaylistsPage })))
const ToplistsPage = lazy(() => import('./pages/BrowsePages').then((module) => ({ default: module.ToplistsPage })))
const MvPage = lazy(() => import('./pages/MvPage').then((module) => ({ default: module.MvPage })))
const PlaylistPage = lazy(() => import('./pages/PlaylistPage').then((module) => ({ default: module.PlaylistPage })))
const PodcastPage = lazy(() => import('./pages/PodcastPage').then((module) => ({ default: module.PodcastPage })))
const SearchPage = lazy(() => import('./pages/SearchPage').then((module) => ({ default: module.SearchPage })))
const ToplistPage = lazy(() => import('./pages/ToplistPage').then((module) => ({ default: module.ToplistPage })))
const UploadsPage = lazy(() => import('./pages/UploadsPage').then((module) => ({ default: module.UploadsPage })))
const UserPage = lazy(() => import('./pages/UserPage').then((module) => ({ default: module.UserPage })))
import { AssistantDock } from '../chat/AssistantDock'
import { CloudUploadPanel } from './components/CloudUploadPanel'
import { SessionSyncBanner } from './components/SessionSyncBanner'
import { MusicGlobalOverlays } from './components/MusicCommandPalette'
import { startPlaybackSessionSync } from './player/session-sync'
import { MiniPlayer } from './components/MiniPlayer'
import { MusicSidebar } from './components/MusicSidebar'
import { FullLyrics } from './components/FullLyrics'
import { NowPlaying } from './components/NowPlaying'
import { PlayBar } from './components/PlayBar'
import { QueueDrawer } from './components/QueueDrawer'
import { useMusicLibrary } from './store/library'
import { normalizationGainFor, useMusicPlayer } from './store/player'
import { currentTrack } from './player/queue'
import { subscribeMusicPlayerNotices } from './player/notices'
import { musicAudioEngine } from './player/engine'
import { useMusicSettings } from './store/settings'
import { useMusicAssistantContext } from './assistant-surface'
import { useMusicUi } from './store/ui'

/**
 * The music catalog arrives in its own locale fragment later. Until it does, `t` answers with the key
 * itself, which is readable in development and cannot drift into copy that would need translating
 * twice. The cast is the seam that fragment removes.
 */
function musicText(key: string): string {
  return t(key as MessageKey)
}

interface NavItem {
  path: string
  labelKey: string
  icon: ComponentType<{ size?: number; className?: string }>
}

const NAV_ITEMS: readonly NavItem[] = [
  { path: '/music', labelKey: 'music.nav.discover', icon: Compass },
  { path: '/music/search', labelKey: 'music.nav.search', icon: Search },
  { path: '/music/favorites', labelKey: 'music.page.favorites', icon: Library },
  { path: '/music/cloud', labelKey: 'music.nav.drive', icon: Cloud },
  { path: '/music/local', labelKey: 'music.page.local', icon: HardDrive },
  { path: '/music/uploads', labelKey: 'music.page.uploads', icon: Upload },
  { path: '/music/downloads', labelKey: 'music.page.downloads', icon: Download },
  { path: '/music/history', labelKey: 'music.page.history', icon: CalendarDays },
  { path: '/music/playlists', labelKey: 'music.page.playlists', icon: ListMusic },
  { path: '/music/albums', labelKey: 'music.page.albums', icon: Disc3 },
  { path: '/music/toplists', labelKey: 'music.page.toplists', icon: ListOrdered },
  { path: '/music/mv', labelKey: 'music.page.mv', icon: Video },
  { path: '/music/podcast', labelKey: 'music.page.podcast', icon: Radio },
  { path: '/music/user', labelKey: 'music.page.user', icon: UserRound },
  { path: '/music/settings', labelKey: 'music.nav.settings', icon: Settings },
]

function normalise(pathname: string): string {
  return pathname.length > 1 && pathname.endsWith('/') ? pathname.slice(0, -1) : pathname
}

function isNavActive(pathname: string, path: string): boolean {
  const current = normalise(pathname)
  if (path === '/music') return current === '/music'
  return current === path || current.startsWith(`${path}/`)
}

function MusicNavLink({ item, active }: { item: NavItem; active: boolean }): ReactElement {
  const Icon = item.icon
  return (
    <a
      href={item.path}
      aria-current={active ? 'page' : undefined}
      onClick={(event) => {
        // A modified press or a middle click belongs to the browser: let it open a new tab.
        if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
        event.preventDefault()
        navigateToAddress(item.path)
      }}
      className={cn(
        'flex shrink-0 items-center gap-2 rounded-[var(--r-md)] px-2 py-2 text-[length:var(--text-12)]',
        'transition-colors duration-[var(--dur-fast)] ease-[var(--ease-out)]',
        'focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--accent)]',
        active
          ? 'bg-[var(--accent-soft)] font-medium text-[var(--accent-on-soft)]'
          : 'text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]',
      )}
    >
      <Icon size={15} className="shrink-0" />
      <span className="truncate">{musicText(item.labelKey)}</span>
    </a>
  )
}

function MusicPlaceholder(): ReactElement {
  return (
    <div className="flex h-full min-h-[240px] flex-col items-center justify-center rounded-[var(--r-lg)] border border-dashed border-[var(--border-default)] bg-[var(--bg-sunken)] px-6 py-10 text-center">
      <h1 className="sr-only">{musicText('music.page.not_found')}</h1>
      <p className="text-[length:var(--text-13-5)] font-medium text-[var(--text-secondary)]">
        {musicText('music.placeholder.title')}
      </p>
      <p className="mt-1.5 max-w-[320px] text-[length:var(--text-12)] leading-relaxed text-[var(--text-quaternary)]">
        {musicText('music.placeholder.description')}
      </p>
    </div>
  )
}

/**
 * One screen per address. This lane owns discovery and detail; the second page lane supplies the
 * remaining screens, imported statically so a missing file is a build error rather than a tab that
 * silently does nothing. `notFound` is the only kind without a screen: the address named something
 * this app never links to, and the placeholder says so without pretending to be a failed query.
 */
function MusicPageContent({ page }: { page: MusicPage }): ReactElement {
  switch (page.kind) {
    case 'home':
      return <HomePage />
    case 'daily':
      return <DailyPage />
    case 'search':
      return <SearchPage query={page.query} type={page.type} page={page.page} sources={page.sources} />
    case 'playlist':
      return <PlaylistPage key={`${page.source ?? ''}:${page.id}`} id={page.id} source={page.source} />
    case 'album':
      return <AlbumPage key={`${page.source ?? ''}:${page.id}`} id={page.id} source={page.source} />
    case 'artist':
      return <ArtistPage key={`${page.source ?? ''}:${page.id}`} id={page.id} source={page.source} />
    case 'toplist':
      return <ToplistPage key={`${page.source ?? ''}:${page.id}`} id={page.id} source={page.source} />
    case 'mv':
    case 'mvDetail':
      return <MvPage page={page} />
    case 'podcast':
    case 'podcastDetail':
      return <PodcastPage page={page} />
    case 'favorites':
      return <FavoritesPage />
    case 'history':
      return <HistoryPage />
    case 'uploads':
      return <UploadsPage />
    case 'downloads':
      return <DownloadsPage />
    case 'cloud':
      return <CloudDrivePage />
    case 'local':
      return <LocalMusicPage />
    case 'playlists':
      return <PlaylistsPage />
    case 'albums':
      return <AlbumsPage />
    case 'toplists':
      return <ToplistsPage />
    case 'user':
      return <UserPage page={page} />
    case 'me':
      return <UserPage page={{ kind: 'me' }} />
    case 'login':
      return <LoginPage />
    case 'settings':
      return <MusicSettingsPage />
    default:
      return <MusicPlaceholder />
  }
}

export function MusicApp(): ReactElement {
  const pathname = usePathname()
  const search = useSearch()
  const page = useMemo(() => parseMusicAddress(pathname, search), [pathname, search])
  const musicContext = useMusicAssistantContext(page)
  const assistantDockOpen = useUi((state) => state.assistantDockOpen)
  const normalize = useMusicSettings((state) => state.local.normalize)

  // A restored queue is a promise the browser will not let us keep without a gesture: it comes back
  // paused, and the bar says so. Restore is idempotent, which is what makes the StrictMode second
  // call harmless.
  useEffect(() => {
    useMusicPlayer.getState().restore()
    // Settings feed playback, download and single-track behaviour from the first press, not only
    // after the settings page has been opened.
    if (useMusicSettings.getState().serverStatus === 'idle') {
      void useMusicSettings.getState().loadServer()
    }
  }, [])

  useEffect(() => startPlaybackSessionSync(), [])

  // Playback and radio failures belong to the store's control flow, but their copy and toast belong
  // to this mounted display layer. The unsubscribe also keeps StrictMode's probe mount silent.
  useEffect(() => subscribeMusicPlayerNotices(({ key, tone, description }) => {
    useUi.getState().toast({
      title: musicText(key),
      tone,
      ...(description ? { description } : {}),
    })
  }), [])

  // The address is the source of truth; the store mirrors it so panels can read one selector.
  useEffect(() => {
    useMusicUi.getState().setPage(page)
  }, [page])

  // Leveling a track that is already sounding must not wait for the next song. The graph is only
  // attached when the stream is same-origin, which is the normal path; a cross-origin fallback keeps
  // playing through the element untouched.
  useEffect(() => {
    if (!normalize) {
      musicAudioEngine.setNormalizationGain(1)
      return
    }
    const player = useMusicPlayer.getState()
    musicAudioEngine.enableEqualizer()
    musicAudioEngine.setNormalizationGain(normalizationGainFor(
      { gainDb: player.streamGain, peak: player.streamPeak, loudnessSource: currentTrack(player.queue)?.loudnessSource },
      normalize,
    ))
  }, [normalize])

  // The old heatmap address still reads as history; move the bar so the active nav matches again.
  useEffect(() => {
    if (normalise(pathname) === '/music/heatmap') replaceAddress('/music/history')
  }, [pathname])

  // Favourites and the library shelves are read by rows on many pages, so the first load belongs to
  // the frame rather than to whichever page happens to mount first. A failure is reported once here;
  // pages that need the library for their whole screen surface their own retry.
  useEffect(() => {
    const library = useMusicLibrary.getState()
    if (library.status !== 'idle') return
    void library.load().then(() => {
      const next = useMusicLibrary.getState()
      if (!next.error) void next.loadAllFavorites()
      if (!next.error) return
      useUi.getState().toast({
        title: musicText(next.error),
        description: next.errorDetail ?? undefined,
        tone: next.status === 'error' ? 'danger' : 'warning',
      })
    })
  }, [])

  return (
    <section className="flex h-full min-h-0 flex-col bg-[var(--bg-base)]">
      <nav
        aria-label={musicText('music.nav.label')}
        className="flex shrink-0 gap-1 overflow-x-auto border-b border-[var(--border-subtle)] bg-[var(--bg-base)] p-2 lg:hidden"
      >
        {NAV_ITEMS.map((item) => (
          <MusicNavLink key={item.path} item={item} active={isNavActive(pathname, item.path)} />
        ))}
        <button
          type="button"
          aria-label={musicText('music.nav.assistant')}
          aria-pressed={assistantDockOpen}
          onClick={() => useUi.getState().toggleAssistantDock()}
          className={cn(
            'flex shrink-0 items-center gap-2 rounded-[var(--r-md)] px-2 py-2 text-[length:var(--text-12)]',
            'transition-colors duration-[var(--dur-fast)] ease-[var(--ease-out)]',
            'focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--accent)]',
            assistantDockOpen
              ? 'bg-[var(--accent-soft)] font-medium text-[var(--accent-on-soft)]'
              : 'text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]',
          )}
        >
          <Sparkles size={15} className="shrink-0" />
          <span className="hidden truncate sm:inline">{musicText('music.nav.assistant')}</span>
        </button>
      </nav>

      {/* The rail and the dock are both columns only while the row is horizontal. Starting that row
          at `md` keeps the dock beside the screen on a tablet; inside the old column it was a
          full-width strip under the page and its resizer was an empty row. */}
      <div className="flex min-h-0 flex-1 flex-col md:flex-row">
        <div className="hidden min-h-0 shrink-0 lg:flex">
          <MusicSidebar
            pathname={pathname}
            assistantOpen={assistantDockOpen}
            onToggleAssistant={() => useUi.getState().toggleAssistantDock()}
          />
        </div>
        <main aria-label={musicText('music.nav.label')} className="min-h-0 min-w-0 flex-1 overflow-auto p-3 md:p-4">
          <Suspense fallback={<LoadingBlock label={musicText('common.loading')} />}>
            <MusicPageContent page={page} />
          </Suspense>
        </main>
        {assistantDockOpen && <AssistantDock surface="music" music={musicContext} />}
      </div>

      <SessionSyncBanner />
      <MusicGlobalOverlays />
      <PlayBar />
      <CloudUploadPanel />
      <MiniPlayer onOpenNowPlaying={() => useMusicUi.getState().setNowPlayingOpen(true, useMusicSettings.getState().local.preferredLyricsPane)} />
      <QueueDrawer />
      <NowPlaying />
      <FullLyrics />
    </section>
  )
}
