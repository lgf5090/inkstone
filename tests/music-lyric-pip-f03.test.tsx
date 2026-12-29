import { act, createElement } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { parseLyrics } from '../src/shared/music/lyrics'
import type { MusicTrack } from '../src/shared/music/model'
import { initI18n } from '../src/client/lib/i18n'
import { renderElement, type RenderedElement } from '../src/client/lib/test-render'
import { LyricLineActions } from '../src/client/features/music/components/LyricLineActions'
import { musicText } from '../src/client/features/music/components/labels'
import {
  DEFAULT_LYRIC_PIP_VIEW,
  openMusicPip,
  readLyricPipView,
  sanitizeLyricPipView,
} from '../src/client/features/music/player/pip'
import { useMusicPlayer } from '../src/client/features/music/store/player'

const posterMocks = vi.hoisted(() => ({
  renderLyricLinePoster: vi.fn(async () => new Blob(['poster'], { type: 'image/png' })),
  downloadLyricPoster: vi.fn(),
}))
const copyMocks = vi.hoisted(() => ({
  copyText: vi.fn(async () => true),
}))

vi.mock('../src/client/features/music/lyrics/poster', async (importOriginal) => ({
  ...await importOriginal<typeof import('../src/client/features/music/lyrics/poster')>(),
  renderLyricLinePoster: posterMocks.renderLyricLinePoster,
  downloadLyricPoster: posterMocks.downloadLyricPoster,
}))
vi.mock('../src/client/lib/clipboard', () => ({ copyText: copyMocks.copyText }))

function trackFixture(): MusicTrack {
  return {
    id: 'song-1', provider: 'netease', providerId: '1', kind: 'song', title: 'Song one',
    artists: [{ id: 'a', name: 'Artist one' }], album: '', albumId: '', coverUrl: '', coverKey: '',
    durationMs: 180_000, format: 'mp3', bitrate: 320_000, size: 1_000, sha256: '', r2Key: null,
    source: 'netease', sourceQuality: 'exhigh', createdAt: 0, updatedAt: 1,
  }
}

function installPipWindow(options: { width?: number; height?: number } = {}): {
  fakeDoc: Document
  listeners: Map<string, () => void>
  requestWindow: ReturnType<typeof vi.fn>
  clearInterval: ReturnType<typeof vi.fn>
  fakeWindow: Window
} {
  const listeners = new Map<string, () => void>()
  const fakeDoc = document.implementation.createHTMLDocument('pip')
  const clearInterval = vi.fn()
  const fakeWindow = {
    document: fakeDoc,
    setInterval: vi.fn(() => 77),
    clearInterval,
    addEventListener: (name: string, fn: () => void) => { listeners.set(name, fn) },
  } as unknown as Window
  const requestWindow = vi.fn(async () => fakeWindow)
  ;(window as unknown as Record<string, unknown>).documentPictureInPicture = { requestWindow }
  if (options.width || options.height) {
    requestWindow.mockResolvedValue(fakeWindow)
  }
  return { fakeDoc, listeners, requestWindow, clearInterval, fakeWindow }
}

function buttonIn(doc: Document, text: string): HTMLButtonElement {
  const found = [...doc.querySelectorAll<HTMLButtonElement>('button')].find((button) => button.textContent?.trim() === text)
  if (!found) throw new Error(`button not found: ${text}`)
  return found
}

function buttonByLabel(doc: Document, label: string): HTMLButtonElement {
  const found = doc.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)
  if (!found) throw new Error(`button label not found: ${label}`)
  return found
}

let rendered: RenderedElement | null = null

beforeEach(async () => {
  await initI18n()
  localStorage.clear()
  posterMocks.renderLyricLinePoster.mockClear()
  posterMocks.downloadLyricPoster.mockClear()
  copyMocks.copyText.mockClear()
})

afterEach(() => {
  rendered?.unmount()
  rendered = null
  document.body.innerHTML = ''
  delete (window as unknown as Record<string, unknown>).documentPictureInPicture
  useMusicPlayer.setState({
    queue: { tracks: [], index: 0, mode: 'order', original: null },
    status: 'idle',
    durationMs: 0,
  })
  vi.restoreAllMocks()
})

describe('floating lyric PiP modes and view controls (F-03)', () => {
  it('sanitizes and reads persisted lyric PiP view settings', () => {
    expect(sanitizeLyricPipView(null)).toEqual(DEFAULT_LYRIC_PIP_VIEW)
    expect(sanitizeLyricPipView({ lineMode: 'single', fontSize: 999, opacity: 0, locked: true })).toEqual({
      lineMode: 'single',
      fontSize: 44,
      opacity: 0.3,
      locked: true,
    })
    expect(readLyricPipView()).toEqual(DEFAULT_LYRIC_PIP_VIEW)
  })

  it('opens the lyrics mode with single/double line, font size, opacity and locked view controls', async () => {
    const { fakeDoc, listeners, clearInterval } = installPipWindow()
    const opened = await openMusicPip({
      mode: 'lyrics',
      getLyricContent: () => ({
        title: 'Song one',
        primary: 'Line one',
        secondary: 'Translation one',
        next: 'Line two',
      }),
    })
    expect(opened).toBe(true)
    expect(fakeDoc.body.textContent).toContain('Line one')
    expect(fakeDoc.body.textContent).toContain('Line two')
    expect(fakeDoc.body.textContent).toContain('Translation one')

    const lineButton = buttonByLabel(fakeDoc, musicText('music.lyrics.pip_line_mode'))
    expect(lineButton.textContent).toBe(musicText('music.lyrics.pip_lines_double'))
    act(() => { lineButton.click() })
    expect(readLyricPipView().lineMode).toBe('single')
    expect(lineButton.textContent).toBe(musicText('music.lyrics.pip_lines_single'))
    const nextLine = [...fakeDoc.querySelectorAll('div')].find((node) => node.textContent === 'Line two')
    expect(nextLine?.style.display).toBe('none')

    const fontUp = buttonByLabel(fakeDoc, musicText('music.lyrics.pip_font_up'))
    act(() => { fontUp.click() })
    expect(readLyricPipView().fontSize).toBe(DEFAULT_LYRIC_PIP_VIEW.fontSize + 2)
    const primary = [...fakeDoc.querySelectorAll('div')].find((node) => node.textContent === 'Line one')
    expect(primary?.style.fontSize).toBe(`${DEFAULT_LYRIC_PIP_VIEW.fontSize + 2}px`)

    const opacity = fakeDoc.querySelector<HTMLInputElement>('input[type="range"]')!
    opacity.value = '50'
    act(() => { opacity.dispatchEvent(new Event('input')) })
    expect(readLyricPipView().opacity).toBe(0.5)
    expect(primary?.parentElement?.style.opacity).toBe('0.5')

    const lock = buttonIn(fakeDoc, musicText('music.lyrics.pip_lock'))
    act(() => { lock.click() })
    expect(readLyricPipView().locked).toBe(true)
    expect(lock.textContent).toBe(musicText('music.lyrics.pip_unlock'))
    expect(primary?.parentElement?.style.pointerEvents).toBe('none')
    expect(fakeDoc.querySelector<HTMLDivElement>('div[style*="flex-wrap"]')?.style.display).toBe('none')
    act(() => { lock.click() })
    expect(readLyricPipView().locked).toBe(false)
    expect(fakeDoc.querySelector<HTMLDivElement>('div[style*="flex-wrap"]')?.style.display).toBe('flex')

    listeners.get('pagehide')?.()
    expect(clearInterval).toHaveBeenCalledWith(77)
  })

  it('keeps the controls mode transport window and cleans up its subscription', async () => {
    const { fakeDoc, listeners, requestWindow } = installPipWindow({ width: 360, height: 132 })
    const track = trackFixture()
    useMusicPlayer.setState({
      queue: { tracks: [track], index: 0, mode: 'order', original: null },
      status: 'playing',
      durationMs: 180_000,
    })
    expect(await openMusicPip('controls')).toBe(true)
    expect(requestWindow).toHaveBeenCalledWith({ width: 360, height: 132 })
    expect(fakeDoc.body.textContent).toContain('Song one')
    expect(fakeDoc.body.textContent).toContain('Artist one')
    expect(fakeDoc.body.querySelectorAll('button')).toHaveLength(3)
    listeners.get('pagehide')?.()
  })

  it('offers per-line copy and single-line lyric poster actions', async () => {
    const parsed = parseLyrics('[00:01.00]Hello lyric line\n[00:03.00]Second line')
    if (!parsed.ok) throw new Error(parsed.error)
    const line = parsed.data.lines[0]!
    line.translation = '译文'
    const track = trackFixture()
    rendered = renderElement(createElement(LyricLineActions, { track, line }))
    const copyButton = rendered.container.querySelector<HTMLButtonElement>(
      `button[aria-label="${musicText('music.lyrics.copy_line')}"]`,
    )
    const posterButton = rendered.container.querySelector<HTMLButtonElement>(
      `button[aria-label="${musicText('music.lyrics.line_poster')}"]`,
    )
    expect(copyButton).not.toBeNull()
    expect(posterButton).not.toBeNull()
    await act(async () => { copyButton!.click() })
    expect(copyMocks.copyText).toHaveBeenCalledWith('Hello lyric line')

    await act(async () => { posterButton!.click() })
    await vi.waitFor(() => expect(posterMocks.renderLyricLinePoster).toHaveBeenCalledOnce())
    expect(posterMocks.renderLyricLinePoster).toHaveBeenCalledWith(expect.objectContaining({
      track,
      showTranslation: true,
      line: expect.objectContaining({ fullText: 'Hello lyric line', translation: '译文' }),
    }))
    expect(posterMocks.downloadLyricPoster).toHaveBeenCalledWith(expect.any(Blob), track, 'lyric-line')
  })
})
