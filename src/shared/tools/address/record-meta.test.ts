import { describe, expect, it } from 'vitest'
import { ADDRESS_LIMITS } from './constants'
import {
  isValidAddressCategory,
  isValidAddressTag,
  normalizeAddressCategory,
  normalizeAddressTag,
  normalizeAddressTags,
} from './record-meta'

describe('address record metadata', () => {
  it('collapses whitespace in tags and categories', () => {
    expect(normalizeAddressTag('  client   work  ')).toBe('client work')
    expect(normalizeAddressCategory('  Key   accounts ')).toBe('Key accounts')
  })

  it('deduplicates tags case-insensitively and keeps the first spelling', () => {
    expect(normalizeAddressTags(['Work', ' work ', 'VIP', 'vip', '', 'Priority'])).toEqual([
      'Work',
      'VIP',
      'Priority',
    ])
  })

  it('rejects tags that would break the stored JSON or exceed the limits', () => {
    expect(isValidAddressTag('client-work')).toBe(true)
    expect(isValidAddressTag('客户 A')).toBe(true)
    expect(isValidAddressTag('bad"tag')).toBe(false)
    expect(isValidAddressTag('bad\\tag')).toBe(false)
    expect(isValidAddressTag('x'.repeat(ADDRESS_LIMITS.maxTagLength + 1))).toBe(false)
  })

  it('validates category length and control characters', () => {
    expect(isValidAddressCategory('Clients')).toBe(true)
    expect(isValidAddressCategory('')).toBe(true)
    expect(isValidAddressCategory('x'.repeat(ADDRESS_LIMITS.maxCategoryLength + 1))).toBe(false)
    expect(isValidAddressCategory('bad\u0000category')).toBe(false)
  })
})
