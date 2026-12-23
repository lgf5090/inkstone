import type { AddressExportFormat, AddressFieldKey, GeneratedAddress } from '../types'
import { ADDRESS_SHARE_EXCLUDED_FIELDS } from '../constants'
import { ADDRESS_FIELD_DEFINITION_MAP, resolveFieldKeys } from '../fields'

export interface SerializedAddressExport {
  bytes: Uint8Array
  contentType: string
  extension: AddressExportFormat
}

export interface AddressExportOptions {
  excludeSensitive?: boolean
}

export const ADDRESS_EXPORT_DISCLAIMER =
  'Synthetic test data only. Not real identity, payment or delivery information.'

const SENSITIVE_EXPORT_KEYS = new Set<AddressFieldKey>(ADDRESS_SHARE_EXCLUDED_FIELDS)

function selectedExportKeys(
  fieldKeys?: readonly AddressFieldKey[] | null,
  excludeSensitive = true,
): AddressFieldKey[] {
  const keys = resolveFieldKeys(fieldKeys)
  return excludeSensitive ? keys.filter((key) => !SENSITIVE_EXPORT_KEYS.has(key)) : keys
}

export function pickAddressFields(
  address: GeneratedAddress,
  fieldKeys?: readonly AddressFieldKey[] | null,
  options?: AddressExportOptions,
): Record<string, string> {
  const keys = selectedExportKeys(fieldKeys, options?.excludeSensitive ?? true)
  const result: Record<string, string> = {}
  for (const key of keys) result[key] = String(address[key] ?? '')
  return result
}

export function addressToPlainText(
  address: GeneratedAddress,
  fieldKeys: readonly AddressFieldKey[] | undefined,
  labelOf: (key: AddressFieldKey) => string,
): string {
  const keys = resolveFieldKeys(fieldKeys)
  return keys
    .map((key) => {
      const value = String(address[key] ?? '')
      return value ? `${labelOf(key)}: ${value}` : ''
    })
    .filter(Boolean)
    .join('\n')
}

function csvCell(value: string): string {
  const safe = /^[=+\-@\t\r]/.test(value) ? `'${value}` : value
  return `"${safe.replace(/"/g, '""')}"`
}

function toCsv(addresses: readonly GeneratedAddress[], keys: readonly AddressFieldKey[]): string {
  const headers = keys.map((key) => ADDRESS_FIELD_DEFINITION_MAP[key].exportColumn)
  const lines = [headers.map(csvCell).join(',')]
  for (const address of addresses) {
    lines.push(keys.map((key) => csvCell(String(address[key] ?? ''))).join(','))
  }
  return `\uFEFF${lines.join('\n')}`
}

function toJson(addresses: readonly GeneratedAddress[], keys: readonly AddressFieldKey[]): string {
  return JSON.stringify(
    {
      meta: {
        count: addresses.length,
        generatedAt: Date.now(),
        fieldKeys: keys,
        disclaimer: ADDRESS_EXPORT_DISCLAIMER,
      },
      addresses: addresses.map((address) => pickAddressFields(address, keys, { excludeSensitive: false })),
    },
    null,
    2,
  )
}

function toTxt(addresses: readonly GeneratedAddress[], keys: readonly AddressFieldKey[]): string {
  const blocks = addresses.map((address, index) => {
    const lines = [`#${index + 1}`]
    for (const key of keys) {
      const value = String(address[key] ?? '')
      if (value) lines.push(`${ADDRESS_FIELD_DEFINITION_MAP[key].exportColumn}: ${value}`)
    }
    return lines.join('\n')
  })
  return [`# ${ADDRESS_EXPORT_DISCLAIMER}`, ...blocks].join('\n\n')
}

function sqlString(value: string): string {
  return `'${value.replace(/'/g, "''")}'`
}

function toSql(addresses: readonly GeneratedAddress[], keys: readonly AddressFieldKey[]): string {
  const columns = keys.map((key) => ADDRESS_FIELD_DEFINITION_MAP[key].exportColumn)
  const definitions = columns.map((column) => `  "${column}" TEXT`).join(',\n')
  const columnList = columns.map((column) => `"${column}"`).join(', ')
  const rows = addresses.map((address) => {
    const values = keys.map((key) => sqlString(String(address[key] ?? ''))).join(', ')
    return `INSERT INTO addresses (${columnList}) VALUES (${values});`
  })
  return [
    `-- ${ADDRESS_EXPORT_DISCLAIMER}`,
    `CREATE TABLE IF NOT EXISTS addresses (\n${definitions}\n);`,
    ...rows,
  ].join('\n')
}

function vcardEscape(value: string): string {
  return value
    .replace(/\\/g, '\\\\')
    .replace(/\r?\n/g, '\\n')
    .replace(/,/g, '\\,')
    .replace(/;/g, '\\;')
}

function foldVcardLine(line: string): string {
  const encoder = new TextEncoder()
  const parts: string[] = []
  let current = ''
  let currentBytes = 0
  for (const char of line) {
    const size = encoder.encode(char).byteLength
    const limit = parts.length === 0 ? 75 : 74
    if (current && currentBytes + size > limit) {
      parts.push(current)
      current = char
      currentBytes = size
    } else {
      current += char
      currentBytes += size
    }
  }
  if (current) parts.push(current)
  return parts.join('\r\n ')
}

function toVCard(addresses: readonly GeneratedAddress[], keys: readonly AddressFieldKey[]): string {
  const has = (key: AddressFieldKey) => keys.includes(key)
  const cards = addresses.map((address) => {
    const lines = ['BEGIN:VCARD', 'VERSION:3.0']
    const fullName = `${address.firstName} ${address.lastName}`.trim()
    if (fullName) lines.push(`FN:${vcardEscape(fullName)}`)
    lines.push(
      `N:${vcardEscape(address.lastName)};${vcardEscape(address.firstName)};;;`,
    )
    if (has('companyName') && address.companyName) {
      lines.push(`ORG:${vcardEscape(address.companyName)}`)
    }
    if (has('occupation') && address.occupation) {
      lines.push(`TITLE:${vcardEscape(address.occupation)}`)
    }
    if (has('phone') && address.phone) lines.push(`TEL;TYPE=cell:${vcardEscape(address.phone)}`)
    if (has('email') && address.email) lines.push(`EMAIL:${vcardEscape(address.email)}`)
    if (has('street') || has('city') || has('regionName') || has('zip')) {
      const street = [address.street, address.unit].filter(Boolean).join(' ')
      const adr = [
        '',
        '',
        street,
        address.city,
        address.regionName,
        address.zip,
        address.countryName,
      ]
        .map(vcardEscape)
        .join(';')
      lines.push(`ADR;TYPE=home:${adr}`)
    }
    lines.push(`NOTE:${vcardEscape(ADDRESS_EXPORT_DISCLAIMER)}`)
    lines.push('END:VCARD')
    return lines.map(foldVcardLine).join('\r\n')
  })
  return `${cards.join('\r\n')}\r\n`
}

export function serializeAddresses(
  format: AddressExportFormat,
  addresses: readonly GeneratedAddress[],
  fieldKeys?: readonly AddressFieldKey[] | null,
  options?: AddressExportOptions,
): SerializedAddressExport {
  const keys = selectedExportKeys(fieldKeys, options?.excludeSensitive ?? true)
  switch (format) {
    case 'csv':
      return {
        bytes: new TextEncoder().encode(toCsv(addresses, keys)),
        contentType: 'text/csv; charset=utf-8',
        extension: 'csv',
      }
    case 'json':
      return {
        bytes: new TextEncoder().encode(toJson(addresses, keys)),
        contentType: 'application/json; charset=utf-8',
        extension: 'json',
      }
    case 'txt':
      return {
        bytes: new TextEncoder().encode(toTxt(addresses, keys)),
        contentType: 'text/plain; charset=utf-8',
        extension: 'txt',
      }
    case 'sql':
      return {
        bytes: new TextEncoder().encode(toSql(addresses, keys)),
        contentType: 'application/sql; charset=utf-8',
        extension: 'sql',
      }
    case 'vcf':
      return {
        bytes: new TextEncoder().encode(toVCard(addresses, keys)),
        contentType: 'text/vcard; charset=utf-8',
        extension: 'vcf',
      }
  }
}
