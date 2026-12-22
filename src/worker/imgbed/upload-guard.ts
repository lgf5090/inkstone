import { readFormDataWithinLimit, readStreamWithinLimit } from '../lib/request'
import { requestClientIp } from '../lib/request'
import { checkRateLimit } from '../lib/rate-limit'
import { ApiError } from '../lib/errors'
import type { Env } from '../env'
import { isIpBlocked } from './tokens'
import { IMGBED_SINGLE_UPLOAD_MAX_MB, extensionOf, mimeFromExtension } from '@shared/imgbed/model'
import { StorageError } from './storage'

export const IMGBED_SINGLE_UPLOAD_MAX_BYTES = IMGBED_SINGLE_UPLOAD_MAX_MB * 1024 * 1024
export const IMGBED_SINGLE_REQUEST_MAX_BYTES = 51 * 1024 * 1024
export const IMGBED_FETCH_URL_MAX_BYTES = 10 * 1024 * 1024
export const IMGBED_JSON_MAX_BYTES = 16 * 1024
export const IMGBED_RESTORE_JSON_MAX_BYTES = 1024 * 1024

export interface UploadGuardOptions {
  /** Multipart PUT checks blocking and signature without spending upload-entry rate limit quota. */
  rateLimit?: boolean
}

export async function assertUploadAllowed(env: Env, request: Request, guest = false, options: UploadGuardOptions = {}): Promise<string> {
  const ip = requestClientIp(request, env.TRUSTED_PROXY_CIDRS)
  if (await isIpBlocked(env.DB, ip)) throw ApiError.forbidden('Your IP is blocked')
  if (options.rateLimit !== false) {
    const limit = checkRateLimit(`imgbed-upload${guest ? '-guest' : ''}:${ip}`, guest ? 10 : 60, 60_000)
    if (!limit.ok) throw new ApiError(429, 'too_many_attempts', 'Too many upload requests')
  }
  return ip
}

export async function readUploadForm(request: Request): Promise<FormData> {
  return readFormDataWithinLimit({ raw: request, header: (name) => request.headers.get(name) ?? undefined }, IMGBED_SINGLE_REQUEST_MAX_BYTES)
}

export async function readUploadBody(request: Request, maxBytes: number): Promise<Uint8Array> {
  const bytes = await readStreamWithinLimit(request.body, maxBytes)
  if (!bytes) throw ApiError.tooLarge('The request body is too large')
  return bytes
}

export async function readUploadJson<T>(request: Request, maxBytes = IMGBED_JSON_MAX_BYTES): Promise<T> {
  const bytes = await readUploadBody(request, maxBytes)
  try {
    return JSON.parse(new TextDecoder().decode(bytes)) as T
  } catch {
    throw ApiError.badRequest('The request body is not valid JSON')
  }
}

function startsWithBytes(bytes: Uint8Array, signature: readonly number[]): boolean {
  return signature.every((value, index) => bytes[index] === value)
}

function ascii(bytes: Uint8Array, start: number, length: number): string {
  return String.fromCharCode(...bytes.subarray(start, start + length))
}

export function detectUploadFileType(fileName: string, reported: string, bytes: Uint8Array): string {
  if (startsWithBytes(bytes, [0xff, 0xd8, 0xff])) return 'image/jpeg'
  if (startsWithBytes(bytes, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return 'image/png'
  if (ascii(bytes, 0, 6) === 'GIF87a' || ascii(bytes, 0, 6) === 'GIF89a') return 'image/gif'
  if (ascii(bytes, 0, 4) === 'RIFF' && ascii(bytes, 8, 4) === 'WEBP') return 'image/webp'
  if (ascii(bytes, 4, 4) === 'ftyp' && ['avif', 'avis'].includes(ascii(bytes, 8, 4))) return 'image/avif'
  if (ascii(bytes, 4, 4) === 'ftyp' && ['heic', 'heix', 'hevc', 'hevx', 'heim', 'heis', 'mif1', 'msf1'].includes(ascii(bytes, 8, 4))) return 'image/heic'
  if (startsWithBytes(bytes, [0x42, 0x4d])) return 'image/bmp'
  if (startsWithBytes(bytes, [0x49, 0x49, 0x2a, 0x00]) || startsWithBytes(bytes, [0x4d, 0x4d, 0x00, 0x2a])) return 'image/tiff'
  if (startsWithBytes(bytes, [0x00, 0x00, 0x01, 0x00])) return 'image/x-icon'
  if (ascii(bytes, 0, 5) === '%PDF-') return 'application/pdf'
  if (startsWithBytes(bytes, [0x50, 0x4b, 0x03, 0x04]) || startsWithBytes(bytes, [0x50, 0x4b, 0x05, 0x06])) return 'application/zip'
  if (ascii(bytes, 4, 4) === 'ftyp') return 'video/mp4'
  if (ascii(bytes, 0, 4) === 'OggS') return 'audio/ogg'
  if (ascii(bytes, 0, 4) === 'fLaC') return 'audio/flac'
  if (ascii(bytes, 0, 4) === 'RIFF' && ascii(bytes, 8, 4) === 'WAVE') return 'audio/wav'
  if (ascii(bytes, 0, 3) === 'ID3') return 'audio/mpeg'

  const head = new TextDecoder().decode(bytes.subarray(0, 1024)).replace(/^\uFEFF/, '').trimStart()
  if (/^<svg(?:\s|>)/i.test(head)) return 'image/svg+xml'
  if (/^(?:<!doctype\s+html|<html|<head|<body|<script|<iframe|<object|<embed)\b/i.test(head)) return 'text/html'
  if (/^<\?xml/.test(head) && /<svg(?:\s|>)/i.test(head)) return 'image/svg+xml'

  const expected = mimeFromExtension(fileName)
  if (expected.startsWith('image/')) return 'application/octet-stream'
  const normalized = reported.trim().toLowerCase().split(';', 1)[0] ?? ''
  if (normalized.length <= 255 && /^[a-z0-9!#$&^_.+-]+\/[a-z0-9!#$&^_.+-]+$/i.test(normalized)) return normalized
  return mimeFromExtension(fileName)
}

export async function sha256(bytes: Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', bytes)
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('')
}

export function uploadExtension(fileName: string): string {
  return extensionOf(fileName)
}

const COMPATIBLE_DETECTED_TYPES: Readonly<Record<string, readonly string[]>> = {
  'image/jpeg': ['image/jpg', 'image/pjpeg'],
  'image/tiff': ['image/x-tiff'],
  'image/x-icon': ['image/vnd.microsoft.icon'],
  'image/heic': ['image/heif'],
  'video/x-m4v': ['video/mp4'],
  'video/quicktime': ['video/mp4'],
  'video/3gpp': ['video/mp4'],
  'audio/mp4': ['video/mp4'],
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': ['application/zip'],
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': ['application/zip'],
  'application/vnd.openxmlformats-officedocument.presentationml.presentation': ['application/zip'],
  'application/vnd.oasis.opendocument.text': ['application/zip'],
  'application/vnd.oasis.opendocument.spreadsheet': ['application/zip'],
  'application/vnd.oasis.opendocument.presentation': ['application/zip'],
}

export function assertUploadFileType(fileName: string, detectedType: string, allowedFileTypes: readonly string[]): void {
  const extension = uploadExtension(fileName)
  if (!extension || !allowedFileTypes.includes(extension)) {
    throw new StorageError(`File extension .${extension || 'unknown'} is not allowed`, 415, 'invalid_file_type')
  }
  const expected = mimeFromExtension(fileName)
  const detected = detectedType.trim().toLowerCase().split(';', 1)[0] ?? ''
  const compatible = expected === 'application/octet-stream' || detected === expected
    || (COMPATIBLE_DETECTED_TYPES[expected]?.includes(detected) ?? false)
  if (!compatible) throw new StorageError('File content does not match its extension', 415, 'invalid_file_type')
}
