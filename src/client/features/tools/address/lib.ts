import type {
  AddressExportFormat,
  AddressFieldKey,
  GeneratedAddress,
} from '@shared/tools/address/types'
import { serializeAddresses } from '@shared/tools/address/engine/export'

export function formatBytes(size: number): string {
  if (size < 1024) return `${size} B`
  if (size < 1024 * 1024) return `${(size / 1024).toFixed(1)} KB`
  return `${(size / (1024 * 1024)).toFixed(1)} MB`
}

export function formatDateTime(timestamp: number, locale: string): string {
  try {
    return new Intl.DateTimeFormat(locale, {
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
    }).format(new Date(timestamp))
  } catch {
    return new Date(timestamp).toISOString()
  }
}

export function formatDay(timestamp: number, locale: string): string {
  try {
    return new Intl.DateTimeFormat(locale, { dateStyle: 'medium' }).format(new Date(timestamp))
  } catch {
    return new Date(timestamp).toISOString().slice(0, 10)
  }
}

export function downloadBytes(filename: string, bytes: Uint8Array, mime: string): void {
  const buffer = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer
  const blob = new Blob([buffer], { type: mime })
  const url = URL.createObjectURL(blob)
  const anchor = document.createElement('a')
  anchor.href = url
  anchor.download = filename
  anchor.rel = 'noopener'
  document.body.appendChild(anchor)
  anchor.click()
  anchor.remove()
  URL.revokeObjectURL(url)
}

export function downloadAddress(
  address: GeneratedAddress,
  fieldKeys: readonly AddressFieldKey[],
  format: AddressExportFormat,
): void {
  const serialized = serializeAddresses(format, [address], fieldKeys)
  const date = new Date().toISOString().slice(0, 10)
  downloadBytes(
    `address-${address.country}-${date}.${serialized.extension}`,
    serialized.bytes,
    serialized.contentType,
  )
}
