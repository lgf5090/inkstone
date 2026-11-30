// @vitest-environment node
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

const css = readFileSync(new URL('../src/client/features/clouddrive/files/render-budget.css', import.meta.url), 'utf8')
const fileCss = readFileSync(new URL('../src/client/features/clouddrive/files/files.css', import.meta.url), 'utf8')

describe('CloudDrive offscreen render budget', () => {
  it('uses browser-native deferred rendering for list, grid and gallery items', () => {
    expect(css).toContain('content-visibility: auto')
    expect(css).toContain('contain-intrinsic-size: auto var(--cd-row-height)')
    expect(css).toContain('contain-intrinsic-size: auto calc(var(--cd-icon-size) + 48px)')
    expect(css).toContain('contain-intrinsic-size: auto 96px')
  })

  it('keeps the name column readable when optional columns collapse', () => {
    expect(fileCss).toContain('min-inline-size: 560px')
    expect(fileCss).toContain('min-inline-size: 180px')
    expect(fileCss).not.toContain('contain-intrinsic-size')
  })
})
