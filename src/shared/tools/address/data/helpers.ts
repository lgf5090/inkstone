import type { CityData, DistrictData, LocalizedText } from './types'

export function text(en: string, zhCN: string, native?: string): LocalizedText {
  return native ? { en, zhCN, native } : { en, zhCN }
}

export function district(
  code: string,
  en: string,
  zhCN: string,
  postalPrefix?: string,
): DistrictData {
  return postalPrefix
    ? { code, names: text(en, zhCN), postalPrefix }
    : { code, names: text(en, zhCN) }
}

export function city(
  en: string,
  zhCN: string,
  postalPrefix: string,
  options: {
    native?: string
    districts?: readonly DistrictData[]
    addressAlias?: string
  } = {},
): CityData {
  return {
    names: text(en, zhCN, options.native),
    postalPrefix,
    ...(options.districts ? { districts: options.districts } : {}),
    ...(options.addressAlias ? { addressAlias: options.addressAlias } : {}),
  }
}
