/**
 * Daily allowances, and what is left of them.
 *
 * Cloudflare's free tier is the budget: each account has its own Workers requests, AI neurons and
 * browser-render seconds per UTC day. The reference module kept a row per account/resource/day and
 * refreshed it from Cloudflare whenever the dashboard opened; this port keeps that shape, with the
 * reader's id in front so two readers' accounts can never share a counter.
 */
import type { Env } from '../env'
import { accountHasFeature, loadActiveAccounts, setAccountPlan, type CloudflareAccountRow } from './accounts'
import { normalizePlan, readPlan, type CloudflarePlan } from './subscriptions'
import { readSetting, setSetting } from './settings'
import { getAiUsageToday, getWorkersUsageToday, utcDay } from './usage'

const QUOTA_SYNC_KEY = 'quota_synced_at'
const QUOTA_SYNC_TTL_MS = 60_000

/**
 * The free tier's daily allowances. A plan that is not known to be free gets no limit from this table:
 * quoting the free number for a paid or unreadable plan would be a guess the screens cannot show.
 */
export const QUOTA_LIMITS = {
  workers_requests: 100_000,
  ai_neurons: 10_000,
  browser_render_seconds: 600,
} as const

export type QuotaResource = keyof typeof QUOTA_LIMITS

const RESOURCE_FEATURE: Record<QuotaResource, 'workers' | 'ai' | 'browser_render'> = {
  workers_requests: 'workers',
  ai_neurons: 'ai',
  browser_render_seconds: 'browser_render',
}

export interface QuotaRow {
  user_id: string
  account_id: string
  resource: string
  date: string
  count: number
  optimistic: number
  exhausted: number
}

export interface QuotaResourceView {
  resource: QuotaResource
  count: number
  /** Null when the plan is not known to be free, or when this resource has no published limit. */
  limit: number | null
  remaining: number | null
  exhausted: boolean
}

export interface AccountQuotaView {
  account_id: string
  account_name: string
  plan: CloudflarePlan
  resources: QuotaResourceView[]
}

/** Whether today has been counted at all; a summary alone cannot tell zero from never synced. */
export async function hasStoredQuota(env: Env, userId: string): Promise<boolean> {
  const row = await env.DB.prepare(
    'SELECT 1 AS found FROM cloudflare_quota_usage WHERE user_id = ? AND date = ? LIMIT 1',
  )
    .bind(userId, utcDay())
    .first<{ found: number }>()
  return row !== null
}

export async function quotaSummary(env: Env, userId: string): Promise<AccountQuotaView[]> {
  const accounts = await env.DB.prepare(
    `SELECT id, user_id, name, auth_type, email, cf_account_id, is_active, enabled_features,
            available_features, plan, has_credentials, created_at, updated_at
       FROM cloudflare_account WHERE user_id = ? ORDER BY created_at DESC, id DESC`,
  )
    .bind(userId)
    .all<CloudflareAccountRow>()
  const usage = await env.DB.prepare(
    'SELECT account_id, resource, count, exhausted FROM cloudflare_quota_usage WHERE user_id = ? AND date = ?',
  )
    .bind(userId, utcDay())
    .all<{ account_id: string; resource: string; count: number; exhausted: number }>()
  const byKey = new Map(
    (usage.results ?? []).map((row) => [`${row.account_id}:${row.resource}`, row]),
  )

  return (accounts.results ?? [])
    .filter((account) => account.is_active === 1)
    .map((account) => {
      const plan = normalizePlan(account.plan)
      const limits = plan === 'free' ? QUOTA_LIMITS : null
      return {
        account_id: account.id,
        account_name: account.name,
        plan,
        resources: (Object.keys(QUOTA_LIMITS) as QuotaResource[])
          .filter((resource) => accountHasFeature(account, RESOURCE_FEATURE[resource]))
          .map((resource) => {
            const limit = limits ? limits[resource] : null
            const row = byKey.get(`${account.id}:${resource}`)
            const count = row?.count ?? 0
            return {
              resource,
              count,
              limit,
              remaining: limit === null ? null : Math.max(0, limit - count),
              exhausted: row?.exhausted === 1,
            }
          }),
      }
    })
}

/**
 * Refresh today's counters from Cloudflare before answering the dashboard.
 *
 * One account failing must not hide the others' numbers, which is the whole reason the screens exist;
 * the failure is logged with the account and the rest of the sync continues.
 */
export async function syncQuotaFromCloudflare(env: Env, userId: string): Promise<void> {
  // Opening several dashboard panels in a row used to fan out to every account each time. The stamp
  // lives in the database, so another isolate and a redeploy see the same freshness window.
  const now = Date.now()
  const last = Number(await readSetting(env, userId, QUOTA_SYNC_KEY) ?? 0)
  if (Number.isFinite(last) && now - last < QUOTA_SYNC_TTL_MS) return
  await setSetting(env, userId, QUOTA_SYNC_KEY, String(now))
  const accounts = (await loadActiveAccounts(env, userId)).filter(({ row }) => row.cf_account_id)
  // Accounts and products are read concurrently: each GraphQL call can take the full client timeout,
  // and a serial walk made the dashboard wait for every one of them in turn. One account failing
  // still must not hide the others' numbers, hence the per-product catch inside the parallel wave.
  await Promise.all(accounts.map(async ({ row, auth }) => {
    const cfAccountId = row.cf_account_id as string
    const jobs: Promise<void>[] = []
    jobs.push((async () => {
      await setAccountPlan(env, userId, row.id, await readPlan(auth, cfAccountId))
    })())
    if (accountHasFeature(row, 'ai')) {
      jobs.push((async () => {
        try {
          const usage = await getAiUsageToday(auth, cfAccountId)
          if (usage.totalNeurons > 0) await setQuota(env, userId, row.id, 'ai_neurons', usage.totalNeurons)
        } catch (error) {
          console.warn(`[inkstone] AI usage sync failed for ${row.name}:`, (error as Error)?.message)
        }
      })())
    }
    if (accountHasFeature(row, 'workers')) {
      jobs.push((async () => {
        try {
          const usage = await getWorkersUsageToday(auth, cfAccountId)
          if (usage.requests > 0) await setQuota(env, userId, row.id, 'workers_requests', usage.requests)
        } catch (error) {
          console.warn(`[inkstone] Workers usage sync failed for ${row.name}:`, (error as Error)?.message)
        }
      })())
    }
    await Promise.all(jobs)
  }))
}

export async function incrementQuota(
  env: Env,
  userId: string,
  accountId: string,
  resource: QuotaResource,
  amount = 1,
): Promise<void> {
  await env.DB.prepare(
    `INSERT INTO cloudflare_quota_usage (user_id, account_id, resource, date, count)
     VALUES (?, ?, ?, ?, ?)
     ON CONFLICT(user_id, account_id, resource, date)
     DO UPDATE SET count = count + excluded.count`,
  )
    .bind(userId, accountId, resource, utcDay(), amount)
    .run()
}

export async function setQuota(
  env: Env,
  userId: string,
  accountId: string,
  resource: QuotaResource,
  count: number,
): Promise<void> {
  await env.DB.prepare(
    `INSERT INTO cloudflare_quota_usage (user_id, account_id, resource, date, count)
     VALUES (?, ?, ?, ?, ?)
     ON CONFLICT(user_id, account_id, resource, date)
     DO UPDATE SET count = MAX(count, excluded.count)`,
  )
    .bind(userId, accountId, resource, utcDay(), count)
    .run()
}

export async function setExhausted(
  env: Env,
  userId: string,
  accountId: string,
  resource: QuotaResource,
): Promise<void> {
  await env.DB.prepare(
    `INSERT INTO cloudflare_quota_usage (user_id, account_id, resource, date, count, exhausted)
     VALUES (?, ?, ?, ?, 0, 1)
     ON CONFLICT(user_id, account_id, resource, date) DO UPDATE SET exhausted = 1`,
  )
    .bind(userId, accountId, resource, utcDay())
    .run()
}

export async function clearExhausted(
  env: Env,
  userId: string,
  accountId: string,
): Promise<void> {
  await env.DB.prepare(
    'UPDATE cloudflare_quota_usage SET exhausted = 0 WHERE user_id = ? AND account_id = ? AND date = ?',
  )
    .bind(userId, accountId, utcDay())
    .run()
}

export async function getQuotaToday(
  env: Env,
  userId: string,
  resource: QuotaResource,
): Promise<QuotaRow[]> {
  const rows = await env.DB.prepare(
    'SELECT * FROM cloudflare_quota_usage WHERE user_id = ? AND resource = ? AND date = ?',
  )
    .bind(userId, resource, utcDay())
    .all<QuotaRow>()
  return rows.results ?? []
}

export async function getQuotaForAccount(
  env: Env,
  userId: string,
  accountId: string,
  resource: QuotaResource,
): Promise<QuotaRow | null> {
  return await env.DB.prepare(
    'SELECT * FROM cloudflare_quota_usage WHERE user_id = ? AND account_id = ? AND resource = ? AND date = ?',
  )
    .bind(userId, accountId, resource, utcDay())
    .first<QuotaRow>()
}
