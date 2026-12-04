import type { AddressExportFormat, AddressFieldKey, GeneratedAddress } from '../types'
import { ADDRESS_FIELD_DEFINITION_MAP, resolveFieldKeys } from '../fields'

export interface SerializedAddressExport {
  bytes: Uint8Array
  contentType: string
  extension: AddressExportFormat
}

export function pickAddressFields(
  address: GeneratedAddress,
  fieldKeys?: readonly AddressFieldKey[] | null,
): Record<string, string> {
  const keys = resolveFieldKeys(fieldKeys)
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
  return `"${value.replace(/"/g, '""')}"`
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
      },
      addresses: addresses.map((address) => pickAddressFields(address, keys)),
    },
    null,
    2,
  )
}

function toTxt(addresses: readonly GeneratedAddress[], keys: readonly AddressFieldKey[]): string {
  return addresses
    .map((address, index) => {
      const lines = [`#${index + 1}`]
      for (const key of keys) {
        const value = String(address[key] ?? '')
        if (value) lines.push(`${ADDRESS_FIELD_DEFINITION_MAP[key].exportColumn}: ${value}`)
      }
      return lines.join('\n')
    })
    .join('\n\n')
}

export function serializeAddresses(
  format: AddressExportFormat,
  addresses: readonly GeneratedAddress[],
  fieldKeys?: readonly AddressFieldKey[] | null,
): SerializedAddressExport {
  const keys = resolveFieldKeys(fieldKeys)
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
  }
}
