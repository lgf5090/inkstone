/**
 * Music settings and the Netease account row, including cookie and status bookkeeping.
 *
 * Each function takes the owning `MusicStore` as its first argument; the facade methods in
 * `store.ts` delegate here so database access stays scoped to the store's `user_id`.
 */
import type { MusicStoreContract as MusicStore } from '../store-contract'
import type { MusicAccount, MusicSettings } from '@shared/music/model'
import { MUSIC_LIMITS } from '@shared/music/constants'
import { utf8ByteLength } from '@shared/text-utils'
import { ApiError } from '../../lib/errors'
import { normalizeMusicSettings } from '../settings'
import { logger } from '../../lib/logger'
import { parseStoredObject, toAccount } from '../store-shared'
import type { MusicAccountInput } from '../store-shared'

export async function getSettings(store: MusicStore): Promise<MusicSettings | null> {
  const row = await store.db.prepare(
    `SELECT settings FROM music_setting WHERE user_id = ?1`,
  ).bind(store.userId).first<{ settings: string }>()
  if (!row) return null
  try {
    return normalizeMusicSettings(parseStoredObject<MusicSettings>(row.settings, 'music settings'))
  } catch (error) {
    // One hand-edited or half-written row must not make settings, backups and the cloud routes
    // fail together; defaults are the same state a fresh account starts from.
    logger.warn('music/store', '[inkstone] Music settings could not be read; using defaults:', error)
    return null
  }
}

export async function getSettingsUpdatedAt(store: MusicStore): Promise<number | null> {
  const row = await store.db.prepare(
    `SELECT updated_at FROM music_setting WHERE user_id = ?1`,
  ).bind(store.userId).first<{ updated_at: number }>()
  return row?.updated_at ?? null
}

export async function saveSettings(
  store: MusicStore,
  settings: MusicSettings,
  expectedUpdatedAt?: number,
): Promise<MusicSettings> {
  const json = JSON.stringify(settings)
  if (utf8ByteLength(json) > MUSIC_LIMITS.settingsMaxBytes) {
    throw ApiError.tooLarge(`Music settings exceed the ${MUSIC_LIMITS.settingsMaxBytes / 1024} KB limit`)
  }
  const now = Math.max(Date.now(), (expectedUpdatedAt ?? 0) + 1)
  if (expectedUpdatedAt !== undefined) {
    const result = await store.db.prepare(
      `UPDATE music_setting SET settings = ?3, updated_at = ?4 WHERE user_id = ?1 AND updated_at = ?2`,
    ).bind(store.userId, expectedUpdatedAt, json, now).run()
    if (!(result.meta.changes ?? 0)) {
      const exists = await store.db.prepare(`SELECT 1 AS hit FROM music_setting WHERE user_id = ?1`)
        .bind(store.userId).first<{ hit: number }>()
      if (exists) throw new ApiError(409, 'conflict', 'The music settings changed since they were loaded')
      await store.db.prepare(
        `INSERT INTO music_setting (user_id, settings, updated_at) VALUES (?1, ?2, ?3)`,
      ).bind(store.userId, json, now).run()
    }
    return settings
  }
  await store.db.prepare(
    `INSERT INTO music_setting (user_id, settings, updated_at) VALUES (?1, ?2, ?3)
     ON CONFLICT(user_id) DO UPDATE SET settings = excluded.settings, updated_at = excluded.updated_at`,
  ).bind(store.userId, json, now).run()
  return settings
}

export async function getAccount(store: MusicStore, provider: MusicAccount['provider'] = 'netease'): Promise<MusicAccount | null> {
  const row = await store.accountRow(provider)
  return row ? toAccount(row) : null
}

export async function getAccountCookie(store: MusicStore, provider: MusicAccount['provider'] = 'netease'): Promise<string | null> {
  const row = await store.db.prepare(
    `SELECT cookie_ciphertext FROM music_account WHERE user_id = ?1 AND provider = ?2`,
  ).bind(store.userId, provider).first<{ cookie_ciphertext: string }>()
  return row?.cookie_ciphertext || null
}

export async function saveAccount(store: MusicStore, input: MusicAccountInput): Promise<MusicAccount> {
  const provider = input.provider ?? 'netease'
  const cookie = input.cookieCiphertext === undefined ? null : input.cookieCiphertext
  const status = input.status ?? null
  const now = Date.now()
  await store.db.prepare(
    `INSERT INTO music_account
       (user_id, provider, account_id, nickname, avatar_url, cookie_ciphertext, status, updated_at)
     VALUES (?1, ?2, ?3, ?4, ?5, COALESCE(?6, ''), COALESCE(?7, 'connected'), ?8)
     ON CONFLICT(user_id, provider) DO UPDATE SET
       account_id = excluded.account_id,
       nickname = excluded.nickname,
       avatar_url = excluded.avatar_url,
       cookie_ciphertext = COALESCE(?6, music_account.cookie_ciphertext),
       status = COALESCE(?7, music_account.status),
       updated_at = excluded.updated_at`,
  ).bind(
    store.userId,
    provider,
    input.accountId,
    input.nickname,
    input.avatarUrl,
    cookie,
    status,
    now,
  ).run()
  const saved = await store.getAccount(provider)
  if (!saved) throw new Error('music_account_upsert_failed')
  return saved
}

export async function markAccountStatus(store: MusicStore, 
  status: MusicAccount['status'],
  provider: MusicAccount['provider'] = 'netease',
): Promise<boolean> {
  const result = await store.db.prepare(
    `UPDATE music_account SET status = ?3, updated_at = ?4 WHERE user_id = ?1 AND provider = ?2`,
  ).bind(store.userId, provider, status, Date.now()).run()
  return (result.meta.changes ?? 0) > 0
}

export async function deleteAccount(store: MusicStore, provider: MusicAccount['provider'] = 'netease'): Promise<boolean> {
  const result = await store.db.prepare(
    `DELETE FROM music_account WHERE user_id = ?1 AND provider = ?2`,
  ).bind(store.userId, provider).run()
  return (result.meta.changes ?? 0) > 0
}
