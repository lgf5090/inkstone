import { act } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { MusicTrack } from '../src/shared/music/model'
import { initI18n } from '../src/client/lib/i18n'
import { installTestGlobals, renderElement, type RenderedElement } from '../src/client/lib/test-render'
import { musicApi } from '../src/client/features/music/api'
import { musicText } from '../src/client/features/music/components/labels'
import { EditTrackDialog } from '../src/client/features/music/components/EditTrackDialog'
import { useMusicLibrary } from '../src/client/features/music/store/library'

function jpegBytes(seed: number): Uint8Array<ArrayBuffer> {
  return Uint8Array.from([
    0xff, 0xd8, 0xff, 0xc0, 0x00, 0x11, 0x08,
    0x00, 0x02,
    0x00, 0x03,
    0x03, 0x01, 0x11, 0x00, 0x02, 0x11, 0x01, 0x03, 0x11, 0x01,
    seed, 0xff, 0xd9,
  ])
}

const JPEG_TWO = jpegBytes(22)

function makeDialogTrack(): MusicTrack {
  return {
    id: 'track-ui-1',
    provider: 'upload',
    providerId: 'track-ui-1',
    kind: 'song',
    title: '月光',
    artists: [{ id: 'a1', name: '胡彦斌' }],
    album: '',
    albumId: '',
    coverUrl: '/api/music/media/cover/track-ui-1',
    coverKey: 'music/covers/alice/old.jpg',
    durationMs: 180_000,
    format: 'flac',
    bitrate: 900_000,
    size: 100,
    sha256: '',
    r2Key: null,
    source: '',
    sourceQuality: '',
    updatedAt: 1_700_000_000_000,
    createdAt: 1_700_000_000_000,
  }
}

describe('EditTrackDialog cover controls', () => {
  const originalUpload = musicApi.uploadTrackCover
  const originalDelete = musicApi.deleteTrackCover
  let view: RenderedElement | null = null

  beforeEach(async () => {
    installTestGlobals()
    await initI18n()
  })

  afterEach(() => {
    view?.unmount()
    view = null
    musicApi.uploadTrackCover = originalUpload
    musicApi.deleteTrackCover = originalDelete
    vi.restoreAllMocks()
  })

  function findButton(label: string): HTMLButtonElement {
    const button = Array.from(document.querySelectorAll('button'))
      .find((candidate) => candidate.textContent?.includes(label))
    expect(button, `button ${label} should be rendered`).toBeTruthy()
    return button!
  }

  it('renders cover preview and an accessible upload button that drives the hidden file input and updates without closing', async () => {
    const baseTrack = makeDialogTrack()
    const updatedTrack: MusicTrack = {
      ...baseTrack,
      coverKey: 'music/covers/alice/new.jpg',
      coverUrl: '/api/music/media/cover/track-ui-1?v=1700000000999',
      updatedAt: baseTrack.updatedAt + 999,
    }
    const uploadMock = vi.fn<(trackId: string, cover: Blob) => Promise<{ track: MusicTrack }>>(
      async () => ({ track: updatedTrack }),
    )
    musicApi.uploadTrackCover = uploadMock
    musicApi.deleteTrackCover = vi.fn(async () => ({ track: { ...baseTrack, coverKey: '', coverUrl: '' } }))
    const onSaved = vi.fn()
    const onClose = vi.fn()

    view = renderElement(
      <EditTrackDialog track={baseTrack} open onClose={onClose} onSaved={onSaved} />,
    )
    const initialImg = document.querySelector<HTMLImageElement>('.music-cover__img')
    expect(initialImg).toBeTruthy()

    const input = document.querySelector<HTMLInputElement>('input[type="file"]')
    expect(input).toBeTruthy()
    expect(input!.accept).toContain('image/')
    expect(input!.tabIndex).toBe(-1)

    const inputClick = vi.spyOn(HTMLInputElement.prototype, 'click').mockImplementation(() => {})
    await act(async () => {
      findButton(musicText('music.edit.cover_upload')).click()
    })
    expect(inputClick).toHaveBeenCalledTimes(1)
    expect(uploadMock).not.toHaveBeenCalled()

    const file = new File([JPEG_TWO], 'cover.jpg', { type: 'image/jpeg' })
    Object.defineProperty(input!, 'files', { value: [file], configurable: true })
    const beforeRevision = useMusicLibrary.getState().trackRevision
    await act(async () => {
      input!.dispatchEvent(new Event('change', { bubbles: true }))
      await Promise.resolve()
    })

    await vi.waitFor(() => expect(uploadMock).toHaveBeenCalledTimes(1))
    expect(uploadMock.mock.calls[0]?.[0]).toBe(baseTrack.id)
    expect(uploadMock.mock.calls[0]?.[1]).toBe(file)
    expect(onSaved).not.toHaveBeenCalled()
    expect(onClose).not.toHaveBeenCalled()
    await vi.waitFor(() => {
      const img = document.querySelector<HTMLImageElement>('.music-cover__img')
      expect(img?.getAttribute('src')).toContain(`v=${updatedTrack.updatedAt}`)
    })
    expect(useMusicLibrary.getState().trackRevision).toBeGreaterThan(beforeRevision)
  })

  it('removes the cover through deleteTrackCover and hides the stale image preview', async () => {
    const baseTrack = makeDialogTrack()
    const deleteMock = vi.fn(async () => ({
      track: { ...baseTrack, coverKey: '', coverUrl: '', updatedAt: baseTrack.updatedAt + 500 },
    }))
    musicApi.uploadTrackCover = vi.fn()
    musicApi.deleteTrackCover = deleteMock

    view = renderElement(
      <EditTrackDialog track={baseTrack} open onClose={() => {}} onSaved={() => {}} />,
    )
    expect(document.querySelector('.music-cover__img')).not.toBeNull()

    await act(async () => {
      findButton(musicText('music.edit.cover_remove')).click()
      await Promise.resolve()
    })
    await vi.waitFor(() => expect(deleteMock).toHaveBeenCalledWith(baseTrack.id))
    await vi.waitFor(() => expect(document.querySelector('.music-cover__img')).toBeNull())
  })

  it('pre-checks cover type client-side and reports errors in role=alert without calling the API', async () => {
    const baseTrack = makeDialogTrack()
    const uploadMock = vi.fn()
    musicApi.uploadTrackCover = uploadMock
    musicApi.deleteTrackCover = vi.fn()

    view = renderElement(
      <EditTrackDialog track={baseTrack} open onClose={() => {}} onSaved={() => {}} />,
    )
    const input = document.querySelector<HTMLInputElement>('input[type="file"]')!
    const svgFile = new File(['<svg/>'], 'evil.svg', { type: 'image/svg+xml' })
    Object.defineProperty(input, 'files', { value: [svgFile], configurable: true })

    await act(async () => {
      input.dispatchEvent(new Event('change', { bubbles: true }))
      await Promise.resolve()
    })
    expect(uploadMock).not.toHaveBeenCalled()
    expect(document.querySelector('[role="alert"]')).not.toBeNull()
  })
})
