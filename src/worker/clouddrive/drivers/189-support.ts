/** Encoding, crypto and parsing helpers for the 189 cloud drive driver. */
import { ecb } from '@noble/ciphers/aes.js'
import { hmac } from '@noble/hashes/hmac.js'
import { md5, sha1 } from '@noble/hashes/legacy.js'

export const API = 'https://cloud.189.cn/api'

export const LOGIN_URL = `${API}/portal/loginUrl.action?redirectURL=https%3A%2F%2Fcloud.189.cn%2Fmain.action`

export const OAUTH = 'https://open.e.189.cn'

export const UPLOAD_API = 'https://upload.cloud.189.cn'

export const USER_AGENT = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36'

export const DEFAULT_PAGE_SIZE = 60

export const DEFAULT_CHUNK_SIZE = 10 * 1024 * 1024

export const MAX_PAGES = 45

export const TRUSTED_REDIRECT_HOSTS = new Set(['cloud.189.cn', 'open.e.189.cn'])

export interface  File189 {
  id: number | string
  name: string
  size?: number
  lastOpTime?: string
  icon?: { smallUrl?: string; largeUrl?: string }
}

export interface  Folder189 {
  id: number | string
  name: string
  lastOpTime?: string
}

export interface  ListData189 {
  [key: string]: unknown
  res_code?: number | string
  res_message?: string
  errorCode?: string
  errorMsg?: string
  fileListAO?: {
    count?: number | string
    fileList?: File189[]
    folderList?: Folder189[]
  }
}

export interface  Item189 {
  ref: string
  name: string
  size: number
  modified: number
  folder: boolean
}

export interface  UploadSession189 {
  uploadFileId: string
  sessionKey: string
  fileMd5: string
  partCount: number
  chunkSize: number
}

export interface  Api189 {
  res_code?: number | string
  res_message?: string
  errorCode?: string
  errorMsg?: string
  [key: string]: unknown
}

export const encoder = new TextEncoder()

export function  utf8(text: string): Uint8Array {
  return encoder.encode(text)
}

export function  bytesToHex(bytes: Uint8Array): string {
  let out = ''
  for (const byte of bytes) out += byte.toString(16).padStart(2, '0')
  return out
}

export function  bytesToBase64(bytes: Uint8Array): string {
  let binary = ''
  for (const byte of bytes) binary += String.fromCharCode(byte)
  return btoa(binary)
}

export function  base64ToBytes(value: string): Uint8Array {
  const binary = atob(value.replace(/\s+/g, ''))
  const out = new Uint8Array(binary.length)
  for (let index = 0; index < binary.length; index += 1) out[index] = binary.charCodeAt(index)
  return out
}

export function  md5Hex(value: string | Uint8Array): string {
  return bytesToHex(md5(typeof value === 'string' ? utf8(value) : value))
}

export function  md5Base64(value: Uint8Array): string {
  return bytesToBase64(md5(value))
}

export function  aesEcbHex(text: string, key: string): string {
  return bytesToHex(ecb(utf8(key.slice(0, 16))).encrypt(utf8(text))).toUpperCase()
}

export function  hmacSha1Hex(text: string, key: string): string {
  return bytesToHex(hmac(sha1, utf8(key), utf8(text)))
}

export function  bytesToBigInt(bytes: Uint8Array): bigint {
  let result = 0n
  for (const byte of bytes) result = (result << 8n) | BigInt(byte)
  return result
}

export function  bigIntToBytes(value: bigint, length: number): Uint8Array {
  const out = new Uint8Array(length)
  let rest = value
  for (let index = length - 1; index >= 0; index -= 1) {
    out[index] = Number(rest & 0xffn)
    rest >>= 8n
  }
  return out
}

export function  modPow(base: bigint, exponent: bigint, modulus: bigint): bigint {
  let result = 1n
  let factor = base % modulus
  let power = exponent
  while (power > 0n) {
    if (power % 2n === 1n) result = (result * factor) % modulus
    factor = (factor * factor) % modulus
    power /= 2n
  }
  return result
}

export function  parseRsaPublicKey(pemOrBase64: string): { n: bigint; e: bigint; length: number } {
  const der = base64ToBytes(pemOrBase64.replace(/-----BEGIN[^-]+-----/g, '').replace(/-----END[^-]+-----/g, ''))
  const integers: Uint8Array[] = []
  const scan = (start: number, end: number): void => {
    let offset = start
    while (offset < end) {
      const tag = der[offset++]!
      let length = der[offset++]!
      if (length & 0x80) {
        const count = length & 0x7f
        length = 0
        for (let index = 0; index < count; index += 1) length = (length << 8) | der[offset++]!
      }
      const bodyStart = offset
      offset += length
      if (tag === 0x02) {
        let body = der.subarray(bodyStart, bodyStart + length)
        if (body.length > 1 && body[0] === 0x00) body = body.subarray(1)
        integers.push(body)
      } else if (tag === 0x30 || (tag & 0x20) !== 0) {
        scan(bodyStart, bodyStart + length)
      } else if (tag === 0x03 && der[bodyStart] === 0x00) {
        scan(bodyStart + 1, bodyStart + length)
      }
    }
  }
  scan(0, der.length)
  if (integers.length < 2) throw new Error('The RSA public key has no modulus')
  let modulus = integers[0]!
  let exponent = integers[1]!
  if (modulus.length < exponent.length) {
    const swap = modulus
    modulus = exponent
    exponent = swap
  }
  return { n: bytesToBigInt(modulus), e: bytesToBigInt(exponent), length: modulus.length }
}

export function  rsaEncode(data: string, publicKey: string, asHex: boolean): string {
  const { n, e, length } = parseRsaPublicKey(publicKey)
  const message = utf8(data)
  if (message.length > length - 11) throw new Error('The password does not fit the RSA key')
  const paddingLength = length - message.length - 3
  const padding = new Uint8Array(paddingLength)
  const random = new Uint8Array(paddingLength * 2)
  crypto.getRandomValues(random)
  let cursor = 0
  for (let index = 0; index < paddingLength; index += 1) {
    let byte = random[cursor++]!
    while (byte === 0) {
      if (cursor >= random.length) {
        crypto.getRandomValues(random)
        cursor = 0
      }
      byte = random[cursor++]!
    }
    padding[index] = byte
  }
  const block = new Uint8Array(length)
  block[0] = 0x00
  block[1] = 0x02
  block.set(padding, 2)
  block[2 + paddingLength] = 0x00
  block.set(message, 3 + paddingLength)
  const cipher = bigIntToBytes(modPow(bytesToBigInt(block), e, n), length)
  return asHex ? bytesToHex(cipher) : bytesToBase64(cipher)
}

export function  randomUUID(pattern = 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'): string {
  return pattern.replace(/[xy]/g, (char) => {
    const random = Math.floor(Math.random() * 16)
    const value = char === 'x' ? random : (random & 0x3) | 0x8
    return value.toString(16)
  })
}

export function  randomNoCache(): string {
  return `0.${Math.floor(Math.random() * 1e17).toString().padStart(17, '0')}`
}

export function  parseJsonPreservingIds(text: string): Api189 {
  const protectedText = text.replace(/("id"\s*:\s*)(-?\d{16,})(?=\s*[,}])/g, '$1"$2"')
  return JSON.parse(protectedText) as Api189
}

export function  parseHeaderString(value: string): Record<string, string> {
  let decoded = value
  try {
    decoded = decodeURIComponent(value)
  } catch {
    decoded = value
  }
  const headers: Record<string, string> = {}
  for (const part of decoded.split('&')) {
    const index = part.indexOf('=')
    if (index <= 0) continue
    headers[part.slice(0, index)] = part.slice(index + 1)
  }
  return headers
}

export function  decodeTime(value: string | undefined): number {
  if (!value) return 0
  const parsed = Date.parse(value)
  return Number.isFinite(parsed) ? parsed : 0
}

export function  isAuthMessage(message: string): boolean {
  return /InvalidSessionKey|\u767b\u5f55|\u767b\u9646|\u6388\u6743|\u8fc7\u671f|\u5931\u6548|\u672a\u767b\u5f55|session/i.test(message)
}

export function  isTrustedUrl(url: URL): boolean {
  return url.protocol === 'https:' && TRUSTED_REDIRECT_HOSTS.has(url.hostname)
}

export function  hasOAuthParams(value: string): boolean {
  try {
    const url = new URL(value, OAUTH)
    return Boolean(url.searchParams.get('lt')) && Boolean(url.searchParams.get('reqId'))
  } catch {
    return false
  }
}

export function  isLoggedInUrl(value: string): boolean {
  try {
    const url = new URL(value, OAUTH)
    return url.hostname === 'cloud.189.cn' && (url.pathname === '/web/main' || url.pathname === '/main.action')
  } catch {
    return false
  }
}

export function folder189Of(folder: Folder189): Item189 {
  return { ref: String(folder.id), name: folder.name, size: 0, modified: decodeTime(folder.lastOpTime), folder: true }
}

export function file189Of(file: File189): Item189 {
  return {
    ref: String(file.id),
    name: file.name,
    size: Math.max(0, Number(file.size ?? 0)),
    modified: decodeTime(file.lastOpTime),
    folder: false,
  }
}
