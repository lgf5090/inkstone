import { act, createElement } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { MusicTrack } from '../src/shared/music/model'
import { initI18n } from '../src/client/lib/i18n'
import { renderElement, type RenderedElement } from '../src/client/lib/test-render'
import { musicApi } from '../src/client/features/music/api'
import { UploadPreflightDialog } from '../src/client/features/music/components/CloudBatchDialogs'
import { CloudMetadataScrapeBar } from '../src/client/features/music/components/CloudMetadataScrapeBar'
import { musicText } from '../src/client/features/music/components/labels'
import { enrichImportedTracks } from '../src/client/features/music/cloud-metadata'
import { remoteSidecarPathsForTrack } from '../src/client/features/music/remote-sidecars'
import { useMusicCloudUploads } from '../src/client/features/music/store/cloud-uploads'
import {
  parseRemoteTrackMetadata,
  parseUploadMetadata,
  type UploadMetadata,
} from '../src/client/features/music/upload-metadata'

vi.mock('../src/client/features/music/upload-metadata', () => ({
  parseUploadMetadata: vi.fn(),
  parseRemoteTrackMetadata: vi.fn(),
}))
vi.mock('../src/client/features/music/store/player', () => ({
  useMusicPlayer: { getState: () => ({ updateTrackSnapshot: vi.fn() }) },
}))
vi.mock('../src/client/features/music/store/library', () => ({
  useMusicLibrary: { getState: () => ({ bumpTrackRevision: vi.fn(), load: async () => undefined }) },
}))

const PNG_1PX = new Uint8Array([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d,
  0x49, 0x48, 0x44, 0x52, 0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01,
  0x08, 0x06, 0x00, 0x00, 0x00, 0x1f, 0x15, 0xc4, 0x89, 0x00, 0x00, 0x00,
  0x0d, 0x49, 0x44, 0x41, 0x54, 0x78, 0x9c, 0x63, 0x60, 0x60, 0x60, 0x00,
  0x00, 0x00, 0x05, 0x00, 0x01, 0xa5, 0xf6, 0x45, 0x40, 0x00, 0x00, 0x00,
  0x00, 0x49, 0x45, 0x4e, 0x44, 0xae, 0x42, 0x60, 0x82,
])
const JPEG_BYTES = new Uint8Array([0xff, 0xd8, 0xff, 0xc0, 0x00, 0x11, 0x08, 0x00, 0x02, 0x00, 0x03, 0x03, 0x01, 0x11, 0x00, 0x02, 0x11, 0x01, 0x03, 0x11, 0x01, 0xff, 0xd9])

let rendered: RenderedElement | null = null

function metadata(overrides: Partial<UploadMetadata> = {}): UploadMetadata {
  return {
    title: 'Song',
    artists: ['Artist'],
    album: '',
    durationMs: 180_000,
    format: 'flac',
    bitrate: 900_000,
    cover: null,
    gainDb: 0,
    peak: 0,
    loudnessSource: null,
    lyrics: '',
    tlyric: '',
    ...overrides,
  }
}

function importedTrack(id: string, provider: 'webdav' | 'alist', path: string): MusicTrack {
  return {
    id,
    provider,
    providerId: provider === 'webdav' ? `target-1:${path}` : `mount-1:${path}`,
    kind: 'song',
    title: path.split('/').pop()?.replace(/\.[^.]+$/, '') ?? 'Song',
    artists: [],
    album: '',
    albumId: '',
    coverUrl: '',
    coverKey: '',
    durationMs: 0,
    format: 'flac',
    bitrate: null,
    size: 4_096,
    sha256: '',
    r2Key: null,
    source: provider,
    sourceQuality: 'original',
    createdAt: 0,
    updatedAt: 0,
  }
}

function fileWithPath(name: string, path: string, type: string, body: BlobPart = 'x'): File {
  const file = new File([body], name, { type, lastModified: 1_000 })
  Object.defineProperty(file, 'webkitRelativePath', { value: path })
  return file
}

async function waitForDone(): Promise<void> {
  for (let index = 0; index < 40; index += 1) {
    const task = useMusicCloudUploads.getState().tasks[0]
    if (task && task.status !== 'queued' && task.status !== 'uploading') return
    await new Promise((resolve) => setTimeout(resolve, 0))
  }
}

beforeEach(async () => {
  await initI18n()
  useMusicCloudUploads.setState({ tasks: [], revision: 0, paused: false })
  vi.mocked(parseUploadMetadata).mockReset()
  vi.mocked(parseRemoteTrackMetadata).mockReset()
  vi.mocked(parseUploadMetadata).mockResolvedValue({ ok: true, data: metadata() })
})

afterEach(() => {
  rendered?.unmount()
  rendered = null
  document.body.innerHTML = ''
  useMusicCloudUploads.setState({ tasks: [], revision: 0, paused: false })
  vi.restoreAllMocks()
})

describe('remote WebDAV/Alist sidecar pairing and scraping (F-02)', () => {
  it('pairs same-folder lrc and cover sidecars from a listing, preferring same-stem images and folder cover fallback', () => {
    const entries = [
      { name: 'Song.flac', path: 'Album/Song.flac', isDirectory: false },
      { name: 'song.LRC', path: 'Album/song.LRC', isDirectory: false },
      { name: 'Song.jpg', path: 'Album/Song.jpg', isDirectory: false },
      { name: 'cover.png', path: 'Album/cover.png', isDirectory: false },
      { name: 'cover.jpg', path: 'Album/cover.jpg', isDirectory: false },
      { name: 'Other.lrc', path: 'Other/Song.lrc', isDirectory: false },
      { name: 'Other.jpg', path: 'Other/Song.jpg', isDirectory: false },
      { name: 'ignored.lrcx', path: 'Album/ignored.lrcx', isDirectory: false },
    ]
    const webdav = importedTrack('t1', 'webdav', 'Album/Song.flac')
    expect(remoteSidecarPathsForTrack(webdav, entries)).toEqual({
      lrcPath: 'Album/song.LRC',
      coverPath: 'Album/Song.jpg',
    })

    const albumNoSameStem = importedTrack('t2', 'alist', 'Album/Another.flac')
    expect(remoteSidecarPathsForTrack(albumNoSameStem, entries)).toEqual({
      lrcPath: null,
      coverPath: 'Album/cover.jpg',
    })

    expect(remoteSidecarPathsForTrack(importedTrack('t3', 'webdav', 'Other/Song.flac'), entries)).toBeTruthy()
    expect(remoteSidecarPathsForTrack({ provider: 'netease', providerId: '42' }, entries)).toEqual({
      lrcPath: null,
      coverPath: null,
    })
  })

  it('downloads remote lrc and cover sidecars, merges lyrics and reports progress', async () => {
    const track = importedTrack('scrape-1', 'webdav', 'Album/Song.flac')
    vi.mocked(parseRemoteTrackMetadata).mockResolvedValue({ ok: true, data: metadata({ lyrics: '' }) })
    const importedSidecar = vi.spyOn(musicApi, 'importedSidecar').mockImplementation(async (_id, kind) => (
      kind === 'lrc'
        ? new Blob(['[00:01.00]Remote sidecar line'], { type: 'text/plain' })
        : new Blob([PNG_1PX], { type: 'image/png' })
    ))
    const attach = vi.spyOn(musicApi, 'attachImportedMetadata').mockResolvedValue({ track })
    const progress = vi.fn()

    const updated = await enrichImportedTracks([track], {
      listing: [
        { name: 'Song.flac', path: 'Album/Song.flac', isDirectory: false },
        { name: 'Song.lrc', path: 'Album/Song.lrc', isDirectory: false },
        { name: 'Song.png', path: 'Album/Song.png', isDirectory: false },
      ],
      onProgress: progress,
    })

    expect(updated).toBe(1)
    expect(importedSidecar).toHaveBeenCalledWith(track.id, 'lrc', 'Album/Song.lrc')
    expect(importedSidecar).toHaveBeenCalledWith(track.id, 'cover', 'Album/Song.png')
    expect(importedSidecar).toHaveBeenCalledTimes(2)
    const [, attached, options] = attach.mock.calls[0]!
    expect(attached.lyrics).toBe('[00:01.00]Remote sidecar line')
    expect(attached.cover).toBeInstanceOf(Blob)
    expect(options).toMatchObject({ background: true, lyricSource: 'sidecar' })
    expect(progress).toHaveBeenNthCalledWith(1, 0, 1)
    expect(progress).toHaveBeenLastCalledWith(1, 1)
  })

  it('keeps embedded timed lyrics and embedded cover ahead of sidecar files', async () => {
    const track = importedTrack('scrape-2', 'alist', 'Album/Embedded.flac')
    const embeddedCover = new Blob([PNG_1PX], { type: 'image/png' })
    vi.mocked(parseRemoteTrackMetadata).mockResolvedValue({
      ok: true,
      data: metadata({
        lyrics: '[00:00.50]Embedded timed lyric',
        cover: embeddedCover,
      }),
    })
    const importedSidecar = vi.spyOn(musicApi, 'importedSidecar')
      .mockResolvedValue(new Blob(['[00:09.00]Sidecar should not win'], { type: 'text/plain' }))
    const attach = vi.spyOn(musicApi, 'attachImportedMetadata').mockResolvedValue({ track })

    await enrichImportedTracks([track], {
      listing: [
        { name: 'Embedded.lrc', path: 'Album/Embedded.lrc', isDirectory: false },
        { name: 'Embedded.jpg', path: 'Album/Embedded.jpg', isDirectory: false },
      ],
    })

    expect(importedSidecar).toHaveBeenCalledTimes(1)
    expect(importedSidecar).toHaveBeenCalledWith(track.id, 'lrc', 'Album/Embedded.lrc')
    const [, attached, options] = attach.mock.calls[0]!
    expect(attached.lyrics).toBe('[00:00.50]Embedded timed lyric')
    expect(attached.cover).toBe(embeddedCover)
    expect(options).toMatchObject({ background: true })
    expect(options).not.toHaveProperty('lyricSource')
  })

  it('keeps the audio row scraped when a sidecar request fails', async () => {
    const track = importedTrack('scrape-3', 'webdav', 'Album/Broken.flac')
    vi.mocked(parseRemoteTrackMetadata).mockResolvedValue({ ok: true, data: metadata({ title: 'Fallback title' }) })
    vi.spyOn(musicApi, 'importedSidecar').mockRejectedValue(new Error('sidecar unavailable'))
    const attach = vi.spyOn(musicApi, 'attachImportedMetadata').mockResolvedValue({ track })

    expect(await enrichImportedTracks([track], {
      listing: [{ name: 'Broken.lrc', path: 'Album/Broken.lrc', isDirectory: false }],
    })).toBe(1)
    expect(attach).toHaveBeenCalledTimes(1)
    expect(attach.mock.calls[0]![1].title).toBe('Fallback title')
  })

  it('renders a manual scrape button with live progress and reports completion', async () => {
    const track = importedTrack('scrape-bar', 'webdav', 'Album/Progress.flac')
    let resolveParse!: (value: Awaited<ReturnType<typeof parseRemoteTrackMetadata>>) => void
    vi.mocked(parseRemoteTrackMetadata).mockImplementation(() => new Promise((resolve) => { resolveParse = resolve }))
    vi.spyOn(musicApi, 'attachImportedMetadata').mockResolvedValue({ track })
    const onDone = vi.fn()
    rendered = renderElement(createElement(CloudMetadataScrapeBar, { tracks: [track], listing: [], onDone }))
    const scrapeButton = [...rendered.container.querySelectorAll<HTMLButtonElement>('button')]
      .find((button) => button.textContent?.trim() === musicText('music.cloud.scrape_batch'))
    expect(scrapeButton).toBeTruthy()
    await act(async () => { scrapeButton!.click() })
    expect(rendered.container.textContent).toContain(musicText('music.cloud.scrape_running', { done: 0, total: 1 }))
    expect(rendered.container.querySelector('progress')).not.toBeNull()

    await act(async () => {
      resolveParse({ ok: true, data: metadata({ title: 'Scraped' }) })
      await new Promise((resolve) => setTimeout(resolve, 0))
    })
    await vi.waitFor(() => expect(onDone).toHaveBeenCalledOnce())
    expect(rendered.container.querySelector('progress')).toBeNull()
  })
})

describe('cloud upload sidecar scraping (F-02)', () => {
  it('uses sidecar lrc and folder-default cover when uploading audio to R2', async () => {
    const init = vi.spyOn(musicApi, 'initUpload').mockResolvedValue({ uploadId: 'up-1', partSize: 64, uploadedParts: [] })
    vi.spyOn(musicApi, 'uploadPart').mockResolvedValue({ partNumber: 1, etag: 'e1' })
    const uploadCover = vi.spyOn(musicApi, 'uploadCover').mockResolvedValue({ key: 'cover-key' })
    vi.spyOn(musicApi, 'completeUpload').mockResolvedValue({
      track: importedTrack('cloud-1', 'webdav', 'Album/Song.flac'),
      upload: {
        id: 'up-1', filename: 'Song.flac', mime: 'audio/flac', size: 1, format: 'flac', status: 'completed',
        r2Key: 'music/flac/u/1.flac', trackId: 'cloud-1', coverKey: 'cover-key', error: '', createdAt: 1, updatedAt: 1,
      },
    })
    const audio = fileWithPath('Song.flac', 'Album/Song.flac', 'audio/flac', new Uint8Array(64))
    const lrc = fileWithPath('Song.lrc', 'Album/Song.lrc', 'text/plain', '[00:02.00]Cloud sidecar line')
    const cover = fileWithPath('folder.jpg', 'Album/folder.jpg', 'image/jpeg', JPEG_BYTES)

    useMusicCloudUploads.getState().addFiles([audio], { kind: 'r2' }, { preserveRelativePath: true, sidecars: [lrc, cover] })
    await waitForDone()

    expect(useMusicCloudUploads.getState().tasks[0]?.status).toBe('done')
    const wire = init.mock.calls[0]![0].metadata as Record<string, unknown>
    expect(wire.lyrics).toBe('[00:02.00]Cloud sidecar line')
    expect(uploadCover).toHaveBeenCalledTimes(1)
  })

  it('uploads paired sidecars after the audio file on WebDAV targets', async () => {
    const upload = vi.spyOn(musicApi, 'driveWebdavUpload').mockResolvedValue({ path: '/Album/Song.flac', size: 64 })
    const audio = fileWithPath('Song.flac', 'Album/Song.flac', 'audio/flac', new Uint8Array(64))
    const lrc = fileWithPath('Song.lrc', 'Album/Song.lrc', 'text/plain', '[00:01.00]line')
    const cover = fileWithPath('Song.jpg', 'Album/Song.jpg', 'image/jpeg', JPEG_BYTES)

    expect(useMusicCloudUploads.getState().addFiles([audio], { kind: 'webdav', dir: '' }, {
      preserveRelativePath: true,
      sidecars: [lrc, cover],
    })).toBe(1)
    await waitForDone()

    expect(useMusicCloudUploads.getState().tasks[0]?.status).toBe('done')
    expect(upload.mock.calls.map((call) => call[1].name)).toEqual(['Song.flac', 'Song.jpg', 'Song.lrc'])
    expect(upload.mock.calls.every((call) => call[0] === 'Album')).toBe(true)
  })

  it('passes sidecar files through the cloud upload preflight dialog', async () => {
    const onConfirm = vi.fn()
    rendered = renderElement(createElement(UploadPreflightDialog, {
      open: true,
      files: [
        fileWithPath('Song.flac', 'Album/Song.flac', 'audio/flac', new Uint8Array(16)),
        fileWithPath('Song.lrc', 'Album/Song.lrc', 'text/plain', '[00:01.00]line'),
        fileWithPath('Song.jpg', 'Album/Song.jpg', 'image/jpeg', JPEG_BYTES),
      ],
      existingNames: [],
      onCancel: vi.fn(),
      onConfirm,
    }))
    await act(async () => { await Promise.resolve() })
    const confirmButton = [...document.body.querySelectorAll<HTMLButtonElement>('button')]
      .find((button) => button.textContent?.trim() === musicText('music.cloud.preflight_confirm', { count: 1 }))
    expect(confirmButton).toBeTruthy()
    await act(async () => { confirmButton!.click() })
    expect(onConfirm).toHaveBeenCalledTimes(1)
    const sidecars = onConfirm.mock.calls[0]![3] as File[]
    expect(sidecars.map((file) => file.name).sort()).toEqual(['Song.jpg', 'Song.lrc'])
  })
})
