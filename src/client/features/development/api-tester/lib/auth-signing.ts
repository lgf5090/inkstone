/**
 * Pure request-authentication signers used by the client before a request reaches the relay.
 *
 * Every helper is deterministic and WebCrypto-based (plus a small MD5 for legacy Digest servers)
 * so it can run in the browser and in unit tests without any server secret.
 */
import type { AwsSigV4Config, DigestAuthConfig, JwtConfig } from '@shared/development/api-tester/types'

const textEncoder = new TextEncoder()

/** WebCrypto's BufferSource overloads reject `ArrayBufferLike`; copies always own an `ArrayBuffer`. */
type Bytes = Uint8Array<ArrayBuffer>

function owned(bytes: Uint8Array): Bytes {
  return new Uint8Array(bytes)
}

function utf8(text: string): Bytes {
  return owned(textEncoder.encode(text))
}

function toBase64Url(bytes: Uint8Array): string {
  let binary = ''
  for (const byte of bytes) binary += String.fromCharCode(byte)
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '')
}

function base64UrlText(text: string): string {
  return toBase64Url(utf8(text))
}

function toHex(bytes: Uint8Array | number[]): string {
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('')
}

async function hmacSha256(key: Bytes, data: Bytes): Promise<Bytes> {
  const cryptoKey = await crypto.subtle.importKey('raw', key, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'])
  return owned(new Uint8Array(await crypto.subtle.sign('HMAC', cryptoKey, data)))
}

async function sha256Hex(data: Bytes | string): Promise<string> {
  const bytes: Bytes = typeof data === 'string' ? utf8(data) : data
  return toHex(owned(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))))
}

// ---------------------------------------------------------------------------
// JWT Bearer (HS256 / HS384 / HS512)
// ---------------------------------------------------------------------------

export function defaultJwtConfig(): JwtConfig {
  return {
    algorithm: 'HS256',
    secret: '',
    issuer: '',
    audience: '',
    subject: '',
    expiresInSec: 3600,
  }
}

export async function signJwt(config: JwtConfig, now = Date.now()): Promise<string> {
  const algorithm = config.algorithm === 'HS384' || config.algorithm === 'HS512' ? config.algorithm : 'HS256'
  const hash = algorithm === 'HS256' ? 'SHA-256' : algorithm === 'HS384' ? 'SHA-384' : 'SHA-512'
  const header = base64UrlText(JSON.stringify({ alg: algorithm, typ: 'JWT' }))
  const issuedAt = Math.floor(now / 1000)
  const payload: Record<string, unknown> = { iat: issuedAt }
  const expiresIn = Number.isFinite(config.expiresInSec) ? Math.max(0, Math.trunc(config.expiresInSec)) : 3600
  if (expiresIn > 0) payload.exp = issuedAt + expiresIn
  if (config.issuer.trim()) payload.iss = config.issuer.trim()
  if (config.audience.trim()) payload.aud = config.audience.trim()
  if (config.subject.trim()) payload.sub = config.subject.trim()
  const body = base64UrlText(JSON.stringify(payload))
  const signingInput = `${header}.${body}`
  const key = await crypto.subtle.importKey('raw', utf8(config.secret), { name: 'HMAC', hash }, false, ['sign'])
  const signature = owned(new Uint8Array(await crypto.subtle.sign('HMAC', key, utf8(signingInput))))
  return `${signingInput}.${toBase64Url(signature)}`
}

// ---------------------------------------------------------------------------
// AWS Signature Version 4
// ---------------------------------------------------------------------------

export function defaultAwsSigV4Config(): AwsSigV4Config {
  return {
    accessKeyId: '',
    secretAccessKey: '',
    region: 'us-east-1',
    service: 's3',
    sessionToken: '',
  }
}

function awsEncode(value: string): string {
  return encodeURIComponent(value).replace(/[!'()*]/g, (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`)
}

function canonicalPath(pathname: string): string {
  if (!pathname) return '/'
  return pathname
    .split('/')
    .map((segment) => {
      try {
        return awsEncode(decodeURIComponent(segment))
      } catch {
        return awsEncode(segment)
      }
    })
    .join('/')
}

function canonicalQuery(search: URLSearchParams): string {
  const pairs: Array<[string, string]> = []
  search.forEach((value, key) => pairs.push([awsEncode(key), awsEncode(value)]))
  pairs.sort((left, right) => (left[0] === right[0] ? (left[1] < right[1] ? -1 : left[1] > right[1] ? 1 : 0) : left[0] < right[0] ? -1 : 1))
  return pairs.map(([key, value]) => `${key}=${value}`).join('&')
}

function amzDate(now: number): { long: string; short: string } {
  const date = new Date(now)
  const pad = (value: number) => String(value).padStart(2, '0')
  const short = `${date.getUTCFullYear()}${pad(date.getUTCMonth() + 1)}${pad(date.getUTCDate())}`
  return { short, long: `${short}T${pad(date.getUTCHours())}${pad(date.getUTCMinutes())}${pad(date.getUTCSeconds())}Z` }
}

export interface SignableRequest {
  method: string
  url: string
  headers: Array<{ key: string; value: string }>
  body?: string | null
  /** Multipart/file bodies cannot be hashed here; S3 accepts the literal UNSIGNED-PAYLOAD. */
  unsignedPayload?: boolean
}

export async function signAwsV4(
  request: SignableRequest,
  config: AwsSigV4Config,
  now = Date.now(),
): Promise<Array<{ key: string; value: string }>> {
  const url = new URL(request.url)
  const { long, short } = amzDate(now)
  const payloadHash = request.unsignedPayload
    ? 'UNSIGNED-PAYLOAD'
    : await sha256Hex(request.body ?? '')
  const headers: Array<{ key: string; value: string }> = request.headers.map((header) => ({ ...header }))
  const setHeader = (key: string, value: string) => {
    const lower = key.toLowerCase()
    const index = headers.findIndex((header) => header.key.toLowerCase() === lower)
    if (index >= 0) headers[index] = { key, value }
    else headers.push({ key, value })
  }
  setHeader('x-amz-date', long)
  if (config.sessionToken.trim()) setHeader('x-amz-security-token', config.sessionToken.trim())
  if (config.service === 's3') setHeader('x-amz-content-sha256', payloadHash)

  const canonicalMap = new Map<string, string[]>()
  for (const header of headers) {
    const key = header.key.trim().toLowerCase()
    if (!key) continue
    const value = header.value.trim().replace(/\s+/g, ' ')
    canonicalMap.set(key, [...(canonicalMap.get(key) ?? []), value])
  }
  if (!canonicalMap.has('host')) canonicalMap.set('host', [url.host])
  const sortedKeys = [...canonicalMap.keys()].sort()
  const canonicalHeaders = sortedKeys.map((key) => `${key}:${(canonicalMap.get(key) ?? []).join(',')}\n`).join('')
  const signedHeaders = sortedKeys.join(';')
  const canonicalRequest = [
    request.method.toUpperCase(),
    canonicalPath(url.pathname),
    canonicalQuery(url.searchParams),
    canonicalHeaders,
    signedHeaders,
    payloadHash,
  ].join('\n')
  const region = config.region.trim() || 'us-east-1'
  const service = config.service.trim() || 's3'
  const scope = `${short}/${region}/${service}/aws4_request`
  const stringToSign = ['AWS4-HMAC-SHA256', long, scope, await sha256Hex(canonicalRequest)].join('\n')
  const kDate = await hmacSha256(utf8(`AWS4${config.secretAccessKey}`), utf8(short))
  const kRegion = await hmacSha256(kDate, utf8(region))
  const kService = await hmacSha256(kRegion, utf8(service))
  const kSigning = await hmacSha256(kService, utf8('aws4_request'))
  const signature = toHex(await hmacSha256(kSigning, utf8(stringToSign)))
  const authorization =
    `AWS4-HMAC-SHA256 Credential=${config.accessKeyId}/${scope}, SignedHeaders=${signedHeaders}, Signature=${signature}`
  setHeader('Authorization', authorization)
  return headers
}

// ---------------------------------------------------------------------------
// HTTP Digest (RFC 2617 / RFC 7616, MD5 and SHA-256)
// ---------------------------------------------------------------------------

export function defaultDigestConfig(): DigestAuthConfig {
  return { username: '', password: '', algorithm: 'MD5' }
}

export function parseDigestChallenge(header: string): Record<string, string> | null {
  const trimmed = header.trim()
  if (!/^digest\s+/i.test(trimmed)) return null
  const params: Record<string, string> = {}
  const body = trimmed.replace(/^digest\s+/i, '')
  const pattern = /([a-zA-Z0-9_-]+)\s*=\s*(?:"((?:[^"\\]|\\.)*)"|([^,\s]+))/g
  let match: RegExpExecArray | null
  while ((match = pattern.exec(body))) {
    const key = match[1]!.toLowerCase()
    const value = match[2] !== undefined ? match[2].replace(/\\(.)/g, '$1') : match[3] ?? ''
    params[key] = value
  }
  return params.nonce ? params : null
}

// Compact RFC 1321 MD5; Digest is the one legacy scheme WebCrypto does not offer.
function md5(bytes: Uint8Array): Bytes {
  const s = [7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22, 5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20, 4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23, 6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21]
  const k = new Uint32Array(64)
  for (let i = 0; i < 64; i++) k[i] = Math.floor(Math.abs(Math.sin(i + 1)) * 0x100000000) >>> 0
  const bitLength = bytes.length * 8
  const paddedLength = (((bytes.length + 8) >> 6) + 1) << 6
  const buffer = new Uint8Array(paddedLength)
  buffer.set(bytes)
  buffer[bytes.length] = 0x80
  const view = new DataView(buffer.buffer)
  view.setUint32(paddedLength - 8, bitLength >>> 0, true)
  view.setUint32(paddedLength - 4, Math.floor(bitLength / 0x100000000), true)
  let a0 = 0x67452301
  let b0 = 0xefcdab89
  let c0 = 0x98badcfe
  let d0 = 0x10325476
  const words = new Uint32Array(16)
  for (let offset = 0; offset < paddedLength; offset += 64) {
    for (let i = 0; i < 16; i++) words[i] = view.getUint32(offset + i * 4, true)
    let a = a0
    let b = b0
    let c = c0
    let d = d0
    for (let i = 0; i < 64; i++) {
      let f = 0
      let g = 0
      if (i < 16) {
        f = (b & c) | (~b & d)
        g = i
      } else if (i < 32) {
        f = (d & b) | (~d & c)
        g = (5 * i + 1) % 16
      } else if (i < 48) {
        f = b ^ c ^ d
        g = (3 * i + 5) % 16
      } else {
        f = c ^ (b | ~d)
        g = (7 * i) % 16
      }
      const temp = d
      d = c
      c = b
      const sum = (a + f + k[i]! + words[g]!) >>> 0
      const rotate = s[i]!
      b = (b + ((sum << rotate) | (sum >>> (32 - rotate)))) >>> 0
      a = temp
    }
    a0 = (a0 + a) >>> 0
    b0 = (b0 + b) >>> 0
    c0 = (c0 + c) >>> 0
    d0 = (d0 + d) >>> 0
  }
  const out: Bytes = new Uint8Array(16)
  const outView = new DataView(out.buffer)
  outView.setUint32(0, a0, true)
  outView.setUint32(4, b0, true)
  outView.setUint32(8, c0, true)
  outView.setUint32(12, d0, true)
  return out
}

async function digestHex(algorithm: 'MD5' | 'SHA-256', text: string): Promise<string> {
  if (algorithm === 'MD5') return toHex(md5(utf8(text)))
  return sha256Hex(text)
}

export interface DigestAnswerInput {
  challenge: Record<string, string>
  username: string
  password: string
  method: string
  uri: string
  cnonce?: string
  nonceCount?: number
}

export async function buildDigestAuthorization(input: DigestAnswerInput): Promise<string> {
  const { challenge } = input
  const realm = challenge.realm ?? ''
  const nonce = challenge.nonce ?? ''
  const algorithm = /SHA-256/i.test(challenge.algorithm ?? '') ? 'SHA-256' : 'MD5'
  const hash = (text: string) => digestHex(algorithm, text)
  const cnonce = input.cnonce ?? toHex(crypto.getRandomValues(new Uint8Array(8)))
  const nc = (input.nonceCount ?? 1).toString(16).padStart(8, '0')
  const ha1 = await hash(`${input.username}:${realm}:${input.password}`)
  const ha2 = await hash(`${input.method.toUpperCase()}:${input.uri}`)
  const qopOptions = (challenge.qop ?? '').split(',').map((value) => value.trim().toLowerCase())
  const qop = qopOptions.includes('auth') ? 'auth' : ''
  const response = qop
    ? await hash(`${ha1}:${nonce}:${nc}:${cnonce}:${qop}:${ha2}`)
    : await hash(`${ha1}:${nonce}:${ha2}`)
  const quote = (value: string) => `"${value.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`
  const parts = [
    `username=${quote(input.username)}`,
    `realm=${quote(realm)}`,
    `nonce=${quote(nonce)}`,
    `uri=${quote(input.uri)}`,
    `response=${quote(response)}`,
    `algorithm=${algorithm}`,
  ]
  if (qop) parts.push(`qop=${qop}`, `nc=${nc}`, `cnonce=${quote(cnonce)}`)
  if (challenge.opaque) parts.push(`opaque=${quote(challenge.opaque)}`)
  return `Digest ${parts.join(', ')}`
}