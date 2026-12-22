/** Pure protocol helpers and payload parsing for the GuangYaPan driver. */
import { createHash, createHmac, randomUUID } from 'node:crypto'
import { DriverError, driverEntryMime, type DriverContext, type DriverEntry } from './contract'

export const ACCOUNT = 'https://account.guangyapan.com'

export const API = 'https://api.guangyapan.com'

export const PAGE_SIZE = 100

export const MAX_LIST_PAGES = 50

export const ORDER_BY = 3

export const SORT_TYPE = 1

export const UPLOAD_PART_SIZE = 5 * 1024 * 1024

export const MAX_CAPTCHA_REFRESHES = 2

export interface  GypFile {
  fileId: string
  parentId?: string
  fileName: string
  fileSize?: number
  resType: number
  ctime?: number
  utime?: number
}

export interface  GypToken {
  access_token?: string
  refresh_token?: string
  expires_in?: number
  error?: string
  error_description?: string
}

export interface  GypCommon<T> {
  code?: number
  msg?: string
  error?: string
  data?: T
}

export interface  GypUploadCreds {
  accessKeyID?: string
  secretAccessKey?: string
  sessionToken?: string
}

export interface  GypUploadToken {
  taskId?: string
  objectPath?: string
  bucketName?: string
  endPoint?: string
  fullEndPoint?: string
  creds?: GypUploadCreds
  accessKeyID?: string
  secretAccessKey?: string
  sessionToken?: string
}

export interface  GypIdentity {
  clientId: string
  deviceId: string
  deviceSign: string
  phone: string
}

export function  normalizeDeviceId(value: string): string {
  const normalized = value.toLowerCase().replace(/-/g, '')
  return /^[0-9a-f]{32}$/.test(normalized) ? normalized : ''
}

export function  md5(value: string | Uint8Array): string {
  return createHash('md5').update(value).digest('hex')
}

export function  normalizePhoneE164(value: string): string {
  const phone = value.trim().replace(/\s/g, '')
  if (!phone) return ''
  if (phone.startsWith('+')) {
    if (phone.startsWith('+86') && phone.length > 3) return `+86 ${phone.slice(3)}`
    return phone
  }
  const digits = phone.replace(/\D/g, '')
  if (digits.length === 11) return `+86 ${digits}`
  return phone
}

export function  identityOf(ctx: DriverContext): GypIdentity {
  const clientId = String(ctx.credentials.clientId ?? '')
  const phone = normalizePhoneE164(
    typeof ctx.config.phoneNumber === 'string' ? ctx.config.phoneNumber : String(ctx.credentials.phoneNumber ?? ''),
  )
  const seed = `${clientId}${phone}`
  const deviceId = normalizeDeviceId(String(ctx.credentials.deviceId ?? ''))
    || (seed ? md5(seed) : randomUUID().replace(/-/g, ''))
  return { clientId, deviceId, deviceSign: `wdi10.${deviceId}`, phone }
}

export function  buildAccountHeaders(identity: GypIdentity, captchaToken = ''): Record<string, string> {
  const headers: Record<string, string> = {
    Accept: 'application/json, text/plain, */*',
    'Content-Type': 'application/json',
    'X-Device-Model': 'chrome%2F147.0.0.0',
    'X-Device-Name': 'PC-Chrome',
    'X-Device-Sign': identity.deviceSign,
    'X-Net-Work-Type': 'NONE',
    'X-OS-Version': 'MacIntel',
    'X-Platform-Version': '1',
    'X-Protocol-Version': '301',
    'X-Provider-Name': 'NONE',
    'X-SDK-Version': '9.0.2',
    'X-Client-Id': identity.clientId,
    'X-Client-Version': '0.0.1',
    'X-Device-Id': identity.deviceId,
  }
  if (captchaToken) headers['X-Captcha-Token'] = captchaToken
  return headers
}

export function  accountError(status: number, payload: { error?: string; error_description?: string } | null): DriverError {
  const detail = String(payload?.error_description || payload?.error || '').trim()
  const suffix = detail ? `: ${detail}` : ''
  if (status === 429) return DriverError.rateLimited('GuangYaPan is rate limiting account requests')
  if (status === 404) return DriverError.notFound(`GuangYaPan account endpoint is missing (HTTP 404${suffix})`)
  if (status >= 500) return DriverError.upstream(`GuangYaPan account request failed (HTTP ${status}${suffix})`)
  return DriverError.auth(`GuangYaPan refused the account request (HTTP ${status}${suffix})`)
}

export async function  accountRequest<T>(
  identity: GypIdentity,
  path: string,
  body: Record<string, unknown>,
  captchaToken = '',
): Promise<{ status: number; payload: (T & { error?: string; error_description?: string }) | null }> {
  let response: Response
  try {
    response = await fetch(`${ACCOUNT}${path}`, {
      method: 'POST',
      headers: buildAccountHeaders(identity, captchaToken),
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(30_000),
    })
  } catch (error) {
    throw DriverError.upstream(`GuangYaPan account endpoint could not be reached: ${error instanceof Error ? error.message : String(error)}`)
  }
  const payload = await response.json().catch(() => null) as (T & { error?: string; error_description?: string }) | null
  return { status: response.status, payload }
}

export function  isCaptchaInvalid(payload: { error?: string; error_description?: string } | null): boolean {
  const text = `${payload?.error || ''} ${payload?.error_description || ''}`
  return text.includes('captcha_invalid') || text.includes('captcha_token expired')
}

export async function  ensureCaptchaToken(ctx: DriverContext, identity: GypIdentity, force: boolean): Promise<string> {
  const cached = String(ctx.credentials.captchaToken ?? '').trim()
  if (!force && cached) return cached
  const result = await accountRequest<{ captcha_token?: string; expires_in?: number }>(
    identity,
    '/v1/shield/captcha/init',
    {
      client_id: identity.clientId,
      action: 'POST:/v1/auth/verification',
      device_id: identity.deviceId,
      meta: {
        username: identity.phone,
        phone_number: identity.phone,
        VERIFICATION_PHONE: identity.phone,
      },
    },
    cached,
  )
  if (result.status >= 400 || result.payload?.error) throw accountError(result.status, result.payload)
  const token = String(result.payload?.captcha_token ?? '').trim()
  if (!token) throw DriverError.auth('GuangYaPan returned no captcha token')
  await ctx.saveCredentials({ captchaToken: token })
  ctx.credentials.captchaToken = token
  return token
}

export async function requestGuangYaPanVerification(ctx: DriverContext): Promise<string> {
  const identity = identityOf(ctx)
  if (!identity.clientId) throw DriverError.auth('GuangYaPan needs a client id before sending an SMS code')
  if (!identity.phone) throw DriverError.auth('GuangYaPan needs a phone number before sending an SMS code')
  let captchaToken = await ensureCaptchaToken(ctx, identity, false)
  for (let attempt = 0; attempt <= MAX_CAPTCHA_REFRESHES; attempt++) {
    const result = await accountRequest<{ verification_id?: string }>(
      identity,
      '/v1/auth/verification',
      { phone_number: identity.phone, target: 'ANY', client_id: identity.clientId },
      captchaToken,
    )
    if (!isCaptchaInvalid(result.payload)) {
      if (result.status >= 400 || result.payload?.error) throw accountError(result.status, result.payload)
      const verificationId = String(result.payload?.verification_id ?? '').trim()
      if (!verificationId) throw DriverError.auth('GuangYaPan returned no verification id')
      await ctx.saveCredentials({ verificationId })
      ctx.credentials.verificationId = verificationId
      return verificationId
    }
    if (attempt === MAX_CAPTCHA_REFRESHES) {
      throw accountError(result.status, result.payload)
    }
    captchaToken = await ensureCaptchaToken(ctx, identity, true)
  }
  throw DriverError.auth('GuangYaPan did not accept the captcha token')
}

export async function completeGuangYaPanLogin(
  ctx: DriverContext,
  code: string,
): Promise<{ accessToken: string; refreshToken: string }> {
  const identity = identityOf(ctx)
  const verificationId = String(ctx.credentials.verificationId ?? '').trim()
  const verifyCode = String(code ?? '').trim()
  if (!identity.clientId) throw DriverError.auth('GuangYaPan needs a client id before signing in')
  if (!identity.phone) throw DriverError.auth('GuangYaPan needs a phone number before signing in')
  if (!verificationId) throw DriverError.auth('GuangYaPan needs a verification id; request an SMS code first')
  if (!verifyCode) throw DriverError.auth('GuangYaPan needs the SMS verification code')

  const verify = await accountRequest<{ verification_token?: string }>(
    identity,
    '/v1/auth/verification/verify',
    { verification_id: verificationId, verification_code: verifyCode, client_id: identity.clientId },
  )
  if (verify.status >= 400 || verify.payload?.error) throw accountError(verify.status, verify.payload)
  const verificationToken = String(verify.payload?.verification_token ?? '').trim()
  if (!verificationToken) throw DriverError.auth('GuangYaPan returned no verification token')

  const signin = await accountRequest<{ access_token?: string; refresh_token?: string; expires_in?: number }>(
    identity,
    '/v1/auth/signin',
    {
      verification_code: verifyCode,
      verification_token: verificationToken,
      username: identity.phone,
      client_id: identity.clientId,
    },
  )
  if (signin.status >= 400 || signin.payload?.error) throw accountError(signin.status, signin.payload)
  const accessToken = String(signin.payload?.access_token ?? '').trim()
  if (!accessToken) throw DriverError.auth('GuangYaPan returned no access token')
  const refreshToken = String(signin.payload?.refresh_token ?? '').trim()

  const patch: Record<string, string> = {
    accessToken,
    refreshToken,
    expiresAt: String(Date.now() + (Number(signin.payload?.expires_in) || 3600) * 1000),
    verificationId: '',
  }
  await ctx.saveCredentials(patch)
  Object.assign(ctx.credentials, patch)
  return { accessToken, refreshToken }
}

export function  parseGypTime(value: number | undefined): number {
  return Number(value) > 0 ? Number(value) * 1000 : 0
}

export function  fileEntry(file: GypFile): DriverEntry {
  const folder = file.resType === 2
  return {
    name: file.fileName,
    kind: folder ? 'folder' : 'file',
    size: folder ? 0 : (Number(file.fileSize) || 0),
    modifiedAt: parseGypTime(file.utime || file.ctime),
    ref: file.fileId,
    mime: folder ? 'application/octet-stream' : driverEntryMime(file.fileName),
  }
}

export function  downloadError(status: number): DriverError {
  if (status === 401 || status === 403) return DriverError.auth(`GuangYaPan refused the download (HTTP ${status})`)
  if (status === 404) return DriverError.notFound('GuangYaPan returned no download resource (HTTP 404)')
  if (status === 429) return DriverError.rateLimited('GuangYaPan is rate limiting downloads')
  return DriverError.upstream(`GuangYaPan download failed (HTTP ${status})`)
}

export function  isSuccessMessage(message: string): boolean {
  const value = message.trim().toLowerCase()
  return !value || value === 'success' || value === 'ok' || value.includes('\u6210\u529f')
}

export function  isUploadDoneMessage(message: string): boolean {
  const value = message.trim().toLowerCase()
  if (!value) return false
  return value === '\u4e0a\u4f20\u5df2\u5b8c\u6210'
    || value === 'upload completed'
    || value === 'already uploaded'
    || value === '\u79d2\u4f20\u6210\u529f'
}

export function  normalizeOssEndpoint(endpoint: string, bucket: string): string {
  let value = endpoint.trim()
  if (!value) return ''
  if (!value.startsWith('http://') && !value.startsWith('https://')) value = `https://${value}`
  try {
    const parsed = new URL(value)
    if (bucket && parsed.host.startsWith(`${bucket}.`)) parsed.host = parsed.host.slice(bucket.length + 1)
    return parsed.toString().replace(/\/+$/, '')
  } catch {
    return value
  }
}

export function  ossAuthorization(input: {
  method: string
  contentType: string
  date: string
  securityToken: string
  resource: string
  accessKeyID: string
  secretAccessKey: string
}): string {
  const tokenHeader = input.securityToken ? `x-oss-security-token:${input.securityToken}\n` : ''
  const stringToSign = `${input.method}\n\n${input.contentType}\n${input.date}\n${tokenHeader}${input.resource}`
  const signature = createHmac('sha1', input.secretAccessKey).update(stringToSign).digest('base64')
  return `OSS ${input.accessKeyID}:${signature}`
}

export async function  ossRequest(input: {
  method: 'POST' | 'PUT'
  url: string
  contentType: string
  body?: BodyInit
  securityToken: string
  resource: string
  accessKeyID: string
  secretAccessKey: string
}): Promise<Response> {
  const date = new Date().toUTCString()
  const headers: Record<string, string> = {
    Date: date,
    'Content-Type': input.contentType,
    Authorization: ossAuthorization({ ...input, date }),
  }
  if (input.securityToken) headers['x-oss-security-token'] = input.securityToken
  return await fetch(input.url, {
    method: input.method,
    headers,
    body: input.body,
    signal: AbortSignal.timeout(120_000),
  })
}

export function  validName(value: string): string {
  const name = value.trim()
  if (!name || name.includes('/') || name.includes('\\') || /[\u0000-\u001f]/.test(name)) {
    throw DriverError.invalid('The name is not a valid single path segment')
  }
  return name
}
