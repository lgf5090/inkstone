/**
 * The Cloudflare plan behind an account, read from its subscription list.
 *
 * An empty subscription list on a successful read is the free plan; any subscription with a positive
 * price is a paid plan. A token without billing read is refused, and that is a real answer about the
 * credential's scope: the plan becomes `unknown` so the quota cards never claim a free allowance the
 * account may not have.
 */
import type { CloudflareAuth } from './cf-api'
import { cfFetch } from './cf-api'

export type CloudflarePlan = 'free' | 'paid' | 'unknown'

export interface CloudflareSubscriptionRow {
  id: string
  name: string
  state: string
  price: number | null
  currency: string
  frequency: string
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : {}
}

function textOf(value: unknown): string {
  return typeof value === 'string' ? value : ''
}

export async function readSubscriptions(
  auth: CloudflareAuth,
  cfAccountId: string,
): Promise<CloudflareSubscriptionRow[]> {
  const body = await cfFetch<{ result?: Array<Record<string, unknown>> }>(
    auth,
    `/accounts/${encodeURIComponent(cfAccountId)}/subscriptions`,
  )
  return (body.result ?? []).map((row): CloudflareSubscriptionRow => {
    const plan = asRecord(row.rate_plan)
    return {
      id: textOf(row.id),
      name: textOf(plan.name) || textOf(plan.id),
      state: textOf(row.state),
      price: typeof plan.price === 'number' ? plan.price : null,
      currency: textOf(plan.currency),
      frequency: textOf(plan.frequency),
    }
  })
}

export async function readPlan(auth: CloudflareAuth, cfAccountId: string | null): Promise<CloudflarePlan> {
  if (!cfAccountId) return 'unknown'
  try {
    const subscriptions = await readSubscriptions(auth, cfAccountId)
    return subscriptions.some((row) => (row.price ?? 0) > 0) ? 'paid' : 'free'
  } catch (error) {
    console.warn('[inkstone] Cloudflare subscription read failed:', (error as Error)?.message)
    return 'unknown'
  }
}

export function normalizePlan(value: string | null | undefined): CloudflarePlan {
  return value === 'free' || value === 'paid' ? value : 'unknown'
}
