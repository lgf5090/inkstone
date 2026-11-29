// @vitest-environment jsdom
import { act, createElement } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { MusicTrack } from '../src/shared/music/model'
import { initI18n } from '../src/client/lib/i18n'
import { installTestGlobals, renderElement, type RenderedElement } from '../src/client/lib/test-render'
import { SimilarTracks } from '../src/client/features/music/components/SimilarTracks'
import { musicText } from '../src/client/features/music/components/labels'
import { useMusicPlayer } from '../src/client/features/music/store/player'

function track(id: string, title: string, patch: Partial<MusicTrack> = {}): MusicTrack {
  return {
    id, provider: 'netease', providerId: id, kind: 'song', title,
    artists: [{ id: 'artist', name: 'Artist' }], album: 'Album', albumId: 'album',
    coverUrl: '', coverKey: '', durationMs: 120_000, format: 'mp3', bitrate: null,
    size: null, sha256: '', r2Key: null, source: 'netease', sourceQuality: '',
    createdAt: 0, updatedAt: 0,
    ...patch,
  }
}

const seed = track('seed', 'Seed')
const recommendation = track('recommended', 'Recommended')

let rendered: RenderedElement | null = null

beforeEach(async () => {
  installTestGlobals()
  localStorage.clear()
  await initI18n()
})

afterEach(() => {
  rendered?.unmount()
  rendered = null
  document.body.innerHTML = ''
  vi.restoreAllMocks()
})

describe('SimilarTracks', () => {
  it('renders nothing when local metadata has no match', () => {
    rendered = renderElement(createElement(SimilarTracks, {
      seed,
      candidates: [track('unrelated', 'Unrelated', { artists: [], album: '', albumId: '' })],
      title: 'Similar tracks',
      description: 'Local metadata only',
    }))

    expect(rendered.container.innerHTML).toBe('')
  })

  it('shows the local reason and plays the recommendation with its queue', async () => {
    const playTrack = vi.spyOn(useMusicPlayer.getState(), 'playTrack').mockResolvedValue(true)
    rendered = renderElement(createElement(SimilarTracks, {
      seed,
      candidates: [recommendation],
      title: musicText('music.similar.tracks.title'),
      description: musicText('music.similar.tracks.description'),
      limit: 6,
    }))

    expect(rendered.container.textContent).toContain(musicText('music.similar.tracks.description'))
    expect(rendered.container.textContent).toContain(musicText('music.similar.reason.artist'))
    const button = rendered.container.querySelector<HTMLButtonElement>('button')!
    expect(button.getAttribute('aria-label')).toBe(musicText('music.similar.play_track', { title: recommendation.title }))

    await act(async () => { button.click() })
    expect(playTrack).toHaveBeenCalledWith(recommendation, { queue: [recommendation] })
  })
})
