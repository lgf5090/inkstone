/** Password vault initialization, master password, and clear methods. */
import type { PasswordVaultState } from '@shared/tools/password/types'
import { ApiError } from '../../lib/errors'
import { runBatched } from './password-store-support'
import type { VaultRow } from './password-store-support'
import { PasswordStoreBase } from './password-store-base'
export abstract class PasswordStoreVault extends PasswordStoreBase {

  // ---------------------------------------------------------------- Vault
  /**
   * The old `recovery_hint` column held the first three characters of the master password under a
   * key that shipped in the bundle. It is gone from the schema; databases created before that keep
   * the unused column until a future migration drops it, but nothing reads or writes it.
   */
  async getVaultState(): Promise<PasswordVaultState> {
    const row = await this.db
      .prepare(`SELECT kdf_salt, created_at, updated_at FROM tools_password_vault WHERE user_id = ?1`)
      .bind(this.userId)
      .first<Pick<VaultRow, 'kdf_salt' | 'created_at' | 'updated_at'>>()

    if (!row) {
      return { hasVault: false }
    }
    return {
      hasVault: true,
      kdfSalt: row.kdf_salt,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    }
  }

  async getVault(): Promise<{ masterHash: string; kdfSalt: string; createdAt: number; updatedAt: number } | null> {
    const row = await this.db
      .prepare(`SELECT master_hash, kdf_salt, created_at, updated_at FROM tools_password_vault WHERE user_id = ?1`)
      .bind(this.userId)
      .first<VaultRow>()

    if (!row) return null
    return {
      masterHash: row.master_hash,
      kdfSalt: row.kdf_salt,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    }
  }

  async initVault(masterHash: string, kdfSalt: string): Promise<PasswordVaultState> {
    const existing = await this.getVaultState()
    if (existing.hasVault) {
      throw new ApiError(400, 'vault_already_initialized', 'Vault is already initialized')
    }

    const now = Date.now()
    await this.db
      .prepare(
        `INSERT INTO tools_password_vault (user_id, master_hash, kdf_salt, created_at, updated_at)
         VALUES (?1, ?2, ?3, ?4, ?5)`,
      )
      .bind(this.userId, masterHash, kdfSalt, now, now)
      .run()

    return {
      hasVault: true,
      kdfSalt,
      createdAt: now,
      updatedAt: now,
    }
  }

  /**
   * Swaps the verifier and every sealed row together, without a transaction.
   *
   * The write order is what makes a failure recoverable: the verifier is written **last**, so a
   * failure while the rows are being replaced still leaves a vault the old password opens, and the
   * rows already written are rolled back to the snapshot taken before the first write. The request
   * must carry every account the server currently has; a stale client list would silently leave an
   * old-key row behind, which is a vault that cannot be opened completely.
   */
  async resetMasterPassword(
    newMasterHash: string,
    newKdfSalt: string,
    accounts: Array<{
      id: string
      title: string
      username: string
      password: string
      link?: string
      remark?: string
      totpSecret?: string
    }>,
  ): Promise<void> {
    const existing = await this.getVaultState()
    if (!existing.hasVault) {
      throw ApiError.badRequest('Vault is not initialized')
    }

    const snapshot = await this.getAccounts()
    const snapshotById = new Map(snapshot.map((account) => [account.id, account]))
    const incomingIds = new Set<string>()
    for (const account of accounts) {
      if (incomingIds.has(account.id)) {
        throw ApiError.badRequest(`Duplicate account id ${account.id} in reset payload`)
      }
      incomingIds.add(account.id)
      if (!snapshotById.has(account.id)) {
        throw ApiError.conflict('The vault changed while the password was being reset. Refresh and try again.')
      }
    }
    if (incomingIds.size !== snapshot.length) {
      throw ApiError.conflict('The reset payload does not cover every account. Refresh and try again.')
    }

    const now = Date.now()
    try {
      await runBatched(this.db, this.buildAccountUpdates(accounts, now))
      await this.db
        .prepare(
          `UPDATE tools_password_vault SET master_hash = ?1, kdf_salt = ?2, updated_at = ?3
           WHERE user_id = ?4`,
        )
        .bind(newMasterHash, newKdfSalt, now, this.userId)
        .run()
    } catch (error) {
      try {
        await runBatched(
          this.db,
          this.buildAccountUpdates(
            snapshot.map((account) => ({
              id: account.id,
              title: account.title,
              username: account.username,
              password: account.password,
              link: account.link,
              remark: account.remark,
              totpSecret: account.totpSecret ?? '',
            })),
            Date.now(),
          ),
        )
      } catch (rollbackError) {
        throw new ApiError(
          500,
          'reset_rollback_failed',
          `The reset failed and the previous rows could not be written back: ${
            rollbackError instanceof Error ? rollbackError.message : String(rollbackError)
          }`,
          { cause: error },
        )
      }
      throw error
    }
  }

  buildAccountUpdates(
    accounts: Array<{
      id: string
      title: string
      username: string
      password: string
      link?: string
      remark?: string
      totpSecret?: string
    }>,
    now: number,
  ): D1PreparedStatement[] {
    return accounts.map((account) =>
      this.db
        .prepare(
          `UPDATE tools_password_accounts
           SET title = ?1, username = ?2, password = ?3, link = ?4, remark = ?5, totp_secret = ?6, updated_at = ?7
           WHERE user_id = ?8 AND id = ?9`,
        )
        .bind(
          account.title,
          account.username,
          account.password,
          account.link ?? '',
          account.remark ?? '',
          account.totpSecret ?? '',
          now,
          this.userId,
          account.id,
        ),
    )
  }

  /**
   * Forgets the vault and everything in it. This is the one write that needs no master password:
   * a reader who lost it cannot open the rows anyway, and keeping them only leaves ciphertext that
   * nobody can ever decrypt. Backup objects are returned so the route can drop them from R2 too.
   */
  async wipeVault(): Promise<string[]> {
    const backups = await this.db
      .prepare(`SELECT r2_key FROM tools_password_backups WHERE user_id = ?1`)
      .bind(this.userId)
      .all<{ r2_key: string }>()

    await this.db.batch([
      this.db.prepare(`DELETE FROM tools_password_accounts WHERE user_id = ?1`).bind(this.userId),
      this.db.prepare(`DELETE FROM tools_password_groups WHERE user_id = ?1`).bind(this.userId),
      this.db.prepare(`DELETE FROM tools_password_settings WHERE user_id = ?1`).bind(this.userId),
      this.db.prepare(`DELETE FROM tools_password_backups WHERE user_id = ?1`).bind(this.userId),
      // A wipe is meant to leave nothing; the route records the wipe itself afterwards.
      this.db.prepare(`DELETE FROM tools_password_audit WHERE user_id = ?1`).bind(this.userId),
      this.db.prepare(`DELETE FROM tools_password_vault WHERE user_id = ?1`).bind(this.userId),
    ])

    return (backups.results ?? []).map((row) => row.r2_key)
  }
}
