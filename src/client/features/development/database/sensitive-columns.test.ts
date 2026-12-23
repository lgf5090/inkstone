// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest'
import { isSensitiveColumn, maskRows, maskValue, readMaskPreference, writeMaskPreference, readMaskRules, writeMaskRules } from './sensitive-columns'

afterEach(() => {
  writeMaskRules([])
  localStorage.clear()
})

describe('sensitive column masking', () => {
  it('detects password, token and credential style column names', () => {
    expect(isSensitiveColumn('password')).toBe(true)
    expect(isSensitiveColumn('user_password')).toBe(true)
    expect(isSensitiveColumn('apiKey')).toBe(true)
    expect(isSensitiveColumn('refresh_token')).toBe(true)
    expect(isSensitiveColumn('card_number')).toBe(true)
    expect(isSensitiveColumn('created_at')).toBe(false)
    expect(isSensitiveColumn('notes')).toBe(false)
  })

  it('masks only the sensitive columns and keeps NULL visible', () => {
    const rows = maskRows(['id', 'password', 'note'], [[1, 'secret', 'hello'], [2, null, null]])
    expect(rows).toEqual([[1, '••••', 'hello'], [2, null, null]])
    expect(maskValue(null)).toBeNull()
    expect(maskValue('x')).toBe('••••')
  })

  it('persists the toggle', () => {
    expect(readMaskPreference()).toBe(false)
    writeMaskPreference(true)
    expect(readMaskPreference()).toBe(true)
  })

  it('masks custom patterns with custom replacement and drops invalid patterns', () => {
    writeMaskRules([{ pattern: 'phone', replacement: '***' }, { pattern: '[', replacement: 'x' }])
    expect(readMaskRules()).toEqual([{ pattern: 'phone', replacement: '***' }])
    const rows = maskRows(['id', 'mobile_phone'], [[1, '13800000000']])
    expect(rows).toEqual([[1, '***']])
  })
})
