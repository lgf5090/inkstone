/**
 * Cloudflare OAuth 2.0 sign-in with PKCE.
 *
 * The browser leaves for dash.cloudflare.com and returns to one fixed callback. The state is random,
 * D1 stores only its SHA-256, the PKCE verifier is sealed in the credential vault under that hash, and
 * the access/refresh tokens land in the account's credential file and nowhere else.
 *
 * The callback is a top-level navigation, so it runs under the same session as the Cloudflare app. It
 * consumes the state row atomically with `UPDATE … RETURNING` before the code exchange, which makes a
 * replayed callback fail even when two requests race.
 */
import type { Env } from '../env'
import { decryptCloudflareOAuthVerifier, encryptCloudflareOAuthVerifier } from '../lib/crypto'
import { sha256Hex, toBase64Url } from '../lib/encoding'
import { ApiError } from '../lib/errors'
import { newId } from '../lib/id'
import { NO_REDIRECT } from '../lib/no-redirect'
import { cfFetch, type CloudflareAuth } from './cf-api'
import {
  readAccountCredentials,
  writeAccountCredentials,
  type CloudflareCredentials,
} from './credentials'

export const CLOUDFLARE_OAUTH_CALLBACK_PATH = '/api/cloudflare/oauth/callback'

/**
 * The scopes the connect dialog starts with. They follow Cloudflare's OAuth scope ids, which mirror
 * token permission names; a deployment whose client was registered with a narrower set can edit them.
 */
export const CLOUDFLARE_OAUTH_DEFAULT_SCOPES = [
  'account.read',
  'zone.read',
  'workers-platform.read',
  'workers-platform.write',
  'offline_access',
] as const

const AUTHORIZE_URL = 'https://dash.cloudflare.com/oauth2/auth'
const TOKEN_URL = 'https://dash.cloudflare.com/oauth2/token'
const REVOKE_URL = 'https://dash.cloudflare.com/oauth2/revoke'
const OAUTH_TIMEOUT_MS = 15_000
const MAX_TOKEN_RESPONSE_BYTES = 64 * 1024
const STATE_TTL_MS = 10 * 60 * 1000
const REFRESH_SKEW_MS = 60 * 1000
const REFRESH_DEBOUNCE_MS = 5_000
const DEFAULT_TOKEN_LIFETIME_SECONDS = 60 * 60
const MAX_SCOPES = 20
const SAFE_SCOPE = /^[A-Za-z0-9_.:-]{1,64}$/
const SAFE_STATE = /^[A-Za-z0-9_-]{43}$/

interface OAuthStateRow {
  verifier_ciphertext: string
  redirect_to: string
  scopes: string
}

interface TokenResponse {
  access_token?: unknown
  refresh_token?: unknown
  expires_in?: unknown
  scope?: unknown
  token_type?: unknown
}

export interface ExchangeTokens {
  accessToken: string
  refreshToken: string
  expiresAt: number
  scope: string
  tokenType: string
}

export interface StartedOAuth {
  url: string
  scopes: string[]
}

export interface CompletedOAuth {
  accountIds: string[]
  redirectTo: string
}

function isLocalHost(url: URL): boolean {
  return url.hostname === 'localhost' || url.hostname === '127.0.0.1' || url.hostname === '[::1]'
}

function clientSettings(env: Env): { clientId: string; clientSecret: string } {
  const clientId = env.CF_OAUTH_CLIENT_ID?.trim() ?? ''
  if (!clientId) {
    throw new ApiError(503, 'server_misconfigured', 'Cloudflare OAuth is not configured on this deployment')
  }
  return { clientId, clientSecret: env.CF_OAUTH_CLIENT_SECRET?.trim() ?? '' }
}

export function isCloudflareOAuthConfigured(env: Env): boolean {
  return Boolean(env.CF_OAUTH_CLIENT_ID?.trim())
}

function callbackUrl(env: Env, origin: string): string {
  const configured = env.CF_OAUTH_REDIRECT_BASE?.trim()
  if (configured) {
    let base: URL
    try {
      base = new URL(configured)
    } catch {
      throw new ApiError(503, 'server_misconfigured', 'CF_OAUTH_REDIRECT_BASE is not a valid URL')
    }
    if (base.username || base.password
      || !(base.protocol === 'https:' || (base.protocol === 'http:' && isLocalHost(base)))) {
      throw new ApiError(503, 'server_misconfigured', 'CF_OAUTH_REDIRECT_BASE must be https (http is allowed only on localhost)')
    }
    return `${base.origin}${CLOUDFLARE_OAUTH_CALLBACK_PATH}`
  }
  let requestOrigin: URL
  try {
    requestOrigin = new URL(origin)
  } catch {
    throw ApiError.badRequest('The request origin could not be read')
  }
  if (!(requestOrigin.protocol === 'https:'
    || (requestOrigin.protocol === 'http:' && isLocalHost(requestOrigin)))) {
    throw ApiError.badRequest('The request origin could not be read')
  }
  return `${requestOrigin.origin}${CLOUDFLARE_OAUTH_CALLBACK_PATH}`
}

/** Keeps the post-consent return address inside the Cloudflare app and rejects control characters. */
export function internalRedirect(value: unknown): string {
  if (value === undefined) return '/cloudflare/accounts'
  if (
    typeof value !== 'string'
    || !value.startsWith('/')
    || value.startsWith('//')
    || value.includes('\\')
    || /[\u0000-\u001f\u007f]/.test(value)
    || !(value === '/cloudflare' || value.startsWith('/cloudflare/') || value.startsWith('/cloudflare?'))
  ) {
    throw ApiError.badRequest('The return address must be an internal path')
  }
  return value.slice(0, 512)
}

/** Accepts an array or a whitespace/comma separated string, dedupes, and always keeps refresh access. */
export function parseScopes(value: unknown): string[] {
  const raw = Array.isArray(value)
    ? value
    : typeof value === 'string'
      ? value.split(/[\s,]+/)
      : []
  const scopes: string[] = []
  for (const item of raw) {
    if (typeof item !== 'string') throw ApiError.badRequest('Each OAuth scope must be text')
    const scope = item.trim()
    if (!scope) continue
    if (!SAFE_SCOPE.test(scope)) throw ApiError.badRequest(`Invalid OAuth scope: ${scope.slice(0, 32)}`)
    if (!scopes.includes(scope)) scopes.push(scope)
  }
  if (scopes.length === 0) scopes.push(...CLOUDFLARE_OAUTH_DEFAULT_SCOPES)
  if (scopes.length > MAX_SCOPES) throw ApiError.badRequest(`At most ${MAX_SCOPES} OAuth scopes are allowed`)
  if (!scopes.includes('offline_access')) scopes.push('offline_access')
  return scopes
}

async function pkceChallenge(verifier: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier))
  return toBase64Url(new Uint8Array(digest))
}

async function readTokenResponse(response: Response): Promise<TokenResponse> {
  if (response.status >= 300 && response.status < 400) {
    throw new ApiError(502, 'cloudflare_oauth_upstream', 'Cloudflare redirected the token request')
  }
  const text = await response.text()
  if (text.length > MAX_TOKEN_RESPONSE_BYTES) {
    throw new ApiError(502, 'cloudflare_oauth_upstream', 'Cloudflare answered the token request with too much data')
  }
  if (!response.ok) {
    throw new ApiError(
      502,
      'cloudflare_oauth_upstream',
      `Cloudflare refused the OAuth token request (HTTP ${response.status})`,
      { upstream_status: response.status },
    )
  }
  try {
    return JSON.parse(text) as TokenResponse
  } catch {
    throw new ApiError(502, 'cloudflare_oauth_upstream', 'Cloudflare answered the token request with something that is not JSON')
  }
}

function tokensFromResponse(body: TokenResponse): ExchangeTokens {
  const accessToken = typeof body.access_token === 'string' ? body.access_token : ''
  if (!accessToken || accessToken.length > 8192) {
    throw new ApiError(502, 'cloudflare_oauth_upstream', 'Cloudflare did not answer with an access token')
  }
  const refreshToken = typeof body.refresh_token === 'string' ? body.refresh_token : ''
  if (refreshToken.length > 8192) {
    throw new ApiError(502, 'cloudflare_oauth_upstream', 'Cloudflare answered with an invalid refresh token')
  }
  const lifetime = typeof body.expires_in === 'number' && Number.isFinite(body.expires_in)
    ? Math.min(Math.max(body.expires_in, 60), 30 * 24 * 60 * 60)
    : DEFAULT_TOKEN_LIFETIME_SECONDS
  return {
    accessToken,
    refreshToken,
    expiresAt: Date.now() + lifetime * 1000,
    scope: typeof body.scope === 'string' ? body.scope.slice(0, 4096) : '',
    tokenType: typeof body.token_type === 'string' ? body.token_type.slice(0, 32) : 'Bearer',
  }
}

async function tokenRequest(form: URLSearchParams): Promise<ExchangeTokens> {
  let response: Response
  try {
    response = await fetch(TOKEN_URL, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: form,
      redirect: NO_REDIRECT,
      signal: AbortSignal.timeout(OAUTH_TIMEOUT_MS),
    })
  } catch {
    throw new ApiError(502, 'cloudflare_oauth_upstream', 'Cloudflare could not be reached for the OAuth token exchange')
  }
  return tokensFromResponse(await readTokenResponse(response))
}

async function exchangeCode(
  env: Env,
  code: string,
  verifier: string,
  redirectUri: string,
): Promise<ExchangeTokens> {
  const settings = clientSettings(env)
  const form = new URLSearchParams({
    grant_type: 'authorization_code',
    client_id: settings.clientId,
    code,
    redirect_uri: redirectUri,
    code_verifier: verifier,
  })
  if (settings.clientSecret) form.set('client_secret', settings.clientSecret)
  return tokenRequest(form)
}

async function refreshTokens(env: Env, refreshToken: string): Promise<ExchangeTokens> {
  const settings = clientSettings(env)
  const form = new URLSearchParams({
    grant_type: 'refresh_token',
    client_id: settings.clientId,
    refresh_token: refreshToken,
  })
  if (settings.clientSecret) form.set('client_secret', settings.clientSecret)
  return tokenRequest(form)
}

function credentialsFromTokens(tokens: ExchangeTokens, previousRefresh = ''): CloudflareCredentials {
  return {
    api_token: tokens.accessToken,
    oauth_refresh_token: tokens.refreshToken || previousRefresh,
    oauth_expires_at: String(tokens.expiresAt),
    oauth_scope: tokens.scope,
    oauth_token_type: tokens.tokenType,
  }
}

/** Start a sign-in: mint state + PKCE, store the sealed verifier, and answer the consent URL. */
export async function startCloudflareOAuth(
  env: Env,
  userId: string,
  input: { scopes?: unknown; redirectTo?: unknown; origin: string },
): Promise<StartedOAuth> {
  const settings = clientSettings(env)
  const scopes = parseScopes(input.scopes)
  const redirectTo = internalRedirect(input.redirectTo)
  const redirectUri = callbackUrl(env, input.origin)
  const state = toBase64Url(crypto.getRandomValues(new Uint8Array(32)))
  const verifier = toBase64Url(crypto.getRandomValues(new Uint8Array(32)))
  const stateHash = await sha256Hex(state)
  const ciphertext = await encryptCloudflareOAuthVerifier(env, stateHash, verifier)
  const now = Date.now()
  await env.DB.batch([
    env.DB.prepare(
      `DELETE FROM cloudflare_oauth_state
        WHERE user_id = ?1 AND (expires_at <= ?2 OR used_at IS NOT NULL)`,
    ).bind(userId, now),
    env.DB.prepare(
      `INSERT INTO cloudflare_oauth_state
        (user_id, state_hash, verifier_ciphertext, redirect_to, scopes, expires_at, used_at, created_at)
       VALUES (?1, ?2, ?3, ?4, ?5, ?6, NULL, ?7)`,
    ).bind(userId, stateHash, ciphertext, redirectTo, scopes.join(' '), now + STATE_TTL_MS, now),
  ])
  const url = new URL(AUTHORIZE_URL)
  url.searchParams.set('client_id', settings.clientId)
  url.searchParams.set('redirect_uri', redirectUri)
  url.searchParams.set('response_type', 'code')
  url.searchParams.set('scope', scopes.join(' '))
  url.searchParams.set('state', state)
  url.searchParams.set('code_challenge', await pkceChallenge(verifier))
  url.searchParams.set('code_challenge_method', 'S256')
  return { url: url.toString(), scopes }
}

interface DiscoveredAccount {
  id: string
  name: string
}

async function discoverOAuthAccounts(accessToken: string): Promise<DiscoveredAccount[]> {
  const auth: CloudflareAuth = { auth_type: 'token', api_token: accessToken }
  const body = await cfFetch<{ result?: Array<{ id?: unknown; name?: unknown }> }>(
    auth,
    '/accounts?per_page=50',
  )
  return (body.result ?? [])
    .map((row) => ({
      id: typeof row.id === 'string' ? row.id : '',
      name: typeof row.name === 'string' ? row.name : '',
    }))
    .filter((row) => row.id.length > 0)
}

/**
 * Finish a sign-in: consume the state, exchange the code, and upsert one OAuth account row per
 * Cloudflare account the grant can reach.
 */
export async function completeCloudflareOAuth(
  env: Env,
  userId: string,
  input: { code: unknown; state: unknown; origin: string },
): Promise<CompletedOAuth> {
  const code = typeof input.code === 'string' ? input.code : ''
  const state = typeof input.state === 'string' ? input.state : ''
  if (!SAFE_STATE.test(state)) throw ApiError.badRequest('The sign-in response is not valid')
  if (!code || code.length > 4096 || /[\u0000-\u001f\u007f]/.test(code)) {
    throw ApiError.badRequest('The sign-in response is not valid')
  }
  const stateHash = await sha256Hex(state)
  const now = Date.now()
  const row = await env.DB.prepare(
    `UPDATE cloudflare_oauth_state
        SET used_at = ?1
      WHERE user_id = ?2 AND state_hash = ?3 AND used_at IS NULL AND expires_at > ?1
      RETURNING verifier_ciphertext, redirect_to, scopes`,
  ).bind(now, userId, stateHash).first<OAuthStateRow>()
  if (!row) throw ApiError.badRequest('This sign-in link is invalid or has expired')
  const verifier = await decryptCloudflareOAuthVerifier(env, stateHash, row.verifier_ciphertext)
  if (!verifier) throw new ApiError(500, 'internal', 'The stored sign-in verifier could not be read')

  const tokens = await exchangeCode(env, code, verifier, callbackUrl(env, input.origin))
  const accounts = await discoverOAuthAccounts(tokens.accessToken).catch((error: unknown) => {
    if (error instanceof ApiError && error.code === 'cloudflare_scope_insufficient') {
      throw new ApiError(
        502,
        'cloudflare_oauth_no_accounts',
        'The OAuth grant cannot list Cloudflare accounts. Add the account.read scope to the client and reconnect.',
      )
    }
    throw error
  })
  if (accounts.length === 0) {
    throw new ApiError(
      502,
      'cloudflare_oauth_no_accounts',
      'The OAuth grant returned no Cloudflare accounts. Add the account.read scope to the client and reconnect.',
    )
  }

  const accountIds: string[] = []
  for (const account of accounts) {
    const existing = await env.DB.prepare(
      `SELECT id FROM cloudflare_account
        WHERE user_id = ? AND cf_account_id = ? AND auth_type = 'oauth'`,
    ).bind(userId, account.id).first<{ id: string }>()
    const id = existing?.id ?? newId()
    const name = account.name || `Cloudflare ${account.id.slice(0, 8)}`
    if (existing) {
      await env.DB.prepare(
        `UPDATE cloudflare_account
            SET name = ?, is_active = 1, has_credentials = 1, updated_at = ?
          WHERE user_id = ? AND id = ?`,
      ).bind(name, now, userId, id).run()
    } else {
      await env.DB.prepare(
        `INSERT INTO cloudflare_account
          (id, user_id, name, auth_type, email, cf_account_id, is_active, enabled_features,
           available_features, has_credentials, created_at, updated_at)
         VALUES (?, ?, ?, 'oauth', NULL, ?, 1, ?, '', 1, ?, ?)`,
      ).bind(id, userId, name, account.id, 'ai,workers,browser_render,dns,storage', now, now).run()
    }
    await writeAccountCredentials(env, id, credentialsFromTokens(tokens))
    accountIds.push(id)
  }
  return { accountIds, redirectTo: internalRedirect(row.redirect_to) }
}

/**
 * Refreshes in flight per account, so concurrent callers on one isolate share a single upstream token
 * request instead of racing with the same (single-use) refresh token. Cross-isolate races are settled
 * by the compare-and-swap in `refreshCloudflareOAuth`.
 */
const refreshingOAuth = new Map<string, Promise<CloudflareCredentials>>()
const lastOAuthRefreshAt = new Map<string, number>()

function sharedOAuthRefresh(
  accountId: string,
  start: () => Promise<CloudflareCredentials>,
): Promise<CloudflareCredentials> {
  const inflight = refreshingOAuth.get(accountId)
  if (inflight) return inflight
  const task = start()
    .then((credentials) => {
      lastOAuthRefreshAt.set(accountId, Date.now())
      return credentials
    })
    .finally(() => {
      if (refreshingOAuth.get(accountId) === task) refreshingOAuth.delete(accountId)
    })
  refreshingOAuth.set(accountId, task)
  return task
}

/**
 * Return credentials whose access token is still valid, refreshing shortly before it expires.
 * A refresh failure is raised, not swallowed: callers show "reconnect the account".
 */
export async function ensureFreshOAuthCredentials(
  env: Env,
  accountId: string,
  credentials: CloudflareCredentials,
): Promise<CloudflareCredentials> {
  const refreshToken = credentials.oauth_refresh_token ?? ''
  if (!refreshToken) return credentials
  const expiresAt = Number(credentials.oauth_expires_at ?? '')
  if (Number.isFinite(expiresAt) && expiresAt > Date.now() + REFRESH_SKEW_MS) return credentials
  return sharedOAuthRefresh(accountId, () => refreshCloudflareOAuth(env, accountId, credentials, true))
}

/**
 * Explicit refresh for the "refresh token" button. Shares the in-flight refresh when there is one and
 * answers with the stored bundle when the same account was refreshed moments ago, so double clicks do
 * not submit the same refresh token twice.
 */
export async function refreshOAuthAccount(env: Env, accountId: string): Promise<CloudflareCredentials> {
  const inflight = refreshingOAuth.get(accountId)
  if (inflight) return inflight
  const last = lastOAuthRefreshAt.get(accountId) ?? 0
  if (last > 0 && Date.now() - last < REFRESH_DEBOUNCE_MS) {
    const stored = await readAccountCredentials(env, accountId)
    if (stored) return stored
  }
  return sharedOAuthRefresh(accountId, async () => {
    const stored = (await readAccountCredentials(env, accountId)) ?? {}
    return refreshCloudflareOAuth(env, accountId, stored, true)
  })
}

/** Force-refresh an OAuth account and write the rotated token bundle back to its credential file. */
export async function refreshCloudflareOAuth(
  env: Env,
  accountId: string,
  credentials: CloudflareCredentials,
  alreadyChecked = false,
): Promise<CloudflareCredentials> {
  const refreshToken = credentials.oauth_refresh_token ?? ''
  if (!refreshToken) {
    throw new ApiError(400, 'cloudflare_oauth_no_refresh_token', 'This OAuth account has no refresh token; reconnect it')
  }
  if (!alreadyChecked) credentials = await readAccountCredentials(env, accountId) ?? credentials
  const tokens = await refreshTokens(env, refreshToken)
  const next = credentialsFromTokens(tokens, refreshToken)
  // Compare-and-swap: a concurrent refresh on another isolate may have rotated the refresh token while
  // ours was in flight. Overwriting would discard the newer bundle, so keep what is stored instead.
  const stored = await readAccountCredentials(env, accountId)
  if (!stored) return { ...credentials, ...next }
  const storedRefresh = stored.oauth_refresh_token ?? ''
  if (storedRefresh && storedRefresh !== refreshToken) return stored
  await writeAccountCredentials(env, accountId, next)
  return { ...credentials, ...next }
}

/** Revoke the grant at Cloudflare. A 400 means it was already invalid, which is the wanted outcome. */
export async function revokeCloudflareOAuth(env: Env, credentials: CloudflareCredentials): Promise<void> {
  const token = credentials.oauth_refresh_token || credentials.api_token || ''
  if (!token) return
  const settings = clientSettings(env)
  const form = new URLSearchParams({ token, client_id: settings.clientId })
  if (settings.clientSecret) form.set('client_secret', settings.clientSecret)
  let response: Response
  try {
    response = await fetch(REVOKE_URL, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: form,
      redirect: NO_REDIRECT,
      signal: AbortSignal.timeout(OAUTH_TIMEOUT_MS),
    })
  } catch {
    throw new ApiError(502, 'cloudflare_oauth_upstream', 'Cloudflare could not be reached to revoke the OAuth grant')
  }
  if (!response.ok && response.status !== 400) {
    throw new ApiError(
      502,
      'cloudflare_oauth_upstream',
      `Cloudflare refused the OAuth revocation (HTTP ${response.status})`,
      { upstream_status: response.status },
    )
  }
}

export interface OAuthAccountStatus {
  configured: boolean
  hasRefreshToken: boolean
  expiresAt: number | null
  scope: string
  tokenType: string
}

export async function markOAuthAccountRevoked(db: Env['DB'], userId: string, accountId: string): Promise<void> {
  await db.prepare(
    'UPDATE cloudflare_account SET has_credentials = 0, is_active = 0, updated_at = ? WHERE user_id = ? AND id = ?',
  ).bind(Date.now(), userId, accountId).run()
}

export function readOAuthStatus(env: Env, credentials: CloudflareCredentials): OAuthAccountStatus {
  const expiresAt = Number(credentials.oauth_expires_at ?? '')
  return {
    configured: isCloudflareOAuthConfigured(env),
    hasRefreshToken: Boolean(credentials.oauth_refresh_token),
    expiresAt: Number.isFinite(expiresAt) && expiresAt > 0 ? expiresAt : null,
    scope: credentials.oauth_scope ?? '',
    tokenType: credentials.oauth_token_type ?? '',
  }
}
