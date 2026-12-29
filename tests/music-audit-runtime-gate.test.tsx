// @vitest-environment jsdom
import { act, createElement } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { initI18n } from '../src/client/lib/i18n'
import { renderElement, type RenderedElement } from '../src/client/lib/test-render'
import { navigateToPath } from '../src/client/lib/app-history'

vi.mock('../src/client/features/music/components/FloatingMusicPlayer', () => ({
  FloatingMusicPlayer: () => createElement('div', { 'data-floating-player': '' }),
}))

import { MusicRuntimeGate, activateMusicRuntime } from '../src/client/features/music/MusicRuntimeGate'

const STORAGE_KEY = 'inkstone.music.player'

let view: RenderedElement | null = null

beforeEach(async () => {
  localStorage.clear()
  await initI18n()
  act(() => { navigateToPath('/') })
})

afterEach(() => {
  view?.unmount()
  view = null
  vi.restoreAllMocks()
})

describe('MusicRuntimeGate', () => {
  it('stays unmounted on notes with no queue and loads after persisted queue or explicit activation', async () => {
    view = renderElement(createElement(MusicRuntimeGate))
    expect(view.container.querySelectorAll('[data-floating-player]')).toHaveLength(0)

    localStorage.setItem(STORAGE_KEY, JSON.stringify({ version: 1, queue: { tracks: [{ id: 't1' }] }, positionMs: 0 }))
    view.unmount()
    view = renderElement(createElement(MusicRuntimeGate))
    await vi.waitFor(() => expect(view!.container.querySelectorAll('[data-floating-player]')).toHaveLength(1))

    localStorage.clear()
    view.unmount()
    view = renderElement(createElement(MusicRuntimeGate))
    expect(view.container.querySelectorAll('[data-floating-player]')).toHaveLength(0)
    await act(async () => { activateMusicRuntime(); await Promise.resolve() })
    await vi.waitFor(() => expect(view!.container.querySelectorAll('[data-floating-player]')).toHaveLength(1))
  })

  it('loads inside the music app regardless of the persisted snapshot', async () => {
    act(() => { navigateToPath('/music') })
    view = renderElement(createElement(MusicRuntimeGate))
    await vi.waitFor(() => expect(view!.container.querySelectorAll('[data-floating-player]')).toHaveLength(1))
  })
})
