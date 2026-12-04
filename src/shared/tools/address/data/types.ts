import type { AddressCountryCode } from '../types'

export interface LocalizedText {
  en: string
  zhCN: string
  /** The country's local name; falls back to `en` when absent. */
  native?: string
}

export interface CityData {
  names: LocalizedText
  /** Postal prefix aligned with the city entry in the reference project. */
  postalPrefix?: string
}

export interface RegionData {
  code: string
  names: LocalizedText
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
