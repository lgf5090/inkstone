import type { DatabasePreferences } from '@shared/development/database/types'

interface PreferencesRow {
  preferences_json: string
  revision: number
  updated_at: number
}

function parsePreferences(raw: string): Record<string, string> {
  try {
    const parsed: unknown = JSON.parse(raw)
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {}
    const preferences: Record<string, string> = {}
    for (const [key, value] of Object.entries(parsed)) {
      if (typeof value === 'string') preferences[key] = value
    }
    return preferences
  } catch (error) {
    console.warn('[inkstone] Stored development database preferences are invalid:', error)
    return {}
  }
}

export async function getDatabasePreferences(db: D1Database, userId: string): Promise<DatabasePreferences> {
  const row = await db
    .prepare('SELECT preferences_json, revision, updated_at FROM development_database_preferences WHERE user_id = ?1')
    .bind(userId)
    .first<PreferencesRow>()
  if (!row) return { preferences: {}, revision: 0, updatedAt: 0 }
  return {
    preferences: parsePreferences(row.preferences_json),
    revision: Number(row.revision) || 0,
    updatedAt: Number(row.updated_at) || 0,
  }
}

export async function saveDatabasePreferences(
  db: D1Database,
  userId: string,
  preferences: Record<string, string>,
  updatedAt: number,
): Promise<DatabasePreferences> {
  const row = await db
    .prepare(
      `INSERT INTO development_database_preferences (user_id, preferences_json, revision, updated_at)
       VALUES (?1, ?2, 1, ?3)
       ON CONFLICT(user_id) DO UPDATE
          SET preferences_json = excluded.preferences_json,
              revision = development_database_preferences.revision + 1,
              updated_at = excluded.updated_at
       RETURNING preferences_json, revision, updated_at`,
    )
    .bind(userId, JSON.stringify(preferences), updatedAt)
    .first<PreferencesRow>()
  if (!row) throw new Error('Saving database preferences returned no row')
  return {
    preferences: parsePreferences(row.preferences_json),
    revision: Number(row.revision) || 0,
    updatedAt: Number(row.updated_at) || 0,
  }
}