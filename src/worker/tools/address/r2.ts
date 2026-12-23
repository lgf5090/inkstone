import type { AddressExportFormat } from '@shared/tools/address/types'
import { ApiError } from '../../lib/errors'

const CONTENT_TYPES: Readonly<Record<AddressExportFormat, string>> = {
  csv: 'text/csv; charset=utf-8',
  json: 'application/json; charset=utf-8',
  txt: 'text/plain; charset=utf-8',
  sql: 'application/sql; charset=utf-8',
  vcf: 'text/vcard; charset=utf-8',
}

export function getAddressExportContentType(format: AddressExportFormat): string {
  return CONTENT_TYPES[format]
}

export function getAddressExportKey(
  userId: string,
  exportId: string,
  format: AddressExportFormat,
): string {
  return `tools/address/${format}/${userId}/${exportId}.${format}`
}

export async function uploadAddressExport(
  r2: R2Bucket | undefined,
  userId: string,
  exportId: string,
  format: AddressExportFormat,
  bytes: Uint8Array,
): Promise<{ key: string; size: number }> {
  if (!r2) throw new ApiError(503, 'storage_unavailable', 'R2 storage is not configured')
  const key = getAddressExportKey(userId, exportId, format)
  await r2.put(key, bytes, {
    httpMetadata: {
      contentType: getAddressExportContentType(format),
      cacheControl: 'private, no-store',
    },
  })
  return { key, size: bytes.byteLength }
}

export async function readAddressExport(
  r2: R2Bucket | undefined,
  key: string,
): Promise<R2ObjectBody | null> {
  if (!r2) throw new ApiError(503, 'storage_unavailable', 'R2 storage is not configured')
  return r2.get(key)
}

export async function deleteAddressExport(
  r2: R2Bucket | undefined,
  key: string,
): Promise<void> {
  if (!r2) throw new ApiError(503, 'storage_unavailable', 'R2 storage is not configured')
  await r2.delete(key)
}
