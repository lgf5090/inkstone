import { readFormDataWithinLimit, readStreamWithinLimit } from '../lib/request'
import { requestClientIp } from '../lib/request'
import { checkRateLimit } from '../lib/rate-limit'
import { ApiError } from '../lib/errors'
import type { Env } from '../env'
import { isIpBlocked } from './tokens'
import { IMGBED_SINGLE_UPLOAD_MAX_MB, mimeFromExtension } from '@shared/imgbed/model'

export const IMGBED_SINGLE_UPLOAD_MAX_BYTES = IMGBED_SINGLE_UPLOAD_MAX_MB * 1024 * 1024
export const IMGBED_SINGLE_REQUEST_MAX_BYTES = 51 * 1024 * 1024
export const IMGBED_FETCH_URL_MAX_BYTES = 10 * 1024 * 1024
export const IMGBED_JSON_MAX_BYTES = 16 * 1024

export async function assertUploadAllowed(env: Env, request: Request): Promise<string> {
  const ip = requestClientIp(request, env.TRUSTED_PROXY_CIDRS)
  if (await isIpBlocked(env.DB, ip)) throw ApiError.forbidden('Your IP is blocked')
  const limit = checkRateLimit(`imgbed-upload:${ip}`, 60, 60_000)
  if (!limit.ok) throw new ApiError(429, 'too_many_attempts', 'Too many upload requests')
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

export async function readUploadJson<T>(request: Request): Promise<T> {
  const bytes = await readUploadBody(request, IMGBED_JSON_MAX_BYTES)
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

  const normalized = reported.trim().toLowerCase().split(';', 1)[0] ?? ''
  if (normalized.length <= 255 && /^[a-z0-9!#$&^_.+-]+\/[a-z0-9!#$&^_.+-]+$/i.test(normalized)) return normalized
  return mimeFromExtension(fileName)
}

export async function sha256(bytes: Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', bytes)
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('')
}

export function uploadExtension(fileName: string): string {
  return /\.([A-Za-z0-9]{1,8})$/.exec(fileName)?.[1]?.toLowerCase() ?? ''
}
