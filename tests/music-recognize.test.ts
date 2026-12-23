import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  normalizeRecognizeText,
  recognizeMatchScore,
  recognizeQueryFor,
} from '../src/shared/music/recognize'
import {
  MusicRecognizeError,
  isValidRecognizeFingerprint,
  parseRecognizeUpstream,
  recognizeBucketSec,
  requestNeteaseRecognition,
  recognitionEnabled,
} from '../src/worker/music/recognize-afp'
import type { Env } from '../src/worker/env'

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('music recognition matching', () => {
  it('normalizes bracketed qualifiers and prefers originals over covers', () => {
    expect(normalizeRecognizeText('七里香 (Live)【伴奏】')).toBe('七里香')
    const original = recognizeMatchScore('七里香', '周杰伦', '七里香', '周杰伦')
    const cover = recognizeMatchScore('七里香', '周杰伦', '七里香 (DJ翻唱版)', '某主播')
    expect(original).toBeGreaterThan(cover + 80)
  })

  it('builds a clean primary query and matching artist tokens', () => {
    expect(recognizeQueryFor({ title: '十年 (Live)', artist: '陈奕迅 / 王菲', album: '', cover: '' })).toEqual({
      query: '十年 陈奕迅',
      fallback: '十年',
    })
    expect(recognizeMatchScore('Hello', 'Ed Sheeran', 'Hello', 'Ed Sheeran, Beyoncé')).toBe(150)
  })

  it('maps durations to supported buckets and validates payloads', () => {
    expect(recognizeBucketSec(8000)).toBe(9)
    expect(recognizeBucketSec(1900)).toBe(2)
    expect(recognizeBucketSec(0)).toBeNull()
    expect(isValidRecognizeFingerprint('A'.repeat(64))).toBe(true)
    expect(isValidRecognizeFingerprint('not-base64!'.repeat(8))).toBe(false)
    expect(isValidRecognizeFingerprint('A'.repeat(60))).toBe(false)
    expect(recognitionEnabled({} as Env)).toBe(true)
    expect(recognitionEnabled({ MUSIC_ENABLE_RECOGNITION: '0' } as Env)).toBe(false)
    expect(recognitionEnabled({ MUSIC_ENABLE_RECOGNITION: 'true' } as Env)).toBe(true)
  })

  it('parses an upstream hit including https cover and direct id', () => {
    const hit = parseRecognizeUpstream({
      code: 200,
      data: {
        result: [{
          song: {
            id: 123,
            name: ' 七里香 ',
            duration: 299000,
            artists: [{ name: '周杰伦' }, { name: '费玉清' }],
            album: { name: '七里香', picUrl: 'http://p1.music.126.net/a.jpg' },
          },
        }],
      },
    })
    expect(hit).toEqual({
      meta: { title: '七里香', artist: '周杰伦 / 费玉清', album: '七里香', cover: 'https://p1.music.126.net/a.jpg' },
      directId: '123',
      durationMs: 299000,
    })
    expect(parseRecognizeUpstream({ code: 200, data: { result: [] } })).toBeNull()
    expect(() => parseRecognizeUpstream({ code: 500 })).toThrow(MusicRecognizeError)
  })

  it('posts the fingerprint form and maps transport failures', async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify({ code: 200, data: { result: [] } }), { status: 200 }))
    vi.stubGlobal('fetch', fetchMock)
    const fingerprint = `${'A'.repeat(60)}+/==`.slice(0, 64).replace(/=+$/, '')
    const hit = await requestNeteaseRecognition(fingerprint, 6)
    expect(hit).toBeNull()
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit]
    expect(url).toBe('https://interface.music.163.com/api/music/audio/match')
    const body = String(init.body)
    expect(body).toContain('algorithmCode=shazam_v2')
    expect(body).toContain('duration=6')
    expect(body).toContain(`rawdata=${encodeURIComponent(fingerprint).replace(/[!'()*\-_.~]/g, (ch) => `%${ch.charCodeAt(0).toString(16).toUpperCase().padStart(2, '0')}`)}`)
    expect(body).toContain('decrypt=1')
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('timeout')))
    await expect(requestNeteaseRecognition(fingerprint, 6)).rejects.toMatchObject({ code: 'upstream_failed' })
  })
})