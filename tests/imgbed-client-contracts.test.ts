// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { picgoConfig, picListConfig, sharexConfig, upicConfig } from '../src/client/features/imgbed/client-config'
import { IMGBED_CLIENT_PROFILES, isImgbedClientProfile } from '../src/shared/imgbed/client-profiles'

describe('imgbed third-party client contracts', () => {
  it('keeps every HTTP client on the absolute-URL single-file contract', () => {
    const configs = [picgoConfig('https://img.example', 'img_token', 'cfr2'), picListConfig('https://img.example', 'img_token', 'cfr2'), upicConfig('https://img.example', 'img_token', 'cfr2')]
    for (const config of configs) {
      const url = 'url' in config ? config.url : 'apiUrl' in config ? config.apiUrl : config.endpoint
      expect(url).toContain('returnFormat=full')
      expect(url).toContain('/api/imgbed/upload')
    }
    expect(picgoConfig('https://img.example', 'img_token', 'cfr2').paramName).toBe('file')
    expect(picListConfig('https://img.example', 'img_token', 'cfr2').formDataKey).toBe('file')
    expect(upicConfig('https://img.example', 'img_token', 'cfr2').fileField).toBe('file')
  })

  it('uses the official ShareX response field instead of a fictitious ResponsePath', () => {
    const config = sharexConfig('https://img.example', 'img_token', 'cfr2')
    expect(config.URL).toBe('{json:[0].url}')
    expect(config).not.toHaveProperty('ResponsePath')
  })

  it('rejects unknown profiles without changing the standard upload route', () => {
    expect(IMGBED_CLIENT_PROFILES).toEqual(['custom-image-auto-uploader', 'image-auto-upload-remote'])
    expect(isImgbedClientProfile('custom-image-auto-uploader')).toBe(true)
    expect(isImgbedClientProfile('unknown')).toBe(false)
  })
})
