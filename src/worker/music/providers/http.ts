/**
 * Small bounded fetch helper shared by source providers.
 *
 * Every call uses an explicit timeout that covers reading the body, reads a bounded body stream and
 * turns transport/status failures into `MusicProviderError` so routes translate them consistently.
 * Cross-origin redirects never forward credentials.
 */
import { MusicProviderError } from './types'
import { ApiError } from '../../lib/errors'
import { logger } from '../../lib/logger'
import { assertMusicOutboundTarget, stripSubsonicRedirectAuth } from '../outbound-guard'
import { currentProviderBudget, spendScopedProviderBudget, type ProviderBudgetContext } from './budget'

const DEFAULT_TIMEOUT_MS = 8_000
const MAX_RESPONSE_BYTES = 16 * 1024 * 1024
const MAX_REDIRECTS = 4

export interface ProviderFetchOptions {
  method?: 'GET' | 'POST'
  headers?: Record<string, string>
  body?: string
  timeoutMs?: number
  referer?: string
  userAgent?: string
  signal?: AbortSignal
  maxBytes?: number
  /** Exact origins from server config allowed to use HTTP for an explicitly configured endpoint. */
  allowedOrigins?: string
  /** Explicit caller budget identity; overrides the ambient provider context when set. */
  budgetContext?: ProviderBudgetContext
}

export const MOBILE_USER_AGENT = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148'

function requestHeaders(options: ProviderFetchOptions): Record<string, string> {
  return {
    'User-Agent': options.userAgent ?? MOBILE_USER_AGENT,
    ...(options.referer ? { Referer: options.referer } : {}),
    ...(options.body ? { 'Content-Type': 'application/x-www-form-urlencoded' } : {}),
    ...options.headers,
  }
}

function strippedCredentials(headers: Record<string, string>): Record<string, string> {
  const next = { ...headers }
  for (const key of Object.keys(next)) {
    const lower = key.toLowerCase()
    if (lower === 'cookie' || lower === 'authorization') delete next[key]
  }
  return next
}

function durationBucket(ms: number): string {
  if (ms < 100) return 'lt100ms'
  if (ms < 500) return 'lt500ms'
  if (ms < 2_000) return 'lt2s'
  return 'gte2s'
}

function safeHost(url: string): string {
  try {
    return new URL(url).host
  } catch {
    return 'invalid'
  }
}

function logUpstream(options: ProviderFetchOptions, url: string, status: number | null, redirects: number, startedAt: number): void {
  const context = options.budgetContext ?? currentProviderBudget()
  logger.info('music/provider', 'music.provider.upstream', {
    source: context?.source ?? 'unknown',
    host: safeHost(url),
    status: status ?? 0,
    outcome: status !== null && status < 400 ? 'ok' : 'error',
    durationBucket: durationBucket(Date.now() - startedAt),
    redirects,
  })
}

async function fetchWithRedirects(
  url: string,
  options: ProviderFetchOptions,
  signal: AbortSignal,
): Promise<{ response: Response; redirects: number }> {
  let current = url
  let headers = requestHeaders(options)
  let method = options.method ?? 'GET'
  let body = options.body
  for (let redirects = 0; redirects <= MAX_REDIRECTS; redirects += 1) {
    try {
      await assertMusicOutboundTarget(current, { allowedOrigins: options.allowedOrigins })
    } catch (error) {
      throw new MusicProviderError(502, 'upstream_error', error instanceof Error ? error.message : 'Outbound target rejected')
    }
    const response = await fetch(current, {
      method,
      headers,
      body,
      redirect: 'manual',
      signal,
    })
    if (response.status === 301 || response.status === 302 || response.status === 303 || response.status === 307 || response.status === 308) {
      const location = response.headers.get('Location')
      await response.body?.cancel().catch(() => undefined)
      if (!location) {
        throw new MusicProviderError(502, 'upstream_error', 'Provider answered a redirect without a location')
      }
      let next: URL
      try {
        next = new URL(location, current)
      } catch {
        throw new MusicProviderError(502, 'upstream_error', 'Provider answered an invalid redirect')
      }
      if (next.protocol !== 'https:' && next.protocol !== 'http:') {
        throw new MusicProviderError(502, 'upstream_error', 'Provider redirect used an unsupported protocol')
      }
      if (next.origin !== new URL(current).origin) {
        headers = strippedCredentials(headers)
        stripSubsonicRedirectAuth(next)
      }
      if (response.status === 303 || ((response.status === 301 || response.status === 302) && method !== 'GET')) {
        method = 'GET'
        body = undefined
      }
      current = next.toString()
      continue
    }
    return { response, redirects }
  }
  throw new MusicProviderError(502, 'upstream_error', 'Provider redirected too many times')
}

function timeoutSignal(options: ProviderFetchOptions): { signal: AbortSignal; cleanup: () => void } {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), options.timeoutMs ?? DEFAULT_TIMEOUT_MS)
  const external = options.signal
  const forward = () => controller.abort()
  if (external) {
    if (external.aborted) controller.abort()
    else external.addEventListener('abort', forward, { once: true })
  }
  return {
    signal: controller.signal,
    cleanup: () => {
      clearTimeout(timer)
      external?.removeEventListener('abort', forward)
    },
  }
}

function withBodyCleanup(response: Response, cleanup: () => void): Response {
  if (!response.body || response.status === 204 || response.status === 205 || response.status === 304) {
    cleanup()
    return response
  }
  const reader = response.body.getReader()
  let finished = false
  const finish = (): void => {
    if (finished) return
    finished = true
    cleanup()
  }
  const body = new ReadableStream<Uint8Array>({
    async pull(controller) {
      try {
        const { done, value } = await reader.read()
        if (done) {
          finish()
          controller.close()
          return
        }
        if (value) controller.enqueue(value)
      } catch (error) {
        finish()
        controller.error(error)
      }
    },
    async cancel(reason) {
      finish()
      await reader.cancel(reason).catch(() => undefined)
    },
  })
  return new Response(body, {
    status: response.status,
    statusText: response.statusText,
    headers: response.headers,
  })
}

async function spendRequestBudget(options: ProviderFetchOptions): Promise<void> {
  // One logical provider read costs one unit; internal 302 hops are bounded by MAX_REDIRECTS and
  // per-hop SSRF checks rather than charging the user again for a CDN redirect.
  const context = options.budgetContext ?? currentProviderBudget()
  if (context) await spendScopedProviderBudget(context)
}

export async function providerFetch(url: string, options: ProviderFetchOptions = {}): Promise<Response> {
  const { signal, cleanup } = timeoutSignal(options)
  const startedAt = Date.now()
  let redirects = 0
  try {
    await spendRequestBudget(options)
    const result = await fetchWithRedirects(url, options, signal)
    redirects = result.redirects
    logUpstream(options, url, result.response.status, redirects, startedAt)
    return withBodyCleanup(result.response, cleanup)
  } catch (error) {
    cleanup()
    logUpstream(options, url, null, redirects, startedAt)
    if (error instanceof MusicProviderError || error instanceof ApiError) throw error
    throw new MusicProviderError(502, 'network_error', error instanceof Error ? error.message : 'Provider request failed')
  }
}

export async function readBoundedBytes(response: Response, maxBytes: number): Promise<Uint8Array> {
  if (!response.ok) {
    await response.body?.cancel().catch(() => undefined)
    throw new MusicProviderError(502, 'upstream_error', `Provider answered ${response.status}`)
  }
  if (!response.body) return new Uint8Array()
  const reader = response.body.getReader()
  const chunks: Uint8Array[] = []
  let total = 0
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      if (!value) continue
      total += value.byteLength
      if (total > maxBytes) {
        await reader.cancel().catch(() => undefined)
        throw new MusicProviderError(502, 'upstream_error', 'Provider response is too large')
      }
      chunks.push(value)
    }
  } catch (error) {
    if (error instanceof MusicProviderError) throw error
    throw new MusicProviderError(502, 'network_error', error instanceof Error ? error.message : 'Provider response failed')
  }
  const merged = new Uint8Array(total)
  let offset = 0
  for (const chunk of chunks) {
    merged.set(chunk, offset)
    offset += chunk.byteLength
  }
  return merged
}

async function readBoundedText(response: Response, maxBytes: number): Promise<string> {
  return new TextDecoder().decode(await readBoundedBytes(response, maxBytes))
}

async function providerRead(url: string, options: ProviderFetchOptions): Promise<string> {
  const { signal, cleanup } = timeoutSignal(options)
  const startedAt = Date.now()
  let redirects = 0
  try {
    await spendRequestBudget(options)
    const result = await fetchWithRedirects(url, options, signal)
    redirects = result.redirects
    logUpstream(options, url, result.response.status, redirects, startedAt)
    return await readBoundedText(result.response, options.maxBytes ?? MAX_RESPONSE_BYTES)
  } catch (error) {
    logUpstream(options, url, null, redirects, startedAt)
    if (error instanceof MusicProviderError || error instanceof ApiError) throw error
    throw new MusicProviderError(502, 'network_error', error instanceof Error ? error.message : 'Provider request failed')
  } finally {
    cleanup()
  }
}

export async function providerJson<T>(url: string, options: ProviderFetchOptions = {}): Promise<T> {
  const text = await providerRead(url, options)
  try {
    return JSON.parse(text) as T
  } catch {
    throw new MusicProviderError(502, 'upstream_error', 'Provider returned invalid JSON')
  }
}

export async function providerText(url: string, options: ProviderFetchOptions = {}): Promise<string> {
  return await providerRead(url, options)
}