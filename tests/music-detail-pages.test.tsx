// @vitest-environment jsdom
import { act, createElement } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { MusicAlbumDetail, MusicPlaylistDetail } from '../src/shared/music/api'
import type { MusicTrack } from '../src/shared/music/model'
import { initI18n } from '../src/client/lib/i18n'
import { installTestGlobals, renderElement, type RenderedElement } from '../src/client/lib/test-render'
import { musicApi } from '../src/client/features/music/api'
import { musicText } from '../src/client/features/music/components/labels'
import { AlbumPage } from '../src/client/features/music/pages/AlbumPage'
import { PlaylistPage } from '../src/client/features/music/pages/PlaylistPage'
import { useMusicLibrary } from '../src/client/features/music/store/library'
import { useMusicPlayer } from '../src/client/features/music/store/player'
import { useUi } from '../src/client/store/ui'

function track(id: string): MusicTrack {
  return {
    id,
    provider: 'netease',
    providerId: id,
    kind: 'song',
    title: `Track ${id}`,
    artists: [{ id: 'artist-1', name: 'Artist one' }],
    album: 'Album one',
    albumId: 'album-1',
    coverUrl: '',
    coverKey: '',
    durationMs: 185_000,
    format: 'mp3',
    bitrate: 320_000,
    size: 1_000,
    sha256: '',
    r2Key: null,
    source: 'netease',
    sourceQuality: 'exhigh',
    createdAt: 0,
    updatedAt: 0,
  }
}

function albumDetail(page = 1): MusicAlbumDetail {
  const tracks = page === 1 ? [track('1'), track('2')] : [track('3'), track('4')]
  return {
    album: {
      id: 'album-1',
      name: 'Album one',
      coverUrl: '',
      artists: ['Artist one'],
      publishTime: 0,
      trackCount: 51,
    },
    description: '',
    tracks,
    total: 51,
    hasMore: page === 1,
  }
}

function playlistDetail(page = 1): MusicPlaylistDetail {
  return {
    playlist: {
      id: '123',
      provider: 'netease',
      providerId: '123',
      name: 'Playlist one',
      description: '',
      coverUrl: '',
      trackCount: 3,
    },
    tracks: page === 1 ? [track('1'), track('2')] : [track('3')],
    total: 3,
    hasMore: page === 1,
  }
}

function buttonByText(scope: HTMLElement, text: string): HTMLButtonElement | undefined {
  return [...scope.querySelectorAll<HTMLButtonElement>('button')].find(
    (button) => (button.textContent ?? '').trim() === text,
  )
}

async function flush(): Promise<void> {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0))
    await Promise.resolve()
  })
}

let rendered: RenderedElement | null = null

beforeEach(async () => {
  installTestGlobals()
  localStorage.clear()
  await initI18n()
  useUi.setState({ toasts: [] })
  useMusicLibrary.setState({ playlists: [] })
  vi.spyOn(useMusicPlayer.getState(), 'playTrack').mockResolvedValue(true)
})

afterEach(() => {
  rendered?.unmount()
  rendered = null
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('AlbumPage pagination', () => {
  it('requests the selected page and renders that server page', async () => {
    const album = vi.spyOn(musicApi, 'album').mockImplementation(async (_id, page) => albumDetail(page))
    rendered = renderElement(createElement(AlbumPage, { id: 'album-1' }))
    await flush()

    expect(album).toHaveBeenCalledWith('album-1', 1, 50, expect.any(AbortSignal))
    expect(rendered.container.textContent).toContain('Track 1')
    expect(rendered.container.textContent).not.toContain('Track 3')

    act(() => buttonByText(rendered!.container, '2')!.click())
    await flush()

    expect(album).toHaveBeenLastCalledWith('album-1', 2, 50, expect.any(AbortSignal))
    expect(rendered.container.textContent).toContain('Track 3')
    expect(rendered.container.textContent).not.toContain('Track 1')
  })
})

describe('PlaylistPage play all', () => {
  it('loads every page before queuing the complete playlist', async () => {
    const playlist = vi.spyOn(musicApi, 'playlist').mockImplementation(
      async (_id, _provider, page) => playlistDetail(page),
    )
    rendered = renderElement(createElement(PlaylistPage, { id: '123' }))
    await flush()

    act(() => buttonByText(rendered!.container, musicText('music.common.play_all'))!.click())
    await flush()

    expect(playlist.mock.calls.map((call) => call.slice(0, 5))).toEqual([
      ['123', 'netease', 1, 100, expect.any(AbortSignal)],
      ['123', 'netease', 1, 100, expect.any(AbortSignal)],
      ['123', 'netease', 2, 100, expect.any(AbortSignal)],
    ])
    expect(useMusicPlayer.getState().playTrack).toHaveBeenCalledWith(track('1'), {
      queue: [track('1'), track('2'), track('3')],
    })
  })

  it('does not queue a partial playlist when a later page fails', async () => {
    vi.spyOn(musicApi, 'playlist')
      .mockResolvedValueOnce(playlistDetail(1))
      .mockResolvedValueOnce(playlistDetail(1))
      .mockRejectedValueOnce(new Error('page two failed'))
    rendered = renderElement(createElement(PlaylistPage, { id: '123' }))
    await flush()

    act(() => buttonByText(rendered!.container, musicText('music.common.play_all'))!.click())
    await flush()

    expect(useMusicPlayer.getState().playTrack).not.toHaveBeenCalled()
    expect(useUi.getState().toasts.at(-1)).toMatchObject({
      title: musicText('music.playlist.load_failed'),
      tone: 'danger',
    })
  })
})
