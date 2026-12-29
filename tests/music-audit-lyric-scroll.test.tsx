// @vitest-environment jsdom
import { useRef, type ReactElement } from 'react'
import { act } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { parseLyrics, type LyricLine } from '@shared/music/lyrics'
import type { MusicTrack } from '@shared/music/model'
import { installTestGlobals, renderElement, type RenderedElement } from '../src/client/lib/test-render'
import { useActiveLyricLine } from '../src/client/features/music/lyrics/document'
import { useActiveLineScroll } from '../src/client/features/music/lyrics/lyrics-scroll'
import { KaraokeLine } from '../src/client/features/music/lyrics/karaoke-line'
import { LyricPanel } from '../src/client/features/music/components/LyricPanel'
import { musicText } from '../src/client/features/music/components/labels'
import { musicApi } from '../src/client/features/music/api'
import { musicAudioEngine } from '../src/client/features/music/player/engine'
import { useMusicPlayer } from '../src/client/features/music/store/player'

let rendered: RenderedElement | null = null
let previousPlayback: { positionMs: number, status: ReturnType<typeof useMusicPlayer.getState>['status'] }

function rectAt(top: number, height: number): DOMRect {
  return {
    x: 0,
    y: top,
    top,
    height,
    bottom: top + height,
    left: 0,
    right: 100,
    width: 100,
    toJSON: () => ({}),
  } as DOMRect
}

function mountGeometry(container: HTMLElement, containerTop: number, height: number, lineStep: number, lineHeight: number): void {
  Object.defineProperty(container, 'clientHeight', { configurable: true, value: height })
  Object.defineProperty(container, 'scrollTo', {
    configurable: true,
    value: (options?: ScrollToOptions) => {
      if (options && typeof options.top === 'number') container.scrollTop = options.top
    },
  })
  container.getBoundingClientRect = () => rectAt(containerTop, height)
  const lyricLines = Array.from(container.querySelectorAll<HTMLElement>('[data-lyric-line]'))
  const children = (lyricLines.length ? lyricLines : Array.from(container.children)) as HTMLElement[]
  children.forEach((child, index) => {
    child.getBoundingClientRect = () => rectAt(containerTop + index * lineStep - container.scrollTop, lineHeight)
  })
}

function createElementDiv(ref: React.RefObject<HTMLDivElement | null>): ReactElement {
  return (
    <div ref={ref} data-testid="scroller">
      {Array.from({ length: 10 }, (_, index) => (
        <div key={index} data-lyric-active={index === activeKeyCurrent.value || undefined} data-line={index}>
          line {index}
        </div>
      ))}
    </div>
  )
}

const activeKeyCurrent = { value: -1 }

function ScrollList({ active, trackKey }: { active: number, trackKey?: string }): ReactElement {
  const ref = useRef<HTMLDivElement>(null)
  activeKeyCurrent.value = active
  useActiveLineScroll(ref, active, trackKey)
  return createElementDiv(ref)
}

function activeCenterDelta(container: HTMLElement): number {
  const active = container.querySelector<HTMLElement>('[data-lyric-active="true"]')!
  const containerRect = container.getBoundingClientRect()
  const activeRect = active.getBoundingClientRect()
  return (activeRect.top + activeRect.height / 2) - (containerRect.top + containerRect.height / 2)
}

function linesFixture(): LyricLine[] {
  const parsed = parseLyrics(Array.from({ length: 10 }, (_, i) => `[00:${String(i * 5).padStart(2, '0')}.00]line ${i}`).join('\n'))
  if (!parsed.ok) throw new Error('fixture failed to parse')
  return parsed.data.lines
}

function trackFixture(): MusicTrack {
  return {
    id: 'scroll-track-1',
    provider: 'upload',
    providerId: 'scroll-track-1',
    kind: 'song',
    title: 'Scroll Song',
    artists: [],
    album: '',
    albumId: '',
    coverUrl: '',
    coverKey: '',
    durationMs: 300_000,
    format: 'flac',
    bitrate: null,
    size: null,
    sha256: '',
    r2Key: null,
    source: 'upload',
    sourceQuality: '',
    createdAt: 1,
    updatedAt: 1,
  }
}

beforeEach(async () => {
  installTestGlobals()
  localStorage.clear()
  previousPlayback = { positionMs: useMusicPlayer.getState().positionMs, status: useMusicPlayer.getState().status }
})

afterEach(() => {
  act(() => rendered?.unmount())
  rendered = null
  useMusicPlayer.setState({ positionMs: previousPlayback.positionMs, status: previousPlayback.status })
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('lyric scroll centering and track restoration', () => {
  it('centers the active line regardless of a 120px or 240px header above the scroller', () => {
    let headerHeight = 120
    rendered = renderElement(<ScrollList active={5} trackKey="track-a" />)
    const container = rendered.container.querySelector<HTMLElement>('[data-testid="scroller"]')!
    mountGeometry(container, headerHeight, 400, 60, 40)

    act(() => {
      rendered!.rerender(<ScrollList active={5} trackKey="track-a-refresh" />)
    })
    expect(container.scrollTop).toBe(5 * 60 - 200 + 20)
    expect(Math.abs(activeCenterDelta(container))).toBeLessThanOrEqual(1)

    headerHeight = 240
    container.getBoundingClientRect = () => rectAt(headerHeight, 400)
    const children = Array.from(container.children) as HTMLElement[]
    children.forEach((child, index) => {
      child.getBoundingClientRect = () => rectAt(headerHeight + index * 60 - container.scrollTop, 40)
    })
    container.scrollTop = 10
    act(() => {
      rendered!.rerender(<ScrollList active={6} trackKey="track-b" />)
    })
    expect(container.scrollTop).toBe(6 * 60 - 200 + 20)
    expect(Math.abs(activeCenterDelta(container))).toBeLessThanOrEqual(1)
  })

  it('positions a mid-track active line immediately on track change and only resets to top before first line', () => {
    rendered = renderElement(<ScrollList active={2} trackKey="song-1" />)
    const container = rendered.container.querySelector<HTMLElement>('[data-testid="scroller"]')!
    mountGeometry(container, 100, 400, 50, 30)
    container.scrollTop = 0

    act(() => {
      rendered!.rerender(<ScrollList active={7} trackKey="song-2" />)
    })
    expect(container.scrollTop).toBe(7 * 50 - 200 + 15)
    expect(container.scrollTop).not.toBe(0)

    act(() => {
      rendered!.rerender(<ScrollList active={-1} trackKey="song-3" />)
    })
    expect(container.scrollTop).toBe(0)
  })

  it('pauses auto-follow on wheel for 4s and restores immediately via the back-to-current button', async () => {
    vi.spyOn(musicApi, 'lyrics').mockResolvedValue({
      lrc: Array.from({ length: 10 }, (_, i) => `[00:${String(i * 5).padStart(2, '0')}.00]line ${i}`).join('\n'),
      tlyric: '',
      yrc: '',
      source: 'embedded',
      fetchedAt: 1,
    })
    useMusicPlayer.setState({ positionMs: 0, status: 'paused' })
    rendered = renderElement(<LyricPanel track={trackFixture()} />)
    await act(async () => {
      await Promise.resolve()
      await Promise.resolve()
      await new Promise((resolve) => window.setTimeout(resolve, 0))
    })

    const container = rendered.container.querySelector<HTMLElement>('[role="group"][aria-label]')!
    mountGeometry(container, 120, 400, 40, 40)
    const backLabel = () => [...rendered!.container.querySelectorAll('button')]
      .find((button) => button.textContent?.trim() === musicText('music.lyrics.back_to_current'))

    vi.useFakeTimers()
    act(() => {
      useMusicPlayer.setState({ positionMs: 30_000 })
    })
    const centeredBefore = container.scrollTop
    expect(centeredBefore).toBe(6 * 40 - 200 + 20)
    expect(backLabel()).toBeUndefined()

    act(() => {
      container.scrollTop = 12
      container.dispatchEvent(new WheelEvent('wheel', { bubbles: true }))
      vi.advanceTimersByTime(2_000)
      useMusicPlayer.setState({ positionMs: 35_000 })
    })
    expect(container.scrollTop).toBe(12)
    expect(backLabel()).toBeDefined()

    act(() => backLabel()!.click())
    expect(backLabel()).toBeUndefined()
    expect(container.scrollTop).toBe(7 * 40 - 200 + 20)

    act(() => {
      container.dispatchEvent(new WheelEvent('wheel', { bubbles: true }))
      vi.advanceTimersByTime(4_000)
    })
    expect(backLabel()).toBeUndefined()
  })
})

describe('engine clock zero sampling', () => {
  function LineProbe({ lines, positionMs }: { lines: readonly LyricLine[], positionMs: number }): ReactElement {
    const index = useActiveLyricLine(lines, positionMs, 0, true)
    return <span data-testid="index">{index}</span>
  }

  it('useActiveLyricLine samples engineMs=0 instead of stale store positionMs', () => {
    const parsed = parseLyrics('[00:00.00]first line\n[00:30.00]second line')
    if (!parsed.ok) throw new Error('fixture failed to parse')
    const callbacks: FrameRequestCallback[] = []
    vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => {
      callbacks.push(cb)
      return callbacks.length
    })
    vi.stubGlobal('cancelAnimationFrame', vi.fn())
    vi.spyOn(musicAudioEngine, 'hasSource').mockReturnValue(true)
    vi.spyOn(musicAudioEngine, 'currentTimeMs').mockReturnValue(0)

    rendered = renderElement(<LineProbe lines={parsed.data.lines} positionMs={60_000} />)
    expect(rendered.container.querySelector('[data-testid="index"]')?.textContent).toBe('1')
    act(() => {
      callbacks.shift()?.(0)
    })
    expect(rendered.container.querySelector('[data-testid="index"]')?.textContent).toBe('0')
  })

  it('KaraokeLine uses engine clock 0 when paused instead of falling back to stale timeMs', () => {
    const parsed = parseLyrics('[0,2000](0,1000,0)Hello (1000,1000,0)world')
    if (!parsed.ok || !parsed.data.lines[0]) throw new Error('karaoke fixture failed to parse')
    vi.spyOn(musicAudioEngine, 'hasSource').mockReturnValue(true)
    vi.spyOn(musicAudioEngine, 'currentTimeMs').mockReturnValue(0)

    rendered = renderElement(<KaraokeLine line={parsed.data.lines[0]} timeMs={50_000} playing={false} />)
    const singing = rendered.container.querySelector('.music-lyric-word--singing')
    expect(singing?.textContent).toContain('Hello')
  })
})
