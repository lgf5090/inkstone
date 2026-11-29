// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { parseBlob } from 'music-metadata'
import { parseUploadMetadata } from '../src/client/features/music/upload-metadata'

vi.mock('music-metadata', () => ({ parseBlob: vi.fn() }))

beforeEach(() => {
  vi.mocked(parseBlob).mockReset()
})

describe('upload metadata loudness', () => {
  it('carries embedded ReplayGain into the upload metadata payload', async () => {
    vi.mocked(parseBlob).mockResolvedValue({
      common: {
        title: 'Tagged song',
        replaygain_track_gain: { dB: -6.5, ratio: 0.473 },
        replaygain_track_peak: { dB: -0.2, ratio: 0.977 },
      },
      format: { duration: 60, bitrate: 320_000, container: 'mp3' },
    } as Awaited<ReturnType<typeof parseBlob>>)
    const file = new File(['audio'], 'tagged.mp3', { type: 'audio/mpeg' })
    await expect(parseUploadMetadata(file)).resolves.toMatchObject({
      ok: true,
      data: { title: 'Tagged song', gainDb: -6.5, peak: 0.977, loudnessSource: 'replaygain' },
    })
  })

  it('keeps untagged files playable with neutral loudness', async () => {
    vi.mocked(parseBlob).mockResolvedValue({
      common: { title: 'Plain song' },
      format: { duration: 60, bitrate: 320_000, container: 'mp3' },
    } as Awaited<ReturnType<typeof parseBlob>>)
    const file = new File(['audio'], 'plain.mp3', { type: 'audio/mpeg' })
    await expect(parseUploadMetadata(file)).resolves.toMatchObject({
      ok: true,
      data: { gainDb: 0, peak: 0, loudnessSource: null },
    })
  })
})
