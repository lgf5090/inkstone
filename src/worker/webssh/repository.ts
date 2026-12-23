import { WebsshStore } from './store'
import { RECORDING_COLUMNS, type RecordingRow } from './recording/repository'

export interface SessionHostRow {
  id: string
  host: string
  port: number
  username: string
  auth_method: string
  credential_id: string
  key_id: string
  encoding: string
  term_type: string
  initial_command: string
  egress: string
}

export interface SessionRow {
  status: string
  region: string
  started_at: number
  connected_at: number | null
  ended_at: number | null
  last_activity_at: number
  close_reason: string
  error_code: string
  host_id: string
  recording_id: string
}

export interface ForwardRuleRow {
  id: string
  name: string
  host_id: string
  target_host: string
  target_port: number
  mode: string
  created_at: number
  updated_at: number
}

export interface AuditRow {
  id: string
  event_type: string
  session_id: string
  host_id: string
  metadata: string
  ip_hash: string
  created_at: number
}

export interface RecordingListRow extends RecordingRow {
  host_name: string
}

const AUDIT_COLUMNS = 'id, event_type, session_id, host_id, metadata, ip_hash, created_at'
const AUDIT_WHERE = `user_id = ?1
      AND (?2 = '' OR event_type = ?2)
      AND (?3 = 0 OR created_at >= ?3)
      AND (?4 = 0 OR created_at <= ?4)`

export class WebsshRepository extends WebsshStore {
  hostForSession(hostId: string): Promise<SessionHostRow | null> {
    return this.db.prepare(
      `SELECT id, host, port, username, auth_method, credential_id, key_id, encoding, term_type, initial_command, egress
         FROM webssh_hosts
        WHERE user_id = ?1 AND id = ?2 AND deleted_at IS NULL`,
    )
      .bind(this.userId, hostId)
      .first<SessionHostRow>()
  }

  hostEgress(hostId: string): Promise<{ id: string; egress: string } | null> {
    return this.db.prepare(
      `SELECT id, egress FROM webssh_hosts WHERE user_id = ?1 AND id = ?2 AND deleted_at IS NULL`,
    )
      .bind(this.userId, hostId)
      .first<{ id: string; egress: string }>()
  }

  hostExists(hostId: string): Promise<boolean> {
    return this.db.prepare(
      `SELECT id FROM webssh_hosts WHERE user_id = ?1 AND id = ?2 AND deleted_at IS NULL`,
    )
      .bind(this.userId, hostId)
      .first<{ id: string }>()
      .then((row) => row !== null)
  }

  session(sessionId: string): Promise<SessionRow | null> {
    return this.db.prepare(
      `SELECT status, region, started_at, connected_at, ended_at, last_activity_at,
              close_reason, error_code, host_id, recording_id
         FROM webssh_sessions WHERE id = ?1 AND user_id = ?2`,
    )
      .bind(sessionId, this.userId)
      .first<SessionRow>()
  }

  pendingSession(sessionId: string): Promise<{
    status: string
    region: string
    ended_at: number | null
    last_activity_at: number
  } | null> {
    return this.db.prepare(
      `SELECT status, region, ended_at, last_activity_at
         FROM webssh_sessions WHERE id = ?1 AND user_id = ?2`,
    )
      .bind(sessionId, this.userId)
      .first<{ status: string; region: string; ended_at: number | null; last_activity_at: number }>()
  }

  sessionStatus(sessionId: string): Promise<{ status: string } | null> {
    return this.db.prepare(
      `SELECT status FROM webssh_sessions WHERE id = ?1 AND user_id = ?2`,
    )
      .bind(sessionId, this.userId)
      .first<{ status: string }>()
  }

  sessionStatusHost(sessionId: string): Promise<{ status: string; host_id: string } | null> {
    return this.db.prepare(
      `SELECT status, host_id FROM webssh_sessions WHERE id = ?1 AND user_id = ?2`,
    )
      .bind(sessionId, this.userId)
      .first<{ status: string; host_id: string }>()
  }

  async closeStaleSessions(now: number, pendingTtlMs: number, maxLifetimeMs: number): Promise<void> {
    await this.db.prepare(
      `UPDATE webssh_sessions
          SET status = 'closed', ended_at = ?2, close_reason = 'stale'
        WHERE user_id = ?1 AND ended_at IS NULL
          AND ((status = 'pending' AND last_activity_at < ?3)
            OR (status IN ('connecting', 'active') AND started_at < ?4))`,
    )
      .bind(this.userId, now, now - pendingTtlMs, now - maxLifetimeMs)
      .run()
  }

  insertPendingSession(input: {
    id: string
    hostId: string
    ipHash: string
    userAgentHash: string
    now: number
    region: string
    maxActive: number
  }): Promise<string | null> {
    return this.db.prepare(
      `INSERT INTO webssh_sessions
         (id, user_id, host_id, status, client_ip_hash, user_agent_hash, started_at, last_activity_at, region)
       SELECT ?1, ?2, ?3, 'pending', ?4, ?5, ?6, ?6, ?7
        WHERE (SELECT COUNT(*) FROM webssh_sessions
                WHERE user_id = ?2 AND status IN ('pending', 'connecting', 'active')) < ?8
       RETURNING id`,
    )
      .bind(input.id, this.userId, input.hostId, input.ipHash, input.userAgentHash, input.now, input.region, input.maxActive)
      .first<{ id: string }>()
      .then((row) => row?.id ?? null)
  }

  async listForwardRules(hostId?: string): Promise<ForwardRuleRow[]> {
    if (hostId) {
      const rows = await this.db.prepare(
        `SELECT id, name, host_id, target_host, target_port, mode, created_at, updated_at
           FROM webssh_forward_rules
          WHERE user_id = ?1 AND host_id = ?2
          ORDER BY created_at DESC`,
      )
        .bind(this.userId, hostId)
        .all<ForwardRuleRow>()
      return rows.results
    }
    const rows = await this.db.prepare(
      `SELECT id, name, host_id, target_host, target_port, mode, created_at, updated_at
         FROM webssh_forward_rules
        WHERE user_id = ?1
        ORDER BY created_at DESC`,
    )
      .bind(this.userId)
      .all<ForwardRuleRow>()
    return rows.results
  }

  findForwardRuleByName(hostId: string, name: string): Promise<{ id: string } | null> {
    return this.db.prepare(
      `SELECT id FROM webssh_forward_rules WHERE user_id = ?1 AND host_id = ?2 AND lower(name) = lower(?3)`,
    )
      .bind(this.userId, hostId, name)
      .first<{ id: string }>()
  }

  async insertForwardRule(input: {
    id: string
    name: string
    hostId: string
    targetHost: string
    targetPort: number
    now: number
  }): Promise<void> {
    await this.db.prepare(
      `INSERT INTO webssh_forward_rules (user_id, id, name, host_id, target_host, target_port, mode, created_at, updated_at)
       VALUES (?1, ?2, ?3, ?4, ?5, ?6, 'trusted', ?7, ?7)`,
    )
      .bind(this.userId, input.id, input.name, input.hostId, input.targetHost, input.targetPort, input.now)
      .run()
  }

  deleteForwardRule(id: string): Promise<boolean> {
    return this.db.prepare(
      `DELETE FROM webssh_forward_rules WHERE user_id = ?1 AND id = ?2 RETURNING id`,
    )
      .bind(this.userId, id)
      .first<{ id: string }>()
      .then((row) => row !== null)
  }

  auditTotal(eventType: string, from: number, to: number): Promise<number> {
    return this.db.prepare(`SELECT COUNT(*) AS total FROM webssh_audit_events WHERE ${AUDIT_WHERE}`)
      .bind(this.userId, eventType, from, to)
      .first<{ total: number }>()
      .then((row) => Number(row?.total ?? 0))
  }

  async auditRows(eventType: string, from: number, to: number, pageSize: number, offset: number): Promise<AuditRow[]> {
    const rows = await this.db.prepare(
      `SELECT ${AUDIT_COLUMNS} FROM webssh_audit_events
        WHERE ${AUDIT_WHERE}
        ORDER BY created_at DESC, id DESC
        LIMIT ?5 OFFSET ?6`,
    )
      .bind(this.userId, eventType, from, to, pageSize, offset)
      .all<AuditRow>()
    return rows.results
  }

  auditHealth(sessionSince: number, signalSince: number): Promise<{
    sessions: { total: number | null; failed: number | null }
    signals: Array<{ event_type: string; count: number; last_at: number | null }>
  }> {
    return Promise.all([
      this.db.prepare(
        `SELECT COUNT(*) AS total, SUM(CASE WHEN status = 'error' THEN 1 ELSE 0 END) AS failed
           FROM webssh_sessions WHERE user_id = ?1 AND started_at >= ?2`,
      )
        .bind(this.userId, sessionSince)
        .first<{ total: number | null; failed: number | null }>(),
      this.db.prepare(
        `SELECT event_type, COUNT(*) AS count, MAX(created_at) AS last_at
           FROM webssh_audit_events
          WHERE user_id = ?1
            AND ((event_type IN ('host_key_changed', 'retention_fail') AND created_at >= ?2)
                 OR (event_type = 'ticket_rejected' AND created_at >= ?3))
          GROUP BY event_type`,
      )
        .bind(this.userId, signalSince, sessionSince)
        .all<{ event_type: string; count: number; last_at: number | null }>(),
    ]).then(([sessions, signals]) => ({ sessions: sessions ?? { total: 0, failed: 0 }, signals: signals.results }))
  }

  recordingTotal(now: number): Promise<number> {
    return this.db.prepare(
      `SELECT COUNT(*) AS total FROM webssh_recordings r
        WHERE r.user_id = ?1 AND r.status != 'deleted' AND r.deleted_at IS NULL AND r.expires_at > ?2`,
    )
      .bind(this.userId, now)
      .first<{ total: number }>()
      .then((row) => Number(row?.total ?? 0))
  }

  recordingRows(now: number, pageSize: number, offset: number): Promise<RecordingListRow[]> {
    return this.db.prepare(
      `SELECT ${RECORDING_COLUMNS.split(', ').map((column) => `r.${column}`).join(', ')},
              COALESCE(h.name, '') AS host_name
         FROM webssh_recordings r
         LEFT JOIN webssh_hosts h ON h.user_id = r.user_id AND h.id = r.host_id
        WHERE r.user_id = ?1 AND r.status != 'deleted' AND r.deleted_at IS NULL AND r.expires_at > ?2
        ORDER BY r.created_at DESC
        LIMIT ?3 OFFSET ?4`,
    )
      .bind(this.userId, now, pageSize, offset)
      .all<RecordingListRow>()
      .then((rows) => rows.results)
  }
}
