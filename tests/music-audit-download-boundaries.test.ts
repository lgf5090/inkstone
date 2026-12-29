// @vitest-environment node
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  WHOLE_BODY_ALARM_BUDGET_BYTES,
  advanceSlice,
  consumeWholeBody,
} from '../src/worker/music/download-engine'
import { BODY_IDLE_TIMEOUT_MS, forEachBodySlice } from '../src/worker/music/download-body'
import { musicObjectKeyFor } from '../src/worker/music/storage'
import type { MusicDownloadCursor } from '../src/worker/music/download-engine'
import type { MusicDownloadStore } from '../src/worker/music/download-store'
import type { MusicProvider } from '../src/worker/music/providers/types'
import type { MusicSourceResolver } from '../src/worker/music/providers/source'
import type { MusicStore } from '../src/worker/music/store'
import type { MusicTrack } from '../src/shared/music/model'
import { testBindings, testR2Bucket } from './doubles/bindings'

vi.mock('../src/worker/lib/host-guard', () => ({ resolvePublicHost: vi.fn(async () => 'ok') }))

const USER = '0123456789abcdefghjkmnpqrs'
const TRACK = '0123456789abcdefghjkmnpqrt'
const TASK = '0123456789abcdefghjkmnpqrv'

function cursor(overrides: Partial<MusicDownloadCursor> = {}): MusicDownloadCursor {
  return {
    downloadId: TASK,
    trackId: TRACK,
    key: musicObjectKeyFor({ format: 'mp3', userId: USER, trackId: TRACK, quality: 'exhigh', taskId: TASK }),
    uploadId: 'upload-1',
    parts: [],
    offset: 0,
    totalSize: 1024,
    url: 'https://m1.music.126.net/audio.mp3',
    expiresAt: Date.now() + 10 * 60_000,
    format: 'mp3',
    quality: 'exhigh',
    custom: false,
    updatedAt: Date.now(),
    ...overrides,
  }
}

function envWithBucket() {
  const bucket = testR2Bucket()
  return { env: testBindings({} as D1Database, { FILES: bucket }), bucket }
}

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('music download boundaries', () => {
  it('rejects a 206 slice without a matching Content-Range start before uploading', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(new Uint8Array(16), { status: 206 })))
    const { env, bucket } = envWithBucket()
    const downloads = { saveProgress: vi.fn(async () => true) }
    const musicStore = { quotaUsage: vi.fn(async () => ({ bytes: 0 })) }
    const track = { id: TRACK, provider: 'netease', providerId: '42' } as MusicTrack
    const provider = { id: 'netease' } as MusicProvider
    await expect(advanceSlice(
      env,
      downloads as unknown as MusicDownloadStore,
      musicStore as unknown as MusicStore,
      provider,
      track,
      cursor(),
      {} as unknown as MusicSourceResolver,
    ))
      .rejects.toThrow('different byte range')
    expect(bucket.objects.size).toBe(0)
  })

  it('refuses a whole-body response larger than one bounded alarm budget', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(new Uint8Array(4), {
      status: 200,
      headers: { 'content-length': String(WHOLE_BODY_ALARM_BUDGET_BYTES + 1) },
    })))
    const { env, bucket } = envWithBucket()
    const downloads = { saveProgress: vi.fn(async () => true) }
    await expect(consumeWholeBody(env, downloads as unknown as MusicDownloadStore, {} as unknown as MusicStore, cursor(), new Response(new Uint8Array(4), {
      status: 200,
      headers: { 'content-length': String(WHOLE_BODY_ALARM_BUDGET_BYTES + 1) },
    }), WHOLE_BODY_ALARM_BUDGET_BYTES + 1)).rejects.toThrow('resumable large background downloads')
    expect(bucket.objects.size).toBe(0)
  })

  it('keeps reading a slow whole body across the old 60 second deadline and times out only on idle', async () => {
    vi.useFakeTimers()
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        let sent = 0
        const send = () => {
          controller.enqueue(new Uint8Array([sent]))
          sent += 1
          if (sent >= 4) controller.close()
          else setTimeout(send, BODY_IDLE_TIMEOUT_MS - 1_000)
        }
        send()
      },
    })
    let received = 0
    const done = forEachBodySlice(stream, 2, async (bytes) => {
      received += bytes.byteLength
      return true
    })
    await vi.advanceTimersByTimeAsync((BODY_IDLE_TIMEOUT_MS - 1_000) * 3 + 100)
    await expect(done).resolves.toBeUndefined()
    expect(received).toBe(4)
  })

  it('rejects a stalled body after the idle window instead of holding the alarm forever', async () => {
    vi.useFakeTimers()
    const stream = new ReadableStream<Uint8Array>({ start() { /* never enqueues */ } })
    const done = forEachBodySlice(stream, 2, async () => true)
    const assertion = expect(done).rejects.toThrow('stalled mid-download')
    await vi.advanceTimersByTimeAsync(BODY_IDLE_TIMEOUT_MS + 10)
    await assertion
  })

  it('separates concurrent download tasks for the same track and format', () => {
    const first = musicObjectKeyFor({ format: 'flac', userId: USER, trackId: TRACK, quality: 'exhigh', taskId: TASK })
    const second = musicObjectKeyFor({
      format: 'flac', userId: USER, trackId: TRACK, quality: 'exhigh', taskId: '0123456789abcdefghjkmnpqrw',
    })
    expect(first).not.toBe(second)
    expect(first).toContain(`-${TASK}.flac`)
  })
})