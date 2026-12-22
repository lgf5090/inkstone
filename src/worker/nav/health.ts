import type { Env } from '../env'
import { NavStore } from './store'
import { hiddenCategories } from './selectors'
import { checkOne } from './link-check'
import { navMetric } from './metrics'

const HEALTH_BATCH = 10
const DAY_MS = 24 * 60 * 60 * 1000

function scheduleOf(raw: string): 'off' | 'daily' | 'weekly' {
  try {
    const value = JSON.parse(raw) as { healthSchedule?: unknown }
    return value.healthSchedule === 'daily' || value.healthSchedule === 'weekly' ? value.healthSchedule : 'off'
  } catch (error) {
    console.warn('[inkstone] Navigation health schedule could not be read:', error)
    return 'off'
  }
}

const SETTING_PAGE_SIZE = 100

export async function runScheduledNavHealthChecks(env: Env): Promise<number> {
  const startedAt = Date.now()
  let checked = 0
  let visitedUsers = 0
  let afterUserId = ''
  for (;;) {
    const { results: settings } = await env.DB.prepare(
      "SELECT user_id, value FROM nav_settings WHERE key = 'display' AND user_id > ?1 ORDER BY user_id ASC LIMIT ?2",
    ).bind(afterUserId, SETTING_PAGE_SIZE).all<{ user_id: string; value: string }>()
    if (!settings.length) break
    for (const setting of settings) {
      const schedule = scheduleOf(setting.value)
      if (schedule === 'off') continue
      const run = await env.DB.prepare('SELECT last_run_at, cursor FROM nav_health_runs WHERE user_id = ?1').bind(setting.user_id).first<{ last_run_at: number; cursor: string }>()
      const interval = schedule === 'daily' ? DAY_MS : DAY_MS * 7
      if (run && Date.now() - run.last_run_at < interval) continue
      const nav = new NavStore(env.DB, setting.user_id)
      const categories = await nav.categories()
      const hidden = hiddenCategories(categories, new Set())
      const visible = (await nav.links()).filter((link) => !hidden.has(link.categoryId)).sort((left, right) => left.id.localeCompare(right.id))
      if (!visible.length) continue
      const cursor = run?.cursor ?? ''
      const after = visible.filter((link) => link.id > cursor)
      const batch = [...after, ...visible.filter((link) => link.id <= cursor)].slice(0, HEALTH_BATCH)
      const results = await Promise.allSettled(batch.map((link) => checkOne(link.url)))
      const now = Date.now()
      const statements = results.flatMap((result, index) => {
        if (result.status === 'rejected') {
          console.warn('[inkstone] Scheduled navigation health check failed:', { linkId: batch[index]!.id, error: result.reason })
          return []
        }
        const health = result.value
        return [env.DB.prepare(`INSERT INTO nav_link_health (user_id, link_id, level, status, error_code, checked_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6)
        ON CONFLICT(user_id, link_id) DO UPDATE SET level = excluded.level, status = excluded.status, error_code = excluded.error_code, checked_at = excluded.checked_at`)
          .bind(setting.user_id, batch[index]!.id, health.level, health.status, health.errorCode ?? null, now)]
      })
      statements.push(env.DB.prepare(`INSERT INTO nav_health_runs (user_id, last_run_at, cursor) VALUES (?1, ?2, ?3)
      ON CONFLICT(user_id) DO UPDATE SET last_run_at = excluded.last_run_at, cursor = excluded.cursor`)
        .bind(setting.user_id, now, batch.at(-1)!.id))
      await env.DB.batch(statements)
      checked += results.filter((result) => result.status === 'fulfilled').length
      visitedUsers += 1
    }
    afterUserId = settings[settings.length - 1]!.user_id
    if (settings.length < SETTING_PAGE_SIZE) break
  }
  navMetric('info', 'nav.health.cron', { checked, users: visitedUsers, durationMs: Date.now() - startedAt })
  return checked
}
