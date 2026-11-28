// @vitest-environment jsdom
import { act, createElement } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { MusicUploadPartResult } from '../src/shared/music/api'
import type { MusicTrack, MusicUpload } from '../src/shared/music/model'
import { initI18n } from '../src/client/lib/i18n'
import { installTestGlobals, renderElement, type RenderedElement } from '../src/client/lib/test-render'
import { musicApi } from '../src/client/features/music/api'
import { musicText } from '../src/client/features/music/components/labels'
import { UploadsPage } from '../src/client/features/music/pages/UploadsPage'
import { useMusicLibrary } from '../src/client/features/music/store/library'
import { useMusicUploads } from '../src/client/features/music/store/uploads'
import { useUi } from '../src/client/store/ui'

vi.mock('../src/client/features/music/upload-metadata', () => ({
  parseUploadMetadata: vi.fn(async () => ({
    ok: true,
    data: {
      title: 'Uploaded song',
      artists: ['Artist one'],
      album: 'Album one',
      durationMs: 185_000,
      format: 'mp3',
      bitrate: 320_000,
      cover: null,
      lyrics: '',
    },
  })),
}))

function track(): MusicTrack {
  return {
    id: 'upload-1',
    provider: 'upload',
    providerId: 'upload-1',
    kind: 'song',
    title: 'Uploaded song',
    artists: [{ id: '', name: 'Artist one' }],
    album: 'Album one',
    albumId: '',
    coverUrl: '',
    coverKey: '',
    durationMs: 185_000,
    format: 'mp3',
    bitrate: 320_000,
    size: 4,
    sha256: '',
    r2Key: 'music/mp3/user-1/upload-1.mp3',
    source: 'upload',
    sourceQuality: 'original',
    createdAt: 0,
    updatedAt: 0,
  }
}

function upload(status: MusicUpload['status'] = 'uploading'): MusicUpload {
  return {
    id: 'upload-1',
    filename: 'song.mp3',
    mime: 'audio/mpeg',
    size: 4,
    format: 'mp3',
    status,
    r2Key: 'music/mp3/user-1/upload-1.mp3',
    trackId: status === 'completed' ? 'upload-1' : null,
    coverKey: null,
    error: '',
    createdAt: 0,
    updatedAt: 0,
  }
}

function buttonByText(scope: HTMLElement, text: string): HTMLButtonElement | undefined {
  return [...scope.querySelectorAll<HTMLButtonElement>('button')].find(
    (button) => (button.textContent ?? '').trim() === text,
  )
}

async function flush(): Promise<void> {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0))
    await Promise.resolve()
  })
}

async function waitFor(assertion: () => void): Promise<void> {
  for (let attempt = 0; attempt < 20; attempt += 1) {
    try {
      assertion()
      return
    } catch (error) {
      if (attempt === 19) throw error
      await flush()
    }
  }
}

async function chooseFiles(rendered: RenderedElement, files: File[]): Promise<void> {
  const input = rendered.container.querySelector<HTMLInputElement>('input[type="file"]')!
  Object.defineProperty(input, 'files', { configurable: true, value: files })
  await act(async () => {
    input.dispatchEvent(new Event('change', { bubbles: true }))
  })
  await waitFor(() => {
    expect(rendered.container.querySelectorAll('li')).toHaveLength(files.length)
    expect(buttonByText(rendered.container, musicText('music.upload.upload'))).toBeTruthy()
  })
}

async function chooseFile(rendered: RenderedElement): Promise<void> {
  await chooseFiles(rendered, [new File([new Uint8Array([0x49, 0x44, 0x33, 0x04])], 'song.mp3', { type: 'audio/mpeg' })])
}

let rendered: RenderedElement | null = null

beforeEach(async () => {
  installTestGlobals()
  localStorage.clear()
  await initI18n()
  useUi.setState({ toasts: [] })
  useMusicLibrary.setState({ uploads: [] })
  useMusicUploads.getState().reset()
  vi.spyOn(musicApi, 'uploads').mockResolvedValue({ items: [], total: 0, hasMore: false })
  vi.spyOn(musicApi, 'initUpload').mockResolvedValue({ uploadId: 'upload-1', partSize: 4, uploadedParts: [] })
  vi.spyOn(musicApi, 'uploadSnapshot').mockResolvedValue({ upload: upload(), uploadedParts: [1] })
  vi.spyOn(musicApi, 'uploadPart').mockResolvedValue({ partNumber: 1, etag: 'etag-1' })
  vi.spyOn(musicApi, 'completeUpload').mockResolvedValue({ track: track(), upload: upload('completed') })
  vi.spyOn(musicApi, 'abortUpload').mockResolvedValue({ ok: true })
})

afterEach(() => {
  rendered?.unmount()
  rendered = null
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('UploadsPage lifecycle', () => {
  it('resumes a retry from uploadedParts instead of discarding the multipart upload', async () => {
    vi.mocked(musicApi.uploadPart).mockRejectedValueOnce(new Error('response lost'))
    rendered = renderElement(createElement(UploadsPage))
    await flush()
    await chooseFile(rendered)

    act(() => buttonByText(rendered!.container, musicText('music.upload.upload'))!.click())
    await waitFor(() => {
      expect(buttonByText(rendered!.container, musicText('common.retry'))).toBeTruthy()
    })

    act(() => buttonByText(rendered!.container, musicText('common.retry'))!.click())
    await waitFor(() => {
      expect(musicApi.completeUpload).toHaveBeenCalled()
    })

    expect(musicApi.initUpload).toHaveBeenCalledTimes(1)
    expect(musicApi.initUpload).toHaveBeenCalledWith(expect.any(Object), expect.any(AbortSignal))
    expect(musicApi.uploadSnapshot).toHaveBeenCalledWith('upload-1', expect.any(AbortSignal))
    expect(musicApi.uploadPart).toHaveBeenCalledTimes(1)
    expect(musicApi.completeUpload).toHaveBeenCalledWith('upload-1', expect.any(AbortSignal))
    expect(musicApi.abortUpload).not.toHaveBeenCalled()
  })

  it('does not abort active transfers when the page unmounts', async () => {
    let resolvePart!: (result: MusicUploadPartResult) => void
    vi.mocked(musicApi.uploadPart).mockImplementation(() => new Promise((resolve) => {
      resolvePart = resolve
    }))
    rendered = renderElement(createElement(UploadsPage))
    await flush()
    await chooseFile(rendered)

    act(() => buttonByText(rendered!.container, musicText('music.upload.upload'))!.click())
    await waitFor(() => expect(musicApi.uploadPart).toHaveBeenCalled())
    const signal = vi.mocked(musicApi.uploadPart).mock.calls[0]![4]

    rendered.unmount()
    rendered = null

    expect(signal?.aborted).toBe(false)
    expect(musicApi.abortUpload).not.toHaveBeenCalled()
    await act(async () => {
      resolvePart({ partNumber: 1, etag: 'etag-1' })
      await Promise.resolve()
    })
    expect(musicApi.completeUpload).toHaveBeenCalledWith('upload-1', expect.any(AbortSignal))
  })

  it('keeps the bulk queue and its running guard across page remounts', async () => {
    let resolvePart!: (result: MusicUploadPartResult) => void
    vi.mocked(musicApi.uploadPart).mockImplementationOnce(() => new Promise((resolve) => {
      resolvePart = resolve
    }))
    rendered = renderElement(createElement(UploadsPage))
    await flush()
    await chooseFiles(rendered, [
      new File([new Uint8Array([0x49, 0x44, 0x33, 0x04])], 'song.mp3', { type: 'audio/mpeg' }),
      new File([new Uint8Array([0x49, 0x44, 0x33, 0x04])], 'other.mp3', { type: 'audio/mpeg' }),
    ])

    act(() => buttonByText(rendered!.container, musicText('music.upload.upload_all'))!.click())
    await waitFor(() => expect(musicApi.uploadPart).toHaveBeenCalledTimes(1))
    expect(useMusicUploads.getState().bulkRunning).toBe(true)

    rendered.unmount()
    rendered = renderElement(createElement(UploadsPage))
    await flush()

    expect(useMusicUploads.getState().items.map((item) => item.status)).toEqual(['uploading', 'ready'])
    expect(buttonByText(rendered.container, musicText('music.upload.upload_all'))?.disabled).toBe(true)
    act(() => {
      void useMusicUploads.getState().uploadAll()
    })
    await flush()
    expect(musicApi.initUpload).toHaveBeenCalledTimes(1)

    await act(async () => {
      resolvePart({ partNumber: 1, etag: 'etag-1' })
      await Promise.resolve()
    })
    await waitFor(() => {
      expect(musicApi.completeUpload).toHaveBeenCalledTimes(2)
      expect(useMusicUploads.getState().bulkRunning).toBe(false)
    })
    expect(useMusicUploads.getState().items.map((item) => item.status)).toEqual(['done', 'done'])
  })
})
