/** Cert hub account, order, and domain write methods. */
import type { CerthubCa } from '@shared/development/certhub/types'
import { ACCOUNT_SELECT, DOMAIN_SELECT, ORDER_SELECT, assertId } from './certhub-store-support'
import type { AccountRow, DomainRow, OrderRow } from './certhub-store-support'
export async function findAccount(db: D1Database, userId: string, accountId: string): Promise<AccountRow | null> {
  return db.prepare(`SELECT ${ACCOUNT_SELECT} FROM development_certhub_accounts WHERE user_id = ?1 AND id = ?2`)
    .bind(userId, assertId(accountId)).first<AccountRow>()
}

export async function findAccountForCa(
  db: D1Database,
  userId: string,
  ca: CerthubCa,
  environment: 'production' | 'staging',
): Promise<AccountRow | null> {
  return db.prepare(`SELECT ${ACCOUNT_SELECT} FROM development_certhub_accounts
    WHERE user_id = ?1 AND ca = ?2 AND environment = ?3 AND status = 'active'
    ORDER BY created_at DESC LIMIT 1`)
    .bind(userId, ca, environment).first<AccountRow>()
}

export async function listAccounts(db: D1Database, userId: string): Promise<AccountRow[]> {
  const { results } = await db.prepare(`SELECT ${ACCOUNT_SELECT} FROM development_certhub_accounts
    WHERE user_id = ?1 ORDER BY created_at DESC`).bind(userId).all<AccountRow>()
  return results
}

export async function insertAccount(db: D1Database, row: AccountRow): Promise<void> {
  await db.prepare(`INSERT INTO development_certhub_accounts (
    user_id, id, ca, environment, directory_url, account_url, key_ciphertext, key_fingerprint,
    contact_email, status, last_error_code, last_error_message, last_used_at, created_at, updated_at
  ) VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13,?14,?15)`)
    .bind(
      row.user_id, row.id, row.ca, row.environment, row.directory_url, row.account_url,
      row.key_ciphertext, row.key_fingerprint, row.contact_email, row.status, row.last_error_code,
      row.last_error_message, row.last_used_at, row.created_at, row.updated_at,
    ).run()
}

export async function updateAccount(
  db: D1Database,
  userId: string,
  accountId: string,
  patch: Partial<Pick<AccountRow, 'account_url' | 'key_ciphertext' | 'key_fingerprint' | 'status' | 'last_error_code' | 'last_error_message' | 'last_used_at' | 'updated_at'>>,
): Promise<void> {
  const fields: string[] = []
  const values: unknown[] = []
  for (const [key, value] of Object.entries(patch)) {
    if (value === undefined) continue
    fields.push(`${key} = ?`)
    values.push(value)
  }
  if (fields.length === 0) return
  await db.prepare(`UPDATE development_certhub_accounts SET ${fields.join(', ')} WHERE user_id = ? AND id = ?`)
    .bind(...values, userId, accountId).run()
}

export async function findOrder(db: D1Database, userId: string, orderId: string): Promise<OrderRow | null> {
  return db.prepare(`SELECT ${ORDER_SELECT} FROM development_certhub_orders o
    WHERE o.user_id = ?1 AND o.id = ?2 AND o.deleted_at IS NULL`)
    .bind(userId, assertId(orderId)).first<OrderRow>()
}

export async function findOrderByIdempotency(
  db: D1Database,
  userId: string,
  idempotencyKey: string,
): Promise<OrderRow | null> {
  if (!idempotencyKey) return null
  return db.prepare(`SELECT ${ORDER_SELECT} FROM development_certhub_orders o
    WHERE o.user_id = ?1 AND o.idempotency_key = ?2 AND o.deleted_at IS NULL`)
    .bind(userId, idempotencyKey).first<OrderRow>()
}

export async function findOrderByAccountUrl(db: D1Database, userId: string, orderUrl: string): Promise<OrderRow | null> {
  return db.prepare(`SELECT ${ORDER_SELECT} FROM development_certhub_orders o
    WHERE o.user_id = ?1 AND o.acme_order_url = ?2 AND o.deleted_at IS NULL`)
    .bind(userId, orderUrl).first<OrderRow>()
}

export async function listDomains(db: D1Database, userId: string, orderId: string): Promise<DomainRow[]> {
  const { results } = await db.prepare(`SELECT ${DOMAIN_SELECT} FROM development_certhub_order_domains d
    WHERE d.user_id = ?1 AND d.order_id = ?2 ORDER BY d.is_primary DESC, d.name`)
    .bind(userId, orderId).all<DomainRow>()
  return results
}

export async function findDomain(
  db: D1Database,
  userId: string,
  orderId: string,
  domainId: string,
): Promise<DomainRow | null> {
  return db.prepare(`SELECT ${DOMAIN_SELECT} FROM development_certhub_order_domains d
    WHERE d.user_id = ?1 AND d.order_id = ?2 AND d.id = ?3`)
    .bind(userId, orderId, domainId).first<DomainRow>()
}

export interface CreateOrderRow {
  order: OrderRow
  domains: DomainRow[]
}

export async function insertOrder(db: D1Database, created: CreateOrderRow): Promise<void> {
  const o = created.order
  const statements = [
    db.prepare(`INSERT INTO development_certhub_orders (
      user_id, id, account_id, ca, environment, key_algorithm, status, subject_json, auto_renew,
      tags_json, note, source, renew_at, renew_attempts, order_expires_at, acme_order_url, finalize_url, csr_object_key, cert_object_key,
      chain_object_key, key_object_key, key_fingerprint, serial_number, issuer, cert_not_before,
      cert_not_after, issued_at, revoked_at, revoke_reason, key_purged_at, failure_code, failure_message,
      attempts, last_attempt_at, lock_owner, locked_until, renew_from_order_id, idempotency_key,
      deleted_at, version, created_at, updated_at, request_hash
    ) VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13,?14,?15,?16,?17,?18,?19,?20,
      ?21,?22,?23,?24,?25,?26,?27,?28,?29,?30,?31,?32,?33,?34,?35,?36,?37,?38,?39,?40,?41,?42,?43)`)
      .bind(
        o.user_id, o.id, o.account_id, o.ca, o.environment, o.key_algorithm, o.status, o.subject_json,
        o.auto_renew, o.tags_json, o.note, o.source, o.renew_at, o.renew_attempts, o.order_expires_at, o.acme_order_url, o.finalize_url,
        o.csr_object_key, o.cert_object_key, o.chain_object_key, o.key_object_key, o.key_fingerprint,
        o.serial_number, o.issuer, o.cert_not_before, o.cert_not_after, o.issued_at, o.revoked_at,
        o.revoke_reason, o.key_purged_at, o.failure_code, o.failure_message, o.attempts,
        o.last_attempt_at, o.lock_owner, o.locked_until, o.renew_from_order_id, o.idempotency_key,
        o.deleted_at, o.version, o.created_at, o.updated_at, o.request_hash,
      ),
    ...created.domains.map((d) => db.prepare(`INSERT INTO development_certhub_order_domains (
      user_id, id, order_id, name, wildcard, is_primary, challenge_mode, status, authz_url, challenge_url,
      challenge_token, key_authorization, dns_record_name, dns_record_type, dns_record_value,
      dns_provider_id, dns_record_id, validated_at, error_code, error_message, created_at, updated_at
    ) VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13,?14,?15,?16,?17,?18,?19,?20,?21,?22)`)
      .bind(
        d.user_id, d.id, d.order_id, d.name, d.wildcard, d.is_primary, d.challenge_mode, d.status,
        d.authz_url, d.challenge_url, d.challenge_token, d.key_authorization, d.dns_record_name,
        d.dns_record_type, d.dns_record_value, d.dns_provider_id, d.dns_record_id, d.validated_at,
        d.error_code, d.error_message, d.created_at, d.updated_at,
      )),
  ]
  await db.batch(statements)
}

export const ORDER_PATCH_COLUMNS = new Set([
  'account_id', 'status', 'auto_renew', 'tags_json', 'note', 'source', 'renew_at', 'renew_attempts', 'order_expires_at', 'acme_order_url', 'finalize_url',
  'csr_object_key', 'cert_object_key', 'chain_object_key', 'key_object_key', 'key_fingerprint',
  'serial_number', 'issuer', 'cert_not_before', 'cert_not_after', 'issued_at', 'revoked_at',
  'revoke_reason', 'key_purged_at', 'failure_code', 'failure_message', 'attempts', 'last_attempt_at',
  'lock_owner', 'locked_until', 'deleted_at', 'version', 'updated_at',
])

export async function updateOrder(
  db: D1Database,
  userId: string,
  orderId: string,
  patch: Record<string, unknown>,
  expectedVersion?: number,
): Promise<boolean> {
  const fields: string[] = []
  const values: unknown[] = []
  for (const [key, value] of Object.entries(patch)) {
    if (!ORDER_PATCH_COLUMNS.has(key) || value === undefined) continue
    fields.push(`${key} = ?`)
    values.push(value)
  }
  if (fields.length === 0) return false
  const guard = expectedVersion === undefined ? '' : ' AND version = ?'
  const result = await db.prepare(`UPDATE development_certhub_orders SET ${fields.join(', ')}
    WHERE user_id = ? AND id = ?${guard}`)
    .bind(...values, userId, orderId, ...(expectedVersion === undefined ? [] : [expectedVersion]))
    .run()
  return (result.meta?.changes ?? 0) > 0
}

export const DOMAIN_PATCH_COLUMNS = new Set([
  'status', 'authz_url', 'challenge_url', 'challenge_token', 'key_authorization', 'dns_record_name',
  'dns_record_type', 'dns_record_value', 'dns_provider_id', 'dns_record_id', 'validated_at',
  'error_code', 'error_message', 'updated_at',
])

export async function updateDomain(
  db: D1Database,
  userId: string,
  orderId: string,
  domainId: string,
  patch: Record<string, unknown>,
): Promise<void> {
  const fields: string[] = []
  const values: unknown[] = []
  for (const [key, value] of Object.entries(patch)) {
    if (!DOMAIN_PATCH_COLUMNS.has(key) || value === undefined) continue
    fields.push(`${key} = ?`)
    values.push(value)
  }
  if (fields.length === 0) return
  await db.prepare(`UPDATE development_certhub_order_domains SET ${fields.join(', ')}
    WHERE user_id = ? AND order_id = ? AND id = ?`)
    .bind(...values, userId, orderId, domainId).run()
}
