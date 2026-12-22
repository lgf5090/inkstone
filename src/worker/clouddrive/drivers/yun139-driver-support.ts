/** Shared types, constants, and helper functions. */
import { cbc, ecb } from '@noble/ciphers/aes.js'
import { md5, sha1 } from '@noble/hashes/legacy.js'

export const USER_AGENT = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36'

export const ROUTE_URL = 'https://user-njs.yun.139.com/user/route/qryRoutePolicy'

export const REFRESH_URL = 'https://user-njs.yun.139.com/user/auth/refreshToken'

export const MAIL_LOGIN_URL = 'https://mail.10086.cn/Login/Login.ashx'

export const MAIL_ARTIFACT_URL = 'https://smsrebuild1.mail.10086.cn/setting/s'

export const MAIL_SSO_URL = 'https://user-njs.yun.139.com/user/thirdlogin'

export const MAIL_KEY_1 = '73634235495062495331515373756c734e7253306c673d3d'

export const MAIL_KEY_2 = '7150714477323633586746674c337538'

export const DEFAULT_HOST = 'https://yun.139.com'

export const ROOT_PARENT_IDS = new Set(['/', '0', 'root', 'cloud139_root'])

export const ROUTE_RETRY_CODES = new Set(['9000', '9008', '9100'])

export const PAGE_LIMIT = 100

export const MAX_PAGES = 50

export type Yun139Type = 'personal_new' | 'personal' | 'family' | 'group'

export interface PersonalItem {
  fileId?: string
  catalogId?: string
  catalogID?: string
  name: string
  size?: number | string
  type: string
  createdAt?: string
  updatedAt?: string
  thumbnailUrls?: Array<{ style?: string; url?: string }>
}

export interface RawItem {
  ref: string
  name: string
  size: number
  modified: number
  folder: boolean
}

export interface ApiPayload {
  success?: boolean
  code?: string | number
  message?: string
  msg?: string
  data?: Record<string, unknown>
}

export const encoder = new TextEncoder()

export const decoder = new TextDecoder()

export function utf8(text: string): Uint8Array {
  return encoder.encode(text)
}

export function bytesToHex(bytes: Uint8Array): string {
  let out = ''
  for (const byte of bytes) out += byte.toString(16).padStart(2, '0')
  return out
}

export function hexToBytes(hex: string): Uint8Array {
  const clean = hex.replace(/[^0-9a-f]/gi, '')
  const out = new Uint8Array(clean.length / 2)
  for (let index = 0; index < out.length; index += 1) {
    out[index] = Number.parseInt(clean.slice(index * 2, index * 2 + 2), 16)
  }
  return out
}

export function bytesToBase64(bytes: Uint8Array): string {
  let binary = ''
  for (const byte of bytes) binary += String.fromCharCode(byte)
  return btoa(binary)
}

export function base64ToBytes(value: string): Uint8Array {
  const binary = atob(value.replace(/\s+/g, ''))
  const out = new Uint8Array(binary.length)
  for (let index = 0; index < binary.length; index += 1) out[index] = binary.charCodeAt(index)
  return out
}

export function base64ToText(value: string): string {
  return decoder.decode(base64ToBytes(value))
}

export function md5Hex(value: string | Uint8Array): string {
  return bytesToHex(md5(typeof value === 'string' ? utf8(value) : value))
}

export function sha1Hex(value: string): string {
  return bytesToHex(sha1(utf8(value)))
}

export function aesCbcEncryptBase64(text: string, keyHex: string): string {
  const iv = new Uint8Array(16)
  crypto.getRandomValues(iv)
  const ciphertext = cbc(hexToBytes(keyHex), iv).encrypt(utf8(text))
  const combined = new Uint8Array(iv.length + ciphertext.length)
  combined.set(iv, 0)
  combined.set(ciphertext, iv.length)
  return bytesToBase64(combined)
}

export function aesEcbDecryptHex(hex: string, keyHex: string): string {
  return decoder.decode(ecb(hexToBytes(keyHex)).decrypt(hexToBytes(hex)))
}

export function sortedJson(value: unknown): string {
  if (value === null || typeof value === 'number' || typeof value === 'boolean') return JSON.stringify(value)
  if (typeof value === 'string') return JSON.stringify(value)
  if (Array.isArray(value)) return `[${value.map((item) => sortedJson(item)).join(',')}]`
  const record = value as Record<string, unknown>
  const keys = Object.keys(record).sort()
  return `{${keys.map((key) => `${JSON.stringify(key)}:${sortedJson(record[key])}`).join(',')}}`
}

export function randomString(length: number): string {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789'
  let out = ''
  for (let index = 0; index < length; index += 1) {
    out += alphabet[Math.floor(Math.random() * alphabet.length)]
  }
  return out
}

export function pad(value: number): string {
  return String(value).padStart(2, '0')
}

export function formatTime(date: Date): string {
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`
}

export function calSign(body: string, timestamp: string, random: string): string {
  const encoded = encodeURIComponent(body)
  const sorted = Array.from(encoded).sort().join('')
  const digest = md5Hex(bytesToBase64(utf8(sorted))) + md5Hex(`${timestamp}:${random}`)
  return md5Hex(digest).toUpperCase()
}

export function isAuthMessage(message: string): boolean {
  return /token|\u767b\u5f55|\u767b\u9646|\u6388\u6743|\u8fc7\u671f|\u5931\u6548|\u672a\u767b\u5f55|authorization/i.test(message)
}

export function decodeTime(value: string | undefined): number {
  if (!value) return 0
  const parsed = Date.parse(value)
  return Number.isFinite(parsed) ? parsed : 0
}

export function sizeOf(value: unknown): number {
  const number = typeof value === 'number' ? value : Number.parseInt(String(value ?? '0'), 10)
  return Number.isFinite(number) && number > 0 ? number : 0
}

export function sameName(left: string, right: string): boolean {
  return left.trim().normalize('NFC') === right.trim().normalize('NFC')
}

