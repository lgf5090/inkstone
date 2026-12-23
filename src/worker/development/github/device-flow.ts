import type { Env } from '../../env'
import { ApiError } from '../../lib/errors'

const DEVICE_CODE_URL = 'https://github.com/login/device/code'
const ACCESS_TOKEN_URL = 'https://github.com/login/oauth/access_token'
const DEVICE_REQUEST_TIMEOUT_MS = 10_000
const DEVICE_SCOPE = 'public_repo gist read:user'

export interface GithubDeviceFlowStart {
  deviceCode: string
  userCode: string
  verificationUri: string
  expiresIn: number
  interval: number
}

export interface GithubDeviceFlowPoll {
  pending: boolean
  slowDown?: boolean
  token?: string
}

function clientIdOf(env: Env): string {
  const clientId = env.GITHUB_OAUTH_CLIENT_ID?.trim()
  if (!clientId) throw new ApiError(503, 'github_oauth_not_configured', 'GitHub Device Flow is not configured')
  return clientId
}

async function readJsonRecord(response: Response): Promise<Record<string, unknown>> {
  try {
    const value: unknown = await response.json()
    if (value && typeof value === 'object' && !Array.isArray(value)) return value as Record<string, unknown>
  } catch (error) {
    console.warn('[inkstone] GitHub Device Flow response could not be parsed:', error)
  }
  throw new ApiError(502, 'github_upstream', 'GitHub returned an unexpected Device Flow response')
}

export async function startGithubDeviceFlow(env: Env): Promise<GithubDeviceFlowStart> {
  const clientId = clientIdOf(env)
  let response: Response
  try {
    response = await fetch(DEVICE_CODE_URL, {
      method: 'POST',
      headers: { Accept: 'application/json', 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ client_id: clientId, scope: DEVICE_SCOPE }).toString(),
      signal: AbortSignal.timeout(DEVICE_REQUEST_TIMEOUT_MS),
    })
  } catch (error) {
    console.warn('[inkstone] GitHub Device Flow start failed:', error)
    throw new ApiError(502, 'github_upstream', 'GitHub Device Flow could not be started')
  }
  if (!response.ok) {
    throw new ApiError(502, 'github_upstream', `GitHub Device Flow rejected the request (${response.status})`)
  }
  const body = await readJsonRecord(response)
  const deviceCode = typeof body.device_code === 'string' ? body.device_code.trim() : ''
  const userCode = typeof body.user_code === 'string' ? body.user_code.trim() : ''
  const verificationUri = typeof body.verification_uri === 'string' ? body.verification_uri.trim() : ''
  if (!deviceCode || !userCode || !verificationUri.startsWith('https://')) {
    throw new ApiError(502, 'github_upstream', 'GitHub Device Flow returned an incomplete response')
  }
  if (deviceCode.length > 500 || userCode.length > 100 || verificationUri.length > 500) {
    throw new ApiError(502, 'github_upstream', 'GitHub Device Flow response exceeded the expected size')
  }
  const expiresIn = typeof body.expires_in === 'number' && Number.isFinite(body.expires_in)
    ? Math.min(1800, Math.max(60, Math.round(body.expires_in)))
    : 900
  const interval = typeof body.interval === 'number' && Number.isFinite(body.interval)
    ? Math.min(60, Math.max(5, Math.round(body.interval)))
    : 5
  return { deviceCode, userCode, verificationUri, expiresIn, interval }
}

export async function pollGithubDeviceFlow(env: Env, deviceCode: string): Promise<GithubDeviceFlowPoll> {
  const clientId = clientIdOf(env)
  let response: Response
  try {
    response = await fetch(ACCESS_TOKEN_URL, {
      method: 'POST',
      headers: { Accept: 'application/json', 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        client_id: clientId,
        device_code: deviceCode,
        grant_type: 'urn:ietf:params:oauth:grant-type:device_code',
      }).toString(),
      signal: AbortSignal.timeout(DEVICE_REQUEST_TIMEOUT_MS),
    })
  } catch (error) {
    console.warn('[inkstone] GitHub Device Flow poll failed:', error)
    throw new ApiError(502, 'github_upstream', 'GitHub Device Flow could not be polled')
  }
  if (!response.ok) {
    throw new ApiError(502, 'github_upstream', `GitHub Device Flow poll failed (${response.status})`)
  }
  const body = await readJsonRecord(response)
  const token = typeof body.access_token === 'string' ? body.access_token.trim() : ''
  if (token) return { pending: false, token }
  const error = typeof body.error === 'string' ? body.error : ''
  if (error === 'authorization_pending') return { pending: true }
  if (error === 'slow_down') return { pending: true, slowDown: true }
  if (error === 'expired_token') throw new ApiError(410, 'github_device_expired', 'The GitHub device code expired')
  if (error === 'access_denied') throw new ApiError(403, 'github_device_denied', 'The GitHub authorization was denied')
  throw new ApiError(400, 'github_device_error', 'GitHub Device Flow failed')
}