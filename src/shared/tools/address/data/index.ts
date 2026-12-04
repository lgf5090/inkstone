import type { AddressCountryCode } from '../types'
import type { CountryData } from './types'
import { US_COUNTRY } from './us'
import { CA_COUNTRY } from './ca'
import { GB_COUNTRY } from './gb'
import { AU_COUNTRY } from './au'
import { DE_COUNTRY } from './de'
import { FR_COUNTRY } from './fr'
import { CN_COUNTRY } from './cn'
import { HK_COUNTRY } from './hk'
import { JP_COUNTRY } from './jp'
import { SG_COUNTRY } from './sg'
import { TR_COUNTRY } from './tr'
import { RU_COUNTRY } from './ru'

export const ADDRESS_COUNTRIES: readonly CountryData[] = [
  US_COUNTRY,
  CA_COUNTRY,
  GB_COUNTRY,
  AU_COUNTRY,
  DE_COUNTRY,
  FR_COUNTRY,
  CN_COUNTRY,
  HK_COUNTRY,
  JP_COUNTRY,
  SG_COUNTRY,
  TR_COUNTRY,
  RU_COUNTRY,
]

const COUNTRY_MAP = Object.fromEntries(
  ADDRESS_COUNTRIES.map((country) => [country.code, country]),
) as Record<AddressCountryCode, CountryData>

export function getCountryData(code: AddressCountryCode): CountryData {
  const country = COUNTRY_MAP[code]
  if (!country) throw new Error(`Unknown address country: ${code}`)
  return country
}

export function isAddressCountry(value: string): value is AddressCountryCode {
  return Object.prototype.hasOwnProperty.call(COUNTRY_MAP, value)
}

export function getRegionData(code: AddressCountryCode, regionCode: string) {
  return COUNTRY_MAP[code]?.regions[regionCode]
}

export { US_COUNTRY, CA_COUNTRY, GB_COUNTRY, AU_COUNTRY, DE_COUNTRY, FR_COUNTRY, CN_COUNTRY, HK_COUNTRY, JP_COUNTRY, SG_COUNTRY, TR_COUNTRY, RU_COUNTRY }
