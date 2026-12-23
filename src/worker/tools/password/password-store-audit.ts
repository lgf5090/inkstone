/** Password vault audit log methods. */
import type { PasswordAuditEntry } from '@shared/tools/password/types'
import { AUDIT_RETENTION } from './password-store-support'
import { PasswordStoreSettings } from './password-store-settings'
export abstract class PasswordStoreAudit extends PasswordStoreSettings {

  // ---------------------------------------------------------------- Audit
  /**
   * Appends one security event and trims the oldest beyond the retention limit.
   *
   * The entry carries what the console line carries: an action name and ids/counts. A caller must
   * never put a password, a TOTP secret or a ciphertext body in `detail`; the route helper is the
   * only writer and keeps to that shape.
   */
  async recordAudit(action: string, detail: Record<string, unknown> = {}): Promise<void> {
    const now = Date.now()
    await this.db
      .prepare(
        `INSERT INTO tools_password_audit (user_id, id, action, detail, created_at)
         VALUES (?1, ?2, ?3, ?4, ?5)`,
      )
      .bind(this.userId, crypto.randomUUID(), action, JSON.stringify(detail), now)
      .run()

    await this.db
      .prepare(
        `DELETE FROM tools_password_audit
         WHERE user_id = ?1 AND id NOT IN (
           SELECT id FROM tools_password_audit WHERE user_id = ?1 ORDER BY created_at DESC LIMIT ?2
         )`,
      )
      .bind(this.userId, AUDIT_RETENTION)
      .run()
  }

  /**
   * Marks a confirmation token nonce as spent. The audit table's primary key gives an atomic
   * insert-or-ignore, so a replayed token loses the race instead of running the destructive route a
   * second time. Expired nonce rows are swept on each successful consume and hidden from the log.
   */
  async consumeConfirmNonce(jti: string, expiresAt: number, now = Date.now()): Promise<boolean> {
    const result = await this.db
      .prepare(
        `INSERT OR IGNORE INTO tools_password_audit (user_id, id, action, detail, created_at)
         VALUES (?1, ?2, 'confirm_used', '{}', ?3)`,
      )
      .bind(this.userId, `confirm:${jti}`, expiresAt)
      .run()
    if (!result.meta || Number(result.meta.changes ?? 0) === 0) return false
    await this.db
      .prepare(
        `DELETE FROM tools_password_audit
         WHERE user_id = ?1 AND action = 'confirm_used' AND created_at < ?2`,
      )
      .bind(this.userId, now)
      .run()
    return true
  }

  async listAudit(limit = 30, offset = 0): Promise<PasswordAuditEntry[]> {
    const capped = Math.min(Math.max(limit, 1), 100)
    const safeOffset = Math.max(Math.trunc(offset), 0)
    const { results } = await this.db
      .prepare(
        `SELECT id, action, detail, created_at
         FROM tools_password_audit
         WHERE user_id = ?1 AND action != 'confirm_used'
         ORDER BY created_at DESC
         LIMIT ?2 OFFSET ?3`,
      )
      .bind(this.userId, capped, safeOffset)
      .all<{ id: string; action: string; detail: string; created_at: number }>()

    return (results ?? []).map((row) => {
      let detail: Record<string, unknown> = {}
      if (row.detail) {
        try {
          detail = JSON.parse(row.detail) as Record<string, unknown>
        } catch {
          detail = {}
        }
      }
      return { id: row.id, action: row.action, detail, createdAt: row.created_at }
    })
  }
}
