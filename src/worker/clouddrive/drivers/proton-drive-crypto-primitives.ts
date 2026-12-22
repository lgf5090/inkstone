/** Proton Drive crypto primitives, encoding helpers and login protocol helpers. */
import bcrypt from 'bcryptjs'
import { hmac } from '@noble/hashes/hmac.js'
import { sha1 } from '@noble/hashes/legacy.js'
import { sha256 } from '@noble/hashes/sha2.js'

export const ACCOUNT_API = 'https://account.proton.me/api'

export const DRIVE_API = 'https://drive.proton.me/api'

export const APP_VERSION = 'web-drive@5.2.0+0f69f7a8'

export const SDK_VERSION = 'js@0.3.0'

export const USER_AGENT = 'ProtonDrive/v1.70.0 (Windows NT 10.0; Win64; x64)'

export const JSON_MIME = 'application/vnd.protonmail.v1+json'

export const LIST_PAGE_SIZE = 150

export const MAX_LIST_PAGES = 60

export const SHARE_TYPE_MAIN = 1

export const LINK_TYPE_FILE = 1

export const LINK_TYPE_FOLDER = 2

export const ANONYMOUS_SENDER = 'Anonymous Sender    '

export const utf8 = new TextEncoder()

export const utf8Decoder = new TextDecoder()

export interface ProtonSalt {
  ID: string
  KeySalt: string
}

export interface ProtonRawKey {
  ID: string
  PrivateKey: string
  Token?: string | null
  Primary?: number
}

export interface ProtonUser {
  ID: string
  Name?: string
  Email?: string
  Keys: ProtonRawKey[]
}

export interface ProtonAddress {
  ID: string
  Email: string
  Keys: ProtonRawKey[]
}

export interface ProtonShare {
  ShareID: string
  VolumeID: string
  RootLinkID: string
  Type: number
  AddressID: string
  Key: string
  Passphrase: string
  Creator?: string
}

export interface ProtonFileProperties {
  ContentKeyPacket?: string
}

export interface ProtonLink {
  LinkID: string
  ParentLinkID?: string
  Type: number
  Name: string
  Size: number
  ModifyTime: number
  CreateTime: number
  NodeKey: string
  NodePassphrase: string
  Hash?: string
  XAttr?: string
  FileProperties?: ProtonFileProperties
}

export interface ProtonBlock {
  Index: number
  BareURL: string
  Token: string
}

export interface ProtonRevision {
  ID: string
  Size: number
  State: number
  Blocks?: ProtonBlock[]
}

export interface ProtonSessionKey {
  algorithm: number
  key: Uint8Array
}

export interface ProtonReusable {
  UID: string
  AccessToken: string
  RefreshToken: string
  SaltedKeyPass: string
}

export interface ParsedPrivateKey {
  algorithm: number
  fingerprint: Uint8Array
  keyId: Uint8Array
  publicBody: Uint8Array
  oid: Uint8Array | null
  oidParams: { hash: number; cipher: number; reserved: number } | null
  point: Uint8Array | null
  scalar: Uint8Array | null
  rsa: { n: bigint; e: bigint; d: bigint; p: bigint; q: bigint; u: bigint } | null
}

export interface PgpPacket {
  tag: number
  body: Uint8Array
}

export class PgpError extends Error {}

export function concatBytes(...parts: Uint8Array[]): Uint8Array {
  const length = parts.reduce((total, part) => total + part.length, 0)
  const out = new Uint8Array(length)
  let offset = 0
  for (const part of parts) {
    out.set(part, offset)
    offset += part.length
  }
  return out
}

export function bytesToBigInt(bytes: Uint8Array): bigint {
  let hex = '0x0'
  for (const byte of bytes) hex += byte.toString(16).padStart(2, '0')
  return BigInt(hex)
}

export function bigIntToBytes(value: bigint, length?: number): Uint8Array {
  let hex = value.toString(16)
  if (hex.length % 2) hex = `0${hex}`
  const bytes = new Uint8Array(hex.length / 2)
  for (let index = 0; index < bytes.length; index++) bytes[index] = Number.parseInt(hex.slice(index * 2, index * 2 + 2), 16)
  if (length === undefined || bytes.length >= length) return bytes
  const padded = new Uint8Array(length)
  padded.set(bytes, length - bytes.length)
  return padded
}

export function modPow(base: bigint, exponent: bigint, modulus: bigint): bigint {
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

export function base64Decode(value: string): Uint8Array {
  const text = value.replace(/-/g, '+').replace(/_/g, '/').replace(/\s+/g, '')
  const binary = atob(text.padEnd(Math.ceil(text.length / 4) * 4, '='))
  const out = new Uint8Array(binary.length)
  for (let index = 0; index < binary.length; index++) out[index] = binary.charCodeAt(index)
  return out
}

export function base64Encode(bytes: Uint8Array): string {
  let binary = ''
  for (const byte of bytes) binary += String.fromCharCode(byte)
  return btoa(binary)
}

export let openpgpPromise: Promise<typeof import('openpgp')> | null = null

export function loadOpenpgp(): Promise<typeof import('openpgp')> {
  openpgpPromise ??= import('openpgp')
  return openpgpPromise
}

export async function encryptProtonText(text: string, publicKeyArmored: string): Promise<string> {
  const pgp = await loadOpenpgp()
  let key: import('openpgp').PublicKey
  try {
    key = (await pgp.readPrivateKey({ armoredKey: publicKeyArmored })).toPublic()
  } catch {
    key = await pgp.readKey({ armoredKey: publicKeyArmored }) as import('openpgp').PublicKey
  }
  const message = await pgp.createMessage({ text })
  return await pgp.encrypt({ message, encryptionKeys: key, format: 'armored' }) as string
}

export function protonNameHash(name: string): string {
  return base64Encode(sha256(utf8.encode(name)))
}

export function randomProtonPassphrase(): string {
  return base64Encode(crypto.getRandomValues(new Uint8Array(16)))
}

export function xorBytes(left: Uint8Array, right: Uint8Array): Uint8Array {
  const length = Math.max(left.length, right.length)
  const out = new Uint8Array(length)
  for (let index = 0; index < length; index++) out[index] = (left[index] ?? 0) ^ (right[index] ?? 0)
  return out
}

export function trimLeadingZero(bytes: Uint8Array): Uint8Array {
  return bytes.length > 1 && bytes[0] === 0 ? bytes.subarray(1) : bytes
}

export const BCRYPT_ALPHABET = './ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789'

export const BCRYPT_SALT_BASE = '$2a$10$'

export function bytesToBcryptBase64(bytes: Uint8Array): string {
  let out = ''
  let bits = 0
  let accumulator = 0
  for (const byte of bytes) {
    accumulator = (accumulator << 8) | byte
    bits += 8
    while (bits >= 6) {
      bits -= 6
      out += BCRYPT_ALPHABET[(accumulator >> bits) & 0x3f]
    }
  }
  if (bits > 0) out += BCRYPT_ALPHABET[(accumulator << (6 - bits)) & 0x3f]
  return out
}

export function bcryptBase64ToBytes(text: string): Uint8Array {
  const out: number[] = []
  let accumulator = 0
  let bits = 0
  for (const character of text) {
    const value = BCRYPT_ALPHABET.indexOf(character)
    if (value < 0) continue
    accumulator = (accumulator << 6) | value
    bits += 6
    if (bits >= 8) {
      bits -= 8
      out.push((accumulator >> bits) & 0xff)
    }
  }
  return new Uint8Array(out)
}

export function protonBcrypt(password: string, salt: Uint8Array): string {
  const saltChars = bytesToBcryptBase64(salt).padEnd(22, '.')
  return bcrypt.hashSync(password, `${BCRYPT_SALT_BASE}${saltChars}`)
}

export function deriveSaltedKeyPass(password: string, keySaltBase64: string): string {
  const full = protonBcrypt(password, base64Decode(keySaltBase64))
  return full.slice(BCRYPT_SALT_BASE.length)
}

export function deriveSrpPasswordHash(password: string, salt: Uint8Array): Uint8Array {
  return bcryptBase64ToBytes(protonBcrypt(password, salt))
}

export interface SrpProof {
  clientEphemeral: string
  clientProof: string
  srpSession: string
}

export async function computeSrpProof(
  username: string,
  password: string,
  info: { Modulus: string; ServerEphemeral: string; Salt: string; Version?: number; SRPSession: string },
): Promise<SrpProof> {
  const version = Number(info.Version) || 4
  const modulusBytes = trimLeadingZero(base64Decode(info.Modulus))
  const N = bytesToBigInt(modulusBytes)
  const B = bytesToBigInt(base64Decode(info.ServerEphemeral))
  const salt = base64Decode(info.Salt)
  if (B % N === 0n) throw new PgpError('The SRP server ephemeral is invalid')

  const hashedPassword = version >= 2
    ? deriveSrpPasswordHash(password, salt)
    : utf8.encode(password)
  const xHash = sha256(concatBytes(salt, hashedPassword))
  const x = bytesToBigInt(xHash)

  const secret = crypto.getRandomValues(new Uint8Array(32))
  const a = bytesToBigInt(secret)
  const A = modPow(2n, a, N)
  const aBytes = bigIntToBytes(A, modulusBytes.length)

  let multiplier = 0n
  if (version >= 2) {
    const gBytes = new Uint8Array(modulusBytes.length)
    gBytes[gBytes.length - 1] = 2
    multiplier = bytesToBigInt(sha256(concatBytes(modulusBytes, gBytes)))
  }
  const bBytes = bigIntToBytes(B, modulusBytes.length)
  const u = bytesToBigInt(sha256(concatBytes(aBytes, bBytes)))
  const gx = modPow(2n, x, N)
  let base = (B - ((multiplier * gx) % N)) % N
  if (base < 0n) base += N
  const S = modPow(base, a + u * x, N)
  const sBytes = bigIntToBytes(S, modulusBytes.length)

  const hN = sha256(modulusBytes)
  const hG = sha256(new Uint8Array([2]))
  const hU = sha256(utf8.encode(username))
  const leading = xorBytes(hN, hG)
  const proof = sha256(concatBytes(leading, hU, salt, aBytes, bBytes, sBytes))
  return {
    clientEphemeral: base64Encode(aBytes),
    clientProof: base64Encode(proof),
    srpSession: info.SRPSession,
  }
}

export const BASE32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'

export function base32Decode(value: string): Uint8Array {
  const text = value.replace(/=+/g, '').replace(/\s+/g, '').toUpperCase()
  const out: number[] = []
  let buffer = 0
  let bits = 0
  for (const character of text) {
    const index = BASE32.indexOf(character)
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

export function totpCode(secret: string): string {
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
