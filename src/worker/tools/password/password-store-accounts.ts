/** Password account query, CRUD, and bulk operation methods. */
import type { PasswordAccount } from '@shared/tools/password/types'
import { ApiError } from '../../lib/errors'
import { MAX_ACCOUNT_PAGE, RESTORE_MAX_ACCOUNTS, encodeAccountCursor, decodeAccountCursor, runBatched, toAccount } from './password-store-support'
import type { AccountRow } from './password-store-support'
import { PasswordStoreGroups } from './password-store-groups'
export abstract class PasswordStoreAccounts extends PasswordStoreGroups {

  // ---------------------------------------------------------------- Accounts
  async getAccounts(groupId?: string): Promise<PasswordAccount[]> {
    if (groupId) {
      const { results } = await this.db
        .prepare(
          `SELECT id, user_id, group_id, title, username, password, link, remark, totp_secret, is_favorite, sort, created_at, updated_at
           FROM tools_password_accounts
           WHERE user_id = ?1 AND group_id = ?2
           ORDER BY sort ASC, id ASC
           LIMIT ?3`,
        )
        .bind(this.userId, groupId, RESTORE_MAX_ACCOUNTS + 1)
        .all<AccountRow>()
      const rows = results ?? []
      if (rows.length > RESTORE_MAX_ACCOUNTS) {
        throw ApiError.badRequest(`Vault exceeds the ${RESTORE_MAX_ACCOUNTS} account limit for whole-vault reads`)
      }
      return rows.map(toAccount)
    }

    const { results } = await this.db
      .prepare(
        `SELECT id, user_id, group_id, title, username, password, link, remark, totp_secret, is_favorite, sort, created_at, updated_at
         FROM tools_password_accounts
         WHERE user_id = ?1
         ORDER BY sort ASC, id ASC
         LIMIT ?2`,
      )
      .bind(this.userId, RESTORE_MAX_ACCOUNTS + 1)
      .all<AccountRow>()

    const rows = results ?? []
    if (rows.length > RESTORE_MAX_ACCOUNTS) {
      throw ApiError.badRequest(`Vault exceeds the ${RESTORE_MAX_ACCOUNTS} account limit for whole-vault reads`)
    }
    return rows.map(toAccount)
  }

  /**
   * One page of the list, ordered by `(sort, id)` with a keyset cursor.
   *
   * The cursor carries the last row's `sort` and `id` rather than an offset: rows move while the
   * reader scrolls (a save, a drag, another tab), and an offset would then repeat or skip rows.
   */
  async getAccountsPage(options: {
    limit: number
    cursor?: string
    groupId?: string
  }): Promise<{ items: PasswordAccount[]; nextCursor: string | null }> {
    const limit = Math.min(Math.max(Math.floor(options.limit), 1), MAX_ACCOUNT_PAGE)
    const conditions = ['user_id = ?1']
    const bindings: Array<string | number> = [this.userId]

    if (options.groupId) {
      conditions.push(`group_id = ?${bindings.length + 1}`)
      bindings.push(options.groupId)
    }
    if (options.cursor) {
      const cursor = decodeAccountCursor(options.cursor)
      if (!cursor) throw ApiError.badRequest('Invalid account cursor')
      conditions.push(`(sort > ?${bindings.length + 1} OR (sort = ?${bindings.length + 1} AND id > ?${bindings.length + 2}))`)
      bindings.push(cursor.sort, cursor.id)
    }

    // One extra row tells us whether another page exists without a second COUNT query.
    const { results } = await this.db
      .prepare(
        `SELECT id, user_id, group_id, title, username, password, link, remark, totp_secret, is_favorite, sort, created_at, updated_at
         FROM tools_password_accounts
         WHERE ${conditions.join(' AND ')}
         ORDER BY sort ASC, id ASC
         LIMIT ?${bindings.length + 1}`,
      )
      .bind(...bindings, limit + 1)
      .all<AccountRow>()

    const rows = results ?? []
    const pageRows = rows.slice(0, limit)
    const last = pageRows[pageRows.length - 1]
    return {
      items: pageRows.map(toAccount),
      nextCursor: rows.length > limit && last ? encodeAccountCursor(last.sort, last.id) : null,
    }
  }

  async getAccount(id: string): Promise<PasswordAccount | null> {
    const row = await this.db
      .prepare(
        `SELECT id, user_id, group_id, title, username, password, link, remark, totp_secret, is_favorite, sort, created_at, updated_at
         FROM tools_password_accounts
         WHERE user_id = ?1 AND id = ?2`,
      )
      .bind(this.userId, id)
      .first<AccountRow>()

    return row ? toAccount(row) : null
  }

  async createAccount(data: {
    id?: string
    groupId: string
    title?: string
    username?: string
    password?: string
    link?: string
    remark?: string
    totpSecret?: string
    isFavorite?: boolean
    sort?: number
  }): Promise<PasswordAccount> {
    // A group id the tenant does not own used to be inserted verbatim, which produced rows no view
    // could reach (they are filtered by a group the client never selects). Refusing here keeps the
    // dangling-row class out of the table instead of cleaning it up later.
    const group = await this.getGroup(data.groupId)
    if (!group) {
      throw ApiError.badRequest('Target group not found')
    }

    const id = data.id || crypto.randomUUID()
    const title = data.title ?? ''
    const username = data.username ?? ''
    const password = data.password ?? ''
    const link = data.link ?? ''
    const remark = data.remark ?? ''
    const totpSecret = data.totpSecret ?? ''
    const isFavorite = data.isFavorite ? 1 : 0
    const sort = data.sort ?? 0
    const now = Date.now()

    await this.db
      .prepare(
        `INSERT INTO tools_password_accounts (
           user_id, id, group_id, title, username, password, link, remark, totp_secret, is_favorite, sort, created_at, updated_at
         ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13)`,
      )
      .bind(
        this.userId,
        id,
        data.groupId,
        title,
        username,
        password,
        link,
        remark,
        totpSecret,
        isFavorite,
        sort,
        now,
        now,
      )
      .run()

    return {
      id,
      userId: this.userId,
      groupId: data.groupId,
      title,
      username,
      password,
      link,
      remark,
      totpSecret,
      isFavorite: Boolean(isFavorite),
      sort,
      createdAt: now,
      updatedAt: now,
    }
  }

  async updateAccount(
    id: string,
    data: {
      groupId?: string
      title?: string
      username?: string
      password?: string
      link?: string
      remark?: string
      totpSecret?: string
      isFavorite?: boolean
      sort?: number
      expectedUpdatedAt?: number
    },
  ): Promise<PasswordAccount> {
    const existing = await this.getAccount(id)
    if (!existing) {
      throw ApiError.notFound('Account not found')
    }
    if (data.expectedUpdatedAt !== undefined && data.expectedUpdatedAt !== existing.updatedAt) {
      throw ApiError.conflict('This account changed in another tab. Refresh before saving again.')
    }

    if (data.groupId !== undefined && data.groupId !== existing.groupId) {
      const group = await this.getGroup(data.groupId)
      if (!group) {
        throw ApiError.badRequest('Target group not found')
      }
    }

    const groupId = data.groupId !== undefined ? data.groupId : existing.groupId
    const title = data.title !== undefined ? data.title : existing.title
    const username = data.username !== undefined ? data.username : existing.username
    const password = data.password !== undefined ? data.password : existing.password
    const link = data.link !== undefined ? data.link : existing.link
    const remark = data.remark !== undefined ? data.remark : existing.remark
    const totpSecret = data.totpSecret !== undefined ? data.totpSecret : existing.totpSecret
    const isFavorite = data.isFavorite !== undefined ? (data.isFavorite ? 1 : 0) : (existing.isFavorite ? 1 : 0)
    const sort = data.sort !== undefined ? data.sort : existing.sort
    const now = Date.now()

    await this.db
      .prepare(
        `UPDATE tools_password_accounts
         SET group_id = ?1, title = ?2, username = ?3, password = ?4, link = ?5, remark = ?6,
             totp_secret = ?7, is_favorite = ?8, sort = ?9, updated_at = ?10
         WHERE user_id = ?11 AND id = ?12`,
      )
      .bind(
        groupId,
        title,
        username,
        password,
        link,
        remark,
        totpSecret,
        isFavorite,
        sort,
        now,
        this.userId,
        id,
      )
      .run()

    return {
      ...existing,
      groupId,
      title,
      username,
      password,
      link,
      remark,
      totpSecret,
      isFavorite: Boolean(isFavorite),
      sort,
      updatedAt: now,
    }
  }

  async deleteAccount(id: string): Promise<void> {
    await this.db
      .prepare(`DELETE FROM tools_password_accounts WHERE user_id = ?1 AND id = ?2`)
      .bind(this.userId, id)
      .run()
  }

  async batchDeleteAccounts(accountIds: string[]): Promise<void> {
    if (accountIds.length === 0) return
    const statements = accountIds.map((id) =>
      this.db
        .prepare(`DELETE FROM tools_password_accounts WHERE user_id = ?1 AND id = ?2`)
        .bind(this.userId, id),
    )
    await runBatched(this.db, statements)
  }

  async batchMoveAccounts(accountIds: string[], targetGroupId: string): Promise<void> {
    if (accountIds.length === 0) return
    const group = await this.getGroup(targetGroupId)
    if (!group) {
      throw ApiError.badRequest('Target group not found')
    }

    const now = Date.now()
    const statements = accountIds.map((id) =>
      this.db
        .prepare(
          `UPDATE tools_password_accounts
           SET group_id = ?1, updated_at = ?2
           WHERE user_id = ?3 AND id = ?4`,
        )
        .bind(targetGroupId, now, this.userId, id),
    )
    await runBatched(this.db, statements)
  }

  async reorderAccounts(accounts: Array<{ id: string; sort: number }>): Promise<void> {
    if (accounts.length === 0) return
    const now = Date.now()
    const statements = accounts.map((acc) =>
      this.db
        .prepare(
          `UPDATE tools_password_accounts
           SET sort = ?1, updated_at = ?2
           WHERE user_id = ?3 AND id = ?4`,
        )
        .bind(acc.sort, now, this.userId, acc.id),
    )
    await runBatched(this.db, statements)
  }

  async batchImportAccounts(
    groupId: string,
    accounts: Array<{
      id?: string
      title?: string
      username?: string
      password?: string
      link?: string
      remark?: string
      totpSecret?: string
      sort?: number
    }>,
  ): Promise<PasswordAccount[]> {
    const group = await this.getGroup(groupId)
    if (!group) {
      throw ApiError.badRequest('Target group not found')
    }

    const now = Date.now()
    const created: PasswordAccount[] = []
    const statements: D1PreparedStatement[] = []

    for (let i = 0; i < accounts.length; i++) {
      const item = accounts[i]
      const id = item.id || crypto.randomUUID()
      const title = item.title ?? ''
      const username = item.username ?? ''
      const password = item.password ?? ''
      const link = item.link ?? ''
      const remark = item.remark ?? ''
      const totpSecret = item.totpSecret ?? ''
      const sort = item.sort ?? i

      statements.push(
        this.db
          .prepare(
            `INSERT INTO tools_password_accounts (
               user_id, id, group_id, title, username, password, link, remark, totp_secret, is_favorite, sort, created_at, updated_at
             ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13)`,
          )
          .bind(
            this.userId,
            id,
            groupId,
            title,
            username,
            password,
            link,
            remark,
            totpSecret,
            0,
            sort,
            now,
            now,
          ),
      )

      created.push({
        id,
        userId: this.userId,
        groupId,
        title,
        username,
        password,
        link,
        remark,
        totpSecret,
        isFavorite: false,
        sort,
        createdAt: now,
        updatedAt: now,
      })
    }

    if (statements.length > 0) {
      await runBatched(this.db, statements)
    }

    return created
  }
}
