import { ApiError } from '../lib/errors'

export const ASSET_MAX_BYTES = 10 * 1024 * 1024
export const ASSET_QUOTA_BYTES = 100 * 1024 * 1024
export const ASSET_MAX_COUNT = 100

function startsWith(bytes: Uint8Array, signature: readonly number[]): boolean {
  return signature.every((value, index) => bytes[index] === value)
}

function matchesImage(type: string, bytes: Uint8Array): boolean {
  if (type === 'image/png') return startsWith(bytes, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
  if (type === 'image/jpeg') return startsWith(bytes, [0xff, 0xd8, 0xff])
  if (type === 'image/gif') return startsWith(bytes, [0x47, 0x49, 0x46, 0x38])
  if (type === 'image/webp') return startsWith(bytes, [0x52, 0x49, 0x46, 0x46]) && startsWith(bytes.subarray(8), [0x57, 0x45, 0x42, 0x50])
  return false
}

export function validateAssetContent(name: string, type: string, bytes: Uint8Array): void {
  if (type.startsWith('image/') && !matchesImage(type, bytes)) {
    throw new ApiError(415, 'bad_request', 'The image content does not match its declared type')
  }
  if (type === 'application/pdf' && !startsWith(bytes, [0x25, 0x50, 0x44, 0x46, 0x2d])) {
    throw new ApiError(415, 'bad_request', 'The PDF content is invalid')
  }
  if (type === 'application/zip' && !startsWith(bytes, [0x50, 0x4b])) {
    throw new ApiError(415, 'bad_request', 'The ZIP content is invalid')
  }
  if (type === 'application/json') {
    try {
      JSON.parse(new TextDecoder('utf-8', { fatal: true, ignoreBOM: false }).decode(bytes))
    } catch {
      throw new ApiError(415, 'bad_request', 'The JSON content is invalid')
    }
  }
  if (type === 'text/plain') {
    try {
      new TextDecoder('utf-8', { fatal: true, ignoreBOM: false }).decode(bytes)
    } catch {
      throw new ApiError(415, 'bad_request', 'The text content is not valid UTF-8')
    }
  }
  if (!name.trim()) throw new ApiError(400, 'bad_request', 'The file needs a name')
}
