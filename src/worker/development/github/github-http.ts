import {
  GITHUB_DETAIL_TIMEOUT_MS,
  GITHUB_TIMEOUT_MS,
  MAX_GITHUB_TEXT_BYTES,
} from '@shared/development/github/limits'
import { ApiError } from '../../lib/errors'
import { readStreamTextWithinLimit } from '../../lib/request'
import { readHttpUrl } from '@shared/development/github/url'

export const GITHUB_API = 'https://api.github.com'
export const GITHUB_USER_AGENT = 'inkstone-GitHub/1.0'
export const GITHUB_API_VERSION = '2026-03-10'

const CONDITIONAL_CACHE_TTL_MS = 5 * 60_000
const CONDITIONAL_CACHE_MAX_ENTRIES = 64
const CONDITIONAL_CACHE_MAX_BYTES = 8 * 1024 * 1024
const GET_RETRY_ATTEMPTS = 3
const RETRY_BASE_MS = 250
const RETRY_MAX_WAIT_MS = 5_000
const ERROR_BODY_MAX_BYTES = 64 * 1024

function githubOperation(path: string): string {
  if (path.startsWith('/search/')) return 'search'
  if (path.startsWith('/gist/') || path.startsWith('/gists')) return 'gists'
  if (path.startsWith('/repos/')) return 'repos'
  if (path === '/user' || path.startsWith('/user/')) return 'user'
  return 'other'
}

export interface GithubRateLimit {
  limit: number | null
  remaining: number | null
  reset: number | null
  resource: string | null
}

export interface GithubAcceptedPermission {
  permission: string
  level: string
}

export interface GithubRequestOptions {
  token?: string | null
  method?: string
  body?: unknown
  timeoutMs?: number
  maxBytes?: number
  accept?: string
  etag?: string | null
}

export interface GithubResponse<T> {
  data: T
  status: number
  rateLimit: GithubRateLimit | null
  link: string | null
  scopes: string[] | null
  etag: string | null
  acceptedPermissions: GithubAcceptedPermission[] | null
}

interface ConditionalCacheEntry {
  text: string
  etag: string
  link: string | null
  expiresAt: number
  bytes: number
}

const conditionalCache = new Map<string, ConditionalCacheEntry>()
let conditionalCacheBytes = 0

export interface GithubUser {
  login: string
  avatarUrl: string
  scopes: string[] | null
}

function readHeaderNumber(headers: Headers, name: string): number | null {
  const raw = headers.get(name)
  if (raw === null || raw.trim() === '') return null
  const value = Number(raw)
  return Number.isFinite(value) && value >= 0 ? value : null
}

function readRateLimit(headers: Headers): GithubRateLimit | null {
  const limit = readHeaderNumber(headers, 'x-ratelimit-limit')
  const remaining = readHeaderNumber(headers, 'x-ratelimit-remaining')
  const reset = readHeaderNumber(headers, 'x-ratelimit-reset')
  const resource = headers.get('x-ratelimit-resource')
  if (limit === null && remaining === null && reset === null) return null
  return { limit, remaining, reset, resource: resource || null }
}

function readScopes(headers: Headers): string[] | null {
  const raw = headers.get('x-oauth-scopes')
  if (raw === null) return null
  return raw.split(',').map((scope) => scope.trim()).filter(Boolean)
}

function readAcceptedPermissions(headers: Headers): GithubAcceptedPermission[] | null {
  const raw = headers.get('x-accepted-github-permissions')
  if (raw === null || raw.trim() === '') return null
  const permissions: GithubAcceptedPermission[] = []
  for (const alternative of raw.split(';')) {
    for (const requirement of alternative.split(',')) {
      const [permission, level] = requirement.trim().split('=', 2)
      if (!permission || !level) continue
      permissions.push({ permission: permission.slice(0, 100), level: level.slice(0, 40) })
    }
  }
  return permissions.length > 0 ? permissions.slice(0, 20) : null
}

function readRetryAfter(headers: Headers): number | null {
  const raw = headers.get('retry-after')
  if (raw === null || raw.trim() === '') return null
  const seconds = Number(raw)
  if (Number.isFinite(seconds) && seconds >= 0) return Math.trunc(seconds)
  const at = Date.parse(raw)
  if (!Number.isFinite(at)) return null
  return Math.max(0, Math.ceil((at - Date.now()) / 1000))
}

function rateLimitDetails(rateLimit: GithubRateLimit | null, retryAfter?: number | null): Record<string, unknown> | undefined {
  const details: Record<string, unknown> = {}
  if (rateLimit?.remaining !== null && rateLimit?.remaining !== undefined) details.remaining = rateLimit.remaining
  if (rateLimit?.reset !== null && rateLimit?.reset !== undefined) {
    details.resetAt = new Date(rateLimit.reset * 1000).toISOString()
  }
  if (rateLimit?.resource) details.resource = rateLimit.resource
  if (retryAfter !== null && retryAfter !== undefined) details.retryAfterSeconds = retryAfter
  return Object.keys(details).length > 0 ? details : undefined
}

async function conditionalCacheKey(path: string, options: GithubRequestOptions): Promise<string> {
  const token = options.token ?? ''
  const digest = token ? await crypto.subtle.digest('SHA-256', new TextEncoder().encode(token)) : null
  const identity = digest ? Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('') : 'anonymous'
  return JSON.stringify([path, options.accept ?? 'application/vnd.github+json', options.maxBytes ?? MAX_GITHUB_TEXT_BYTES, identity])
}

function dropConditionalEntry(key: string): void {
  const entry = conditionalCache.get(key)
  if (!entry) return
  conditionalCache.delete(key)
  conditionalCacheBytes = Math.max(0, conditionalCacheBytes - entry.bytes)
}

function readConditionalCache(key: string): ConditionalCacheEntry | null {
  const entry = conditionalCache.get(key)
  if (!entry) return null
  if (entry.expiresAt <= Date.now()) {
    dropConditionalEntry(key)
    return null
  }
  conditionalCache.delete(key)
  conditionalCache.set(key, entry)
  return entry
}

function writeConditionalCache(key: string, text: string, etag: string, link: string | null): void {
  const bytes = 256 + text.length * 2
  while (conditionalCache.size >= CONDITIONAL_CACHE_MAX_ENTRIES || conditionalCacheBytes + bytes > CONDITIONAL_CACHE_MAX_BYTES) {
    const oldest = conditionalCache.keys().next().value
    if (oldest === undefined) break
    dropConditionalEntry(oldest)
  }
  if (conditionalCacheBytes + bytes > CONDITIONAL_CACHE_MAX_BYTES) return
  dropConditionalEntry(key)
  conditionalCache.set(key, { text, etag, link, bytes, expiresAt: Date.now() + CONDITIONAL_CACHE_TTL_MS })
  conditionalCacheBytes += bytes
}

async function discardBody(response: Response): Promise<void> {
  if (!response.body) return
  try {
    await response.body.cancel()
  } catch (error) {
    console.warn('[inkstone] Discarding a development github error response failed:', error)
  }
}

async function readUpstreamErrorMessage(response: Response): Promise<string | null> {
  try {
    const text = await readStreamTextWithinLimit(response.body, ERROR_BODY_MAX_BYTES)
    if (!text) return null
    const body = JSON.parse(text) as { message?: unknown }
    return typeof body.message === 'string' ? body.message.slice(0, 500) : null
  } catch (error) {
    console.warn('[inkstone] Reading a development github validation error failed:', error)
    return null
  }
}

async function responseError(
  response: Response,
  rateLimit: GithubRateLimit | null,
): Promise<ApiError> {
  const status = response.status
  const acceptedPermissions = readAcceptedPermissions(response.headers)
  const retryAfter = readRetryAfter(response.headers)
  const rateDetails = rateLimitDetails(rateLimit, retryAfter)
  const details = acceptedPermissions ? { ...rateDetails, acceptedPermissions } : rateDetails
  if (status === 422) {
    const reason = await readUpstreamErrorMessage(response)
    return new ApiError(
      400,
      'github_invalid_query',
      reason
        ? `GitHub rejected the request: ${reason}`
        : 'GitHub rejected the request. Check the search query and keep page × per_page within 1000 results',
    )
  }
  await discardBody(response)
  if (status === 401) {
    return new ApiError(400, 'github_token_invalid', 'The GitHub token is invalid or expired')
  }
  if (status === 403 || status === 429) {
    const remaining = rateLimit?.remaining ?? null
    const exhausted = status === 429 || remaining === 0 || retryAfter !== null
    if (exhausted) {
      return new ApiError(
        429,
        'github_rate_limited',
        retryAfter !== null && remaining !== 0
          ? 'GitHub asked this request to back off before retrying'
          : 'The GitHub API rate limit has been reached',
        rateLimitDetails(rateLimit, retryAfter),
      )
    }
    return new ApiError(
      403,
      'github_forbidden',
      'GitHub refused this request. The token may be missing a required scope, or the resource is protected by SSO or an IP allowlist',
      details,
    )
  }
  if (status === 404) {
    if (acceptedPermissions) {
      return new ApiError(
        403,
        'github_forbidden',
        'GitHub could not expose this resource to the current token. It may be missing a required permission',
        details,
      )
    }
    return new ApiError(404, 'github_not_found', 'GitHub could not find the requested resource')
  }
  return new ApiError(502, 'github_upstream', `GitHub responded with status ${status}`)
}

function retryWait(headers: Headers, rateLimit: GithubRateLimit | null, attempt: number): number | null {
  const retryAfter = readRetryAfter(headers)
  if (retryAfter !== null) {
    const wait = retryAfter * 1000
    return wait <= RETRY_MAX_WAIT_MS ? wait : null
  }
  if (rateLimit?.remaining === 0 && rateLimit.reset !== null) {
    const wait = rateLimit.reset * 1000 - Date.now()
    return wait <= RETRY_MAX_WAIT_MS ? Math.max(0, wait) : null
  }
  return RETRY_BASE_MS * 2 ** attempt + Math.floor(Math.random() * RETRY_BASE_MS)
}

async function sendRequest(
  path: string,
  options: GithubRequestOptions,
): Promise<{ response: Response; rateLimit: GithubRateLimit | null }> {
  if (!path.startsWith('/') || path.includes('://')) {
    throw new Error('A GitHub request path must be absolute and relative to api.github.com')
  }
  const method = (options.method ?? 'GET').toUpperCase()
  const attempts = method === 'GET' ? GET_RETRY_ATTEMPTS : 1
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    const headers: Record<string, string> = {
      Accept: options.accept ?? 'application/vnd.github+json',
      'User-Agent': GITHUB_USER_AGENT,
      'X-GitHub-Api-Version': GITHUB_API_VERSION,
    }
    if (options.token) headers.Authorization = `Bearer ${options.token}`
    if (options.body !== undefined) headers['Content-Type'] = 'application/json'
    if (method === 'GET' && options.etag) headers['If-None-Match'] = options.etag
    let response: Response
    try {
      response = await fetch(`${GITHUB_API}${path}`, {
        method,
        headers,
        body: options.body === undefined ? undefined : JSON.stringify(options.body),
        redirect: 'manual',
        signal: AbortSignal.timeout(options.timeoutMs ?? GITHUB_TIMEOUT_MS),
      })
    } catch (error) {
      if (attempt + 1 >= attempts) {
        const name = error instanceof Error ? error.name : ''
        if (name === 'TimeoutError' || name === 'AbortError') {
          throw new ApiError(502, 'github_upstream', 'GitHub did not answer in time')
        }
        throw new ApiError(502, 'github_upstream', 'GitHub could not be reached')
      }
      console.warn('[inkstone] GitHub request retry', {
        operation: githubOperation(path),
        attempt: attempt + 1,
        reason: error instanceof Error ? error.name : 'network_error',
      })
      await new Promise((resolve) => setTimeout(resolve, retryWait(new Headers(), null, attempt) ?? 0))
      continue
    }
    const rateLimit = readRateLimit(response.headers)
    if (response.status === 304) return { response, rateLimit }
    if (response.status >= 300 && response.status < 400) {
      await discardBody(response)
      throw new ApiError(502, 'github_upstream', 'GitHub redirected the request, and redirects are not followed')
    }
    if (!response.ok) {
      const error = await responseError(response, rateLimit)
      const retryAfter = readRetryAfter(response.headers)
      const rateLimited = response.status === 429 || (response.status === 403 && (rateLimit?.remaining === 0 || retryAfter !== null))
      const retryable = response.status === 408 || response.status >= 500 || rateLimited
      const wait = retryable ? retryWait(response.headers, rateLimit, attempt) : null
      if (attempt + 1 < attempts && wait !== null) {
        console.warn('[inkstone] GitHub request retry', {
          operation: githubOperation(path),
          attempt: attempt + 1,
          status: response.status,
          retryAfterMs: wait,
        })
        await new Promise((resolve) => setTimeout(resolve, wait))
        continue
      }
      if (rateLimited) {
        console.warn('[inkstone] GitHub rate limit reached', {
          operation: githubOperation(path),
          status: response.status,
          remaining: rateLimit?.remaining ?? null,
          resetAt: rateLimit?.reset ? new Date(rateLimit.reset * 1000).toISOString() : null,
        })
      }
      throw error
    }
    return { response, rateLimit }
  }
  throw new ApiError(502, 'github_upstream', 'GitHub request failed')
}

async function readResponseText(response: Response, maxBytes: number): Promise<string> {
  const declared = readHeaderNumber(response.headers, 'content-length')
  if (declared !== null && declared > maxBytes) {
    await discardBody(response)
    throw new ApiError(502, 'github_upstream', 'GitHub answered with too much data')
  }
  let text: string | null
  try {
    text = await readStreamTextWithinLimit(response.body, maxBytes)
  } catch (error) {
    throw new ApiError(502, 'github_upstream', 'The GitHub response could not be read')
  }
  if (text === null) {
    throw new ApiError(502, 'github_upstream', 'GitHub answered with too much data')
  }
  return text
}

interface GithubTextResponse {
  text: string | null
  status: number
  rateLimit: GithubRateLimit | null
  link: string | null
  scopes: string[] | null
  etag: string | null
  acceptedPermissions: GithubAcceptedPermission[] | null
}

async function requestGithubText(path: string, options: GithubRequestOptions): Promise<GithubTextResponse> {
  const method = (options.method ?? 'GET').toUpperCase()
  const cacheKey = method === 'GET' ? await conditionalCacheKey(path, options) : null
  const cached = cacheKey ? readConditionalCache(cacheKey) : null
  const { response, rateLimit } = await sendRequest(path, { ...options, etag: cached?.etag ?? options.etag })
  const scopes = readScopes(response.headers)
  const etag = response.headers.get('etag')
  const acceptedPermissions = readAcceptedPermissions(response.headers)
  if (response.status === 304) {
    if (!cached) throw new ApiError(502, 'github_upstream', 'GitHub returned Not Modified without a cached response')
    return {
      text: cached.text,
      status: response.status,
      rateLimit,
      link: cached.link,
      scopes,
      etag: cached.etag,
      acceptedPermissions,
    }
  }
  if (response.status === 204) {
    return { text: null, status: response.status, rateLimit, link: null, scopes, etag, acceptedPermissions }
  }
  const text = await readResponseText(response, options.maxBytes ?? MAX_GITHUB_TEXT_BYTES)
  const link = response.headers.get('link')
  if (cacheKey && etag) writeConditionalCache(cacheKey, text, etag, link)
  return { text, status: response.status, rateLimit, link, scopes, etag, acceptedPermissions }
}

export async function githubJson<T>(
  path: string,
  options: GithubRequestOptions = {},
): Promise<GithubResponse<T>> {
  const response = await requestGithubText(path, options)
  let data: unknown = null
  if (response.text) {
    try {
      data = JSON.parse(response.text) as unknown
    } catch {
      throw new ApiError(502, 'github_upstream', 'GitHub answered with invalid JSON')
    }
  }
  return {
    data: data as T,
    status: response.status,
    rateLimit: response.rateLimit,
    link: response.link,
    scopes: response.scopes,
    etag: response.etag,
    acceptedPermissions: response.acceptedPermissions,
  }
}

export async function githubText(
  path: string,
  options: GithubRequestOptions = {},
): Promise<GithubResponse<string>> {
  const response = await requestGithubText(path, options)
  return {
    data: response.text ?? '',
    status: response.status,
    rateLimit: response.rateLimit,
    link: response.link,
    scopes: response.scopes,
    etag: response.etag,
    acceptedPermissions: response.acceptedPermissions,
  }
}

export async function fetchGithubUser(token: string): Promise<GithubUser> {
  const { data, scopes } = await githubJson<Record<string, unknown>>('/user', {
    token,
    timeoutMs: GITHUB_DETAIL_TIMEOUT_MS,
  })
  const record = data && typeof data === 'object' ? data : {}
  const login = typeof record.login === 'string' ? record.login.trim() : ''
  if (!login) {
    throw new ApiError(400, 'github_token_invalid', 'GitHub did not return a username for this token')
  }
  return {
    login,
    avatarUrl: readHttpUrl(record.avatar_url, 2048),
    scopes,
  }
}
