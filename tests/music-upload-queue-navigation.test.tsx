// @vitest-environment jsdom
import { act, createElement, useState, type ReactElement } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { MusicUploadPartResult } from '../src/shared/music/api'
import type { MusicTrack, MusicUpload } from '../src/shared/music/model'
import { initI18n } from '../src/client/lib/i18n'
import { installTestGlobals, renderElement, type RenderedElement } from '../src/client/lib/test-render'
import { musicApi } from '../src/client/features/music/api'
import { musicText } from '../src/client/features/music/components/labels'
import { UploadsPage } from '../src/client/features/music/pages/UploadsPage'
import { CloudUploadPanel } from '../src/client/features/music/components/CloudUploadPanel'
import { useMusicLibrary } from '../src/client/features/music/store/library'
import { useMusicUploads } from '../src/client/features/music/store/uploads'
import { useMusicCloudUploads } from '../src/client/features/music/store/cloud-uploads'
import { useUi } from '../src/client/store/ui'

const navigateToAddress = vi.hoisted(() => vi.fn())

vi.mock('../src/client/lib/app-history', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/client/lib/app-history')>()
  return { ...actual, navigateToAddress, replaceAddress: vi.fn() }
})

vi.mock('../src/client/features/music/upload-metadata', () => ({
  parseUploadMetadata: vi.fn(async () => ({
    ok: true,
    data: {
      title: 'Nav song',
      artists: ['Artist'],
      album: 'Album',
      durationMs: 180_000,
      format: 'mp3',
      bitrate: 320_000,
      cover: null,
      lyrics: '',
    },
  })),
}))

function track(): MusicTrack {
  return {
    id: 'upload-nav-1',
    provider: 'upload',
    providerId: 'upload-nav-1',
    kind: 'song',
    title: 'Nav song',
    artists: [{ id: '', name: 'Artist' }],
    album: 'Album',
    albumId: '',
    coverUrl: '',
    coverKey: '',
    durationMs: 180_000,
    format: 'mp3',
    bitrate: 320_000,
    size: 4,
    sha256: '',
    r2Key: 'music/mp3/user-1/upload-nav-1.mp3',
    source: 'upload',
    sourceQuality: 'original',
    createdAt: 0,
    updatedAt: 0,
  }
}

function upload(status: MusicUpload['status'] = 'uploading'): MusicUpload {
  return {
    id: 'upload-nav-1',
    filename: 'song.mp3',
    mime: 'audio/mpeg',
    size: 4,
    format: 'mp3',
    status,
    r2Key: 'music/mp3/user-1/upload-nav-1.mp3',
    trackId: status === 'completed' ? 'upload-nav-1' : null,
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
  for (let attempt = 0; attempt < 25; attempt += 1) {
    try {
      assertion()
      return
    } catch (error) {
      if (attempt === 24) throw error
      await flush()
    }
  }
}

function NavigationHost(): ReactElement {
  const [tab, setTab] = useState<'uploads' | 'files'>('uploads')
  const [dir, setDir] = useState('/Music')
  return (
    <div>
      <button type="button" data-testid="switch-tab" onClick={() => setTab((value) => value === 'uploads' ? 'files' : 'uploads')}>
        {tab === 'uploads' ? 'Files tab' : 'Uploads tab'}
      </button>
      <button
        type="button"
        data-testid="change-dir"
        onClick={() => {
          const next = '/Music/Discography'
          setDir(next)
          useMusicUploads.getState().setTargetDir(next)
        }}
      >
        Change dir
      </button>
      <div data-testid="current-dir">{dir}</div>
      {tab === 'uploads' ? <UploadsPage /> : <div data-testid="files-pane">File listing pane</div>}
      <CloudUploadPanel />
    </div>
  )
}

let rendered: RenderedElement | null = null

beforeEach(async () => {
  installTestGlobals()
  localStorage.clear()
  await initI18n()
  useUi.setState({ toasts: [] })
  useMusicLibrary.setState({ uploads: [] })
  useMusicUploads.getState().reset()
  useMusicCloudUploads.setState({ tasks: [], revision: 0 })
  vi.spyOn(musicApi, 'uploads').mockResolvedValue({ items: [], total: 0, hasMore: false })
  vi.spyOn(musicApi, 'initUpload').mockResolvedValue({ uploadId: 'upload-nav-1', partSize: 4, uploadedParts: [] })
  vi.spyOn(musicApi, 'completeUpload').mockResolvedValue({ track: track(), upload: upload('completed') })
  vi.spyOn(musicApi, 'abortUpload').mockResolvedValue({ ok: true })
  vi.spyOn(musicApi, 'driveR2Move').mockResolvedValue({ moved: [], skipped: [] } as unknown as Awaited<ReturnType<typeof musicApi.driveR2Move>>)
  vi.spyOn(musicApi, 'drive').mockRejectedValue(new Error('offline'))
  navigateToAddress.mockReset()
})

afterEach(() => {
  rendered?.unmount()
  rendered = null
  useMusicUploads.getState().reset()
  vi.restoreAllMocks()
})

describe('upload queue survives navigation', () => {
  it('does not abort the in-flight part signal across dir change, tab switches and Manage uploads button, then completes', async () => {
    let resolvePart!: (result: MusicUploadPartResult) => void
    vi.spyOn(musicApi, 'uploadPart').mockImplementation(() => new Promise((resolve) => {
      resolvePart = resolve
    }))

    rendered = renderElement(createElement(NavigationHost))
    await flush()

    const input = [...rendered.container.querySelectorAll<HTMLInputElement>('input[type="file"]')]
      .find((candidate) => !candidate.hasAttribute('webkitdirectory'))!
    const file = new File([new Uint8Array([0x49, 0x44, 0x33, 0x04])], 'song.mp3', { type: 'audio/mpeg' })
    Object.defineProperty(input, 'files', { configurable: true, value: [file] })
    await act(async () => {
      input.dispatchEvent(new Event('change', { bubbles: true }))
    })
    await waitFor(() => {
      expect(buttonByText(rendered!.container, musicText('music.upload.upload'))).toBeTruthy()
      expect(useMusicUploads.getState().items).toHaveLength(1)
    })

    await act(async () => {
      buttonByText(rendered!.container, musicText('music.upload.upload'))!.click()
    })
    await waitFor(() => expect(musicApi.uploadPart).toHaveBeenCalledTimes(1))

    const signal = vi.mocked(musicApi.uploadPart).mock.calls[0]![4]
    expect(signal).toBeInstanceOf(AbortSignal)
    expect(signal!.aborted).toBe(false)

    // Switch target directory and change page-level dir.
    await act(async () => {
      rendered!.container.querySelector<HTMLButtonElement>('[data-testid="change-dir"]')!.click()
    })
    expect(rendered.container.querySelector('[data-testid="current-dir"]')!.textContent).toBe('/Music/Discography')

    // Leave the upload page for a file browser tab and come back (unmount + remount).
    await act(async () => {
      rendered!.container.querySelector<HTMLButtonElement>('[data-testid="switch-tab"]')!.click()
    })
    expect(rendered.container.querySelector('[data-testid="files-pane"]')).toBeTruthy()
    expect(signal!.aborted).toBe(false)

    await act(async () => {
      rendered!.container.querySelector<HTMLButtonElement>('[data-testid="switch-tab"]')!.click()
    })
    await flush()
    expect(signal!.aborted).toBe(false)

    // Click the real Manage uploads button in the floating upload panel.
    const manageButton = buttonByText(rendered.container, musicText('music.cloud.manage_uploads'))
    expect(manageButton).toBeTruthy()
    await act(async () => {
      manageButton!.click()
    })
    expect(navigateToAddress).toHaveBeenCalledWith('/music/uploads')
    expect(signal!.aborted).toBe(false)
    expect(musicApi.abortUpload).not.toHaveBeenCalled()

    await act(async () => {
      resolvePart({ partNumber: 1, etag: 'etag-1' })
    })
    await waitFor(() => {
      expect(musicApi.completeUpload).toHaveBeenCalledWith('upload-nav-1', expect.any(AbortSignal))
      expect(useMusicUploads.getState().items[0]?.status).toBe('done')
    })
    expect(signal!.aborted).toBe(false)
  })
})
