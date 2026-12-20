/**
 * The blog's music card.
 *
 * Playback is a small blog-local queue store over the shared audio engine with the blog's public
 * track list and published URLs; this file only turns the blog's public track list into that model
 * and draws the small transport the sidebar has room for. The full floating player is an opt-in
 * embed: its app-store, UI and rendering dependencies are loaded lazily only when `mountFloating`
 * is called, so a page that renders the card never downloads the music app's runtime.
 */
import './music.css'
import type { Root } from 'react-dom/client'
import { formatDuration, musicArtistNames } from '@shared/music/format'
import type { MusicTrack } from '@shared/music/model'
import type { BlogMusicConfig, BlogMusicTrack } from '@shared/blog/model'
import { BLOG_RENDERER_VERSION } from '@shared/blog/renderer'
import { selectBlogCurrentTrack, blogMusicStore } from './blog-player'
import { setMusicLibraryIntegration, setMusicSourceOverrides } from '../client/features/music/player/source-overrides'
import { logger } from '../client/features/music/logger'

export interface BlogMusicLabels {
  title: string
  play: string
  pause: string
  previous: string
  next: string
  mode: string
  modeSequence: string
  modeRepeatOne: string
  modeShuffle: string
  progress: string
  volume: string
  mute: string
  unmute: string
  playlist: string
  empty: string
  loading: string
  error: string
  nowPlaying: string
}

export interface BlogMusicMountOptions {
  container: HTMLElement
  music: BlogMusicConfig
  labels: BlogMusicLabels
  locale?: string
}

export interface BlogMusicHandle {
  unmount: () => void
}

interface MetingSong {
  id?: number | string
  name?: string
  title?: string
  artist?: string
  author?: string
  duration?: number | string
  pic?: string
  url?: string
}

const DEFAULT_METING_API = 'https://api.injahow.cn/meting/?server=:server&type=:type&id=:id&r=:r'
let initialized = false
let metingLoadedFor = ''
let floatingInitialized = false
let floatingMetingLoadedFor = ''

function metingUrl(music: BlogMusicConfig): string | null {
  const meting = music.meting
  if (!meting?.id) return null
  const template = meting.api?.trim() || DEFAULT_METING_API
  return template
    .replace(':server', encodeURIComponent(meting.server))
    .replace(':type', encodeURIComponent(meting.type))
    .replace(':id', encodeURIComponent(meting.id))
    .replace(':auth', '')
    .replace(':r', String(Date.now()))
}

async function fetchMeting(music: BlogMusicConfig): Promise<BlogMusicTrack[]> {
  const url = metingUrl(music)
  if (!url) return []
  const response = await fetch(url, { signal: AbortSignal.timeout(8000) })
  if (!response.ok) throw new Error(`Meting HTTP ${response.status}`)
  const rows = await response.json() as MetingSong[]
  if (!Array.isArray(rows)) return []
  const server = music.meting?.server ?? 'netease'
  return rows.flatMap((row, index) => {
    const title = (row.name ?? row.title ?? '').trim()
    const source = (row.url ?? '').trim()
    if (!title || !source || !(/^https?:\/\//i.test(source) || source.startsWith('/'))) return []
    let duration: number | undefined
    const raw = typeof row.duration === 'number' ? row.duration : Number.parseInt(String(row.duration ?? ''), 10)
    if (Number.isFinite(raw) && raw > 0) duration = raw > 10000 ? Math.floor(raw / 1000) : Math.floor(raw)
    return [{
      id: `meting-${server}-${row.id ?? index}`,
      title,
      ...(row.artist || row.author ? { artist: (row.artist ?? row.author)!.trim() } : {}),
      source,
      ...(row.pic && (/^https?:\/\//i.test(row.pic) || row.pic.startsWith('/')) ? { cover: row.pic } : {}),
      ...(duration ? { duration } : {}),
    }]
  })
}

function toMusicTrack(track: BlogMusicTrack): MusicTrack {
  return {
    id: `blog:${track.id}`,
    provider: 'custom',
    providerId: track.id,
    kind: 'podcast',
    title: track.title,
    artists: track.artist ? [{ id: `blog:${track.id}:artist`, name: track.artist }] : [],
    album: '',
    albumId: '',
    coverUrl: track.cover ?? 'data:image/gif;base64,R0lGODlhAQABAAAAACw=',
    coverKey: '',
    durationMs: (track.duration ?? 0) * 1000,
    format: '',
    bitrate: null,
    size: null,
    sha256: '',
    r2Key: null,
    source: 'blog',
    sourceQuality: '',
    createdAt: 0,
    updatedAt: Date.now(),
  }
}

function playMode(mode: BlogMusicConfig['defaultMode']): 'order' | 'repeatOne' | 'shuffle' {
  return mode === 'repeat-one' ? 'repeatOne' : mode === 'shuffle' ? 'shuffle' : 'order'
}

function formatClock(ms: number): string {
  return formatDuration(Number.isFinite(ms) && ms > 0 ? ms : 0)
}

function mergedCardTracks(music: BlogMusicConfig, remote: readonly BlogMusicTrack[]): { tracks: MusicTrack[]; sources: Record<string, string> } {
  const merged = [...music.tracks, ...remote]
  const tracks = merged.map(toMusicTrack)
  const sources = Object.fromEntries(merged.map((entry, index) => [`blog:${entry.id}`, (index < music.tracks.length ? music.tracks[index] : remote[index - music.tracks.length])!.source]))
  return { tracks, sources }
}

function sourceMapFor(music: BlogMusicConfig, tracks: readonly MusicTrack[]): Record<string, string> {
  return Object.fromEntries(tracks.map((track, index) => [track.id, music.tracks[index]!.source]))
}

const ICONS = {
  placeholder: '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M9 18V5l12-2v13" /><circle cx="6" cy="18" r="3" /><circle cx="18" cy="16" r="3" /></svg>',
  previous: '<svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M6 5h2v14H6zM20 5v14l-10-7z" /></svg>',
  next: '<svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M16 5h2v14h-2zM4 5v14l10-7z" /></svg>',
  play: '<svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M7 5v14l12-7z" /></svg>',
  pause: '<svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M7 5h4v14H7zM13 5h4v14h-4z" /></svg>',
  mode: '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><path d="m17 2 4 4-4 4" /><path d="M3 7h14a4 4 0 0 1 4 4" /><path d="m7 22-4-4 4-4" /><path d="M21 17H7a4 4 0 0 1-4-4" /></svg>',
  playlist: '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><path d="M8 6h13M8 12h13M8 18h13" /><circle cx="3.5" cy="6" r="1" /><circle cx="3.5" cy="12" r="1" /><circle cx="3.5" cy="18" r="1" /></svg>',
  muted: '<svg width="15" height="15" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M3 9v6h4l5 4V5L7 9zM16 9l5 6M21 9l-5 6" stroke="currentColor" stroke-width="1.8" /></svg>',
  sound: '<svg width="15" height="15" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M3 9v6h4l5 4V5L7 9zM16 8a5 5 0 0 1 0 8" stroke="currentColor" stroke-width="1.8" fill="none" /></svg>',
} as const

function button(className: string, label: string, onClick: () => void): HTMLButtonElement {
  const node = document.createElement('button')
  node.type = 'button'
  node.className = className
  node.setAttribute('aria-label', label)
  node.title = label
  node.addEventListener('click', onClick)
  return node
}

function createMusicCard(options: BlogMusicMountOptions): { element: HTMLElement; destroy: () => void } {
  const { music, labels } = options
  const tracks = music.tracks.map(toMusicTrack)
  const sources = sourceMapFor(music, tracks)
  let destroyed = false
  let metingLoading = false
  let metingEmpty = false
  let metingError = ''
  let playlistOpen = false
  let playlistKey = ''

  setMusicSourceOverrides(sources)
  setMusicLibraryIntegration(false)
  if (!initialized) {
    const player = blogMusicStore.getState()
    player.setVolume(music.defaultVolume)
    player.setMuted(false)
    player.setMode(playMode(music.defaultMode))
    player.setQueue(tracks, { autoplay: false, mode: playMode(music.defaultMode) })
    initialized = true
  }

  const root = document.createElement('div')
  root.className = 'blog-music'

  const trackRow = document.createElement('div')
  trackRow.className = 'blog-music__track'
  const cover = document.createElement('span')
  cover.className = 'blog-music__cover'
  cover.setAttribute('aria-hidden', 'true')
  const meta = document.createElement('span')
  meta.className = 'blog-music__meta'
  const titleEl = document.createElement('strong')
  const subtitleEl = document.createElement('span')
  meta.append(titleEl, subtitleEl)
  trackRow.append(cover, meta)

  const controls = document.createElement('div')
  controls.className = 'blog-music__controls'
  const prevButton = button('blog-music__button', labels.previous, () => { void step('prev') })
  const playButton = button('blog-music__button blog-music__button--primary', labels.play, () => { void blogMusicStore.getState().toggle() })
  const nextButton = button('blog-music__button', labels.next, () => { void step('next') })
  const modeButton = button('blog-music__button', labels.mode, () => {
    const currentMode = blogMusicStore.getState().queue.mode
    blogMusicStore.getState().setMode(currentMode === 'order' ? 'repeatOne' : currentMode === 'repeatOne' ? 'shuffle' : 'order')
  })
  const playlistButton = button('blog-music__button', labels.playlist, () => {
    playlistOpen = !playlistOpen
    render()
  })
  for (const [node, icon] of [
    [prevButton, ICONS.previous],
    [nextButton, ICONS.next],
    [modeButton, ICONS.mode],
    [playlistButton, ICONS.playlist],
  ] as const) {
    node.innerHTML = icon
  }
  controls.append(prevButton, playButton, nextButton, modeButton, playlistButton)

  const progressRow = document.createElement('div')
  progressRow.className = 'blog-music__row'
  const progressInput = document.createElement('input')
  progressInput.className = 'blog-music__range'
  progressInput.type = 'range'
  progressInput.min = '0'
  progressInput.step = '250'
  progressInput.setAttribute('aria-label', labels.progress)
  progressInput.addEventListener('input', () => {
    blogMusicStore.getState().seek(Number(progressInput.value))
  })
  const timeEl = document.createElement('span')
  timeEl.className = 'blog-music__time'
  progressRow.append(progressInput, timeEl)

  const volumeRow = document.createElement('div')
  volumeRow.className = 'blog-music__row'
  const muteButton = button('blog-music__button', labels.mute, () => {
    blogMusicStore.getState().toggleMute()
  })
  const volumeInput = document.createElement('input')
  volumeInput.className = 'blog-music__range'
  volumeInput.type = 'range'
  volumeInput.min = '0'
  volumeInput.max = '1'
  volumeInput.step = '0.05'
  volumeInput.setAttribute('aria-label', labels.volume)
  volumeInput.addEventListener('input', () => {
    blogMusicStore.getState().setVolume(Number(volumeInput.value))
  })
  volumeRow.append(muteButton, volumeInput)

  const loadingEl = document.createElement('p')
  loadingEl.className = 'blog-music__status'
  loadingEl.setAttribute('role', 'status')
  loadingEl.textContent = labels.loading
  const emptyEl = document.createElement('button')
  emptyEl.type = 'button'
  emptyEl.className = 'blog-music__button blog-music__status'
  emptyEl.textContent = labels.empty
  emptyEl.addEventListener('click', () => {
    metingEmpty = false
    loadMeting(true)
  })
  const errorEl = document.createElement('p')
  errorEl.className = 'blog-music__status blog-music__error'
  errorEl.setAttribute('role', 'status')
  errorEl.textContent = labels.error
  const liveEl = document.createElement('span')
  liveEl.className = 'sr-only'
  liveEl.setAttribute('aria-live', 'polite')
  const playlistEl = document.createElement('ol')
  playlistEl.className = 'blog-music__playlist'
  playlistEl.setAttribute('aria-label', labels.playlist)

  root.append(trackRow, controls, progressRow, volumeRow, loadingEl, emptyEl, errorEl, liveEl, playlistEl)

  const choose = (track: MusicTrack) => {
    void blogMusicStore.getState().playTrack(track, { queue: blogMusicStore.getState().queue.tracks, sourceUrl: sources[track.id] }).then(() => {
      if (blogMusicStore.getState().status !== 'playing') void blogMusicStore.getState().toggle()
    })
  }

  const step = (direction: 'prev' | 'next') => {
    const state = blogMusicStore.getState()
    const action = direction === 'prev' ? state.prev : state.next
    void action.call(state).then(() => {
      if (blogMusicStore.getState().status !== 'playing') void blogMusicStore.getState().toggle()
    })
  }

  let lastCover = ''
  const render = (): void => {
    if (destroyed) return
    const state = blogMusicStore.getState()
    const current = selectBlogCurrentTrack(state)
    const playing = state.status === 'playing'
    const mode = state.queue.mode
    titleEl.textContent = current?.title ?? labels.empty
    const total = state.durationMs || current?.durationMs || 0
    subtitleEl.textContent = current ? `${musicArtistNames(current)} · ${formatClock(total)}` : labels.nowPlaying
    const coverUrl = current?.coverUrl ?? ''
    if (coverUrl !== lastCover) {
      lastCover = coverUrl
      if (coverUrl) {
        const image = document.createElement('img')
        image.src = coverUrl
        image.alt = ''
        image.loading = 'lazy'
        cover.replaceChildren(image)
      } else {
        cover.innerHTML = ICONS.placeholder
      }
    }
    playButton.disabled = !current
    const playLabel = playing ? labels.pause : labels.play
    playButton.setAttribute('aria-label', playLabel)
    playButton.title = playLabel
    playButton.innerHTML = playing ? ICONS.pause : ICONS.play
    const modeLabel = mode === 'repeatOne' ? labels.modeRepeatOne : mode === 'shuffle' ? labels.modeShuffle : labels.modeSequence
    modeButton.title = `${labels.mode}: ${modeLabel}`
    if (mode !== 'order') modeButton.setAttribute('aria-pressed', 'true')
    else modeButton.removeAttribute('aria-pressed')
    playlistButton.setAttribute('aria-expanded', String(playlistOpen))
    const position = total > 0 ? Math.min(total, Math.max(0, state.positionMs)) : 0
    progressInput.max = String(total || 1)
    progressInput.value = String(position)
    timeEl.textContent = formatClock(position)
    const mutedLabel = state.muted ? labels.unmute : labels.mute
    muteButton.setAttribute('aria-label', mutedLabel)
    muteButton.title = mutedLabel
    muteButton.innerHTML = state.muted ? ICONS.muted : ICONS.sound
    volumeInput.value = String(state.muted ? 0 : state.volume)
    loadingEl.hidden = !metingLoading
    emptyEl.hidden = !metingEmpty
    errorEl.hidden = !(metingError || state.status === 'error')
    liveEl.textContent = current ? `${labels.nowPlaying}: ${current.title}` : ''
    const queue = state.queue.tracks
    const nextPlaylistKey = playlistOpen ? queue.map((track) => `${track.id}:${track.title}:${track.artists.length}`).join('|') + `#${current?.id ?? ''}` : ''
    if (nextPlaylistKey !== playlistKey) {
      playlistKey = nextPlaylistKey
      playlistEl.replaceChildren()
      if (playlistOpen) {
        for (const track of queue) {
          const item = document.createElement('li')
          const pick = document.createElement('button')
          pick.type = 'button'
          pick.textContent = `${track.title}${track.artists.length ? ` — ${musicArtistNames(track)}` : ''}`
          if (current?.id === track.id) pick.setAttribute('aria-current', 'true')
          pick.addEventListener('click', () => choose(track))
          item.append(pick)
          playlistEl.append(item)
        }
      }
    }
    playlistEl.hidden = !playlistOpen
  }

  const loadMeting = (force = false): void => {
    if (music.provider !== 'meting' && music.provider !== 'mixed') return
    const metingKey = `${music.provider}:${music.meting?.server ?? ''}:${music.meting?.type ?? ''}:${music.meting?.id ?? ''}:${music.meting?.api ?? ''}`
    if (!force && metingLoadedFor === metingKey) return
    metingLoadedFor = metingKey
    metingLoading = true
    metingEmpty = false
    metingError = ''
    render()
    void fetchMeting(music).then((remote) => {
      if (destroyed) return
      metingLoading = false
      if (remote.length === 0) {
        metingLoadedFor = ''
        if (tracks.length === 0) metingEmpty = true
        render()
        return
      }
      const merged = mergedCardTracks(music, remote)
      setMusicSourceOverrides(merged.sources)
      blogMusicStore.getState().setQueue(merged.tracks, { autoplay: false, mode: playMode(music.defaultMode) })
      render()
    }).catch((error) => {
      if (destroyed) return
      metingLoading = false
      metingLoadedFor = ''
      metingError = error instanceof Error ? error.message : String(error)
      render()
    })
  }

  const unsubscribe = blogMusicStore.subscribe(render)
  render()
  loadMeting()
  return {
    element: root,
    destroy: () => {
      destroyed = true
      unsubscribe()
    },
  }
}

async function mount(options: BlogMusicMountOptions): Promise<BlogMusicHandle> {
  const card = createMusicCard(options)
  options.container.append(card.element)
  return {
    unmount: () => {
      card.destroy()
      card.element.remove()
    },
  }
}

async function mountFloating(options: BlogMusicMountOptions): Promise<BlogMusicHandle> {
  const [
    { initI18nForReading },
    { useMusicLibrary },
    { useMusicPlayer },
    { FloatingMusicPlayer },
    { createRoot },
    { createElement },
  ] = await Promise.all([
    import('../client/lib/i18n'),
    import('../client/features/music/store/library'),
    import('../client/features/music/store/player'),
    import('../client/features/music/components/FloatingMusicPlayer'),
    import('react-dom/client'),
    import('react'),
  ])
  await initI18nForReading(options.locale?.startsWith('zh') ? 'zh-CN' : 'en-US')
  const tracks = options.music.tracks.map(toMusicTrack)
  const sources = sourceMapFor(options.music, tracks)
  setMusicSourceOverrides(sources)
  setMusicLibraryIntegration(false)
  useMusicLibrary.setState({ status: 'ready' })
  if (!floatingInitialized) {
    const player = useMusicPlayer.getState()
    player.setVolume(options.music.defaultVolume)
    player.setMuted(false)
    player.setMode(playMode(options.music.defaultMode))
    player.setQueue(tracks, { autoplay: false, mode: playMode(options.music.defaultMode) })
    floatingInitialized = true
    const metingKey = `${options.music.provider}:${options.music.meting?.server ?? ''}:${options.music.meting?.type ?? ''}:${options.music.meting?.id ?? ''}:${options.music.meting?.api ?? ''}`
    if ((options.music.provider === 'meting' || options.music.provider === 'mixed') && floatingMetingLoadedFor !== metingKey) {
      floatingMetingLoadedFor = metingKey
      void fetchMeting(options.music).then((remote) => {
        if (remote.length === 0) return
        const merged = mergedCardTracks(options.music, remote)
        setMusicSourceOverrides(merged.sources)
        useMusicPlayer.getState().setQueue(merged.tracks, { autoplay: false, mode: playMode(options.music.defaultMode) })
      }).catch((error) => {
        floatingMetingLoadedFor = ''
        logger.warn('blog/music', '[inkstone] Meting load failed:', error)
      })
    }
  }
  const host = document.createElement('div')
  host.dataset.blogFloatingMusic = ''
  document.body.appendChild(host)
  const root: Root = createRoot(host)
  root.render(createElement(FloatingMusicPlayer))
  return {
    unmount: () => {
      root.unmount()
      host.remove()
    },
  }
}

;(globalThis as typeof globalThis & {
  InkstoneBlogMusic?: { version: string; mount: (options: BlogMusicMountOptions) => Promise<BlogMusicHandle>; mountFloating: (options: BlogMusicMountOptions) => Promise<BlogMusicHandle> }
}).InkstoneBlogMusic = { version: BLOG_RENDERER_VERSION, mount, mountFloating }