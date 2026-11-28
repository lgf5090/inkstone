import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { NAV_ICON_PATH_PREFIX, NAV_LIMITS, navIconPath } from '../src/shared/nav/model'
import { COMMON_FAVICON_PATHS, DEFAULT_FAVICON_PATH, faviconUrl } from '../src/shared/nav/favicon-paths'

describe('navigation layout conventions', () => {
  it('keeps static pixel dimensions out of Nav component classes', () => {
    const files = [
      'src/client/features/nav/NavApp.tsx',
      'src/client/features/nav/NavCategories.tsx',
      'src/client/features/nav/NavChecker.tsx',
      'src/client/features/nav/NavLinkCard.tsx',
    ]
    expect(files.filter((file) => /\[-?\d+(?:\.\d+)?px\]/.test(readFileSync(file, 'utf8')))).toEqual([])
  })

  it('uses shared limits and icon paths', () => {
    expect(NAV_LIMITS.navTitle).toBe(60)
    expect(NAV_LIMITS.categoryName).toBe(60)
    expect(navIconPath('a'.repeat(26))).toBe(`${NAV_ICON_PATH_PREFIX}${'a'.repeat(26)}`)
    expect(COMMON_FAVICON_PATHS).toContain(DEFAULT_FAVICON_PATH)
    expect(faviconUrl('https://example.com')).toBe('https://example.com/favicon.ico')
  })
})
