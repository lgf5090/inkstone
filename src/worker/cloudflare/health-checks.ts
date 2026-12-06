/**
 * Zone health checks: the origin probes Cloudflare runs and their HTTP settings.
 *
 * The converter keeps the fields the table and form edit. Writes always send the whole editable shape,
 * because a PATCH that omitted `http_config` would leave a half-updated probe behind.
 */
import type { CloudflareAuth } from './cf-api'
import { cfFetch } from './cf-api'
import { ApiError } from '../lib/errors'

function textOf(value: unknown): string {
  return typeof value === 'string' ? value : ''
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : {}
}

function asArray(value: unknown): unknown[] {
  return Array.isArray(value) ? value : []
}

export interface HealthCheckHttp {
  port: number | null
  path: string
  method: string
  expectedCodes: string[]
  followRedirects: boolean
  allowInsecure: boolean
}

export interface HealthCheck {
  id: string
  name: string
  address: string
  type: string
  interval: number | null
  timeout: number | null
  retries: number | null
  suspended: boolean
  status: string
  description: string
  checkRegions: string[]
  http: HealthCheckHttp | null
}

export function toHealthCheck(value: unknown): HealthCheck | null {
  const row = asRecord(value)
  const id = textOf(row.id)
  if (!id) return null
  const http = row.http_config ? asRecord(row.http_config) : null
  return {
    id,
    name: textOf(row.name),
    address: textOf(row.address),
    type: textOf(row.type),
    interval: typeof row.interval === 'number' ? row.interval : null,
    timeout: typeof row.timeout === 'number' ? row.timeout : null,
    retries: typeof row.retries === 'number' ? row.retries : null,
    suspended: row.suspended === true,
    status: textOf(row.status),
    description: textOf(row.description),
    checkRegions: asArray(row.check_regions).filter((item): item is string => typeof item === 'string'),
    http: http ? {
      port: typeof http.port === 'number' ? http.port : null,
      path: textOf(http.path),
      method: textOf(http.method),
      expectedCodes: asArray(http.expected_codes).filter((item): item is string => typeof item === 'string'),
      followRedirects: http.follow_redirects === true,
      allowInsecure: http.allow_insecure === true,
    } : null,
  }
}

export async function listHealthChecks(
  auth: CloudflareAuth,
  zoneId: string,
): Promise<HealthCheck[]> {
  const body = await cfFetch<{ result?: unknown[] }>(auth, `/zones/${encodeURIComponent(zoneId)}/healthchecks?per_page=50`)
  return asArray(body.result).map(toHealthCheck).filter((row): row is HealthCheck => row !== null)
}

export interface HealthCheckInput {
  name: string
  address: string
  type: 'HTTP' | 'HTTPS'
  interval: number
  timeout: number
  retries: number
  suspended: boolean
  description: string
  port: number
  path: string
  method: 'GET' | 'HEAD'
  expectedCodes: string
  followRedirects: boolean
  allowInsecure: boolean
}

function whole(value: unknown, label: string, min: number, max: number): number {
  const number = typeof value === 'number' ? value : Number(value)
  if (!Number.isInteger(number) || number < min || number > max) {
    throw ApiError.badRequest(`${label} must be a whole number between ${min} and ${max}`)
  }
  return number
}

export function parseHealthCheckInput(body: Record<string, unknown>): HealthCheckInput {
  const name = textOf(body.name).trim()
  if (!/^[A-Za-z0-9_-]{1,63}$/.test(name)) {
    throw ApiError.badRequest('A health check name may contain letters, numbers, hyphens and underscores')
  }
  const address = textOf(body.address).trim()
  if (!address || address.length > 255 || address.includes('/') || /\s/.test(address)) {
    throw ApiError.badRequest('A health check address must be a hostname or IP address')
  }
  const type = textOf(body.type).toUpperCase() === 'HTTPS' ? 'HTTPS' : 'HTTP'
  const path = textOf(body.path).trim() || '/'
  if (!path.startsWith('/') || path.length > 255) throw ApiError.badRequest('A health check path must start with /')
  const method = textOf(body.method).toUpperCase() === 'HEAD' ? 'HEAD' : 'GET'
  const expectedCodes = textOf(body.expectedCodes).trim() || '200'
  if (!/^[0-9xX,\s-]{1,64}$/.test(expectedCodes)) throw ApiError.badRequest('Expected codes must be status codes or ranges')
  return {
    name,
    address,
    type,
    interval: whole(body.interval, 'Interval', 15, 3600),
    timeout: whole(body.timeout, 'Timeout', 1, 30),
    retries: whole(body.retries, 'Retries', 0, 10),
    suspended: body.suspended === true,
    description: textOf(body.description).trim().slice(0, 256),
    port: whole(body.port, 'Port', 1, 65535),
    path,
    method,
    expectedCodes,
    followRedirects: body.followRedirects === true,
    allowInsecure: body.allowInsecure === true,
  }
}

function healthCheckBody(input: HealthCheckInput): Record<string, unknown> {
  return {
    name: input.name,
    address: input.address,
    type: input.type,
    interval: input.interval,
    timeout: input.timeout,
    retries: input.retries,
    suspended: input.suspended,
    ...(input.description ? { description: input.description } : {}),
    http_config: {
      port: input.port,
      path: input.path,
      method: input.method,
      expected_codes: input.expectedCodes.split(/[\s,]+/).filter(Boolean),
      follow_redirects: input.followRedirects,
      allow_insecure: input.allowInsecure,
    },
  }
}

export async function createHealthCheck(
  auth: CloudflareAuth,
  zoneId: string,
  input: HealthCheckInput,
): Promise<HealthCheck> {
  const body = await cfFetch<{ result?: unknown }>(auth, `/zones/${encodeURIComponent(zoneId)}/healthchecks`, {
    method: 'POST',
    body: healthCheckBody(input),
  })
  const check = toHealthCheck(body.result)
  if (!check) throw new ApiError(502, 'cloudflare_upstream', 'Cloudflare created a health check without answering with it')
  return check
}

export async function updateHealthCheck(
  auth: CloudflareAuth,
  zoneId: string,
  healthCheckId: string,
  input: HealthCheckInput,
): Promise<HealthCheck> {
  const body = await cfFetch<{ result?: unknown }>(
    auth,
    `/zones/${encodeURIComponent(zoneId)}/healthchecks/${encodeURIComponent(healthCheckId)}`,
    { method: 'PATCH', body: healthCheckBody(input) },
  )
  const check = toHealthCheck(body.result)
  if (!check) throw new ApiError(502, 'cloudflare_upstream', 'Cloudflare updated a health check without answering with it')
  return check
}

export async function deleteHealthCheck(
  auth: CloudflareAuth,
  zoneId: string,
  healthCheckId: string,
): Promise<void> {
  await cfFetch(
    auth,
    `/zones/${encodeURIComponent(zoneId)}/healthchecks/${encodeURIComponent(healthCheckId)}`,
    { method: 'DELETE' },
  )
}
