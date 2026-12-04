import type { XgetConfigOverrides } from '@shared/development/xget/types'

const TOKEN_HASH_PATTERN = /^$|^[a-f0-9]{64}$/

interface SettingsRow {
  overrides: XgetConfigOverrides
  tokenHash: string
}

/**
 * The proxy reads settings on every request, but they change only when the owner saves them. Five
 * seconds keeps a burst of downloads on one isolate from paying a D1 read each time, and every
 * writer below invalidates the entry so the owner's save is visible immediately.
 */
const SETTINGS_TTL_MS = 5_000
const settingsCache = new WeakMap<D1Database, { at: number; value: SettingsRow }>()

/** Drop the cached row after any write, including a direct one outside this module. */
export function invalidateXgetSettingsCache(db: D1Database): void {
  settingsCache.delete(db)
}

export async function readXgetSettingsRow(db: D1Database): Promise<SettingsRow> {
  const cached = settingsCache.get(db)
  if (cached && Date.now() - cached.at < SETTINGS_TTL_MS) return cached.value

  const row = await db
    .prepare('SELECT config_json, proxy_token_hash FROM development_xget_settings WHERE id = 1')
    .first<{ config_json: string; proxy_token_hash: string }>()
  if (!row) {
    const value: SettingsRow = { overrides: {}, tokenHash: '' }
    settingsCache.set(db, { at: Date.now(), value })
    return value
  }

  let overrides: XgetConfigOverrides = {}
  try {
    const parsed: unknown = JSON.parse(row.config_json)
    if (parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)) {
      overrides = parsed as XgetConfigOverrides
    } else {
      console.warn('[inkstone] xget settings config_json is not an object')
    }
  } catch (error) {
    console.warn('[inkstone] xget settings config_json is not valid JSON', error)
  }

  const value: SettingsRow = { overrides, tokenHash: row.proxy_token_hash }
  settingsCache.set(db, { at: Date.now(), value })
  return value
}

export async function readXgetOverrides(db: D1Database): Promise<XgetConfigOverrides> {
  return (await readXgetSettingsRow(db)).overrides
}

export async function writeXgetOverrides(
  db: D1Database,
  overrides: XgetConfigOverrides,
  now: number,
): Promise<void> {
  await db
    .prepare(
      `INSERT INTO development_xget_settings (id, config_json, proxy_token_hash, updated_at)
       VALUES (1, ?1, '', ?2)
       ON CONFLICT(id) DO UPDATE SET
         config_json = excluded.config_json,
         updated_at = excluded.updated_at`,
    )
    .bind(JSON.stringify(overrides), now)
    .run()
  invalidateXgetSettingsCache(db)
}

export async function writeXgetTokenHash(
  db: D1Database,
  tokenHash: string,
  now: number,
): Promise<void> {
  if (!TOKEN_HASH_PATTERN.test(tokenHash)) {
    throw new Error('xget proxy token hash must be empty or 64 lowercase hex characters')
  }
  await db
    .prepare(
      `INSERT INTO development_xget_settings (id, config_json, proxy_token_hash, updated_at)
       VALUES (1, '{}', ?1, ?2)
       ON CONFLICT(id) DO UPDATE SET
         proxy_token_hash = excluded.proxy_token_hash,
         updated_at = excluded.updated_at`,
    )
    .bind(tokenHash, now)
    .run()
  invalidateXgetSettingsCache(db)
}
