/**
 * Same-browser playback mutual exclusion and per-tab identity.
 *
 * `deviceId` stays in localStorage (shared by tabs of one browser profile); `instanceId` lives in
 * sessionStorage (one per tab, surviving reloads of that tab). Playback claims travel over a
 * BroadcastChannel and a localStorage key (for browsers without BroadcastChannel via `storage`
 * events). A tab that pauses because it was preempted never broadcasts a new claim.
 */
import { logger } from '../logger'

export const PLAYBACK_MUTEX_CHANNEL_NAME = 'inkstone.music.playback.mutex'
export const PLAYBACK_MUTEX_STORAGE_KEY = 'inkstone.music.playback.mutex'
const TAB_INSTANCE_STORAGE_KEY = 'inkstone.music.tabInstanceId'
const ID_PATTERN = /^[A-Za-z0-9_-]{4,128}$/

export interface BroadcastChannelLike {
  onmessage: ((event: MessageEvent) => void) | null
  postMessage(message: unknown): void
  close(): void
}

export interface StorageWriteLike {
  setItem(key: string, value: string): void
}

export interface StorageEventSourceLike {
  addEventListener(type: string, listener: (event: StorageEvent) => void): void
  removeEventListener(type: string, listener: (event: StorageEvent) => void): void
}

export interface PlaybackClaimMessage {
  action: 'playing'
  sourceInstanceId: string
  at: number
  trackId?: string
}

export interface TabPlaybackMutexOptions {
  instanceId?: string
  isPlaying?: () => boolean
  pauseLocal?: () => void
  onPreempted?: () => void
  createChannel?: (name: string) => BroadcastChannelLike | null
  storage?: StorageWriteLike | null
  storageEventSource?: StorageEventSourceLike | null
  now?: () => number
}

let cachedTabInstanceId: string | null = null

function randomInstanceId(): string {
  return typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
    ? crypto.randomUUID()
    : 'tab-' + Math.random().toString(36).slice(2, 14)
}

/** Stable per-tab identifier: shared across reloads of one tab, distinct across sibling tabs. */
export function getMusicTabInstanceId(): string {
  if (cachedTabInstanceId) return cachedTabInstanceId
  try {
    if (typeof sessionStorage !== 'undefined') {
      const existing = sessionStorage.getItem(TAB_INSTANCE_STORAGE_KEY)
      if (existing && ID_PATTERN.test(existing)) {
        cachedTabInstanceId = existing
        return existing
      }
      const generated = randomInstanceId()
      sessionStorage.setItem(TAB_INSTANCE_STORAGE_KEY, generated)
      cachedTabInstanceId = generated
      return generated
    }
  } catch {
    // sessionStorage may be blocked by privacy settings; fall back to a per-load instance id.
  }
  cachedTabInstanceId = randomInstanceId()
  return cachedTabInstanceId
}

function defaultCreateChannel(name: string): BroadcastChannelLike | null {
  if (typeof BroadcastChannel === 'undefined') return null
  try {
    return new BroadcastChannel(name)
  } catch (error) {
    logger.warn('music/tab-playback-channel', '[inkstone] BroadcastChannel unavailable, falling back to storage:', error)
    return null
  }
}

function defaultStorage(): StorageWriteLike | null {
  try {
    return typeof localStorage !== 'undefined' ? localStorage : null
  } catch {
    // Accessing localStorage can throw in sandboxed frames; skip heartbeat persistence there.
    return null
  }
}

export class TabPlaybackMutex {
  private readonly instanceId: string
  private readonly createChannel: (name: string) => BroadcastChannelLike | null
  private readonly storage: StorageWriteLike | null
  private readonly storageEventSource: StorageEventSourceLike | null
  private readonly now: () => number
  private isPlayingFn: () => boolean
  private pauseLocalFn: () => void
  private onPreemptedFn: (() => void) | undefined
  private channel: BroadcastChannelLike | null = null
  private started = false
  private lastClaimAt = 0
  private lastHandledAt = 0
  private lastHandledClaimKey = ''

  constructor(options: TabPlaybackMutexOptions = {}) {
    this.instanceId = options.instanceId ?? getMusicTabInstanceId()
    this.isPlayingFn = options.isPlaying ?? (() => false)
    this.pauseLocalFn = options.pauseLocal ?? (() => undefined)
    this.onPreemptedFn = options.onPreempted
    this.createChannel = options.createChannel ?? defaultCreateChannel
    this.storage = options.storage !== undefined ? options.storage : defaultStorage()
    this.storageEventSource = options.storageEventSource !== undefined
      ? options.storageEventSource
      : (typeof window !== 'undefined' ? window : null)
    this.now = options.now ?? (() => Date.now())
  }

  configure(options: { isPlaying: () => boolean; pauseLocal: () => void; onPreempted?: () => void }): void {
    this.isPlayingFn = options.isPlaying
    this.pauseLocalFn = options.pauseLocal
    this.onPreemptedFn = options.onPreempted
  }

  start(): void {
    if (this.started) return
    this.started = true
    try {
      this.channel = this.createChannel(PLAYBACK_MUTEX_CHANNEL_NAME)
    } catch (error) {
      // Channel creation failure must not break playback; storage fallback still works.
      logger.warn('music/tab-playback-channel', '[inkstone] Failed to open playback mutex channel:', error)
      this.channel = null
    }
    if (this.channel) {
      this.channel.onmessage = (event: MessageEvent) => {
        this.handleIncoming(event.data)
      }
    }
    if (this.storageEventSource) {
      this.storageEventSource.addEventListener('storage', this.onStorageEvent)
    }
  }

  dispose(): void {
    if (!this.started) return
    this.started = false
    if (this.storageEventSource) {
      this.storageEventSource.removeEventListener('storage', this.onStorageEvent)
    }
    if (this.channel) {
      this.channel.onmessage = null
      try {
        this.channel.close()
      } catch (error) {
        // Closing an already-closed channel is best-effort cleanup on unmount.
        logger.warn('music/tab-playback-channel', '[inkstone] Failed to close playback mutex channel:', error)
      }
      this.channel = null
    }
  }

  /** Broadcast this tab's playback claim once and write the storage heartbeat for fallback peers. */
  announcePlaying(trackId?: string): void {
    const claim: PlaybackClaimMessage = {
      action: 'playing',
      sourceInstanceId: this.instanceId,
      at: Math.max(this.now(), this.lastClaimAt + 1),
    }
    this.lastClaimAt = claim.at
    if (trackId) claim.trackId = trackId

    if (this.channel) {
      try {
        this.channel.postMessage(claim)
      } catch (error) {
        // Transport is best-effort; storage heartbeat below still reaches non-BroadcastChannel tabs.
        logger.warn('music/tab-playback-channel', '[inkstone] Failed to broadcast playback claim:', error)
      }
    }
    if (this.storage) {
      try {
        this.storage.setItem(PLAYBACK_MUTEX_STORAGE_KEY, JSON.stringify(claim))
      } catch (error) {
        // Quota/privacy errors on heartbeat writes must never interrupt local playback.
        logger.warn('music/tab-playback-channel', '[inkstone] Failed to write playback mutex heartbeat:', error)
      }
    }
  }

  private readonly onStorageEvent = (event: StorageEvent): void => {
    if (event.key !== PLAYBACK_MUTEX_STORAGE_KEY || !event.newValue) return
    try {
      const parsed: unknown = JSON.parse(event.newValue)
      this.handleIncoming(parsed)
    } catch (error) {
      // Ignore unrelated or malformed values written under the mutex storage key.
      logger.warn('music/tab-playback-channel', '[inkstone] Ignoring malformed playback mutex storage entry:', error)
    }
  }

  private handleIncoming(message: unknown): void {
    if (typeof message !== 'object' || message === null) return
    const candidate = message as Partial<PlaybackClaimMessage>
    if (candidate.action !== 'playing') return
    if (typeof candidate.sourceInstanceId !== 'string' || !candidate.sourceInstanceId) return
    if (typeof candidate.at !== 'number' || !Number.isFinite(candidate.at)) return
    // Never react to our own claim echoed back through a bus or storage event.
    if (candidate.sourceInstanceId === this.instanceId) return

    const claimKey = `${candidate.at}:${candidate.sourceInstanceId}`
    if (claimKey === this.lastHandledClaimKey || candidate.at < this.lastHandledAt) return
    this.lastHandledAt = candidate.at
    this.lastHandledClaimKey = claimKey

    if (this.isPlayingFn()) {
      // Pause only: never re-announce here, otherwise two tabs would ping-pong forever.
      this.pauseLocalFn()
      this.onPreemptedFn?.()
    }
  }
}

export const musicTabPlaybackMutex = new TabPlaybackMutex()
