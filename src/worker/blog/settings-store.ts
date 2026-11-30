import { mergeBlogSettings, type BlogSettingKey, type BlogSettings } from '@shared/blog/settings'

export async function blogOwnerUserId(db: D1Database): Promise<string | null> {
  const row = await db
    .prepare(`SELECT id FROM users WHERE role = 'owner' ORDER BY created_at, id LIMIT 1`)
    .first<{ id: string }>()
  return row?.id ?? null
}

export async function loadBlogSettings(db: D1Database, userId: string): Promise<BlogSettings> {
  const { results } = await db
    .prepare(`SELECT key, value FROM blog_settings WHERE user_id = ?1`)
    .bind(userId)
    .all<{ key: string; value: string }>()
  return mergeBlogSettings(results)
}

export async function saveBlogSetting(
  db: D1Database,
  userId: string,
  key: BlogSettingKey,
  value: unknown,
  now = Date.now(),
): Promise<void> {
  await db
    .prepare(
      `INSERT INTO blog_settings (user_id, key, value, updated_at)
       VALUES (?1, ?2, ?3, ?4)
       ON CONFLICT(user_id, key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
    )
    .bind(userId, key, JSON.stringify(value), now)
    .run()
}

