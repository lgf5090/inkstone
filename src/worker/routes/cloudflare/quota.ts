/**
 * `/api/cloudflare/quota` — today's allowance.
 *
 * The numbers come from the store the previous visit refreshed; Cloudflare is asked again behind the
 * response, so opening the dashboard costs one read instead of one GraphQL call per product per
 * account. The exception is a day with nothing counted yet: that answer would be blank, so it waits.
 * The response carries `syncedAt`/`stale` so the client knows when the numbers are old enough to
 * fetch again once the background refresh has landed.
 */
import { Hono } from 'hono'
import type { AppBindings } from '../../env'
import { quotaSnapshot, quotaSyncState, syncQuotaFromCloudflare } from '../../cloudflare/quota'

export const quotaRouter = new Hono<AppBindings>()

quotaRouter.get('/', async (c) => {
  const userId = c.get('userId')
  const before = await quotaSnapshot(c.env, userId)
  const refresh = syncQuotaFromCloudflare(c.env, userId).catch((error: unknown) => {
    console.warn('[inkstone] Cloudflare quota refresh failed:', (error as Error)?.message)
  })

  if (before.accounts.length > 0 && !before.counted) {
    await refresh
    const [snapshot, state] = await Promise.all([
      quotaSnapshot(c.env, userId),
      quotaSyncState(c.env, userId),
    ])
    return c.json({ accounts: snapshot.accounts, ...state })
  }

  try {
    c.executionCtx.waitUntil(refresh)
  } catch {
    // No execution context (unit tests, a runtime that has none): the refresh still runs unawaited.
  }
  const state = await quotaSyncState(c.env, userId)
  return c.json({ accounts: before.accounts, ...state })
})