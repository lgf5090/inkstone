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
  const inputs = [...rendered.container.querySelectorAll<HTMLInputElement>('input[type="file"]')]
  const input = inputs.find((candidate) => !candidate.hasAttribute('webkitdirectory'))!
  Object.defineProperty(input, 'files', { configurable: true, value: files })
  await act(async () => {
    input.dispatchEvent(new Event('change', { bubbles: true }))
  })
  await waitFor(() => {
    expect(useMusicUploads.getState().items.length).toBe(files.length)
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
  vi.spyOn(musicApi, 'drive').mockRejectedValue(new Error('offline'))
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

  it('runs a bounded concurrency-2 queue and keeps its running guard across page remounts', async () => {
    const partResolvers: Array<(result: MusicUploadPartResult) => void> = []
    vi.mocked(musicApi.uploadPart).mockImplementation(() => new Promise((resolve) => {
      partResolvers.push(resolve)
    }))
    rendered = renderElement(createElement(UploadsPage))
    await flush()
    await chooseFiles(rendered, [
      new File([new Uint8Array([0x49, 0x44, 0x33, 0x04])], 'song.mp3', { type: 'audio/mpeg' }),
      new File([new Uint8Array([0x49, 0x44, 0x33, 0x04])], 'other.mp3', { type: 'audio/mpeg' }),
      new File([new Uint8Array([0x49, 0x44, 0x33, 0x04])], 'third.mp3', { type: 'audio/mpeg' }),
    ])

    act(() => buttonByText(rendered!.container, musicText('music.upload.upload_all'))!.click())
    await waitFor(() => expect(musicApi.uploadPart).toHaveBeenCalledTimes(2))
    expect(useMusicUploads.getState().bulkRunning).toBe(true)

    rendered.unmount()
    rendered = renderElement(createElement(UploadsPage))
    await flush()

    expect(useMusicUploads.getState().items.map((item) => item.status)).toEqual(['uploading', 'uploading', 'ready'])
    expect(buttonByText(rendered.container, musicText('music.upload.upload_all'))?.disabled).toBe(true)
    act(() => {
      void useMusicUploads.getState().uploadAll()
    })
    await flush()
    expect(musicApi.initUpload).toHaveBeenCalledTimes(2)

    await act(async () => {
      partResolvers[0]?.({ partNumber: 1, etag: 'etag-1' })
      await Promise.resolve()
    })
    await waitFor(() => expect(musicApi.uploadPart).toHaveBeenCalledTimes(3))

    await act(async () => {
      for (const resolve of partResolvers.slice(1)) resolve({ partNumber: 1, etag: 'etag-1' })
      await Promise.resolve()
    })
    await waitFor(() => {
      expect(musicApi.completeUpload).toHaveBeenCalledTimes(3)
      expect(useMusicUploads.getState().bulkRunning).toBe(false)
    })
    expect(useMusicUploads.getState().items.map((item) => item.status)).toEqual(['done', 'done', 'done'])
  })

  it('pauses locally without aborting the server session and resumes the same uploadId', async () => {
    vi.mocked(musicApi.uploadPart)
      .mockImplementationOnce((_id, _part, _chunk, _progress, signal) => new Promise((_resolve, reject) => {
        signal?.addEventListener('abort', () => {
          const error = new Error('aborted')
          error.name = 'AbortError'
          reject(error)
        }, { once: true })
      }))
      .mockResolvedValueOnce({ partNumber: 1, etag: 'etag-resumed' })
    vi.mocked(musicApi.uploadSnapshot).mockResolvedValue({ upload: upload(), uploadedParts: [] })
    rendered = renderElement(createElement(UploadsPage))
    await flush()
    await chooseFile(rendered)

    act(() => buttonByText(rendered!.container, musicText('music.upload.upload'))!.click())
    await waitFor(() => expect(musicApi.uploadPart).toHaveBeenCalledTimes(1))
    const id = useMusicUploads.getState().items[0]!.id
    act(() => useMusicUploads.getState().pause(id))
    await waitFor(() => expect(useMusicUploads.getState().items[0]?.status).toBe('paused'))
    expect(musicApi.abortUpload).not.toHaveBeenCalled()
    expect(useMusicUploads.getState().items[0]?.uploadId).toBe('upload-1')

    act(() => useMusicUploads.getState().resumePaused(id))
    await waitFor(() => expect(useMusicUploads.getState().items[0]?.status).toBe('done'))
    expect(musicApi.initUpload).toHaveBeenCalledTimes(1)
    expect(musicApi.uploadPart).toHaveBeenCalledTimes(2)
    expect(musicApi.completeUpload).toHaveBeenCalledWith('upload-1', expect.any(AbortSignal))
  })

  it('keeps non-audio files out of failed queue rows and records them in preflight summary', async () => {
    rendered = renderElement(createElement(UploadsPage))
    await flush()
    await act(async () => {
      await useMusicUploads.getState().addFiles([
        new File(['plain text'], 'notes.txt', { type: 'text/plain' }),
      ])
    })
    expect(useMusicUploads.getState().items).toHaveLength(0)
    expect(useMusicUploads.getState().preflightSkipped).toEqual([{ name: 'notes.txt', reason: 'unsupported' }])
  })

  it('warns instead of silently ignoring a lyric/cover-only selection', async () => {
    rendered = renderElement(createElement(UploadsPage))
    await flush()
    await act(async () => {
      await useMusicUploads.getState().addFiles([
        new File(['[00:00.00]line'], 'song.lrc', { type: 'text/plain' }),
        new File([new Uint8Array([1, 2, 3])], 'song.jpg', { type: 'image/jpeg' }),
      ])
    })
    expect(useMusicUploads.getState().items).toHaveLength(0)
    expect(useUi.getState().toasts.at(-1)).toMatchObject({
      title: musicText('music.cloud.preflight_sidecar_only'),
      tone: 'warning',
    })
  })

  it('puts archive settings before the dropzone and validates an invalid target folder inline', async () => {
    rendered = renderElement(createElement(UploadsPage))
    await flush()
    await chooseFile(rendered)
    const folderInput = rendered.container.querySelector<HTMLInputElement>(
      `input[placeholder="${musicText('music.upload.target_dir_placeholder')}"]`,
    )!
    const dropzone = rendered.container.querySelector<HTMLElement>(`[aria-label="${musicText('music.upload.drop')}"]`)!
    expect(folderInput.compareDocumentPosition(dropzone) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(buttonByText(rendered.container, musicText('music.upload.upload_all'))?.disabled).toBe(false)

    act(() => { useMusicUploads.getState().setTargetDir('music/../escape') })
    await flush()

    expect(folderInput.getAttribute('aria-invalid')).toBe('true')
    const describedBy = folderInput.getAttribute('aria-describedby')?.split(/\s+/) ?? []
    const error = describedBy.map((id) => document.getElementById(id)).find((node) => node?.getAttribute('role') === 'alert')
    expect(error?.textContent).toContain(musicText('music.upload.target_dir_invalid'))
    expect(buttonByText(rendered.container, musicText('music.upload.upload_all'))?.disabled).toBe(true)
  })
})
