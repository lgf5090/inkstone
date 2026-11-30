// @vitest-environment jsdom
import { act, createElement } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { MusicTrack } from '../src/shared/music/model'
import type { MusicHistoryItem } from '../src/client/features/music/store/library'
import { initI18n } from '../src/client/lib/i18n'
import { renderElement, type RenderedElement } from '../src/client/lib/test-render'
import { musicApi } from '../src/client/features/music/api'
import { HistoryReportPanel } from '../src/client/features/music/components/HistoryReportPanel'
import { musicText } from '../src/client/features/music/components/labels'

function track(id: string): MusicTrack {
  return {
    id, provider: 'netease', providerId: id, kind: 'song', title: `Track ${id}`,
    artists: [{ id: 'artist', name: 'Artist' }], album: '', albumId: '', coverUrl: '', coverKey: '',
    durationMs: 60_000, format: 'mp3', bitrate: null, size: null, sha256: '', r2Key: null,
    source: 'netease', sourceQuality: '', createdAt: 0, updatedAt: 0,
  }
}

function play(id: string, song: MusicTrack, playedAt: number): MusicHistoryItem {
  return { id, trackId: song.id, track: song, playedAt, durationPlayed: 30_000, completed: false, contextType: 'player', contextId: '' }
}

let rendered: RenderedElement | null = null

beforeEach(async () => {
  await initI18n()
})

afterEach(() => {
  rendered?.unmount()
  rendered = null
  vi.restoreAllMocks()
})

describe('HistoryReportPanel', () => {
  it('loads every page only after opening and renders the selected period', async () => {
    const first = track('1')
    const second = track('2')
    const now = Date.now()
    const history = vi.spyOn(musicApi, 'history')
      .mockResolvedValueOnce({ items: [play('1', first, now)], total: 3, hasMore: true })
      .mockResolvedValueOnce({ items: [play('2', second, now), play('3', first, now)], total: 3, hasMore: false })
    rendered = renderElement(createElement(HistoryReportPanel))
    expect(history).not.toHaveBeenCalled()

    const open = [...rendered.container.querySelectorAll<HTMLButtonElement>('button')]
      .find((button) => button.textContent?.includes(musicText('music.history.report_show')))!
    await act(async () => { open.click() })
    await vi.waitFor(() => expect(rendered!.container.textContent).toContain('Track 1'))

    expect(history).toHaveBeenCalledTimes(2)
    expect(history).toHaveBeenNthCalledWith(1, 100, '', 1)
    expect(history).toHaveBeenNthCalledWith(2, 100, '', 2)
    expect(rendered.container.textContent).toContain(musicText('music.history.report_plays'))
    expect(rendered.container.textContent).toContain('3')
  })
})
