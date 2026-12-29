// @vitest-environment jsdom
import { act } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { installTestGlobals, renderElement, type RenderedElement } from '../src/client/lib/test-render'
import { LyricPanel } from '../src/client/features/music/components/LyricPanel'
import { CloudUploadPanel } from '../src/client/features/music/components/CloudUploadPanel'
import { musicApi } from '../src/client/features/music/api'
import { useMusicPlayer } from '../src/client/features/music/store/player'
import { useMusicCloudUploads } from '../src/client/features/music/store/cloud-uploads'
import type { MusicTrack } from '../src/shared/music/model'

let rendered: RenderedElement | null = null
const track = {
  id: 't1', provider: 'upload', providerId: 't1', kind: 'song', title: 'Song', artists: [],
  album: '', albumId: '', coverUrl: '', coverKey: '', durationMs: 20000, format: 'mp3',
  bitrate: null, size: null, sha256: '', r2Key: null, source: 'upload', sourceQuality: '',
  createdAt: 1, updatedAt: 1,
} as MusicTrack

beforeEach(() => {
  installTestGlobals()
  localStorage.clear()
  useMusicPlayer.setState({ positionMs: 0, status: 'paused' })
})

afterEach(() => {
  act(() => rendered?.unmount())
  rendered = null
  useMusicCloudUploads.setState({ tasks: [] })
  vi.restoreAllMocks()
})

describe('player UI and lyric keyboard navigation (P1-27/28/29)', () => {
  it('uses roving tabindex for lyric lines and moves focus with arrow keys', async () => {
    vi.spyOn(musicApi, 'lyrics').mockResolvedValue({
      lrc: '[00:00.00]one\n[00:05.00]two\n[00:10.00]three',
      tlyric: '', yrc: '', source: 'embedded', fetchedAt: 1,
    })
    useMusicPlayer.setState({ positionMs: 6000, status: 'paused' })
    rendered = renderElement(<LyricPanel track={track} variant="embedded" />)
    await act(async () => {
      await Promise.resolve()
      await Promise.resolve()
      await new Promise((resolve) => window.setTimeout(resolve, 0))
    })
    const lines = Array.from(rendered.container.querySelectorAll<HTMLButtonElement>('button[data-lyric-line]'))
    expect(lines.length).toBe(3)
    expect(lines.map((line) => line.tabIndex)).toEqual([-1, 0, -1])
    act(() => {
      lines[1]!.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true }))
    })
    expect(document.activeElement).toBe(lines[2])
  })

  it('minimizes the upload panel without clearing tasks and keeps a reopen control', () => {
    useMusicCloudUploads.setState({
      tasks: [{
        id: 'task-1', name: 'a.mp3', size: 100, loaded: 50, speedBps: 10, etaSeconds: 5,
        target: { kind: 'r2' }, targetLabel: 'R2', status: 'uploading', error: null,
        errorCode: null, uploadId: 'u1', conflictStrategy: 'rename',
      }],
    })
    rendered = renderElement(<CloudUploadPanel bottomOffset={164} />)
    const close = rendered.container.querySelector<HTMLButtonElement>('button[aria-label="关闭"]')
      ?? Array.from(rendered.container.querySelectorAll('button')).find((button) => button.textContent?.includes('取消') === false && button.querySelector('svg') !== null)
    expect(rendered.container.querySelector('section')).not.toBeNull()
    const section = rendered.container.querySelector('section')!
    expect(section.style.bottom).toContain('164px')
    const buttons = Array.from(section.querySelectorAll<HTMLButtonElement>('header button'))
    const minimize = buttons[buttons.length - 1]!
    act(() => minimize.click())
    expect(rendered.container.querySelector('section')).toBeNull()
    expect(useMusicCloudUploads.getState().tasks).toHaveLength(1)
    expect(close).toBeDefined()
    const reopen = rendered.container.querySelector<HTMLButtonElement>('button')
    expect(reopen).not.toBeNull()
    expect(reopen!.style.bottom).toContain('164px')
    act(() => reopen!.click())
    expect(rendered.container.querySelector('section')).not.toBeNull()
  })
})