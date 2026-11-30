// Append-only WebSSH audit trail (plan §5.5). Metadata never carries a password, private key or
// terminal output; it names ids, counts and result codes only.

import type { WebsshAuditEventType } from '@shared/webssh/types'
import { newId } from '../lib/id'

export { WEBSSH_AUDIT_EVENT_TYPES } from '@shared/webssh/types'
export type { WebsshAuditEventType } from '@shared/webssh/types'

export interface WebsshAuditInput {
  userId: string
  eventType: WebsshAuditEventType
  sessionId?: string
  hostId?: string
  metadata?: Record<string, string | number | boolean | null>
  ipHash?: string
  now?: number
}

export const WEBSSH_AUDIT_SECURITY_RETENTION_DAYS = 365
export const WEBSSH_AUDIT_OPERATIONAL_RETENTION_DAYS = 30
export const WEBSSH_AUDIT_SECURITY_EVENT_LIMIT = 5_000
export const WEBSSH_AUDIT_OPERATIONAL_EVENT_LIMIT = 2_000
const METADATA_LIMIT = 2_048
const DAY_MS = 24 * 60 * 60 * 1000
const SECURITY_EVENTS = new Set<WebsshAuditEventType>([
  'ticket_rejected',
  'connect_blocked',
  'connect_error',
  'host_key_new',
  'host_key_changed',
  'host_key_trusted',
  'auth_fail',
  'session_error',
  'forward_blocked',
  'recording_fail',
  'retention_fail',
])

/** SHA-256 hex of an IP or user agent, so the audit row can correlate without storing the raw value. */
export async function hashAuditValue(value: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value))
  let out = ''
  for (const byte of new Uint8Array(digest)) out += byte.toString(16).padStart(2, '0')
  return out
}

export async function recordAudit(db: D1Database, input: WebsshAuditInput): Promise<void> {
  const metadata = JSON.stringify(input.metadata ?? {})
  if (metadata.length > METADATA_LIMIT) throw new Error('invalid_webssh_audit_metadata')
  const now = input.now ?? Date.now()
  await db.prepare(
    `INSERT INTO webssh_audit_events (id, user_id, session_id, host_id, event_type, metadata, ip_hash, created_at)
     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)`,
  ).bind(
    newId(),
    input.userId,
    input.sessionId ?? '',
    input.hostId ?? '',
    input.eventType,
    metadata,
    input.ipHash ?? '',
    now,
  ).run()
}

/** Scheduled retention: security evidence survives a year; high-volume operational rows survive 30 days. */
export async function pruneWebsshAudits(db: D1Database, now = Date.now()): Promise<void> {
  const securityEvents = [...SECURITY_EVENTS]
  const securityList = securityEvents.map((_, index) => `?${index + 2}`).join(', ')
  const securityBefore = now - WEBSSH_AUDIT_SECURITY_RETENTION_DAYS * DAY_MS
  const operationalBefore = now - WEBSSH_AUDIT_OPERATIONAL_RETENTION_DAYS * DAY_MS
  await db.batch([
    db.prepare(
      `DELETE FROM webssh_audit_events
        WHERE created_at < ?1 AND event_type IN (${securityList})`,
    ).bind(securityBefore, ...securityEvents),
    db.prepare(
      `DELETE FROM webssh_audit_events
        WHERE created_at < ?1 AND event_type NOT IN (${securityList})`,
    ).bind(operationalBefore, ...securityEvents),
    db.prepare(
      `DELETE FROM webssh_audit_events
        WHERE id IN (
          SELECT id FROM (
            SELECT id, ROW_NUMBER() OVER (
              PARTITION BY user_id ORDER BY created_at DESC, id DESC
            ) AS position
            FROM webssh_audit_events
            WHERE event_type IN (${securityList})
          ) WHERE position > ?1
        )`,
    ).bind(WEBSSH_AUDIT_SECURITY_EVENT_LIMIT, ...securityEvents),
    db.prepare(
      `DELETE FROM webssh_audit_events
        WHERE id IN (
          SELECT id FROM (
            SELECT id, ROW_NUMBER() OVER (
              PARTITION BY user_id ORDER BY created_at DESC, id DESC
            ) AS position
            FROM webssh_audit_events
            WHERE event_type NOT IN (${securityList})
          ) WHERE position > ?1
        )`,
    ).bind(WEBSSH_AUDIT_OPERATIONAL_EVENT_LIMIT, ...securityEvents),
  ])
}
