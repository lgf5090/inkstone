// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { MusicTrack } from '../src/shared/music/model'
import {
  OfflineStorageError,
  offlineKey,
  offlineUsage,
  saveOfflineTrackFromStream,
  validateOfflineBlob,
} from '../src/client/features/music/offline/store'

const track: MusicTrack = {
  id: 'track-1', provider: 'upload', providerId: 'track-1', kind: 'song', title: 'Offline song',
  artists: [{ id: 'artist', name: 'Artist' }], album: '', albumId: '', coverUrl: '', coverKey: '',
  durationMs: 60_000, format: 'wav', bitrate: null, size: 44, sha256: '', r2Key: 'track.wav',
  source: 'upload', sourceQuality: '', createdAt: 0, updatedAt: 1,
}

function wavHeader(): Blob {
  const bytes = new Uint8Array(16)
  bytes.set([82, 73, 70, 70, 0, 0, 0, 0, 87, 65, 86, 69])
  return new Blob([bytes], { type: 'audio/wav' })
}

beforeEach(() => {
  vi.stubGlobal('navigator', { onLine: true })
})

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('offline music storage boundaries', () => {
  it('isolates accounts and sums only metadata sizes', () => {
    expect(offlineKey('user-a', 'track-1')).not.toBe(offlineKey('user-b', 'track-1'))
    expect(() => offlineKey('', 'track-1')).toThrow(OfflineStorageError)
    expect(offlineUsage([
      { key: 'a', userId: 'a', trackId: '1', track, mime: 'audio/wav', size: 10, sha256: '', savedAt: 1, lastPlayedAt: 0, pinned: false },
      { key: 'b', userId: 'a', trackId: '2', track, mime: 'audio/wav', size: 20, sha256: '', savedAt: 1, lastPlayedAt: 0, pinned: false },
    ])).toBe(30)
  })

  it('accepts an audio signature and rejects HTML disguised as audio', async () => {
    await expect(validateOfflineBlob(wavHeader(), 'audio/wav')).resolves.toBeUndefined()
    await expect(validateOfflineBlob(new Blob(['<html>not audio</html>'], { type: 'audio/wav' }), 'audio/wav'))
      .rejects.toMatchObject({ code: 'invalid' })
  })

  it('refuses preview clips before reading the response body', async () => {
    const fetchMock = vi.fn(async () => new Response(wavHeader(), {
      status: 200,
      headers: { 'content-type': 'audio/wav', 'x-music-free-trial': '1' },
    }))
    vi.stubGlobal('fetch', fetchMock)
    await expect(saveOfflineTrackFromStream('user-a', track, '/api/music/media/stream/track-1', 1_000))
      .rejects.toMatchObject({ code: 'preview' })
  })

  it('rejects declared and streamed sizes that exceed the local limit', async () => {
    const declared = vi.fn(async () => new Response(wavHeader(), {
      status: 200,
      headers: { 'content-type': 'audio/wav', 'content-length': '2000' },
    }))
    vi.stubGlobal('fetch', declared)
    await expect(saveOfflineTrackFromStream('user-a', track, '/api/music/media/stream/track-1', 1_000))
      .rejects.toMatchObject({ code: 'quota' })

    const streamed = vi.fn(async () => new Response(new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new Uint8Array(2_000))
        controller.close()
      },
    }), { status: 200, headers: { 'content-type': 'audio/wav' } }))
    vi.stubGlobal('fetch', streamed)
    await expect(saveOfflineTrackFromStream('user-a', track, '/api/music/media/stream/track-1', 1_000))
      .rejects.toMatchObject({ code: 'quota' })
  })
})
