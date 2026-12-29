import { Hono } from 'hono'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { buildAfpFingerprint } from '../src/shared/music/afp'
import {
  isValidRecognizeFingerprint,
  recognizeBucketSec,
} from '../src/worker/music/recognize-afp'
import { musicRoutes } from '../src/worker/routes/music'
import { musicApi } from '../src/client/features/music/api'
import { errorResponse } from '../src/worker/lib/errors'
import type { AppBindings } from '../src/worker/env'
import { testBindings, testD1 } from './doubles/bindings'

/** Deterministic multi-voice progression with beat envelopes so AFP finds real spectral peaks. */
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
      const f = chord[v]! * (1 + 0.004 * Math.sin(2 * Math.PI * 0.7 * t + v))
      value += Math.sin(2 * Math.PI * f * t + v * 0.3) * (0.16 / (v + 1))
      value += Math.sin(2 * Math.PI * f * 2 * t) * (0.06 / (v + 1))
    }
    out[i] = value * beatEnv
  }
  return out
}

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

const PIPELINE_MODULE = '../src/client/features/music/player/recognize'

describe('P1-40 recognition sample pipeline and server contract', () => {
  it('resamples linearly to mono 16kHz Int16 with stereo downmix and clamping', async () => {
    const { resampleToMono16k, TARGET_SAMPLE_RATE } = await import(PIPELINE_MODULE)
    expect(TARGET_SAMPLE_RATE).toBe(16_000)

    // Identity rate only quantizes float [-1, 1] to Int16.
    const identity = resampleToMono16k(new Float32Array([0, 1, -1, 0.5, 2, -2]), 16_000)
    expect(Array.from(identity)).toEqual([0, 32_767, -32_767, 16_384, 32_767, -32_768])

    // 32 kHz -> 16 kHz linear interpolation lands on even indices.
    const decimated = resampleToMono16k(new Float32Array([0.1, 0.2, 0.3, 0.4, 0.5]), 32_000)
    expect(Array.from(decimated)).toEqual([0.1, 0.3, 0.5].map((v) => Math.round(v * 32_767)))

    // 24 kHz -> 16 kHz (ratio 1.5) hits half-way linear midpoints.
    const interpolated = resampleToMono16k(new Float32Array([0, 0.5, 1, 0.5, 0]), 24_000)
    expect(Array.from(interpolated)).toEqual([0, 0.75, 0.5].map((v) => Math.round(v * 32_767)))

    // Two opposite channels average to silence.
    const stereo = resampleToMono16k([
      new Float32Array([0.5, 0.5, 0.5]),
      new Float32Array([-0.5, -0.5, -0.5]),
    ], 16_000)
    expect(Array.from(stereo)).toEqual([0, 0, 0])

    // 44.1 kHz one-second sine downsamples to 16,000 samples without NaN or clipping spikes.
    const src = synthMusicFloat(1, 44_100)
    const resampled = resampleToMono16k(src, 44_100)
    expect(resampled.length).toBe(16_000)
    for (const sample of resampled) {
      expect(Number.isInteger(sample)).toBe(true)
      expect(sample).toBeGreaterThanOrEqual(-32_768)
      expect(sample).toBeLessThanOrEqual(32_767)
    }
  })

  it('produces a fingerprint accepted by isValidRecognizeFingerprint and recognizeBucketSec via resample', async () => {
    const { resampleToMono16k, fingerprintFromMonoSamples } = await import(PIPELINE_MODULE)
    const source = synthMusicFloat(12, 44_100)
    const pcm16 = resampleToMono16k(source, 44_100)
    const direct = buildAfpFingerprint(pcm16)
    const built = fingerprintFromMonoSamples(pcm16)
    expect(built.fingerprint).toBe(direct.fingerprint)
    expect(built.bucketSec).toBe(direct.bucketSec)
    expect(built.durationMs).toBeGreaterThan(0)
    expect(isValidRecognizeFingerprint(built.fingerprint)).toBe(true)
    expect(recognizeBucketSec(built.durationMs)).toBe(built.bucketSec)
  })

  it('calls musicApi.recognizeAudio and passes the real /recognize route validation end to end', async () => {
    const { resampleToMono16k, fingerprintFromMonoSamples } = await import(PIPELINE_MODULE)
    const pcm16 = resampleToMono16k(synthMusicFloat(12, 48_000), 48_000)
    const built = fingerprintFromMonoSamples(pcm16)

    const app = new Hono<AppBindings>()
    app.onError((err, c) => errorResponse(c, err))
    app.use('/api/music/*', async (c, next) => {
      c.set('userId', 'recognize-user')
      await next()
    })
    app.route('/api/music', musicRoutes)
    const env = testBindings(testD1())

    const localBodies: Array<Record<string, unknown>> = []
    let upstreamUrl = ''
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const raw = typeof input === 'string' || input instanceof URL ? String(input) : input.url
      const url = new URL(raw, 'http://localhost')
      if (url.hostname === 'interface.music.163.com') {
        upstreamUrl = url.toString()
        expect(String(init?.body)).toContain('algorithmCode=shazam_v2')
        return Response.json({ code: 200, data: { result: [] } })
      }
      localBodies.push(JSON.parse(String(init?.body)) as Record<string, unknown>)
      return app.fetch(new Request(url.toString(), init), env)
    }))

    const response = await musicApi.recognizeAudio({ fingerprint: built.fingerprint, durationMs: built.durationMs })
    expect(response).toEqual({ matched: false, best: null, candidates: [], durationMs: 0 })
    expect(localBodies).toHaveLength(1)
    expect(isValidRecognizeFingerprint(String(localBodies[0]!.fingerprint))).toBe(true)
    expect(recognizeBucketSec(Number(localBodies[0]!.durationMs))).not.toBeNull()
    expect(upstreamUrl).toBe('https://interface.music.163.com/api/music/audio/match')
  })
})
