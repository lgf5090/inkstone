/** Cert hub storage row types, view mapping, and cursor helpers. */
import type { D1Database } from '@cloudflare/workers-types'
import { fromBase64Url, toBase64Url, utf8 } from '../../lib/encoding'
import { ApiError } from '../../lib/errors'
import { isValidId } from '../../lib/id'
import type { CerthubCa, CerthubChallengeMode, CerthubDomainStatus, CerthubDomainView, CerthubEventLevel, CerthubKeyAlgorithm, CerthubOrderSort, CerthubOrderSource, CerthubOrderStatus, CerthubOrderSummary, CerthubOrderView, CerthubSubject } from '@shared/development/certhub/types'
export async function userExists(db: D1Database, userId: string): Promise<boolean> {
  const row = await db.prepare('SELECT id FROM users WHERE id = ?1').bind(userId).first<{ id: string }>()
  return row !== null
}

export interface AccountRow {
  user_id: string
  id: string
  ca: CerthubCa
  environment: 'production' | 'staging'
  directory_url: string
  account_url: string
  key_ciphertext: string
  key_fingerprint: string
  contact_email: string
  status: 'active' | 'deactivated' | 'error'
  last_error_code: string | null
  last_error_message: string | null
  last_used_at: number | null
  created_at: number
  updated_at: number
}

export interface OrderRow {
  user_id: string
  id: string
  account_id: string
  ca: CerthubCa
  environment: 'production' | 'staging'
  key_algorithm: CerthubKeyAlgorithm
  status: CerthubOrderStatus
  subject_json: string
  auto_renew: number
  tags_json: string
  note: string
  source: CerthubOrderSource
  renew_at: number | null
  renew_attempts: number
  order_expires_at: number | null
  acme_order_url: string
  finalize_url: string
  csr_object_key: string
  cert_object_key: string
  chain_object_key: string
  key_object_key: string
  key_fingerprint: string
  serial_number: string
  issuer: string
  cert_not_before: number | null
  cert_not_after: number | null
  issued_at: number | null
  revoked_at: number | null
  revoke_reason: number | null
  key_purged_at: number | null
  failure_code: string | null
  failure_message: string | null
  attempts: number
  last_attempt_at: number | null
  lock_owner: string | null
  locked_until: number | null
  renew_from_order_id: string | null
  idempotency_key: string
  request_hash: string
  deleted_at: number | null
  version: number
  created_at: number
  updated_at: number
}

export interface DomainRow {
  user_id: string
  id: string
  order_id: string
  name: string
  wildcard: number
  is_primary: number
  challenge_mode: CerthubChallengeMode
  status: CerthubDomainStatus
  authz_url: string
  challenge_url: string
  challenge_token: string
  key_authorization: string
  dns_record_name: string
  dns_record_type: string
  dns_record_value: string
  dns_provider_id: string
  dns_record_id: string
  validated_at: number | null
  error_code: string | null
  error_message: string | null
  created_at: number
  updated_at: number
}

export interface EventRow {
  user_id: string
  id: string
  order_id: string
  domain_id: string
  actor: 'user' | 'api' | 'system' | 'owner'
  kind: string
  level: CerthubEventLevel
  message_code: string
  detail_json: string
  created_at: number
}

export interface JobRow {
  user_id: string
  id: string
  order_id: string
  kind: 'advance' | 'renew' | 'cleanup' | 'notify'
  status: 'queued' | 'running' | 'done' | 'failed' | 'dead' | 'canceled'
  priority: number
  run_after: number
  attempts: number
  max_attempts: number
  lock_owner: string | null
  locked_until: number | null
  last_error_code: string | null
  last_error_message: string | null
  created_at: number
  updated_at: number
}

export const ORDER_SELECT = `o.user_id, o.id, o.account_id, o.ca, o.environment, o.key_algorithm, o.status,
  o.subject_json, o.auto_renew, o.tags_json, o.note, o.source, o.renew_at, o.renew_attempts, o.order_expires_at, o.acme_order_url, o.finalize_url,
  o.csr_object_key, o.cert_object_key, o.chain_object_key, o.key_object_key, o.key_fingerprint,
  o.serial_number, o.issuer, o.cert_not_before, o.cert_not_after, o.issued_at, o.revoked_at,
  o.revoke_reason, o.key_purged_at, o.failure_code, o.failure_message, o.attempts, o.last_attempt_at,
  o.lock_owner, o.locked_until, o.renew_from_order_id, o.idempotency_key, o.request_hash, o.deleted_at, o.version,
  o.created_at, o.updated_at`

export const DOMAIN_SELECT = `d.user_id, d.id, d.order_id, d.name, d.wildcard, d.is_primary, d.challenge_mode,
  d.status, d.authz_url, d.challenge_url, d.challenge_token, d.key_authorization, d.dns_record_name,
  d.dns_record_type, d.dns_record_value, d.dns_provider_id, d.dns_record_id, d.validated_at,
  d.error_code, d.error_message, d.created_at, d.updated_at`

export const ACCOUNT_SELECT = `user_id, id, ca, environment, directory_url, account_url, key_ciphertext,
  key_fingerprint, contact_email, status, last_error_code, last_error_message, last_used_at,
  created_at, updated_at`

export const EVENT_SELECT = `user_id, id, order_id, domain_id, actor, kind, level, message_code, detail_json, created_at`

export const JOB_SELECT = `user_id, id, order_id, kind, status, priority, run_after, attempts, max_attempts,
  lock_owner, locked_until, last_error_code, last_error_message, created_at, updated_at`

export function assertId(id: string): string {
  if (!isValidId(id)) throw ApiError.badRequest('The id is not valid')
  return id
}

export function parseOrderTags(raw: string | null | undefined): string[] {
  if (!raw) return []
  try {
    const parsed: unknown = JSON.parse(raw)
    if (!Array.isArray(parsed)) return []
    return parsed.filter((value): value is string => typeof value === 'string' && value.trim().length > 0).slice(0, 10)
  } catch (error) {
    console.warn('[certhub] order tags_json parse failed:', error instanceof Error ? error.name : 'unknown')
    return []
  }
}

export function orderFromRow(row: OrderRow): CerthubOrderView {
  const domains = domainsForSubject(row)
  return {
    id: row.id,
    status: row.status,
    ca: row.ca,
    environment: row.environment,
    keyAlgorithm: row.key_algorithm,
    autoRenew: row.auto_renew === 1,
    tags: parseOrderTags(row.tags_json),
    note: row.note ?? '',
    source: row.source ?? 'web',
    subject: domains.subject,
    primaryDomain: domains.primary,
    domains: [],
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    issuedAt: row.issued_at,
    certNotBefore: row.cert_not_before,
    certNotAfter: row.cert_not_after,
    renewAt: row.renew_at,
    revokedAt: row.revoked_at,
    revokeReason: row.revoke_reason,
    failureCode: row.failure_code,
    failureMessage: row.failure_message,
    hasCertificate: Boolean(row.cert_object_key),
    hasPrivateKey: Boolean(row.key_object_key) && row.key_purged_at === null,
    keyFingerprint: row.key_fingerprint,
    serialNumber: row.serial_number,
    issuer: row.issuer,
    daysLeft: row.cert_not_after ? Math.ceil((row.cert_not_after - Date.now()) / 86_400_000) : null,
  }
}

export function domainView(row: DomainRow): CerthubDomainView {
  const fqdn = row.wildcard === 1 ? `*.${row.name}` : row.name
  return {
    id: row.id,
    name: row.name,
    fqdn,
    wildcard: row.wildcard === 1,
    primary: row.is_primary === 1,
    challengeMode: row.challenge_mode,
    status: row.status,
    recordName: row.dns_record_name || (row.challenge_mode === 'dns-01' ? `_acme-challenge.${row.name}` : ''),
    recordType: row.challenge_mode === 'http-01' ? 'HTTP' : (row.dns_record_type as 'TXT' | 'CNAME') || 'TXT',
    recordValue: row.dns_record_value || row.key_authorization,
    dnsProviderId: row.dns_provider_id,
    validatedAt: row.validated_at,
    errorCode: row.error_code,
    errorMessage: row.error_message,
  }
}

export function orderWithDomains(row: OrderRow, domains: DomainRow[]): CerthubOrderView {
  const base = orderFromRow(row)
  const primary = domains.find((domain) => domain.is_primary === 1) ?? domains[0]
  return {
    ...base,
    primaryDomain: primary ? (primary.wildcard === 1 ? `*.${primary.name}` : primary.name) : '',
    domains: domains.map(domainView),
  }
}

export function domainsForSubject(row: OrderRow): { subject: CerthubSubject; primary: string } {
  try {
    const parsed: unknown = JSON.parse(row.subject_json)
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      console.warn('[certhub] order subject_json is not an object:', row.id)
      return { subject: {}, primary: '' }
    }
    return { subject: parsed as CerthubSubject, primary: '' }
  } catch (error) {
    console.warn('[certhub] order subject_json parse failed:', row.id, error instanceof Error ? error.name : 'unknown')
    return { subject: {}, primary: '' }
  }
}

export function summaryFromRow(
  row: OrderRow & { primary_name?: string | null; primary_wildcard?: number | null; domain_count?: number },
): CerthubOrderSummary {
  const primary = row.primary_name ?? ''
  return {
    id: row.id,
    status: row.status,
    ca: row.ca,
    keyAlgorithm: row.key_algorithm,
    autoRenew: row.auto_renew === 1,
    tags: parseOrderTags(row.tags_json),
    note: row.note ?? '',
    source: row.source ?? 'web',
    primaryDomain: primary ? (row.primary_wildcard === 1 ? `*.${primary}` : primary) : '',
    domainCount: Number(row.domain_count ?? 0),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    certNotAfter: row.cert_not_after,
    renewAt: row.renew_at,
    failureCode: row.failure_code,
    hasCertificate: Boolean(row.cert_object_key),
    hasPrivateKey: Boolean(row.key_object_key) && row.key_purged_at === null,
    daysLeft: row.cert_not_after ? Math.ceil((row.cert_not_after - Date.now()) / 86_400_000) : null,
  }
}

export interface OrderCursor {
  sort: CerthubOrderSort
  key: string | number
  id: string
}

export function encodeCursor(sort: CerthubOrderSort, key: string | number, id: string): string {
  return toBase64Url(utf8(JSON.stringify({ sort, key, id })))
}

export function decodeCursor(raw: string | undefined): OrderCursor | null {
  if (!raw) return null
  try {
    const value = JSON.parse(new TextDecoder().decode(fromBase64Url(raw))) as { sort?: unknown; key?: unknown; id?: unknown }
    if (typeof value.sort !== 'string' || typeof value.id !== 'string') return null
    if (typeof value.key !== 'string' && typeof value.key !== 'number') return null
    return { sort: value.sort as CerthubOrderSort, key: value.key, id: value.id }
  } catch {
    throw ApiError.badRequest('The cursor is not valid')
  }
}
