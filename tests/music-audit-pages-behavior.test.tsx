import { act, createElement } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { MusicDownload, MusicTrack } from '../src/shared/music/model'
import { initI18n } from '../src/client/lib/i18n'
import { installTestGlobals, renderElement, type RenderedElement } from '../src/client/lib/test-render'
import { musicApi } from '../src/client/features/music/api'
import { musicText } from '../src/client/features/music/components/labels'
import { DownloadsPage } from '../src/client/features/music/pages/DownloadsPage'

function track(): MusicTrack {
  return {
    id: 'track-1', provider: 'upload', providerId: 'track-1', kind: 'song', title: 'Song one',
    artists: [{ id: 'artist', name: 'Artist' }], album: '', albumId: '', coverUrl: '', coverKey: '',
    durationMs: 120_000, format: 'mp3', bitrate: null, size: 1_000, sha256: '', r2Key: null,
    source: 'upload', sourceQuality: '', createdAt: 0, updatedAt: 0,
  }
}

function download(status: MusicDownload['status'], progress: number, id: string): MusicDownload {
  return {
    id, trackId: 'track-1', quality: 'standard', format: 'mp3', status, progress,
    size: 1_000, r2Key: status === 'done' ? `music/mp3/u/${id}.mp3` : null, error: '',
    attempts: 1, createdAt: 1, updatedAt: 2, completedAt: status === 'done' ? 2 : null,
  }
}

let rendered: RenderedElement | null = null

beforeEach(async () => {
  installTestGlobals()
  await initI18n()
})

afterEach(() => {
  rendered?.unmount()
  rendered = null
  document.body.innerHTML = ''
  vi.restoreAllMocks()
})

describe('music secondary pages behaviour (P1-30)', () => {
  it('keeps only active downloads showing a progress bar and offers clearing finished records', async () => {
    const trackSnapshot = track()
    vi.spyOn(musicApi, 'downloads').mockResolvedValue({
      items: [
        { ...download('done', 100, 'done-1'), track: trackSnapshot },
        { ...download('running', 40, 'run-1'), track: trackSnapshot },
      ],
      total: 2,
      hasMore: false,
      quota: { usedBytes: 1_024, quotaBytes: 2_048 },
    })
    await act(async () => {
      rendered = renderElement(createElement(DownloadsPage))
      await Promise.resolve()
    })
    await vi.waitFor(() => expect(rendered!.container.textContent).toContain(musicText('music.page.downloads')))
    const container = rendered!.container
    const quotaHeading = [...container.querySelectorAll('h2')]
      .find((heading) => heading.textContent === musicText('music.downloads.quota'))
    expect(quotaHeading).toBeTruthy()
    expect(container.querySelector('h3')).toBeNull()
    const rowBars = [...container.querySelectorAll('progress')]
      .filter((bar) => bar.getAttribute('aria-label') !== musicText('music.downloads.quota_aria', {
        percent: Math.min(100, Math.round((1_024 / 2_048) * 100)),
      }))
    expect(rowBars).toHaveLength(1)
    expect(rowBars[0]?.getAttribute('aria-label')).toBe(musicText('music.downloads.progress_label', {
      title: trackSnapshot.title,
    }))
    const clear = [...container.querySelectorAll('button')]
      .find((button) => button.textContent?.trim() === musicText('music.downloads.clear_completed'))
    expect(clear).toBeTruthy()
  })
})
