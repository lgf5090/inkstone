
import type { ScriptFolder, ScriptFolderInput, ScriptTag, ScriptTagInput, ScriptsHubOverview } from '@shared/scriptshub/types'
import { ApiError } from '../lib/errors'
import { newId, isValidId } from '../lib/id'
import { cleanColor, cleanFolderName, cleanTagName, clip, folderRow, tagRow } from './scriptshub-store-support'
import type { TagRow } from './scriptshub-store-support'
export class ScriptsHubFoldersRepository {
  constructor(
    protected readonly db: D1Database,
    protected readonly userId: string,
  ) {}

  get user(): string {
    return this.userId
  }

  // ---------------------------------------------------------------- folders

  async listFolders(): Promise<ScriptFolder[]> {
    const { results } = await this.db.prepare(
      `SELECT f.id, f.parent_id, f.name, f.icon, f.color, f.position, f.created_at, f.updated_at,
              COALESCE(c.snippet_count, 0) AS snippet_count
         FROM scriptshub_folders f
         LEFT JOIN (
           SELECT folder_id, COUNT(*) AS snippet_count
             FROM scriptshub_snippets
            WHERE user_id = ? AND deleted_at IS NULL AND folder_id IS NOT NULL
            GROUP BY folder_id
         ) c ON c.folder_id = f.id
        WHERE f.user_id = ?
        ORDER BY f.position, f.name COLLATE NOCASE`,
    ).bind(this.user, this.user).all<Parameters<typeof folderRow>[0]>()
    return results.map(folderRow)
  }

  async createFolder(input: ScriptFolderInput): Promise<ScriptFolder> {
    const name = cleanFolderName(input.name)
    const now = Date.now()
    const parentId = input.parentId ?? null
    if (parentId) await this.assertFolder(parentId)
    const siblings = await this.db.prepare(
      `SELECT id FROM scriptshub_folders WHERE user_id = ? AND parent_id IS ?`,
    ).bind(this.user, parentId).all<{ id: string }>()
    if (await this.siblingFolderNamed(parentId, name, null)) {
      throw ApiError.conflict('A folder with this name already exists here')
    }
    const id = input.id && isValidId(input.id) ? input.id : newId()
    const position = siblings.results.length
    const icon = input.icon === undefined ? null : clip(input.icon, 32) || null
    const color = cleanColor(input.color)
    await this.db.prepare(
      `INSERT INTO scriptshub_folders (user_id, id, parent_id, name, position, icon, color, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).bind(this.user, id, parentId, name, position, icon, color, now, now).run()
    const folder = (await this.listFolders()).find((entry) => entry.id === id)
    return folder ?? {
      id, parentId, name, icon, color, position, createdAt: now, updatedAt: now, snippetCount: 0,
    }
  }

  async updateFolder(id: string, input: Partial<ScriptFolderInput>): Promise<ScriptFolder> {
    const existing = await this.folderState(id)
    if (!existing) throw ApiError.notFound('Folder not found')
    const sets: string[] = []
    const binds: Array<string | number | null> = []
    const parentId = input.parentId !== undefined ? input.parentId : existing.parent_id
    const name = input.name !== undefined ? cleanFolderName(input.name) : existing.name
    // Moving a folder changes which sibling set its name has to be unique in, so the check runs for
    // every rename and every move, not only when `name` is in the patch.
    if (input.parentId !== undefined) {
      if (parentId === id) throw ApiError.badRequest('A folder cannot sit inside itself')
      if (parentId) {
        await this.assertFolder(parentId)
        const descendants = await this.folderDescendants(id)
        if (descendants.includes(parentId)) throw ApiError.badRequest('A folder cannot move into its own subtree')
      }
    }
    if (input.name !== undefined || input.parentId !== undefined) {
      if (await this.siblingFolderNamed(parentId, name, id)) {
        throw ApiError.conflict('A folder with this name already exists here')
      }
    }
    if (input.name !== undefined) {
      sets.push('name = ?')
      binds.push(name)
    }
    if (input.parentId !== undefined) {
      sets.push('parent_id = ?')
      binds.push(parentId)
    }
    if (input.icon !== undefined) {
      sets.push('icon = ?')
      binds.push(clip(input.icon, 32) || null)
    }
    if (input.color !== undefined) {
      sets.push('color = ?')
      binds.push(cleanColor(input.color))
    }
    // A move into another parent appends at the end; an explicit slot (the "move earlier/later"
    // menu) inserts at that index. The rows after the slot shift right first, in the same batch, so
    // two folders never share a position and the ordering survives the next read.
    const placing = input.position !== undefined || (input.parentId !== undefined && input.parentId !== existing.parent_id)
    if (!sets.length && !placing) throw ApiError.badRequest('Nothing to change')
    const statements: D1PreparedStatement[] = []
    if (placing) {
      const siblings = await this.db.prepare(
        `SELECT id, position FROM scriptshub_folders
          WHERE user_id = ? AND parent_id IS ? AND id <> ?
          ORDER BY position, name COLLATE NOCASE`,
      ).bind(this.user, parentId, id).all<{ id: string; position: number }>()
      const target = input.position === undefined
        ? siblings.results.length
        : Math.min(Math.max(0, Math.trunc(input.position)), siblings.results.length)
      // Renumber every remaining sibling to its final slot, leaving `target` for the moved row. This
      // also repairs slots that drifted (two folders at the same position) instead of inheriting them.
      siblings.results.forEach((sibling, slot) => {
        const next = slot >= target ? slot + 1 : slot
        if (sibling.position === next) return
        statements.push(this.db.prepare(
          'UPDATE scriptshub_folders SET position = ? WHERE user_id = ? AND id = ?',
        ).bind(next, this.user, sibling.id))
      })
      sets.push('position = ?')
      binds.push(target)
    }
    sets.push('updated_at = ?')
    binds.push(Date.now())
    statements.push(this.db.prepare(
      `UPDATE scriptshub_folders SET ${sets.join(', ')} WHERE user_id = ? AND id = ?`,
    ).bind(...binds, this.user, id))
    if (statements.length === 1) await statements[0]!.run()
    else await this.db.batch(statements)
    const folder = (await this.listFolders()).find((entry) => entry.id === id)
    if (!folder) throw ApiError.notFound('Folder not found')
    return folder
  }

  /**
   * Reorder one sibling set in a single batch: the ids named by the caller take slots 0..n-1 in the
   * given order and any siblings left out keep their relative order after them. Doing this in one
   * SQL batch avoids the per-folder PATCH storm whose sequential updates each renumbered the set.
   */
  async reorderFolders(parentId: string | null, ids: readonly string[]): Promise<void> {
    if (parentId) await this.assertFolder(parentId)
    if (new Set(ids).size !== ids.length) throw ApiError.badRequest('Folder ids must be unique')
    const { results: siblings } = await this.db.prepare(
      `SELECT id FROM scriptshub_folders
        WHERE user_id = ? AND parent_id IS ?
        ORDER BY position, name COLLATE NOCASE`,
    ).bind(this.user, parentId).all<{ id: string }>()
    const siblingIds = new Set(siblings.map((row) => row.id))
    if (ids.some((id) => !siblingIds.has(id))) {
      throw ApiError.badRequest('A folder is not a child of this parent')
    }
    const chosen = new Set(ids)
    const ordered = [...ids, ...siblings.map((row) => row.id).filter((id) => !chosen.has(id))]
    if (!ordered.length) return
    const now = Date.now()
    await this.db.batch(ordered.map((id, position) => this.db.prepare(
      'UPDATE scriptshub_folders SET position = ?, updated_at = ? WHERE user_id = ? AND id = ?',
    ).bind(position, now, this.user, id)))
  }

  /**
   * Delete a folder without orphaning what it held: its nested folders and snippets move up to the
   * folder's own parent, and the move and the delete are one batch. A snippet left pointing at a
   * deleted folder would be invisible in every folder view, which is worse than a moved one.
   */
  async deleteFolder(id: string): Promise<void> {
    const folder = await this.folderState(id)
    if (!folder) throw ApiError.notFound('Folder not found')
    const now = Date.now()
    const [{ results: children }, { results: siblings }] = await Promise.all([
      this.db.prepare('SELECT id, name, position FROM scriptshub_folders WHERE user_id = ? AND parent_id = ? ORDER BY position, name')
        .bind(this.user, id).all<{ id: string; name: string; position: number }>(),
      this.db.prepare('SELECT id, name, position FROM scriptshub_folders WHERE user_id = ? AND parent_id IS ? AND id <> ? ORDER BY position, name')
        .bind(this.user, folder.parent_id, id).all<{ id: string; name: string; position: number }>(),
    ])
    const usedNames = new Set(siblings.map((entry) => entry.name.toLowerCase()))
    const finalSiblings = siblings.map((entry) => ({ ...entry }))
    const statements: D1PreparedStatement[] = []
    for (const child of children) {
      let name = child.name
      for (let index = 2; usedNames.has(name.toLowerCase()); index++) name = `${child.name} (${index})`
      usedNames.add(name.toLowerCase())
      finalSiblings.push({ id: child.id, name, position: finalSiblings.length })
      statements.push(this.db.prepare(
        'UPDATE scriptshub_folders SET parent_id = ?, name = ?, updated_at = ? WHERE user_id = ? AND id = ?',
      ).bind(folder.parent_id, name, now, this.user, child.id))
    }
    finalSiblings.forEach((entry, position) => {
      statements.push(this.db.prepare('UPDATE scriptshub_folders SET position = ? WHERE user_id = ? AND id = ?')
        .bind(position, this.user, entry.id))
    })
    statements.push(
      this.db.prepare(
        'UPDATE scriptshub_snippets SET folder_id = ?, updated_at = ?, row_version = row_version + 1 WHERE user_id = ? AND folder_id = ?',
      ).bind(folder.parent_id, now, this.user, id),
      this.db.prepare('DELETE FROM scriptshub_folders WHERE user_id = ? AND id = ?').bind(this.user, id),
    )
    await this.db.batch(statements)
  }

  async folderState(id: string): Promise<{ parent_id: string | null; position: number; name: string } | null> {
    return this.db.prepare('SELECT parent_id, position, name FROM scriptshub_folders WHERE user_id = ? AND id = ?')
      .bind(this.user, id).first<{ parent_id: string | null; position: number; name: string }>()
  }

  async assertFolder(id: string): Promise<void> {
    const row = await this.folderState(id)
    if (!row) throw ApiError.badRequest('The folder does not exist')
  }

  async siblingFolderNamed(parentId: string | null, name: string, exceptId: string | null): Promise<boolean> {
    const row = await this.db.prepare(
      `SELECT 1 AS present FROM scriptshub_folders
        WHERE user_id = ? AND parent_id IS ? AND lower(name) = lower(?) AND id <> ? LIMIT 1`,
    ).bind(this.user, parentId, name, exceptId ?? '').first<{ present: number }>()
    return Boolean(row)
  }

  async folderDescendants(id: string): Promise<string[]> {
    const { results } = await this.db.prepare(
      `WITH RECURSIVE tree(id) AS (
         SELECT id FROM scriptshub_folders WHERE user_id = ? AND id = ?
         UNION
         SELECT f.id FROM scriptshub_folders f JOIN tree t ON f.parent_id = t.id WHERE f.user_id = ?
       )
       SELECT id FROM tree`,
    ).bind(this.user, id, this.user).all<{ id: string }>()
    return results.map((row) => row.id)
  }

  // ------------------------------------------------------------------- tags

  async listTags(): Promise<ScriptTag[]> {
    const { results } = await this.db.prepare(
      `SELECT t.id, t.name, t.parent_id, t.color, t.created_at, t.updated_at,
              COALESCE(c.snippet_count, 0) AS snippet_count
         FROM scriptshub_tags t
         LEFT JOIN (
           SELECT st.tag_id, COUNT(*) AS snippet_count
             FROM scriptshub_snippet_tags st
             JOIN scriptshub_snippets s ON s.user_id = st.user_id AND s.id = st.snippet_id
            WHERE st.user_id = ? AND s.deleted_at IS NULL
            GROUP BY st.tag_id
         ) c ON c.tag_id = t.id
        WHERE t.user_id = ?
        ORDER BY t.name COLLATE NOCASE`,
    ).bind(this.user, this.user).all<TagRow>()
    return results.map(tagRow)
  }

  async createTag(input: ScriptTagInput): Promise<ScriptTag> {
    const name = cleanTagName(input.name)
    const parentId = input.parentId ?? null
    if (parentId) await this.assertTag(parentId)
    if (await this.siblingTagNamed(parentId, name, null)) {
      throw ApiError.conflict('A tag with this name already exists here')
    }
    const id = input.id && isValidId(input.id) ? input.id : newId()
    const now = Date.now()
    const color = cleanColor(input.color)
    await this.db.prepare(
      `INSERT INTO scriptshub_tags (user_id, id, name, parent_id, color, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
    ).bind(this.user, id, name, parentId, color, now, now).run()
    const tag = (await this.listTags()).find((entry) => entry.id === id)
    return tag ?? {
      id, name, parentId, color, createdAt: now, updatedAt: now, snippetCount: 0,
    }
  }

  async updateTag(id: string, input: Partial<ScriptTagInput>): Promise<ScriptTag> {
    const existing = await this.db.prepare('SELECT parent_id, name FROM scriptshub_tags WHERE user_id = ? AND id = ?')
      .bind(this.user, id).first<{ parent_id: string | null; name: string }>()
    if (!existing) throw ApiError.notFound('Tag not found')
    const sets: string[] = []
    const binds: Array<string | number | null> = []
    const parentId = input.parentId !== undefined ? input.parentId : existing.parent_id
    const name = input.name !== undefined ? cleanTagName(input.name) : existing.name
    if (input.parentId !== undefined) {
      if (parentId === id) throw ApiError.badRequest('A tag cannot sit inside itself')
      if (parentId) await this.assertTag(parentId)
      const descendants = await this.tagDescendants(id)
      if (parentId && descendants.includes(parentId)) throw ApiError.badRequest('A tag cannot move into its own subtree')
    }
    if (input.name !== undefined || input.parentId !== undefined) {
      if (await this.siblingTagNamed(parentId, name, id)) throw ApiError.conflict('A tag with this name already exists here')
    }
    if (input.name !== undefined) {
      sets.push('name = ?')
      binds.push(name)
    }
    if (input.parentId !== undefined) {
      sets.push('parent_id = ?')
      binds.push(parentId)
    }
    if (input.color !== undefined) {
      sets.push('color = ?')
      binds.push(cleanColor(input.color))
    }
    if (!sets.length) throw ApiError.badRequest('Nothing to change')
    sets.push('updated_at = ?')
    binds.push(Date.now())
    await this.db.prepare(
      `UPDATE scriptshub_tags SET ${sets.join(', ')} WHERE user_id = ? AND id = ?`,
    ).bind(...binds, this.user, id).run()
    const tag = (await this.listTags()).find((entry) => entry.id === id)
    if (!tag) throw ApiError.notFound('Tag not found')
    return tag
  }

  async deleteTag(id: string): Promise<void> {
    const existing = await this.db.prepare('SELECT parent_id FROM scriptshub_tags WHERE user_id = ? AND id = ?')
      .bind(this.user, id).first<{ parent_id: string | null }>()
    if (!existing) throw ApiError.notFound('Tag not found')
    const [{ results: children }, { results: siblings }] = await Promise.all([
      this.db.prepare('SELECT id, name FROM scriptshub_tags WHERE user_id = ? AND parent_id = ? ORDER BY name COLLATE NOCASE')
        .bind(this.user, id).all<{ id: string; name: string }>(),
      this.db.prepare('SELECT name FROM scriptshub_tags WHERE user_id = ? AND parent_id IS ? AND id <> ?')
        .bind(this.user, existing.parent_id, id).all<{ name: string }>(),
    ])
    const usedNames = new Set(siblings.map((entry) => entry.name.toLowerCase()))
    const now = Date.now()
    const statements: D1PreparedStatement[] = []
    for (const child of children) {
      // Children move up to the deleted tag's parent; a name already used there gets the same
      // numbered suffix folder deletion uses so the sibling set stays unambiguous.
      let name = child.name
      for (let index = 2; usedNames.has(name.toLowerCase()); index++) name = `${child.name} (${index})`
      usedNames.add(name.toLowerCase())
      statements.push(this.db.prepare(
        'UPDATE scriptshub_tags SET parent_id = ?, name = ?, updated_at = ? WHERE user_id = ? AND id = ?',
      ).bind(existing.parent_id, name, now, this.user, child.id))
    }
    statements.push(
      this.db.prepare('DELETE FROM scriptshub_snippet_tags WHERE user_id = ? AND tag_id = ?').bind(this.user, id),
      this.db.prepare('DELETE FROM scriptshub_tags WHERE user_id = ? AND id = ?').bind(this.user, id),
    )
    await this.db.batch(statements)
  }

  async assertTag(id: string): Promise<void> {
    const row = await this.db.prepare('SELECT 1 AS present FROM scriptshub_tags WHERE user_id = ? AND id = ?')
      .bind(this.user, id).first<{ present: number }>()
    if (!row) throw ApiError.badRequest('The tag does not exist')
  }

  async siblingTagNamed(parentId: string | null, name: string, exceptId: string | null): Promise<boolean> {
    const row = await this.db.prepare(
      `SELECT 1 AS present FROM scriptshub_tags
        WHERE user_id = ? AND parent_id IS ? AND lower(name) = lower(?) AND id <> ? LIMIT 1`,
    ).bind(this.user, parentId, name, exceptId ?? '').first<{ present: number }>()
    return Boolean(row)
  }

  async tagDescendants(id: string): Promise<string[]> {
    const { results } = await this.db.prepare(
      `WITH RECURSIVE tree(id) AS (
         SELECT id FROM scriptshub_tags WHERE user_id = ? AND id = ?
         UNION
         SELECT t.id FROM scriptshub_tags t JOIN tree p ON t.parent_id = p.id WHERE t.user_id = ?
       )
       SELECT id FROM tree`,
    ).bind(this.user, id, this.user).all<{ id: string }>()
    return results.map((row) => row.id)
  }

  // --------------------------------------------------------------- overview

  async overview(): Promise<ScriptsHubOverview> {
    const [folders, tags, counts] = await Promise.all([
      this.listFolders(),
      this.listTags(),
      this.counts(),
    ])
    return { folders, tags, counts }
  }

  async counts(): Promise<ScriptsHubOverview['counts']> {
    const row = await this.db.prepare(
      `SELECT COUNT(CASE WHEN deleted_at IS NULL THEN 1 END) AS snippets,
              SUM(CASE WHEN deleted_at IS NULL AND is_favorite = 1 THEN 1 ELSE 0 END) AS favorites,
              SUM(CASE WHEN deleted_at IS NULL AND is_pinned = 1 THEN 1 ELSE 0 END) AS pinned,
              SUM(CASE WHEN deleted_at IS NULL AND is_deprecated = 1 THEN 1 ELSE 0 END) AS deprecated,
              SUM(CASE WHEN deleted_at IS NOT NULL THEN 1 ELSE 0 END) AS trash
         FROM scriptshub_snippets WHERE user_id = ?`,
    ).bind(this.user).first<{ snippets: number; favorites: number; pinned: number; deprecated: number; trash: number }>()
    const published = await this.db.prepare(
      `SELECT COUNT(DISTINCT p.snippet_id) AS published
         FROM scriptshub_publications p
         JOIN scriptshub_snippets s ON s.user_id = p.user_id AND s.id = p.snippet_id
        WHERE p.user_id = ? AND s.deleted_at IS NULL`,
    ).bind(this.user).first<{ published: number }>()
    return {
      snippets: Number(row?.snippets ?? 0),
      favorites: Number(row?.favorites ?? 0),
      pinned: Number(row?.pinned ?? 0),
      deprecated: Number(row?.deprecated ?? 0),
      published: Number(published?.published ?? 0),
      trash: Number(row?.trash ?? 0),
    }
  }
}
