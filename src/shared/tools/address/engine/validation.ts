import type { AddressCountryCode, GeneratedAddress } from '../types'
import { getCountryData } from '../data'

export interface CountryValidationRule {
  postalPattern: RegExp
  phonePattern: RegExp
  requiresDistrict: boolean
}

/** Format metadata used by tests and by callers that validate generated values. */
export const ADDRESS_VALIDATION_RULES: Readonly<Record<AddressCountryCode, CountryValidationRule>> = {
  us: { postalPattern: /^\d{5}$/, phonePattern: /^\+1-\d{3}-555-01\d{2}$/, requiresDistrict: false },
  ca: { postalPattern: /^[A-Z]\d[A-Z] \d[A-Z]\d$/, phonePattern: /^\+1-\d{3}-555-01\d{2}$/, requiresDistrict: false },
  gb: { postalPattern: /^[A-Z]{1,2}\d[A-Z\d]? \d[A-Z]{2}$/, phonePattern: /^\+44-7700-900\d{3}$/, requiresDistrict: false },
  au: { postalPattern: /^\d{4}$/, phonePattern: /^\+61-2-5550-\d{4}$/, requiresDistrict: false },
  de: { postalPattern: /^\d{5}$/, phonePattern: /^\+49-\d+-\d{7}$/, requiresDistrict: false },
  fr: { postalPattern: /^\d{5}$/, phonePattern: /^\+33-\d+-\d{7}$/, requiresDistrict: false },
  cn: { postalPattern: /^\d{6}$/, phonePattern: /^\+86-\d{3}-\d{8}$/, requiresDistrict: true },
  hk: { postalPattern: /^999077$/, phonePattern: /^\+852-\d{8}$/, requiresDistrict: false },
  jp: { postalPattern: /^\d{3}-\d{4}$/, phonePattern: /^\+81-\d+-\d{4}-\d{4}$/, requiresDistrict: false },
  sg: { postalPattern: /^\d{6}$/, phonePattern: /^\+65-\d{4} \d{4}$/, requiresDistrict: false },
  tr: { postalPattern: /^\d{5}$/, phonePattern: /^\+90-\d+-\d{3}-\d{4}$/, requiresDistrict: false },
  ru: { postalPattern: /^\d{6}$/, phonePattern: /^\+7-\d+-\d{3}-\d{2}-\d{2}$/, requiresDistrict: false },
  tw: { postalPattern: /^\d{3}-\d{3}$/, phonePattern: /^\+886-\d+-\d{4}-\d{4}$/, requiresDistrict: false },
  kr: { postalPattern: /^\d{5}$/, phonePattern: /^\+82-\d+-\d{4}-\d{4}$/, requiresDistrict: false },
  it: { postalPattern: /^\d{5}$/, phonePattern: /^\+39-\d+-\d{4}-\d{4}$/, requiresDistrict: false },
  es: { postalPattern: /^\d{5}$/, phonePattern: /^\+34-\d{2,3}-\d{3}-\d{4}$/, requiresDistrict: false },
  nl: { postalPattern: /^\d{4} [A-Z]{2}$/, phonePattern: /^\+31-\d{2,3}-\d{3}-\d{4}$/, requiresDistrict: false },
  my: { postalPattern: /^\d{5}$/, phonePattern: /^\+60-\d+-\d{4}-\d{4}$/, requiresDistrict: false },
  th: { postalPattern: /^\d{5}$/, phonePattern: /^\+66-\d+-\d{3}-\d{4}$/, requiresDistrict: false },
  ph: { postalPattern: /^\d{4}$/, phonePattern: /^\+63-\d+-\d{4}-\d{4}$/, requiresDistrict: true },
  ar: { postalPattern: /^[A-Z]\d{4}[A-Z]{3}$/, phonePattern: /^\+54-\d+-\d{4}-\d{4}$/, requiresDistrict: false },
  vn: { postalPattern: /^\d{6}$/, phonePattern: /^\+84-\d+-\d{4}-\d{4}$/, requiresDistrict: true },
  br: { postalPattern: /^\d{5}-\d{3}$/, phonePattern: /^\+55-\d{2}-9\d{4}-\d{4}$/, requiresDistrict: false },
  in: { postalPattern: /^\d{6}$/, phonePattern: /^\+91-\d{2}-\d{5}-\d{5}$/, requiresDistrict: false },
  id: { postalPattern: /^\d{5}$/, phonePattern: /^\+62-\d{2}-\d{4}-\d{4}$/, requiresDistrict: false },
  mx: { postalPattern: /^\d{5}$/, phonePattern: /^\+52-\d{2}-\d{4}-\d{4}$/, requiresDistrict: false },
  za: { postalPattern: /^\d{4}$/, phonePattern: /^\+27-\d{2}-\d{3}-\d{4}$/, requiresDistrict: false },
  nz: { postalPattern: /^\d{4}$/, phonePattern: /^\+64-\d-\d{3}-\d{4}$/, requiresDistrict: false },
  ie: { postalPattern: /^[A-Z]\d{2} [A-Z]\d{3}$/, phonePattern: /^\+353-\d{1,2}-\d{3}-\d{4}$/, requiresDistrict: false },
  ch: { postalPattern: /^\d{4}$/, phonePattern: /^\+41-\d{2}-\d{3}-\d{4}$/, requiresDistrict: false },
  se: { postalPattern: /^\d{3} \d{2}$/, phonePattern: /^\+46-\d{1,2}-\d{3}-\d{4}$/, requiresDistrict: false },
  no: { postalPattern: /^\d{4}$/, phonePattern: /^\+47-\d{3}-\d{3}-\d{2}$/, requiresDistrict: false },
}

export function isValidPostalCode(country: AddressCountryCode, zip: string): boolean {
  return ADDRESS_VALIDATION_RULES[country].postalPattern.test(zip)
}

export function isValidPhoneNumber(country: AddressCountryCode, phone: string): boolean {
  return ADDRESS_VALIDATION_RULES[country].phonePattern.test(phone)
}

export function isKnownAddressRegion(country: AddressCountryCode, regionCode: string | null | undefined): boolean {
  if (!regionCode) return true
  return Boolean(getCountryData(country).regions[regionCode])
}

export function isKnownAddressDistrict(
  country: AddressCountryCode,
  districtCode: string | null | undefined,
  regionCode?: string | null,
): boolean {
  if (!districtCode) return true
  for (const region of Object.values(getCountryData(country).regions)) {
    for (const city of region.cities) {
      if (!city.districts?.some((district) => district.code === districtCode)) continue
      if (regionCode && region.code !== regionCode) return false
      return true
    }
  }
  return false
}

/** Returns human-readable problems; an empty list means the generated record is consistent. */
export function validateGeneratedAddress(address: GeneratedAddress): string[] {
  const problems: string[] = []
  const rule = ADDRESS_VALIDATION_RULES[address.country]
  if (!address.street) problems.push('street is empty')
  if (!address.city) problems.push('city is empty')
  if (!address.regionName) problems.push('regionName is empty')
  if (!address.countryName) problems.push('countryName is empty')
  if (!isValidPostalCode(address.country, address.zip)) problems.push(`postal code "${address.zip}" is invalid`)
  if (!isValidPhoneNumber(address.country, address.phone)) problems.push(`phone "${address.phone}" is invalid`)
  if (rule.requiresDistrict && !address.district) problems.push('district is required')
  if (address.stateCode !== address.regionCode) problems.push('stateCode does not match regionCode')
  if (!/^\d{4}-\d{2}-\d{2}$/.test(address.birthday)) problems.push('birthday is not ISO formatted')
  if (!address.email.includes('@')) problems.push('email is invalid')
  return problems
}
