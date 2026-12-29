// @vitest-environment jsdom
import { DatabaseSync } from 'node:sqlite'
import { Hono } from 'hono'
import { act, createElement } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AppBindings, Env } from '../src/worker/env'
import type { MusicTrack } from '../src/shared/music/model'
import { SCHEMA_STATEMENTS, SCHEMA_MIGRATIONS } from '../src/worker/db/schema-statements'
import { errorResponse } from '../src/worker/lib/errors'
import { musicSyncRoutes } from '../src/worker/routes/music-sync'
import { MUSIC_REQUIRED_COLUMNS } from '../src/worker/music/schema'
import { initI18n } from '../src/client/lib/i18n'
import { installTestGlobals, renderElement, type RenderedElement } from '../src/client/lib/test-render'
import { musicApi, type MusicPlaybackSessionInfo } from '../src/client/features/music/api'
import { musicText } from '../src/client/features/music/components/labels'
import { DrivingMode } from '../src/client/features/music/components/DrivingMode'
import { SessionSyncBanner } from '../src/client/features/music/components/SessionSyncBanner'
import { useMusicPlayer } from '../src/client/features/music/store/player'
import { useMusicUi } from '../src/client/features/music/store/ui'
import { getMusicTabInstanceId, useMusicSessionSync, startPlaybackSessionSync } from '../src/client/features/music/player/session-sync'
import { emptyQueue } from '../src/client/features/music/player/queue'
import { testBindings } from './doubles/bindings'
import { makeD1 } from './doubles/d1-sqlite'

const OWNER = 'a'.repeat(26)

function track(id = 'track-1'): MusicTrack {
  return {
    id,
    provider: 'netease',
    providerId: id,
    kind: 'song',
    title: 'Drive track',
    artists: [{ id: 'a', name: 'Artist' }],
    album: '',
    albumId: '',
    coverUrl: '',
    coverKey: '',
    durationMs: 240_000,
    format: 'mp3',
    bitrate: null,
    size: null,
    sha256: '',
    r2Key: null,
    source: 'netease',
    sourceQuality: '',
    createdAt: 1,
    updatedAt: 1,
  }
}

function sessionInfo(deviceId: string, overrides: Partial<MusicPlaybackSessionInfo> = {}): MusicPlaybackSessionInfo {
  const current = track()
  return {
    deviceId,
    instanceId: deviceId,
    deviceLabel: deviceId,
    track: current,
    queue: [current],
    positionMs: 10_000,
    playing: true,
    version: 1,
    updatedAt: 100,
    ...overrides,
  }
}

let rendered: RenderedElement | null = null
let sqlite: DatabaseSync
let env: Env

function apiApp(): Hono<AppBindings> {
  const instance = new Hono<AppBindings>()
  instance.onError((err, c) => errorResponse(c, err))
  instance.use('/api/music/*', async (c, next) => {
    c.set('userId', OWNER)
    await next()
  })
  instance.route('/api/music', musicSyncRoutes)
  return instance
}

async function api(method: string, path: string, body?: unknown): Promise<Response> {
  const init: RequestInit = { method }
  if (body !== undefined) {
    init.headers = { 'Content-Type': 'application/json' }
    init.body = JSON.stringify(body)
  }
  return await apiApp().fetch(new Request(`http://localhost/api/music${path}`, init), env)
}

async function flush(): Promise<void> {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0))
    await Promise.resolve()
  })
}

beforeEach(async () => {
  installTestGlobals()
  await initI18n()
  sqlite = new DatabaseSync(':memory:')
  for (const statement of SCHEMA_STATEMENTS) sqlite.exec(statement)
  env = testBindings(makeD1(sqlite))
  useMusicUi.setState({ drivingModeOpen: false, queueOpen: false, lyricsOpen: false, nowPlayingOpen: false })
  useMusicSessionSync.setState({ peer: null, takenOver: null })
  useMusicPlayer.setState({ queue: emptyQueue('order'), status: 'idle', positionMs: 0, durationMs: 0 })
})

afterEach(() => {
  rendered?.unmount()
  rendered = null
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  document.body.innerHTML = ''
  sqlite.close()
})

describe('cross-device takeover lease (F-09)', () => {
  it('stores takeover lease fields, notifies the original session and clears them on its next save', async () => {
    expect(MUSIC_REQUIRED_COLUMNS.music_playback_session).toEqual(expect.arrayContaining([
      'takeover_by_instance_id', 'takeover_at',
    ]))
    expect(SCHEMA_MIGRATIONS.map((entry) => entry.version)).toContain(660)

    const saveA = await api('PUT', '/playback-sessions/laptop1', {
      deviceLabel: 'Laptop',
      instanceId: 'laptop1',
      track: track('one'),
      queue: [track('one')],
      positionMs: 30_000,
      playing: true,
    })
    expect(saveA.status).toBe(200)
    const saveB = await api('PUT', '/playback-sessions/phone1', {
      deviceLabel: 'Phone',
      instanceId: 'phone1',
      track: track('two'),
      queue: [track('two')],
      positionMs: 5_000,
      playing: true,
    })
    expect(saveB.status).toBe(200)

    const claimed = await api('POST', '/playback-sessions/laptop1/takeover', { byInstanceId: 'phone1' })
    expect(claimed.status).toBe(200)
    const claimedBody = await claimed.json() as { session: MusicPlaybackSessionInfo }
    expect(claimedBody.session).toMatchObject({
      deviceId: 'laptop1',
      takeoverByInstanceId: 'phone1',
      takeoverAt: expect.any(Number),
    })

    const withSelf = await api('GET', '/playback-sessions?excludeDevice=phone1&excludeInstance=phone1&includeSelf=1')
    const withSelfBody = await withSelf.json() as { sessions: MusicPlaybackSessionInfo[] }
    expect(withSelfBody.sessions.map((entry) => entry.deviceId).sort()).toEqual(['laptop1', 'phone1'])
    expect(withSelfBody.sessions.find((entry) => entry.deviceId === 'laptop1')?.takeoverByInstanceId).toBe('phone1')

    const peersOnly = await api('GET', '/playback-sessions?excludeDevice=phone1&excludeInstance=phone1')
    const peersBody = await peersOnly.json() as { sessions: MusicPlaybackSessionInfo[] }
    expect(peersBody.sessions.map((entry) => entry.deviceId)).toEqual(['laptop1'])

    const originalResumed = await api('PUT', '/playback-sessions/laptop1', {
      deviceLabel: 'Laptop',
      instanceId: 'laptop1',
      track: track('one'),
      queue: [track('one')],
      positionMs: 31_000,
      playing: false,
    })
    expect(originalResumed.status).toBe(200)
    const resumedBody = await originalResumed.json() as { session: MusicPlaybackSessionInfo }
    expect(resumedBody.session.takeoverByInstanceId).toBeUndefined()
    expect((await api('POST', '/playback-sessions/missing/takeover', { byInstanceId: 'phone1' })).status).toBe(404)
  })

  it('publishes a takeover lease and the original device saves progress before pausing with a notice', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    const current = track('mine')
    useMusicPlayer.setState({
      queue: { ...emptyQueue('order'), tracks: [current], index: 0 },
      status: 'playing',
      positionMs: 42_000,
      durationMs: 240_000,
    } as never)
    const saveSpy = vi.spyOn(musicApi, 'savePlaybackSession').mockResolvedValue({ session: sessionInfo('laptop1') })
    const claimSpy = vi.spyOn(musicApi, 'claimPlaybackTakeover').mockResolvedValue({
      session: sessionInfo('laptop1', { takeoverByInstanceId: 'phone1', takeoverAt: 1 }),
    })
    const setQueueSpy = vi.spyOn(useMusicPlayer.getState(), 'setQueue').mockReturnValue(current)
    const pauseSpy = vi.spyOn(useMusicPlayer.getState(), 'pause').mockImplementation(() => undefined)

    const peer = sessionInfo('phone1', { deviceLabel: 'Phone', positionMs: 60_000, updatedAt: 500 })
    useMusicSessionSync.setState({ peer })
    act(() => useMusicSessionSync.getState().takeOver())
    expect(setQueueSpy).toHaveBeenCalledWith([peer.track], expect.objectContaining({ startAtMs: 60_000, autoplay: true }))
    expect(claimSpy).toHaveBeenCalledWith('phone1', expect.stringMatching(/^[A-Za-z0-9_-]{4,128}$/))
    await flush()

    const selfInstanceId = getMusicTabInstanceId()
    const pollSpy = vi.spyOn(musicApi, 'playbackSessions').mockResolvedValue({
      sessions: [sessionInfo(selfInstanceId, {
        deviceLabel: 'Laptop',
        takeoverByInstanceId: 'phone1',
        takeoverAt: 1_700_000_000_000,
      })],
    })
    const stop = startPlaybackSessionSync()
    try {
      await act(async () => { await vi.advanceTimersByTimeAsync(15_000) })
      expect(pollSpy).toHaveBeenCalledWith(expect.any(String), selfInstanceId)
      expect(saveSpy).toHaveBeenCalled()
      expect(pauseSpy).toHaveBeenCalled()
      expect(saveSpy.mock.invocationCallOrder[0]).toBeLessThan(pauseSpy.mock.invocationCallOrder[0]!)
      expect(useMusicSessionSync.getState().takenOver).toMatchObject({ byInstanceId: 'phone1' })
    } finally {
      stop()
    }

    rendered = renderElement(createElement(SessionSyncBanner))
    await flush()
    expect(rendered.container.textContent).toContain(musicText('music.session.taken_over_notice'))
    act(() => [...rendered!.container.querySelectorAll('button')]
      .find((button) => (button.textContent ?? '').trim() === musicText('music.session.dismiss_taken_over'))!.click())
    expect(rendered.container.textContent).not.toContain(musicText('music.session.taken_over_notice'))
  })
})

describe('simple driving mode (F-09)', () => {
  it('offers large high-contrast controls, honest web/CarPlay copy and closes other overlays', async () => {
    const current = track('drive')
    useMusicPlayer.setState({
      queue: { ...emptyQueue('order'), tracks: [current], index: 0 },
      status: 'playing',
      positionMs: 30_000,
      durationMs: 240_000,
    } as never)
    const toggle = vi.spyOn(useMusicPlayer.getState(), 'toggle').mockResolvedValue(true)
    const next = vi.spyOn(useMusicPlayer.getState(), 'next').mockResolvedValue(true as never)
    const prev = vi.spyOn(useMusicPlayer.getState(), 'prev').mockResolvedValue(true as never)
    const seek = vi.spyOn(useMusicPlayer.getState(), 'seek').mockImplementation(() => undefined)

    act(() => useMusicUi.getState().setDrivingModeOpen(true))
    expect(useMusicUi.getState()).toMatchObject({
      drivingModeOpen: true,
      queueOpen: false,
      lyricsOpen: false,
      nowPlayingOpen: false,
    })
    rendered = renderElement(createElement(DrivingMode))
    await flush()

    const root = document.body
    expect(root.textContent).toContain(musicText('music.driving.web_note'))
    const pause = root.querySelector<HTMLButtonElement>(`button[aria-label="${musicText('music.playbar.pause')}"]`)!
    act(() => pause.click())
    expect(toggle).toHaveBeenCalled()

    const nextButton = root.querySelector<HTMLButtonElement>(`button[aria-label="${musicText('music.playbar.next')}"]`)!
    act(() => nextButton.click())
    expect(next).toHaveBeenCalled()
    const prevButton = root.querySelector<HTMLButtonElement>(`button[aria-label="${musicText('music.playbar.previous')}"]`)!
    act(() => prevButton.click())
    expect(prev).toHaveBeenCalled()

    const forward = root.querySelector<HTMLButtonElement>(`button[aria-label="${musicText('music.driving.seek_forward')}"]`)!
    act(() => forward.click())
    expect(seek).toHaveBeenCalledWith(45_000)
    const back = root.querySelector<HTMLButtonElement>(`button[aria-label="${musicText('music.driving.seek_back')}"]`)!
    act(() => back.click())
    expect(seek).toHaveBeenCalledWith(15_000)

    const exit = [...root.querySelectorAll<HTMLButtonElement>('button')]
      .find((button) => (button.textContent ?? '').trim() === musicText('music.driving.exit'))!
    act(() => exit.click())
    expect(useMusicUi.getState().drivingModeOpen).toBe(false)
  })
})
