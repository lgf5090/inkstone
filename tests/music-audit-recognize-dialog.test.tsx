// @vitest-environment jsdom
import { act, createElement } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { isValidRecognizeFingerprint } from '../src/worker/music/recognize-afp'
import type { MusicRecognizeResponse } from '../src/shared/music/recognize'
import type { MusicTrack } from '../src/shared/music/model'
import { initI18n } from '../src/client/lib/i18n'
import { installTestGlobals, renderElement, type RenderedElement } from '../src/client/lib/test-render'
import { musicApi } from '../src/client/features/music/api'
import { musicText } from '../src/client/features/music/components/labels'
import { SearchPage } from '../src/client/features/music/pages/SearchPage'
import { useMusicPlayer } from '../src/client/features/music/store/player'
import { useMusicLibrary } from '../src/client/features/music/store/library'

const DIALOG_MODULE = '../src/client/features/music/components/RecognizeMusicDialog'

interface FakeProcessor {
  onaudioprocess: ((event: { inputBuffer: { getChannelData(index: number): Float32Array } }) => void) | null
  connect: ReturnType<typeof vi.fn>
  disconnect: ReturnType<typeof vi.fn>
}

function synthMusicFloat(seconds: number, sampleRate: number): Float32Array {
  const length = Math.round(seconds * sampleRate)
  const out = new Float32Array(length)
  const chords = [
    [220, 277.18, 329.63, 440],
    [246.94, 293.66, 369.99, 493.88],
    [261.63, 329.63, 392, 523.25],
    [196, 246.94, 293.66, 392],
  ]
  for (let i = 0; i < length; i += 1) {
    const t = i / sampleRate
    const chord = chords[Math.floor(t) % chords.length]!
    const beatEnv = 0.55 + 0.45 * Math.exp(-((t % 0.25) * 14))
    let value = 0
    for (let v = 0; v < chord.length; v += 1) {
      const f = chord[v]!
      value += Math.sin(2 * Math.PI * f * t + v * 0.3) * (0.16 / (v + 1))
      value += Math.sin(2 * Math.PI * f * 2 * t) * (0.06 / (v + 1))
    }
    out[i] = value * beatEnv
  }
  return out
}

const DECODED_LEFT = synthMusicFloat(12, 48_000)
const DECODED_RIGHT = synthMusicFloat(12, 48_000)
const FAKE_AUDIO_BUFFER = {
  length: DECODED_LEFT.length,
  sampleRate: 48_000,
  numberOfChannels: 2,
  getChannelData: (channel: number) => (channel === 0 ? DECODED_LEFT : DECODED_RIGHT),
}

let contextInstances: FakeAudioContext[] = []

class FakeAudioContext {
  readonly sampleRate: number
  state = 'running'
  readonly destination = { connect: vi.fn(), disconnect: vi.fn() }
  readonly processors: FakeProcessor[] = []
  readonly close = vi.fn(async () => { this.state = 'closed' })
  readonly decodeAudioData = vi.fn(async (_data: ArrayBuffer) => FAKE_AUDIO_BUFFER)

  constructor(options?: { sampleRate?: number }) {
    this.sampleRate = options?.sampleRate ?? 48_000
    contextInstances.push(this)
  }

  createMediaStreamSource(): { connect: ReturnType<typeof vi.fn>; disconnect: ReturnType<typeof vi.fn> } {
    return { connect: vi.fn(), disconnect: vi.fn() }
  }

  createScriptProcessor(): FakeProcessor {
    const processor: FakeProcessor = {
      onaudioprocess: null,
      connect: vi.fn(),
      disconnect: vi.fn(),
    }
    this.processors.push(processor)
    return processor
  }
}

interface FakeTrack {
  kind: string
  readyState: MediaStreamTrackState
  stop: () => void
}

function makeFakeStream(tracks: FakeTrack[]): MediaStream {
  return {
    getTracks: () => tracks as unknown as MediaStreamTrack[],
  } as unknown as MediaStream
}

const candidateTrack: MusicTrack = {
  id: 'track-hit-1',
  provider: 'netease',
  providerId: '9001',
  kind: 'song',
  title: 'Recognized Song',
  artists: [{ id: 'a1', name: 'Recognized Artist' }],
  album: 'Recognized Album',
  albumId: '',
  coverUrl: '',
  coverKey: '',
  durationMs: 214_000,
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

const matchedResponse: MusicRecognizeResponse = {
  matched: true,
  best: { title: 'Recognized Song', artist: 'Recognized Artist', album: 'Recognized Album', cover: '' },
  candidates: [{ source: 'netease', track: candidateTrack, score: 160 }],
  durationMs: 214_000,
}

const noMatchResponse: MusicRecognizeResponse = {
  matched: false,
  best: null,
  candidates: [],
  durationMs: 0,
}

let rendered: RenderedElement | null = null
let recognizeSpy: ReturnType<typeof vi.fn>
let initialQueue: ReturnType<typeof useMusicPlayer.getState>['queue']

function setMediaDevices(value: unknown): void {
  Object.defineProperty(navigator, 'mediaDevices', { value, configurable: true })
}

function allButtons(): HTMLButtonElement[] {
  return [...document.body.querySelectorAll<HTMLButtonElement>('button')]
}

function clickButton(text: string, partial = false): void {
  const button = allButtons().find((el) => {
    const label = (el.textContent ?? '').trim()
    return partial ? label.includes(text) : label === text
  })
  expect(button, `button ${text}`).toBeTruthy()
  act(() => button!.click())
}

async function flush(): Promise<void> {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0))
  })
}

async function feedMic(seconds = 12): Promise<void> {
  const ctx = contextInstances[contextInstances.length - 1]
  expect(ctx, 'microphone AudioContext created').toBeTruthy()
  const processor = ctx!.processors[0]
  expect(processor).toBeTruthy()
  const totalSamples = Math.ceil(seconds * ctx!.sampleRate) + 4096
  const music = synthMusicFloat(totalSamples / ctx!.sampleRate, ctx!.sampleRate)
  await act(async () => {
    for (let offset = 0; offset + 4096 <= music.length; offset += 4096) {
      const chunk = music.slice(offset, offset + 4096)
      processor!.onaudioprocess?.({ inputBuffer: { getChannelData: () => chunk } })
    }
  })
  await flush()
}

beforeEach(async () => {
  installTestGlobals()
  await initI18n()
  contextInstances = []
  initialQueue = useMusicPlayer.getState().queue
  useMusicPlayer.setState({ queue: { ...initialQueue, tracks: [], index: 0 }, status: 'idle' })
  vi.stubGlobal('AudioContext', FakeAudioContext)
  recognizeSpy = vi.fn(async () => matchedResponse)
  ;(musicApi as unknown as Record<string, unknown>).recognizeAudio = recognizeSpy
  vi.spyOn(musicApi, 'hot').mockResolvedValue({ items: [] } as never)
  vi.spyOn(musicApi, 'providers').mockResolvedValue({ items: [] } as never)
  vi.spyOn(useMusicPlayer.getState(), 'playTrack').mockResolvedValue(true)
  vi.spyOn(useMusicLibrary.getState(), 'toggleFavorite').mockResolvedValue(true)
})

afterEach(() => {
  act(() => rendered?.unmount())
  rendered = null
  useMusicPlayer.setState({ queue: initialQueue, status: 'idle' })
  vi.restoreAllMocks()
  delete (musicApi as unknown as Record<string, unknown>).recognizeAudio
  vi.unstubAllGlobals()
  document.body.innerHTML = ''
})

describe('P1-40 song recognition user-reachable closed loop', () => {
  it('SearchPage entry opens the dialog and completes microphone capture -> fingerprint -> results -> play', async () => {
    await import(DIALOG_MODULE)
    rendered = renderElement(createElement(SearchPage, { query: '' }))
    await flush()

    expect(recognizeSpy).not.toHaveBeenCalled()
    const entryLabel = musicText('music.recognize.open')
    clickButton(entryLabel, true)
    await flush()

    expect(document.body.querySelector('[role="dialog"]')).not.toBeNull()
    expect(useMusicPlayer.getState().playTrack).not.toHaveBeenCalled()

    // Opening the dialog alone never touches the microphone.
    const tracks: FakeTrack[] = []
    const trackObj: FakeTrack = { kind: 'audio', readyState: 'live', stop: () => { trackObj.readyState = 'ended' } }
    tracks.push(trackObj)
    const getUserMedia = vi.fn(async () => makeFakeStream(tracks))
    setMediaDevices({ getUserMedia })
    expect(getUserMedia).toHaveBeenCalledTimes(0)

    clickButton(musicText('music.recognize.mic'))
    await flush()
    expect(getUserMedia).toHaveBeenCalledTimes(1)

    await feedMic(12)
    expect(trackObj.readyState).toBe('ended')
    expect(recognizeSpy).toHaveBeenCalledTimes(1)
    const input = recognizeSpy.mock.calls[0]![0] as { fingerprint: string; durationMs: number }
    expect(isValidRecognizeFingerprint(input.fingerprint)).toBe(true)
    expect(input.durationMs).toBeGreaterThan(0)

    // Result title and artist appear; Play hands the track snapshot to the player store.
    expect(document.body.textContent).toContain('Recognized Song')
    expect(document.body.textContent).toContain('Recognized Artist')
    clickButton(musicText('music.recognize.play'))
    expect(useMusicPlayer.getState().playTrack).toHaveBeenCalledWith(candidateTrack)
  })

  it('cancel and unmount both release microphone tracks and close AudioContext without uploading', async () => {
    const { RecognizeMusicDialog } = await import(DIALOG_MODULE)
    const tracks: FakeTrack[] = []
    const trackObj: FakeTrack = { kind: 'audio', readyState: 'live', stop: () => { trackObj.readyState = 'ended' } }
    tracks.push(trackObj)
    const getUserMedia = vi.fn(async () => makeFakeStream(tracks))
    setMediaDevices({ getUserMedia })

    rendered = renderElement(createElement(RecognizeMusicDialog, { open: true, onClose: vi.fn() }))
    await flush()
    expect(getUserMedia).toHaveBeenCalledTimes(0)

    clickButton(musicText('music.recognize.mic'))
    await flush()
    expect(getUserMedia).toHaveBeenCalledTimes(1)
    expect(document.body.querySelector('[role="status"]')).not.toBeNull()

    // Feed a partial buffer, then cancel: no upload may happen and mic is released.
    const ctx = contextInstances[0]!
    const partial = synthMusicFloat(2, ctx.sampleRate)
    await act(async () => {
      ctx.processors[0]!.onaudioprocess?.({ inputBuffer: { getChannelData: () => partial } })
    })
    clickButton(musicText('music.recognize.cancel'))
    await flush()
    expect(trackObj.readyState).toBe('ended')
    expect(ctx.state).toBe('closed')
    expect(recognizeSpy).not.toHaveBeenCalled()

    // Unmount mid-capture releases the next stream too.
    const track2: FakeTrack = { kind: 'audio', readyState: 'live', stop: () => { track2.readyState = 'ended' } }
    getUserMedia.mockResolvedValueOnce(makeFakeStream([track2]))
    clickButton(musicText('music.recognize.mic'))
    await flush()
    act(() => rendered?.unmount())
    rendered = null
    expect(track2.readyState).toBe('ended')
    expect(recognizeSpy).not.toHaveBeenCalled()
  })

  it('shows an accessible permission-denied alert when getUserMedia rejects with NotAllowedError', async () => {
    const { RecognizeMusicDialog } = await import(DIALOG_MODULE)
    const denied = new DOMException('Permission denied', 'NotAllowedError')
    const getUserMedia = vi.fn(async () => { throw denied })
    setMediaDevices({ getUserMedia })

    rendered = renderElement(createElement(RecognizeMusicDialog, { open: true, onClose: vi.fn() }))
    await flush()
    clickButton(musicText('music.recognize.mic'))
    await flush()

    const alert = document.body.querySelector('[role="alert"]')
    expect(alert).not.toBeNull()
    expect(alert!.textContent).toContain(musicText('music.recognize.error.mic_denied'))
    expect(recognizeSpy).not.toHaveBeenCalled()

    // Missing browser mediaDevices support is also a readable error, never an uncaught throw.
    setMediaDevices(undefined)
    clickButton(musicText('music.recognize.retry'))
    await flush()
    clickButton(musicText('music.recognize.mic'))
    await flush()
    expect(document.body.querySelector('[role="alert"]')).not.toBeNull()
  })

  it('supports favorite on candidates and shows a friendly empty state on no match', async () => {
    const { RecognizeMusicDialog } = await import(DIALOG_MODULE)
    recognizeSpy.mockResolvedValueOnce(matchedResponse)
    setMediaDevices(undefined)
    rendered = renderElement(createElement(RecognizeMusicDialog, { open: true, onClose: vi.fn() }))
    await flush()

    // File path runs decode -> real resample -> real AFP -> recognizeAudio.
    const fileInput = document.body.querySelector<HTMLInputElement>('input[type="file"]')
    expect(fileInput).not.toBeNull()
    const file = new File([new Uint8Array(2048)], 'clip.wav', { type: 'audio/wav' })
    await act(async () => {
      Object.defineProperty(fileInput!, 'files', { value: [file], configurable: true })
      fileInput!.dispatchEvent(new Event('change', { bubbles: true }))
    })
    await flush()

    expect(recognizeSpy).toHaveBeenCalledTimes(1)
    clickButton(musicText('music.recognize.favorite'))
    await flush()
    expect(useMusicLibrary.getState().toggleFavorite).toHaveBeenCalledWith(candidateTrack)

    // A follow-up no-match result renders the empty message rather than an error or stale track.
    recognizeSpy.mockResolvedValueOnce(noMatchResponse)
    const input2 = document.body.querySelector<HTMLInputElement>('input[type="file"]')!
    await act(async () => {
      Object.defineProperty(input2, 'files', { value: [file], configurable: true })
      input2.dispatchEvent(new Event('change', { bubbles: true }))
    })
    await flush()
    expect(document.body.textContent).toContain(musicText('music.recognize.no_match'))
    expect(document.body.querySelector('[role="alert"]')).toBeNull()
  })

  it('identifies the current playing track from its stream URL and surfaces stream read failures', async () => {
    const { RecognizeMusicDialog } = await import(DIALOG_MODULE)
    useMusicPlayer.setState({ queue: { ...useMusicPlayer.getState().queue, tracks: [candidateTrack], index: 0 } })
    const streamFetch = vi.fn(async () => new Response(new Uint8Array(4096), { status: 200 }))
    vi.stubGlobal('fetch', streamFetch)

    rendered = renderElement(createElement(RecognizeMusicDialog, { open: true, onClose: vi.fn() }))
    await flush()
    clickButton(musicText('music.recognize.current'))
    await flush()

    expect(streamFetch).toHaveBeenCalled()
    expect(recognizeSpy).toHaveBeenCalledTimes(1)
    const input = recognizeSpy.mock.calls[0]![0] as { fingerprint: string }
    expect(isValidRecognizeFingerprint(input.fingerprint)).toBe(true)

    // A failing stream fetch shows a readable alert instead of rejecting unhandled.
    streamFetch.mockRejectedValueOnce(new Error('network down'))
    clickButton(musicText('music.recognize.current'))
    await flush()
    expect(document.body.querySelector('[role="alert"]')).not.toBeNull()
  })
})
