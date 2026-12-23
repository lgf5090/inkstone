import { describe, expect, it } from 'vitest'
import type { AddressCountryCode } from '../types'
import { ADDRESS_COUNTRIES, getCountryData } from './index'

const EXPECTED: Record<string, { regions: number; cities: number; districts: number }> = {
  us: { regions: 51, cities: 251, districts: 0 },
  ca: { regions: 8, cities: 40, districts: 0 },
  gb: { regions: 4, cities: 20, districts: 0 },
  au: { regions: 8, cities: 40, districts: 0 },
  de: { regions: 8, cities: 36, districts: 0 },
  fr: { regions: 8, cities: 40, districts: 0 },
  cn: { regions: 31, cities: 139, districts: 155 },
  hk: { regions: 3, cities: 25, districts: 0 },
  jp: { regions: 8, cities: 40, districts: 0 },
  sg: { regions: 5, cities: 25, districts: 0 },
  tr: { regions: 6, cities: 30, districts: 0 },
  ru: { regions: 10, cities: 37, districts: 0 },
  tw: { regions: 6, cities: 18, districts: 0 },
  kr: { regions: 8, cities: 16, districts: 32 },
  it: { regions: 8, cities: 16, districts: 0 },
  es: { regions: 8, cities: 16, districts: 0 },
  nl: { regions: 8, cities: 16, districts: 0 },
  my: { regions: 8, cities: 16, districts: 0 },
  th: { regions: 6, cities: 12, districts: 24 },
  ph: { regions: 8, cities: 16, districts: 32 },
  ar: { regions: 8, cities: 16, districts: 0 },
  vn: { regions: 6, cities: 12, districts: 24 },
  br: { regions: 6, cities: 12, districts: 0 },
  in: { regions: 6, cities: 12, districts: 0 },
  id: { regions: 6, cities: 12, districts: 0 },
  mx: { regions: 6, cities: 12, districts: 0 },
  za: { regions: 6, cities: 12, districts: 0 },
  nz: { regions: 6, cities: 12, districts: 0 },
  ie: { regions: 4, cities: 8, districts: 0 },
  ch: { regions: 6, cities: 12, districts: 0 },
  se: { regions: 6, cities: 12, districts: 0 },
  no: { regions: 6, cities: 12, districts: 0 },
}

describe('address country data', () => {
  it('ships all thirty-two countries', () => {
    expect(ADDRESS_COUNTRIES).toHaveLength(32)
    expect(new Set(ADDRESS_COUNTRIES.map((country) => country.code)).size).toBe(32)
  })

  it('keeps the reference region, city and district counts', () => {
    for (const [code, expected] of Object.entries(EXPECTED)) {
      const country = getCountryData(code as AddressCountryCode)
      expect(Object.keys(country.regions), code).toHaveLength(expected.regions)
      const cities = Object.values(country.regions).reduce(
        (total, region) => total + region.cities.length,
        0,
      )
      expect(cities, code).toBe(expected.cities)
      const districts = Object.values(country.regions).reduce(
        (total, region) =>
          total + region.cities.reduce((sum, city) => sum + (city.districts?.length ?? 0), 0),
        0,
      )
      expect(districts, code).toBe(expected.districts)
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
          for (const district of city.districts ?? []) {
            expect(district.code.length, `${country.code}.${code}`).toBeGreaterThan(0)
            expect(district.names.en.length, `${country.code}.${code}`).toBeGreaterThan(0)
            expect(district.names.zhCN.length, `${country.code}.${code}`).toBeGreaterThan(0)
          }
        }
      }
    }
  })

  it('keeps district codes unique', () => {
    const codes = new Set<string>()
    for (const country of ADDRESS_COUNTRIES) {
      for (const region of Object.values(country.regions)) {
        for (const city of region.cities) {
          for (const district of city.districts ?? []) {
            expect(codes.has(district.code), district.code).toBe(false)
            codes.add(district.code)
          }
        }
      }
    }
  })
})
