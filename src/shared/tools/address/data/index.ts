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
import { TW_COUNTRY } from './tw'
import { KR_COUNTRY } from './kr'
import { IT_COUNTRY } from './it'
import { ES_COUNTRY } from './es'
import { NL_COUNTRY } from './nl'
import { MY_COUNTRY } from './my'
import { TH_COUNTRY } from './th'
import { PH_COUNTRY } from './ph'
import { AR_COUNTRY } from './ar'
import { VN_COUNTRY } from './vn'
import { BR_COUNTRY } from './br'
import { IN_COUNTRY } from './in'
import { ID_COUNTRY } from './id'
import { MX_COUNTRY } from './mx'
import { ZA_COUNTRY } from './za'
import { NZ_COUNTRY } from './nz'
import { IE_COUNTRY } from './ie'
import { CH_COUNTRY } from './ch'
import { SE_COUNTRY } from './se'
import { NO_COUNTRY } from './no'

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
  TW_COUNTRY,
  KR_COUNTRY,
  IT_COUNTRY,
  ES_COUNTRY,
  NL_COUNTRY,
  MY_COUNTRY,
  TH_COUNTRY,
  PH_COUNTRY,
  AR_COUNTRY,
  VN_COUNTRY,
  BR_COUNTRY,
  IN_COUNTRY,
  ID_COUNTRY,
  MX_COUNTRY,
  ZA_COUNTRY,
  NZ_COUNTRY,
  IE_COUNTRY,
  CH_COUNTRY,
  SE_COUNTRY,
  NO_COUNTRY,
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

export function countryHasDistricts(code: AddressCountryCode): boolean {
  const country = COUNTRY_MAP[code]
  if (!country) return false
  return Object.values(country.regions).some((region) =>
    region.cities.some((city) => (city.districts?.length ?? 0) > 0),
  )
}

export {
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
  TW_COUNTRY,
  KR_COUNTRY,
  IT_COUNTRY,
  ES_COUNTRY,
  NL_COUNTRY,
  MY_COUNTRY,
  TH_COUNTRY,
  PH_COUNTRY,
  AR_COUNTRY,
  VN_COUNTRY,
  BR_COUNTRY,
  IN_COUNTRY,
  ID_COUNTRY,
  MX_COUNTRY,
  ZA_COUNTRY,
  NZ_COUNTRY,
  IE_COUNTRY,
  CH_COUNTRY,
  SE_COUNTRY,
  NO_COUNTRY,
}
