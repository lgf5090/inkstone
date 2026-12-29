// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { MusicTrack } from '../src/shared/music/model'

const mocks = vi.hoisted(() => ({
  lyrics: vi.fn(),
  matchLyrics: vi.fn(),
  providers: vi.fn(),
  search: vi.fn(),
  uploadTrackCover: vi.fn(),
  uploadTrackCoverThumb: vi.fn(),
  prepareUploadCover: vi.fn(),
  bumpTrackRevision: vi.fn(),
  updateTrackSnapshot: vi.fn(),
}))

vi.mock('../src/client/features/music/api', () => ({
  musicApi: {
    lyrics: mocks.lyrics,
    matchLyrics: mocks.matchLyrics,
    providers: mocks.providers,
    search: mocks.search,
    uploadTrackCover: mocks.uploadTrackCover,
    uploadTrackCoverThumb: mocks.uploadTrackCoverThumb,
    providerCoverUrl: (url: string) => `/api/music/media/provider-cover?url=${encodeURIComponent(url)}`,
  },
}))
vi.mock('../src/client/features/music/upload-cover', () => ({
  prepareUploadCover: mocks.prepareUploadCover,
}))
vi.mock('../src/client/features/music/store/library', () => ({
  useMusicLibrary: { getState: () => ({ bumpTrackRevision: mocks.bumpTrackRevision }) },
}))
vi.mock('../src/client/features/music/store/player', () => ({
  useMusicPlayer: { getState: () => ({ updateTrackSnapshot: mocks.updateTrackSnapshot }) },
}))

import { completeMissingTrackAssets } from '../src/client/features/music/auto-assets'

function localTrack(overrides: Partial<MusicTrack> = {}): MusicTrack {
  return {
    id: 'upload-1',
    provider: 'upload',
    providerId: 'upload-1',
    kind: 'song',
    title: 'Moonlight',
    artists: [{ id: 'artist-1', name: 'Singer' }],
    album: '',
    albumId: '',
    coverUrl: '',
    coverKey: '',
    durationMs: 180_000,
    format: 'flac',
    bitrate: null,
    size: 10_000,
    sha256: '',
    r2Key: 'music/upload/moonlight.flac',
    source: 'upload',
    sourceQuality: '',
    createdAt: 1,
    updatedAt: 1,
    ...overrides,
  }
}

const confidentCandidate = {
  id: 'online-1',
  provider: 'netease',
  providerId: 'online-1',
  kind: 'song',
  title: 'Moonlight',
  artists: [{ id: 'a', name: 'Singer' }],
  album: '',
  albumId: '',
  coverUrl: 'https://cdn.example/moonlight.jpg',
  coverKey: '',
  durationMs: 180_000,
  format: 'mp3',
  bitrate: null,
  size: null,
  sha256: '',
  r2Key: null,
  source: 'netease',
  sourceQuality: '',
  createdAt: 0,
  updatedAt: 0,
}

beforeEach(() => {
  vi.clearAllMocks()
  mocks.matchLyrics.mockResolvedValue({ lrc: '[00:00.00]lyric' })
  mocks.providers.mockResolvedValue({
    items: [{ id: 'netease', enabled: true, capabilities: { search: true } }],
  })
  mocks.search.mockResolvedValue({ tracks: [confidentCandidate] })
  mocks.prepareUploadCover.mockResolvedValue({
    blob: new Blob(['cover'], { type: 'image/jpeg' }),
    thumb: new Blob(['thumb'], { type: 'image/jpeg' }),
    note: null,
  })
  mocks.uploadTrackCover.mockResolvedValue({
    track: localTrack({ coverKey: 'cover-key', coverUrl: '/api/music/media/cover/upload-1' }),
  })
  mocks.uploadTrackCoverThumb.mockResolvedValue({ ok: true })
})

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('completeMissingTrackAssets', () => {
  it('matches a missing lyric and stores a high-confidence online cover after upload', async () => {
    const pngBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
    const fetchMock = vi.fn(async () => new Response(pngBytes, {
      status: 200,
      headers: { 'Content-Type': 'image/jpeg' },
    }))
    vi.stubGlobal('fetch', fetchMock)

    const track = localTrack()
    const result = await completeMissingTrackAssets(track, { lyricsPresent: false, coverPresent: false })

    expect(mocks.matchLyrics).toHaveBeenCalledWith('upload-1')
    expect(mocks.search).toHaveBeenCalledWith('song', 'Moonlight Singer', 1, 15, undefined, ['netease'])
    expect(fetchMock).toHaveBeenCalledWith(
      '/api/music/media/provider-cover?url=https%3A%2F%2Fcdn.example%2Fmoonlight.jpg',
      expect.objectContaining({ credentials: 'same-origin' }),
    )
    const preparedInput = mocks.prepareUploadCover.mock.calls[0]?.[0] as Blob
    expect(preparedInput.type).toBe('image/png')
    expect(mocks.uploadTrackCover).toHaveBeenCalledWith('upload-1', expect.any(Blob), undefined, undefined)
    expect(mocks.uploadTrackCoverThumb).toHaveBeenCalledWith('upload-1', expect.any(Blob))
    expect(result.lyricsMatched).toBe(true)
    expect(result.coverUpdated).toBe(true)
    expect(result.track.coverKey).toBe('cover-key')
    expect(mocks.bumpTrackRevision).toHaveBeenCalled()
    expect(mocks.updateTrackSnapshot).toHaveBeenCalledWith(expect.objectContaining({ coverKey: 'cover-key' }))
  })

  it('does not write a namesake cover or lyric match when the candidate is not confident', async () => {
    mocks.search.mockResolvedValue({
      tracks: [{ ...confidentCandidate, title: 'Moonlight (Live)', durationMs: 300_000 }],
    })
    const fetchMock = vi.fn()
    vi.stubGlobal('fetch', fetchMock)

    const result = await completeMissingTrackAssets(localTrack(), { lyricsPresent: true, coverPresent: false })

    expect(mocks.matchLyrics).not.toHaveBeenCalled()
    expect(mocks.uploadTrackCover).not.toHaveBeenCalled()
    expect(fetchMock).not.toHaveBeenCalled()
    expect(result.lyricsMatched).toBe(false)
    expect(result.coverUpdated).toBe(false)
  })
})
