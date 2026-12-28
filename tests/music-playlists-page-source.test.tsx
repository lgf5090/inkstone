// @vitest-environment jsdom
import { act, createElement } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { MusicPlaylistDetail, MusicPlaylistSummary } from '../src/shared/music/api'
import type { MusicTrack } from '../src/shared/music/model'
import { initI18n } from '../src/client/lib/i18n'
import { installTestGlobals, renderElement, type RenderedElement } from '../src/client/lib/test-render'
import { musicApi } from '../src/client/features/music/api'
import { musicText } from '../src/client/features/music/components/labels'
import { PlaylistsPage } from '../src/client/features/music/pages/BrowsePages'
import { PlaylistPage } from '../src/client/features/music/pages/PlaylistPage'
import { musicPathFor, parseMusicAddress } from '../src/client/features/music/music-address'
import { useMusicLibrary } from '../src/client/features/music/store/library'
import { useMusicPlayer } from '../src/client/features/music/store/player'
import { useUi } from '../src/client/store/ui'

const QQ_ID = '7707261125'

function qqTrack(): MusicTrack {
  return {
    id: 'qq:002xTzGb2UBQRk',
    provider: 'qq',
    providerId: '002xTzGb2UBQRk',
    kind: 'song',
    title: 'QQ Track',
    artists: [{ id: '', name: 'DouDou' }],
    album: 'Album',
    albumId: 'alb1',
    coverUrl: '',
    coverKey: '',
    durationMs: 205_000,
    format: 'mp3',
    bitrate: 320_000,
    size: 1_000,
    sha256: '',
    r2Key: null,
    source: 'qq',
    sourceQuality: 'exhigh',
    createdAt: 0,
    updatedAt: 0,
  }
}

function summary(id: string, provider: 'netease' | 'qq', name: string): MusicPlaylistSummary {
  return { id, provider, providerId: id, name, description: '', coverUrl: '', trackCount: 10 }
}

function detail(id: string, provider: 'netease' | 'qq'): MusicPlaylistDetail {
  return { playlist: summary(id, provider, 'QQ歌单'), tracks: [qqTrack()], total: 1, hasMore: false }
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

describe('PlaylistsPage multi-source tabs', () => {
  it('shows only enabled sources with playlist capability and requests QQ square when QQ tab clicked', async () => {
    vi.spyOn(musicApi, 'providers').mockResolvedValue({
      items: [
        { id: 'netease', enabled: true, connected: false, capabilities: { playlists: true } },
        { id: 'qq', enabled: true, connected: false, capabilities: { playlists: true } },
        { id: 'kuwo', enabled: true, connected: false, capabilities: { playlists: false } },
        { id: 'kugou', enabled: false, connected: false, capabilities: { playlists: true } },
      ],
    } as unknown as Awaited<ReturnType<typeof musicApi.providers>>)
    const categories = vi.spyOn(musicApi, 'playlistCategories').mockResolvedValue({ items: [] })
    const square = vi.spyOn(musicApi, 'playlistSquare').mockImplementation(async (_p, _l, _cat, _order, source) => ({
      items: source === 'qq' ? [summary(QQ_ID, 'qq', 'QQ精选歌单')] : [summary('12345', 'netease', '网易云精选歌单')],
      total: 1,
      hasMore: false,
    }))

    rendered = renderElement(createElement(PlaylistsPage))
    await flush()
    await flush()

    expect(buttonByText(rendered.container, musicText('music.provider.qq'))).toBeTruthy()
    expect(buttonByText(rendered.container, musicText('music.provider.kuwo'))).toBeUndefined()
    expect(rendered.container.textContent).toContain('网易云精选歌单')
    expect(square).toHaveBeenLastCalledWith(1, 30, '', 'hot', undefined)

    act(() => buttonByText(rendered!.container, musicText('music.provider.qq'))!.click())
    await flush()
    await flush()

    expect(square).toHaveBeenLastCalledWith(1, 30, '', 'hot', 'qq')
    expect(categories).toHaveBeenLastCalledWith('qq')
    expect(rendered.container.textContent).toContain('QQ精选歌单')
  })

  it('hides source tabs when only Netease is enabled for playlists', async () => {
    vi.spyOn(musicApi, 'providers').mockResolvedValue({
      items: [{ id: 'netease', enabled: true, connected: false, capabilities: { playlists: true } }],
    } as unknown as Awaited<ReturnType<typeof musicApi.providers>>)
    vi.spyOn(musicApi, 'playlistCategories').mockResolvedValue({ items: [] })
    vi.spyOn(musicApi, 'playlistSquare').mockResolvedValue({ items: [], total: 0, hasMore: false })
    rendered = renderElement(createElement(PlaylistsPage))
    await flush()
    await flush()
    expect(buttonByText(rendered.container, musicText('music.provider.qq'))).toBeUndefined()
  })
})

describe('playlist source address and detail loading', () => {
  it('round-trips source=qq in playlist address encoding and parsing', () => {
    const path = musicPathFor({ kind: 'playlist', id: QQ_ID, source: 'qq' })
    const url = new URL(path, 'http://localhost')
    expect(parseMusicAddress(url.pathname, url.search)).toEqual({ kind: 'playlist', id: QQ_ID, source: 'qq' })
    const neteasePath = musicPathFor({ kind: 'playlist', id: '12345' })
    const nUrl = new URL(neteasePath, 'http://localhost')
    expect(parseMusicAddress(nUrl.pathname, nUrl.search)).toEqual({ kind: 'playlist', id: '12345' })
  })

  it('PlaylistPage loads numeric QQ dissid from QQ instead of guessing Netease by digits', async () => {
    const playlist = vi.spyOn(musicApi, 'playlist').mockResolvedValue(detail(QQ_ID, 'qq'))
    rendered = renderElement(createElement(PlaylistPage, { id: QQ_ID, source: 'qq' }))
    await flush()
    expect(playlist).toHaveBeenCalledWith(QQ_ID, 'qq', 1, 100, expect.any(AbortSignal))
  })
})
