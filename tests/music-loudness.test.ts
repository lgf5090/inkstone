// @vitest-environment jsdom
import { describe, expect, it } from 'vitest'
import { readMusicLoudnessTags } from '../src/shared/music/loudness'
import { normalizationGainFrom } from '../src/client/features/music/store/player'
import { sanitizeUploadMetadata } from '../src/worker/music/metadata'

describe('embedded track loudness', () => {
  it('reads ReplayGain decibels and linear peak', () => {
    expect(readMusicLoudnessTags({
      common: {
        replaygain_track_gain: { dB: -6.5, ratio: 0.473 },
        replaygain_track_peak: { dB: -0.2, ratio: 0.977 },
      },
    })).toEqual({ gainDb: -6.5, peak: 0.977, loudnessSource: 'replaygain' })
  })

  it('converts ratio-only ReplayGain tags to decibels', () => {
    expect(readMusicLoudnessTags({
      common: { replaygain_track_gain_ratio: 0.5, replaygain_track_peak_ratio: 0.9 },
    })).toEqual({ gainDb: 20 * Math.log10(0.5), peak: 0.9, loudnessSource: 'replaygain' })
  })

  it('converts R128 track gain to the -18 LUFS target and clamps invalid peaks', () => {
    expect(readMusicLoudnessTags({
      native: { R128_TRACK_GAIN: '-3.2 dB', r128_track_peak: '1.8' },
    })).toEqual({ gainDb: -8.2, peak: 1.8, loudnessSource: 'r128' })
    expect(readMusicLoudnessTags({ native: { R128_TRACK_GAIN: '2 dB', R128_TRACK_PEAK: '99' } }))
      .toEqual({ gainDb: -3, peak: 4, loudnessSource: 'r128' })
  })

  it('returns no tags for missing or malformed values', () => {
    expect(readMusicLoudnessTags({ common: {}, native: {} })).toBeNull()
    expect(readMusicLoudnessTags({ common: { replaygain_track_peak_ratio: 0.9 } })).toBeNull()
    expect(readMusicLoudnessTags({ common: { replaygain_track_gain: { dB: 'not-a-number' } } })).toBeNull()
  })

  it('sanitizes client-reported loudness at the server boundary', () => {
    expect(sanitizeUploadMetadata({ gainDb: -99, peak: 99, loudnessSource: 'r128' }, 'Song'))
      .toMatchObject({ gainDb: -60, peak: 4, loudnessSource: 'r128' })
    expect(sanitizeUploadMetadata({ gainDb: 'bad', peak: null, loudnessSource: 'other' }, 'Song'))
      .toMatchObject({ gainDb: 0, peak: 0, loudnessSource: null })
  })

  it('keeps the provider preamp out of embedded tag normalization', () => {
    expect(normalizationGainFrom(-6, 0, 0)).toBeCloseTo(Math.pow(10, -6 / 20), 5)
    expect(normalizationGainFrom(-6, 0)).toBeCloseTo(Math.pow(10, -2 / 20), 5)
    expect(normalizationGainFrom(3, 0.5, 0)).toBeCloseTo(Math.pow(10, 3 / 20), 5)
  })
})
