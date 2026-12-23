/** Shared guards, budgets and ownership helpers for password manager routes. */
import type { Context } from 'hono'
import type { z } from 'zod'
import type { ConfirmAction, PasswordBackupData, PasswordBackupRecord, PasswordBackupSummary } from '@shared/tools/password/types'
import type { AppBindings } from '../env'
import { ApiError } from '../lib/errors'
import { assertAttemptBudget, consumeAttemptBudget } from '../lib/throttle'
import { PasswordStore } from '../tools/password/store'
import { reauthRequired, verifyConfirmToken } from '../tools/password/confirm'

export function getUserId(c: Context<AppBindings>): string {
  const user = c.get('user')
  const userId = user?.id || c.get('userId')
  if (!userId) {
    throw ApiError.unauthenticated()
  }
  return userId
}

export function getStore(c: Context<AppBindings>): PasswordStore {
  return new PasswordStore(c.env.DB, getUserId(c))
}

/**
 * Runs work after the response has gone out. The platform hands every real request an execution
 * context, but a bare Hono instance in a test does not; there the work still runs rather than
 * turning a successful request into a 500.
 */
export function afterResponse(c: Context<AppBindings>, task: Promise<unknown>): void {
  try {
    c.executionCtx.waitUntil(task)
  } catch {
    void task
  }
}

export async function parseBody<T>(c: Context<AppBindings>, schema: z.ZodType<T>): Promise<T> {
  let raw: unknown
  try {
    raw = await c.req.json()
  } catch {
    throw ApiError.badRequest('Invalid JSON body')
  }
  const result = schema.safeParse(raw)
  if (!result.success) {
    const issue = result.error.issues[0]
    const message = issue ? `${issue.path.join('.')}: ${issue.message}` : 'Validation failed'
    throw ApiError.badRequest(message)
  }
  return result.data
}

/**
 * Destructive routes require a token minted by `/vault/re-auth` seconds earlier. A session alone is
 * not enough: it lasts for months and would otherwise let a borrowed browser wipe or replace a vault
 * without knowing the master password.
 */
export async function requireDangerousConfirm(
  c: Context<AppBindings>,
  action: ConfirmAction,
  targetId = '',
): Promise<void> {
  const store = getStore(c)
  const vault = await store.getVault()
  if (!vault) {
    throw ApiError.badRequest('Vault is not initialized')
  }
  try {
    const payload = await verifyConfirmToken(
      vault.masterHash,
      getUserId(c),
      c.req.header('X-Inkstone-Confirm'),
      action,
      targetId,
    )
    const consumed = await store.consumeConfirmNonce(payload.jti, payload.exp)
    if (!consumed) throw reauthRequired()
  } catch (error) {
    await audit(c, 'confirm_rejected', { path: new URL(c.req.url).pathname })
    throw error
  }
}

// ---------------------------------------------------------------- Vault
/**
 * Master-password guesses are spent from one budget per user, the same ladder login uses. Before
 * this existed the check lived in the browser: a 6-character password was verified by whether a
 * CBC padding check happened to pass, with no rate limit and nothing to log.
 */
const UNLOCK_WINDOW_MS = 10 * 60 * 1000
export const MAX_BACKUP_BYTES = 25 * 1024 * 1024
const BACKUP_BUDGET = { maxAttempts: 30, windowMs: 10 * 60 * 1000, lockMs: 10 * 60 * 1000 }

export async function spendBackupBudget(c: Context<AppBindings>, action: string): Promise<void> {
  const key = `password-backup:${getUserId(c)}:${action}`
  await assertAttemptBudget(
    () =>
      consumeAttemptBudget(c.env.DB, [
        { key, ...BACKUP_BUDGET },
      ]),
    'Too many backup operations',
  )
}

export async function spendFaviconBudget(c: Context<AppBindings>): Promise<void> {
  const key = `password-favicon:${getUserId(c)}`
  await assertAttemptBudget(
    () =>
      consumeAttemptBudget(c.env.DB, [
        { key, maxAttempts: 120, windowMs: UNLOCK_WINDOW_MS, lockMs: UNLOCK_WINDOW_MS },
      ]),
    'Too many favicon requests',
  )
}

/**
 * Breach lookups are cheap for us but not for HIBP, and one account walking a 10,000-row vault would
 * send one request per distinct prefix. The key deliberately holds only the account id; the prefix is
 * never part of anything written down.
 */
export async function spendBreachBudget(c: Context<AppBindings>): Promise<void> {
  const key = `password-hibp:${getUserId(c)}`
  await assertAttemptBudget(
    () =>
      consumeAttemptBudget(c.env.DB, [
        { key, maxAttempts: 60, windowMs: UNLOCK_WINDOW_MS, lockMs: UNLOCK_WINDOW_MS },
      ]),
    'Too many breach lookups',
  )
}

export async function spendUnlockBudget(c: Context<AppBindings>): Promise<string> {
  const key = `password-unlock:${getUserId(c)}`
  await assertAttemptBudget(
    () =>
      consumeAttemptBudget(c.env.DB, [
        { key, maxAttempts: 10, windowMs: UNLOCK_WINDOW_MS, lockMs: UNLOCK_WINDOW_MS },
      ]),
    'Too many master password attempts',
  )
  return key
}

export function wrongMasterPassword(): ApiError {
  return new ApiError(401, 'wrong_password', 'Master password is incorrect')
}

/**
 * A backup is a foreign document even when this server wrote it. The envelope names the format and
 * its major version; a file from an unknown format is refused before a single row is replaced.
 */
const BACKUP_FORMATS = new Set(['inkstone_password_backup', 'upassword_backup'])

/** Current backup schema revision; `_backup_info.schemaVersion` above this is refused. */
export const CURRENT_BACKUP_SCHEMA_VERSION = 2

export function assertBackupMetadata(backup: PasswordBackupData): void {
  const info = backup._backup_info
  if (!info || typeof info !== 'object' || typeof info.type !== 'string') {
    throw ApiError.badRequest('Backup is missing its format information')
  }
  if (!BACKUP_FORMATS.has(info.type)) {
    throw ApiError.badRequest(`Unsupported backup format: ${info.type}`)
  }
  if (typeof info.version !== 'string' || !/^1\./.test(info.version)) {
    throw new ApiError(400, 'unsupported_backup_version', `Unsupported backup version: ${String(info.version)}`)
  }
  if (info.schemaVersion !== undefined) {
    if (
      !Number.isInteger(info.schemaVersion) ||
      info.schemaVersion < 1 ||
      info.schemaVersion > CURRENT_BACKUP_SCHEMA_VERSION
    ) {
      throw new ApiError(
        400,
        'unsupported_backup_version',
        `Unsupported backup schema version: ${String(info.schemaVersion)}`,
      )
    }
  }
  if (info.complete !== undefined && typeof info.complete !== 'boolean') {
    throw ApiError.badRequest('Backup completeness flag is invalid')
  }
  if (info.complete === false) {
    throw ApiError.badRequest('Backup is marked incomplete and cannot be restored')
  }
  if (info.accountCount !== undefined) {
    if (!Number.isInteger(info.accountCount) || info.accountCount < 0) {
      throw ApiError.badRequest('Backup accountCount is invalid')
    }
    const rows = Array.isArray(backup.data?.accounts) ? backup.data.accounts.length : 0
    if (rows !== info.accountCount) {
      throw ApiError.badRequest(
        `Backup is incomplete: metadata expects ${info.accountCount} accounts but the file holds ${rows}`,
      )
    }
  }
}

export function toBackupSummary(record: PasswordBackupRecord): PasswordBackupSummary {
  return {
    id: record.id,
    filename: record.filename,
    size: record.size,
    type: record.type,
    createdAt: record.createdAt,
  }
}

/**
 * Refuses a snapshot written under a different master key, and one that predates key binding
 * entirely: a snapshot without a salt cannot prove which key it needs, so restoring it could fill
 * the vault with rows the current key cannot open.
 *
 * A snapshot is only ciphertext: restoring one taken before a password change replaces every row
 * with values the current key cannot open. The salt is not a secret.
 */
export function assertBackupMatchesVault(backup: PasswordBackupData, vaultKdfSalt: string): void {
  const backupSalt = backup._backup_info?.kdfSalt
  if (!backupSalt) {
    throw new ApiError(
      400,
      'backup_salt_missing',
      'This backup predates key binding and cannot be safely restored; export a fresh backup instead',
    )
  }
  if (!vaultKdfSalt || backupSalt === vaultKdfSalt) return
  throw new ApiError(
    409,
    'backup_key_mismatch',
    'This backup was sealed with a different master password and cannot be opened by the current one',
  )
}

/**
 * Records one sensitive operation twice: a structured console line for the deployment log and a row
 * the reader can query from the UI. Only ids, counts and outcomes — never a password, a secret or a
 * ciphertext body. A failed insert must not fail the operation it describes, so it is best effort.
 */
export async function audit(
  c: Context<AppBindings>,
  action: string,
  detail: Record<string, unknown> = {},
): Promise<void> {
  const userId = getUserId(c)
  console.log(JSON.stringify({ scope: 'password-audit', action, userId, at: Date.now(), ...detail }))
  try {
    await getStore(c).recordAudit(action, detail)
  } catch (error) {
    console.warn('password: audit row not written', action, error)
  }
}
