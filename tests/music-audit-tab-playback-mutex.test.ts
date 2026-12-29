// @vitest-environment jsdom
import { DatabaseSync } from 'node:sqlite'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { MusicTrack } from '../src/shared/music/model'
import { musicApi, type MusicPlaybackSessionInfo } from '../src/client/features/music/api'
import { useMusicPlayer } from '../src/client/features/music/store/player'
import * as sessionSyncModule from '../src/client/features/music/player/session-sync'
import {
  PLAYBACK_MUTEX_STORAGE_KEY,
  TabPlaybackMutex,
  type BroadcastChannelLike,
} from '../src/client/features/music/player/tab-playback-channel'
import { MUSIC_SCHEMA_STATEMENTS } from '../src/worker/music/schema'
import { listPlaybackSessions, upsertPlaybackSession, type PlaybackSessionUpsert } from '../src/worker/music/repos/playback-session-repo'
import type { MusicStoreContract } from '../src/worker/music/store-contract'
import { makeD1 } from './doubles/d1-sqlite'

class MemoryStorage implements Storage {
  private map = new Map<string, string>()
  get length(): number { return this.map.size }
  clear(): void { this.map.clear() }
  getItem(key: string): string | null { return this.map.has(key) ? this.map.get(key)! : null }
  key(index: number): string | null { return Array.from(this.map.keys())[index] ?? null }
  removeItem(key: string): void { this.map.delete(key) }
  setItem(key: string, value: string): void { this.map.set(key, String(value)) }
}

class FakeChannel implements BroadcastChannelLike {
  onmessage: ((event: MessageEvent) => void) | null = null
  closed = false
  constructor(
    readonly name: string,
    private readonly bus: FakeBroadcastBus,
  ) {}
  postMessage(message: unknown): void {
    if (!this.closed) this.bus.post(this, message)
  }
  close(): void {
    this.closed = true
    this.onmessage = null
    this.bus.channels.delete(this)
  }
}

class FakeBroadcastBus {
  readonly channels = new Set<FakeChannel>()
  posts: Array<{ from: FakeChannel; message: unknown }> = []
  deliverToSelf = false

  createChannel(name: string): FakeChannel {
    const channel = new FakeChannel(name, this)
    this.channels.add(channel)
    return channel
  }

  post(sender: FakeChannel, message: unknown): void {
    this.posts.push({ from: sender, message })
    for (const target of this.channels) {
      if (target.name !== sender.name || target === sender) continue
      target.onmessage?.({ data: message } as MessageEvent)
    }
    if (this.deliverToSelf) sender.onmessage?.({ data: message } as MessageEvent)
  }
}

/** Shared localStorage bus where a write fires storage events on every other tab (native behavior). */
class SharedStorageBus {
  readonly map = new Map<string, string>()
  private readonly listeners = new Map<string, Set<(event: StorageEvent) => void>>()
  writes: string[] = []

  createTabStorage(tabId: string): Storage & {
    addEventListener: (type: string, listener: (event: StorageEvent) => void) => void
    removeEventListener: (type: string, listener: (event: StorageEvent) => void) => void
  } {
    const listeners = new Set<(event: StorageEvent) => void>()
    this.listeners.set(tabId, listeners)
    return {
      addEventListener: (type, listener) => {
        if (type === 'storage') listeners.add(listener)
      },
      removeEventListener: (type, listener) => {
        if (type === 'storage') listeners.delete(listener)
      },
      getItem: (key: string) => this.map.get(key) ?? null,
      setItem: (key: string, value: string) => {
        const oldValue = this.map.get(key) ?? null
        this.map.set(key, String(value))
        this.writes.push(key)
        for (const [otherId, group] of this.listeners) {
          if (otherId === tabId) continue
          for (const listener of group) listener({ key, oldValue, newValue: String(value) } as StorageEvent)
        }
      },
      removeItem: (key: string) => { this.map.delete(key) },
      clear: () => { this.map.clear() },
      key: (index: number) => Array.from(this.map.keys())[index] ?? null,
      get length() { return 0 },
    } as Storage & {
      addEventListener: (type: string, listener: (event: StorageEvent) => void) => void
      removeEventListener: (type: string, listener: (event: StorageEvent) => void) => void
    }
  }

  emitTo(tabId: string, event: StorageEvent): void {
    for (const listener of this.listeners.get(tabId) ?? []) listener(event)
  }
}

function useMusicSessionSyncReset(): void {
  sessionSyncModule.useMusicSessionSync.setState({ peer: null })
}

function track(id: string): MusicTrack {
  return {
    id: 'netease:' + id, provider: 'netease', providerId: id, kind: 'song', title: 'Track ' + id,
    artists: [{ id: 'a', name: 'Artist' }], album: 'A', albumId: 'al', coverUrl: '', coverKey: '',
    durationMs: 180_000, format: 'mp3', bitrate: 128_000, size: 100, sha256: '', r2Key: '',
    source: 'netease', sourceQuality: 'exhigh', fee: 0, createdAt: 1, updatedAt: 1,
  } as MusicTrack
}

function session(deviceId: string, instanceId: string | undefined, t: MusicTrack, positionMs: number, updatedAt: number): MusicPlaybackSessionInfo {
  return {
    deviceId, ...(instanceId ? { instanceId } : {}), deviceLabel: 'Laptop', track: t, queue: [t],
    positionMs, playing: true, version: 2, updatedAt,
  }
}

afterEach(() => {
  vi.unstubAllGlobals()
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('P1-19 device id vs tab instance identity', () => {
  it('keeps getMusicDeviceId in localStorage and gives each tab its own sessionStorage instanceId', async () => {
    localStorage.clear()
    sessionStorage.clear()
    const getTabInstanceId = (sessionSyncModule as Record<string, unknown>).getMusicTabInstanceId as (() => string) | undefined
    expect(typeof getTabInstanceId).toBe('function')
    if (typeof getTabInstanceId !== 'function') return

    const sharedDeviceId = sessionSyncModule.getMusicDeviceId()
    const tabA = getTabInstanceId()
    expect(tabA).toMatch(/^[A-Za-z0-9_-]{4,128}$/)
    expect(tabA).not.toBe(sharedDeviceId)
    expect(getTabInstanceId()).toBe(tabA)
    expect(sessionSyncModule.getMusicDeviceId()).toBe(sharedDeviceId)

    // Simulate a second tab: fresh sessionStorage realm sharing the same localStorage.
    const tabBStorage = new MemoryStorage()
    vi.stubGlobal('sessionStorage', tabBStorage)
    vi.resetModules()
    const freshModule = await import('../src/client/features/music/player/session-sync') as typeof sessionSyncModule
    const tabB = freshModule.getMusicTabInstanceId()
    expect(tabB).toMatch(/^[A-Za-z0-9_-]{4,128}$/)
    expect(tabB).not.toBe(tabA)
    expect(freshModule.getMusicDeviceId()).toBe(sharedDeviceId)
    expect(freshModule.getMusicTabInstanceId()).toBe(tabB)
  })

  it('keeps sibling-tab sessions with the same deviceId in peer lists and excludes own instanceId', () => {
    const sharedDeviceId = 'shared-browser-device'
    const tabA = 'tab-instance-alpha-1'
    const tabB = 'tab-instance-beta-22'
    const sA = session(sharedDeviceId, tabA, track('a'), 12_000, 100)
    const sB = session(sharedDeviceId, tabB, track('b'), 40_000, 200)

    const filter = (sessionSyncModule as Record<string, unknown>).filterPeerSessionsForInstance as
      ((sessions: readonly MusicPlaybackSessionInfo[], deviceId: string, instanceId: string) => MusicPlaybackSessionInfo[]) | undefined
    expect(typeof filter).toBe('function')
    if (typeof filter !== 'function') return

    expect(filter([sA, sB], sharedDeviceId, tabA)).toEqual([sB])
    expect(filter([sA, sB], sharedDeviceId, tabB)).toEqual([sA])
  })

  it('polls peers excluding own instance via excludeInstance and surfaces sibling tab B', async () => {
    localStorage.clear()
    sessionStorage.clear()
    const sharedDeviceId = 'shared-browser-device'
    localStorage.setItem('inkstone.music.deviceId', sharedDeviceId)
    const getTabInstanceId = sessionSyncModule.getMusicTabInstanceId
    expect(typeof getTabInstanceId).toBe('function')
    if (typeof getTabInstanceId !== 'function') return
    const tabA = getTabInstanceId()
    const tabB = 'tab-instance-beta-22'
    const tA = track('a')
    const tB = track('b')
    // Tab A's own snapshot is newer than tab B's so unfiltered selection would wrongly pick self.
    const sA = session(sharedDeviceId, tabA, tA, 25_000, 300)
    const sB = session(sharedDeviceId, tabB, tB, 40_000, 200)

    vi.useFakeTimers()
    useMusicPlayer.setState({
      queue: { tracks: [tA], index: 0, mode: 'order', original: null },
      positionMs: 12_000,
      status: 'playing',
    } as never)
    const pollSpy = vi.spyOn(musicApi, 'playbackSessions').mockResolvedValue({ sessions: [sA, sB] })
    vi.spyOn(musicApi, 'savePlaybackSession').mockResolvedValue({ session: sA })
    useMusicSessionSyncReset()
    const stop = sessionSyncModule.startPlaybackSessionSync()
    try {
      await vi.advanceTimersByTimeAsync(15_000)
      expect(pollSpy).toHaveBeenCalledWith(sharedDeviceId, tabA)
      expect(sessionSyncModule.useMusicSessionSync.getState().peer?.instanceId).toBe(tabB)
      expect(sessionSyncModule.useMusicSessionSync.getState().peer?.track?.id).toBe(tB.id)
    } finally {
      stop()
    }
  })

  it('persists two tabs on the same physical device as separate rows and excludes by instance key', async () => {
    const sqlite = new DatabaseSync(':memory:')
    try {
      for (const statement of MUSIC_SCHEMA_STATEMENTS) sqlite.exec(statement)
      const store = { db: makeD1(sqlite), userId: 'user-one' } as unknown as MusicStoreContract
      const sharedDeviceId = 'shared-physical-device'
      const tabA = 'tab-instance-alpha-1'
      const tabB = 'tab-instance-beta-22'
      // Both tabs carry the same physical deviceId; only instanceId separates their rows.
      const inputA: PlaybackSessionUpsert & { instanceId: string } = {
        deviceId: sharedDeviceId, instanceId: tabA, deviceLabel: 'Laptop A',
        track: track('a'), queue: [track('a')], positionMs: 10_000, playing: true,
      }
      const inputB: PlaybackSessionUpsert & { instanceId: string } = {
        deviceId: sharedDeviceId, instanceId: tabB, deviceLabel: 'Laptop B',
        track: track('b'), queue: [track('b')], positionMs: 20_000, playing: true,
      }
      await upsertPlaybackSession(store, inputA)
      await upsertPlaybackSession(store, inputB)

      const all = await listPlaybackSessions(store)
      expect(all.map((row) => row.instanceId).sort()).toEqual([tabA, tabB].sort())

      const listForA = await listPlaybackSessions(store, sharedDeviceId, tabA)
      expect(listForA.map((item) => item.instanceId)).toEqual([tabB])
      const listForB = await listPlaybackSessions(store, sharedDeviceId, tabB)
      expect(listForB.map((item) => item.instanceId)).toEqual([tabA])
    } finally {
      sqlite.close()
    }
  })
})

describe('P1-19 same-browser playback mutex over BroadcastChannel', () => {
  it('pauses playing tab B on claim from tab A without ping-pong or self-pause', () => {
    const mod = { TabPlaybackMutex }
    const bus = new FakeBroadcastBus()
    const tabA = { status: 'playing' as 'playing' | 'paused', pause: vi.fn(function (this: { status: string }) { this.status = 'paused' }) }
    const tabB = { status: 'playing' as 'playing' | 'paused', pause: vi.fn(function (this: { status: string }) { this.status = 'paused' }) }

    const mutexA = new mod.TabPlaybackMutex({
      instanceId: 'tab-instance-A',
      isPlaying: () => tabA.status === 'playing',
      pauseLocal: () => tabA.pause.call(tabA),
      createChannel: (name) => bus.createChannel(name),
      storage: null,
      storageEventSource: null,
    })
    const mutexB = new mod.TabPlaybackMutex({
      instanceId: 'tab-instance-B',
      isPlaying: () => tabB.status === 'playing',
      pauseLocal: () => tabB.pause.call(tabB),
      createChannel: (name) => bus.createChannel(name),
      storage: null,
      storageEventSource: null,
    })
    mutexA.start()
    mutexB.start()
    try {
      mutexA.announcePlaying('track-1')
      expect(tabB.status).toBe('paused')
      expect(tabB.pause).toHaveBeenCalledTimes(1)
      expect(tabA.status).toBe('playing')
      expect(tabA.pause).not.toHaveBeenCalled()
      // B's pause must not emit a claim back onto the bus (no ping-pong).
      expect(bus.posts.length).toBe(1)

      // Self-delivered claim must be ignored by its sender.
      bus.deliverToSelf = true
      tabB.status = 'playing'
      mutexB.announcePlaying('track-2')
      expect(tabB.status).toBe('playing')
      expect(tabB.pause).toHaveBeenCalledTimes(1)
    } finally {
      mutexA.dispose()
      mutexB.dispose()
    }
    expect(bus.channels.size).toBe(0)
  })
})

describe('P1-19 same-browser playback mutex storage-event fallback', () => {
  it('pauses sibling tabs via storage events without BroadcastChannel and ignores own writes', () => {
    const mod = { TabPlaybackMutex }
    const bus = new SharedStorageBus()
    const storageC = bus.createTabStorage('tab-C')
    const storageD = bus.createTabStorage('tab-D')
    const tabC = { status: 'playing' as 'playing' | 'paused' }
    const tabD = { status: 'playing' as 'playing' | 'paused' }
    const pauseC = vi.fn(() => { tabC.status = 'paused' })
    const pauseD = vi.fn(() => { tabD.status = 'paused' })

    const mutexC = new mod.TabPlaybackMutex({
      instanceId: 'tab-instance-C',
      isPlaying: () => tabC.status === 'playing',
      pauseLocal: pauseC,
      createChannel: () => null,
      storage: storageC,
      storageEventSource: storageC,
    })
    const mutexD = new mod.TabPlaybackMutex({
      instanceId: 'tab-instance-D',
      isPlaying: () => tabD.status === 'playing',
      pauseLocal: pauseD,
      createChannel: () => null,
      storage: storageD,
      storageEventSource: storageD,
    })
    mutexC.start()
    mutexD.start()
    try {
      mutexC.announcePlaying('track-c')
      expect(tabD.status).toBe('paused')
      expect(pauseD).toHaveBeenCalledTimes(1)
      expect(tabC.status).toBe('playing')
      expect(pauseC).not.toHaveBeenCalled()
      // Only C's claim was written; D's pause never wrote a new claim key.
      expect(bus.writes.length).toBe(1)

      // Manually deliver C's own storage event back to C -> ignored by sourceInstanceId.
      const storedRaw = storageC.getItem(PLAYBACK_MUTEX_STORAGE_KEY) ?? ''
      expect(storedRaw).not.toBe('')
      bus.emitTo('tab-C', { key: PLAYBACK_MUTEX_STORAGE_KEY, newValue: storedRaw } as StorageEvent)
      expect(tabC.status).toBe('playing')
      expect(pauseC).not.toHaveBeenCalled()
    } finally {
      mutexC.dispose()
      mutexD.dispose()
    }
  })
})
