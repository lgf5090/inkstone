/** MEGA protocol crypto, encoding and payload helpers. */
import { ctr, ecb } from '@noble/ciphers/aes.js'
import { hmac } from '@noble/hashes/hmac.js'
import { sha1 } from '@noble/hashes/legacy.js'

import { DriverError } from './contract'

export const  API_BASE = 'https://g.api.mega.co.nz/cs'

export const  DEFAULT_NODE_TYPE_DRIVE = 2

export const  NODE_TYPE_FILE = 0

export const  NODE_TYPE_FOLDER = 1

export const  NODE_TYPE_TRASH = 4

export const  SNAPSHOT_TTL_MS = 30_000

export const  ENCRYPT_CHUNK = 4 * 1024 * 1024

export interface  MegaRawNode {
  h: string
  p?: string
  t: number
  a?: string
  k?: string
  s?: number
  ts?: number
  u?: string
}

export interface  MegaNode {
  handle: string
  parent?: string
  name: string
  size: number
  modifiedAt: number
  folder: boolean
  type: number
  /** Raw (decrypted) MEGA node key: 16 bytes for folders, 32 bytes for files. */
  key: Uint8Array | null
  attributes: Record<string, unknown>
}

export interface  MegaSessionUser {
  u?: string
  name?: string
}

export interface  MegaGResponse {
  g?: string
  s?: number
}

export interface  MegaUploadSlot {
  p?: string
}

export interface  MegaListResponse {
  f?: MegaRawNode[]
  ph?: Array<{ h: string; ph: string }>
}

export interface  RsaPrivateKey {
  p: bigint
  q: bigint
  d: bigint
  u: bigint
  n: bigint
  bytes: number
}

export const  KEY_INITIAL = new Uint8Array([147, 196, 103, 227, 125, 176, 199, 164, 209, 190, 63, 129, 1, 82, 203, 86])

export const  BASE64URL_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_'

export const  BASE32_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'

export const  utf8 = new TextEncoder()

export const  utf8Decoder = new TextDecoder()

export function  zeroPadTo(value: Uint8Array, block: number): Uint8Array {
  const length = Math.ceil(value.length / block) * block
  if (length === value.length) return value
  const out = new Uint8Array(length)
  out.set(value)
  return out
}

export function  concat(...parts: Uint8Array[]): Uint8Array {
  const length = parts.reduce((total, part) => total + part.length, 0)
  const out = new Uint8Array(length)
  let offset = 0
  for (const part of parts) {
    out.set(part, offset)
    offset += part.length
  }
  return out
}

export function  base64UrlEncode(bytes: Uint8Array): string {
  let value = 0
  let bits = 0
  let out = ''
  for (const byte of bytes) {
    value = (value << 8) | byte
    bits += 8
    while (bits >= 6) {
      bits -= 6
      out += BASE64URL_ALPHABET[(value >> bits) & 0x3f]
    }
  }
  if (bits > 0) out += BASE64URL_ALPHABET[(value << (6 - bits)) & 0x3f]
  return out
}

export function  base64UrlDecode(value: string): Uint8Array {
  const text = value.replace(/-/g, '+').replace(/_/g, '/').replace(/=+$/g, '')
  const binary = atob(text.padEnd(Math.ceil(text.length / 4) * 4, '='))
  const out = new Uint8Array(binary.length)
  for (let index = 0; index < binary.length; index++) out[index] = binary.charCodeAt(index)
  return out
}

export function  bytesToBigInt(bytes: Uint8Array): bigint {
  let hex = '0x0'
  for (const byte of bytes) hex += byte.toString(16).padStart(2, '0')
  return BigInt(hex)
}

export function  bigIntToBytes(value: bigint): Uint8Array {
  let hex = value.toString(16)
  if (hex.length % 2) hex = `0${hex}`
  const out = new Uint8Array(hex.length / 2)
  for (let index = 0; index < out.length; index++) out[index] = Number.parseInt(hex.slice(index * 2, index * 2 + 2), 16)
  return out
}

export function  modPow(base: bigint, exponent: bigint, modulus: bigint): bigint {
  if (modulus === 1n) return 0n
  let result = 1n
  let current = base % modulus
  let power = exponent
  while (power > 0n) {
    if (power & 1n) result = (result * current) % modulus
    current = (current * current) % modulus
    power >>= 1n
  }
  return result
}

export function  aesBlockEncrypt(key: Uint8Array, block: Uint8Array): Uint8Array {
  return ecb(key, { disablePadding: true }).encrypt(block)
}

export function  aesBlockDecrypt(key: Uint8Array, block: Uint8Array): Uint8Array {
  return ecb(key, { disablePadding: true }).decrypt(block)
}

export function  aesEcbEncrypt(key: Uint8Array, data: Uint8Array): Uint8Array {
  const padded = zeroPadTo(data, 16)
  const out = new Uint8Array(padded.length)
  for (let offset = 0; offset < padded.length; offset += 16) {
    out.set(aesBlockEncrypt(key, padded.subarray(offset, offset + 16)), offset)
  }
  return out
}

export function  aesEcbDecrypt(key: Uint8Array, data: Uint8Array): Uint8Array {
  const padded = zeroPadTo(data, 16)
  const out = new Uint8Array(padded.length)
  for (let offset = 0; offset < padded.length; offset += 16) {
    out.set(aesBlockDecrypt(key, padded.subarray(offset, offset + 16)), offset)
  }
  return out
}

export function  aesCbcEncrypt(key: Uint8Array, data: Uint8Array): Uint8Array {
  const padded = zeroPadTo(data, 16)
  const out = new Uint8Array(padded.length)
  let previous: Uint8Array = new Uint8Array(16)
  for (let offset = 0; offset < padded.length; offset += 16) {
    const block = new Uint8Array(16)
    for (let index = 0; index < 16; index++) block[index] = padded[offset + index]! ^ previous[index]!
    const encrypted = aesBlockEncrypt(key, block)
    out.set(encrypted, offset)
    previous = encrypted
  }
  return out
}

export function  aesCbcDecrypt(key: Uint8Array, data: Uint8Array): Uint8Array {
  const padded = zeroPadTo(data, 16)
  const out = new Uint8Array(padded.length)
  let previous: Uint8Array = new Uint8Array(16)
  for (let offset = 0; offset < padded.length; offset += 16) {
    const cipher = padded.subarray(offset, offset + 16)
    const decrypted = aesBlockDecrypt(key, cipher)
    for (let index = 0; index < 16; index++) out[offset + index] = decrypted[index]! ^ previous[index]!
    previous = new Uint8Array(cipher)
  }
  return out
}

export function  prepareKey(password: string): Uint8Array {
  const passwordBytes = utf8.encode(password)
  let key: Uint8Array = new Uint8Array(KEY_INITIAL)
  for (let round = 0; round < 65536; round++) {
    for (let offset = 0; offset < passwordBytes.length; offset += 16) {
      const blockKey = new Uint8Array(16)
      for (let index = 0; index < 16; index += 4) {
        if (index + offset < passwordBytes.length) {
          blockKey.set(passwordBytes.subarray(index + offset, Math.min(index + offset + 4, passwordBytes.length)), index)
        }
      }
      key = aesEcbEncrypt(blockKey, key)
    }
  }
  return key
}

export function  stringHash(key: Uint8Array, text: string): Uint8Array {
  const bytes = utf8.encode(text)
  const words = new Uint32Array(4)
  for (let offset = 0; offset < bytes.length; offset += 4) {
    const remaining = Math.min(4, bytes.length - offset)
    let word = 0
    for (let index = 0; index < remaining; index++) word = (word << 8) | bytes[offset + index]!
    if (remaining < 4) word <<= (4 - remaining) * 8
    words[(offset / 4) & 3] ^= word >>> 0
  }
  let hash: Uint8Array = new Uint8Array(16)
  for (let index = 0; index < 4; index++) {
    hash[index * 4] = (words[index]! >>> 24) & 0xff
    hash[index * 4 + 1] = (words[index]! >>> 16) & 0xff
    hash[index * 4 + 2] = (words[index]! >>> 8) & 0xff
    hash[index * 4 + 3] = words[index]! & 0xff
  }
  for (let round = 0; round < 16384; round++) hash = aesBlockEncrypt(key, hash)
  return new Uint8Array([hash[0]!, hash[1]!, hash[2]!, hash[3]!, hash[8]!, hash[9]!, hash[10]!, hash[11]!])
}

export class  MegaMac {
  private readonly key: Uint8Array
  private mac: Uint8Array
  private readonly blocks: Uint8Array[] = []

  constructor(key: Uint8Array, nonce: Uint8Array) {
    this.key = key
    this.mac = concat(nonce, nonce)
  }

  update(data: Uint8Array): void {
    const padded = zeroPadTo(data, 16)
    for (let offset = 0; offset < padded.length; offset += 16) {
      for (let index = 0; index < 16; index++) this.mac[index] = this.mac[index]! ^ padded[offset + index]!
      this.mac = aesBlockEncrypt(this.key, this.mac)
    }
  }

  condense(): Uint8Array {
    this.blocks.push(this.mac)
    let folded: Uint8Array = new Uint8Array(16)
    for (const block of this.blocks) {
      for (let index = 0; index < 16; index++) folded[index] = folded[index]! ^ block[index]!
      folded = aesBlockEncrypt(this.key, folded)
    }
    return new Uint8Array([
      folded[0]! ^ folded[4]!,
      folded[1]! ^ folded[5]!,
      folded[2]! ^ folded[6]!,
      folded[3]! ^ folded[7]!,
      folded[8]! ^ folded[12]!,
      folded[9]! ^ folded[13]!,
      folded[10]! ^ folded[14]!,
      folded[11]! ^ folded[15]!,
    ])
  }
}

export function  mergeKeyMac(key: Uint8Array, mac: Uint8Array): Uint8Array {
  const merged = new Uint8Array(32)
  merged.set(key, 0)
  merged.set(mac, 24)
  for (let index = 0; index < 16; index++) merged[index] = merged[index]! ^ merged[index + 16]!
  return merged
}

export function  unmergeKeyMac(stored: Uint8Array): Uint8Array {
  const out = new Uint8Array(32)
  out.set(stored)
  for (let index = 0; index < 16; index++) out[index] = out[index]! ^ out[index + 16]!
  return out
}

export function  counterBlock(nonce: Uint8Array, blockIndex: number): Uint8Array {
  const out = new Uint8Array(16)
  out.set(nonce.subarray(0, 8), 0)
  let index = blockIndex
  for (let position = 15; position >= 8; position--) {
    out[position] = index & 0xff
    index = Math.floor(index / 256)
  }
  return out
}

export class  MegaCtrDecryptor {
  private readonly key: Uint8Array
  private readonly nonce: Uint8Array
  private remainder: Uint8Array = new Uint8Array(0)
  private blockIndex = 0

  constructor(key: Uint8Array, nonce: Uint8Array) {
    this.key = key
    this.nonce = nonce
  }

  process(chunk: Uint8Array): Uint8Array {
    const combined = this.remainder.length ? concat(this.remainder, chunk) : chunk
    const fullLength = Math.floor(combined.length / 16) * 16
    const out = new Uint8Array(fullLength)
    if (fullLength > 0) {
      const cipher = ctr(this.key, counterBlock(this.nonce, this.blockIndex))
      out.set(cipher.decrypt(combined.subarray(0, fullLength)))
      this.blockIndex += fullLength / 16
    }
    this.remainder = combined.subarray(fullLength)
    return out
  }

  finish(): Uint8Array {
    if (this.remainder.length === 0) return new Uint8Array(0)
    const cipher = ctr(this.key, counterBlock(this.nonce, this.blockIndex))
    const out = cipher.decrypt(this.remainder)
    this.remainder = new Uint8Array(0)
    return out
  }
}

export function  packAttributes(attributes: Record<string, unknown>): Uint8Array {
  return zeroPadTo(utf8.encode(`MEGA${JSON.stringify(attributes)}`), 16)
}

export function  unpackAttributes(data: Uint8Array): Record<string, unknown> | null {
  const text = utf8Decoder.decode(data)
  if (!text.startsWith('MEGA{')) return null
  const terminator = text.indexOf('\0')
  const payload = terminator >= 0 ? text.slice(4, terminator) : text.slice(4)
  try {
    const parsed = JSON.parse(payload) as unknown
    return parsed && typeof parsed === 'object' ? parsed as Record<string, unknown> : null
  } catch {
    return null
  }
}

export function  readMpi(data: Uint8Array, state: { offset: number }): Uint8Array | null {
  if (state.offset + 2 > data.length) return null
  const bits = (data[state.offset]! * 256) + data[state.offset + 1]!
  const length = Math.ceil(bits / 8)
  state.offset += 2
  if (state.offset + length > data.length) return null
  const value = data.subarray(state.offset, state.offset + length)
  state.offset += length
  return value
}

export function  parseRsaPrivateKey(data: Uint8Array): RsaPrivateKey | null {
  const state = { offset: 0 }
  const parts: Uint8Array[] = []
  for (let index = 0; index < 4; index++) {
    const part = readMpi(data, state)
    if (!part) return null
    parts.push(part)
  }
  const p = bytesToBigInt(parts[0]!)
  const q = bytesToBigInt(parts[1]!)
  const d = bytesToBigInt(parts[2]!)
  const u = bytesToBigInt(parts[3]!)
  if (p === 0n || q === 0n) return null
  return { p, q, d, u, n: p * q, bytes: Math.ceil((p * q).toString(16).length / 2) }
}

export function  rsaDecrypt(ciphertext: Uint8Array, key: RsaPrivateKey): Uint8Array {
  const c = bytesToBigInt(ciphertext)
  const xp = modPow(c % key.p, key.d % (key.p - 1n), key.p)
  const xq = modPow(c % key.q, key.d % (key.q - 1n), key.q)
  const t = ((((xq - xp) % key.q) + key.q) % key.q * key.u) % key.q
  return bigIntToBytes(t * key.p + xp)
}

export function  base32Decode(value: string): Uint8Array {
  const text = value.replace(/=+/g, '').replace(/\s+/g, '').toUpperCase()
  const out: number[] = []
  let buffer = 0
  let bits = 0
  for (const character of text) {
    const index = BASE32_ALPHABET.indexOf(character)
    if (index < 0) continue
    buffer = (buffer << 5) | index
    bits += 5
    if (bits >= 8) {
      bits -= 8
      out.push((buffer >> bits) & 0xff)
    }
  }
  return new Uint8Array(out)
}

export async function  totpFromSecret(secret: string): Promise<string> {
  const key = base32Decode(secret)
  if (key.length === 0) return ''
  const counter = Math.floor(Date.now() / 30_000)
  const message = new Uint8Array(8)
  let value = counter
  for (let index = 7; index >= 0; index--) {
    message[index] = value & 0xff
    value = Math.floor(value / 256)
  }
  const digest = hmac(sha1, key, message)
  const offset = digest[digest.length - 1]! & 0x0f
  const code = ((digest[offset]! & 0x7f) << 24) | (digest[offset + 1]! << 16) | (digest[offset + 2]! << 8) | digest[offset + 3]!
  return String(code % 1_000_000).padStart(6, '0')
}

export function  errorForCode(code: number): DriverError {
  if (code === -4) return DriverError.rateLimited('MEGA is rate limiting requests; wait a few seconds and retry')
  if (code === -9) return DriverError.notFound('MEGA reports that the node does not exist')
  if (code === -15 || code === -16) return DriverError.auth('MEGA session is no longer valid')
  if (code === -26) return DriverError.auth('MEGA requires a second factor: provide the twoFaCode credential (or twoFaSecret)')
  if (code === -17 || code === -24) return DriverError.upstream('MEGA storage quota is exhausted')
  if (code === -3) return DriverError.upstream('MEGA is temporarily congested', 1_000)
  if (code === -8) return DriverError.upstream('MEGA upload target expired')
  return DriverError.upstream(`MEGA API answered error ${code}`)
}

export function  parseUploadHandle(body: string): string {
  let value = body.trim()
  if (value.startsWith('"')) {
    try {
      const parsed = JSON.parse(value) as unknown
      if (typeof parsed === 'string') value = parsed
    } catch {
      // Fall through to the raw body.
    }
  }
  if (!/^[A-Za-z0-9_-]{6,}$/.test(value)) {
    throw DriverError.upstream(`MEGA returned an invalid upload handle: ${value.slice(0, 40)}`)
  }
  return value
}
