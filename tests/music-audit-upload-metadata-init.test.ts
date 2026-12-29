import { DatabaseSync } from 'node:sqlite'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { parseBlob } from 'music-metadata'
import { SCHEMA_STATEMENTS } from '../src/worker/db/schema'
import { sanitizeUploadMetadata } from '../src/worker/music/metadata'
import { MusicStore } from '../src/worker/music/store'
import { startMusicUpload, uploadMusicPart, completeMusicUpload } from '../src/worker/music/upload-store'
import type { MusicTrack, MusicUpload } from '../src/shared/music/model'
import type { Env } from '../src/worker/env'
import { initI18n } from '../src/client/lib/i18n'
import { installTestGlobals } from '../src/client/lib/test-render'
import { musicApi } from '../src/client/features/music/api'
import { useMusicLibrary } from '../src/client/features/music/store/library'
import { useMusicUploads } from '../src/client/features/music/store/uploads'
import { useMusicCloudUploads } from '../src/client/features/music/store/cloud-uploads'
import * as playerRuntime from '../src/client/features/music/player/runtime'
import { normalizationGainFrom, NORMALIZATION_PREAMP_DB } from '../src/client/features/music/player/runtime'
import { testBindings, testR2Bucket } from './doubles/bindings'
import { makeD1 } from './doubles/d1-sqlite'

vi.mock('music-metadata', () => ({ parseBlob: vi.fn() }))

const TAGGED_PARSED = {
  common: {
    title: 'Moonlight',
    artist: 'Track Artist',
    album: 'Symphony',
    albumartist: '  Classical Ensemble  ',
    replaygain_track_gain: { dB: -6.5, ratio: 0.473 },
    replaygain_track_peak: { dB: -0.2, ratio: 0.977 },
  },
  format: { duration: 120, bitrate: 900_000, container: 'flac' },
}

function ensureAlbumArtistColumn(sqlite: DatabaseSync): void {
  const columns = sqlite.prepare('PRAGMA table_info(music_track)').all() as Array<{ name: string }>
  if (!columns.some((column) => column.name === 'album_artist')) {
    sqlite.exec(`ALTER TABLE music_track ADD COLUMN album_artist TEXT NOT NULL DEFAULT ''`)
  }
}

function fakeTrack(id = 'up-loud'): MusicTrack {
  return {
    id, provider: 'upload', providerId: id, kind: 'song', title: 'Moonlight',
    artists: [{ id: '', name: 'Track Artist' }], album: 'Symphony', albumId: '', coverUrl: '', coverKey: '',
    durationMs: 120_000, format: 'flac', bitrate: 900_000, size: 64, sha256: '',
    r2Key: `music/flac/user/${id}.flac`, source: 'upload', sourceQuality: 'lossless', createdAt: 1, updatedAt: 1,
  }
}

function fakeUpload(id = 'up-loud'): MusicUpload {
  return {
    id, filename: 'moonlight.flac', mime: 'audio/flac', size: 64, format: 'flac', status: 'completed',
    r2Key: `music/flac/user/${id}.flac`, trackId: id, coverKey: null, error: '', createdAt: 1, updatedAt: 1,
  }
}

async function flush(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 0))
}

beforeEach(async () => {
  installTestGlobals()
  await initI18n()
  useMusicUploads.getState().reset()
  useMusicLibrary.setState({ uploads: [] })
  useMusicCloudUploads.setState({ tasks: [], revision: 0 })
  vi.mocked(parseBlob).mockReset()
  vi.mocked(parseBlob).mockResolvedValue(TAGGED_PARSED as unknown as Awaited<ReturnType<typeof parseBlob>>)
})

afterEach(() => {
  useMusicUploads.getState().reset()
  useMusicCloudUploads.setState({ tasks: [], revision: 0 })
  vi.restoreAllMocks()
})

describe('upload init metadata contract (P1-12)', () => {
  it('local upload queue sends loudness tags and albumArtist from parsed metadata and server keeps them', async () => {
    vi.spyOn(musicApi, 'drive').mockRejectedValue(new Error('offline'))
    const initSpy = vi.spyOn(musicApi, 'initUpload').mockResolvedValue({
      uploadId: 'up-loud', partSize: 64, uploadedParts: [],
    })
    vi.spyOn(musicApi, 'uploadPart').mockResolvedValue({ partNumber: 1, etag: 'e1' })
    vi.spyOn(musicApi, 'completeUpload').mockResolvedValue({ track: fakeTrack(), upload: fakeUpload() })

    const file = new File([new Uint8Array(64)], 'moonlight.flac', { type: 'audio/flac' })
    await useMusicUploads.getState().addFiles([file], [])
    for (let i = 0; i < 20 && useMusicUploads.getState().items[0]?.status !== 'ready'; i += 1) await flush()
    const itemId = useMusicUploads.getState().items[0]!.id
    await useMusicUploads.getState().uploadItem(itemId)

    expect(useMusicUploads.getState().items[0]?.status).toBe('done')
    expect(initSpy).toHaveBeenCalledTimes(1)
    const wire = initSpy.mock.calls[0]![0].metadata as Record<string, unknown>
    expect(wire).toMatchObject({
      gainDb: -6.5, peak: 0.977, loudnessSource: 'replaygain', albumArtist: 'Classical Ensemble',
    })

    const clean = sanitizeUploadMetadata(wire, 'fallback')
    expect(clean).toMatchObject({
      gainDb: -6.5, peak: 0.977, loudnessSource: 'replaygain', albumArtist: 'Classical Ensemble',
    })
  })

  it('cloud R2 upload init sends loudness tags and albumArtist', async () => {
    const initSpy = vi.spyOn(musicApi, 'initUpload').mockResolvedValue({
      uploadId: 'cloud-1', partSize: 64, uploadedParts: [],
    })
    vi.spyOn(musicApi, 'uploadPart').mockResolvedValue({ partNumber: 1, etag: 'e1' })
    vi.spyOn(musicApi, 'completeUpload').mockResolvedValue({ track: fakeTrack('cloud-1'), upload: fakeUpload('cloud-1') })

    const file = new File([new Uint8Array(64)], 'cloud-moonlight.flac', { type: 'audio/flac' })
    useMusicCloudUploads.getState().addFiles([file], { kind: 'r2' })
    for (let i = 0; i < 30 && useMusicCloudUploads.getState().tasks[0]?.status !== 'done'; i += 1) await flush()

    expect(useMusicCloudUploads.getState().tasks[0]?.status).toBe('done')
    expect(initSpy).toHaveBeenCalledTimes(1)
    const wire = initSpy.mock.calls[0]![0].metadata as Record<string, unknown>
    expect(wire).toMatchObject({
      gainDb: -6.5, peak: 0.977, loudnessSource: 'replaygain', albumArtist: 'Classical Ensemble',
    })
  })

  it('shared buildUploadInitMetadata whitelists fields and clamps non-finite values', async () => {
    const sharedModulePath = '../src/shared/music/' + 'upload-metadata'
    const { buildUploadInitMetadata } = await import(/* @vite-ignore */ sharedModulePath)
    const built = buildUploadInitMetadata({
      title: '  Title  ', artists: [' A ', 'A', 'B'], album: ' Album ', albumArtist: ' Artist A ',
      durationMs: 5_000, bitrate: 320_000, gainDb: 999, peak: Number.NaN, loudnessSource: 'bogus', lyrics: ' l ',
      tlyric: ' t ', unexpectedField: 'must not leak',
    } as Record<string, unknown>)
    expect(built).toEqual({
      title: 'Title', artists: ['A', 'B'], album: 'Album', albumArtist: 'Artist A',
      durationMs: 5_000, bitrate: 320_000, gainDb: 60, peak: 0, loudnessSource: null, lyrics: 'l', tlyric: 't',
    })
  })

  it('persists album_artist and loudness columns through upsertTrack insert/update and upload completion batch', async () => {
    const sqlite = new DatabaseSync(':memory:')
    try {
      for (const statement of SCHEMA_STATEMENTS) sqlite.exec(statement)
      ensureAlbumArtistColumn(sqlite)
      const owner = 'a'.repeat(26)
      const db = makeD1(sqlite)
      const store = new MusicStore(db, owner)

      const inserted = await store.upsertTrack({
        id: 'track-aa', provider: 'upload', providerId: 'track-aa', title: 'T1',
        album: 'Sym', albumArtist: 'Original Album Artist', format: 'flac',
        gainDb: -6.5, peak: 0.977, loudnessSource: 'replaygain',
      })
      expect(inserted.albumArtist).toBe('Original Album Artist')
      const row = sqlite.prepare('SELECT album_artist, gain_db, peak, loudness_source FROM music_track WHERE id = ?')
        .get(inserted.id) as Record<string, unknown>
      expect(row).toEqual({
        album_artist: 'Original Album Artist', gain_db: -6.5, peak: 0.977, loudness_source: 'replaygain',
      })

      const updated = await store.upsertTrack({
        provider: 'upload', providerId: 'track-aa', title: 'T2', albumArtist: 'Changed Album Artist',
      })
      expect(updated.albumArtist).toBe('Changed Album Artist')
      expect((await store.getTrack(inserted.id))?.albumArtist).toBe('Changed Album Artist')

      // End-to-end multipart completion must also write album_artist via the statement factory.
      const env = testBindings(db, { FILES: testR2Bucket() })
      const mp3 = new Uint8Array([0x49, 0x44, 0x33, 0x04, 0, 0, 0, 0, 0, 0])
      const init = await startMusicUpload(env, owner, {
        filename: 'batch.mp3', mime: 'audio/mpeg', size: mp3.byteLength, format: 'mp3',
        metadata: { title: 'Batch', albumArtist: 'Batch AA', gainDb: -3, peak: 0.5, loudnessSource: 'r128' },
      })
      await uploadMusicPart(env, owner, init.uploadId, 1, mp3)
      const completion = await completeMusicUpload(env, owner, init.uploadId)
      expect(completion.track.albumArtist).toBe('Batch AA')
      expect(completion.track.gainDb).toBe(-3)
      expect(completion.track.loudnessSource).toBe('r128')
    } finally {
      sqlite.close()
    }
  })

  it('shares one normalization formula between load-time and toggle-time paths', async () => {
    const normalizationGainFor = (playerRuntime as unknown as {
      normalizationGainFor?: (loudness: { gainDb: number; peak: number; loudnessSource?: string | null }, enabled: boolean) => number
    }).normalizationGainFor
    const loudness = { gainDb: -6.5, peak: 0.977, loudnessSource: 'replaygain' }

    if (!normalizationGainFor) throw new Error('normalizationGainFor is not exported from player runtime')
    const loadGain = normalizationGainFor(loudness, true)
    expect(loadGain).toBeCloseTo(normalizationGainFrom(loudness.gainDb, loudness.peak, 0), 8)
    expect(loadGain).not.toBeCloseTo(normalizationGainFrom(loudness.gainDb, loudness.peak), 4)
    expect(normalizationGainFor(loudness, false)).toBe(1)

    const untagged = { gainDb: -2, peak: 0.5, loudnessSource: null }
    expect(normalizationGainFor(untagged, true))
      .toBeCloseTo(normalizationGainFrom(-2, 0.5, NORMALIZATION_PREAMP_DB), 8)
    // Peak guard prevents clipping when a loud boost would push peak past full scale.
    expect(normalizationGainFor({ gainDb: 12, peak: 0.8, loudnessSource: 'replaygain' }, true)).toBeCloseTo(1.25, 8)
  })
})
