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
        stats_rollup_enabled: number
        updated_at: number
      }>()

    if (!row) {
      return {
        slug_default_length: DEFAULT_SLUG_LENGTH,
        default_range: DEFAULT_TIMELINE_RANGE,
        filter_bots: true,
        filter_self_referrers: true,
        stats_rollup_enabled: true,
        updated_at: Math.floor(Date.now() / 1000),
      }
    }

    return {
      slug_default_length: row.slug_default_length,
      default_range: (row.default_range as TimelineRange) || DEFAULT_TIMELINE_RANGE,
      filter_bots: Boolean(row.filter_bots),
      filter_self_referrers: Boolean(row.filter_self_referrers),
      stats_rollup_enabled: Boolean(row.stats_rollup_enabled ?? 1),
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

async passwordGateState(bucket: string, now: number): Promise<{ blocked: boolean; retryAfter: number }> {
    const row = await this.db
      .prepare('SELECT failures, window_start FROM tools_shortlinks_password_attempts WHERE bucket = ?')
      .bind(bucket)
      .first<{ failures: number; window_start: number }>()

    if (!row) return { blocked: false, retryAfter: 0 }
    if (row.window_start <= now - PASSWORD_ATTEMPT_WINDOW_SECONDS) return { blocked: false, retryAfter: 0 }
    if (row.failures < PASSWORD_ATTEMPT_LIMIT) return { blocked: false, retryAfter: 0 }
    return { blocked: true, retryAfter: row.window_start + PASSWORD_ATTEMPT_WINDOW_SECONDS - now }
  }

async recordPasswordFailure(bucket: string, now: number): Promise<void> {
    const row = await this.db
      .prepare('SELECT failures, window_start FROM tools_shortlinks_password_attempts WHERE bucket = ?')
      .bind(bucket)
      .first<{ failures: number; window_start: number }>()

    if (!row || row.window_start <= now - PASSWORD_ATTEMPT_WINDOW_SECONDS) {
      await this.db
        .prepare(
          `INSERT INTO tools_shortlinks_password_attempts (bucket, failures, window_start) VALUES (?, 1, ?)
           ON CONFLICT (bucket) DO UPDATE SET failures = 1, window_start = excluded.window_start`,
        )
        .bind(bucket, now)
        .run()
      return
    }

    await this.db
      .prepare('UPDATE tools_shortlinks_password_attempts SET failures = failures + 1 WHERE bucket = ?')
      .bind(bucket)
      .run()
  }

async consumeRateLimit(
    bucket: string,
    limit: number,
    windowSeconds: number,
    now: number,
  ): Promise<{ allowed: boolean; retryAfter: number }> {
    const row = await this.db
      .prepare('SELECT count, window_start FROM tools_shortlinks_rate_limits WHERE bucket = ?')
      .bind(bucket)
      .first<{ count: number; window_start: number }>()

    if (!row || row.window_start <= now - windowSeconds) {
      await this.db
        .prepare(
          `INSERT INTO tools_shortlinks_rate_limits (bucket, count, window_start) VALUES (?, 1, ?)
           ON CONFLICT (bucket) DO UPDATE SET count = 1, window_start = excluded.window_start`,
        )
        .bind(bucket, now)
        .run()
      return { allowed: true, retryAfter: 0 }
    }

    if (row.count >= limit) {
      return { allowed: false, retryAfter: row.window_start + windowSeconds - now }
    }

    await this.db
      .prepare('UPDATE tools_shortlinks_rate_limits SET count = count + 1 WHERE bucket = ?')
      .bind(bucket)
      .run()
    return { allowed: true, retryAfter: 0 }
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
