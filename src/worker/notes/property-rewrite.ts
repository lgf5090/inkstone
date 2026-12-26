/** Background batch rewrite for renaming or deleting a frontmatter property across live notes. */
import { LIMITS } from '@shared/constants'
import { countText, deleteFrontMatterValue, deriveExcerpt, renameFrontMatterValue } from '@shared/markdown-utils'
import { utf8ByteLength } from '@shared/text-utils'
import type { D1Database } from '@cloudflare/workers-types'
import { buildNoteDerivedStatements, shiftSqlPlaceholders } from '../db/writes'
import { sha256Hex } from '../lib/encoding'
import { newId } from '../lib/id'
import { versionRetentionOffsetSql } from './version-policy'

export const PROPERTY_REWRITE_BATCH = 200

interface PropertyRewriteNote {
  id: string
  title: string
  content: string
  rev: number
  updated_at: number
}

export interface PropertyRewriteOutcome {
  rewritten: number
  remaining: number
}

export async function rewritePropertyInNotes(
  db: D1Database,
  ftsEnabled: boolean,
  userId: string,
  fromKey: string,
  toKey: string | null,
  budget = PROPERTY_REWRITE_BATCH,
): Promise<PropertyRewriteOutcome> {
  const keyKey = fromKey.trim().toLocaleLowerCase()
  const limit = Math.max(1, Math.trunc(budget))
  const { results: candidates } = await db
    .prepare(
      `SELECT DISTINCT n.id FROM notes n
         JOIN note_properties p ON p.note_id = n.id AND p.user_id = n.user_id
        WHERE n.user_id = ?1 AND p.key_key = ?2
          AND n.deleted_at IS NULL AND n.is_encrypted = 0
        ORDER BY n.id ASC LIMIT ?3`,
    )
    .bind(userId, keyKey, limit + 1)
    .all<{ id: string }>()
  const ids = candidates.slice(0, limit).map((row) => row.id)
  let remaining = candidates.length > limit ? candidates.length - limit : 0
  let rewritten = 0
  let failed = false
  for (const id of ids) {
    let done = false
    for (let attempt = 0; attempt < 4; attempt++) {
      const current = await db
        .prepare(`SELECT id, title, content, rev, updated_at FROM notes WHERE id = ?1 AND user_id = ?2 AND deleted_at IS NULL AND is_encrypted = 0`)
        .bind(id, userId)
        .first<PropertyRewriteNote>()
      if (!current) {
        done = true
        break
      }
      const nextContent = toKey === null
        ? deleteFrontMatterValue(current.content, fromKey)
        : renameFrontMatterValue(current.content, fromKey, toKey)
      if (nextContent === current.content) {
        done = true
        break
      }
      const title = current.title
      const { words, chars } = countText(nextContent)
      const hash = await sha256Hex(nextContent)
      const now = Math.max(Date.now(), current.updated_at + 1)
      const nextRev = current.rev + 1
      const guard = `EXISTS (SELECT 1 FROM notes WHERE id = ?1 AND user_id = ?2 AND rev = ?3 AND content_hash = ?4 AND title = ?5 AND updated_at = ?6)`
      const guardValues = [current.id, userId, nextRev, hash, title, now] as const
      const statements = [
        db.prepare(
          `UPDATE notes SET content = ?1, excerpt = ?2, word_count = ?3, char_count = ?4,
             content_hash = ?5, rev = ?6, updated_at = ?7
           WHERE id = ?8 AND user_id = ?9 AND rev = ?10`,
        ).bind(nextContent, deriveExcerpt(nextContent), words, chars, hash, nextRev, now, current.id, userId, current.rev),
        db.prepare(
          `INSERT INTO note_versions (id, note_id, user_id, title, content, size, created_at)
           SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?7
            WHERE ${shiftSqlPlaceholders(guard, 7)}
              AND (NOT EXISTS (SELECT 1 FROM note_versions WHERE note_id = ?2)
                OR ?14 - COALESCE((SELECT MAX(created_at) FROM note_versions WHERE note_id = ?2), 0) > ?15)`,
        ).bind(
          newId(), current.id, userId, current.title, current.content, utf8ByteLength(current.content), now,
          ...guardValues, now, LIMITS.versionSnapshotIntervalMs,
        ),
        db.prepare(
          `DELETE FROM note_versions WHERE note_id = ?1
             AND ${shiftSqlPlaceholders(guard, 1)}
             AND id IN (
               SELECT id FROM note_versions WHERE note_id = ?1 ORDER BY created_at DESC, id DESC LIMIT -1 OFFSET ${versionRetentionOffsetSql('?3')})`,
        ).bind(current.id, ...guardValues),
        ...buildNoteDerivedStatements({
          db,
          userId,
          noteId: current.id,
          title,
          content: nextContent,
          ftsEnabled,
          titleChanged: false,
          previousTitle: title,
          expectedRev: nextRev,
          expectedContentHash: hash,
          expectedTitle: title,
          expectedUpdatedAt: now,
        }).statements,
        db.prepare(
          `INSERT INTO changes (user_id, entity, entity_id, op, at)
           SELECT ?1, 'note', ?2, 'upsert', ?3 WHERE ${shiftSqlPlaceholders(guard, 3)}`,
        ).bind(userId, current.id, now, ...guardValues),
      ]
      const [updated] = await db.batch(statements)
      if (updated?.meta.changes) {
        rewritten++
        done = true
        break
      }
    }
    if (!done) {
      failed = true
      break
    }
  }
  if (failed) remaining += 1
  return { rewritten, remaining }
}