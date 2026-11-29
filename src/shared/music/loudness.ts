export type MusicLoudnessSource = 'replaygain' | 'r128'

export interface MusicLoudnessTags {
  gainDb: number
  peak: number
  loudnessSource: MusicLoudnessSource
}

function numberValue(value: unknown): number | null {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null
  if (typeof value === 'string') {
    const match = /-?\d+(?:\.\d+)?/.exec(value)
    if (match) return Number(match[0])
  }
  return null
}

function ratioValue(value: unknown): number | null {
  if (!value || typeof value !== 'object') return null
  const ratio = value as { dB?: unknown; ratio?: unknown }
  const db = numberValue(ratio.dB)
  if (db !== null) return db
  const linear = numberValue(ratio.ratio)
  return linear !== null && linear > 0 ? 20 * Math.log10(linear) : null
}

function peakValue(value: unknown): number | null {
  if (!value || typeof value !== 'object') return null
  const ratio = value as { dB?: unknown; ratio?: unknown }
  const linear = numberValue(ratio.ratio)
  if (linear !== null && linear > 0) return linear
  const db = numberValue(ratio.dB)
  return db !== null ? Math.pow(10, db / 20) : null
}

function linearRatioToDb(value: number): number {
  return value > 0 ? 20 * Math.log10(value) : 0
}

function nativeValue(native: Record<string, unknown>, names: readonly string[]): unknown {
  for (const [key, value] of Object.entries(native)) {
    if (names.includes(key.toUpperCase())) return value
  }
  return undefined
}

export function readMusicLoudnessTags(metadata: {
  common?: {
    replaygain_track_gain?: unknown
    replaygain_track_peak?: unknown
    replaygain_track_gain_ratio?: unknown
    replaygain_track_peak_ratio?: unknown
  }
  native?: object
}): MusicLoudnessTags | null {
  const common = metadata.common ?? {}
  const replayGain = common.replaygain_track_gain
  const replayPeak = common.replaygain_track_peak
  const gainRatio = numberValue(common.replaygain_track_gain_ratio)
  const peakRatio = numberValue(common.replaygain_track_peak_ratio)
  const gainDb = ratioValue(replayGain) ?? (gainRatio !== null ? linearRatioToDb(gainRatio) : null)
  const peak = peakValue(replayPeak) ?? peakRatio
  if (gainDb !== null) {
    return {
      gainDb: Math.max(-60, Math.min(60, gainDb)),
      peak: Math.max(0, Math.min(4, peak ?? 0)),
      loudnessSource: 'replaygain',
    }
  }

  const native = (metadata.native ?? {}) as Record<string, unknown>
  const r128Gain = numberValue(nativeValue(native, ['R128_TRACK_GAIN']))
  const r128Peak = numberValue(nativeValue(native, ['R128_TRACK_PEAK']))
  if (r128Gain === null) return null
  return {
    gainDb: Math.max(-60, Math.min(60, r128Gain - 5)),
    peak: Math.max(0, Math.min(4, r128Peak ?? 0)),
    loudnessSource: 'r128',
  }
}
