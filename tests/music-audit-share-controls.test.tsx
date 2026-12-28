// @vitest-environment jsdom
import { act, createElement } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { MusicPlaylist } from '../src/shared/music/model'
import { initI18n } from '../src/client/lib/i18n'
import { installTestGlobals, renderElement, type RenderedElement } from '../src/client/lib/test-render'
import { musicApi } from '../src/client/features/music/api'
import { musicText } from '../src/client/features/music/components/labels'
import { formatDateTime } from '../src/client/features/music/pages/parts/P2QueryState'
import { PlaylistShareControls } from '../src/client/features/music/components/PlaylistShareControls'
import { useMusicLibrary } from '../src/client/features/music/store/library'

function playlist(patch: Partial<MusicPlaylist> = {}): MusicPlaylist {
  return {
    id: 'playlist-share-1', ownerId: 'owner-1', role: 'owner', name: 'Shared list', description: '',
    coverUrl: '', provider: 'local', providerId: '', kind: 'manual', folderId: null,
    sortOrder: 0, pinnedAt: null, shareSlug: null, trackCount: 0, createdAt: 1, updatedAt: 1,
    ...patch,
  }
}

let rendered: RenderedElement | null = null

beforeEach(async () => {
  installTestGlobals()
  await initI18n()
  useMusicLibrary.setState({ playlists: [], error: null, errorDetail: null })
})

afterEach(() => {
  rendered?.unmount()
  rendered = null
  vi.restoreAllMocks()
})

describe('PlaylistShareControls', () => {
  it('creates a link with the chosen expiry period', () => {
    const onCreate = vi.fn()
    rendered = renderElement(createElement(PlaylistShareControls, {
      playlist: playlist(),
      url: '',
      busy: false,
      onCreate,
      onUpdateExpiry: vi.fn(),
      onRotate: vi.fn(),
      onStop: vi.fn(),
      onCopy: vi.fn(),
    }))

    const select = rendered.container.querySelector('select')!
    expect(select.querySelectorAll('option')).toHaveLength(3)
    act(() => {
      const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')?.set
      setter?.call(select, '7')
      select.dispatchEvent(new Event('change', { bubbles: true }))
    })
    const createButton = [...rendered.container.querySelectorAll('button')]
      .find((button) => button.textContent?.includes(musicText('music.playlist.share_create')))!
    act(() => createButton.click())
    expect(onCreate).toHaveBeenCalledWith(7)
  })

  it('updates expiry on an active link, reports expired state, and offers rotation', () => {
    const onUpdateExpiry = vi.fn()
    const onRotate = vi.fn()
    const expiresAt = Date.now() + 86_400_000
    rendered = renderElement(createElement(PlaylistShareControls, {
      playlist: playlist({ shareSlug: 'slug-1', shareExpiresAt: expiresAt, shareVersion: 1 }),
      url: 'http://localhost/m/slug-1',
      busy: false,
      onCreate: vi.fn(),
      onUpdateExpiry,
      onRotate,
      onStop: vi.fn(),
      onCopy: vi.fn(),
    }))

    expect(rendered.container.textContent).toContain(musicText('music.playlist.share_expires_at', { date: formatDateTime(expiresAt) }))
    const select = rendered.container.querySelector('select')!
    act(() => {
      const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')?.set
      setter?.call(select, '30')
      select.dispatchEvent(new Event('change', { bubbles: true }))
    })
    expect(onUpdateExpiry).toHaveBeenCalledWith(30)

    const rotateButton = [...rendered.container.querySelectorAll('button')]
      .find((button) => button.textContent?.includes(musicText('music.playlist.share_rotate')))!
    act(() => rotateButton.click())
    expect(onRotate).toHaveBeenCalledTimes(1)

    rendered.rerender(createElement(PlaylistShareControls, {
      playlist: playlist({ shareSlug: 'slug-1', shareExpiresAt: Date.now() - 1000, shareVersion: 1 }),
      url: 'http://localhost/m/slug-1',
      busy: false,
      onCreate: vi.fn(),
      onUpdateExpiry,
      onRotate,
      onStop: vi.fn(),
      onCopy: vi.fn(),
    }))
    expect(rendered.container.textContent).toContain(musicText('music.playlist.share_expired'))
  })
})

describe('library store sharePlaylist options', () => {
  it('sends expiry and rotation payloads and stores the returned playlist', async () => {
    const initial = playlist({ shareSlug: 'old-slug' })
    useMusicLibrary.setState({ playlists: [initial] })
    const afterExpiry = playlist({ shareSlug: 'old-slug', shareExpiresAt: 1_800_500_000_000 })
    const request = vi.spyOn(musicApi, 'request')
      .mockResolvedValueOnce({ playlist: afterExpiry, url: 'http://localhost/m/old-slug' })
      .mockResolvedValueOnce({ playlist: playlist({ shareSlug: 'new-slug', shareVersion: 2 }), url: 'http://localhost/m/new-slug' })

    const url = await useMusicLibrary.getState().sharePlaylist('playlist-share-1', true, { expiresInDays: 7 })
    expect(url).toBe('http://localhost/m/old-slug')
    expect(request).toHaveBeenNthCalledWith(1, '/api/music/library/playlists/playlist-share-1/share', {
      method: 'POST',
      body: { expiresInDays: 7 },
    })
    expect(useMusicLibrary.getState().playlists[0]?.shareExpiresAt).toBe(1_800_500_000_000)

    const nextUrl = await useMusicLibrary.getState().sharePlaylist('playlist-share-1', true, { rotate: true })
    expect(nextUrl).toBe('http://localhost/m/new-slug')
    expect(request).toHaveBeenNthCalledWith(2, '/api/music/library/playlists/playlist-share-1/share', {
      method: 'POST',
      body: { rotate: true },
    })
    expect(useMusicLibrary.getState().playlists[0]?.shareSlug).toBe('new-slug')
  })
})
