// @vitest-environment jsdom
import { act, createElement } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { initI18n, t } from '../src/client/lib/i18n'
import { installTestGlobals, renderElement, type RenderedElement } from '../src/client/lib/test-render'
import { musicApi } from '../src/client/features/music/api'
import { LyricMatchDialog } from '../src/client/features/music/components/LyricMatchDialog'

let rendered: RenderedElement | null = null

async function flush(): Promise<void> {
  await act(async () => {
    await new Promise((resolve) => window.setTimeout(resolve, 0))
    await Promise.resolve()
  })
}

beforeEach(async () => {
  installTestGlobals()
  await initI18n()
  vi.spyOn(musicApi, 'lyricCandidates').mockResolvedValue({ items: [] })
})

afterEach(() => {
  act(() => rendered?.unmount())
  rendered = null
  vi.restoreAllMocks()
  document.body.innerHTML = ''
})

describe('LyricMatchDialog restore embedded lyric', () => {
  it('restores the embedded backup from the dialog footer and notifies change and close', async () => {
    const restore = vi.spyOn(musicApi, 'restoreEmbeddedLyric').mockResolvedValue({
      lrc: '[00:01.00]月光色',
      tlyric: '',
      yrc: '',
      source: 'embedded',
      fetchedAt: 10,
    })
    const onChanged = vi.fn()
    const onClose = vi.fn()
    rendered = renderElement(createElement(LyricMatchDialog, {
      trackId: 'track-1',
      open: true,
      onClose,
      onChanged,
    }))
    await flush()

    const button = [...document.body.querySelectorAll<HTMLButtonElement>('button')]
      .find((el) => (el.textContent ?? '').trim() === t('music.lyrics.match.restore_embedded'))
    expect(button).toBeDefined()
    act(() => button!.click())
    await flush()

    expect(restore).toHaveBeenCalledWith('track-1')
    expect(onChanged).toHaveBeenCalledTimes(1)
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('surfaces backend failure inside the dialog without closing it', async () => {
    vi.spyOn(musicApi, 'restoreEmbeddedLyric').mockRejectedValue(new Error('No embedded backup'))
    const onClose = vi.fn()
    rendered = renderElement(createElement(LyricMatchDialog, {
      trackId: 'track-2',
      open: true,
      onClose,
      onChanged: vi.fn(),
    }))
    await flush()

    const button = [...document.body.querySelectorAll<HTMLButtonElement>('button')]
      .find((el) => (el.textContent ?? '').trim() === t('music.lyrics.match.restore_embedded'))!
    act(() => button.click())
    await flush()

    expect(onClose).not.toHaveBeenCalled()
    expect(document.body.querySelector('[role="alert"]')?.textContent).toContain('No embedded backup')
  })
})
