/** Cert hub provider, token, and admin statistics methods. */
import type { CerthubCa, CerthubDnsProviderView, CerthubOrderStatus, CerthubTokenScope, CerthubTokenView } from '@shared/development/certhub/types'
import { ApiError } from '../../lib/errors'
import { fromBase64Url, toBase64Url, utf8 } from '../../lib/encoding'
import { assertId } from './certhub-store-support'
export async function listProviders(db: D1Database, userId: string): Promise<CerthubDnsProviderView[]> {
  // The pending-reference count travels with the row so the list can say, before the delete dialog,
  // that an unfinished order still depends on this provider.
  const { results } = await db.prepare(`SELECT p.user_id, p.id, p.kind, p.label, p.zone_id, p.zone_name,
    p.account_email, p.credential_ciphertext, p.status, p.last_checked_at, p.last_error_code,
    p.last_error_message, p.created_at, p.updated_at,
    (SELECT COUNT(*) FROM development_certhub_order_domains d
      WHERE d.user_id = p.user_id AND d.dns_provider_id = p.id
        AND d.status IN ('pending','prepared','validating')) AS pending_references
    FROM development_certhub_dns_providers p WHERE p.user_id = ?1 ORDER BY p.created_at DESC`)
    .bind(userId).all<{
      user_id: string
      id: string
      kind: 'cloudflare' | 'dcv-delegate'
      label: string
      zone_id: string
      zone_name: string
      account_email: string
      credential_ciphertext: string
      status: 'active' | 'error' | 'disabled'
      last_checked_at: number | null
      last_error_code: string | null
      last_error_message: string | null
      created_at: number
      updated_at: number
      pending_references: number
    }>()
  return results.map((row) => ({
    id: row.id,
    kind: row.kind,
    label: row.label,
    zoneId: row.zone_id,
    zoneName: row.zone_name,
    accountEmail: row.account_email,
    configured: row.kind === 'dcv-delegate' ? true : Boolean(row.credential_ciphertext),
    status: row.status,
    lastCheckedAt: row.last_checked_at,
    lastErrorCode: row.last_error_code,
    lastErrorMessage: row.last_error_message,
    pendingReferences: Number(row.pending_references ?? 0),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }))
}

export interface ProviderRow {
  user_id: string
  id: string
  kind: 'cloudflare' | 'dcv-delegate'
  label: string
  zone_id: string
  zone_name: string
  account_email: string
  credential_ciphertext: string
  status: 'active' | 'error' | 'disabled'
  last_checked_at: number | null
  last_error_code: string | null
  last_error_message: string | null
  created_at: number
  updated_at: number
}

export async function findProvider(db: D1Database, userId: string, providerId: string): Promise<ProviderRow | null> {
  return db.prepare(`SELECT user_id, id, kind, label, zone_id, zone_name, account_email,
    credential_ciphertext, status, last_checked_at, last_error_code, last_error_message,
    created_at, updated_at FROM development_certhub_dns_providers
    WHERE user_id = ?1 AND id = ?2`).bind(userId, assertId(providerId)).first<ProviderRow>()
}

export async function insertProvider(db: D1Database, row: ProviderRow): Promise<void> {
  await db.prepare(`INSERT INTO development_certhub_dns_providers (
    user_id, id, kind, label, zone_id, zone_name, account_email, credential_ciphertext, status,
    last_checked_at, last_error_code, last_error_message, created_at, updated_at
  ) VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13,?14)`)
    .bind(
      row.user_id, row.id, row.kind, row.label, row.zone_id, row.zone_name, row.account_email,
      row.credential_ciphertext, row.status, row.last_checked_at, row.last_error_code,
      row.last_error_message, row.created_at, row.updated_at,
    ).run()
}

export async function updateProvider(
  db: D1Database,
  userId: string,
  providerId: string,
  patch: Record<string, unknown>,
): Promise<void> {
  const allowed = new Set([
    'label', 'zone_id', 'zone_name', 'account_email', 'credential_ciphertext', 'status',
    'last_checked_at', 'last_error_code', 'last_error_message', 'updated_at',
  ])
  const fields: string[] = []
  const values: unknown[] = []
  for (const [key, value] of Object.entries(patch)) {
    if (!allowed.has(key) || value === undefined) continue
    fields.push(`${key} = ?`)
    values.push(value)
  }
  if (fields.length === 0) return
  await db.prepare(`UPDATE development_certhub_dns_providers SET ${fields.join(', ')}
    WHERE user_id = ? AND id = ?`).bind(...values, userId, providerId).run()
}

export async function deleteProvider(db: D1Database, userId: string, providerId: string): Promise<void> {
  await db.prepare(`DELETE FROM development_certhub_dns_providers WHERE user_id = ?1 AND id = ?2`)
    .bind(userId, providerId).run()
}

export async function providerReferenced(db: D1Database, userId: string, providerId: string): Promise<boolean> {
  const row = await db.prepare(`SELECT COUNT(*) AS c
    FROM development_certhub_order_domains d
    JOIN development_certhub_orders o ON o.user_id = d.user_id AND o.id = d.order_id
    WHERE d.user_id = ?1 AND d.dns_provider_id = ?2 AND o.deleted_at IS NULL`)
    .bind(userId, providerId).first<{ c: number }>()
  return Number(row?.c ?? 0) > 0
}

export async function insertToken(
  db: D1Database,
  row: {
    userId: string
    id: string
    name: string
    tokenHash: string
    tokenPrefix: string
    scopes: CerthubTokenScope[]
    expiresAt: number | null
  },
): Promise<void> {
  await db.prepare(`INSERT INTO development_certhub_api_tokens (
    user_id, id, name, token_hash, token_prefix, scopes, expires_at, last_used_at, revoked_at, created_at
  ) VALUES (?1,?2,?3,?4,?5,?6,?7,NULL,NULL,?8)`)
    .bind(row.userId, row.id, row.name, row.tokenHash, row.tokenPrefix, row.scopes.join(','), row.expiresAt, Date.now())
    .run()
}

export async function listTokens(db: D1Database, userId: string): Promise<CerthubTokenView[]> {
  const { results } = await db.prepare(`SELECT id, name, token_prefix, scopes, expires_at,
    last_used_at, revoked_at, created_at FROM development_certhub_api_tokens
    WHERE user_id = ?1 ORDER BY created_at DESC`).bind(userId).all<{
      id: string
      name: string
      token_prefix: string
      scopes: string
      expires_at: number | null
      last_used_at: number | null
      revoked_at: number | null
      created_at: number
    }>()
  return results.map((row) => ({
    id: row.id,
    name: row.name,
    prefix: row.token_prefix,
    scopes: row.scopes.split(',').filter(Boolean) as CerthubTokenScope[],
    expiresAt: row.expires_at,
    lastUsedAt: row.last_used_at,
    revokedAt: row.revoked_at,
    createdAt: row.created_at,
  }))
}

export async function findTokenByHash(db: D1Database, tokenHash: string): Promise<{
  user_id: string
  id: string
  scopes: string
  expires_at: number | null
  revoked_at: number | null
  last_used_at: number | null
} | null> {
  return db.prepare(`SELECT user_id, id, scopes, expires_at, revoked_at, last_used_at
    FROM development_certhub_api_tokens WHERE token_hash = ?1`).bind(tokenHash).first<{
      user_id: string
      id: string
      scopes: string
      expires_at: number | null
      revoked_at: number | null
      last_used_at: number | null
    }>()
}

export async function revokeToken(db: D1Database, userId: string, tokenId: string): Promise<void> {
  await db.prepare(`UPDATE development_certhub_api_tokens SET revoked_at = ?1 WHERE user_id = ?2 AND id = ?3`)
    .bind(Date.now(), userId, tokenId).run()
}

export async function updateToken(
  db: D1Database,
  userId: string,
  tokenId: string,
  patch: { name?: string; scopes?: CerthubTokenScope[]; expiresAt?: number | null },
): Promise<void> {
  const assignments: string[] = []
  const values: unknown[] = []
  if (patch.name !== undefined) {
    assignments.push('name = ?')
    values.push(patch.name)
  }
  if (patch.scopes !== undefined) {
    assignments.push('scopes = ?')
    values.push(patch.scopes.join(','))
  }
  if (patch.expiresAt !== undefined) {
    assignments.push('expires_at = ?')
    values.push(patch.expiresAt)
  }
  if (assignments.length === 0) return
  values.push(userId, tokenId)
  await db.prepare(`UPDATE development_certhub_api_tokens SET ${assignments.join(', ')}
    WHERE user_id = ? AND id = ?`).bind(...values).run()
}

export async function replaceTokenAtomic(
  db: D1Database,
  userId: string,
  oldTokenId: string,
  row: {
    id: string
    name: string
    tokenHash: string
    tokenPrefix: string
    scopes: CerthubTokenScope[]
    expiresAt: number | null
  },
): Promise<void> {
  const now = Date.now()
  await db.batch([
    db.prepare(`INSERT INTO development_certhub_api_tokens (
      user_id, id, name, token_hash, token_prefix, scopes, expires_at, last_used_at, revoked_at, created_at
    ) VALUES (?1,?2,?3,?4,?5,?6,?7,NULL,NULL,?8)`)
      .bind(userId, row.id, row.name, row.tokenHash, row.tokenPrefix, row.scopes.join(','), row.expiresAt, now),
    db.prepare(`UPDATE development_certhub_api_tokens SET revoked_at = ?1
      WHERE user_id = ?2 AND id = ?3 AND revoked_at IS NULL`).bind(now, userId, oldTokenId),
  ])
}

export async function touchToken(db: D1Database, userId: string, tokenId: string, lastUsedAt: number | null): Promise<void> {
  if (lastUsedAt && Date.now() - lastUsedAt < 60_000) return
  await db.prepare(`UPDATE development_certhub_api_tokens SET last_used_at = ?1 WHERE user_id = ?2 AND id = ?3`)
    .bind(Date.now(), userId, tokenId).run()
}

export async function deleteOrderRows(db: D1Database, userId: string, orderId: string): Promise<string[]> {
  const keys = await orderObjectKeys(db, userId, orderId)
  await db.batch([
    db.prepare(`DELETE FROM development_certhub_order_domains WHERE user_id = ?1 AND order_id = ?2`)
      .bind(userId, orderId),
    db.prepare(`DELETE FROM development_certhub_orders WHERE user_id = ?1 AND id = ?2`)
      .bind(userId, orderId),
  ])
  return keys
}

export async function orderObjectKeys(db: D1Database, userId: string, orderId: string): Promise<string[]> {
  const row = await db.prepare(`SELECT cert_object_key, chain_object_key, csr_object_key, key_object_key
    FROM development_certhub_orders WHERE user_id = ?1 AND id = ?2`)
    .bind(userId, orderId).first<{
      cert_object_key: string
      chain_object_key: string
      csr_object_key: string
      key_object_key: string
    }>()
  if (!row) return []
  return [row.cert_object_key, row.chain_object_key, row.csr_object_key, row.key_object_key].filter(Boolean)
}

export async function keyReferencedElsewhere(db: D1Database, userId: string, orderId: string, key: string): Promise<boolean> {
  if (!key) return false
  const row = await db.prepare(`SELECT COUNT(*) AS c FROM development_certhub_orders
    WHERE user_id = ?1 AND id <> ?2 AND (cert_object_key = ?3 OR chain_object_key = ?3 OR csr_object_key = ?3 OR key_object_key = ?3)`)
    .bind(userId, orderId, key).first<{ c: number }>()
  return Number(row?.c ?? 0) > 0
}

export async function pruneEvents(db: D1Database, before: number, limit: number): Promise<number> {
  const result = await db.prepare(`DELETE FROM development_certhub_events WHERE rowid IN (
    SELECT rowid FROM development_certhub_events WHERE created_at < ?1 LIMIT ?2
  )`).bind(before, limit).run()
  return Number(result.meta?.changes ?? 0)
}

export interface OrderStatusCount {
  status: string
  c: number
}

export interface AdminOrderRow {
  id: string
  user_id: string
  status: CerthubOrderStatus
  ca: CerthubCa
  primary_domain: string | null
  created_at: number
  updated_at: number
  cert_not_after: number | null
}

/** Grouped order counts, scoped to one reader or to the whole deployment for the admin overview. */
export async function orderStatusCounts(db: D1Database, userId?: string): Promise<OrderStatusCount[]> {
  const statement = userId
    ? db.prepare(`SELECT status, COUNT(*) AS c FROM development_certhub_orders
      WHERE user_id = ?1 AND deleted_at IS NULL GROUP BY status`).bind(userId)
    : db.prepare(`SELECT status, COUNT(*) AS c FROM development_certhub_orders
      WHERE deleted_at IS NULL GROUP BY status`)
  return (await statement.all<OrderStatusCount>()).results
}

/** Orders that expire inside the window the overview counts. */
export async function expiringOrderCount(db: D1Database, userId: string, before: number): Promise<number> {
  const row = await db.prepare(`SELECT COUNT(*) AS c FROM development_certhub_orders
    WHERE user_id = ?1 AND deleted_at IS NULL AND status IN ('issued','expired')
      AND cert_not_after IS NOT NULL AND cert_not_after <= ?2`)
    .bind(userId, before).first<{ c: number }>()
  return Number(row?.c ?? 0)
}

/** Failed orders touched inside the admin's rolling window. */
export async function failedOrderCountSince(db: D1Database, since: number): Promise<number> {
  const row = await db.prepare(`SELECT COUNT(*) AS c FROM development_certhub_orders
    WHERE status = 'failed' AND updated_at > ?1`).bind(since).first<{ c: number }>()
  return Number(row?.c ?? 0)
}

export interface AdminOrderListOptions {
  limit: number
  q?: string
  status?: CerthubOrderStatus
  cursor?: string
}

/** The admin order list, newest first, with filters and a stable cursor for large deployments. */
export async function listAdminOrders(
  db: D1Database,
  options: AdminOrderListOptions,
): Promise<{ items: AdminOrderRow[]; nextCursor: string | null }> {
  const where = ['o.deleted_at IS NULL']
  const params: unknown[] = []
  let index = 1
  if (options.status) {
    where.push(`o.status = ?${index}`)
    params.push(options.status)
    index += 1
  }
  if (options.q?.trim()) {
    const like = `%${options.q.trim().toLowerCase()}%`
    where.push(`(o.id LIKE ?${index} OR o.user_id LIKE ?${index} OR EXISTS (
      SELECT 1 FROM development_certhub_order_domains d
      WHERE d.user_id = o.user_id AND d.order_id = o.id AND d.name LIKE ?${index}
    ))`)
    params.push(like)
    index += 1
  }
  if (options.cursor) {
    let cursor: { updatedAt?: unknown; id?: unknown }
    try {
      cursor = JSON.parse(new TextDecoder().decode(fromBase64Url(options.cursor))) as { updatedAt?: unknown; id?: unknown }
    } catch {
      throw ApiError.badRequest('The cursor is not valid')
    }
    if (typeof cursor.updatedAt !== 'number' || typeof cursor.id !== 'string') {
      throw ApiError.badRequest('The cursor is not valid')
    }
    where.push(`(o.updated_at < ?${index} OR (o.updated_at = ?${index} AND o.id < ?${index + 1}))`)
    params.push(cursor.updatedAt, cursor.id)
    index += 2
  }
  const limit = Math.min(100, Math.max(1, options.limit))
  params.push(limit + 1)
  const { results } = await db.prepare(`SELECT o.id, o.user_id, o.status, o.ca, o.created_at, o.updated_at, o.cert_not_after,
    (SELECT d.name FROM development_certhub_order_domains d
      WHERE d.user_id = o.user_id AND d.order_id = o.id
      ORDER BY d.is_primary DESC, d.id ASC LIMIT 1) AS primary_domain
    FROM development_certhub_orders o
    WHERE ${where.join(' AND ')}
    ORDER BY o.updated_at DESC, o.id DESC LIMIT ?${index}`)
    .bind(...params).all<AdminOrderRow>()
  const hasMore = results.length > limit
  const items = hasMore ? results.slice(0, limit) : results
  const last = items[items.length - 1]
  const nextCursor = hasMore && last
    ? toBase64Url(utf8(JSON.stringify({ updatedAt: last.updated_at, id: last.id })))
    : null
  return { items, nextCursor }
}

/** The account an order belongs to, for admin routes that then read it through that account. */
export async function orderOwnerId(db: D1Database, orderId: string): Promise<string | null> {
  const row = await db.prepare(`SELECT user_id FROM development_certhub_orders WHERE id = ?1 AND deleted_at IS NULL`)
    .bind(orderId).first<{ user_id: string }>()
  return row?.user_id ?? null
}

export function usageDay(now = Date.now()): string {
  return new Date(now).toISOString().slice(0, 10)
}

export function usageMonth(now = Date.now()): string {
  return new Date(now).toISOString().slice(0, 7)
}
