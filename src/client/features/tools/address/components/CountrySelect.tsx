import { useMemo } from 'react'
import type { AddressCountryCode, AddressDisplayMode } from '@shared/tools/address/types'
import { ADDRESS_COUNTRIES } from '@shared/tools/address/data'
import {
  ADDRESS_COUNTRY_GROUPS,
  ADDRESS_COUNTRY_GROUP_MAP,
  type AddressCountryGroup,
} from '@shared/tools/address/constants'
import { countryFlag, countryName } from '@shared/country'
import { resolveText } from '@shared/tools/address/engine/format'
import { SelectMenu, type SelectMenuOption } from '../../../../components/select-menu'
import { getLocale, t, type MessageKey } from '../../../../lib/i18n'

const GROUP_LABEL_KEYS: Readonly<Record<AddressCountryGroup, MessageKey>> = {
  americas: 'tools.address.country_groups.americas',
  europe: 'tools.address.country_groups.europe',
  'asia-pacific': 'tools.address.country_groups.asia_pacific',
  'middle-east': 'tools.address.country_groups.middle_east',
  africa: 'tools.address.country_groups.africa',
}

function groupedCountryOptions(
  includeAll: boolean,
): SelectMenuOption<string>[] {
  const locale = getLocale()
  const options: SelectMenuOption<string>[] = includeAll
    ? [{ value: '', label: t('tools.address.favorites.all_countries') }]
    : []
  for (const group of ADDRESS_COUNTRY_GROUPS) {
    const countries = ADDRESS_COUNTRIES.filter(
      (country) => ADDRESS_COUNTRY_GROUP_MAP[country.code] === group,
    )
    if (countries.length === 0) continue
    options.push({ value: `__group_${group}`, label: t(GROUP_LABEL_KEYS[group]), disabled: true })
    for (const country of countries) {
      options.push({
        value: country.code,
        label: `${countryName(country.iso2, locale)} (${country.code.toUpperCase()})`,
        icon: <span aria-hidden="true">{countryFlag(country.iso2)}</span>,
      })
    }
  }
  return options
}

export function CountrySelect({
  value,
  onChange,
  label,
  disabled,
  className,
  searchable = true,
  id,
}: {
  value: AddressCountryCode
  onChange: (value: AddressCountryCode) => void
  label: string
  disabled?: boolean
  className?: string
  searchable?: boolean
  id?: string
}) {
  const locale = getLocale()
  const options = useMemo(() => groupedCountryOptions(false), [locale])

  return (
    <SelectMenu<string>
      label={label}
      value={value}
      options={options}
      onChange={(next) => {
        if (next) onChange(next as AddressCountryCode)
      }}
      className={className}
      disabled={disabled}
      searchable={searchable}
      width={280}
      id={id}
    />
  )
}

export function RegionSelect({
  country,
  value,
  displayMode,
  onChange,
  label,
  disabled,
  className,
  id,
}: {
  country: AddressCountryCode
  value: string
  displayMode: AddressDisplayMode
  onChange: (value: string) => void
  label: string
  disabled?: boolean
  className?: string
  id?: string
}) {
  const locale = getLocale()
  const options = useMemo<SelectMenuOption<string>[]>(() => {
    const countryData = ADDRESS_COUNTRIES.find((item) => item.code === country)
    const regions = countryData ? Object.values(countryData.regions) : []
    return [
      { value: '', label: t('tools.address.generator.random_region') },
      ...regions.map((region) => ({
        value: region.code,
        label: `${resolveText(region.names, displayMode, locale, country)} · ${region.code}`,
      })),
    ]
  }, [country, displayMode, locale])

  return (
    <SelectMenu<string>
      label={label}
      value={value}
      options={options}
      onChange={onChange}
      className={className}
      disabled={disabled}
      searchable
      width={300}
      id={id}
    />
  )
}

export function CountryFilterSelect({
  value,
  onChange,
  label,
  disabled,
  className,
  id,
}: {
  value: AddressCountryCode | ''
  onChange: (value: AddressCountryCode | '') => void
  label: string
  disabled?: boolean
  className?: string
  id?: string
}) {
  const locale = getLocale()
  const options = useMemo(() => groupedCountryOptions(true), [locale])

  return (
    <SelectMenu<string>
      label={label}
      value={value}
      options={options}
      onChange={(next) => onChange(next as AddressCountryCode | '')}
      className={className}
      disabled={disabled}
      searchable
      width={260}
      id={id}
    />
  )
}

export function DistrictSelect({
  country,
  regionCode,
  value,
  displayMode,
  onChange,
  label,
  disabled,
  className,
  id,
}: {
  country: AddressCountryCode
  regionCode: string
  value: string
  displayMode: AddressDisplayMode
  onChange: (value: string) => void
  label: string
  disabled?: boolean
  className?: string
  id?: string
}) {
  const locale = getLocale()
  const options = useMemo<SelectMenuOption<string>[]>(() => {
    const countryData = ADDRESS_COUNTRIES.find((item) => item.code === country)
    const regions = countryData
      ? regionCode && countryData.regions[regionCode]
        ? [countryData.regions[regionCode]]
        : Object.values(countryData.regions)
      : []
    const rows: SelectMenuOption<string>[] = [
      { value: '', label: t('tools.address.generator.random_district') },
    ]
    for (const region of regions) {
      for (const city of region.cities) {
        for (const district of city.districts ?? []) {
          rows.push({
            value: district.code,
            label: `${resolveText(city.names, displayMode, locale, country)} · ${resolveText(
              district.names,
              displayMode,
              locale,
              country,
            )}`,
          })
        }
      }
    }
    return rows
  }, [country, regionCode, displayMode, locale])

  return (
    <SelectMenu<string>
      label={label}
      value={value}
      options={options}
      onChange={onChange}
      className={className}
      disabled={disabled}
      searchable
      width={320}
      id={id}
    />
  )
}
