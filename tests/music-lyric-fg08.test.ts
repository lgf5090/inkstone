// @vitest-environment jsdom
import { act, createElement, type ReactElement } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { parseLyrics, type LyricLine } from '../src/shared/music/lyrics'
import { renderElement } from '../src/client/lib/test-render'
import {
  LyricLineContent,
  useLyricOffset,
  useTrackLyrics,
} from '../src/client/features/music/components/LyricPanel'
import { musicApi } from '../src/client/features/music/api'
import { useMusicSettings } from '../src/client/features/music/store/settings'
import { openLyricPip, supportsDocumentPip } from '../src/client/features/music/player/pip'
import type { MusicLyricResponse } from '../src/shared/music/api'
import type { MusicTrack } from '../src/shared/music/model'

function trackFixture(): MusicTrack {
  return {
    id: 'netease:fg08', provider: 'netease', providerId: 'fg08', kind: 'song', title: '晴天',
    artists: [{ id: 'a', name: '周杰伦' }], album: '叶惠美', albumId: 'al', coverUrl: '', coverKey: '',
    durationMs: 200_000, format: 'mp3', bitrate: 320_000, size: 1000, sha256: '', r2Key: null,
    source: 'netease', sourceQuality: 'exhigh', createdAt: 0, updatedAt: 1,
  } as MusicTrack
}

describe('FG-08 lyric romanization, script variant, server offset sync and lyric PiP', () => {
  beforeEach(() => {
    localStorage.clear()
    useMusicSettings.getState().setLyrics({ showRomanization: false, scriptVariant: 'original', showTranslation: true })
  })

  afterEach(() => {
    vi.restoreAllMocks()
    delete (window as unknown as Record<string, unknown>).documentPictureInPicture
  })

  it('aligns roma from the lyric response into MusicLyricDocument.romas', async () => {
    vi.spyOn(musicApi, 'lyrics').mockResolvedValue({
      lrc: '[00:01.00]爱你\n[00:03.00]晴天', yrc: '', tlyric: '',
      roma: '[00:01.00]ai ni\n[00:03.00]qing tian', source: 'netease', fetchedAt: 1,
    } satisfies MusicLyricResponse)

    function Probe(): ReactElement {
      const doc = useTrackLyrics(trackFixture())
      return createElement('div', { 'data-testid': 'romas' }, JSON.stringify(doc.romas))
    }
    const rendered = renderElement(createElement(Probe))
    try {
      await vi.waitFor(() => {
        expect(rendered.container.textContent).toContain('ai ni')
      })
      expect(JSON.parse(rendered.container.textContent || '[]')).toEqual(['ai ni', 'qing tian'])
    } finally {
      rendered.unmount()
    }
  })

  it('converts simplified text to traditional only when scriptVariant asks for it', () => {
    const parsed = parseLyrics('[00:01.00]爱你')
    if (!parsed.ok) throw new Error('parse failed')
    const line = parsed.data.lines[0]!
    const plain = renderElement(createElement(LyricLineContent, { line, timeMs: 0, wordByWord: false }))
    expect(plain.container.textContent).toBe('爱你')
    plain.unmount()

    const converted = renderElement(createElement(LyricLineContent, {
      line, timeMs: 0, wordByWord: false, variant: 'traditional', roma: 'ai ni yi bei zi', showRomanization: true,
    }))
    expect(converted.container.textContent).toContain('愛你')
    expect(converted.container.textContent).toContain('ai ni yi bei zi')
    converted.unmount()
  })

  it('uses server lyricOffsets when localStorage has no record and writes both on manual change', async () => {
    vi.spyOn(musicApi, 'saveSettings').mockResolvedValue({ settings: useMusicSettings.getState().server } as never)
    useMusicSettings.setState({
      serverLoaded: true,
      server: { ...useMusicSettings.getState().server, lyricOffsets: { 'netease:fg08': 1400 } },
    })
    let captured: [number, (next: number) => void] = [0, () => {}]
    function Probe(): ReactElement {
      captured = useLyricOffset(trackFixture())
      return createElement('output', null, String(captured[0]))
    }
    const rendered = renderElement(createElement(Probe))
    try {
      await vi.waitFor(() => expect(rendered.container.textContent).toBe('1400'))
      act(() => { captured[1](-600) })
      expect(rendered.container.textContent).toBe('-600')
      expect(useMusicSettings.getState().server.lyricOffsets?.['netease:fg08']).toBe(-600)
    } finally {
      rendered.unmount()
    }
  })

  it('opens a lyric Document PiP window with active content and cleans up on pagehide', async () => {
    expect(await openLyricPip(() => ({ title: 't', primary: 'p', secondary: 's', next: 'n' }))).toBe(false)
    const listeners = new Map<string, () => void>()
    const fakeDoc = document.implementation.createHTMLDocument('pip')
    const fakeWindow = {
      document: fakeDoc,
      setInterval: vi.fn(() => 77),
      clearInterval: vi.fn(),
      addEventListener: (name: string, fn: () => void) => { listeners.set(name, fn) },
    } as unknown as Window
    ;(window as unknown as Record<string, unknown>).documentPictureInPicture = {
      requestWindow: vi.fn(async () => fakeWindow),
    }
    expect(supportsDocumentPip()).toBe(true)
    expect(await openLyricPip(() => ({ title: 'Song', primary: 'Line 1', secondary: 'Translation', next: 'Line 2' }))).toBe(true)
    expect(fakeDoc.body.textContent).toContain('Line 1')
    expect(fakeDoc.body.textContent).toContain('Line 2')
    listeners.get('pagehide')?.()
    expect(fakeWindow.clearInterval).toHaveBeenCalledWith(77)
  })
})
