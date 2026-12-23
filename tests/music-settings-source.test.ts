import { describe, expect, it } from 'vitest'
import { normalizeMusicSettings } from '../src/worker/music/settings'

describe('per-source music quality settings', () => {
  it('keeps valid overrides and drops unknown sources or qualities', () => {
    const settings = normalizeMusicSettings({
      sourceQuality: { qq: 'lossless', kugou: 'exhigh', nope: 'hires', bilibili: 'bad' },
      downloadQualityBySource: { subsonic: 'hires', netease: 'standard', qq: 'unknown' },
    })
    expect(settings.sourceQuality).toEqual({ qq: 'lossless', kugou: 'exhigh' })
    expect(settings.downloadQualityBySource).toEqual({ subsonic: 'hires', netease: 'standard' })
  })

  it('defaults to empty maps so older stored settings still normalize', () => {
    const settings = normalizeMusicSettings({ quality: 'lossless' })
    expect(settings.sourceQuality).toEqual({})
    expect(settings.downloadQualityBySource).toEqual({})
  })
})