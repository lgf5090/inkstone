/**
 * Small bounded fetch helper shared by source providers.
 *
 * Every call uses an explicit timeout, reads a bounded body and turns transport/status failures into
 * `MusicProviderError` so the route layer can translate them consistently.
 */
import { MusicProviderError } from './types'

const DEFAULT_TIMEOUT_MS = 8_000
const MAX_RESPONSE_BYTES = 16 * 1024 * 1024

export interface ProviderFetchOptions {
  method?: 'GET' | 'POST'
  headers?: Record<string, string>
  body?: string
  timeoutMs?: number
  referer?: string
  userAgent?: string
}

export const MOBILE_USER_AGENT = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148'

export async function providerFetch(url: string, options: ProviderFetchOptions = {}): Promise<Response> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), options.timeoutMs ?? DEFAULT_TIMEOUT_MS)
  try {
    const response = await fetch(url, {
      method: options.method ?? 'GET',
      headers: {
        'User-Agent': options.userAgent ?? MOBILE_USER_AGENT,
        ...(options.referer ? { Referer: options.referer } : {}),
        ...(options.body ? { 'Content-Type': 'application/x-www-form-urlencoded' } : {}),
        ...options.headers,
      },
      body: options.body,
      redirect: 'follow',
      signal: controller.signal,
    })
    return response
  } catch (error) {
    throw new MusicProviderError(502, 'network_error', error instanceof Error ? error.message : 'Provider request failed')
  } finally {
    clearTimeout(timer)
  }
}

export async function providerJson<T>(url: string, options: ProviderFetchOptions = {}): Promise<T> {
  const response = await providerFetch(url, options)
  if (!response.ok) {
    await response.body?.cancel().catch(() => undefined)
    throw new MusicProviderError(502, 'upstream_error', `Provider answered ${response.status}`)
  }
  const buffer = await response.arrayBuffer()
  if (buffer.byteLength > MAX_RESPONSE_BYTES) {
    throw new MusicProviderError(502, 'upstream_error', 'Provider response is too large')
  }
  try {
    return JSON.parse(new TextDecoder().decode(buffer)) as T
  } catch {
    throw new MusicProviderError(502, 'upstream_error', 'Provider returned invalid JSON')
  }
}

export async function providerText(url: string, options: ProviderFetchOptions = {}): Promise<string> {
  const response = await providerFetch(url, options)
  if (!response.ok) {
    await response.body?.cancel().catch(() => undefined)
    throw new MusicProviderError(502, 'upstream_error', `Provider answered ${response.status}`)
  }
  const buffer = await response.arrayBuffer()
  if (buffer.byteLength > MAX_RESPONSE_BYTES) {
    throw new MusicProviderError(502, 'upstream_error', 'Provider response is too large')
  }
  return new TextDecoder().decode(buffer)
}