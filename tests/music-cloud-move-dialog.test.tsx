// @vitest-environment jsdom
import { act, createElement } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { MusicTrack } from '../src/shared/music/model'
import { initI18n } from '../src/client/lib/i18n'
import { installTestGlobals, renderElement, type RenderedElement } from '../src/client/lib/test-render'
import { CloudTrackMoveDialog } from '../src/client/features/music/components/CloudTrackMoveDialog'

const track: MusicTrack = {
  id: 'track', provider: 'webdav', providerId: 'target:Album/song.mp3', kind: 'song', title: 'Song',
  artists: [], album: '', albumId: '', coverUrl: '', coverKey: '', durationMs: 1_000,
  format: 'mp3', bitrate: null, size: null, sha256: '', r2Key: null, source: 'webdav',
  sourceQuality: '', createdAt: 0, updatedAt: 0,
}

let rendered: RenderedElement | null = null

beforeEach(async () => {
  installTestGlobals()
  await initI18n()
})

afterEach(() => {
  rendered?.unmount()
  rendered = null
  document.querySelectorAll('[role="dialog"]').forEach((node) => node.remove())
})

function setDestination(value: string): void {
  const input = document.querySelector<HTMLInputElement>('[role="dialog"] input')!
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(input, value)
  input.dispatchEvent(new Event('input', { bubbles: true }))
}

describe('CloudTrackMoveDialog', () => {
  it('moves to a new path and closes after the page action succeeds', async () => {
    const onMove = vi.fn(async () => undefined)
    const onClose = vi.fn()
    rendered = renderElement(createElement(CloudTrackMoveDialog, {
      track, open: true, currentPath: 'Album/song.mp3', onClose, onMove,
    }))
    expect(document.querySelector('[role="dialog"]')?.textContent).toContain('Album/song.mp3')

    act(() => setDestination('Favorites/song.mp3'))
    await act(async () => { document.querySelector<HTMLFormElement>('[role="dialog"] form')!.requestSubmit() })
    expect(onMove).toHaveBeenCalledWith('Favorites/song.mp3')
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('keeps the dialog open and explains an unchanged path', async () => {
    const onMove = vi.fn(async () => undefined)
    rendered = renderElement(createElement(CloudTrackMoveDialog, {
      track, open: true, currentPath: 'Album/song.mp3', onClose: vi.fn(), onMove,
    }))
    await act(async () => { document.querySelector<HTMLFormElement>('[role="dialog"] form')!.requestSubmit() })
    expect(onMove).not.toHaveBeenCalled()
    expect(document.querySelector('[role="alert"]')?.textContent).toContain('same as the current path')
  })
})
