import { describe, expect, it } from 'vitest'
import type { AddressCountryCode } from '../types'
import { ADDRESS_COUNTRY_CODES } from '../constants'
import { generateAddress } from './generate'
import {
  ADDRESS_VALIDATION_RULES,
  isValidPhoneNumber,
  isValidPostalCode,
  validateGeneratedAddress,
} from './validation'

const LATIN_NAME_COUNTRIES: AddressCountryCode[] = [
  'cn',
  'hk',
  'tw',
  'jp',
  'kr',
  'th',
  'vn',
  'ru',
]

describe('address validation metadata', () => {
  it('has postal and phone rules for every country', () => {
    for (const country of ADDRESS_COUNTRY_CODES) {
      expect(ADDRESS_VALIDATION_RULES[country].postalPattern, country).toBeInstanceOf(RegExp)
      expect(ADDRESS_VALIDATION_RULES[country].phonePattern, country).toBeInstanceOf(RegExp)
    }
  })

  it('generates internally consistent records for all countries', () => {
    for (const country of ADDRESS_COUNTRY_CODES) {
      for (let index = 0; index < 5; index += 1) {
        const address = generateAddress({
          country,
          displayMode: 'ui',
          seed: `${country}:validation:${index}`,
          locale: index % 2 === 0 ? 'zh-CN' : 'en-US',
        })
        expect(validateGeneratedAddress(address), `${country}:${index}`).toEqual([])
        expect(isValidPostalCode(country, address.zip), `${country}:${index}`).toBe(true)
        expect(isValidPhoneNumber(country, address.phone), `${country}:${index}`).toBe(true)
        expect(address.stateFull.length, `${country}:${index}`).toBeGreaterThan(0)
        expect(address.translatedAddress.length, `${country}:${index}`).toBeGreaterThan(0)
        expect(address.translatedAddressZh.length, `${country}:${index}`).toBeGreaterThan(0)
        expect(address.fullNameTransliterated.length, `${country}:${index}`).toBeGreaterThan(0)
      }
    }
  })

  it('requires districts where the address format has a district level', () => {
    for (const country of ['cn', 'ph', 'vn'] as const) {
      expect(ADDRESS_VALIDATION_RULES[country].requiresDistrict, country).toBe(true)
      const address = generateAddress({
        country,
        displayMode: 'ui',
        seed: `${country}:district`,
        locale: 'zh-CN',
      })
      expect(address.district.length, country).toBeGreaterThan(0)
      expect(address.fullAddress, country).toContain(address.district)
    }
  })

  it('romanizes names for non-Latin name pools', () => {
    for (const country of LATIN_NAME_COUNTRIES) {
      for (let index = 0; index < 5; index += 1) {
        const address = generateAddress({
          country,
          displayMode: 'native',
          seed: `${country}:transliteration:${index}`,
          locale: 'zh-CN',
        })
        expect(address.fullNameTransliterated, `${country}:${index}`).toMatch(/^[A-Za-z' -]+$/)
      }
    }
  })

  it('uses reserved fictional phone ranges for supported countries', () => {
    for (let index = 0; index < 10; index += 1) {
      const us = generateAddress({ country: 'us', displayMode: 'ui', seed: `us-reserved:${index}`, locale: 'en-US' })
      expect(us.phone, us.phone).toMatch(/^\+1-\d{3}-555-01\d{2}$/)
      const ca = generateAddress({ country: 'ca', displayMode: 'ui', seed: `ca-reserved:${index}`, locale: 'en-US' })
      expect(ca.phone, ca.phone).toMatch(/^\+1-\d{3}-555-01\d{2}$/)
      const gb = generateAddress({ country: 'gb', displayMode: 'ui', seed: `gb-reserved:${index}`, locale: 'en-US' })
      expect(gb.phone, gb.phone).toMatch(/^\+44-7700-900\d{3}$/)
      const au = generateAddress({ country: 'au', displayMode: 'ui', seed: `au-reserved:${index}`, locale: 'en-US' })
      expect(au.phone, au.phone).toMatch(/^\+61-2-5550-\d{4}$/)
    }
  })

  it('rejects a wrong postal code or phone number', () => {
    const address = generateAddress({
      country: 'us',
      displayMode: 'ui',
      seed: 'reject',
      locale: 'en-US',
    })
    expect(validateGeneratedAddress({ ...address, zip: 'ABC' })).toContain(
      'postal code "ABC" is invalid',
    )
    expect(validateGeneratedAddress({ ...address, phone: '+1-000' })).toContain(
      'phone "+1-000" is invalid',
    )
  })
})
