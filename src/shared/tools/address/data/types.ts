import type { AddressCountryCode } from '../types'

export interface LocalizedText {
  en: string
  zhCN: string
  /** The country's local name; falls back to `en` when absent. */
  native?: string
}

export interface DistrictData {
  code: string
  names: LocalizedText
  postalPrefix?: string
}

export interface CityData {
  names: LocalizedText
  /** Postal prefix aligned with the city entry in the reference project. */
  postalPrefix?: string
  /** County / barangay / ward level used by CN, PH, VN, TH and KR. */
  districts?: readonly DistrictData[]
  /** Alternate locality name, e.g. a historical or colloquial name. */
  addressAlias?: string
}

export interface RegionData {
  code: string
  names: LocalizedText
  /** Full administrative name when the code is an abbreviation. */
  fullName?: string
  cities: readonly CityData[]
}

export type PostalRuleId =
  | 'us-zip5'
  | 'ca-postal'
  | 'gb-postal'
  | 'au-postal4'
  | 'de-postal5'
  | 'fr-postal5'
  | 'cn-postal6'
  | 'hk-fixed'
  | 'jp-postal'
  | 'sg-postal6'
  | 'tr-postal5'
  | 'ru-postal6'
  | 'tw-postal3'
  | 'kr-postal5'
  | 'it-postal5'
  | 'es-postal5'
  | 'nl-postal'
  | 'my-postal5'
  | 'th-postal5'
  | 'ph-postal4'
  | 'ar-cpa'
  | 'vn-postal6'
  | 'br-cep'
  | 'in-postal6'
  | 'id-postal5'
  | 'mx-postal5'
  | 'za-postal4'
  | 'nz-postal4'
  | 'ie-eircode'
  | 'ch-postal4'
  | 'se-postal'
  | 'no-postal4'

export type PhoneRuleId =
  | 'us'
  | 'ca'
  | 'gb'
  | 'au'
  | 'de'
  | 'fr'
  | 'cn'
  | 'hk'
  | 'jp'
  | 'sg'
  | 'tr'
  | 'ru'
  | 'tw'
  | 'kr'
  | 'it'
  | 'es'
  | 'nl'
  | 'my'
  | 'th'
  | 'ph'
  | 'ar'
  | 'vn'
  | 'br'
  | 'in'
  | 'id'
  | 'mx'
  | 'za'
  | 'nz'
  | 'ie'
  | 'ch'
  | 'se'
  | 'no'

export type IdentityRuleId =
  | 'ssn'
  | 'sin'
  | 'nino'
  | 'tfn'
  | 'steuer'
  | 'nir'
  | 'cnid'
  | 'hkid'
  | 'mynumber'
  | 'nric'
  | 'tckn'
  | 'inn'
  | 'twid'
  | 'kr-rrn'
  | 'it-cf'
  | 'es-dni'
  | 'nl-bsn'
  | 'mykad'
  | 'th-id'
  | 'ph-psn'
  | 'ar-dni'
  | 'vn-cccd'
  | 'br-id'
  | 'in-id'
  | 'id-id'
  | 'mx-id'
  | 'za-id'
  | 'nz-id'
  | 'ie-id'
  | 'ch-id'
  | 'se-id'
  | 'no-id'

export type PassportRuleId = PhoneRuleId

export type AddressFormatId = PhoneRuleId

export interface CountryData {
  code: AddressCountryCode
  names: LocalizedText
  /** ISO 3166-1 alpha-2 code used by flag and country-name helpers. */
  iso2: string
  postalRule: PostalRuleId
  phoneRule: PhoneRuleId
  identityRule: IdentityRuleId
  passportRule: PassportRuleId
  addressFormat: AddressFormatId
  streets: readonly string[]
  firstNames: readonly string[]
  lastNames: readonly string[]
  phoneAreaCodes: readonly string[]
  regions: Readonly<Record<string, RegionData>>
}
