// @vitest-environment jsdom
import { act, createElement } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { MusicTrack } from '../src/shared/music/model'
import type { MusicScrobbleEvent, MusicScrobbleEventInput } from '../src/shared/music/scrobble'

const requestMock = vi.hoisted(() => vi.fn())
const engineMock = vi.hoisted(() => {
  const listeners = new Map<string, Set<(payload: unknown) => void>>()
  return {
    play: vi.fn(),
    preload: vi.fn(),
    clearPreload: vi.fn(),
    canUsePreloaded: vi.fn(() => false),
    remotePlaybackActive: vi.fn(() => false),
    transition: vi.fn(),
    pause: vi.fn(),
    stop: vi.fn(),
    seek: vi.fn(),
    setVolume: vi.fn(),
    setMuted: vi.fn(),
    setRate: vi.fn(),
    prepareEqualizer: vi.fn(),
    subscribe: vi.fn((name: string, listener: (payload: unknown) => void) => {
      const set = listeners.get(name) ?? new Set()
      set.add(listener)
      listeners.set(name, set)
      return () => set.delete(listener)
    }),
    emit: (name: string, payload: unknown) => {
      for (const listener of listeners.get(name) ?? []) listener(payload)
    },
    currentTimeMs: vi.fn(() => 0),
    durationMs: vi.fn(() => 0),
    hasSource: vi.fn(() => false),
  }
})

vi.mock('../src/client/lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/client/lib/api')>()
  return { ...actual, request: requestMock }
})

vi.mock('../src/client/store/session', () => ({
  useSession: { getState: () => ({ user: { id: 'user-1' } }) },
}))

vi.mock('../src/client/features/music/offline/store', () => ({
  getOfflinePlaybackUrl: vi.fn(async () => null),
  revokeOfflineUrls: vi.fn(),
  OfflineStorageError: class OfflineStorageError extends Error {},
}))

vi.mock('../src/client/features/music/player/engine', () => {
  class MusicPlaybackError extends Error {
    readonly code: number | null
    constructor(message: string, code: number | null = null) {
      super(message)
      this.name = 'MusicPlaybackError'
      this.code = code
    }
  }
  class MusicAutoplayBlockedError extends MusicPlaybackError {}
  class MusicUnavailableError extends MusicPlaybackError {}
  return {
    musicAudioEngine: engineMock,
    MusicPlaybackError,
    MusicAutoplayBlockedError,
    MusicUnavailableError,
    isAutoplayBlockedError: (error: unknown) => error instanceof MusicAutoplayBlockedError,
    isAudioUnavailableError: (error: unknown) => error instanceof MusicUnavailableError,
  }
})

import { initI18n } from '../src/client/lib/i18n'
import { renderElement, type RenderedElement } from '../src/client/lib/test-render'
import { useUi } from '../src/client/store/ui'
import { musicApi } from '../src/client/features/music/api'
import { ScrobbleSettings } from '../src/client/features/music/components/ScrobbleSettings'
import { useMusicLibrary } from '../src/client/features/music/store/library'
import { useMusicPlayer } from '../src/client/features/music/store/player'
import { useMusicSettings } from '../src/client/features/music/store/settings'

const SCROBBLE_PATH = '/api/music/library/scrobble'
const EVENTS_PATH = `${SCROBBLE_PATH}/events`

function track(id: string): MusicTrack {
  return {
    id,
    provider: 'upload',
    providerId: id,
    kind: 'song',
    title: `Track ${id}`,
    artists: [{ id: 'artist', name: 'Artist' }],
    album: 'Album',
    albumId: 'album',
    coverUrl: '',
    coverKey: '',
    durationMs: 180_000,
    format: 'mp3',
    bitrate: 320_000,
    size: 1_000,
    sha256: '',
    r2Key: null,
    source: 'upload',
    sourceQuality: 'exhigh',
    createdAt: 1,
    updatedAt: 1,
  }
}

const first = track('first')
const second = track('second')

function event(overrides: Partial<MusicScrobbleEvent> = {}): MusicScrobbleEvent {
  return {
    eventId: 'event-1',
    trackId: first.id,
    provider: 'listenbrainz',
    kind: 'scrobble',
    playedAt: 1_700_000_000_000,
    durationMs: first.durationMs,
    payload: { title: first.title, artists: ['Artist'], album: first.album },
    status: 'failed',
    attempts: 1,
    nextRetryAt: null,
    lastError: 'listenbrainz_http_503',
    createdAt: 1_700_000_000_000,
    updatedAt: 1_700_000_000_000,
    ...overrides,
  }
}

const eventInput: MusicScrobbleEventInput = {
  trackId: first.id,
  eventId: 'playback-1:scrobble',
  kind: 'scrobble',
  playedAt: 1_700_000_000_000,
  durationMs: first.durationMs,
}

function defaultRequest(path: string, options?: { body?: unknown }): unknown {
  if (path === SCROBBLE_PATH && !options) return { account: null, events: [] }
  if (path === EVENTS_PATH) return { event: event({ status: 'pending' }) }
  if (path === '/api/music/library/tracks') {
    return { tracks: (options?.body as { tracks: MusicTrack[] }).tracks }
  }
  return {}
}

async function settle(): Promise<void> {
  await act(async () => {
    await Promise.resolve()
    await Promise.resolve()
  })
}

function radio(label: string): HTMLButtonElement {
  const button = [...document.querySelectorAll<HTMLButtonElement>('[role="radio"]')]
    .find((entry) => entry.textContent?.trim() === label)
  expect(button, `missing radio: ${label}`).toBeTruthy()
  return button!
}

function button(label: string): HTMLButtonElement {
  const entry = [...document.querySelectorAll<HTMLButtonElement>('button')]
    .find((candidate) => candidate.textContent?.trim() === label)
  expect(entry, `missing button: ${label}`).toBeTruthy()
  return entry!
}

function setInputValue(input: HTMLInputElement, value: string): void {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set
  setter?.call(input, value)
  input.dispatchEvent(new Event('input', { bubbles: true }))
}

function storedValues(): string {
  return Array.from({ length: localStorage.length }, (_, index) => localStorage.key(index))
    .map((key) => key ? localStorage.getItem(key) ?? '' : '')
    .join('')
}

function eventCalls(kind?: MusicScrobbleEventInput['kind']): Array<[string, { body: MusicScrobbleEventInput }]> {
  return requestMock.mock.calls.filter(([path, options]) => {
    if (path !== EVENTS_PATH) return false
    const body = options?.body as MusicScrobbleEventInput | undefined
    return body?.kind === kind
  }) as Array<[string, { body: MusicScrobbleEventInput }]>
}

let rendered: RenderedElement | null = null

beforeEach(async () => {
  localStorage.clear()
  await initI18n()
  useUi.setState({ toasts: [] })
  useMusicSettings.getState().resetLocal()
  useMusicLibrary.getState().reset()
  requestMock.mockReset().mockImplementation(async (path: string, options?: { body?: unknown }) => defaultRequest(path, options))
  engineMock.play.mockReset().mockResolvedValue(undefined)
  engineMock.preload.mockReset()
  engineMock.clearPreload.mockReset()
  engineMock.canUsePreloaded.mockReset().mockReturnValue(false)
  engineMock.remotePlaybackActive.mockReset().mockReturnValue(false)
  engineMock.transition.mockReset()
  engineMock.pause.mockReset()
  engineMock.stop.mockReset()
  engineMock.seek.mockReset()
  engineMock.setVolume.mockReset()
  engineMock.setMuted.mockReset()
  engineMock.setRate.mockReset()
  engineMock.prepareEqualizer.mockReset()
  vi.spyOn(useMusicLibrary.getState(), 'recordHistory').mockResolvedValue(undefined)
  useMusicPlayer.getState().setQueue([])
  requestMock.mockClear()
})

afterEach(() => {
  rendered?.unmount()
  rendered = null
  useMusicPlayer.getState().setQueue([])
  document.body.innerHTML = ''
  vi.restoreAllMocks()
  requestMock.mockReset()
})

describe('music scrobble API client', () => {
  it('uses the library scrobble routes for status, accounts, authorization and events', async () => {
    requestMock.mockResolvedValue({ account: null, events: [] })
    await musicApi.scrobble()
    expect(requestMock).toHaveBeenLastCalledWith(SCROBBLE_PATH)

    await musicApi.saveScrobbleAccount({ provider: 'off' })
    expect(requestMock).toHaveBeenLastCalledWith(`${SCROBBLE_PATH}/account`, {
      method: 'PUT', body: { provider: 'off' },
    })

    await musicApi.saveScrobbleAccount({ provider: 'listenbrainz', token: 'user-token' })
    expect(requestMock).toHaveBeenLastCalledWith(`${SCROBBLE_PATH}/account`, {
      method: 'PUT', body: { provider: 'listenbrainz', token: 'user-token' },
    })

    await musicApi.createLastfmAuthorization()
    expect(requestMock).toHaveBeenLastCalledWith(`${SCROBBLE_PATH}/lastfm/token`, { method: 'POST' })

    await musicApi.completeLastfmAuthorization('authorization-token')
    expect(requestMock).toHaveBeenLastCalledWith(`${SCROBBLE_PATH}/lastfm/session`, {
      method: 'POST', body: { token: 'authorization-token' },
    })

    await musicApi.postScrobbleEvent(eventInput)
    expect(requestMock).toHaveBeenLastCalledWith(EVENTS_PATH, {
      method: 'POST', body: eventInput, timeoutMs: 5_000, keepalive: true,
    })

    await musicApi.retryScrobbleEvent('event/id')
    expect(requestMock).toHaveBeenLastCalledWith(`${EVENTS_PATH}/event%2Fid/retry`, { method: 'POST' })
  })
})

describe('player scrobbling', () => {
  it('reports now-playing when playback starts and scrobbles a switch after 30 seconds', async () => {
    useMusicPlayer.getState().setQueue([first, second], { autoplay: true })
    await vi.waitFor(() => expect(useMusicPlayer.getState().status).toBe('playing'))
    expect(eventCalls('now-playing')).toHaveLength(1)
    expect(eventCalls('now-playing')[0]?.[1].body).toMatchObject({
      trackId: first.id,
      durationMs: first.durationMs,
      playedAt: expect.any(Number),
    })

    for (let position = 500; position <= 29_500; position += 500) {
      engineMock.emit('timeupdate', { positionMs: position, durationMs: first.durationMs, bufferedFraction: 1 })
    }
    await useMusicPlayer.getState().next()
    expect(eventCalls('scrobble')).toHaveLength(0)

    for (let position = 500; position <= 30_000; position += 500) {
      engineMock.emit('timeupdate', { positionMs: position, durationMs: first.durationMs, bufferedFraction: 1 })
    }
    await useMusicPlayer.getState().playTrack(first)
    await vi.waitFor(() => expect(useMusicPlayer.getState().queue.index).toBe(0))
    expect(eventCalls('scrobble')).toHaveLength(1)
    expect(eventCalls('scrobble')[0]?.[1].body).toMatchObject({
      trackId: second.id,
      eventId: expect.stringMatching(/^music-.*:scrobble$/),
      durationMs: second.durationMs,
    })
    expect(eventCalls('scrobble')[0]?.[1].body).not.toHaveProperty('token')
  })

  it('reports natural completion once even when the ended event is repeated', async () => {
    useMusicPlayer.getState().setQueue([first], { autoplay: true })
    await vi.waitFor(() => expect(useMusicPlayer.getState().status).toBe('playing'))

    engineMock.emit('ended', undefined)
    engineMock.emit('ended', undefined)
    await settle()

    expect(eventCalls('scrobble')).toHaveLength(1)
    expect(eventCalls('scrobble')[0]?.[1].body).toMatchObject({ trackId: first.id, kind: 'scrobble' })
  })

  it('keeps the heard duration when a paused track is replaced', async () => {
    useMusicPlayer.getState().setQueue([first, second], { autoplay: true })
    await vi.waitFor(() => expect(useMusicPlayer.getState().status).toBe('playing'))
    for (let position = 500; position <= 30_000; position += 500) {
      engineMock.emit('timeupdate', { positionMs: position, durationMs: first.durationMs, bufferedFraction: 1 })
    }
    engineMock.emit('pause', undefined)

    await useMusicPlayer.getState().next()
    expect(eventCalls('scrobble')).toHaveLength(1)
    expect(eventCalls('scrobble')[0]?.[1].body.trackId).toBe(first.id)
  })

  it('submits a qualifying partial listen when paused and starts a new now-playing on resume', async () => {
    useMusicPlayer.getState().setQueue([first], { autoplay: true })
    await vi.waitFor(() => expect(useMusicPlayer.getState().status).toBe('playing'))
    for (let position = 500; position <= 30_000; position += 500) {
      engineMock.emit('timeupdate', { positionMs: position, durationMs: first.durationMs, bufferedFraction: 1 })
    }

    await useMusicPlayer.getState().toggle()
    expect(eventCalls('scrobble')).toHaveLength(1)
    await useMusicPlayer.getState().toggle()
    await vi.waitFor(() => expect(useMusicPlayer.getState().status).toBe('playing'))
    expect(eventCalls('scrobble')).toHaveLength(1)
    expect(eventCalls('now-playing')).toHaveLength(2)
  })

  it('waits for a measured duration before reporting a track with unknown length', async () => {
    const unknown = track('unknown')
    unknown.durationMs = 0
    useMusicPlayer.getState().setQueue([unknown], { autoplay: true })
    await vi.waitFor(() => expect(useMusicPlayer.getState().status).toBe('playing'))
    expect(eventCalls('now-playing')).toHaveLength(0)

    engineMock.emit('durationchange', { positionMs: 0, durationMs: 180_000, bufferedFraction: 0 })
    expect(eventCalls('now-playing')).toHaveLength(1)
    expect(eventCalls('now-playing')[0]?.[1].body.durationMs).toBe(180_000)
  })

  it('keeps playback moving when scrobble writes fail', async () => {
    requestMock.mockImplementation(async (path: string, options?: { body?: unknown }) => {
      if (path === EVENTS_PATH) throw new Error('offline')
      return defaultRequest(path, options)
    })
    useMusicPlayer.getState().setQueue([first, second], { autoplay: true })
    await vi.waitFor(() => expect(useMusicPlayer.getState().status).toBe('playing'))
    engineMock.emit('timeupdate', { positionMs: 30_000, durationMs: first.durationMs, bufferedFraction: 1 })

    await expect(useMusicPlayer.getState().next()).resolves.toBe(true)
    expect(useMusicPlayer.getState().queue.index).toBe(1)
    expect(useMusicPlayer.getState().status).toBe('playing')
  })
})

describe('ScrobbleSettings', () => {
  it('connects Last.fm through the authorization popup and completion call', async () => {
    const authorizationUrl = 'https://www.last.fm/api/auth/?api_key=public&token=authorization-token'
    requestMock.mockImplementation(async (path: string, options?: { body?: unknown }) => {
      if (path === `${SCROBBLE_PATH}/lastfm/token`) return { token: 'authorization-token', authorizationUrl }
      if (path === `${SCROBBLE_PATH}/lastfm/session`) {
        return { account: { provider: 'lastfm', enabled: true, updatedAt: 1 } }
      }
      return defaultRequest(path, options)
    })
    const open = vi.spyOn(window, 'open').mockReturnValue(null)
    rendered = renderElement(createElement(ScrobbleSettings))
    await settle()

    act(() => radio('Last.fm').click())
    await act(async () => { button('Connect Last.fm').click() })
    await vi.waitFor(() => expect(open).toHaveBeenCalledWith(authorizationUrl, '_blank', 'noopener,noreferrer'))
    expect(button('I have authorized')).toBeTruthy()
    const fallback = rendered.container.querySelector<HTMLAnchorElement>('a[href^="https://www.last.fm/api/auth/"]')
    expect(fallback?.target).toBe('_blank')
    expect(fallback?.rel).toBe('noopener noreferrer')

    await act(async () => { button('I have authorized').click() })
    await vi.waitFor(() => expect(requestMock).toHaveBeenCalledWith(`${SCROBBLE_PATH}/lastfm/session`, {
      method: 'POST', body: { token: 'authorization-token' },
    }))
    expect(useUi.getState().toasts.at(-1)?.title).toBe('Last.fm connected')
    expect(storedValues()).not.toContain('authorization-token')
    expect(rendered.container.querySelector('button')).not.toBeNull()
  })

  it('saves a ListenBrainz token, shows failed events and retries them', async () => {
    requestMock.mockImplementation(async (path: string, options?: { body?: unknown }) => {
      if (path === SCROBBLE_PATH && !options) return { account: null, events: [event()] }
      if (path === `${SCROBBLE_PATH}/account`) {
        return { account: { provider: 'listenbrainz', enabled: true, updatedAt: 1 } }
      }
      return defaultRequest(path, options)
    })
    rendered = renderElement(createElement(ScrobbleSettings))
    await settle()
    expect(rendered.container.textContent).toContain('Track first')
    expect(rendered.container.textContent).toContain('Failed')

    act(() => radio('ListenBrainz').click())
    const input = rendered.container.querySelector<HTMLInputElement>('input[type="password"]')!
    expect(input).toBeTruthy()
    act(() => setInputValue(input, 'listenbrainz-user-token'))
    await act(async () => { button('Save and enable').click() })

    expect(requestMock).toHaveBeenCalledWith(`${SCROBBLE_PATH}/account`, {
      method: 'PUT', body: { provider: 'listenbrainz', token: 'listenbrainz-user-token' },
    })
    expect(input.value).toBe('')
    expect(storedValues()).not.toContain('listenbrainz-user-token')
    expect(useUi.getState().toasts.at(-1)?.title).toBe('ListenBrainz connected')

    const retry = rendered.container.querySelector<HTMLButtonElement>('button[aria-label="Retry scrobble for Track first"]')!
    expect(retry).toBeTruthy()
    await act(async () => { retry.click() })
    expect(requestMock).toHaveBeenCalledWith(`${EVENTS_PATH}/event-1/retry`, { method: 'POST' })
    expect(useUi.getState().toasts.at(-1)?.title).toBe('Scrobble queued again')
  })

  it('turns scrobbling off without a native confirmation dialog', async () => {
    requestMock.mockImplementation(async (path: string, options?: { body?: unknown }) => {
      if (path === SCROBBLE_PATH && !options) {
        return { account: { provider: 'lastfm', enabled: true, updatedAt: 1 }, events: [] }
      }
      if (path === `${SCROBBLE_PATH}/account`) return { account: null }
      return defaultRequest(path, options)
    })
    rendered = renderElement(createElement(ScrobbleSettings))
    await settle()

    await act(async () => { radio('Off').click() })
    expect(requestMock).toHaveBeenCalledWith(`${SCROBBLE_PATH}/account`, {
      method: 'PUT', body: { provider: 'off' },
    })
    expect(useUi.getState().toasts.at(-1)?.title).toBe('Scrobbling disabled')
  })
})
