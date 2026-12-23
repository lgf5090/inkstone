import { describe, expect, it } from 'vitest'
import { ADDRESS_LIMITS } from '@shared/tools/address/constants'
import { addressConfigPath, parseAddressConfig } from './deep-link'

describe('address config deep links', () => {
  it('round-trips a generator configuration', () => {
    const path = addressConfigPath('generator', {
      country: 'jp',
      regionCode: 'TK',
      displayMode: 'native',
      seed: 'abc',
      fieldKeys: ['firstName', 'fullAddress', 'unit'],
    })
    const search = path.slice(path.indexOf('?'))
    expect(path.startsWith('/tools/address?view=generator')).toBe(true)
    expect(parseAddressConfig(search)).toEqual({
      country: 'jp',
      regionCode: 'TK',
      displayMode: 'native',
      seed: 'abc',
      fieldKeys: ['firstName', 'fullAddress', 'unit'],
    })
  })

  it('parses batch options and drops invalid values', () => {
    const parsed = parseAddressConfig(
      '?view=batch&country=us&count=20&format=sql&seed=x&region=ZZ&mode=bad&fields=city,badKey',
    )
    expect(parsed).toEqual({
      country: 'us',
      count: 20,
      format: 'sql',
      seed: 'x',
      fieldKeys: ['city'],
    })
  })

  it('clamps oversized seeds and rejects out-of-range counts', () => {
    const longSeed = 'a'.repeat(ADDRESS_LIMITS.maxSeedLength + 20)
    const parsed = parseAddressConfig(`?country=gb&count=${ADDRESS_LIMITS.maxBatchCount + 1}&seed=${longSeed}`)
    expect(parsed.count).toBeUndefined()
    expect(parsed.seed).toHaveLength(ADDRESS_LIMITS.maxSeedLength)
  })
})