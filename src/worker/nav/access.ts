import { ApiError } from '../lib/errors'
import { assertAttemptBudget, assertNotLocked, clearLoginFailures, recordLoginFailure, ThrottleError, type AttemptBudgetTarget } from '../lib/throttle'
import { hashPassword, verifyPassword } from '../lib/password'
import { sha256Hex, timingSafeEqual, toBase64Url } from '../lib/encoding'
import { NAV_LIMITS, type NavCategory, type NavPasswordMode } from '@shared/nav/model'

export interface NavCategoryRow {
  id: string
  user_id: string
  name: string
  icon: string
  parent_id: string | null
  password_hash: string | null
  use_default_password: number
  sort_order: number
  created_at: number
  updated_at: number
  kind?: string | null
}

export function passwordModeOf(row: Pick<NavCategoryRow, 'password_hash' | 'use_default_password'>): NavPasswordMode {
  if (row.use_default_password) return 'default'
  return row.password_hash ? 'custom' : 'none'
}

export function rowToCategory(row: NavCategoryRow): NavCategory {
  const mode = passwordModeOf(row)
  return {
    id: row.id,
    name: row.name,
    icon: row.icon,
    parentId: row.parent_id,
    hasPassword: mode !== 'none',
    passwordMode: mode,
    sortOrder: row.sort_order,
    createdAt: row.created_at,
    ...(row.kind === 'friends' || row.kind === 'friend_applications' ? { kind: row.kind } : {}),
  }
}

export const UNLOCK_TTL_MS = 12 * 60 * 60 * 1000

const UNLOCK_BUDGET_WINDOW_MS = 60 * 60 * 1000

function unlockTargets(userId: string, categoryId: string, clientIp: string, sharedSecret: boolean) {
  return [
    { key: `nav-unlock:${userId}:${categoryId}`, freeFails: 5 },
    { key: `nav-unlock-ip:${clientIp}`, freeFails: 20 },
    // A `default` folder is opened by the deployment's own password, which every such folder shares. The
    // per-category budget would let that one secret be tried against folder after folder; this counter is
    // the one that has to answer for it.
    ...(sharedSecret ? [{ key: `nav-unlock-default:${userId}:${clientIp}`, freeFails: 30 }] : []),
  ]
}

function unlockBudgets(userId: string, categoryId: string, clientIp: string, sharedSecret: boolean): AttemptBudgetTarget[] {
  const windowMs = UNLOCK_BUDGET_WINDOW_MS
  return [
    { key: `nav-unlock:${userId}:${categoryId}`, maxAttempts: 5, windowMs },
    { key: `nav-unlock-ip:${clientIp}`, maxAttempts: 20, windowMs },
    ...(sharedSecret ? [{ key: `nav-unlock-default:${userId}:${clientIp}`, maxAttempts: 30, windowMs }] : []),
  ]
}

/**
 * Atomically spends one password-verification attempt before the caller verifies the secret.
 *
 * The UPDATE refuses both an active lock and the attempt beyond the ceiling. Returning no row is
 * therefore a denial, not a budget that was consumed; the caller must not run password verification.
 */
export async function reserveUnlockAttempt(
  db: D1Database,
  userId: string,
  categoryId: string,
  clientIp: string,
  sharedSecret = false,
): Promise<void> {
  const targets = unlockBudgets(userId, categoryId, clientIp, sharedSecret)
  const now = Date.now()
  const sql = `
    INSERT INTO login_attempts (key, fails, last_fail_at, locked_until)
    VALUES (?1, 1, ?2, NULL)
    ON CONFLICT(key) DO UPDATE SET
      fails = CASE WHEN ?2 - last_fail_at >= ?4 THEN 1 ELSE fails + 1 END,
      last_fail_at = ?2,
      locked_until = CASE
        WHEN ?2 - login_attempts.last_fail_at >= ?4 THEN NULL
        WHEN login_attempts.fails + 1 > ?3 THEN ?2 + ?4
        ELSE NULL
      END
    WHERE locked_until IS NULL OR locked_until <= ?2
    RETURNING locked_until`
  await assertAttemptBudget(async () => {
    const results = await db.batch<{ locked_until: number | null }>(targets.map((target) =>
      db.prepare(sql).bind(target.key, now, target.maxAttempts, target.windowMs),
    ))
    const denied = results.some((result) => {
      const lockedUntil = result.results?.[0]?.locked_until
      return !result.results?.length || Boolean(lockedUntil && lockedUntil > now)
    })
    if (denied) throw new ThrottleError(UNLOCK_BUDGET_WINDOW_MS)
  }, 'Too many category password attempts')
}

export async function assertUnlockAllowed(db: D1Database, userId: string, categoryId: string, clientIp: string, sharedSecret = false): Promise<void> {
  await assertAttemptBudget(() => assertNotLocked(db, unlockTargets(userId, categoryId, clientIp, sharedSecret)))
}

export async function recordUnlockFailure(db: D1Database, userId: string, categoryId: string, clientIp: string, sharedSecret = false): Promise<void> {
  await recordLoginFailure(db, unlockTargets(userId, categoryId, clientIp, sharedSecret))
}

export async function clearUnlockFailures(db: D1Database, userId: string, categoryId: string): Promise<void> {
  // Only the folder's own counter resets on success. Clearing the shared IP and default-password
  // buckets here would let one known folder password reset the budget for every other folder.
  await clearLoginFailures(db, [{ key: `nav-unlock:${userId}:${categoryId}`, freeFails: 5 }])
}

export async function verifyCategoryPassword(
  row: Pick<NavCategoryRow, 'password_hash' | 'use_default_password'>,
  input: string,
  defaultPassword: string | undefined,
): Promise<boolean> {
  if (row.use_default_password) {
    if (!defaultPassword) {
      throw new ApiError(503, 'nav_default_password_not_configured', 'The server has no default category password configured')
    }
    return timingSafeEqual(input, defaultPassword)
  }
  if (!row.password_hash) return true
  return verifyPassword(input, row.password_hash)
}

export async function newCategoryPasswordHash(password: string): Promise<string> {
  return hashPassword(password)
}

export function parseUnlockTokens(header: string | undefined): string[] {
  if (!header) return []
  return header
    .split(',')
    .map((token) => token.trim())
    .filter((token) => /^[A-Za-z0-9_-]{43}$/.test(token))
    .slice(0, NAV_LIMITS.unlockTokens)
}

export async function resolveUnlockedCategoryIds(
  db: D1Database,
  userId: string,
  tokens: readonly string[],
): Promise<Set<string>> {
  if (!tokens.length) return new Set()
  const hashes = await Promise.all(tokens.map((token) => sha256Hex(token)))
  const placeholders = hashes.map((_, index) => `?${index + 3}`).join(', ')
  const { results } = await db
    .prepare(`SELECT category_id FROM nav_category_unlocks WHERE user_id = ?1 AND expires_at > ?2 AND token_hash IN (${placeholders})`)
    .bind(userId, Date.now(), ...hashes)
    .all<{ category_id: string }>()
  return new Set(results.map((row) => row.category_id))
}

export async function createCategoryUnlock(
  db: D1Database,
  userId: string,
  categoryId: string,
): Promise<{ token: string; expiresAt: number }> {
  const bytes = new Uint8Array(32)
  crypto.getRandomValues(bytes)
  const token = toBase64Url(bytes)
  const now = Date.now()
  const expiresAt = now + UNLOCK_TTL_MS
  await db.batch([
    db.prepare(`INSERT INTO nav_category_unlocks (user_id, category_id, token_hash, expires_at, created_at)
      VALUES (?1, ?2, ?3, ?4, ?5)`)
      .bind(userId, categoryId, await sha256Hex(token), expiresAt, now),
    db.prepare(`DELETE FROM nav_category_unlocks
      WHERE user_id = ?1 AND category_id = ?2
        AND rowid NOT IN (
          SELECT rowid FROM nav_category_unlocks
           WHERE user_id = ?1 AND category_id = ?2
           ORDER BY created_at DESC, rowid DESC
           LIMIT ?3
        )`)
      .bind(userId, categoryId, NAV_LIMITS.unlockTokens),
  ])
  return { token, expiresAt }
}

export async function clearCategoryUnlocks(db: D1Database, userId: string, categoryId: string): Promise<void> {
  await db.prepare('DELETE FROM nav_category_unlocks WHERE user_id = ?1 AND category_id = ?2').bind(userId, categoryId).run()
}
