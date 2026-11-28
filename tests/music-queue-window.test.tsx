// @vitest-environment jsdom
import { act, createElement } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { MusicTrack } from '../src/shared/music/model'
import { initI18n } from '../src/client/lib/i18n'
import { installTestGlobals, renderElement, type RenderedElement } from '../src/client/lib/test-render'
import { QueueDrawer } from '../src/client/features/music/components/QueueDrawer'
import { musicText } from '../src/client/features/music/components/labels'
import { QueuePane } from '../src/client/features/music/now-playing/QueuePane'
import { useMusicPlayer } from '../src/client/features/music/store/player'
import { useMusicUi } from '../src/client/features/music/store/ui'

vi.mock('../src/client/features/music/api', () => ({
  musicApi: {
    coverUrl: (trackId: string) => `/api/music/media/cover/${trackId}`,
    providerCoverUrl: (url: string) => url,
  },
}))

function track(index: number): MusicTrack {
  const id = `track-${index}`
  return {
    id,
    provider: 'netease',
    providerId: id,
    kind: 'song',
    title: `Track ${index}`,
    artists: [{ id: `artist-${index}`, name: `Artist ${index}` }],
    album: 'Album',
    albumId: 'album-1',
    coverUrl: '',
    coverKey: '',
    durationMs: 185_000,
    format: 'mp3',
    bitrate: 320_000,
    size: 1_000,
    sha256: '',
    r2Key: null,
    source: 'netease',
    sourceQuality: 'exhigh',
    createdAt: 0,
    updatedAt: 0,
  }
}

function setQueue(count: number, index = 0): MusicTrack[] {
  const tracks = Array.from({ length: count }, (_, item) => track(item))
  useMusicPlayer.setState({
    queue: { tracks, index, mode: 'order', original: null },
    status: 'paused',
    positionMs: 0,
    durationMs: tracks[index]?.durationMs ?? 0,
  })
  return tracks
}

function setViewport(list: HTMLElement, scrollTop: number, height = 200): void {
  Object.defineProperties(list, {
    scrollTop: { configurable: true, writable: true, value: scrollTop },
    clientHeight: { configurable: true, value: height },
  })
  act(() => { list.dispatchEvent(new Event('scroll')) })
}

function rowAt(list: HTMLElement, index: number): HTMLLIElement | null {
  return list.querySelector<HTMLLIElement>(`[data-queue-index="${index}"]`)
}

let rendered: RenderedElement | null = null

beforeEach(async () => {
  installTestGlobals()
  localStorage.clear()
  await initI18n()
  useMusicUi.setState({ queueOpen: false, lyricsOpen: false, nowPlayingOpen: false, nowPlayingTab: 'lyrics' })
  setQueue(0)
})

afterEach(() => {
  rendered?.unmount()
  rendered = null
  document.body.innerHTML = ''
  useMusicUi.setState({ queueOpen: false })
  vi.clearAllMocks()
})

describe('windowed music queue', () => {
  it('mounts a bounded window and keeps a distant current row visible', () => {
    setQueue(5_000, 2_500)
    rendered = renderElement(createElement(QueuePane))

    const list = rendered.container.querySelector<HTMLOListElement>('ol.music-queue')!
    setViewport(list, 0, 200)
    const rows = list.querySelectorAll<HTMLLIElement>('[data-queue-index]')
    expect(rows.length).toBeGreaterThan(0)
    expect(rows.length).toBeLessThan(30)
    expect(list.querySelector('[aria-current="true"]')?.closest('li')?.getAttribute('data-queue-index')).toBe('2500')
    expect(rowAt(list, 2_500)?.getAttribute('aria-setsize')).toBe('5000')
    expect(rowAt(list, 2_500)?.getAttribute('aria-posinset')).toBe('2501')
    expect(list.querySelector<HTMLLIElement>('li[aria-hidden="true"]')?.style.flexShrink).toBe('0')
  })

  it('repositions the current row when a hidden queue becomes visible', () => {
    setQueue(5_000, 2_500)
    rendered = renderElement(createElement(QueuePane))
    const list = rendered.container.querySelector<HTMLOListElement>('ol.music-queue')!
    setViewport(list, 0, 0)
    setViewport(list, 0, 200)
    expect(list.querySelector('[aria-current="true"]')?.closest('li')?.getAttribute('data-queue-index')).toBe('2500')
  })

  it('replaces the mounted rows when the queue scrolls', () => {
    setQueue(5_000)
    rendered = renderElement(createElement(QueuePane))
    const list = rendered.container.querySelector<HTMLOListElement>('ol.music-queue')!
    setViewport(list, 0, 200)
    setViewport(list, 50_000)

    const rows = [...list.querySelectorAll<HTMLLIElement>('[data-queue-index]')]
    expect(rows.length).toBeLessThan(30)
    expect(rows[0]?.getAttribute('data-queue-index')).toBe('994')
    expect(rows[rows.length - 1]?.getAttribute('data-queue-index')).toBe('1009')
    expect(list.textContent).toContain('Track 1000')
    expect(list.textContent).not.toContain('Track 0')
  })

  it('moves focus across the rendered window in both Tab directions', () => {
    setQueue(5_000)
    rendered = renderElement(createElement(QueuePane))
    const list = rendered.container.querySelector<HTMLOListElement>('ol.music-queue')!
    setViewport(list, 0)

    const lastMounted = rowAt(list, 9)?.querySelector<HTMLButtonElement>('.music-queue__main')
    expect(lastMounted).toBeTruthy()
    lastMounted!.focus()
    act(() => {
      lastMounted!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true }))
    })
    expect(document.activeElement?.closest('li')?.getAttribute('data-queue-index')).toBe('10')

    const next = document.activeElement as HTMLButtonElement
    act(() => {
      next.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', shiftKey: true, bubbles: true, cancelable: true }))
    })
    expect(document.activeElement?.closest('li')?.getAttribute('data-queue-index')).toBe('9')
  })

  it('keeps drawer focus moving across the window after the row actions', () => {
    setQueue(5_000)
    useMusicUi.setState({ queueOpen: true })
    rendered = renderElement(createElement(QueueDrawer))
    const list = document.querySelector<HTMLOListElement>('[role="dialog"] ol.music-queue')!
    setViewport(list, 0)

    const remove = rowAt(list, 9)?.querySelector<HTMLButtonElement>('.music-queue__actions button:last-child')
    expect(remove).toBeTruthy()
    remove!.focus()
    act(() => {
      remove!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true }))
    })
    expect(document.activeElement?.closest('li')?.getAttribute('data-queue-index')).toBe('10')
    expect(document.activeElement?.classList.contains('music-queue__main')).toBe(true)

    const main = document.activeElement as HTMLButtonElement
    act(() => {
      main.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', shiftKey: true, bubbles: true, cancelable: true }))
    })
    expect(document.activeElement?.closest('li')?.getAttribute('data-queue-index')).toBe('9')
    expect(document.activeElement?.classList.contains('music-queue__main')).toBe(false)
  })

  it('keeps drawer actions attached to the visible current row', () => {
    const tracks = setQueue(5_000, 2_500)
    useMusicUi.setState({ queueOpen: true })
    rendered = renderElement(createElement(QueueDrawer))

    const list = document.querySelector<HTMLOListElement>('[role="dialog"] ol.music-queue')!
    setViewport(list, 0, 200)
    expect(list).toBeTruthy()
    expect(list.querySelectorAll('[data-queue-index]').length).toBeLessThan(30)
    const current = list.querySelector<HTMLLIElement>('[data-queue-index="2500"]')!
    expect(current.querySelector('.music-queue__main')?.getAttribute('aria-current')).toBe('true')
    expect(current.querySelectorAll('.music-queue__actions button')).toHaveLength(3)

    const moveDown = [...current.querySelectorAll<HTMLButtonElement>('.music-queue__actions button')]
      .find((button) => button.getAttribute('aria-label') === musicText('music.queue.move_down'))
    expect(moveDown).toBeTruthy()
    act(() => { moveDown!.click() })
    expect(useMusicPlayer.getState().queue.tracks[2_501]?.id).toBe(tracks[2_500]?.id)
    expect(useMusicPlayer.getState().queue.index).toBe(2_501)
  })
})
