import * as acme from 'acme-client'
import { CERTHUB_LIMITS } from '@shared/development/certhub/limits'
import { readResponseTextLimited } from '../../../lib/response-body'
import { certhubMetric } from '../metrics'

let allowLoopbackHttp = false

export function allowInsecureLoopbackAcme(): void {
  allowLoopbackHttp = true
}

interface FetchAdapterConfig {
  url?: string
  method?: string
  headers?: Record<string, string> & { toJSON?: () => Record<string, string> }
  data?: unknown
  timeout?: number
}

interface FetchAdapterResponse {
  data: unknown
  status: number
  statusText: string
  headers: Record<string, string>
  config: FetchAdapterConfig
  request: Record<string, never>
}

const LOOPBACK_HTTPS = /^https:\/\/127\.0\.0\.1:(\d+)(\/.*)$/

async function workerdFetchAdapter(config: FetchAdapterConfig): Promise<FetchAdapterResponse> {
  const url = config.url ?? ''
  const method = (config.method ?? 'GET').toUpperCase()
  let host = 'unknown'
  try {
    host = new URL(url).host
  } catch (reason) {
    console.warn('[certhub] ACME target URL parse failed:', reason instanceof Error ? reason.name : 'unknown')
  }
  const startedAt = Date.now()
  let target = url
  if (allowLoopbackHttp) {
    const loopback = LOOPBACK_HTTPS.exec(url)
    if (loopback) target = `http://127.0.0.1:${loopback[1]}${loopback[2]}`
  }
  if (!/^https:\/\//.test(url) && !(allowLoopbackHttp && /^http:\/\/127\.0\.0\.1:\d+\//.test(url))) {
    throw new Error('acme_transport_requires_https')
  }
  const headers = config.headers?.toJSON
    ? config.headers.toJSON()
    : { ...(config.headers ?? {}) } as Record<string, string>
  const body = config.data === undefined || config.data === null
    ? undefined
    : typeof config.data === 'string'
      ? config.data
      : JSON.stringify(config.data)
  let response: Response
  try {
    response = await fetch(target, {
      method,
      headers,
      body,
      redirect: 'manual',
      signal: AbortSignal.timeout(config.timeout ?? 15_000),
    })
  } catch (reason) {
    certhubMetric('error', 'acme_call', {
      host,
      method,
      ok: false,
      durationMs: Date.now() - startedAt,
      errorName: reason instanceof Error ? reason.name : 'unknown',
    })
    throw reason
  }
  certhubMetric(response.status >= 500 ? 'warn' : 'info', 'acme_call', {
    host,
    method,
    ok: response.ok,
    status: response.status,
    durationMs: Date.now() - startedAt,
  })
  const text = await readResponseTextLimited(response, CERTHUB_LIMITS.maxAcmeBodyBytes, 'acme_response_too_large')
  let data: unknown = text
  try {
    data = text ? JSON.parse(text) : ''
  } catch {
    data = text
  }
  return {
    data,
    status: response.status,
    statusText: response.statusText,
    headers: Object.fromEntries(response.headers.entries()),
    config,
    request: {},
  }
}

const axios = acme.axios as typeof acme.axios & {
  defaults: {
    adapter: ((config: FetchAdapterConfig) => Promise<FetchAdapterResponse>) | string
    timeout: number
    maxRedirects: number
    acmeSettings: { retryMaxAttempts: number; retryDefaultDelay: number }
  }
}

(axios.defaults as unknown as { adapter: unknown }).adapter = workerdFetchAdapter
axios.defaults.timeout = 15_000
axios.defaults.maxRedirects = 0
axios.defaults.acmeSettings.retryMaxAttempts = 0
axios.defaults.acmeSettings.retryDefaultDelay = 2

export function configureAcmeTransport(timeoutMs: number): void {
  axios.defaults.timeout = Math.min(60_000, Math.max(5_000, timeoutMs))
}

export const acmeClientModule = acme
