/** Password group query and maintenance methods. */
import type { PasswordGroup } from '@shared/tools/password/types'
import { ApiError } from '../../lib/errors'
import { MAX_GROUP_DEPTH, groupDepth, subtreeHeight, toGroup } from './password-store-support'
import type { GroupRow } from './password-store-support'
import { PasswordStoreVault } from './password-store-vault'
export abstract class PasswordStoreGroups extends PasswordStoreVault {

  // ---------------------------------------------------------------- Groups
  async getGroups(): Promise<PasswordGroup[]> {
    const { results } = await this.db
      .prepare(
        `SELECT id, user_id, name, parent_id, icon, sort, created_at, updated_at
         FROM tools_password_groups
         WHERE user_id = ?1
         ORDER BY sort ASC, id ASC`,
      )
      .bind(this.userId)
      .all<GroupRow>()

    return (results ?? []).map(toGroup)
  }

  /**
   * Rows per group. The client list is paged, so counting the loaded rows would label a group with
   * the page size instead of the vault; one GROUP BY answers it for every group at once.
   */
  async getGroupAccountCounts(): Promise<Record<string, number>> {
    const { results } = await this.db
      .prepare(
        `SELECT group_id, COUNT(*) AS count
         FROM tools_password_accounts
         WHERE user_id = ?1
         GROUP BY group_id`,
      )
      .bind(this.userId)
      .all<{ group_id: string; count: number }>()

    const counts: Record<string, number> = {}
    for (const row of results ?? []) counts[row.group_id] = row.count
    return counts
  }

  async getGroup(id: string): Promise<PasswordGroup | null> {
    const row = await this.db
      .prepare(
        `SELECT id, user_id, name, parent_id, icon, sort, created_at, updated_at
         FROM tools_password_groups
         WHERE user_id = ?1 AND id = ?2`,
      )
      .bind(this.userId, id)
      .first<GroupRow>()

    return row ? toGroup(row) : null
  }

  async createGroup(data: { id?: string; name: string; parentId?: string; icon?: string; sort?: number }): Promise<PasswordGroup> {
    const id = data.id || crypto.randomUUID()
    const parentId = data.parentId ?? ''
    if (parentId) {
      const groups = await this.getGroups()
      const parent = groups.find((group) => group.id === parentId)
      if (!parent) {
        throw ApiError.badRequest('Parent group not found')
      }
      if (groupDepth(groups, parentId) + 1 > MAX_GROUP_DEPTH) {
        throw ApiError.badRequest(`Groups cannot be nested deeper than ${MAX_GROUP_DEPTH} levels`)
      }
    }
    const icon = data.icon ?? ''
    const sort = data.sort ?? 0
    const now = Date.now()

    await this.db
      .prepare(
        `INSERT INTO tools_password_groups (user_id, id, name, parent_id, icon, sort, created_at, updated_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)`,
      )
      .bind(this.userId, id, data.name, parentId, icon, sort, now, now)
      .run()

    return {
      id,
      userId: this.userId,
      name: data.name,
      parentId,
      icon,
      sort,
      createdAt: now,
      updatedAt: now,
    }
  }

  async updateGroup(id: string, data: { name?: string; parentId?: string; icon?: string; sort?: number }): Promise<PasswordGroup> {
    const existing = await this.getGroup(id)
    if (!existing) {
      throw ApiError.notFound('Group not found')
    }

    const name = data.name !== undefined ? data.name : existing.name
    const parentId = data.parentId !== undefined ? data.parentId : existing.parentId
    if (parentId !== existing.parentId && parentId) {
      const groups = await this.getGroups()
      if (!groups.some((group) => group.id === parentId)) {
        throw ApiError.badRequest('Parent group not found')
      }
      if (parentId === id) {
        throw ApiError.badRequest('A group cannot be its own parent')
      }
      const seen = new Set<string>([id])
      let cursor = parentId
      while (cursor) {
        if (seen.has(cursor)) {
          throw ApiError.badRequest('A group cannot be moved under its own descendant')
        }
        seen.add(cursor)
        cursor = groups.find((group) => group.id === cursor)?.parentId ?? ''
      }
      const depth = groupDepth(groups, parentId) + 1
      if (depth + subtreeHeight(groups, id) - 1 > MAX_GROUP_DEPTH) {
        throw ApiError.badRequest(`Groups cannot be nested deeper than ${MAX_GROUP_DEPTH} levels`)
      }
    }
    const icon = data.icon !== undefined ? data.icon : existing.icon
    const sort = data.sort !== undefined ? data.sort : existing.sort
    const now = Date.now()

    await this.db
      .prepare(
        `UPDATE tools_password_groups
         SET name = ?1, parent_id = ?2, icon = ?3, sort = ?4, updated_at = ?5
         WHERE user_id = ?6 AND id = ?7`,
      )
      .bind(name, parentId, icon, sort, now, this.userId, id)
      .run()

    return {
      ...existing,
      name,
      parentId,
      icon,
      sort,
      updatedAt: now,
    }
  }

  async deleteGroup(id: string): Promise<void> {
    const existing = await this.getGroup(id)
    if (!existing) {
      throw ApiError.notFound('Group not found')
    }

    // Check subgroups
    const subgroup = await this.db
      .prepare(`SELECT 1 FROM tools_password_groups WHERE user_id = ?1 AND parent_id = ?2 LIMIT 1`)
      .bind(this.userId, id)
      .first()
    if (subgroup) {
      throw ApiError.badRequest('Cannot delete group with subgroups')
    }

    // Check accounts
    const account = await this.db
      .prepare(`SELECT 1 FROM tools_password_accounts WHERE user_id = ?1 AND group_id = ?2 LIMIT 1`)
      .bind(this.userId, id)
      .first()
    if (account) {
      throw ApiError.badRequest('Cannot delete group with accounts')
    }

    await this.db
      .prepare(`DELETE FROM tools_password_groups WHERE user_id = ?1 AND id = ?2`)
      .bind(this.userId, id)
      .run()
  }
}
