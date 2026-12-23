import { tify } from 'chinese-conv/phrase'
import type { AddressCountryCode, AddressDisplayMode } from '../types'
import type { CountryData, LocalizedText } from '../data/types'

const displayNamesCache = new Map<string, Intl.DisplayNames | null>()
const traditionalCache = new Map<string, string>()

export function toTraditionalText(value: string): string {
  const cached = traditionalCache.get(value)
  if (cached !== undefined) return cached
  const converted = tify(value)
  traditionalCache.set(value, converted)
  return converted
}

function regionDisplayNames(locale: 'zh-CN' | 'en-US'): Intl.DisplayNames | null {
  const cached = displayNamesCache.get(locale)
  if (cached !== undefined) return cached
  try {
    const names = new Intl.DisplayNames([locale], { type: 'region' })
    displayNamesCache.set(locale, names)
    return names
  } catch {
    displayNamesCache.set(locale, null)
    return null
  }
}

export function resolveText(
  text: LocalizedText,
  mode: AddressDisplayMode,
  locale: 'zh-CN' | 'en-US',
  country?: AddressCountryCode,
): string {
  if (mode === 'ui') {
    return locale === 'zh-CN' ? text.zhCN : text.en
  }
  if (country === 'hk') return toTraditionalText(text.zhCN)
  if (country === 'cn') return text.zhCN
  return text.native || text.en
}

/** East Asian names are shown family name first; other countries keep the given name first. */
export function formatDisplayName(person: {
  firstName: string
  lastName: string
  country: AddressCountryCode
}): string {
  if (
    person.country === 'cn' ||
    person.country === 'hk' ||
    person.country === 'tw' ||
    person.country === 'jp' ||
    person.country === 'kr' ||
    person.country === 'vn'
  ) {
    return `${person.lastName}${person.firstName}`
  }
  return `${person.firstName} ${person.lastName}`
}

export function resolveCountryName(
  country: CountryData,
  mode: AddressDisplayMode,
  locale: 'zh-CN' | 'en-US',
): string {
  if (mode === 'native') {
    return country.code === 'hk'
      ? toTraditionalText(country.names.zhCN)
      : country.names.native || country.names.en
  }
  const names = regionDisplayNames(locale)
  if (!names) return locale === 'zh-CN' ? country.names.zhCN : country.names.en
  try {
    return names.of(country.iso2) || country.names.en
  } catch {
    return locale === 'zh-CN' ? country.names.zhCN : country.names.en
  }
}

export function formatStreet(country: AddressCountryCode, streetName: string, houseNumber: number): string {
  switch (country) {
    case 'cn':
    case 'hk':
      return `${streetName}${houseNumber}号`
    case 'tw':
      return `${streetName}${houseNumber}號`
    case 'jp':
      return `${streetName} ${houseNumber}`
    case 'kr':
    case 'nl':
    case 'my':
    case 'ar':
      return `${streetName} ${houseNumber}`
    case 'it':
    case 'es':
      return `${streetName}, ${houseNumber}`
    case 'th':
    case 'vn':
      return `${houseNumber} ${streetName}`
    case 'tr':
      return `${streetName} No:${houseNumber}`
    case 'ru':
      return `${streetName}, д. ${houseNumber}`
    default:
      return `${houseNumber} ${streetName}`
  }
}

export interface AddressFormatParts {
  country: AddressCountryCode
  street: string
  city: string
  district?: string
  regionCode: string
  regionName: string
  zip: string
  countryName: string
}

export function formatFullAddress(parts: AddressFormatParts): string {
  const district = parts.district || ''
  switch (parts.country) {
    case 'gb':
      return `${parts.street}\n${parts.city}\n${parts.zip}\n${parts.countryName}`
    case 'de':
    case 'fr':
      return `${parts.street}\n${parts.zip} ${parts.city}\n${parts.countryName}`
    case 'cn': {
      const regionLine =
        parts.city === parts.regionName ? parts.zip : `${parts.regionName} ${parts.zip}`
      return `${parts.city}${district}${parts.street}\n${regionLine}\n${parts.countryName}`
    }
    case 'hk':
      return `香港${parts.city}${district}${parts.street}\n${parts.countryName}`
    case 'tw':
      return `${parts.zip}\n${parts.regionName}${parts.city}${district}${parts.street}\n${parts.countryName}`
    case 'jp':
      return `〒${parts.zip}\n${parts.regionName}${parts.city}${district}${parts.street}`
    case 'kr':
      return `${parts.zip}\n${parts.regionName} ${parts.city}${district ? ` ${district}` : ''} ${parts.street}\n${parts.countryName}`
    case 'sg':
      return `${parts.street}\nSingapore ${parts.zip}\nSingapore`
    case 'it':
    case 'es':
      return `${parts.street}\n${parts.zip} ${parts.city}\n${parts.regionName}\n${parts.countryName}`
    case 'nl':
      return `${parts.street}\n${parts.zip} ${parts.city}\n${parts.countryName}`
    case 'my':
      return `${parts.street}\n${parts.zip} ${parts.city}, ${parts.regionName}\n${parts.countryName}`
    case 'th':
      return `${parts.street}\n${district} ${parts.city}\n${parts.regionName} ${parts.zip}\n${parts.countryName}`
    case 'ph':
      return `${parts.street}\n${district}, ${parts.city}\n${parts.regionName} ${parts.zip}\n${parts.countryName}`
    case 'ar':
      return `${parts.street}\n${parts.zip} ${parts.city}, ${parts.regionName}\n${parts.countryName}`
    case 'vn':
      return `${parts.street}\n${district}, ${parts.city}\n${parts.regionName} ${parts.zip}\n${parts.countryName}`
    case 'tr':
      return `${parts.street}\n${parts.zip} ${parts.city} / ${parts.regionName}\n${parts.countryName}`
    case 'ru':
      return `${parts.zip}, ${parts.city}, ${parts.street}\n${parts.regionName}\n${parts.countryName}`
    default:
      return `${parts.street}\n${parts.city}, ${parts.regionCode} ${parts.zip}\n${parts.countryName}`
  }
}
