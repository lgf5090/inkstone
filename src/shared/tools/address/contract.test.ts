import { describe, expect, it } from 'vitest'
import { ADDRESS_COUNTRY_CODES, ADDRESS_LIMITS } from './constants'
import { ADDRESS_FIELD_KEYS } from './fields'
import { GeneratedAddressSchema } from './schemas'
import { generateAddress } from './engine/generate'
import { validateGeneratedAddress } from './engine/validation'

function withoutTimestamp<T extends { generatedAt: number }>(value: T): Omit<T, 'generatedAt'> {
  const { generatedAt: _generatedAt, ...rest } = value
  return rest
}

describe('address generated contract', () => {
  it('covers every field key and metadata in the generated address schema', () => {
    const shape = GeneratedAddressSchema.shape
    for (const key of ADDRESS_FIELD_KEYS) {
      expect(Object.prototype.hasOwnProperty.call(shape, key), key).toBe(true)
    }
    expect(Object.prototype.hasOwnProperty.call(shape, 'seed')).toBe(true)
    expect(Object.prototype.hasOwnProperty.call(shape, 'generatedAt')).toBe(true)
  })

  it('produces schema-valid, finite records across all countries, modes and locales', () => {
    for (const country of ADDRESS_COUNTRY_CODES) {
      for (const displayMode of ['ui', 'native'] as const) {
        for (const locale of ['zh-CN', 'en-US'] as const) {
          const seed = `${country}:${displayMode}:${locale}:matrix`
          const address = generateAddress({ country, displayMode, seed, locale })
          expect(validateGeneratedAddress(address), seed).toEqual([])
          expect(GeneratedAddressSchema.safeParse(address).success, seed).toBe(true)
          for (const [key, value] of Object.entries(address)) {
            expect(value, `${seed}:${key}`).not.toBeUndefined()
            if (typeof value === 'number') expect(Number.isFinite(value), `${seed}:${key}`).toBe(true)
            if (typeof value === 'string') expect(value.length, `${seed}:${key}`).toBeLessThanOrEqual(ADDRESS_LIMITS.maxRecordBytes)
          }
          expect(address.seed, seed).toBe(seed)
        }
      }
    }
  })

  it('keeps a fixed seed snapshot stable across calls', () => {
    const options = {
      country: 'us' as const,
      regionCode: 'CA',
      displayMode: 'native' as const,
      seed: 'contract-snapshot-seed',
      locale: 'en-US' as const,
    }
    const first = generateAddress(options)
    const second = generateAddress(options)
    expect(withoutTimestamp(second)).toEqual(withoutTimestamp(first))
    expect(first.seed).toBe('contract-snapshot-seed')
    expect(first.country).toBe('us')
    expect(first.regionCode).toBe('CA')
  })
})
