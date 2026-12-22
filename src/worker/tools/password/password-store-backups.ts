/** Password vault backup record and cleanup methods. */
import type { PasswordBackupRecord } from '@shared/tools/password/types'
import { BACKUP_RETENTION, runBatched } from './password-store-support'
import type { BackupRow } from './password-store-support'
import { PasswordStoreAudit } from './password-store-audit'
export abstract class PasswordStoreBackups extends PasswordStoreAudit {

  // ---------------------------------------------------------------- Backups
  async getBackups(): Promise<PasswordBackupRecord[]> {
    const { results } = await this.db
      .prepare(
        `SELECT id, user_id, filename, r2_key, size, type, created_at
         FROM tools_password_backups
         WHERE user_id = ?1
         ORDER BY created_at DESC
         LIMIT 50`,
      )
      .bind(this.userId)
      .all<BackupRow>()

    return (results ?? []).map((row) => ({
      id: row.id,
      userId: row.user_id,
      filename: row.filename,
      r2Key: row.r2_key,
      size: row.size,
      type: row.type as 'auto' | 'manual',
      createdAt: row.created_at,
    }))
  }

  async getBackupRecord(id: string): Promise<PasswordBackupRecord | null> {
    const row = await this.db
      .prepare(
        `SELECT id, user_id, filename, r2_key, size, type, created_at
         FROM tools_password_backups
         WHERE user_id = ?1 AND id = ?2`,
      )
      .bind(this.userId, id)
      .first<BackupRow>()

    if (!row) return null
    return {
      id: row.id,
      userId: row.user_id,
      filename: row.filename,
      r2Key: row.r2_key,
      size: row.size,
      type: row.type as 'auto' | 'manual',
      createdAt: row.created_at,
    }
  }

  /**
   * Drops the snapshots past the retention limit and returns their R2 keys so the route can delete
   * the objects. Snapshots used to accumulate one per click, forever.
   */
  async pruneBackups(): Promise<string[]> {
    const { results } = await this.db
      .prepare(
        `SELECT id, r2_key FROM tools_password_backups
         WHERE user_id = ?1
         ORDER BY created_at DESC, id DESC`,
      )
      .bind(this.userId)
      .all<{ id: string; r2_key: string }>()

    const stale = (results ?? []).slice(BACKUP_RETENTION)
    if (stale.length === 0) return []

    await runBatched(
      this.db,
      stale.map((row) =>
        this.db
          .prepare(`DELETE FROM tools_password_backups WHERE user_id = ?1 AND id = ?2`)
          .bind(this.userId, row.id),
      ),
    )
    return stale.map((row) => row.r2_key)
  }

  async addBackupRecord(record: {
    id?: string
    filename: string
    r2Key: string
    size: number
    type: 'auto' | 'manual'
  }): Promise<PasswordBackupRecord> {
    const id = record.id || crypto.randomUUID()
    const now = Date.now()

    await this.db
      .prepare(
        `INSERT INTO tools_password_backups (user_id, id, filename, r2_key, size, type, created_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)`,
      )
      .bind(this.userId, id, record.filename, record.r2Key, record.size, record.type, now)
      .run()

    return {
      id,
      userId: this.userId,
      filename: record.filename,
      r2Key: record.r2Key,
      size: record.size,
      type: record.type,
      createdAt: now,
    }
  }

  async deleteBackupRecord(id: string): Promise<PasswordBackupRecord | null> {
    const record = await this.getBackupRecord(id)
    if (!record) return null

    await this.db
      .prepare(`DELETE FROM tools_password_backups WHERE user_id = ?1 AND id = ?2`)
      .bind(this.userId, id)
      .run()

    return record
  }
}
