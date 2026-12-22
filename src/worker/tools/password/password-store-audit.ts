/** Password vault audit record methods. */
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

  async listAudit(limit = 30): Promise<PasswordAuditEntry[]> {
    const capped = Math.min(Math.max(limit, 1), 100)
    const { results } = await this.db
      .prepare(
        `SELECT id, action, detail, created_at
         FROM tools_password_audit
         WHERE user_id = ?1
         ORDER BY created_at DESC
         LIMIT ?2`,
      )
      .bind(this.userId, capped)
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
