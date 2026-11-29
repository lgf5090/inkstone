// @vitest-environment jsdom
import { act, createElement } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { MusicTrack } from '../src/shared/music/model'
import { initI18n } from '../src/client/lib/i18n'
import { installTestGlobals, renderElement, type RenderedElement } from '../src/client/lib/test-render'
import { musicApi } from '../src/client/features/music/api'
import { HomePage } from '../src/client/features/music/pages/HomePage'
import { emptyQueue } from '../src/client/features/music/player/queue'
import { useMusicLibrary } from '../src/client/features/music/store/library'
import { useMusicPlayer } from '../src/client/features/music/store/player'

const savedTrack: MusicTrack = {
  id: 'saved-track', provider: 'upload', providerId: 'saved-track', kind: 'song', title: 'Resume me',
  artists: [{ id: 'artist', name: 'Artist' }], album: '', albumId: '', coverUrl: '', coverKey: '',
  durationMs: 120_000, format: 'mp3', bitrate: null, size: 100, sha256: '', r2Key: 'saved.mp3',
  source: 'upload', sourceQuality: '', createdAt: 0, updatedAt: 1,
}

let rendered: RenderedElement | null = null

beforeEach(async () => {
  installTestGlobals()
  localStorage.clear()
  await initI18n()
  useMusicLibrary.setState({ history: [], status: 'ready' })
  useMusicPlayer.setState({ queue: emptyQueue('order'), status: 'idle', positionMs: 0, durationMs: 0 })
  vi.spyOn(musicApi, 'home').mockResolvedValue({
    dailyTracks: [], fmEnabled: false, recommendedPlaylists: [], hotArtists: [], newAlbums: [], newTracks: [],
  })
}, 30_000)

afterEach(() => {
  rendered?.unmount()
  rendered = null
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('HomePage cross-device resume', () => {
  it('loads the saved track and starts it at the saved position', async () => {
    vi.spyOn(musicApi, 'playbackState').mockResolvedValue({
      state: { track: savedTrack, positionMs: 42_000, durationMs: 120_000, updatedAt: 2 },
    })
    const play = vi.spyOn(useMusicPlayer.getState(), 'playTrack').mockResolvedValue(true)

    await act(async () => {
      rendered = renderElement(createElement(HomePage))
      await Promise.resolve()
    })
    await vi.waitFor(() => expect(rendered!.container.textContent).toContain('Resume me'))
    expect(rendered!.container.textContent).toContain('0:42 / 2:00')

    const resume = [...rendered!.container.querySelectorAll<HTMLButtonElement>('button')]
      .find((button) => button.textContent?.includes('Resume me'))!
    await act(async () => { resume.click() })
    expect(play).toHaveBeenCalledWith(savedTrack, { autoplay: true, startAtMs: 42_000 })
  })
})
