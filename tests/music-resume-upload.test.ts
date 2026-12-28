// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { MUSIC_LIMITS } from '../src/shared/music/constants'
import type { MusicTrack, MusicUpload } from '../src/shared/music/model'
import { initI18n } from '../src/client/lib/i18n'
import { installTestGlobals } from '../src/client/lib/test-render'
import { musicApi } from '../src/client/features/music/api'
import { useMusicLibrary } from '../src/client/features/music/store/library'
import { useMusicUploads } from '../src/client/features/music/store/uploads'

vi.mock('../src/client/features/music/upload-metadata', () => ({
  parseUploadMetadata: vi.fn(async (file: File) => ({
    ok: true,
    data: {
      title: file.name,
      artists: ['Artist'],
      album: 'Album',
      durationMs: 200_000,
      format: 'flac',
      bitrate: 800_000,
      cover: null,
      lyrics: '',
    },
  })),
}))

function track(): MusicTrack {
  return {
    id: 'track-resumed',
    provider: 'upload',
    providerId: 'track-resumed',
    kind: 'song',
    title: 'Resumed song',
    artists: [{ id: '', name: 'Artist' }],
    album: 'Album',
    albumId: '',
    coverUrl: '',
    coverKey: '',
    durationMs: 200_000,
    format: 'flac',
    bitrate: 800_000,
    size: 100,
    sha256: '',
    r2Key: 'music/flac/user-1/track-resumed.flac',
    source: 'upload',
    sourceQuality: 'lossless',
    createdAt: 0,
    updatedAt: 0,
  }
}

function upload(id: string, status: MusicUpload['status']): MusicUpload {
  return {
    id,
    filename: 'big.flac',
    mime: 'audio/flac',
    size: 10 * MUSIC_LIMITS.uploadPartBytes,
    format: 'flac',
    status,
    r2Key: 'music/flac/user-1/track-resumed.flac',
    trackId: status === 'completed' ? 'track-resumed' : null,
    coverKey: null,
    error: '',
    createdAt: 0,
    updatedAt: 0,
  }
}

async function flush(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 0))
  await Promise.resolve()
}

beforeEach(async () => {
  installTestGlobals()
  await initI18n()
  useMusicLibrary.setState({ uploads: [] })
  useMusicUploads.getState().reset()
  vi.spyOn(musicApi, 'drive').mockRejectedValue(new Error('offline'))
})

afterEach(() => {
  useMusicUploads.getState().reset()
  vi.restoreAllMocks()
})

describe('multipart resume with resumeUploadId', () => {
  it('after 4 of 10 parts were uploaded and local queue state was rebuilt, requests only parts 5-10 and completes', async () => {
    const partSize = MUSIC_LIMITS.uploadPartBytes
    const file = new File([new Uint8Array(128)], 'big.flac', { type: 'audio/flac', lastModified: 100 })
    const baseSlice = file.slice.bind(file)
    Object.defineProperty(file, 'size', { value: partSize * 10 })
    Object.defineProperty(file, 'slice', { value: () => baseSlice(0, 64) })

    await useMusicUploads.getState().addFiles([file], [])
    for (let i = 0; i < 20 && useMusicUploads.getState().items.length === 0; i += 1) await flush()
    const itemId = useMusicUploads.getState().items[0]!.id

    // Simulate a rebuilt queue store whose item forgot its local uploadId.
    useMusicUploads.getState().patchItem(itemId, { uploadId: null, status: 'ready', progress: 0 })

    const initSpy = vi.spyOn(musicApi, 'initUpload')
    vi.spyOn(musicApi, 'uploadSnapshot').mockResolvedValue({
      upload: upload('resume-upload-10', 'uploading'),
      uploadedParts: [1, 2, 3, 4],
    })
    const partSpy = vi.spyOn(musicApi, 'uploadPart').mockImplementation(async (_id, partNumber) => ({
      partNumber,
      etag: `etag-${partNumber}`,
    }))
    const completeSpy = vi.spyOn(musicApi, 'completeUpload').mockResolvedValue({
      track: track(),
      upload: upload('resume-upload-10', 'completed'),
    })
    vi.spyOn(musicApi, 'abortUpload').mockResolvedValue({ ok: true })
    vi.spyOn(musicApi, 'driveR2Move').mockResolvedValue({ moved: [], skipped: [] } as unknown as Awaited<ReturnType<typeof musicApi.driveR2Move>>)

    await useMusicUploads.getState().uploadItem(itemId, 'resume-upload-10')

    expect(musicApi.uploadSnapshot).toHaveBeenCalledWith('resume-upload-10', expect.any(AbortSignal))
    expect(initSpy).not.toHaveBeenCalled()
    expect(partSpy.mock.calls.map((call) => call[1])).toEqual([5, 6, 7, 8, 9, 10])
    expect(partSpy.mock.calls.every((call) => call[0] === 'resume-upload-10')).toBe(true)
    expect(completeSpy).toHaveBeenCalledTimes(1)
    expect(completeSpy.mock.calls[0]![0]).toBe('resume-upload-10')
    expect(musicApi.abortUpload).not.toHaveBeenCalled()

    const finalItem = useMusicUploads.getState().items.find((item) => item.id === itemId)!
    expect(finalItem.status).toBe('done')
    expect(finalItem.progress).toBe(100)
  })
})
