/** Password vault full export and restore write methods. */
import type { PasswordAccount, PasswordGroup } from '@shared/tools/password/types'
import { ApiError } from '../../lib/errors'
import { STATEMENT_CHUNK, runBatched, assertRestorableBackup } from './password-store-support'
import { PasswordStoreBackups } from './password-store-backups'

export abstract class PasswordStoreTransfer extends PasswordStoreBackups {

  async getAllData(): Promise<{ groups: PasswordGroup[]; accounts: PasswordAccount[] }> {
    const [groups, accounts] = await Promise.all([
      this.getGroups(),
      this.getAccounts(),
    ])
    return { groups, accounts }
  }

  /**
   * Replaces the vault with a validated backup.
   *
   * Two write plans, because D1 cannot hold an interactive transaction:
   * - a small backup is written as one `batch` (deletes and inserts together, applied atomically);
   * - a large backup upserts every row first and only then drops rows the backup does not contain.
   *   A failure half way therefore never leaves the vault empty, and the pre-restore snapshot is
   *   written back before the error leaves the request.
   */
  async restoreData(data: { groups: PasswordGroup[]; accounts: PasswordAccount[] }): Promise<void> {
    assertRestorableBackup(data)

    const snapshot = await this.getAllData()
    const statements = this.buildReplaceStatements(data)

    if (statements.length <= STATEMENT_CHUNK) {
      await this.db.batch(statements)
    } else {
      try {
        await runBatched(this.db, this.buildUpsertStatements(data))
        await this.deleteRowsMissingFrom(data, snapshot)
      } catch (error) {
        try {
          await runBatched(this.db, this.buildReplaceStatements(snapshot))
        } catch (rollbackError) {
          throw new ApiError(
            500,
            'restore_rollback_failed',
            `Restore failed and the previous rows could not be written back: ${
              rollbackError instanceof Error ? rollbackError.message : String(rollbackError)
            }`,
            { cause: error },
          )
        }
        throw error
      }
    }
    await this.db
      .prepare(`UPDATE tools_password_vault SET updated_at = ?2 WHERE user_id = ?1`)
      .bind(this.userId, Date.now())
      .run()
  }

  buildReplaceStatements(data: {
    groups: PasswordGroup[]
    accounts: PasswordAccount[]
  }): D1PreparedStatement[] {
    const statements: D1PreparedStatement[] = [
      this.db.prepare(`DELETE FROM tools_password_accounts WHERE user_id = ?1`).bind(this.userId),
      this.db.prepare(`DELETE FROM tools_password_groups WHERE user_id = ?1`).bind(this.userId),
    ]
    for (const group of data.groups) statements.push(this.bindGroupInsert(group))
    for (const account of data.accounts) statements.push(this.bindAccountInsert(account))
    return statements
  }

  /**
   * The large-backup plan: every row is written with `ON CONFLICT DO UPDATE`, so existing rows are
   * replaced in place and no delete happens until all inserts have landed.
   */
  buildUpsertStatements(data: {
    groups: PasswordGroup[]
    accounts: PasswordAccount[]
  }): D1PreparedStatement[] {
    const statements: D1PreparedStatement[] = []
    for (const group of data.groups) statements.push(this.bindGroupInsert(group, true))
    for (const account of data.accounts) statements.push(this.bindAccountInsert(account, true))
    return statements
  }

  bindGroupInsert(group: PasswordGroup, upsert = false): D1PreparedStatement {
    const conflict = upsert
      ? ` ON CONFLICT(user_id, id) DO UPDATE SET
            name = excluded.name,
            parent_id = excluded.parent_id,
            icon = excluded.icon,
            sort = excluded.sort,
            created_at = excluded.created_at,
            updated_at = excluded.updated_at`
      : ''
    return this.db
      .prepare(
        `INSERT INTO tools_password_groups (user_id, id, name, parent_id, icon, sort, created_at, updated_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)${conflict}`,
      )
      .bind(
        this.userId,
        group.id,
        group.name,
        group.parentId ?? '',
        group.icon ?? '',
        group.sort ?? 0,
        group.createdAt || Date.now(),
        group.updatedAt || Date.now(),
      )
  }

  bindAccountInsert(account: PasswordAccount, upsert = false): D1PreparedStatement {
    const conflict = upsert
      ? ` ON CONFLICT(user_id, id) DO UPDATE SET
            group_id = excluded.group_id,
            title = excluded.title,
            username = excluded.username,
            password = excluded.password,
            link = excluded.link,
            remark = excluded.remark,
            totp_secret = excluded.totp_secret,
            is_favorite = excluded.is_favorite,
            sort = excluded.sort,
            created_at = excluded.created_at,
            updated_at = excluded.updated_at`
      : ''
    return this.db
      .prepare(
        `INSERT INTO tools_password_accounts (
           user_id, id, group_id, title, username, password, link, remark, totp_secret, is_favorite, sort, created_at, updated_at
         ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13)${conflict}`,
      )
      .bind(
        this.userId,
        account.id,
        account.groupId,
        account.title ?? '',
        account.username ?? '',
        account.password ?? '',
        account.link ?? '',
        account.remark ?? '',
        account.totpSecret ?? '',
        account.isFavorite ? 1 : 0,
        account.sort ?? 0,
        account.createdAt || Date.now(),
        account.updatedAt || Date.now(),
      )
  }

  /**
   * Drops rows that are not in the backup. Only runs after every insert succeeded, so a failure here
   * leaves a superset of the backup rather than an empty vault.
   */
  async deleteRowsMissingFrom(
    data: { groups: PasswordGroup[]; accounts: PasswordAccount[] },
    snapshot: { groups: PasswordGroup[]; accounts: PasswordAccount[] },
  ): Promise<void> {
    const groupIds = new Set(data.groups.map((group) => group.id))
    const accountIds = new Set(data.accounts.map((account) => account.id))
    const statements: D1PreparedStatement[] = []

    for (const group of snapshot.groups) {
      if (!groupIds.has(group.id)) {
        statements.push(
          this.db
            .prepare(`DELETE FROM tools_password_accounts WHERE user_id = ?1 AND group_id = ?2`)
            .bind(this.userId, group.id),
        )
        statements.push(
          this.db
            .prepare(`DELETE FROM tools_password_groups WHERE user_id = ?1 AND id = ?2`)
            .bind(this.userId, group.id),
        )
      }
    }
    for (const account of snapshot.accounts) {
      if (!accountIds.has(account.id)) {
        statements.push(
          this.db
            .prepare(`DELETE FROM tools_password_accounts WHERE user_id = ?1 AND id = ?2`)
            .bind(this.userId, account.id),
        )
      }
    }

    if (statements.length > 0) await runBatched(this.db, statements)
  }
}
