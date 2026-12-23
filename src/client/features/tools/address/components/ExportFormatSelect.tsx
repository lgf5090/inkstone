import type { MessageKey } from '@shared/locales/en-US'
import type { AddressExportFormat } from '@shared/tools/address/types'
import { ADDRESS_EXPORT_FORMATS } from '@shared/tools/address/constants'
import { SelectMenu } from '../../../../components/select-menu'
import { t } from '../../../../lib/i18n'

export const ADDRESS_EXPORT_FORMAT_LABELS: Readonly<Record<AddressExportFormat, MessageKey>> = {
  csv: 'tools.address.export.format_csv',
  json: 'tools.address.export.format_json',
  txt: 'tools.address.export.format_txt',
  sql: 'tools.address.export.format_sql',
  vcf: 'tools.address.export.format_vcf',
}

export function ExportFormatSelect({
  value,
  onChange,
  label,
  disabled,
  className,
}: {
  value: AddressExportFormat
  onChange: (value: AddressExportFormat) => void
  label: string
  disabled?: boolean
  className?: string
}) {
  return (
    <SelectMenu<AddressExportFormat>
      label={label}
      value={value}
      options={ADDRESS_EXPORT_FORMATS.map((format) => ({
        value: format,
        label: t(ADDRESS_EXPORT_FORMAT_LABELS[format]),
      }))}
      onChange={onChange}
      disabled={disabled}
      className={className}
    />
  )
}
