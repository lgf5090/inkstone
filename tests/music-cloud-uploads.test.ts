// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { initI18n } from '../src/client/lib/i18n'
import { installTestGlobals } from '../src/client/lib/test-render'
import { musicApi } from '../src/client/features/music/api'
import { cloudUploadSummary, useMusicCloudUploads } from '../src/client/features/music/store/cloud-uploads'

vi.mock('../src/client/features/music/upload-metadata', () => ({
  parseUploadMetadata: vi.fn(async (file: File) => ({
    ok: true,
    data: {
      title: file.name,
      artists: [],
      album: '',
      durationMs: 1_000,
      format: 'mp3',
      bitrate: 320_000,
      cover: null,
      lyrics: '',
    },
  })),
}))

function mp3(name: string, size = 10): File {
  const file = new File([new Uint8Array(size)], name, { type: 'audio/mpeg' })
  Object.defineProperty(file, 'size', { value: size })
  return file
}

async function flush(): Promise<void> {
  await Promise.resolve()
  await Promise.resolve()
  await new Promise((resolve) => setTimeout(resolve, 0))
}

describe('cloud upload store', () => {
  beforeEach(() => {
    installTestGlobals()
    initI18n()
    useMusicCloudUploads.setState({ tasks: [], revision: 0 })
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('keeps a WebDAV upload running without a mounted page and reports real byte progress', async () => {
    let report: ((sent: number, total: number) => void) | undefined
    let finish: (() => void) | undefined
    let observedSignal: AbortSignal | undefined
    vi.spyOn(musicApi, 'driveWebdavUpload').mockImplementation((_dir, _file, options = {}) => {
      observedSignal = options.signal
      report = options.onProgress
      return new Promise((resolve) => {
        finish = () => resolve({ path: '/Album/song.mp3', track: null } as unknown as Awaited<ReturnType<typeof musicApi.driveWebdavUpload>>)
      })
    })

    const file = mp3('song.mp3', 20)
    expect(useMusicCloudUploads.getState().addFiles([file], { kind: 'webdav', dir: '/Album' })).toBe(1)
    await flush()
    const uploading = useMusicCloudUploads.getState().tasks[0]!
    expect(uploading.status).toBe('uploading')
    expect(uploading.targetLabel).toContain('/Album')

    report?.(10, 20)
    expect(useMusicCloudUploads.getState().tasks[0]?.loaded).toBe(10)
    expect(useMusicCloudUploads.getState().tasks[0]?.status).toBe('uploading')
    expect(cloudUploadSummary(useMusicCloudUploads.getState().tasks)).toMatchObject({ total: 1, done: 0, loaded: 10, size: 20, active: true })

    finish?.()
    await flush()
    expect(useMusicCloudUploads.getState().tasks[0]).toMatchObject({ status: 'done', loaded: 20 })
    expect(useMusicCloudUploads.getState().revision).toBe(1)
    expect(observedSignal?.aborted).toBe(false)
  })

  it('aborts a running transfer only on explicit cancel', async () => {
    let observedSignal: AbortSignal | undefined
    vi.spyOn(musicApi, 'driveWebdavUpload').mockImplementation((_dir, _file, options = {}) => {
      observedSignal = options.signal
      return new Promise((_, reject) => {
        options.signal?.addEventListener('abort', () => reject(new Error('aborted')))
      })
    })

    const file = mp3('large.flac', 30)
    useMusicCloudUploads.getState().addFiles([file], { kind: 'webdav', dir: '' })
    await flush()
    const id = useMusicCloudUploads.getState().tasks[0]!.id
    useMusicCloudUploads.getState().cancel(id)
    await flush()
    expect(observedSignal?.aborted).toBe(true)
    expect(useMusicCloudUploads.getState().tasks[0]?.status).toBe('cancelled')
  })

  it('accumulates multipart progress and aborts the server session on cancel', async () => {
    const abortUpload = vi.spyOn(musicApi, 'abortUpload').mockResolvedValue({ ok: true } as unknown as Awaited<ReturnType<typeof musicApi.abortUpload>>)
    vi.spyOn(musicApi, 'initUpload').mockResolvedValue({
      uploadId: 'up-1', partSize: 4, uploadedParts: [],
    } as unknown as Awaited<ReturnType<typeof musicApi.initUpload>>)
    let partTwoSent: ((sent: number, total: number) => void) | undefined
    let partTwoSignal: AbortSignal | undefined
    vi.spyOn(musicApi, 'uploadPart').mockImplementation((_id, part, _chunk, onProgress, signal) => {
      if (part === 1) {
        onProgress?.(4, 4)
        return Promise.resolve({ partNumber: 1, etag: 'e1' } as unknown as Awaited<ReturnType<typeof musicApi.uploadPart>>)
      }
      partTwoSent = onProgress
      partTwoSignal = signal
      return new Promise((_, reject) => {
        signal?.addEventListener('abort', () => reject(new Error('aborted')))
      })
    })
    const complete = vi.spyOn(musicApi, 'completeUpload').mockResolvedValue({ track: null } as unknown as Awaited<ReturnType<typeof musicApi.completeUpload>>)

    const file = mp3('multi.mp3', 10)
    useMusicCloudUploads.getState().addFiles([file], { kind: 'r2' })
    await flush()
    await flush()
    expect(useMusicCloudUploads.getState().tasks[0]).toMatchObject({ status: 'uploading', loaded: 4, uploadId: 'up-1' })
    expect(complete).not.toHaveBeenCalled()

    partTwoSent?.(2, 4)
    expect(useMusicCloudUploads.getState().tasks[0]?.loaded).toBe(6)

    const id = useMusicCloudUploads.getState().tasks[0]!.id
    useMusicCloudUploads.getState().cancel(id)
    await flush()
    expect(partTwoSignal?.aborted).toBe(true)
    expect(abortUpload).toHaveBeenCalledWith('up-1')
    expect(useMusicCloudUploads.getState().tasks[0]?.status).toBe('cancelled')
    expect(complete).not.toHaveBeenCalled()
  })

  it('ignores the same file dropped twice for the same target while it is still active', async () => {
    vi.spyOn(musicApi, 'driveWebdavUpload').mockImplementation(() => new Promise(() => undefined))
    const file = mp3('same.mp3', 8)
    expect(useMusicCloudUploads.getState().addFiles([file], { kind: 'webdav', dir: '' })).toBe(1)
    expect(useMusicCloudUploads.getState().addFiles([file], { kind: 'webdav', dir: '' })).toBe(0)
    expect(useMusicCloudUploads.getState().tasks).toHaveLength(1)
  })
})