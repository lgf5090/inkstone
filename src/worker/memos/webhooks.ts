import {
  MEMO_WEBHOOK_MAX_BYTES,
  MEMO_WEBHOOK_MAX_ATTEMPTS,
  MEMO_WEBHOOK_RETENTION_SECONDS,
  MEMO_WEBHOOK_SECRET_PREFIX,
  MEMO_WEBHOOK_TIMEOUT_MS,
} from '@shared/memos/constants'
import type {
  Memo,
  MemoWebhook,
  MemoWebhookCreateResult,
} from '@shared/memos/types'
import type { PublicUser } from '@shared/types'
import type { Env } from '../env'
import { decryptMemoWebhookSecret, encryptMemoWebhookSecret } from '../lib/crypto'
import { fromBase64Url, toBase64, toBase64Url, utf8 } from '../lib/encoding'
import { ApiError } from '../lib/errors'
import { newId } from '../lib/id'
import { checkTarget, outbound } from '../lib/outbound'
import { loadUser, publicUser } from '../lib/session-info'

export const MEMO_WEBHOOK_TITLE_MAX_LENGTH = 120
export const MEMO_WEBHOOK_URL_MAX_LENGTH = 2048
export const MEMO_WEBHOOK_ACTIVITY_TYPES = [
  'memos.memo.created',
  'memos.memo.updated',
  'memos.memo.deleted',
  'memos.memo.comment.created',
] as const

export type MemoWebhookActivityType = (typeof MEMO_WEBHOOK_ACTIVITY_TYPES)[number]

export interface MemoWebhookFields {
  title?: unknown
  url?: unknown
}

export interface MemoWebhookPayload {
  url: string
  activityType: MemoWebhookActivityType
  creator: PublicUser
  memo: Memo
}

interface WebhookRow {
  id: string
  title: string
  url: string
  secret_ciphertext: string
  created_at: number
  updated_at: number
}

interface DeliveryRow {
  id: string
  webhook_id: string
  activity_type: string
  payload: string
  message_id: string
  attempts: number
  next_attempt_at: number
  status: string
  last_error: string
  claim_token: string
  lease_until: number
  created_at: number
  url: string | null
  secret_ciphertext: string | null
}

const WEBHOOK_COLUMNS = 'id, title, url, secret_ciphertext, created_at, updated_at'
const MAX_WEBHOOK_ID_ATTEMPTS = 5
const SECRET_BYTES = 32
const SIGNATURE_VERSION = 'v1'
const MESSAGE_ID_BYTES = 16

function nowSeconds(): number {
  return Math.floor(Date.now() / 1000)
}

function toWebhook(row: WebhookRow): MemoWebhook {
  return {
    id: row.id,
    title: row.title,
    url: row.url,
    signingSecretSet: Boolean(row.secret_ciphertext),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }
}

function webhookTitle(value: unknown): string {
  if (value === undefined || value === null) throw ApiError.badRequest('Webhook title is required')
  if (typeof value !== 'string') throw ApiError.badRequest('Webhook title must be a string')
  const title = value.trim()
  if (!title) throw ApiError.badRequest('Webhook title cannot be empty')
  if (title.length > MEMO_WEBHOOK_TITLE_MAX_LENGTH) {
    throw ApiError.badRequest(`Webhook title cannot exceed ${MEMO_WEBHOOK_TITLE_MAX_LENGTH} characters`)
  }
  return title
}

function webhookUrl(value: unknown): string {
  if (value === undefined || value === null) throw ApiError.badRequest('Webhook URL is required')
  if (typeof value !== 'string') throw ApiError.badRequest('Webhook URL must be a string')
  const raw = value.trim()
  if (!raw) throw ApiError.badRequest('Webhook URL cannot be empty')
  if (raw.length > MEMO_WEBHOOK_URL_MAX_LENGTH) {
    throw ApiError.badRequest(`Webhook URL cannot exceed ${MEMO_WEBHOOK_URL_MAX_LENGTH} characters`)
  }
  const target = checkTarget(raw)
  if (!target.url) throw ApiError.badRequest(`Webhook URL: ${target.error}`)
  if (target.url.protocol !== 'https:') {
    throw ApiError.badRequest('Webhook URL must use HTTPS')
  }
  return target.url.toString()
}

function createSecret(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(SECRET_BYTES))
  return `${MEMO_WEBHOOK_SECRET_PREFIX}${toBase64Url(bytes)}`
}

async function listWebhookRows(db: D1Database, userId: string): Promise<WebhookRow[]> {
  const { results } = await db
    .prepare(
      `SELECT ${WEBHOOK_COLUMNS}
         FROM memos_webhooks
        WHERE user_id = ?1
        ORDER BY created_at DESC, id DESC`,
    )
    .bind(userId)
    .all<WebhookRow>()
  return results
}

async function loadWebhookRow(
  db: D1Database,
  userId: string,
  id: string,
): Promise<WebhookRow | null> {
  return db
    .prepare(
      `SELECT ${WEBHOOK_COLUMNS}
         FROM memos_webhooks
        WHERE id = ?1 AND user_id = ?2`,
    )
    .bind(id, userId)
    .first<WebhookRow>()
}

export async function listMemoWebhooks(db: D1Database, userId: string): Promise<MemoWebhook[]> {
  return (await listWebhookRows(db, userId)).map(toWebhook)
}

export async function createMemoWebhook(
  env: Env,
  userId: string,
  input: MemoWebhookFields,
): Promise<MemoWebhookCreateResult> {
  const title = webhookTitle(input.title)
  const url = webhookUrl(input.url)
  const now = nowSeconds()

  for (let attempt = 0; attempt < MAX_WEBHOOK_ID_ATTEMPTS; attempt++) {
    const id = newId()
    const signingSecret = createSecret()
    const secretCiphertext = await encryptMemoWebhookSecret(env, id, signingSecret)
    const { meta } = await env.DB
      .prepare(
        `INSERT OR IGNORE INTO memos_webhooks
           (id, user_id, title, url, secret_ciphertext, created_at, updated_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?6)`,
      )
      .bind(id, userId, title, url, secretCiphertext, now)
      .run()
    if (meta.changes > 0) {
      return {
        webhook: { id, title, url, signingSecretSet: true, createdAt: now, updatedAt: now },
        signingSecret,
      }
    }
  }
  throw ApiError.conflict('Could not allocate a webhook id. Try again')
}

export async function updateMemoWebhook(
  db: D1Database,
  userId: string,
  id: string,
  input: MemoWebhookFields,
): Promise<MemoWebhook | null> {
  const current = await loadWebhookRow(db, userId, id)
  if (!current) return null
  if (input.title === undefined && input.url === undefined) return toWebhook(current)

  const title = input.title === undefined ? current.title : webhookTitle(input.title)
  const url = input.url === undefined ? current.url : webhookUrl(input.url)
  const row = await db
    .prepare(
      `UPDATE memos_webhooks
          SET title = ?3, url = ?4, updated_at = MAX(?5, updated_at + 1)
        WHERE id = ?1 AND user_id = ?2
        RETURNING ${WEBHOOK_COLUMNS}`,
    )
    .bind(id, userId, title, url, nowSeconds())
    .first<WebhookRow>()
  return row ? toWebhook(row) : null
}

export async function deleteMemoWebhook(
  db: D1Database,
  userId: string,
  id: string,
): Promise<boolean> {
  const { meta } = await db
    .prepare('DELETE FROM memos_webhooks WHERE id = ?1 AND user_id = ?2')
    .bind(id, userId)
    .run()
  if (meta.changes > 0) {
    await db.prepare('DELETE FROM memos_webhook_deliveries WHERE webhook_id = ?1 AND user_id = ?2')
      .bind(id, userId)
      .run()
  }
  return meta.changes > 0
}

export async function regenerateMemoWebhookSecret(
  env: Env,
  userId: string,
  id: string,
): Promise<MemoWebhookCreateResult | null> {
  if (!(await loadWebhookRow(env.DB, userId, id))) return null
  const signingSecret = createSecret()
  const secretCiphertext = await encryptMemoWebhookSecret(env, id, signingSecret)
  const row = await env.DB
    .prepare(
      `UPDATE memos_webhooks
          SET secret_ciphertext = ?3, updated_at = MAX(?4, updated_at + 1)
        WHERE id = ?1 AND user_id = ?2
        RETURNING ${WEBHOOK_COLUMNS}`,
    )
    .bind(id, userId, secretCiphertext, nowSeconds())
    .first<WebhookRow>()
  return row ? { webhook: toWebhook(row), signingSecret } : null
}

/**
 * Standard Webhooks signs `id.timestamp.body` with the decoded secret, and the versioned prefix is what
 * lets a receiver tell which scheme produced the value. The body is the JSON exactly as sent, so a
 * re-serialised copy at the receiver would not verify.
 */
async function signMemoWebhook(
  secret: string,
  messageId: string,
  timestamp: number,
  body: string,
): Promise<string> {
  const keyBytes = fromBase64Url(secret.slice(MEMO_WEBHOOK_SECRET_PREFIX.length))
  const key = await crypto.subtle.importKey(
    'raw',
    keyBytes as BufferSource,
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  )
  const signature = await crypto.subtle.sign(
    'HMAC',
    key,
    utf8(`${messageId}.${timestamp}.${body}`) as BufferSource,
  )
  return `${SIGNATURE_VERSION},${toBase64(signature)}`
}

function memoPageUrl(origin: string, memoId: string): string {
  return `${origin.replace(/\/+$/, '')}/memos/m/${memoId}`
}

async function deliverMemoWebhook(env: Env, deliveryId: string, now: number): Promise<boolean> {
  const claimToken = toBase64Url(crypto.getRandomValues(new Uint8Array(16)))
  const claimed = await env.DB.prepare(
    `UPDATE memos_webhook_deliveries
        SET claim_token = ?2, lease_until = ?3
      WHERE id = ?1 AND status = 'pending' AND next_attempt_at <= ?4
        AND (claim_token = '' OR lease_until <= ?4)
      RETURNING id`,
  )
    .bind(deliveryId, claimToken, now + 60, now)
    .first<{ id: string }>()
  if (!claimed) return false
  const row = await env.DB.prepare(
    `SELECT d.*, w.url, w.secret_ciphertext
       FROM memos_webhook_deliveries d
       LEFT JOIN memos_webhooks w ON w.id = d.webhook_id AND w.user_id = d.user_id
      WHERE d.id = ?1`,
  )
    .bind(deliveryId)
    .first<DeliveryRow>()
  if (!row) return false

  let error = ''
  if (!row.url || !row.secret_ciphertext) {
    error = 'Webhook is no longer active'
  } else {
    const target = checkTarget(row.url)
    if (!target.url || target.url.protocol !== 'https:') {
      error = 'Webhook target is not reachable'
    } else {
      try {
        const secret = await decryptMemoWebhookSecret(env, row.webhook_id, row.secret_ciphertext)
        if (!secret) throw new Error('Webhook signing secret is unavailable')
        const timestamp = now
        const signature = await signMemoWebhook(secret, row.message_id, timestamp, row.payload)
        const response = await outbound(row.url, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            'user-agent': 'Inkstone-Memos-Webhook/1',
            'webhook-id': row.message_id,
            'webhook-timestamp': String(timestamp),
            'webhook-signature': signature,
          },
          body: row.payload,
          timeoutMs: MEMO_WEBHOOK_TIMEOUT_MS,
          maxBytes: MEMO_WEBHOOK_MAX_BYTES,
        })
        error = response.ok ? '' : String(response.status || response.error || 'Webhook delivery failed')
      } catch (cause) {
        error = cause instanceof Error ? cause.message : String(cause)
      }
    }
  }

  const attempts = row.attempts + 1
  const status = !error ? 'delivered' : attempts >= MEMO_WEBHOOK_MAX_ATTEMPTS ? 'failed' : 'pending'
  const retryDelay = Math.min(6 * 60 * 60, 30 * 2 ** attempts)
  await env.DB.prepare(
    `UPDATE memos_webhook_deliveries
        SET attempts = ?1, status = ?2, last_error = ?3, next_attempt_at = ?4,
            claim_token = '', lease_until = 0
      WHERE id = ?5 AND claim_token = ?6 AND status = 'pending'`,
  )
    .bind(attempts, status, error.slice(0, 240), now + retryDelay, deliveryId, claimToken)
    .run()
  if (error) console.warn(`[inkstone] Memo webhook ${row.webhook_id} delivery failed: ${error}`)
  return true
}

export async function drainMemoWebhookDeliveries(
  db: D1Database,
  env: Env,
  now: number,
  limit = 20,
): Promise<number> {
  const { results } = await db
    .prepare(
      `SELECT id FROM memos_webhook_deliveries
        WHERE status = 'pending' AND next_attempt_at <= ?1
          AND (claim_token = '' OR lease_until <= ?1)
        ORDER BY next_attempt_at, id LIMIT ?2`,
    )
    .bind(now, Math.max(1, Math.min(100, limit)))
    .all<{ id: string }>()
  let processed = 0
  for (const row of results) {
    try {
      if (await deliverMemoWebhook(env, row.id, now)) processed += 1
    } catch (cause) {
      console.warn('[inkstone] memo webhook drain failed:', cause instanceof Error ? cause.message : cause)
    }
  }
  await db.prepare("DELETE FROM memos_webhook_deliveries WHERE status IN ('delivered', 'failed') AND created_at < ?1")
    .bind(now - MEMO_WEBHOOK_RETENTION_SECONDS)
    .run()
  return processed
}

export async function listMemoWebhookDeliveries(
  db: D1Database,
  userId: string,
  webhookId: string,
): Promise<Array<{ id: string; activityType: string; status: string; attempts: number; lastError: string; createdAt: number }>> {
  const { results } = await db
    .prepare(
      `SELECT id, activity_type, status, attempts, last_error, created_at
         FROM memos_webhook_deliveries
        WHERE user_id = ?1 AND webhook_id = ?2
        ORDER BY created_at DESC, id DESC LIMIT 50`,
    )
    .bind(userId, webhookId)
    .all<{ id: string; activity_type: string; status: string; attempts: number; last_error: string; created_at: number }>()
  return results.map((row) => ({
    id: row.id,
    activityType: row.activity_type,
    status: row.status,
    attempts: row.attempts,
    lastError: row.last_error,
    createdAt: row.created_at,
  }))
}

export async function retryMemoWebhookDelivery(
  db: D1Database,
  userId: string,
  webhookId: string,
  deliveryId: string,
): Promise<boolean> {
  const { meta } = await db
    .prepare(
      `UPDATE memos_webhook_deliveries
          SET status = 'pending', attempts = 0, next_attempt_at = ?3, last_error = '',
              claim_token = '', lease_until = 0
        WHERE id = ?1 AND user_id = ?2 AND webhook_id = ?4 AND status = 'failed'`,
    )
    .bind(deliveryId, userId, nowSeconds(), webhookId)
    .run()
  return meta.changes > 0
}

export interface MemoWebhookEvent {
  activityType: MemoWebhookActivityType
  memo: Memo
}

// A batch route can emit dozens of activities at once. Draining every delivery inline would spend
// three D1 queries per delivery and hit the request budget, so only a few are attempted here and the
// scheduled drain picks up the rest.
const MEMO_WEBHOOK_INLINE_DRAIN_LIMIT = 4
const MEMO_WEBHOOK_INSERT_CHUNK = 80

/** Deliver memo activities to every webhook the account owns in as few D1 queries as possible. */
export async function dispatchMemoWebhookEvents(
  env: Env,
  userId: string,
  events: readonly MemoWebhookEvent[],
  origin: string,
): Promise<void> {
  if (!events.length) return
  try {
    const rows = await listWebhookRows(env.DB, userId)
    if (!rows.length) return
    const user = await loadUser(env, userId)
    if (!user) {
      console.warn(`[inkstone] Memo webhooks for user ${userId} were skipped: the account is gone`)
      return
    }
    const creator = publicUser(user)
    const now = nowSeconds()
    const statements: D1PreparedStatement[] = []
    for (const event of events) {
      const payload: MemoWebhookPayload = {
        url: memoPageUrl(origin, event.memo.id),
        activityType: event.activityType,
        creator,
        memo: event.memo,
      }
      const body = JSON.stringify(payload)
      for (const row of rows) {
        statements.push(
          env.DB.prepare(
            `INSERT INTO memos_webhook_deliveries
               (id, user_id, webhook_id, activity_type, payload, message_id, attempts,
                next_attempt_at, status, last_error, claim_token, lease_until, created_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, 0, ?7, 'pending', '', '', 0, ?7)`,
          ).bind(
            newId(),
            userId,
            row.id,
            event.activityType,
            body,
            `msg_${toBase64Url(crypto.getRandomValues(new Uint8Array(MESSAGE_ID_BYTES)))}`,
            now,
          ),
        )
      }
    }
    for (let offset = 0; offset < statements.length; offset += MEMO_WEBHOOK_INSERT_CHUNK) {
      await env.DB.batch(statements.slice(offset, offset + MEMO_WEBHOOK_INSERT_CHUNK))
    }
    const deliveryCount = rows.length * events.length
    await drainMemoWebhookDeliveries(
      env.DB,
      env,
      now,
      Math.min(deliveryCount, MEMO_WEBHOOK_INLINE_DRAIN_LIMIT),
    )
  } catch (error) {
    console.warn(`[inkstone] Memo webhooks for user ${userId} could not be dispatched:`, error)
  }
}

/** Deliver one memo activity to every webhook the account owns. */
export async function dispatchMemoWebhookEvent(
  env: Env,
  userId: string,
  activityType: MemoWebhookActivityType,
  memo: Memo,
  origin: string,
): Promise<void> {
  await dispatchMemoWebhookEvents(env, userId, [{ activityType, memo }], origin)
}
