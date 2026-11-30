import { describe, expect, it } from 'vitest'
import { BlogAssetUrlSchema, BlogSettingPatchSchema } from './validation'

describe('blog asset URL validation', () => {
  it('allows public and site-relative URLs', () => {
    expect(BlogAssetUrlSchema.safeParse('https://example.com/a.png').success).toBe(true)
    expect(BlogAssetUrlSchema.safeParse('/api/blog/assets/a1').success).toBe(true)
  })

  it('rejects script and protocol-relative URLs', () => {
    expect(BlogAssetUrlSchema.safeParse('javascript:alert(1)').success).toBe(false)
    expect(BlogAssetUrlSchema.safeParse('//evil.example/a.png').success).toBe(false)
  })
})

describe('blog setting patch validation', () => {
  it('accepts a settings group object', () => {
    expect(BlogSettingPatchSchema.safeParse({ key: 'site', value: { title: 'Inkstone' } }).success).toBe(true)
  })

  it('rejects null and non-object settings values', () => {
    expect(BlogSettingPatchSchema.safeParse({ key: 'site', value: null }).success).toBe(false)
    expect(BlogSettingPatchSchema.safeParse({ key: 'site', value: [] }).success).toBe(false)
    expect(BlogSettingPatchSchema.safeParse({ key: 'site', value: 'broken' }).success).toBe(false)
  })
})
