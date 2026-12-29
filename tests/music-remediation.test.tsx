// @vitest-environment jsdom
import { act, createElement, Fragment } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { MusicMvDetail, MusicPublicPlaylistPayload } from '../src/shared/music/api'
import type { MusicAccount, MusicMount, MusicPlaylist, MusicPlaylistFolder, MusicPlaylistMember, MusicTrack } from '../src/shared/music/model'
import { ApiError } from '../src/client/lib/api'
import { initI18n } from '../src/client/lib/i18n'
import { installTestGlobals, renderElement, type RenderedElement } from '../src/client/lib/test-render'
import { musicApi } from '../src/client/features/music/api'
import { AlistPanel } from '../src/client/features/music/components/AlistPanel'
import { CloudUploadPanel } from '../src/client/features/music/components/CloudUploadPanel'
import { useMusicCloudUploads } from '../src/client/features/music/store/cloud-uploads'
import { MusicSidebar } from '../src/client/features/music/components/MusicSidebar'
import { PlaylistMenu, type PlaylistMenuTriggerProps } from '../src/client/features/music/components/PlaylistMenu'
import { ConfirmHost } from '../src/client/components/overlay'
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

function playlist(id: string, name: string, folderId: string | null = null): MusicPlaylist {
  return {
    id, ownerId: 'owner-1', role: 'owner', name, description: '', coverUrl: '', provider: 'local', providerId: '', kind: 'manual',
    folderId, sortOrder: 0, pinnedAt: null, shareSlug: null, trackCount: 0, createdAt: 0, updatedAt: 0,
  }
}

function folder(id = 'folder-1', name = 'Focus'): MusicPlaylistFolder {
  return { id, name, sortOrder: 0, createdAt: 0, updatedAt: 0 }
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

function changeValue(control: HTMLInputElement | HTMLSelectElement, value: string): void {
  const prototype = control instanceof HTMLSelectElement ? HTMLSelectElement.prototype : HTMLInputElement.prototype
  const setter = Object.getOwnPropertyDescriptor(prototype, 'value')?.set
  act(() => {
    setter?.call(control, value)
    control.dispatchEvent(new Event(control instanceof HTMLSelectElement ? 'change' : 'input', { bubbles: true }))
  })
}

let rendered: RenderedElement | null = null

beforeEach(async () => {
  installTestGlobals()
  localStorage.clear()
  await initI18n()
  useUi.setState({ toasts: [] })
  useMusicLibrary.setState({
    status: 'ready', error: null, errorDetail: null, favorites: [], playlists: [], playlistFolders: [], playlistInvites: [],
  })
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
  useMusicCloudUploads.setState({ tasks: [], paused: false })
  rendered?.unmount()
  rendered = null
  document.body.innerHTML = ''
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

function confirmPreflightAndFlush(): void {
  const label = musicText('music.cloud.preflight_confirm', { count: 1 })
  const btn = [...document.body.querySelectorAll<HTMLButtonElement>('button')]
    .find((button) => button.textContent?.trim() === label || button.textContent?.trim().startsWith(label.split(' (')[0]!))
  if (!btn) throw new Error('Preflight confirm button not found in DOM: ' + document.body.textContent?.slice(-400))
  act(() => btn.click())
}

describe('cloud file rows and uploads', () => {
  it('renders a media filename as text, survives folder change and cancels only on explicit action', async () => {
    const signals: AbortSignal[] = []
    const upload = vi.spyOn(musicApi, 'driveWebdavUpload')
      .mockImplementationOnce((_dir, _file, options) => {
        const signal = options?.signal
        if (signal) signals.push(signal)
        return new Promise((resolve, reject) => {
          signal?.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError")), { once: true })
        })
      })
      .mockImplementation((_dir, _file, options) => {
        if (options?.signal) signals.push(options.signal)
        return new Promise(() => undefined)
      })
    window.history.replaceState(null, '', '/music/cloud?source=webdav')
    rendered = renderElement(createElement(Fragment, null, createElement(CloudDrivePage), createElement(CloudUploadPanel)))
    await flush()

    const mediaName = [...rendered.container.querySelectorAll<HTMLElement>('span')]
      .find((element) => element.textContent === 'song.mp3')
    expect(mediaName?.closest('button')).toBeNull()
    const input = rendered.container.querySelector<HTMLInputElement>('input[type="file"]')!
    chooseFiles(input, [new File(['audio'], 'song.mp3', { type: 'audio/mpeg' })])
    await flush()
    confirmPreflightAndFlush()
    await vi.waitFor(() => expect(upload).toHaveBeenCalledWith('', expect.any(File), expect.objectContaining({ signal: expect.any(Object) })))

    act(() => buttonByText(rendered!.container, 'Folder')!.click())
    // Browsing another folder never aborts an in-flight task (ENG-08)
    expect(useMusicCloudUploads.getState().tasks).toHaveLength(1)
    expect(useMusicCloudUploads.getState().tasks[0]?.status).toBe('uploading')
    expect(signals[0]?.aborted).toBe(false)

    const firstTaskName = useMusicCloudUploads.getState().tasks[0]!.name
    const cancelLabel = musicText('music.cloud.upload_panel_cancel_item', { name: firstTaskName })
    const cancelButton = [...document.body.querySelectorAll<HTMLButtonElement>('button')]
      .find((button) => button.getAttribute('aria-label') === cancelLabel)!
    act(() => cancelButton.click())
    await vi.waitFor(() => expect(signals[0]?.aborted).toBe(true))
    await vi.waitFor(() => expect(useMusicCloudUploads.getState().tasks[0]?.status).toBe('cancelled'))
  })

  it('aborts an initialized R2 upload and cleans up remote multipart parts when cancelled', async () => {
    let resolveInit!: (value: { uploadId: string; partSize: number; uploadedParts: number[] }) => void
    const initSpy = vi.spyOn(musicApi, 'initUpload').mockImplementation(() => new Promise((resolve) => { resolveInit = resolve }))
    const abort = vi.spyOn(musicApi, 'abortUpload').mockResolvedValue({ aborted: true } as unknown as Awaited<ReturnType<typeof musicApi.abortUpload>>)
    window.history.replaceState(null, '', '/music/cloud?source=r2')
    rendered = renderElement(createElement(Fragment, null, createElement(CloudDrivePage), createElement(CloudUploadPanel)))
    await flush()

    const input = rendered.container.querySelector<HTMLInputElement>('input[type="file"]')!
    chooseFiles(input, [new File(['audio'], 'song.mp3', { type: 'audio/mpeg' })])
    await flush()
    confirmPreflightAndFlush()
    await vi.waitFor(() => expect(initSpy).toHaveBeenCalled())
    const cancelLabel = musicText('music.cloud.upload_panel_cancel_item', { name: 'song.mp3' })
    const cancelButton = [...document.body.querySelectorAll<HTMLButtonElement>('button')]
      .find((button) => button.getAttribute('aria-label') === cancelLabel)!
    act(() => cancelButton.click())
    await act(async () => {
      resolveInit({ uploadId: 'upload-1', partSize: 1_000, uploadedParts: [] })
      await Promise.resolve()
      await Promise.resolve()
    })

    await vi.waitFor(() => expect(abort).toHaveBeenCalledWith('upload-1'))
    await vi.waitFor(() => expect(useMusicCloudUploads.getState().tasks[0]?.status).toBe('cancelled'))
  })

  it('keeps Alist uploads alive across folder/mount changes and keeps media names non-interactive', async () => {
    const signals: AbortSignal[] = []
    let resolveRoot!: (value: { path: string; size: number }) => void
    const upload = vi.spyOn(musicApi, 'alistUpload')
      .mockImplementationOnce((_mount, _dir, _file, options) => {
        if (options?.signal) signals.push(options.signal)
        return new Promise((resolve) => { resolveRoot = resolve })
      })
      .mockImplementation((_mount, _dir, _file, options) => {
        if (options?.signal) signals.push(options.signal)
        return new Promise(() => undefined)
      })
    rendered = renderElement(createElement(Fragment, null, createElement(AlistPanel, {
      mounts: [mount('mount-1', 'Mount one'), mount('mount-2', 'Mount two')],
      tracks: [],
      onChanged: vi.fn(),
      onMovedTrack: vi.fn(),
    }), createElement(CloudUploadPanel)))
    await flush()

    const mediaName = [...rendered.container.querySelectorAll<HTMLElement>('span')]
      .find((element) => element.textContent === 'song.mp3')
    expect(mediaName?.closest('button')).toBeNull()
    const input = rendered.container.querySelector<HTMLInputElement>('input[type="file"]')!
    chooseFiles(input, [new File(['audio'], 'song.mp3', { type: 'audio/mpeg' })])
    await flush()
    confirmPreflightAndFlush()
    await vi.waitFor(() => expect(upload).toHaveBeenCalledWith('mount-1', '', expect.any(File), expect.objectContaining({ signal: expect.any(Object) })))

    act(() => buttonByText(rendered!.container, 'Folder')!.click())
    const select = rendered.container.querySelector('select') as HTMLSelectElement
    act(() => {
      select.value = 'mount-2'
      select.dispatchEvent(new Event('change', { bubbles: true }))
    })
    expect(signals[0]?.aborted).toBe(false)
    expect(useMusicCloudUploads.getState().tasks[0]?.status).toBe('uploading')
    await act(async () => {
      resolveRoot({ path: '/song.mp3', size: 1_000 })
      await Promise.resolve()
    })
    await vi.waitFor(() => expect(useMusicCloudUploads.getState().tasks[0]?.status).toBe('done'))
  })

  it('clears the Alist token when the mount dialog closes', async () => {
    rendered = renderElement(createElement(AlistPanel, { mounts: [], tracks: [], onChanged: vi.fn(), onMovedTrack: vi.fn() }))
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
  ] as const)('distinguishes HTTP %i from a missing share', async (status, key) => {
    vi.spyOn(musicApi, 'publicPlaylist').mockRejectedValue(new ApiError(status, 'failed', 'Request failed'))
    rendered = renderElement(createElement(PublicPlaylistPage, { slug: 'shared' }))
    await flush()
    expect(rendered.container.querySelector('h1')?.textContent).toBe(musicText(key))
    expect(rendered.container.textContent).not.toContain(musicText('music.public.not_found'))
  })

  it('loads a public playlist remote cover directly without an authenticated proxy', async () => {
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
    const cover = rendered.container.querySelector('img')
    expect(cover?.getAttribute('src')).toBe('https://provider.example/cover.jpg')
    expect(cover?.getAttribute('referrerpolicy')).toBe('no-referrer')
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
      id: 'playlist-1', ownerId: 'owner-1', role: 'owner', name: 'Playlist', description: '', coverUrl: 'https://provider.example/cover.jpg',
      provider: 'local', providerId: '', kind: 'manual', folderId: null, sortOrder: 0, pinnedAt: null,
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

describe('playlist folders in the music sidebar', () => {
  function renderSidebar(): void {
    rendered = renderElement(createElement(Fragment, null,
      createElement(MusicSidebar, { pathname: '/music/playlists', assistantOpen: false, onToggleAssistant: vi.fn() }),
      createElement(ConfirmHost),
    ))
  }

  function folderSection(scope: HTMLElement, name: string): HTMLElement {
    const section = [...scope.querySelectorAll<HTMLElement>('section')]
      .find((candidate) => candidate.querySelector('button[aria-expanded]')?.textContent?.includes(name))
    expect(section).toBeDefined()
    return section!
  }

  it('groups unfiled playlists separately, collapses folders, and keeps the first-30 limit and playlist menu', async () => {
    useMusicLibrary.setState({
      playlists: [playlist('p0', 'Foldered', 'folder-1'), ...Array.from({ length: 30 }, (_, index) => playlist(`p${index + 1}`, `Root ${index + 1}`))],
      playlistFolders: [folder()],
    })
    renderSidebar()
    const grouped = folderSection(rendered!.container, 'Focus')
    expect(grouped.querySelector('a[href="/music/playlist/p0"]')?.textContent).toContain('Foldered')
    const unfiled = [...rendered!.container.querySelectorAll<HTMLElement>('section')]
      .find((section) => section.querySelector('p')?.textContent === musicText('music.playlist.folder.root'))!
    expect(unfiled.textContent).toContain('Root 1')
    expect(unfiled.textContent).not.toContain('Foldered')
    expect(rendered!.container.textContent).not.toContain('Root 30')
    expect(grouped.querySelector(`button[aria-label="${musicText('music.playlist.more')}"]`)).not.toBeNull()

    const toggle = buttonByText(grouped, 'Focus')!
    expect(toggle.getAttribute('aria-expanded')).toBe('true')
    act(() => toggle.click())
    expect(toggle.getAttribute('aria-expanded')).toBe('false')
    expect(grouped.querySelector('a[href="/music/playlist/p0"]')?.closest('[hidden]')).not.toBeNull()
    act(() => toggle.click())
    expect(toggle.getAttribute('aria-expanded')).toBe('true')
    await flush()
  })

  it('creates a folder through the store and shows its expanded header', async () => {
    const request = vi.spyOn(musicApi, 'request').mockResolvedValue(folder())
    renderSidebar()
    act(() => rendered!.container.querySelector<HTMLButtonElement>(`button[aria-label="${musicText('music.playlist.folder.create')}"]`)!.click())
    const dialog = document.querySelector<HTMLElement>('[role="dialog"]')!
    changeValue(dialog.querySelector<HTMLInputElement>('input')!, 'Focus')
    act(() => buttonByText(dialog, musicText('music.playlist.folder.create'))!.click())
    await flush()

    expect(request).toHaveBeenCalledWith('/api/music/library/playlist-folders', { method: 'POST', body: { name: 'Focus' } })
    expect(useMusicLibrary.getState().playlistFolders.map((entry) => entry.id)).toContain('folder-1')
    expect(folderSection(rendered!.container, 'Focus').querySelector('button[aria-expanded]')?.getAttribute('aria-expanded')).toBe('true')
  })

  it('creates a playlist in the folder selected with the project Select', async () => {
    const created = playlist('created', 'New mix', 'folder-1')
    const request = vi.spyOn(musicApi, 'request').mockResolvedValue(created)
    useMusicLibrary.setState({ playlistFolders: [folder()] })
    renderSidebar()
    act(() => rendered!.container.querySelector<HTMLButtonElement>(`button[aria-label="${musicText('music.playlist.create')}"]`)!.click())
    const dialog = document.querySelector<HTMLElement>('[role="dialog"]')!
    changeValue(dialog.querySelector<HTMLInputElement>('input')!, 'New mix')
    changeValue(dialog.querySelector('select') as unknown as HTMLInputElement, 'folder-1')
    act(() => buttonByText(dialog, musicText('music.playlist.create'))!.click())
    await flush()

    expect(request).toHaveBeenCalledWith('/api/music/library/playlists', {
      method: 'POST', body: { name: 'New mix', description: '', folderId: 'folder-1' },
    })
    expect(useMusicLibrary.getState().playlists[0]?.folderId).toBe('folder-1')
  })

  it.each([
    { initialFolder: null, selectedFolder: 'folder-1', expectedFolder: 'folder-1' },
    { initialFolder: 'folder-1', selectedFolder: '', expectedFolder: null },
  ])('saves an edited playlist folder as $expectedFolder', async ({ initialFolder, selectedFolder, expectedFolder }) => {
    const original = playlist('playlist-1', 'Mix', initialFolder)
    const request = vi.spyOn(musicApi, 'request').mockResolvedValue({ ...original, folderId: expectedFolder })
    useMusicLibrary.setState({ playlists: [original], playlistFolders: [folder()] })
    renderSidebar()
    const row = rendered!.container.querySelector('a[href="/music/playlist/playlist-1"]')!.closest('li')!
    act(() => row.querySelector<HTMLButtonElement>(`button[aria-label="${musicText('music.playlist.more')}"]`)!.click())
    act(() => buttonByText(document.body, musicText('music.playlist.edit'))!.click())
    const dialog = document.querySelector<HTMLElement>('[role="dialog"]')!
    expect((dialog.querySelector('select') as unknown as HTMLInputElement)?.value).toBe(initialFolder ?? '')
    changeValue(dialog.querySelector('select') as unknown as HTMLInputElement, selectedFolder)
    act(() => buttonByText(dialog, musicText('common.save'))!.click())
    await flush()

    expect(request).toHaveBeenCalledWith('/api/music/library/playlists/playlist-1', {
      method: 'PATCH', body: { name: 'Mix', description: '', folderId: expectedFolder },
    })
    expect(useMusicLibrary.getState().playlists[0]?.folderId).toBe(expectedFolder)
    const section = expectedFolder ? folderSection(rendered!.container, 'Focus') : rendered!.container
    expect(section.querySelector('a[href="/music/playlist/playlist-1"]')).not.toBeNull()
  })

  it('renames a folder from its menu', async () => {
    const request = vi.spyOn(musicApi, 'request').mockResolvedValue(folder('folder-1', 'Renamed'))
    useMusicLibrary.setState({ playlistFolders: [folder()] })
    renderSidebar()
    act(() => rendered!.container.querySelector<HTMLButtonElement>(`button[aria-label="${musicText('music.playlist.folder.more', { name: 'Focus' })}"]`)!.click())
    act(() => buttonByText(document.body, musicText('music.playlist.folder.rename'))!.click())
    const dialog = document.querySelector<HTMLElement>('[role="dialog"]')!
    changeValue(dialog.querySelector<HTMLInputElement>('input')!, 'Renamed')
    act(() => buttonByText(dialog, musicText('common.save'))!.click())
    await flush()

    expect(request).toHaveBeenCalledWith('/api/music/library/playlist-folders/folder-1', { method: 'PATCH', body: { name: 'Renamed' } })
    expect(folderSection(rendered!.container, 'Renamed')).toBeDefined()
  })

  it('keeps the folder and surfaces a failure when deletion is rejected', async () => {
    vi.spyOn(musicApi, 'request').mockRejectedValue(new Error('no'))
    useMusicLibrary.setState({ playlists: [playlist('playlist-1', 'Keep me', 'folder-1')], playlistFolders: [folder()] })
    renderSidebar()
    act(() => rendered!.container.querySelector<HTMLButtonElement>('button[aria-label="Folder actions: Focus"]')!.click())
    act(() => buttonByText(document.body, musicText('music.playlist.folder.delete'))!.click())
    act(() => buttonByText(document.querySelector<HTMLElement>('[role="dialog"]')!, musicText('music.playlist.folder.delete'))!.click())
    await flush()

    expect(useMusicLibrary.getState().playlistFolders.map((entry) => entry.id)).toEqual(['folder-1'])
    expect(useMusicLibrary.getState().playlists[0]?.folderId).toBe('folder-1')
    expect(useUi.getState().toasts.some((entry) => entry.title === musicText('music.playlist.folder.delete_failed'))).toBe(true)
  })

  it('confirms folder deletion and returns its playlists to the unfiled group without deleting them', async () => {
    const request = vi.spyOn(musicApi, 'request').mockResolvedValue({ ok: true })
    useMusicLibrary.setState({ playlists: [playlist('playlist-1', 'Keep me', 'folder-1')], playlistFolders: [folder()] })
    renderSidebar()
    act(() => rendered!.container.querySelector<HTMLButtonElement>(`button[aria-label="${musicText('music.playlist.folder.more', { name: 'Focus' })}"]`)!.click())
    act(() => buttonByText(document.body, musicText('music.playlist.folder.delete'))!.click())
    const confirmation = document.querySelector<HTMLElement>('[role="dialog"]')!
    expect(confirmation.textContent).toContain(musicText('music.playlist.folder.delete_body', { name: 'Focus' }))
    act(() => buttonByText(confirmation, musicText('music.playlist.folder.delete'))!.click())
    await flush()

    expect(request).toHaveBeenCalledWith('/api/music/library/playlist-folders/folder-1', { method: 'DELETE' })
    expect(useMusicLibrary.getState().playlistFolders).toEqual([])
    expect(useMusicLibrary.getState().playlists[0]?.folderId).toBeNull()
    const unfiled = [...rendered!.container.querySelectorAll<HTMLElement>('section')]
      .find((section) => section.querySelector('p')?.textContent === musicText('music.playlist.folder.root'))!
    expect(unfiled.querySelector('a[href="/music/playlist/playlist-1"]')?.textContent).toContain('Keep me')
  })
})

describe('playlist collaboration UI', () => {
  it('shows pending invitations only when present and responds optimistically', async () => {
    const invite = { playlistId: 'shared-1', playlistName: 'Shared mix', ownerId: 'owner-1', ownerName: 'Owner', createdAt: 1 }
    useMusicLibrary.setState({ playlistInvites: [invite] })
    const respond = vi.spyOn(musicApi, 'respondToPlaylistInvite').mockResolvedValue({ ok: true })
    rendered = renderElement(createElement(MusicSidebar, { pathname: '/music', assistantOpen: false, onToggleAssistant: vi.fn() }))

    expect(rendered.container.textContent).toContain(musicText('music.playlist.invites_title'))
    expect(rendered.container.textContent).toContain('Shared mix')
    act(() => buttonByText(rendered!.container, musicText('music.playlist.accept_invite'))!.click())
    await flush()
    expect(respond).toHaveBeenCalledWith('shared-1', 'accepted')
    expect(useMusicLibrary.getState().playlistInvites).toEqual([])
    expect(rendered.container.textContent).not.toContain(musicText('music.playlist.invites_title'))
  })

  it('opens the owner collaborator dialog and invites and removes members', async () => {
    const member: MusicPlaylistMember = { userId: 'member-1', username: 'bobby', name: 'Bobby', role: 'editor', status: 'pending', createdAt: 1 }
    const members = vi.spyOn(musicApi, 'playlistMembers')
      .mockResolvedValueOnce({ members: [] })
      .mockResolvedValue({ members: [member] })
    const invite = vi.spyOn(musicApi, 'invitePlaylistMember').mockResolvedValue({ invited: true })
    const remove = vi.spyOn(musicApi, 'removePlaylistMember').mockResolvedValue({ ok: true })
    useMusicLibrary.setState({ playlists: [playlist('playlist-1', 'Shared mix')] })
    rendered = renderElement(createElement(PlaylistMenu, {
      playlist: playlist('playlist-1', 'Shared mix'),
      children: (props: PlaylistMenuTriggerProps) => createElement('button', { ...props, type: 'button' }, 'Open menu'),
    }))

    act(() => buttonByText(rendered!.container, 'Open menu')!.click())
    act(() => buttonByText(document.body, musicText('music.playlist.collaborators'))!.click())
    await flush()
    const dialog = document.querySelector<HTMLElement>('[role="dialog"]')!
    expect(dialog.textContent).toContain(musicText('music.playlist.collaborators_empty'))
    changeValue(dialog.querySelector<HTMLInputElement>('input')!, 'bobby')
    act(() => buttonByText(dialog, musicText('music.playlist.invite'))!.click())
    await flush()
    expect(invite).toHaveBeenCalledWith('playlist-1', 'bobby')
    expect(dialog.textContent).toContain('bobby')
    act(() => buttonByText(dialog, musicText('music.playlist.remove_member_short'))!.click())
    await flush()
    expect(remove).toHaveBeenCalledWith('playlist-1', 'member-1')
    expect(dialog.textContent).not.toContain('bobby')
    expect(members).toHaveBeenCalledTimes(2)
  })

  it('limits editors to playback, export and leaving the collaboration', () => {
    const shared = { ...playlist('shared-1', 'Shared mix'), ownerId: 'owner-1', role: 'editor' as const }
    rendered = renderElement(createElement(PlaylistMenu, {
      playlist: shared,
      children: (props: PlaylistMenuTriggerProps) => createElement('button', { ...props, type: 'button' }, 'Open menu'),
    }))
    act(() => buttonByText(rendered!.container, 'Open menu')!.click())

    expect(buttonByText(document.body, musicText('music.playlist.leave'))).toBeDefined()
    expect(buttonByText(document.body, musicText('music.playlist.export'))).toBeDefined()
    for (const key of ['music.playlist.pin', 'music.playlist.edit', 'music.playlist.import', 'music.playlist.share', 'music.playlist.delete', 'music.playlist.collaborators'] as const) {
      expect(buttonByText(document.body, musicText(key))).toBeUndefined()
    }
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
