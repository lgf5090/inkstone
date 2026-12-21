/** MCP folder, tag and bulk-organization mutation helpers. */
import { normalizeOrganizerIcon, organizerColorOrNull } from '@shared/organizer-colors'
import { assertOrganizerQuota } from '../db/quota'
import { ApiError } from '../lib/errors'
import { isValidId, newId } from '../lib/id'
import { runIdempotent } from './operations'
import { folderPromotionOrder } from '../folders/store'
import { rewriteTagInNotes } from '../tags/store'
import { forEachConcurrent } from '../backup/concurrency'
import { organizeMcpNote } from './writes'
import { loadFolderOrNull, loadTagByName, loadTagOrNull, normalizeFolderName, normalizeTagName, notifyMutation, recordChange, validateFolderMoveDepth, validateFolderParent } from './mcp-library-support'
import type { LibraryContext } from './mcp-library-types'
export async function createMcpFolder(
  context: LibraryContext,
  input: {
    operationId: string
    folderId?: string
    name: string
    parentId?: string | null
    icon?: string | null
    color?: string | null
  },
) {
  const id = input.folderId ?? newId()
  if (!isValidId(id)) throw ApiError.badRequest('folder_id must be a valid Inkstone id')
  const request = { ...input, folderId: id }
  return runIdempotent({
    db: context.env.DB,
    userId: context.userId,
    operationId: input.operationId,
    tool: 'create_folder',
    request,
    recovery: { folderId: id },
    recover: async () => {
      const folder = await loadFolderOrNull(context.env.DB, context.userId, id)
      if (!folder) return null
      const matches = folder.parent_id === (input.parentId ?? null)
        && folder.name.toLowerCase() === normalizeFolderName(input.name).toLowerCase()
        && folder.icon === (input.icon ?? null)
        && folder.color === (input.color ?? null)
      return matches ? folder : null
    },
    execute: async () => {
      const name = normalizeFolderName(input.name)
      await validateFolderParent(context.env.DB, context.userId, input.parentId ?? null)
      await assertOrganizerQuota(context.env.DB, context.userId, 'folder')
      const collision = await context.env.DB.prepare(`SELECT 1 FROM folders WHERE id = ?1`)
        .bind(id).first()
      if (collision) throw ApiError.conflict('This folder id is already in use')
      const now = Date.now()
      const inserted = await context.env.DB.prepare(
        `INSERT INTO folders (id, user_id, parent_id, name, icon, color, position, created_at, updated_at)
         SELECT ?1, ?2, ?3, ?4, ?5, ?6,
           COALESCE(MAX(position), 0) + 1000, ?7, ?7 FROM folders
          WHERE user_id = ?2 AND parent_id IS ?3
            AND (?3 IS NULL OR EXISTS (SELECT 1 FROM folders
              WHERE id = ?3 AND user_id = ?2 AND deleted_at IS NULL))
            AND NOT EXISTS (SELECT 1 FROM folders
              WHERE user_id = ?2 AND parent_id IS ?3 AND lower(name) = lower(?4) AND deleted_at IS NULL)`,
      ).bind(
        id,
        context.userId,
        input.parentId ?? null,
        name,
        normalizeOrganizerIcon(input.icon),
        organizerColorOrNull(input.color),
        now,
      ).run()
      if (!inserted.meta.changes) throw ApiError.conflict('A sibling folder already uses this name')
      await recordChange(context, 'folder', id, 'upsert', now)
      return (await loadFolderOrNull(context.env.DB, context.userId, id))!
    },
  })
}

export async function createMcpTag(
  context: LibraryContext,
  input: { operationId: string; tagId?: string; name: string; color?: string | null },
) {
  const id = input.tagId ?? newId()
  if (!isValidId(id)) throw ApiError.badRequest('tag_id must be a valid Inkstone id')
  return runIdempotent({
    db: context.env.DB,
    userId: context.userId,
    operationId: input.operationId,
    tool: 'create_tag',
    request: { ...input, tagId: id },
    recovery: { tagId: id },
    recover: async () => {
      const tag = await loadTagOrNull(context.env.DB, context.userId, id)
      if (!tag) return null
      const matches = tag.name.toLowerCase() === normalizeTagName(input.name).toLowerCase()
        && tag.color === organizerColorOrNull(input.color)
      return matches ? tag : null
    },
    execute: async () => {
      const name = normalizeTagName(input.name)
      await assertOrganizerQuota(context.env.DB, context.userId, 'tag')
      const now = Date.now()
      const inserted = await context.env.DB.prepare(
        `INSERT INTO tags (id, user_id, name, color, is_manual, created_at)
         SELECT ?1, ?2, ?3, ?4, 1, ?5
          WHERE NOT EXISTS (SELECT 1 FROM tags WHERE user_id = ?2 AND name = ?3 COLLATE NOCASE)`,
      ).bind(id, context.userId, name, organizerColorOrNull(input.color), now).run()
      if (!inserted.meta.changes) throw ApiError.conflict('A tag with this name already exists')
      await recordChange(context, 'tag', id, 'upsert', now)
      return (await loadTagOrNull(context.env.DB, context.userId, id))!
    },
  })
}

export async function updateMcpTag(
  context: LibraryContext,
  input: { operationId: string; tagId: string; name?: string; color?: string | null },
) {
  return runIdempotent({
    db: context.env.DB,
    userId: context.userId,
    operationId: input.operationId,
    tool: 'update_tag',
    request: input,
    execute: async () => {
      const tag = await loadTagOrNull(context.env.DB, context.userId, input.tagId)
      if (!tag) throw ApiError.notFound('Tag not found')
      const color = input.color === undefined ? tag.color : organizerColorOrNull(input.color)
      if (input.name === undefined || normalizeTagName(input.name) === tag.name) {
        if (color !== tag.color) {
          const now = Date.now()
          const updated = await context.env.DB.prepare(
            `UPDATE tags SET color = ?1, is_manual = 1 WHERE id = ?2 AND user_id = ?3 AND color IS ?4`,
          ).bind(color, tag.id, context.userId, tag.color).run()
          if (!updated.meta.changes) throw ApiError.conflict('The tag changed elsewhere')
          await recordChange(context, 'tag', tag.id, 'upsert', now)
        }
        return { ok: true, affected: 0, tag: (await loadTagOrNull(context.env.DB, context.userId, tag.id))! }
      }

      const next = normalizeTagName(input.name)
      const existing = await loadTagByName(context.env.DB, context.userId, next, tag.id)
      const destinationName = existing?.name ?? next
      const rewrite = await rewriteTagInNotes(
        context.env,
        context.ftsEnabled,
        context.userId,
        tag.id,
        tag.name,
        destinationName,
      )
      try {
        const destination = await loadTagByName(context.env.DB, context.userId, destinationName)
        const now = Date.now()
        if (destination && destination.id !== tag.id) {
          const results = await context.env.DB.batch([
            context.env.DB.prepare(
              `INSERT OR IGNORE INTO note_tags (note_id, tag_id)
               SELECT note_id, ?1 FROM note_tags WHERE tag_id = ?2`,
            ).bind(destination.id, tag.id),
            context.env.DB.prepare(`DELETE FROM note_tags WHERE tag_id = ?1`).bind(tag.id),
            context.env.DB.prepare(
              `UPDATE tags SET color = COALESCE(?1, color), is_manual = 1 WHERE id = ?2 AND user_id = ?3`,
            ).bind(color, destination.id, context.userId),
            context.env.DB.prepare(`DELETE FROM tags WHERE id = ?1 AND user_id = ?2`).bind(tag.id, context.userId),
          ])
          if (!results[3]?.meta.changes) throw ApiError.conflict('The tag changed elsewhere')
          await recordChange(context, 'tag', destination.id, 'upsert', now)
          await recordChange(context, 'tag', tag.id, 'delete', now)
          return {
            ok: true,
            affected: rewrite.rewritten,
            tag: (await loadTagOrNull(context.env.DB, context.userId, destination.id))!,
          }
        }
        const updated = await context.env.DB.prepare(
          `UPDATE tags SET name = ?1, color = ?2, is_manual = 1
            WHERE id = ?3 AND user_id = ?4 AND name = ?5`,
        ).bind(destinationName, color, tag.id, context.userId, tag.name).run()
        if (!updated.meta.changes) throw ApiError.conflict('The tag changed elsewhere')
        await recordChange(context, 'tag', tag.id, 'upsert', now)
        return {
          ok: true,
          affected: rewrite.rewritten,
          tag: (await loadTagOrNull(context.env.DB, context.userId, tag.id))!,
        }
      } catch (error) {
        await rewrite.rollback()
        throw error
      }
    },
  })
}

export async function deleteMcpTag(
  context: LibraryContext,
  input: { operationId: string; tagId: string },
) {
  return runIdempotent({
    db: context.env.DB,
    userId: context.userId,
    operationId: input.operationId,
    tool: 'delete_tag',
    request: input,
    recover: async () => {
      const existing = await loadTagOrNull(context.env.DB, context.userId, input.tagId)
      return existing ? null : { ok: true, affected: 0, tag_id: input.tagId }
    },
    execute: async () => {
      const tag = await loadTagOrNull(context.env.DB, context.userId, input.tagId)
      if (!tag) throw ApiError.notFound('Tag not found')
      const rewrite = await rewriteTagInNotes(
        context.env,
        context.ftsEnabled,
        context.userId,
        tag.id,
        tag.name,
        null,
      )
      try {
        const results = await context.env.DB.batch([
          context.env.DB.prepare(`DELETE FROM note_tags WHERE tag_id = ?1`).bind(tag.id),
          context.env.DB.prepare(`DELETE FROM tags WHERE id = ?1 AND user_id = ?2 AND name = ?3`)
            .bind(tag.id, context.userId, tag.name),
        ])
        if (!results[1]?.meta.changes) throw ApiError.conflict('The tag changed elsewhere')
        await recordChange(context, 'tag', tag.id, 'delete', Date.now())
        return { ok: true, affected: rewrite.rewritten, tag_id: tag.id }
      } catch (error) {
        await rewrite.rollback()
        throw error
      }
    },
  })
}

export async function previewMcpTagChange(
  db: D1Database,
  userId: string,
  tagId: string,
  nextName?: string | null,
) {
  const tag = await loadTagOrNull(db, userId, tagId)
  if (!tag) throw ApiError.notFound('Tag not found')
  const normalizedName = nextName == null ? null : normalizeTagName(nextName)
  const [usage, destination] = await Promise.all([
    db.prepare(
      `SELECT COUNT(*) AS total FROM note_tags nt JOIN notes n ON n.id = nt.note_id
        WHERE n.user_id = ?1 AND nt.tag_id = ?2`,
    ).bind(userId, tagId).first<{ total: number }>(),
    normalizedName ? loadTagByName(db, userId, normalizedName, tagId) : Promise.resolve(null),
  ])
  return {
    tag,
    action: normalizedName ? 'rename' : 'delete',
    next_name: normalizedName,
    affected_notes: usage?.total ?? 0,
    merges_into: destination,
  }
}

export async function updateMcpFolder(
  context: LibraryContext,
  input: {
    operationId: string
    folderId: string
    expectedUpdatedAt: number
    name?: string
    parentId?: string | null
    icon?: string | null
    color?: string | null
  },
) {
  return runIdempotent({
    db: context.env.DB,
    userId: context.userId,
    operationId: input.operationId,
    tool: 'update_folder',
    request: input,
    execute: async () => {
      const current = await loadFolderOrNull(context.env.DB, context.userId, input.folderId)
      if (!current) throw ApiError.notFound('Folder not found')
      if (current.updated_at !== input.expectedUpdatedAt) throw ApiError.conflict('The folder changed elsewhere')
      const parentId = input.parentId === undefined ? current.parent_id : input.parentId
      await validateFolderParent(context.env.DB, context.userId, parentId, input.folderId)
      await validateFolderMoveDepth(context.env.DB, context.userId, input.folderId, parentId)
      const name = input.name === undefined ? current.name : normalizeFolderName(input.name)
      const now = Math.max(Date.now(), current.updated_at + 1)
      const update = context.env.DB.prepare(
        `UPDATE folders SET parent_id = ?1, name = ?2, icon = ?3, color = ?4, updated_at = ?5
          WHERE id = ?6 AND user_id = ?7 AND updated_at = ?8 AND deleted_at IS NULL
            AND NOT EXISTS (SELECT 1 FROM folders
              WHERE user_id = ?7 AND parent_id IS ?1 AND lower(name) = lower(?2)
                AND id != ?6 AND deleted_at IS NULL)`,
      ).bind(
        parentId,
        name,
        input.icon === undefined ? current.icon : normalizeOrganizerIcon(input.icon),
        input.color === undefined ? current.color : organizerColorOrNull(input.color),
        now,
        input.folderId,
        context.userId,
        current.updated_at,
      )
      const change = context.env.DB.prepare(
        `INSERT INTO changes (user_id, entity, entity_id, op, at)
         SELECT ?1, 'folder', ?2, 'upsert', ?3
          WHERE EXISTS (SELECT 1 FROM folders WHERE id = ?2 AND user_id = ?1 AND updated_at = ?3)`,
      ).bind(context.userId, input.folderId, now)
      const [updated] = await context.env.DB.batch([update, change])
      if (!updated?.meta.changes) throw ApiError.conflict('The folder changed or a sibling uses this name')
      await notifyMutation(context)
      return (await loadFolderOrNull(context.env.DB, context.userId, input.folderId))!
    },
  })
}

export async function removeMcpFolderAndPromote(
  context: LibraryContext,
  input: { operationId: string; folderId: string; expectedUpdatedAt: number },
) {
  return runIdempotent({
    db: context.env.DB,
    userId: context.userId,
    operationId: input.operationId,
    tool: 'remove_folder_and_promote_contents',
    request: input,
    recover: async () => {
      const folder = await loadFolderOrNull(context.env.DB, context.userId, input.folderId)
      return folder ? null : { ok: true, folder_id: input.folderId, promoted_to: null }
    },
    execute: async () => {
      const current = await loadFolderOrNull(context.env.DB, context.userId, input.folderId)
      if (!current) throw ApiError.notFound('Folder not found')
      if (current.updated_at !== input.expectedUpdatedAt) throw ApiError.conflict('The folder changed elsewhere')
      const conflict = await context.env.DB.prepare(
        `SELECT 1 FROM folders child JOIN folders sibling
           ON sibling.user_id = child.user_id AND sibling.parent_id IS ?1
          AND lower(sibling.name) = lower(child.name) AND sibling.id != child.id
          AND sibling.deleted_at IS NULL
          WHERE child.user_id = ?2 AND child.parent_id = ?3 AND child.deleted_at IS NULL LIMIT 1`,
      ).bind(current.parent_id, context.userId, current.id).first()
      if (conflict) throw ApiError.conflict('A promoted child would duplicate a sibling folder name')
      const now = Math.max(Date.now(), current.updated_at + 1)
      const promotionOrder = await folderPromotionOrder(context.env.DB, context.userId, current)
      const promotionJson = JSON.stringify(promotionOrder)
      const guard = `EXISTS (SELECT 1 FROM folders
        WHERE id = ?1 AND user_id = ?2 AND updated_at = ?3 AND deleted_at IS NULL)
        AND NOT EXISTS (
          SELECT 1 FROM folders child
          JOIN folders sibling
            ON sibling.user_id = child.user_id
           AND sibling.parent_id IS (
             SELECT parent_id FROM folders WHERE id = ?1 AND user_id = ?2
           )
           AND lower(sibling.name) = lower(child.name)
           AND sibling.deleted_at IS NULL
           AND sibling.id != ?1
           AND sibling.id != child.id
         WHERE child.parent_id = ?1 AND child.user_id = ?2 AND child.deleted_at IS NULL
        )`
      const results = await context.env.DB.batch([
        context.env.DB.prepare(
          `INSERT INTO changes (user_id, entity, entity_id, op, at)
           SELECT ?2, 'folder', json_extract(item.value, '$.id'), 'upsert', ?4
             FROM json_each(?5) item WHERE ${guard}`,
        ).bind(current.id, context.userId, current.updated_at, now, promotionJson),
        context.env.DB.prepare(
          `INSERT INTO changes (user_id, entity, entity_id, op, at)
           SELECT ?2, 'note', id, 'upsert', ?4 FROM notes
            WHERE folder_id = ?1 AND user_id = ?2 AND ${guard}`,
        ).bind(current.id, context.userId, current.updated_at, now),
        context.env.DB.prepare(
          `INSERT INTO changes (user_id, entity, entity_id, op, at)
           SELECT ?2, 'folder', ?1, 'delete', ?4 WHERE ${guard}`,
        ).bind(current.id, context.userId, current.updated_at, now),
        context.env.DB.prepare(
          `UPDATE folders SET deleted_at = ?4
            WHERE id = ?1 AND user_id = ?2 AND updated_at = ?3
              AND deleted_at IS NULL AND ${guard}`,
        ).bind(current.id, context.userId, current.updated_at, now),
        context.env.DB.prepare(
          `UPDATE folders SET
             parent_id = CASE WHEN parent_id = ?1 THEN ?4 ELSE parent_id END,
             position = COALESCE((
               SELECT json_extract(item.value, '$.position') FROM json_each(?6) item
                WHERE json_extract(item.value, '$.id') = folders.id
             ), position),
             updated_at = MAX(updated_at + 1, ?5)
            WHERE id IN (SELECT json_extract(item.value, '$.id') FROM json_each(?6) item)
              AND user_id = ?2 AND deleted_at IS NULL
              AND EXISTS (SELECT 1 FROM folders
                WHERE id = ?1 AND user_id = ?2 AND updated_at = ?3 AND deleted_at = ?5)`,
        ).bind(current.id, context.userId, current.updated_at, current.parent_id, now, promotionJson),
        context.env.DB.prepare(
          `UPDATE notes SET folder_id = ?4, updated_at = MAX(updated_at + 1, ?5), rev = rev + 1
            WHERE folder_id = ?1 AND user_id = ?2
              AND EXISTS (SELECT 1 FROM folders
                WHERE id = ?1 AND user_id = ?2 AND updated_at = ?3 AND deleted_at = ?5)`,
        ).bind(current.id, context.userId, current.updated_at, current.parent_id, now),
        context.env.DB.prepare(
          `DELETE FROM folders WHERE id = ?1 AND user_id = ?2 AND updated_at = ?3 AND deleted_at = ?4`,
        ).bind(current.id, context.userId, current.updated_at, now),
      ])
      if (!results[6]?.meta.changes) throw ApiError.conflict('The folder changed elsewhere')
      await notifyMutation(context)
      return { ok: true, folder_id: current.id, promoted_to: current.parent_id }
    },
  })
}

export async function previewMcpFolderRemoval(
  db: D1Database,
  userId: string,
  folderId: string,
) {
  const folder = await loadFolderOrNull(db, userId, folderId)
  if (!folder) throw ApiError.notFound('Folder not found')
  const [childrenResult, noteCount, conflictsResult] = await Promise.all([
    db.prepare(
      `SELECT id, name, position, updated_at FROM folders
        WHERE user_id = ?1 AND parent_id = ?2 AND deleted_at IS NULL
        ORDER BY position ASC, created_at ASC, id ASC`,
    ).bind(userId, folderId).all<{ id: string; name: string; position: number; updated_at: number }>(),
    db.prepare(
      `SELECT COUNT(*) AS total FROM notes WHERE user_id = ?1 AND folder_id = ?2`,
    ).bind(userId, folderId).first<{ total: number }>(),
    db.prepare(
      `SELECT child.id, child.name FROM folders child JOIN folders sibling
         ON sibling.user_id = child.user_id AND sibling.parent_id IS ?1
        AND lower(sibling.name) = lower(child.name) AND sibling.id != child.id
        AND sibling.deleted_at IS NULL
        WHERE child.user_id = ?2 AND child.parent_id = ?3 AND child.deleted_at IS NULL`,
    ).bind(folder.parent_id, userId, folderId).all<{ id: string; name: string }>(),
  ])
  return {
    folder,
    destination_parent_id: folder.parent_id,
    notes_to_promote: noteCount?.total ?? 0,
    child_folders_to_promote: childrenResult.results,
    conflicts: conflictsResult.results,
    can_apply: conflictsResult.results.length === 0,
  }
}

export const BULK_ORGANIZE_CONCURRENCY = 4

export async function bulkOrganizeMcpNotes(
  context: LibraryContext,
  operationId: string,
  items: Array<{
    noteId: string
    expectedRev: number
    folderId?: string | null
    starred?: boolean
    archived?: boolean
    pinned?: boolean
  }>,
) {
  // Results stay in request order, but the items are no longer strictly serial: each one is
  // an idempotent, revision-guarded write, so a 20-item call used to pay 120–140 sequential
  // D1 round trips (≈1.2–3.5 s) to flip twenty flags.
  const results: Array<Record<string, unknown>> = new Array(items.length)
  await forEachConcurrent(items, BULK_ORGANIZE_CONCURRENCY, async (item, index) => {
    try {
      const note = await organizeMcpNote(context, {
        operationId: `${operationId.slice(0, 88)}:${String(index).padStart(2, '0')}`,
        ...item,
      })
      results[index] = { note_id: item.noteId, ok: true, rev: note.rev }
    } catch (error) {
      results[index] = {
        note_id: item.noteId,
        ok: false,
        error: error instanceof Error ? error.message : String(error),
      }
    }
  })
  return { results }
}
