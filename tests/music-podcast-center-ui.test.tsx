import { act, createElement } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { MusicTrack } from '../src/shared/music/model'
import type { MusicPodcastLaterItem, MusicPodcastProgressItem } from '../src/shared/music/api'
import { initI18n } from '../src/client/lib/i18n'
import { installTestGlobals, renderElement, type RenderedElement } from '../src/client/lib/test-render'
import { musicApi } from '../src/client/features/music/api'
import { musicText } from '../src/client/features/music/components/labels'
import { musicPathFor, parseMusicAddress } from '../src/client/features/music/music-address'
import { PodcastPage } from '../src/client/features/music/pages/PodcastPage'
import { emptyQueue } from '../src/client/features/music/player/queue'
import { useMusicPlayer } from '../src/client/features/music/store/player'

function episode(programId: string, title: string): MusicTrack {
  return {
    id: `song-${programId}`,
    provider: 'netease',
    providerId: `song-${programId}`,
    kind: 'podcast',
    title,
    artists: [{ id: 'show-1', name: 'Show Host' }],
    album: 'Show',
    albumId: 'show-1',
    coverUrl: '',
    coverKey: '',
    durationMs: 60_000,
    format: '',
    bitrate: null,
    size: null,
    sha256: '',
    r2Key: null,
    source: 'netease',
    sourceQuality: '',
    programId,
    description: '',
    createdAt: 1,
    updatedAt: 1,
  }
}

async function flush(): Promise<void> {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0))
    await Promise.resolve()
  })
}

function buttonByText(scope: HTMLElement, text: string): HTMLButtonElement | undefined {
  return [...scope.querySelectorAll<HTMLButtonElement>('button')]
    .find((button) => (button.textContent ?? '').trim() === text)
}

let rendered: RenderedElement | null = null

beforeEach(async () => {
  installTestGlobals()
  localStorage.clear()
  await initI18n()
  useMusicPlayer.setState({ queue: emptyQueue('order'), status: 'idle', positionMs: 0, durationMs: 0 })
})

afterEach(() => {
  rendered?.unmount()
  rendered = null
  document.body.innerHTML = ''
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('podcast center lists and independent stats page (F-16)', () => {
  it('shows unfinished and later-listen tabs from the podcast page', async () => {
    vi.spyOn(musicApi, 'radioCategories').mockResolvedValue({ items: [{ id: 'cat', name: 'Category' }] })
    vi.spyOn(musicApi, 'radioRecommend').mockResolvedValue({ items: [] })
    vi.spyOn(musicApi, 'podcastUnfinished').mockResolvedValue({
      items: [{
        programId: 'ep-1',
        positionMs: 20_000,
        durationMs: 60_000,
        listened: false,
        updatedAt: 2,
        track: episode('ep-1', 'Unfinished Episode'),
      } satisfies MusicPodcastProgressItem],
    })
    vi.spyOn(musicApi, 'podcastLater').mockResolvedValue({
      items: [{ programId: 'ep-2', addedAt: 3, track: episode('ep-2', 'Later Episode') } satisfies MusicPodcastLaterItem],
    })

    rendered = renderElement(createElement(PodcastPage, { page: { kind: 'podcast' } }))
    await flush()

    act(() => buttonByText(rendered!.container, musicText('music.podcast.tab.unfinished'))!.click())
    await flush()
    expect(rendered.container.textContent).toContain('Unfinished Episode')
    expect(rendered.container.textContent).toContain(musicText('music.podcast.tab.unfinished'))

    act(() => buttonByText(rendered!.container, musicText('music.podcast.tab.later'))!.click())
    await flush()
    expect(rendered.container.textContent).toContain('Later Episode')
  })

  it('lets a podcast detail episode row be saved to later listen', async () => {
    const detailEpisode = episode('show-1', 'Detail Episode')
    vi.spyOn(musicApi, 'radio').mockResolvedValue({
      radio: { id: 'show-1', name: 'Show', coverUrl: '', description: '', programCount: 1, subscriberCount: 0 },
      programs: [detailEpisode],
      total: 1,
      hasMore: false,
    })
    vi.spyOn(musicApi, 'subscriptions').mockResolvedValue({ items: [] })
    vi.spyOn(musicApi, 'podcastWatch').mockResolvedValue({ items: [] })
    vi.spyOn(musicApi, 'podcastLater').mockResolvedValue({ items: [] })
    const addLater = vi.spyOn(musicApi, 'addPodcastLater').mockResolvedValue({
      item: { programId: 'show-1', addedAt: 1, track: detailEpisode },
    })

    rendered = renderElement(createElement(PodcastPage, { page: { kind: 'podcastDetail', id: 'show-1' } }))
    await flush()

    const more = rendered.container.querySelector<HTMLButtonElement>(
      `button[aria-label="${musicText('music.song.more')}"]`,
    )
    expect(more).not.toBeNull()
    await act(async () => {
      more!.click()
      await flush()
    })
    const addItem = [...document.body.querySelectorAll<HTMLElement>('[role="menuitem"]')]
      .find((item) => (item.textContent ?? '').trim() === musicText('music.podcast.later.add'))
    expect(addItem).toBeTruthy()
    await act(async () => {
      addItem!.click()
      await flush()
    })
    expect(addLater).toHaveBeenCalledWith('show-1', expect.objectContaining({ id: detailEpisode.id }))
  })

  it('renders the independent podcast stats route with aggregates and recent episodes', async () => {
    expect(parseMusicAddress('/music/podcast/stats')).toEqual({ kind: 'podcastStats' })
    expect(musicPathFor({ kind: 'podcastStats' })).toBe('/music/podcast/stats')
    vi.spyOn(musicApi, 'podcastStats').mockResolvedValue({
      tracked: 3,
      finished: 1,
      inProgress: 2,
      totalListenedMs: 3_600_000,
      completionRate: 1 / 3,
      laterCount: 2,
      recent: [{
        programId: 'ep-1',
        positionMs: 20_000,
        durationMs: 60_000,
        listened: false,
        updatedAt: 2,
        track: episode('ep-1', 'Recent Episode'),
      }],
    })

    rendered = renderElement(createElement(PodcastPage, { page: { kind: 'podcastStats' } }))
    await flush()

    const text = rendered.container.textContent ?? ''
    expect(text).toContain(musicText('music.podcast.stats.title'))
    expect(text).toContain('33%')
    expect(text).toContain('Recent Episode')
    expect(text).toContain(musicText('music.podcast.stats.tracked'))
  })
})
