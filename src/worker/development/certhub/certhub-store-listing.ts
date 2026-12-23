/** Cert hub list query, event, and settings methods. */
import { fromBase64Url, toBase64Url, utf8 } from '../../lib/encoding'
import { ApiError } from '../../lib/errors'
import { newId } from '../../lib/id'
import type { CerthubCa, CerthubChallengeMode, CerthubConfigView, CerthubEventLevel, CerthubEventView, CerthubKeyAlgorithm, CerthubOrderSort, CerthubOrderSource, CerthubOrderStatus, CerthubOrderSummary, CerthubSettingsView } from '@shared/development/certhub/types'
import { CERTHUB_LIMITS } from '@shared/development/certhub/limits'
import { EVENT_SELECT, ORDER_SELECT, encodeCursor, summaryFromRow } from './certhub-store-support'
import type { EventRow, OrderCursor, OrderRow } from './certhub-store-support'
export async function listOrders(
  db: D1Database,
  userId: string,
  options: {
    status?: CerthubOrderStatus
    ca?: CerthubCa
    q?: string
    tag?: string
    source?: CerthubOrderSource
    expiringWithinDays?: number
    sort?: CerthubOrderSort
    cursor?: OrderCursor | null
    limit: number
  },
): Promise<{ items: CerthubOrderSummary[]; nextCursor: string | null }> {
  const sort = options.sort ?? 'updated'
  if (options.cursor && options.cursor.sort !== sort) throw ApiError.badRequest('The cursor does not match the sort')
  const where: string[] = ['o.user_id = ?1', 'o.deleted_at IS NULL']
  const params: unknown[] = [userId]
  let index = 2
  if (options.status) {
    where.push(`o.status = ?${index}`)
    params.push(options.status)
    index += 1
  }
  if (options.ca) {
    where.push(`o.ca = ?${index}`)
    params.push(options.ca)
    index += 1
  }
  if (options.q?.trim()) {
    const query = options.q.trim().toLowerCase()
    if (query.length >= 2) {
      const idPrefix = `${query}%`
      where.push(`(o.id LIKE ?${index} OR EXISTS (
        SELECT 1 FROM development_certhub_order_domains d
        WHERE d.user_id = o.user_id AND d.order_id = o.id AND (d.name = ?${index + 1} OR d.name LIKE ?${index + 2})
      ))`)
      params.push(idPrefix, query, `%.${query}`)
      index += 3
    } else {
      where.push(`o.id LIKE ?${index}`)
      params.push(`${query}%`)
      index += 1
    }
  }
  if (options.source) {
    where.push(`o.source = ?${index}`)
    params.push(options.source)
    index += 1
  }
  if (options.tag?.trim()) {
    where.push(`EXISTS (SELECT 1 FROM json_each(o.tags_json) WHERE lower(json_each.value) = lower(?${index}))`)
    params.push(options.tag.trim())
    index += 1
  }
  if (options.expiringWithinDays && options.expiringWithinDays > 0) {
    where.push(`o.cert_not_after IS NOT NULL AND o.cert_not_after <= ?${index}`)
    params.push(Date.now() + options.expiringWithinDays * 86_400_000)
    index += 1
  }
  const primaryName = `COALESCE(d.primary_name, '')`
  const sortExpr = sort === 'expires'
    ? 'COALESCE(o.cert_not_after, 9e15)'
    : sort === 'name'
      ? primaryName
      : 'o.updated_at'
  const direction = sort === 'updated' ? 'DESC' : 'ASC'
  const compare = direction === 'DESC' ? '<' : '>'
  if (options.cursor) {
    where.push(`(${sortExpr} ${compare} ?${index} OR (${sortExpr} = ?${index} AND o.id ${compare} ?${index + 1}))`)
    params.push(options.cursor.key, options.cursor.id)
    index += 2
  }
  const limit = Math.min(CERTHUB_LIMITS.listPageMax, Math.max(1, options.limit))
  const { results } = await db.prepare(`SELECT ${ORDER_SELECT},
      d.primary_name AS primary_name,
      d.primary_wildcard AS primary_wildcard,
      COALESCE(d.domain_count, 0) AS domain_count
    FROM development_certhub_orders o
    LEFT JOIN (
      SELECT user_id, order_id,
        MIN(CASE WHEN is_primary = 1 THEN name END) AS primary_name,
        MIN(CASE WHEN is_primary = 1 THEN wildcard END) AS primary_wildcard,
        COUNT(*) AS domain_count
      FROM development_certhub_order_domains
      GROUP BY user_id, order_id
    ) d ON d.user_id = o.user_id AND d.order_id = o.id
    WHERE ${where.join(' AND ')}
    ORDER BY ${sortExpr} ${direction}, o.id ${direction}
    LIMIT ?${index}`)
    .bind(...params, limit + 1)
    .all<OrderRow & { primary_name: string | null; primary_wildcard: number | null; domain_count: number }>()
  const rows = results.slice(0, limit)
  const last = rows[rows.length - 1]
  const cursorKey = last
    ? sort === 'updated'
      ? last.updated_at
      : sort === 'expires'
        ? last.cert_not_after ?? 9e15
        : last.primary_name ?? ''
    : null
  return {
    items: rows.map(summaryFromRow),
    nextCursor: results.length > limit && last && cursorKey !== null
      ? encodeCursor(sort, cursorKey, last.id)
      : null,
  }
}

export async function listEvents(
  db: D1Database,
  userId: string,
  orderId: string,
  cursor: { createdAt: number; id: string } | null,
  limit: number,
  level?: CerthubEventLevel,
): Promise<{ items: CerthubEventView[]; nextCursor: string | null }> {
  const bounded = Math.min(CERTHUB_LIMITS.eventsPageMax, Math.max(1, limit))
  const parts = ['user_id = ?1', 'order_id = ?2']
  const params: unknown[] = [userId, orderId]
  let index = 3
  if (level) {
    parts.push(`level = ?${index}`)
    params.push(level)
    index += 1
  }
  if (cursor) {
    parts.push(`(created_at < ?${index} OR (created_at = ?${index} AND id < ?${index + 1}))`)
    params.push(cursor.createdAt, cursor.id)
    index += 2
  }
  const { results } = await db.prepare(`SELECT ${EVENT_SELECT} FROM development_certhub_events
    WHERE ${parts.join(' AND ')}
    ORDER BY created_at DESC, id DESC LIMIT ?${index}`)
    .bind(...params, bounded + 1).all<EventRow>()
  const rows = results.slice(0, bounded)
  const last = rows[rows.length - 1]
  return {
    items: rows.map(eventView),
    nextCursor: results.length > bounded && last ? encodeEventCursor(last) : null,
  }
}

export async function listRecentEvents(db: D1Database, userId: string, limit: number): Promise<CerthubEventView[]> {
  const { results } = await db.prepare(`SELECT ${EVENT_SELECT} FROM development_certhub_events
    WHERE user_id = ?1 AND order_id <> '' ORDER BY created_at DESC, id DESC LIMIT ?2`)
    .bind(userId, Math.min(50, Math.max(1, limit))).all<EventRow>()
  return results.map(eventView)
}

export function eventView(row: EventRow): CerthubEventView {
  let detail: Record<string, unknown> = {}
  try {
    const parsed = JSON.parse(row.detail_json) as unknown
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) detail = parsed as Record<string, unknown>
    else console.warn('[certhub] event detail_json is not an object:', row.id)
  } catch (error) {
    console.warn('[certhub] event detail_json parse failed:', row.id, error instanceof Error ? error.name : 'unknown')
    detail = { malformed: true }
  }
  return {
    id: row.id,
    orderId: row.order_id,
    domainId: row.domain_id,
    actor: row.actor,
    kind: row.kind,
    level: row.level,
    messageCode: row.message_code,
    detail,
    createdAt: row.created_at,
  }
}

export function encodeEventCursor(row: EventRow): string {
  return toBase64Url(utf8(JSON.stringify({ createdAt: row.created_at, id: row.id })))
}

export function decodeEventCursor(raw: string | undefined): { createdAt: number; id: string } | null {
  if (!raw) return null
  try {
    const value = JSON.parse(new TextDecoder().decode(fromBase64Url(raw))) as { createdAt?: unknown; id?: unknown }
    if (typeof value.createdAt !== 'number' || typeof value.id !== 'string') return null
    return { createdAt: value.createdAt, id: value.id }
  } catch {
    throw ApiError.badRequest('The cursor is not valid')
  }
}

export async function appendEvent(
  db: D1Database,
  event: {
    userId: string
    orderId?: string
    domainId?: string
    actor: 'user' | 'api' | 'system' | 'owner'
    kind: string
    level?: CerthubEventLevel
    messageCode: string
    detail?: Record<string, unknown>
  },
): Promise<void> {
  await db.prepare(`INSERT INTO development_certhub_events (
    user_id, id, order_id, domain_id, actor, kind, level, message_code, detail_json, created_at
  ) VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10)`)
    .bind(
      event.userId, newId(), event.orderId ?? '', event.domainId ?? '', event.actor, event.kind,
      event.level ?? 'info', event.messageCode, JSON.stringify(event.detail ?? {}), Date.now(),
    ).run()
}

export async function ensureSettings(db: D1Database, userId: string): Promise<void> {
  const now = Date.now()
  await db.prepare(`INSERT OR IGNORE INTO development_certhub_settings (
    user_id, default_ca, default_key_algorithm, default_challenge_mode, default_auto_renew,
    renew_days_before, notify_on_issued, notify_on_failed, notify_on_expiring, notify_on_expired,
    max_active_certs, require_reauth_for_keys, created_at, updated_at
  ) VALUES (?1, 'lets-encrypt', 'eccp256', 'dns-01', 1, 30, 1, 1, 1, 1, ?2, 1, ?3, ?3)`)
    .bind(userId, CERTHUB_LIMITS.maxActiveCertsDefault, now).run()
}

export async function readSettings(db: D1Database, userId: string): Promise<CerthubSettingsView> {
  await ensureSettings(db, userId)
  const row = await db.prepare(`SELECT default_ca, default_key_algorithm, default_challenge_mode,
    default_auto_renew, renew_days_before, notify_on_issued, notify_on_failed, notify_on_expiring,
    notify_on_expired, max_active_certs, require_reauth_for_keys, deploy_webhook_url, deploy_webhook_ciphertext
    FROM development_certhub_settings WHERE user_id = ?1`)
    .bind(userId).first<{
      default_ca: CerthubCa
      default_key_algorithm: CerthubKeyAlgorithm
      default_challenge_mode: CerthubChallengeMode
      default_auto_renew: number
      renew_days_before: number
      notify_on_issued: number
      notify_on_failed: number
      notify_on_expiring: number
      notify_on_expired: number
      max_active_certs: number
      require_reauth_for_keys: number
      deploy_webhook_url: string
      deploy_webhook_ciphertext: string
    }>()
  if (!row) throw new ApiError(500, 'internal', 'The certificate settings row is missing')
  return {
    defaultCa: row.default_ca,
    defaultKeyAlgorithm: row.default_key_algorithm,
    defaultChallengeMode: row.default_challenge_mode,
    defaultAutoRenew: row.default_auto_renew === 1,
    renewDaysBefore: row.renew_days_before,
    notifyOnIssued: row.notify_on_issued === 1,
    notifyOnFailed: row.notify_on_failed === 1,
    notifyOnExpiring: row.notify_on_expiring === 1,
    notifyOnExpired: row.notify_on_expired === 1,
    maxActiveCerts: row.max_active_certs,
    requireReauthForKeys: row.require_reauth_for_keys === 1,
    deployWebhookUrl: row.deploy_webhook_url,
    deployWebhookConfigured: Boolean(row.deploy_webhook_ciphertext),
  }
}

export async function updateSettings(
  db: D1Database,
  userId: string,
  patch: Record<string, unknown>,
): Promise<void> {
  await ensureSettings(db, userId)
  const allowed = new Set([
    'default_ca', 'default_key_algorithm', 'default_challenge_mode', 'default_auto_renew',
    'renew_days_before', 'notify_on_issued', 'notify_on_failed', 'notify_on_expiring',
    'notify_on_expired', 'max_active_certs', 'require_reauth_for_keys', 'deploy_webhook_url', 'deploy_webhook_ciphertext', 'updated_at',
  ])
  const fields: string[] = []
  const values: unknown[] = []
  for (const [key, value] of Object.entries(patch)) {
    if (!allowed.has(key) || value === undefined) continue
    fields.push(`${key} = ?`)
    values.push(value)
  }
  if (fields.length === 0) return
  await db.prepare(`UPDATE development_certhub_settings SET ${fields.join(', ')} WHERE user_id = ?`)
    .bind(...values, userId).run()
}

export async function readConfig(db: D1Database): Promise<CerthubConfigView> {
  const row = await db.prepare(`SELECT enabled_cas, max_orders_per_day, max_orders_per_month,
    max_pending_orders, max_active_certs_default, max_domains_per_order, acme_timeout_ms,
    job_batch_size FROM development_certhub_config WHERE id = 1`).first<{
      enabled_cas: string
      max_orders_per_day: number
      max_orders_per_month: number
      max_pending_orders: number
      max_active_certs_default: number
      max_domains_per_order: number
      acme_timeout_ms: number
      job_batch_size: number
    }>()
  if (!row) throw new ApiError(500, 'internal', 'The certificate configuration row is missing')
  return {
    enabledCas: row.enabled_cas.split(',').filter(Boolean) as CerthubCa[],
    maxOrdersPerDay: row.max_orders_per_day,
    maxOrdersPerMonth: row.max_orders_per_month,
    maxPendingOrders: row.max_pending_orders,
    maxActiveCertsDefault: row.max_active_certs_default,
    maxDomainsPerOrder: row.max_domains_per_order,
    acmeTimeoutMs: row.acme_timeout_ms,
    jobBatchSize: row.job_batch_size,
  }
}

export async function updateConfig(db: D1Database, patch: Record<string, unknown>): Promise<void> {
  const mapping: Record<string, string> = {
    enabledCas: 'enabled_cas',
    maxOrdersPerDay: 'max_orders_per_day',
    maxOrdersPerMonth: 'max_orders_per_month',
    maxPendingOrders: 'max_pending_orders',
    maxActiveCertsDefault: 'max_active_certs_default',
    maxDomainsPerOrder: 'max_domains_per_order',
    acmeTimeoutMs: 'acme_timeout_ms',
    jobBatchSize: 'job_batch_size',
  }
  const fields: string[] = []
  const values: unknown[] = []
  for (const [key, value] of Object.entries(patch)) {
    const column = mapping[key]
    if (!column || value === undefined) continue
    fields.push(`${column} = ?`)
    values.push(Array.isArray(value) ? value.join(',') : value)
  }
  if (fields.length === 0) return
  fields.push('updated_at = ?')
  values.push(Date.now())
  await db.prepare(`UPDATE development_certhub_config SET ${fields.join(', ')} WHERE id = 1`)
    .bind(...values).run()
}
