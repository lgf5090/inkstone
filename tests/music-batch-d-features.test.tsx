import { act, createElement } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_MUSIC_SETTINGS, type CustomResolverProfile, type MusicTrack } from '../src/shared/music/model'
import { initI18n } from '../src/client/lib/i18n'
import { renderElement, type RenderedElement } from '../src/client/lib/test-render'
import { useSession } from '../src/client/store/session'
import { CustomResolverPanel, validateCustomProfiles } from '../src/client/features/music/components/CustomResolverPanel'
import { MusicToolboxDialog } from '../src/client/features/music/components/MusicToolboxDialog'
import { MusicGlobalOverlays } from '../src/client/features/music/components/MusicCommandPalette'
import { buildMusicHistoryReport } from '../src/client/features/music/history-report'
import { renderHistoryReportPoster } from '../src/client/features/music/history-poster'
import { musicText } from '../src/client/features/music/components/labels'
import { useMusicSettings } from '../src/client/features/music/store/settings'
import type { MusicHistoryItem } from '../src/client/features/music/store/library'

const navSpy = vi.hoisted(() => vi.fn())
vi.mock('../src/client/lib/app-history', () => ({
  navigateToPath: navSpy,
  replaceAddress: vi.fn(),
}))

function profile(overrides: Partial<CustomResolverProfile> = {}): CustomResolverProfile {
  return {
    id: 'p1',
    name: 'Demo',
    enabled: true,
    platforms: ['qq'],
    urlTemplate: 'https://resolver.example.test/audio',
    method: 'GET',
    urlPath: 'data.url',
    timeoutMs: 10_000,
    ...overrides,
  }
}

let rendered: RenderedElement | null = null

beforeEach(async () => {
  await initI18n()
  localStorage.clear()
  document.body.innerHTML = ''
  navSpy.mockReset()
  useSession.setState({ user: null })
  useMusicSettings.setState({ server: { ...DEFAULT_MUSIC_SETTINGS }, serverLoaded: true })
})

afterEach(() => {
  rendered?.unmount()
  rendered = null
  document.body.innerHTML = ''
  vi.restoreAllMocks()
})

describe('FG-16 custom resolver panel', () => {
  it('validates profile ids, urls, timeouts, json and limits', () => {
    expect(validateCustomProfiles([profile()])).toBeNull()
    expect(validateCustomProfiles(Array.from({ length: 21 }, (_, i) => profile({ id: 'p' + i })))).toBe('limit')
    expect(validateCustomProfiles([profile(), profile()])).toBe('duplicate')
    expect(validateCustomProfiles([profile({ id: 'bad id!' })])).toBe('id')
    expect(validateCustomProfiles([profile({ urlTemplate: 'ftp://x.test' })])).toBe('url')
    expect(validateCustomProfiles([profile({ timeoutMs: 100 })])).toBe('timeout')
    expect(validateCustomProfiles([profile({ paramsTemplate: '{broken' })])).toBe('json')
    expect(validateCustomProfiles([profile({ name: '  ' })])).toBe('name')
  })

  it('shows non-owners a read-only summary and owner inputs only to owners', async () => {
    useMusicSettings.setState({ server: { ...DEFAULT_MUSIC_SETTINGS, customResolverProfiles: [profile()] } })
    useSession.setState({ user: { id: 'm1', role: 'member' } as never })
    rendered = renderElement(createElement(CustomResolverPanel))
    expect(rendered.container.textContent).toContain(musicText('music.custom.owner_only_note'))
    expect(rendered.container.textContent).toContain('https://resolver.example.test/audio')
    expect(rendered.container.querySelector('input')).toBeNull()
    rendered.unmount()

    useSession.setState({ user: { id: 'o1', role: 'owner' } as never })
    rendered = renderElement(createElement(CustomResolverPanel))
    expect(rendered.container.querySelector('input')).not.toBeNull()
    expect(rendered.container.textContent).not.toContain(musicText('music.custom.owner_only_note'))
  })
})

describe('FG-20 music toolbox dialog', () => {
  it('applies playback rate presets and shows download toggles on lyrics tab', async () => {
    rendered = renderElement(createElement(MusicToolboxDialog, { open: true, onClose: vi.fn() }))
    await act(async () => {})
    const clickByText = async (text: string): Promise<void> => {
      const button = [...document.body.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent?.trim() === text)
      expect(button, text).toBeTruthy()
      await act(async () => { button!.click() })
    }
    await clickByText(musicText('music.toolbox.tab_rate'))
    await clickByText('1.5×')
    expect(useMusicSettings.getState().local.rate).toBe(1.5)
    await clickByText(musicText('music.playbar.lyrics'))
    expect(document.body.textContent).toContain(musicText('music.settings.download_include_lyrics'))
  })
})

describe('FG-12 month history report and poster', () => {
  function historyItem(id: string, playedAt: number, artist: string): MusicHistoryItem {
    const track = { id, provider: 'netease', providerId: id, title: 'Track ' + id, artists: [{ name: artist }], updatedAt: 1 } as unknown as MusicTrack
    return { id: 'h-' + id + '-' + playedAt, trackId: id, track, playedAt, durationPlayed: 10_000 } as unknown as MusicHistoryItem
  }

  it('filters month range, aggregates artists and hourly buckets, renders poster canvas', async () => {
    const now = new Date(2026, 11, 15, 12, 0, 0)
    const inside = new Date(2026, 11, 2, 9, 0, 0).getTime()
    const lastMonth = new Date(2026, 10, 28, 9, 0, 0).getTime()
    const report = buildMusicHistoryReport([
      historyItem('a', inside, 'Artist A'),
      historyItem('a', inside + 60_000, 'Artist A'),
      historyItem('b', lastMonth, 'Artist B'),
    ], 'month', now)
    expect(report.plays).toBe(2)
    expect(report.topArtists).toEqual([{ name: 'Artist A', count: 2 }])
    expect(report.hourly).toHaveLength(24)
    expect(report.hourly.reduce((a, b) => a + b, 0)).toBe(2)
    expect(report.hourly[9]).toBe(2)

    const texts: string[] = []
    const fakeCtx = {
      fillStyle: '', font: '', textAlign: '',
      fillRect: () => {},
      fillText: (text: string) => { texts.push(text) },
    }
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(fakeCtx as unknown as CanvasRenderingContext2D)
    vi.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockImplementation((cb) => {
      cb(new Blob(['png-bytes'], { type: 'image/png' }))
    })
    const blob = await renderHistoryReportPoster(report, 'This month')
    expect(blob.size).toBeGreaterThan(0)
    expect(texts.some((line) => line.includes('Track a'))).toBe(true)
  })
})

describe('FG-24 command palette and cheat sheet', () => {
  it('opens on Ctrl+K, filters and runs commands, guards ? away from inputs', async () => {
    rendered = renderElement(createElement(MusicGlobalOverlays))
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', ctrlKey: true, bubbles: true }))
    })
    const input = document.getElementById('music-command-input') as HTMLInputElement
    expect(input.placeholder).toBe(musicText('music.palette.placeholder'))
    expect(input).toBeTruthy()
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
      setter.call(input, 'toplists')
      input.dispatchEvent(new Event('input', { bubbles: true }))
    })
    await act(async () => {
      input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
    })
    expect(navSpy).toHaveBeenCalledWith('/music/toplists')

    await act(async () => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    })
    const inputNode = document.createElement('input')
    document.body.appendChild(inputNode)
    await act(async () => {
      inputNode.dispatchEvent(new KeyboardEvent('keydown', { key: '?', bubbles: true }))
    })
    expect(document.body.textContent).not.toContain('music-seek-forward')
    await act(async () => {
      document.body.dispatchEvent(new KeyboardEvent('keydown', { key: '?', bubbles: true }))
    })
    expect(document.body.querySelectorAll('kbd').length).toBeGreaterThan(3)
  })
})
