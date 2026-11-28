// @vitest-environment jsdom
import { act, createElement } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { MusicMvDetail, MusicPublicPlaylistPayload } from '../src/shared/music/api'
import type { MusicAccount, MusicMount, MusicPlaylist, MusicTrack } from '../src/shared/music/model'
import { ApiError } from '../src/client/lib/api'
import { initI18n } from '../src/client/lib/i18n'
import { installTestGlobals, renderElement, type RenderedElement } from '../src/client/lib/test-render'
import { musicApi } from '../src/client/features/music/api'
import { AlistPanel } from '../src/client/features/music/components/AlistPanel'
import { PlaylistMenu, type PlaylistMenuTriggerProps } from '../src/client/features/music/components/PlaylistMenu'
import { musicText } from '../src/client/features/music/components/labels'
import { CloudDrivePage } from '../src/client/features/music/pages/CloudDrivePage'
import { MvPage } from '../src/client/features/music/pages/MvPage'
import { PublicPlaylistPage } from '../src/client/features/music/pages/PublicPlaylistPage'
import { UserPage } from '../src/client/features/music/pages/UserPage'
import { emptyQueue } from '../src/client/features/music/player/queue'
import { useMusicLibrary } from '../src/client/features/music/store/library'
import { useMusicPlayer } from '../src/client/features/music/store/player'
import { useUi } from '../src/client/store/ui'

vi.mock('../src/client/features/music/upload-metadata', () => ({
  parseUploadMetadata: vi.fn(async () => ({ ok: false })),
}))

function track(id = 'track-1'): MusicTrack {
  return {
    id,
    provider: 'netease',
    providerId: id,
    kind: 'song',
    title: 'Track one',
    artists: [{ id: 'artist-1', name: 'Artist one' }],
    album: '',
    albumId: '',
    coverUrl: '',
    coverKey: '',
    durationMs: 185_000,
    format: 'mp3',
    bitrate: null,
    size: 1_000,
    sha256: '',
    r2Key: null,
    source: 'netease',
    sourceQuality: '',
    createdAt: 0,
    updatedAt: 0,
  }
}

function mount(id: string, name: string): MusicMount {
  return {
    id,
    kind: 'alist',
    name,
    baseUrl: 'https://alist.example.com',
    rootPath: '/',
    status: 'active',
    hasSecret: true,
    createdAt: 0,
    updatedAt: 0,
  }
}

const mediaEntry = {
  name: 'song.mp3',
  path: '/song.mp3',
  isDirectory: false,
  sizeBytes: 1_000,
  modifiedAt: null,
  mime: 'audio/mpeg',
  isMedia: true,
}

const folderEntry = {
  name: 'Folder',
  path: '/Folder',
  isDirectory: true,
  sizeBytes: 0,
  modifiedAt: null,
  mime: null,
  isMedia: false,
}

function buttonByText(scope: HTMLElement, text: string): HTMLButtonElement | undefined {
  return [...scope.querySelectorAll<HTMLButtonElement>('button')]
    .find((button) => (button.textContent ?? '').trim() === text)
}

async function flush(): Promise<void> {
  await act(async () => {
    await new Promise((resolve) => window.setTimeout(resolve, 0))
    await Promise.resolve()
  })
}

function chooseFiles(input: HTMLInputElement, files: File[]): void {
  Object.defineProperty(input, 'files', { configurable: true, value: files })
  act(() => input.dispatchEvent(new Event('change', { bubbles: true })))
}

let rendered: RenderedElement | null = null

beforeEach(async () => {
  installTestGlobals()
  localStorage.clear()
  await initI18n()
  useUi.setState({ toasts: [] })
  useMusicLibrary.setState({ favorites: [], playlists: [] })
  useMusicPlayer.setState({
    queue: emptyQueue('order'),
    status: 'idle',
    positionMs: 0,
    durationMs: 0,
    sourceUrl: '',
  })
  vi.spyOn(musicApi, 'tracks').mockResolvedValue({ items: [], total: 0, hasMore: false })
  vi.spyOn(musicApi, 'drive').mockResolvedValue({ r2: { bytes: 0, objects: 0 }, webdav: { configured: true }, mounts: 0 })
  vi.spyOn(musicApi, 'driveR2').mockResolvedValue({ entries: [], truncated: false, page: 1 })
  vi.spyOn(musicApi, 'driveWebdav').mockResolvedValue({
    configured: true,
    dir: '/',
    path: '',
    entries: [folderEntry, mediaEntry],
    truncated: false,
    reason: null,
  })
  vi.spyOn(musicApi, 'alistList').mockResolvedValue({
    mount: mount('mount-1', 'Mount one'),
    listing: { path: '', entries: [folderEntry, mediaEntry], truncated: false },
  })
})

afterEach(() => {
  rendered?.unmount()
  rendered = null
  document.body.innerHTML = ''
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('cloud file rows and uploads', () => {
  it('renders a media filename as text and cancels a WebDAV task when the folder changes', async () => {
    let resolveUpload!: (value: { path: string; size: number }) => void
    const upload = vi.spyOn(musicApi, 'driveWebdavUpload')
      .mockImplementationOnce(() => new Promise((resolve) => { resolveUpload = resolve }))
      .mockResolvedValue({ path: '/Folder/song.mp3', size: 1_000 })
    window.history.replaceState(null, '', '/music/cloud?source=webdav')
    rendered = renderElement(createElement(CloudDrivePage))
    await flush()

    const mediaName = [...rendered.container.querySelectorAll<HTMLElement>('span')]
      .find((element) => element.textContent === 'song.mp3')
    expect(mediaName?.closest('button')).toBeNull()
    const input = rendered.container.querySelector<HTMLInputElement>('input[type="file"]')!
    chooseFiles(input, [new File(['audio'], 'song.mp3', { type: 'audio/mpeg' })])
    expect(rendered.container.textContent).toContain('WebDAV · /')
    expect(upload).toHaveBeenCalledWith('', expect.any(File))

    act(() => buttonByText(rendered!.container, 'Folder')!.click())
    expect(rendered.container.textContent).not.toContain('WebDAV · /')
    await act(async () => {
      resolveUpload({ path: '/song.mp3', size: 1_000 })
      await Promise.resolve()
    })
    expect(useUi.getState().toasts.some((toast) => toast.title === musicText('music.cloud.upload_done', { name: 'song.mp3' }))).toBe(false)

    chooseFiles(input, [new File(['audio'], 'song.mp3', { type: 'audio/mpeg' })])
    expect(rendered.container.textContent).toContain('WebDAV · /Folder')
    act(() => buttonByText(rendered!.container, musicText('music.upload.cancel'))!.click())
    expect(rendered.container.textContent).not.toContain('WebDAV · /Folder')
    await flush()
  })

  it('aborts an initialized R2 upload and logs remote cleanup failure', async () => {
    let resolveInit!: (value: { uploadId: string; partSize: number; uploadedParts: number[] }) => void
    vi.spyOn(musicApi, 'initUpload').mockImplementation(() => new Promise((resolve) => { resolveInit = resolve }))
    const abort = vi.spyOn(musicApi, 'abortUpload').mockRejectedValue(new Error('cleanup refused'))
    const warning = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    window.history.replaceState(null, '', '/music/cloud?source=r2')
    rendered = renderElement(createElement(CloudDrivePage))
    await flush()

    const input = rendered.container.querySelector<HTMLInputElement>('input[type="file"]')!
    chooseFiles(input, [new File(['audio'], 'song.mp3', { type: 'audio/mpeg' })])
    await flush()
    act(() => buttonByText(rendered!.container, musicText('music.upload.cancel'))!.click())
    await act(async () => {
      resolveInit({ uploadId: 'upload-1', partSize: 1_000, uploadedParts: [] })
      await Promise.resolve()
      await Promise.resolve()
    })

    expect(abort).toHaveBeenCalledWith('upload-1')
    expect(warning).toHaveBeenCalledWith(
      '[inkstone] Cloud-drive upload cleanup failed:',
      expect.objectContaining({ uploadId: 'upload-1' }),
    )
  })

  it('cancels Alist uploads on folder/mount changes and keeps media names non-interactive', async () => {
    let resolveRoot!: (value: { path: string; size: number }) => void
    let resolveFolder!: (value: { path: string; size: number }) => void
    const upload = vi.spyOn(musicApi, 'alistUpload')
      .mockImplementationOnce(() => new Promise((resolve) => { resolveRoot = resolve }))
      .mockImplementationOnce(() => new Promise((resolve) => { resolveFolder = resolve }))
      .mockResolvedValue({ path: '/Folder/song.mp3', size: 1_000 })
    rendered = renderElement(createElement(AlistPanel, {
      mounts: [mount('mount-1', 'Mount one'), mount('mount-2', 'Mount two')],
      onChanged: vi.fn(),
    }))
    await flush()

    const mediaName = [...rendered.container.querySelectorAll<HTMLElement>('span')]
      .find((element) => element.textContent === 'song.mp3')
    expect(mediaName?.closest('button')).toBeNull()
    const input = rendered.container.querySelector<HTMLInputElement>('input[type="file"]')!
    chooseFiles(input, [new File(['audio'], 'song.mp3', { type: 'audio/mpeg' })])
    expect(rendered.container.textContent).toContain('Mount one · /')
    expect(upload).toHaveBeenCalledWith('mount-1', '', expect.any(File))

    act(() => buttonByText(rendered!.container, 'Folder')!.click())
    expect(rendered.container.textContent).not.toContain('Mount one · /')
    await act(async () => {
      resolveRoot({ path: '/song.mp3', size: 1_000 })
      await Promise.resolve()
    })

    chooseFiles(input, [new File(['audio'], 'song.mp3', { type: 'audio/mpeg' })])
    expect(rendered.container.textContent).toContain('Mount one · /Folder')
    const select = rendered.container.querySelector('select') as HTMLSelectElement
    act(() => {
      select.value = 'mount-2'
      select.dispatchEvent(new Event('change', { bubbles: true }))
    })
    expect(rendered.container.textContent).not.toContain('Mount one · /Folder')
    await act(async () => {
      resolveFolder({ path: '/Folder/song.mp3', size: 1_000 })
      await Promise.resolve()
    })
    expect(useUi.getState().toasts.some((toast) => toast.title === musicText('music.cloud.upload_done', { name: 'song.mp3' }))).toBe(false)
  })

  it('clears the Alist token when the mount dialog closes', async () => {
    rendered = renderElement(createElement(AlistPanel, { mounts: [], onChanged: vi.fn() }))
    await flush()
    act(() => buttonByText(rendered!.container, musicText('music.cloud.alist.add'))!.click())
    const token = document.querySelector<HTMLInputElement>('input[type="password"]')!
    act(() => {
      token.value = 'secret-token'
      token.dispatchEvent(new Event('input', { bubbles: true }))
    })
    act(() => buttonByText(document.body, musicText('common.cancel'))!.click())
    act(() => buttonByText(rendered!.container, musicText('music.cloud.alist.add'))!.click())
    expect(document.querySelector<HTMLInputElement>('input[type="password"]')?.value).toBe('')
  })
})

describe('public playlist failures and proxied artwork', () => {
  it.each([
    [429, 'api.error.too_many_attempts'],
    [503, 'api.error.storage_unavailable'],
  ])('distinguishes HTTP %i from a missing share', async (status, key) => {
    vi.spyOn(musicApi, 'publicPlaylist').mockRejectedValue(new ApiError(status, 'failed', 'Request failed'))
    rendered = renderElement(createElement(PublicPlaylistPage, { slug: 'shared' }))
    await flush()
    expect(rendered.container.querySelector('h1')?.textContent).toBe(musicText(key))
    expect(rendered.container.textContent).not.toContain(musicText('music.public.not_found'))
  })

  it('proxies a remote public playlist cover', async () => {
    const payload: MusicPublicPlaylistPayload = {
      playlist: {
        name: 'Shared playlist', description: '', coverUrl: 'https://provider.example/cover.jpg',
        trackCount: 0, updatedAt: 0,
      },
      tracks: [],
      truncated: false,
    }
    vi.spyOn(musicApi, 'publicPlaylist').mockResolvedValue(payload)
    rendered = renderElement(createElement(PublicPlaylistPage, { slug: 'shared' }))
    await flush()
    expect(rendered.container.querySelector('img')?.getAttribute('src')).toContain('/api/music/media/provider-cover')
  })

  it('proxies a remote user avatar', async () => {
    const account: MusicAccount = {
      provider: 'netease', accountId: 'account-1', nickname: 'Listener',
      avatarUrl: 'https://provider.example/account.jpg', status: 'connected', updatedAt: 0,
    }
    vi.spyOn(musicApi, 'account').mockResolvedValue({ account })
    vi.spyOn(musicApi, 'user').mockResolvedValue({
      id: 'user-1', nickname: 'Listener', avatarUrl: 'https://provider.example/avatar.jpg',
      signature: '', follows: 0, followers: 0, playlists: [],
    })
    rendered = renderElement(createElement(UserPage, { page: { kind: 'user', id: 'user-1' } }))
    await flush()
    expect(rendered.container.querySelector('img')?.getAttribute('src')).toContain('/api/music/media/provider-cover')
  })

  it('proxies a remote playlist cover in the edit preview', async () => {
    const playlist: MusicPlaylist = {
      id: 'playlist-1', name: 'Playlist', description: '', coverUrl: 'https://provider.example/cover.jpg',
      provider: 'local', providerId: '', kind: 'manual', sortOrder: 0, pinnedAt: null,
      shareSlug: null, trackCount: 0, createdAt: 0, updatedAt: 0,
    }
    rendered = renderElement(createElement(PlaylistMenu, {
      playlist,
      children: (props: PlaylistMenuTriggerProps) => createElement('button', { ...props, type: 'button' }, 'Open menu'),
    }))
    act(() => buttonByText(rendered!.container, 'Open menu')!.click())
    act(() => buttonByText(document.body, musicText('music.playlist.edit'))!.click())
    expect(document.querySelector<HTMLImageElement>('[role="dialog"] img')?.getAttribute('src'))
      .toContain('/api/music/media/provider-cover')
  })
})

describe('MV exclusivity', () => {
  it('pauses music when the video plays and pauses the video when music starts', async () => {
    const detail: MusicMvDetail = {
      mv: { id: 'mv-1', name: 'Video', coverUrl: 'https://provider.example/poster.jpg', artist: 'Artist', durationMs: 60_000, playCount: 1 },
      description: '',
      publishTime: 0,
    }
    vi.spyOn(musicApi, 'mv').mockResolvedValue(detail)
    vi.spyOn(musicApi, 'search').mockResolvedValue({
      type: 'mv', tracks: [], albums: [], artists: [], playlists: [], users: [], radios: [], total: 2, hasMore: false,
      mvs: [detail.mv, { ...detail.mv, id: 'mv-2', name: 'Next video' }],
    })
    vi.spyOn(musicApi, 'upsertTracks').mockResolvedValue({ tracks: [{ ...track('mv-track'), kind: 'mv', format: 'mp4' }] })
    const playerPause = vi.spyOn(useMusicPlayer.getState(), 'pause').mockImplementation(() => undefined)
    const mediaPause = vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => undefined)
    rendered = renderElement(createElement(MvPage, { page: { kind: 'mvDetail', id: 'mv-1' } }))
    await flush()

    const video = rendered.container.querySelector<HTMLVideoElement>('video')!
    expect(video.poster).toContain('/api/music/media/provider-cover')
    expect(buttonByText(rendered.container, musicText('music.mv.previous'))?.disabled).toBe(true)
    expect(buttonByText(rendered.container, musicText('music.mv.next'))?.disabled).toBe(false)
    expect(rendered.container.querySelector<HTMLAnchorElement>('a[download]')?.getAttribute('href')).toContain('download=1')
    expect(rendered.container.textContent).toContain('Next video')
    act(() => video.dispatchEvent(new Event('play')))
    expect(playerPause).toHaveBeenCalledTimes(1)
    act(() => useMusicPlayer.setState({ status: 'playing' }))
    expect(mediaPause).toHaveBeenCalled()
  })
})
