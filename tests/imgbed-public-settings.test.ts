// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { IMGBED_SETTINGS_DEFAULTS, parseOthersSettings } from '../src/shared/imgbed/settings'

describe('imgbed public gallery settings', () => {
  it('keeps original names hidden by default and accepts an explicit opt-in', () => {
    expect(IMGBED_SETTINGS_DEFAULTS.others.publicBrowse.showOriginalNames).toBe(false)
    expect(IMGBED_SETTINGS_DEFAULTS.others.publicBrowse.showTags).toBe(false)
    expect(parseOthersSettings({ publicBrowse: { enabled: true, allowedDir: '*', showOriginalNames: true } }).publicBrowse.showOriginalNames).toBe(true)
    expect(parseOthersSettings({ publicBrowse: { enabled: true, allowedDir: '*', showTags: true } }).publicBrowse.showTags).toBe(true)
    expect(parseOthersSettings({ publicBrowse: { enabled: true, allowedDir: '*' } }).publicBrowse.showOriginalNames).toBe(false)
  })
})
