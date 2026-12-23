import type {
  AddressCountryCode,
  AddressDisplayMode,
  AddressExportFormat,
  AddressFieldKey,
  AddressNavView,
} from '@shared/tools/address/types'
import { ADDRESS_LIMITS, ADDRESS_EXPORT_FORMATS } from '@shared/tools/address/constants'
import { ADDRESS_COUNTRY_CODES } from '@shared/tools/address/constants'
import { isKnownAddressDistrict, isKnownAddressRegion } from '@shared/tools/address/engine/validation'
import { isAddressFieldKey, resolveFieldKeys } from '@shared/tools/address/fields'

export interface AddressConfigLink {
  country?: AddressCountryCode
  regionCode?: string
  districtCode?: string
  displayMode?: AddressDisplayMode
  seed?: string
  fieldKeys?: AddressFieldKey[]
  count?: number
  format?: AddressExportFormat
}

const DISPLAY_MODES: readonly AddressDisplayMode[] = ['ui', 'native']

export function parseAddressConfig(search: string): AddressConfigLink {
  const params = new URLSearchParams(search)
  const result: AddressConfigLink = {}
  const rawCountry = params.get('country')?.trim().toLowerCase() ?? ''
  if (ADDRESS_COUNTRY_CODES.includes(rawCountry as AddressCountryCode)) {
    result.country = rawCountry as AddressCountryCode
  }
  const rawRegion = params.get('region')?.trim() ?? ''
  if (result.country && rawRegion && isKnownAddressRegion(result.country, rawRegion)) {
    result.regionCode = rawRegion
  }
  const rawDistrict = params.get('district')?.trim() ?? ''
  if (
    result.country &&
    rawDistrict &&
    isKnownAddressDistrict(result.country, rawDistrict, result.regionCode)
  ) {
    result.districtCode = rawDistrict
  }
  const rawMode = params.get('mode')?.trim() as AddressDisplayMode | null
  if (rawMode && DISPLAY_MODES.includes(rawMode)) result.displayMode = rawMode
  const rawSeed = params.get('seed')?.trim()
  if (rawSeed) result.seed = rawSeed.slice(0, ADDRESS_LIMITS.maxSeedLength)
  const rawFields = params.get('fields')?.trim()
  if (rawFields) {
    const keys = rawFields
      .split(',')
      .map((key) => key.trim())
      .filter(isAddressFieldKey)
    if (keys.length > 0) result.fieldKeys = resolveFieldKeys(keys)
  }
  const rawCount = Number(params.get('count'))
  if (
    Number.isInteger(rawCount) &&
    rawCount >= 1 &&
    rawCount <= ADDRESS_LIMITS.maxBatchCount
  ) {
    result.count = rawCount
  }
  const rawFormat = params.get('format')?.trim() as AddressExportFormat | null
  if (rawFormat && ADDRESS_EXPORT_FORMATS.includes(rawFormat)) result.format = rawFormat
  return result
}

export function addressConfigPath(view: AddressNavView, config: AddressConfigLink): string {
  const params = new URLSearchParams()
  params.set('view', view)
  if (config.country) params.set('country', config.country)
  if (config.regionCode) params.set('region', config.regionCode)
  if (config.districtCode) params.set('district', config.districtCode)
  if (config.displayMode) params.set('mode', config.displayMode)
  if (config.seed) params.set('seed', config.seed)
  if (config.fieldKeys && config.fieldKeys.length > 0) {
    params.set('fields', config.fieldKeys.join(','))
  }
  if (config.count !== undefined) params.set('count', String(config.count))
  if (config.format) params.set('format', config.format)
  return `/tools/address?${params.toString()}`
}