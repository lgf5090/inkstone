import { describe, expect, it } from 'vitest'
import type { AddressCountryCode } from '../types'
import { ADDRESS_COUNTRIES, getCountryData } from './index'

const EXPECTED: Record<string, { regions: number; cities: number }> = {
  us: { regions: 51, cities: 251 },
  ca: { regions: 8, cities: 40 },
  gb: { regions: 4, cities: 20 },
  au: { regions: 8, cities: 40 },
  de: { regions: 8, cities: 36 },
  fr: { regions: 8, cities: 40 },
  cn: { regions: 33, cities: 163 },
  hk: { regions: 3, cities: 25 },
  jp: { regions: 8, cities: 40 },
  sg: { regions: 5, cities: 25 },
  tr: { regions: 6, cities: 30 },
  ru: { regions: 10, cities: 37 },
}

describe('address country data', () => {
  it('ships all twelve countries', () => {
    expect(ADDRESS_COUNTRIES).toHaveLength(12)
    expect(new Set(ADDRESS_COUNTRIES.map((country) => country.code)).size).toBe(12)
  })

  it('keeps the reference region and city counts', () => {
    for (const [code, expected] of Object.entries(EXPECTED)) {
      const country = getCountryData(code as AddressCountryCode)
      expect(Object.keys(country.regions), code).toHaveLength(expected.regions)
      const cities = Object.values(country.regions).reduce(
        (total, region) => total + region.cities.length,
        0,
      )
      expect(cities, code).toBe(expected.cities)
    }
  })

  it('gives every country names, streets and people', () => {
    for (const country of ADDRESS_COUNTRIES) {
      expect(country.names.en.length, country.code).toBeGreaterThan(0)
      expect(country.names.zhCN.length, country.code).toBeGreaterThan(0)
      expect(country.streets.length, country.code).toBeGreaterThan(0)
      expect(country.firstNames.length, country.code).toBeGreaterThan(0)
      expect(country.lastNames.length, country.code).toBeGreaterThan(0)
      expect(country.phoneAreaCodes.length, country.code).toBeGreaterThan(0)
    }
  })

  it('gives every region cities and both display names', () => {
    for (const country of ADDRESS_COUNTRIES) {
      for (const [code, region] of Object.entries(country.regions)) {
        expect(region.cities.length, `${country.code}.${code}`).toBeGreaterThan(0)
        expect(region.names.en.length, `${country.code}.${code}`).toBeGreaterThan(0)
        expect(region.names.zhCN.length, `${country.code}.${code}`).toBeGreaterThan(0)
        for (const city of region.cities) {
          expect(city.names.en.length, `${country.code}.${code}`).toBeGreaterThan(0)
          expect(city.names.zhCN.length, `${country.code}.${code}`).toBeGreaterThan(0)
        }
      }
    }
  })
})
