import { describe, expect, it } from 'vitest'
import type { AddressCountryCode, GeneratedAddress } from '../types'
import { ADDRESS_COUNTRY_CODES } from '../constants'
import { generateAddress } from './generate'
import { isLuhnValid } from './payment-card'

function withoutTimestamp(address: GeneratedAddress): Omit<GeneratedAddress, 'generatedAt'> {
  const { generatedAt: _generatedAt, ...rest } = address
  return rest
}

describe('address generation', () => {
  it('reproduces the same profile for the same seed', () => {
    const options = {
      country: 'us' as AddressCountryCode,
      regionCode: 'CA',
      displayMode: 'ui' as const,
      seed: 'repeatable-seed',
      locale: 'en-US' as const,
    }
    const first = generateAddress(options)
    const second = generateAddress(options)
    expect(withoutTimestamp(second)).toEqual(withoutTimestamp(first))
  })

  it('generates every country with a complete profile', () => {
    for (const country of ADDRESS_COUNTRY_CODES) {
      const address = generateAddress({
        country,
        displayMode: 'ui',
        seed: `${country}-profile`,
        locale: 'zh-CN',
      })
      expect(address.country, country).toBe(country)
      expect(address.firstName.length, country).toBeGreaterThan(0)
      expect(address.lastName.length, country).toBeGreaterThan(0)
      expect(address.street.length, country).toBeGreaterThan(0)
      expect(address.city.length, country).toBeGreaterThan(0)
      expect(address.regionName.length, country).toBeGreaterThan(0)
      expect(address.state, country).toBe(address.regionName)
      expect(address.stateCode, country).toBe(address.regionCode)
      expect(address.zip.length, country).toBeGreaterThan(0)
      expect(address.fullAddress.length, country).toBeGreaterThan(0)
      expect(address.countryName.length, country).toBeGreaterThan(0)
      expect(address.phone.startsWith('+'), country).toBe(true)
      expect(address.email).toContain('@')
      expect(address.birthday, country).toMatch(/^\d{4}-\d{2}-\d{2}$/)
      expect(address.idNumber.length, country).toBeGreaterThan(0)
      expect(address.passportNumber.length, country).toBeGreaterThan(0)
      expect(isLuhnValid(address.cardNumber), country).toBe(true)
      expect(address.occupation.length, country).toBeGreaterThan(0)
      expect(address.companyName.length, country).toBeGreaterThan(0)
      expect(address.username.length, country).toBeGreaterThan(0)
      expect(address.password.length, country).toBeGreaterThanOrEqual(12)
      expect(address.height.length, country).toBeGreaterThan(0)
      expect(address.weight.length, country).toBeGreaterThan(0)
      expect(address.guid.length, country).toBe(36)
      expect(address.seed, country).toBe(`${country}-profile`)
      expect(address.generatedAt, country).toBeGreaterThan(0)
    }
  })

  it('keeps a Chinese ID birthday consistent with the generated birthday', () => {
    const address = generateAddress({
      country: 'cn',
      regionCode: 'GD',
      displayMode: 'ui',
      seed: 'cn-check',
      locale: 'zh-CN',
    })
    const compact = address.birthday.replace(/-/g, '')
    expect(address.idNumber.slice(6, 14)).toBe(compact)
    expect(address.idNumber).toMatch(/^\d{17}[\dX]$/)
  })

  it('resolves names in the requested display mode', () => {
    const native = generateAddress({
      country: 'jp',
      displayMode: 'native',
      seed: 'jp-native',
      locale: 'en-US',
    })
    const english = generateAddress({
      country: 'jp',
      displayMode: 'ui',
      seed: 'jp-native',
      locale: 'en-US',
    })
    expect(native.city.length).toBeGreaterThan(0)
    expect(english.city.length).toBeGreaterThan(0)

    const hongKong = generateAddress({
      country: 'hk',
      displayMode: 'native',
      seed: 'hk-native',
      locale: 'en-US',
    })
    expect(hongKong.fullAddress).toContain('香港')
    expect(hongKong.countryName).toContain('中國香港')
  })
})
