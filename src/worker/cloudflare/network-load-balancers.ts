import type { CloudflareAuth } from './cf-api'
import { cfFetch } from './cf-api'
import { ApiError } from '../lib/errors'
import { ACCOUNT_ID, POOL_NAME, LOAD_BALANCER_NAME, asArray, asRecord, networkAccountPath, networkZonePath, requiredText, textOf, wholeNumber } from './network-shared'

export interface LoadBalancerPool {
  id: string
  name: string
  enabled: boolean
  originCount: number
  monitorId: string
  notificationEmail: string
}

export interface LoadBalancerMonitor {
  id: string
  description: string
  type: string
  method: string
  path: string
  expectedCodes: string
  interval: number | null
  timeout: number | null
  retries: number | null
}

export interface ZoneLoadBalancer {
  id: string
  name: string
  enabled: boolean
  proxied: boolean
  ttl: number | null
  fallbackPool: string
  defaultPools: string[]
  steeringPolicy: string
  description: string
}

export interface PoolHealthOrigin {
  address: string
  healthy: boolean
  disabled: boolean
}

export interface PoolHealth {
  poolId: string
  healthy: boolean
  origins: PoolHealthOrigin[]
}

export function toPool(value: unknown): LoadBalancerPool | null {
  const row = asRecord(value)
  const id = textOf(row.id)
  if (!id) return null
  return {
    id,
    name: textOf(row.name),
    enabled: row.enabled !== false,
    originCount: asArray(row.origins).length,
    monitorId: textOf(row.monitor),
    notificationEmail: textOf(row.notification_email),
  }
}

export function toMonitor(value: unknown): LoadBalancerMonitor | null {
  const row = asRecord(value)
  const id = textOf(row.id)
  if (!id) return null
  const header = asRecord(row.header)
  return {
    id,
    description: textOf(row.description),
    type: textOf(row.type),
    method: textOf(row.method),
    path: textOf(row.path) || textOf(header.path),
    expectedCodes: textOf(row.expected_codes),
    interval: typeof row.interval === 'number' ? row.interval : null,
    timeout: typeof row.timeout === 'number' ? row.timeout : null,
    retries: typeof row.retries === 'number' ? row.retries : null,
  }
}

export function toZoneLoadBalancer(value: unknown): ZoneLoadBalancer | null {
  const row = asRecord(value)
  const id = textOf(row.id)
  if (!id) return null
  return {
    id,
    name: textOf(row.name),
    enabled: row.enabled !== false,
    proxied: row.proxied === true,
    ttl: typeof row.ttl === 'number' ? row.ttl : null,
    fallbackPool: textOf(row.fallback_pool),
    defaultPools: asArray(row.default_pools).filter((item): item is string => typeof item === 'string'),
    steeringPolicy: textOf(row.steering_policy),
    description: textOf(row.description),
  }
}

export function toPoolHealth(value: unknown, poolId: string): PoolHealth {
  const row = asRecord(value)
  const origins = asArray(row.origins).map((item) => {
    const origin = asRecord(item)
    return {
      address: textOf(origin.address),
      healthy: origin.healthy === true,
      disabled: origin.disabled === true,
    }
  }).filter((origin) => origin.address)
  return { poolId, healthy: row.healthy === true, origins }
}

export interface CreatePoolInput {
  name: string
  address: string
  monitorId?: string
}

export async function createLoadBalancerPool(
  auth: CloudflareAuth,
  cfAccountId: string,
  input: CreatePoolInput,
): Promise<LoadBalancerPool> {
  const name = requiredText(input.name, 'Pool name', 64)
  if (!POOL_NAME.test(name)) throw ApiError.badRequest('A pool name may contain letters, numbers, hyphens and underscores')
  const address = requiredText(input.address, 'Origin address', 255)
  const monitorId = input.monitorId?.trim() ?? ''
  if (monitorId && !ACCOUNT_ID.test(monitorId)) throw ApiError.badRequest('Invalid monitor id')
  const body = await cfFetch<{ result?: unknown }>(auth, networkAccountPath(cfAccountId, 'load_balancers/pools'), {
    method: 'POST',
    body: {
      name,
      origins: [{ name: 'origin-1', address, enabled: true, weight: 1 }],
      ...(monitorId ? { monitor: monitorId } : {}),
    },
  })
  const pool = toPool(body.result)
  if (!pool) throw new ApiError(502, 'cloudflare_upstream', 'Cloudflare created a pool without answering with it')
  return pool
}

export async function deleteLoadBalancerPool(
  auth: CloudflareAuth,
  cfAccountId: string,
  poolId: string,
): Promise<void> {
  if (!ACCOUNT_ID.test(poolId)) throw ApiError.badRequest('Invalid pool id')
  await cfFetch(auth, networkAccountPath(cfAccountId, `load_balancers/pools/${encodeURIComponent(poolId)}`), {
    method: 'DELETE',
  })
}

export interface CreateMonitorInput {
  description: string
  type: string
  method: string
  path: string
  expectedCodes: string
  interval: number
  timeout: number
  retries: number
}

export async function createLoadBalancerMonitor(
  auth: CloudflareAuth,
  cfAccountId: string,
  input: CreateMonitorInput,
): Promise<LoadBalancerMonitor> {
  const description = requiredText(input.description, 'Monitor description', 128)
  if (!['http', 'https'].includes(input.type)) throw ApiError.badRequest('A monitor type must be http or https')
  const method = requiredText(input.method, 'Monitor method', 16).toUpperCase()
  if (!['GET', 'HEAD'].includes(method)) throw ApiError.badRequest('A monitor method must be GET or HEAD')
  const path = requiredText(input.path, 'Monitor path', 255)
  if (!path.startsWith('/')) throw ApiError.badRequest('A monitor path must start with /')
  const expectedCodes = requiredText(input.expectedCodes, 'Expected codes', 32)
  const interval = wholeNumber(input.interval, 'Interval', 1, 3600)
  const timeout = wholeNumber(input.timeout, 'Timeout', 1, 30)
  const retries = wholeNumber(input.retries, 'Retries', 0, 10)
  const body = await cfFetch<{ result?: unknown }>(auth, networkAccountPath(cfAccountId, 'load_balancers/monitors'), {
    method: 'POST',
    body: { description, type: input.type, method, path, expected_codes: expectedCodes, interval, timeout, retries },
  })
  const monitor = toMonitor(body.result)
  if (!monitor) throw new ApiError(502, 'cloudflare_upstream', 'Cloudflare created a monitor without answering with it')
  return monitor
}

export async function deleteLoadBalancerMonitor(
  auth: CloudflareAuth,
  cfAccountId: string,
  monitorId: string,
): Promise<void> {
  if (!ACCOUNT_ID.test(monitorId)) throw ApiError.badRequest('Invalid monitor id')
  await cfFetch(auth, networkAccountPath(cfAccountId, `load_balancers/monitors/${encodeURIComponent(monitorId)}`), {
    method: 'DELETE',
  })
}

export interface CreateLoadBalancerInput {
  name: string
  fallbackPool: string
  defaultPools: string[]
}

export async function createZoneLoadBalancer(
  auth: CloudflareAuth,
  zoneId: string,
  input: CreateLoadBalancerInput,
): Promise<ZoneLoadBalancer> {
  const name = requiredText(input.name, 'Load balancer name', 64)
  if (!LOAD_BALANCER_NAME.test(name)) throw ApiError.badRequest('A load balancer name may contain letters, numbers, dots, hyphens and underscores')
  if (!ACCOUNT_ID.test(input.fallbackPool)) throw ApiError.badRequest('A fallback pool is required')
  if (input.defaultPools.length === 0) throw ApiError.badRequest('At least one default pool is required')
  for (const poolId of input.defaultPools) {
    if (!ACCOUNT_ID.test(poolId)) throw ApiError.badRequest('Invalid default pool id')
  }
  const body = await cfFetch<{ result?: unknown }>(auth, networkZonePath(zoneId, 'load_balancers'), {
    method: 'POST',
    body: {
      name,
      fallback_pool: input.fallbackPool,
      default_pools: input.defaultPools,
      proxied: true,
    },
  })
  const loadBalancer = toZoneLoadBalancer(body.result)
  if (!loadBalancer) throw new ApiError(502, 'cloudflare_upstream', 'Cloudflare created a load balancer without answering with it')
  return loadBalancer
}

export async function deleteZoneLoadBalancer(
  auth: CloudflareAuth,
  zoneId: string,
  loadBalancerId: string,
): Promise<void> {
  if (!ACCOUNT_ID.test(loadBalancerId)) throw ApiError.badRequest('Invalid load balancer id')
  await cfFetch(auth, networkZonePath(zoneId, `load_balancers/${encodeURIComponent(loadBalancerId)}`), {
    method: 'DELETE',
  })
}

export const STEERING_POLICIES = [
  'off',
  'geo',
  'random',
  'dynamic_latency',
  'proximity',
  'least_outstanding_requests',
  'least_connections',
] as const

export interface UpdateLoadBalancerInput {
  name?: string
  enabled?: boolean
  proxied?: boolean
  fallbackPool?: string
  defaultPools?: string[]
  steeringPolicy?: string
  ttl?: number
  description?: string
}

/** Updates only the fields the caller supplied; unspecified fields keep their Cloudflare value. */
export async function updateZoneLoadBalancer(
  auth: CloudflareAuth,
  zoneId: string,
  loadBalancerId: string,
  input: UpdateLoadBalancerInput,
): Promise<ZoneLoadBalancer> {
  if (!ACCOUNT_ID.test(loadBalancerId)) throw ApiError.badRequest('Invalid load balancer id')
  const body: Record<string, unknown> = {}
  if (input.name !== undefined) {
    const name = requiredText(input.name, 'Load balancer name', 64)
    if (!LOAD_BALANCER_NAME.test(name)) throw ApiError.badRequest('A load balancer name may contain letters, numbers, dots, hyphens and underscores')
    body.name = name
  }
  if (input.enabled !== undefined) body.enabled = input.enabled
  if (input.proxied !== undefined) body.proxied = input.proxied
  if (input.fallbackPool !== undefined) {
    if (!ACCOUNT_ID.test(input.fallbackPool)) throw ApiError.badRequest('Invalid fallback pool id')
    body.fallback_pool = input.fallbackPool
  }
  if (input.defaultPools !== undefined) {
    if (input.defaultPools.length === 0) throw ApiError.badRequest('At least one default pool is required')
    for (const poolId of input.defaultPools) {
      if (!ACCOUNT_ID.test(poolId)) throw ApiError.badRequest('Invalid default pool id')
    }
    body.default_pools = input.defaultPools
  }
  if (input.steeringPolicy !== undefined) {
    if (!STEERING_POLICIES.includes(input.steeringPolicy as (typeof STEERING_POLICIES)[number])) {
      throw ApiError.badRequest(`steeringPolicy must be one of ${STEERING_POLICIES.join(', ')}`)
    }
    body.steering_policy = input.steeringPolicy
  }
  if (input.ttl !== undefined) {
    if (!Number.isInteger(input.ttl) || input.ttl < 1 || input.ttl > 86_400) {
      throw ApiError.badRequest('ttl must be between 1 and 86400')
    }
    body.ttl = input.ttl
  }
  if (input.description !== undefined) body.description = input.description.slice(0, 256)
  if (Object.keys(body).length === 0) throw ApiError.badRequest('No load balancer fields were supplied')
  const answer = await cfFetch<{ result?: unknown }>(
    auth,
    networkZonePath(zoneId, `load_balancers/${encodeURIComponent(loadBalancerId)}`),
    { method: 'PATCH', body },
  )
  const loadBalancer = toZoneLoadBalancer(answer.result)
  if (!loadBalancer) throw new ApiError(502, 'cloudflare_upstream', 'Cloudflare updated a load balancer without answering with it')
  return loadBalancer
}
