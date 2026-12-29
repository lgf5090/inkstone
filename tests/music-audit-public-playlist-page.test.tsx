// @vitest-environment jsdom
import { act, createElement } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { MusicPublicPlaylistPayload } from '../src/shared/music/api'
import { ApiError } from '../src/client/lib/api'
import { initI18n } from '../src/client/lib/i18n'
import { installTestGlobals, renderElement, type RenderedElement } from '../src/client/lib/test-render'
import { musicApi } from '../src/client/features/music/api'
import { musicText } from '../src/client/features/music/components/labels'
import { PublicPlaylistPage } from '../src/client/features/music/pages/PublicPlaylistPage'

async function flush(): Promise<void> {
  await act(async () => {
    await new Promise((resolve) => window.setTimeout(resolve, 0))
    await Promise.resolve()
  })
}

function publicPayload(trackCount = 50, coverUrl = 'https://provider.example/cover.jpg'): MusicPublicPlaylistPayload {
  return {
    playlist: {
      name: 'Shared playlist',
      description: 'A shared mix',
      coverUrl,
      trackCount,
      updatedAt: 1_700_000_000_000,
    },
    tracks: Array.from({ length: trackCount }, (_, index) => ({
      position: index + 1,
      title: `Track ${index + 1}`,
      artists: 'Artist',
      album: 'Album',
      durationMs: 180_000,
      format: 'mp3',
    })),
    truncated: false,
  }
}

let rendered: RenderedElement | null = null
const initialTitle = 'Inkstone test title'

beforeEach(async () => {
  installTestGlobals()
  await initI18n()
  document.title = initialTitle
})

afterEach(() => {
  rendered?.unmount()
  rendered = null
  document.title = initialTitle
  vi.restoreAllMocks()
})

describe('PublicPlaylistPage P0-03 fixes', () => {
  it('wraps a long track list in a fixed-viewport vertical scroll container', async () => {
    vi.spyOn(musicApi, 'publicPlaylist').mockResolvedValue(publicPayload(50))
    rendered = renderElement(createElement(PublicPlaylistPage, { slug: 'shared-long' }))
    await flush()

    const main = rendered.container.querySelector('main')!
    expect(main.className.split(/\s+/)).toContain('overflow-y-auto')
    expect(main.className.split(/\s+/)).toContain('overscroll-contain')
    expect(main.className).toContain('h-[var(--app-viewport-height,100dvh)]')
    expect(main.classList.contains('min-h-full')).toBe(false)
    expect(rendered.container.querySelectorAll('ol > li')).toHaveLength(50)
  })

  it('uses the public cover url without an authenticated proxy and falls back cleanly on error', async () => {
    const coverUrl = 'https://provider.example/broken-cover.jpg'
    vi.spyOn(musicApi, 'publicPlaylist').mockResolvedValue(publicPayload(3, coverUrl))
    rendered = renderElement(createElement(PublicPlaylistPage, { slug: 'shared-cover' }))
    await flush()

    const img = rendered.container.querySelector('img')
    expect(img).not.toBeNull()
    expect(img?.getAttribute('src')).toBe(coverUrl)
    expect(img?.getAttribute('referrerpolicy')).toBe('no-referrer')

    act(() => {
      img?.dispatchEvent(new Event('error', { bubbles: true }))
    })

    expect(rendered.container.querySelector('img')).toBeNull()
    const frame = rendered.container.querySelector('section span.overflow-hidden')
    expect(frame?.querySelector('svg')).not.toBeNull()
  })

  it('restores the previous document title on unmount', async () => {
    vi.spyOn(musicApi, 'publicPlaylist').mockResolvedValue(publicPayload(2))
    rendered = renderElement(createElement(PublicPlaylistPage, { slug: 'shared-title' }))
    await flush()

    expect(document.title).toContain('Shared playlist')
    expect(document.title).not.toBe(initialTitle)

    rendered.unmount()
    rendered = null
    expect(document.title).toBe(initialTitle)
  })

  it.each([
    ['other', new ApiError(400, 'bad_request', 'Raw upstream failure trace 400'), 'music.playlist.load_failed'],
    ['server', new ApiError(503, 'storage_unavailable', 'Raw upstream failure trace 503'), 'api.error.storage_unavailable'],
  ] as const)('prints non-404 %s error detail once inside details', async (_kind, failure, titleKey) => {
    vi.spyOn(musicApi, 'publicPlaylist').mockRejectedValue(failure)
    rendered = renderElement(createElement(PublicPlaylistPage, { slug: 'shared-error' }))
    await flush()

    const text = rendered.container.textContent ?? ''
    expect(text.split(failure.message).length - 1).toBe(1)
    const details = rendered.container.querySelector('details')
    expect(details).not.toBeNull()
    expect(details?.textContent).toContain(failure.message)
    expect(rendered.container.querySelector('h1')?.textContent).toBe(musicText(titleKey))
  })
})
