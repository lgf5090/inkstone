import { describe, expect, it } from 'vitest'
import { blogDayKey } from './time'

describe('blogDayKey', () => {
  it('uses the site timezone at the day boundary', () => {
    const instant = Date.UTC(2025, 11, 31, 16, 30)
    expect(blogDayKey(instant, 'Asia/Shanghai')).toBe('2026-01-01')
    expect(blogDayKey(instant, 'UTC')).toBe('2025-12-31')
  })
})
