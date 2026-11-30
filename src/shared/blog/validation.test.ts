import { describe, expect, it } from 'vitest'
import { BlogSettingPatchSchema } from './validation'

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
