import { MAX_ACCOUNTS } from '@shared/development/github/limits'
import type { GithubAccountView } from '@shared/development/github/types'
import type { Env } from '../../env'
import { CryptoUnavailableError, decryptGithubToken, encryptGithubToken } from '../../lib/crypto'
import { ApiError } from '../../lib/errors'
import { newId } from '../../lib/id'
import { fetchGithubUser } from './github-http'

interface AccountRow {
  id: string
  username: string
  avatar_url: string
  token_ciphertext: string
  created_at: number
  updated_at: number
}

export interface GithubAccountRecord extends GithubAccountView {
  tokenCiphertext: string
}

const VIEW_COLUMNS = 'id, username, avatar_url, created_at, updated_at'
const RECORD_COLUMNS = `${VIEW_COLUMNS}, token_ciphertext`

function toView(row: AccountRow): GithubAccountView {
  return {
    id: row.id,
    username: row.username,
    avatarUrl: row.avatar_url,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }
}

function toRecord(row: AccountRow): GithubAccountRecord {
  return {
    ...toView(row),
    tokenCiphertext: row.token_ciphertext,
  }
}

function tokenInvalid(): ApiError {
  return new ApiError(
    400,
    'github_token_invalid',
    'The saved GitHub token could not be read. Add the account again',
  )
}

export async function listAccountViews(db: D1Database, userId: string): Promise<GithubAccountView[]> {
  const { results } = await db
    .prepare(
      `SELECT ${VIEW_COLUMNS} FROM development_github_accounts
        WHERE user_id = ?1
        ORDER BY updated_at DESC`,
    )
    .bind(userId)
    .all<AccountRow>()
  return results.map(toView)
}

export async function listAccountRecords(
  db: D1Database,
  userId: string,
): Promise<GithubAccountRecord[]> {
  const { results } = await db
    .prepare(
      `SELECT ${RECORD_COLUMNS} FROM development_github_accounts
        WHERE user_id = ?1
        ORDER BY updated_at DESC`,
    )
    .bind(userId)
    .all<AccountRow>()
  return results.map(toRecord)
}

export async function findAccountById(
  db: D1Database,
  userId: string,
  id: string,
): Promise<GithubAccountRecord | null> {
  const row = await db
    .prepare(
      `SELECT ${RECORD_COLUMNS} FROM development_github_accounts WHERE user_id = ?1 AND id = ?2`,
    )
    .bind(userId, id)
    .first<AccountRow>()
  return row ? toRecord(row) : null
}

export async function findAccountByUsername(
  db: D1Database,
  userId: string,
  username: string,
): Promise<GithubAccountRecord | null> {
  const row = await db
    .prepare(
      `SELECT ${RECORD_COLUMNS} FROM development_github_accounts
        WHERE user_id = ?1 AND username = ?2 COLLATE NOCASE`,
    )
    .bind(userId, username)
    .first<AccountRow>()
  return row ? toRecord(row) : null
}

export async function countAccounts(db: D1Database, userId: string): Promise<number> {
  const row = await db
    .prepare('SELECT COUNT(*) AS count FROM development_github_accounts WHERE user_id = ?1')
    .bind(userId)
    .first<{ count: number }>()
  return Number(row?.count ?? 0)
}

export async function addGithubAccount(
  env: Env,
  db: D1Database,
  userId: string,
  token: string,
): Promise<GithubAccountView> {
  const trimmed = token.trim()
  if (!trimmed) throw new ApiError(400, 'github_token_required', 'A GitHub token is required')
  const user = await fetchGithubUser(trimmed)
  const existing = await findAccountByUsername(db, userId, user.login)
  const id = existing?.id ?? newId()
  let ciphertext = await encryptGithubToken(env, id, trimmed)
  const now = Date.now()
  const result = await db
    .prepare(
      `INSERT INTO development_github_accounts
         (user_id, id, username, avatar_url, token_ciphertext, created_at, updated_at)
       SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?7
       WHERE (SELECT COUNT(*) FROM development_github_accounts WHERE user_id = ?1) < ${MAX_ACCOUNTS}
          OR EXISTS (SELECT 1 FROM development_github_accounts WHERE user_id = ?1 AND username = ?3)
       ON CONFLICT (user_id, username) DO UPDATE SET
         avatar_url = excluded.avatar_url,
         token_ciphertext = excluded.token_ciphertext,
         updated_at = excluded.updated_at`,
    )
    .bind(userId, id, user.login, user.avatarUrl, ciphertext, existing?.createdAt ?? now, now)
    .run()
  if (result.meta.changes === 0) throw ApiError.badRequest(`GitHub accounts are limited to ${MAX_ACCOUNTS} per account`)
  const saved = await findAccountByUsername(db, userId, user.login)
  if (!saved) throw ApiError.badRequest(`GitHub accounts are limited to ${MAX_ACCOUNTS} per account`)
  if (saved.id !== id) {
    ciphertext = await encryptGithubToken(env, saved.id, trimmed)
    await db
      .prepare('UPDATE development_github_accounts SET token_ciphertext = ?3, updated_at = ?4 WHERE user_id = ?1 AND id = ?2')
      .bind(userId, saved.id, ciphertext, now)
      .run()
  }
  return {
    ...toView({ ...saved, avatar_url: user.avatarUrl, token_ciphertext: ciphertext, created_at: saved.createdAt, updated_at: now }),
    ...(user.scopes === null ? {} : { gistScope: user.scopes.includes('gist') }),
  }
}

export async function deleteGithubAccount(
  db: D1Database,
  userId: string,
  id: string,
): Promise<boolean> {
  const result = await db
    .prepare('DELETE FROM development_github_accounts WHERE user_id = ?1 AND id = ?2')
    .bind(userId, id)
    .run()
  return (result.meta.changes ?? 0) > 0
}

export async function decryptAccountToken(
  env: Env,
  record: GithubAccountRecord,
): Promise<string | null> {
  try {
    return await decryptGithubToken(env, record.id, record.tokenCiphertext)
  } catch (error) {
    if (error instanceof CryptoUnavailableError) throw error
    console.warn('[inkstone] Opening a development github account token failed:', error)
    return null
  }
}

export interface EffectiveGithubAccount {
  record: GithubAccountRecord
  token: string
}

export async function effectiveGithubAccount(
  env: Env,
  db: D1Database,
  userId: string,
  accountId?: string,
): Promise<EffectiveGithubAccount | null> {
  if (accountId) {
    const record = await findAccountById(db, userId, accountId)
    if (!record) {
      throw new ApiError(404, 'github_not_found', 'The GitHub account was not found')
    }
    const token = await decryptAccountToken(env, record)
    if (!token) throw tokenInvalid()
    return { record, token }
  }
  const records = await listAccountRecords(db, userId)
  for (const record of records) {
    const token = await decryptAccountToken(env, record)
    if (token) return { record, token }
  }
  if (records.length > 0) throw tokenInvalid()
  return null
}

export async function effectiveGithubToken(
  env: Env,
  db: D1Database,
  userId: string,
  accountId?: string,
): Promise<string | null> {
  return (await effectiveGithubAccount(env, db, userId, accountId))?.token ?? null
}

export async function githubTokenForUsername(
  env: Env,
  db: D1Database,
  userId: string,
  username: string,
): Promise<string | null> {
  const record = await findAccountByUsername(db, userId, username)
  if (!record) return null
  return await decryptAccountToken(env, record)
}
