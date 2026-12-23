import type { ShortlinksSettings, TimelineRange } from '@shared/tools/shortlinks/types'
import { DEFAULT_SLUG_LENGTH, DEFAULT_TIMELINE_RANGE } from '@shared/tools/shortlinks/types'

import { hashPassword } from '../../lib/password'
import { PASSWORD_ATTEMPT_LIMIT, PASSWORD_ATTEMPT_WINDOW_SECONDS } from './password-gate'

import { ShortlinksStoreBase } from './shortlinks-store-base'

export abstract class ShortlinksStoreSettings extends ShortlinksStoreBase {
async getSettings(): Promise<ShortlinksSettings> {
    const row = await this.db
      .prepare('SELECT * FROM tools_shortlinks_settings WHERE user_id = ?')
      .bind(this.userId)
      .first<{
        user_id: string
        slug_default_length: number
        default_range: string
        filter_bots: number
        filter_self_referrers: number
        updated_at: number
      }>()

    if (!row) {
      return {
        slug_default_length: DEFAULT_SLUG_LENGTH,
        default_range: DEFAULT_TIMELINE_RANGE,
        filter_bots: true,
        filter_self_referrers: true,
        updated_at: Math.floor(Date.now() / 1000),
      }
    }

    return {
      slug_default_length: row.slug_default_length,
      default_range: (row.default_range as TimelineRange) || DEFAULT_TIMELINE_RANGE,
      filter_bots: Boolean(row.filter_bots),
      filter_self_referrers: Boolean(row.filter_self_referrers),
      updated_at: row.updated_at,
    }
  }

async updateSettings(settings: Partial<ShortlinksSettings>): Promise<ShortlinksSettings> {
    const current = await this.getSettings()
    const updated: ShortlinksSettings = {
      ...current,
      ...settings,
      updated_at: Math.floor(Date.now() / 1000),
    }

    await this.db
      .prepare(
        `INSERT INTO tools_shortlinks_settings (user_id, slug_default_length, default_range, filter_bots, filter_self_referrers, updated_at)
         VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT (user_id) DO UPDATE SET
           slug_default_length = excluded.slug_default_length,
           default_range = excluded.default_range,
           filter_bots = excluded.filter_bots,
           filter_self_referrers = excluded.filter_self_referrers,
           updated_at = excluded.updated_at`,
      )
      .bind(
        this.userId,
        updated.slug_default_length,
        updated.default_range,
        updated.filter_bots ? 1 : 0,
        updated.filter_self_referrers ? 1 : 0,
        updated.updated_at,
      )
      .run()

    return updated
  }

async consumePasswordAttempt(bucket: string, now: number): Promise<{ allowed: boolean; retryAfter: number }> {
    const windowStart = now - PASSWORD_ATTEMPT_WINDOW_SECONDS
    const row = await this.db
      .prepare(
        `INSERT INTO tools_shortlinks_password_attempts (bucket, failures, window_start) VALUES (?, 1, ?)
         ON CONFLICT (bucket) DO UPDATE SET
           failures = CASE
             WHEN tools_shortlinks_password_attempts.window_start <= ? THEN 1
             WHEN tools_shortlinks_password_attempts.failures >= ? THEN tools_shortlinks_password_attempts.failures
             ELSE tools_shortlinks_password_attempts.failures + 1
           END,
           window_start = CASE
             WHEN tools_shortlinks_password_attempts.window_start <= ? THEN excluded.window_start
             ELSE tools_shortlinks_password_attempts.window_start
           END
         RETURNING failures, window_start`,
      )
      .bind(bucket, now, windowStart, PASSWORD_ATTEMPT_LIMIT + 1, windowStart)
      .first<{ failures: number; window_start: number }>()
    const failures = row?.failures ?? 1
    if (failures <= PASSWORD_ATTEMPT_LIMIT) return { allowed: true, retryAfter: 0 }
    return {
      allowed: false,
      retryAfter: Math.max(1, (row?.window_start ?? now) + PASSWORD_ATTEMPT_WINDOW_SECONDS - now),
    }
  }

async consumeRateLimit(
    bucket: string,
    limit: number,
    windowSeconds: number,
    now: number,
  ): Promise<{ allowed: boolean; retryAfter: number }> {
    const windowStart = now - windowSeconds
    const row = await this.db
      .prepare(
        `INSERT INTO tools_shortlinks_rate_limits (bucket, count, window_start) VALUES (?, 1, ?)
         ON CONFLICT (bucket) DO UPDATE SET
           count = CASE
             WHEN tools_shortlinks_rate_limits.window_start <= ? THEN 1
             WHEN tools_shortlinks_rate_limits.count >= ? THEN tools_shortlinks_rate_limits.count
             ELSE tools_shortlinks_rate_limits.count + 1
           END,
           window_start = CASE
             WHEN tools_shortlinks_rate_limits.window_start <= ? THEN excluded.window_start
             ELSE tools_shortlinks_rate_limits.window_start
           END
         RETURNING count, window_start`,
      )
      .bind(bucket, now, windowStart, limit + 1, windowStart)
      .first<{ count: number; window_start: number }>()
    const count = row?.count ?? 1
    if (count <= limit) return { allowed: true, retryAfter: 0 }
    return {
      allowed: false,
      retryAfter: Math.max(1, (row?.window_start ?? now) + windowSeconds - now),
    }
  }

async clearPasswordFailures(bucket: string): Promise<void> {
    await this.db
      .prepare('DELETE FROM tools_shortlinks_password_attempts WHERE bucket = ?')
      .bind(bucket)
      .run()
  }

async upgradePasswordHash(linkId: number, password: string): Promise<string> {
    const hash = await hashPassword(password)
    await this.db
      .prepare('UPDATE tools_shortlinks_links SET password_hash = ? WHERE id = ? AND user_id = ?')
      .bind(hash, linkId, this.userId)
      .run()

    return hash
  }
}
