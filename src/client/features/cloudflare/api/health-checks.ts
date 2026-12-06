/**
 * The network screen's door to zone health checks.
 */
import { cfRequest } from './client'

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

function base(accountId: string, zoneId: string): string {
  return `/network/${encodeURIComponent(accountId)}/health-checks/zones/${encodeURIComponent(zoneId)}`
}

export const healthChecksApi = {
  list: (accountId: string, zoneId: string) =>
    cfRequest<{ healthChecks: HealthCheck[] }>(base(accountId, zoneId)),

  create: (accountId: string, zoneId: string, input: HealthCheckInput) =>
    cfRequest<HealthCheck>(base(accountId, zoneId), { method: 'POST', body: input }),

  update: (accountId: string, zoneId: string, checkId: string, input: HealthCheckInput) =>
    cfRequest<HealthCheck>(`${base(accountId, zoneId)}/${encodeURIComponent(checkId)}`, {
      method: 'PATCH',
      body: input,
    }),

  remove: (accountId: string, zoneId: string, checkId: string) =>
    cfRequest<{ deleted: true }>(`${base(accountId, zoneId)}/${encodeURIComponent(checkId)}`, {
      method: 'DELETE',
    }),
}
