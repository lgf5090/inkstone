import type { XgetConfigOverrides } from '@shared/development/xget/types'

const TOKEN_HASH_PATTERN = /^$|^[a-f0-9]{64}$/

interface SettingsRow {
  overrides: XgetConfigOverrides
  tokenHash: string
}

/**
 * The proxy reads settings on every request, but they change only when the owner saves them. Five
 * seconds keeps a burst of downloads on one isolate from paying a D1 read each time. The token hash
 * uses a shorter, separate TTL so a revoked token stops working quickly across isolates, and every
 * writer below invalidates both entries so the owner's save is visible immediately on this isolate.
 */
const SETTINGS_TTL_MS = 5_000
const TOKEN_TTL_MS = 1_000
const overridesCache = new WeakMap<D1Database, { at: number; value: XgetConfigOverrides }>()
const tokenCache = new WeakMap<D1Database, { at: number; value: string }>()

/** Drop the cached row after any write, including a direct one outside this module. */
export function invalidateXgetSettingsCache(db: D1Database): void {
  overridesCache.delete(db)
  tokenCache.delete(db)
}

function parseOverrides(configJson: string): XgetConfigOverrides {
  try {
    const parsed: unknown = JSON.parse(configJson)
    if (parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed as XgetConfigOverrides
    }
    console.warn('[inkstone] xget settings config_json is not an object')
  } catch (error) {
    console.warn('[inkstone] xget settings config_json is not valid JSON', error)
  }
  return {}
}

export async function readXgetSettingsRow(db: D1Database): Promise<SettingsRow> {
  const now = Date.now()
  const cachedOverrides = overridesCache.get(db)
  const cachedToken = tokenCache.get(db)
  const overridesFresh = cachedOverrides !== undefined && now - cachedOverrides.at < SETTINGS_TTL_MS
  const tokenFresh = cachedToken !== undefined && now - cachedToken.at < TOKEN_TTL_MS
  if (overridesFresh && tokenFresh) {
    return { overrides: cachedOverrides.value, tokenHash: cachedToken.value }
  }

  let overrides = cachedOverrides?.value ?? {}
  let tokenHash = cachedToken?.value ?? ''
  if (!overridesFresh && !tokenFresh) {
    const row = await db
      .prepare('SELECT config_json, proxy_token_hash FROM development_xget_settings WHERE id = 1')
      .first<{ config_json: string; proxy_token_hash: string }>()
    if (row) {
      overrides = parseOverrides(row.config_json)
      tokenHash = row.proxy_token_hash
    }
    overridesCache.set(db, { at: now, value: overrides })
    tokenCache.set(db, { at: now, value: tokenHash })
  } else if (!overridesFresh) {
    const row = await db
      .prepare('SELECT config_json FROM development_xget_settings WHERE id = 1')
      .first<{ config_json: string }>()
    overrides = row ? parseOverrides(row.config_json) : {}
    overridesCache.set(db, { at: now, value: overrides })
  } else {
    const row = await db
      .prepare('SELECT proxy_token_hash FROM development_xget_settings WHERE id = 1')
      .first<{ proxy_token_hash: string }>()
    tokenHash = row?.proxy_token_hash ?? ''
    tokenCache.set(db, { at: now, value: tokenHash })
  }
  return { overrides, tokenHash }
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
