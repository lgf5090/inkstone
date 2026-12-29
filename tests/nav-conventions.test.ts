import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { DEFAULT_NAV_SETTINGS, NAV_ICON_PATH_PREFIX, NAV_LIMITS, navIconPath, semanticUrlKey } from '../src/shared/nav/model'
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

  it('keeps shared limits and icon paths', () => {
    expect(NAV_LIMITS.navTitle).toBe(60)
    expect(NAV_LIMITS.categoryName).toBe(60)
    expect(DEFAULT_NAV_SETTINGS.display).toMatchObject({ layout: 'grid', density: 'comfortable', columns: 'auto' })
    expect(navIconPath('a'.repeat(26))).toBe(`${NAV_ICON_PATH_PREFIX}${'a'.repeat(26)}`)
    expect(COMMON_FAVICON_PATHS).toContain(DEFAULT_FAVICON_PATH)
    expect(faviconUrl('https://example.com')).toBe('https://example.com/favicon.ico')
  })

  it('normalizes semantic URL duplicates without dropping meaningful query parameters', () => {
    expect(semanticUrlKey('https://Example.com:443/path?b=2&utm_source=x&a=1#section')).toBe(semanticUrlKey('http://example.com/path?a=1&b=2'))
    expect(semanticUrlKey('https://example.com/path?ref=meaningful')).not.toBe(semanticUrlKey('https://example.com/path'))
  })

  it('removes dead internals and uses public module entries', () => {
    expect(readFileSync('src/worker/nav/store.ts', 'utf8')).not.toContain('nextPinnedOrder')
    expect(readFileSync('src/shared/nav/validation.ts', 'utf8')).not.toContain('NavWebdavSettingsSchema')
    expect(readFileSync('src/worker/nav/ai.ts', 'utf8')).toContain("from '../assistant'")
    expect(readFileSync('src/worker/nav/backup.ts', 'utf8')).toContain("from '../backup'")
    expect(readFileSync('src/client/features/nav/useNavAppController.tsx', 'utf8')).toContain("from '@/features/chat/index'")
  })
})
