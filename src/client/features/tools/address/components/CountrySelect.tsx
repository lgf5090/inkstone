import { useMemo } from 'react'
import type { AddressCountryCode, AddressDisplayMode } from '@shared/tools/address/types'
import { ADDRESS_COUNTRIES } from '@shared/tools/address/data'
import { countryFlag, countryName } from '@shared/country'
import { resolveText } from '@shared/tools/address/engine/format'
import { SelectMenu, type SelectMenuOption } from '../../../../components/select-menu'
import { getLocale, t } from '../../../../lib/i18n'

export function CountrySelect({
  value,
  onChange,
  label,
  disabled,
  className,
  searchable = true,
}: {
  value: AddressCountryCode
  onChange: (value: AddressCountryCode) => void
  label: string
  disabled?: boolean
  className?: string
  searchable?: boolean
}) {
  const locale = getLocale()
  const options = useMemo<SelectMenuOption<AddressCountryCode>[]>(
    () =>
      ADDRESS_COUNTRIES.map((country) => ({
        value: country.code,
        label: countryName(country.iso2, locale),
        icon: <span aria-hidden="true">{countryFlag(country.iso2)}</span>,
      })),
    [locale],
  )

  return (
    <SelectMenu<AddressCountryCode>
      label={label}
      value={value}
      options={options}
      onChange={onChange}
      className={className}
      disabled={disabled}
      searchable={searchable}
      width={280}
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
}: {
  country: AddressCountryCode
  value: string
  displayMode: AddressDisplayMode
  onChange: (value: string) => void
  label: string
  disabled?: boolean
  className?: string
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
    />
  )
}

export function CountryFilterSelect({
  value,
  onChange,
  label,
  disabled,
  className,
}: {
  value: AddressCountryCode | ''
  onChange: (value: AddressCountryCode | '') => void
  label: string
  disabled?: boolean
  className?: string
}) {
  const locale = getLocale()
  const options = useMemo<SelectMenuOption<string>[]>(
    () => [
      { value: '', label: t('tools.address.favorites.all_countries') },
      ...ADDRESS_COUNTRIES.map((country) => ({
        value: country.code,
        label: countryName(country.iso2, locale),
        icon: <span aria-hidden="true">{countryFlag(country.iso2)}</span>,
      })),
    ],
    [locale],
  )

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
    />
  )
}
