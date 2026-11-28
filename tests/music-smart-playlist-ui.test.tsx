// @vitest-environment jsdom
import { act, createElement } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { MusicSmartPlaylist, MusicTrack } from '../src/shared/music/model'
import { initI18n } from '../src/client/lib/i18n'
import { renderElement, type RenderedElement } from '../src/client/lib/test-render'
import { musicApi } from '../src/client/features/music/api'
import { SmartPlaylistPanel } from '../src/client/features/music/components/SmartPlaylistPanel'
import { musicText } from '../src/client/features/music/components/labels'

function track(id: string, title: string): MusicTrack {
  return {
    id, provider: 'upload', providerId: id, kind: 'song', title, artists: [{ id: 'artist', name: 'Artist' }],
    album: '', albumId: '', coverUrl: '', coverKey: '', durationMs: 60_000, format: 'mp3', bitrate: null,
    size: 100, sha256: '', r2Key: null, source: 'upload', sourceQuality: '', createdAt: 0, updatedAt: 0,
  }
}

let rendered: RenderedElement | null = null

beforeEach(async () => { await initI18n() })
afterEach(() => {
  rendered?.unmount()
  rendered = null
  vi.restoreAllMocks()
})

describe('SmartPlaylistPanel', () => {
  it('loads rules and local tracks only when a playlist is opened', async () => {
    const playlist: MusicSmartPlaylist = {
      id: 'smart-1', name: 'Rain', rules: { query: 'rain', source: 'upload', favoritesOnly: false, sort: 'title' }, createdAt: 1, updatedAt: 1,
    }
    const list = vi.spyOn(musicApi, 'smartPlaylists').mockResolvedValue({ items: [playlist] })
    const tracks = vi.spyOn(musicApi, 'tracks').mockImplementation(async (provider) => ({
      items: provider === 'upload' ? [track('a', 'Rain'), track('b', 'Sun')] : [], total: provider === 'upload' ? 2 : 0, hasMore: false,
    }))
    await act(async () => {
      rendered = renderElement(createElement(SmartPlaylistPanel))
      await new Promise((resolve) => setTimeout(resolve, 0))
    })
    expect(rendered!.container.textContent).toContain('Rain')
    expect(tracks).not.toHaveBeenCalled()
    const open = [...rendered!.container.querySelectorAll<HTMLButtonElement>('button')]
      .find((button) => button.textContent?.trim() === 'Rain')!
    await act(async () => { open.click() })
    await vi.waitFor(() => expect(rendered!.container.textContent).toContain('Rain'))
    expect(rendered!.container.textContent).not.toContain('Sun')
    expect(list).toHaveBeenCalledOnce()
    expect(tracks).toHaveBeenCalledTimes(4)
  })
})
