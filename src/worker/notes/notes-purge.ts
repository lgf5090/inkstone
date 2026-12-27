import { aiDeleteNeededSql } from '../mcp/ai-search'
import { FTS_QUEUE_CONFLICT_SQL, LINK_TARGET_SUBQUERY, mcpOperationNoteIdSql, pruneOrphanTags } from '../db/writes'
import { logger } from '../lib/logger'
import {
  NOTES_TRASH_RETENTION_DAYS_DEFAULT,
  NOTES_TRASH_RETENTION_DAYS_MAX,
  NOTES_TRASH_RETENTION_DAYS_MIN,
} from '@shared/constants-notes'

/**
 * The dependent-table cleanup for one page of trashed note ids, in the order the cascade
 * needs: link retargeting before the notes go, share sessions before their shares.
 * Statements bind `?1` = account, `?2` = JSON id page, `?3` = timestamp.
 *
 * Every child-table write re-checks that the note is *still* trashed. The page is read before the
 * batch runs, so another device can restore one of its notes in between; without the guard that
 * batch would strip the tags, versions, shares and links of a note whose row itself survives (the
 * final delete already carries the same `deleted_at IS NOT NULL` predicate).
 *
 * A free function rather than a method because the bulk purge builds it per page and the batch test
 * builds it directly: neither wants a store that exists only to hold a connection.
 */
const DAY_MS = 86_400_000
const SWEEP_PAGE_SIZE = 100
const SWEEP_MAX_PAGES = 20

/**
 * Reads one account's trash retention window from the settings blob. Zero means the account asked
 * to keep trashed notes forever; an absent, malformed or out-of-range value falls back to the
 * default window so a bad blob can never turn into "never purge".
 */
function retentionDaysFromSettings(settingsJson: string | null | undefined): number {
  if (!settingsJson)
    return NOTES_TRASH_RETENTION_DAYS_DEFAULT
  try {
    const parsed = JSON.parse(settingsJson) as { notes?: { trashRetentionDays?: unknown } }
    const raw = parsed?.notes?.trashRetentionDays
    if (raw === 0)
      return 0
    if (typeof raw === 'number' && Number.isInteger(raw) && raw >= NOTES_TRASH_RETENTION_DAYS_MIN && raw <= NOTES_TRASH_RETENTION_DAYS_MAX)
      return raw
  }
  catch {
    // Malformed stored JSON: keep the default window instead of failing the whole hourly sweep.
    return NOTES_TRASH_RETENTION_DAYS_DEFAULT
  }
  return NOTES_TRASH_RETENTION_DAYS_DEFAULT
}

/**
 * Empties the trash for notes whose account-specific retention window has passed.
 *
 * Retention is a per-account setting (`notes.trashRetentionDays`, default 30 days, 0 = never), so
 * the sweep resolves the cutoff per owner instead of assuming one global window. Pages are bounded
 * per run so an account with a large trash cannot hold the hourly fire open.
 */
export async function purgeExpiredNotesTrash(db: D1Database, now: number, ftsEnabled: boolean): Promise<number> {
  const startedAt = Date.now()
  const owners = await db
    .prepare(`SELECT DISTINCT user_id FROM notes WHERE deleted_at IS NOT NULL`)
    .all<{ user_id: string }>()
  const ownerRows = owners.results ?? []
  let pages = 0
  let purged = 0
  for (const { user_id: userId } of ownerRows) {
    if (pages >= SWEEP_MAX_PAGES)
      break
    const stored = await db
      .prepare(`SELECT settings FROM users WHERE id = ?1`)
      .bind(userId)
      .first<{ settings: string | null }>()
    const days = retentionDaysFromSettings(stored?.settings)
    if (days <= 0)
      continue
    const cutoff = now - days * DAY_MS
    while (pages < SWEEP_MAX_PAGES) {
      const expired = await db
        .prepare(
          `SELECT id FROM notes
            WHERE user_id = ?1 AND deleted_at IS NOT NULL AND deleted_at < ?2
            ORDER BY deleted_at ASC, id ASC LIMIT ?3`,
        )
        .bind(userId, cutoff, SWEEP_PAGE_SIZE)
        .all<{ id: string }>()
      const ids = (expired.results ?? []).map((row) => row.id)
      if (!ids.length)
        break
      await db.batch(trashPurgeStatements(db, userId, JSON.stringify(ids), now, ftsEnabled))
      purged += ids.length
      pages++
      if (ids.length < SWEEP_PAGE_SIZE)
        break
    }
    await pruneOrphanTags(db, userId)
  }
  // Observability: the hourly sweep is bounded, so operators need the pages/purged/duration
  // figures to tell "nothing expired" apart from "hit the page cap and fell behind".
  logger.info('notes/trash', 'retention sweep finished', {
    purged,
    pages,
    owners: ownerRows.length,
    durationMs: Date.now() - startedAt,
  })
  return purged
}

export function trashPurgeStatements(
  db: D1Database,
  userId: string,
  idsJson: string,
  now: number,
  ftsEnabled: boolean,
): D1PreparedStatement[] {
  const inTrash = `IN (SELECT value FROM json_each(?2))`
  const stillTrashed = (idColumn: string) =>
    `EXISTS (SELECT 1 FROM notes still_trashed
       WHERE still_trashed.user_id = ?1 AND still_trashed.id = ${idColumn}
         AND still_trashed.deleted_at IS NOT NULL)`
  const cachedNoteId = mcpOperationNoteIdSql('mcp_operations.response_json')
  const operationNoteId = `COALESCE(mcp_operations.note_id, ${cachedNoteId})`
  const statements = [
    db.prepare(
      `DELETE FROM mcp_operations WHERE user_id = ?1
         AND (mcp_operations.note_id ${inTrash} OR (mcp_operations.note_id IS NULL AND ${cachedNoteId} ${inTrash}))
         AND ${stillTrashed(operationNoteId)}`,
    ).bind(userId, idsJson),
    db.prepare(
      `DELETE FROM note_properties WHERE user_id = ?1 AND note_id ${inTrash}
         AND ${stillTrashed('note_properties.note_id')}`,
    ).bind(userId, idsJson),
    db.prepare(
      `DELETE FROM note_task_reminders WHERE user_id = ?1 AND note_id ${inTrash}
         AND ${stillTrashed('note_task_reminders.note_id')}`,
    ).bind(userId, idsJson),
    db.prepare(
      `DELETE FROM note_tags WHERE note_id ${inTrash} AND ${stillTrashed('note_tags.note_id')}`,
    ).bind(userId, idsJson),
    db.prepare(
      `DELETE FROM links WHERE user_id = ?1 AND source_note_id ${inTrash}
         AND ${stillTrashed('links.source_note_id')}`,
    ).bind(userId, idsJson),
    db.prepare(
      `UPDATE links SET target_note_id = ${LINK_TARGET_SUBQUERY}
        WHERE user_id = ?1 AND target_note_id ${inTrash}
          AND ${stillTrashed('links.target_note_id')}`,
    ).bind(userId, idsJson),
    db.prepare(
      `DELETE FROM note_versions WHERE user_id = ?1 AND note_id ${inTrash}
         AND ${stillTrashed('note_versions.note_id')}`,
    ).bind(userId, idsJson),
    db.prepare(
      `DELETE FROM share_asset_sessions WHERE slug IN (
         SELECT slug FROM shares WHERE user_id = ?1 AND note_id ${inTrash}
           AND ${stillTrashed('shares.note_id')}
       )`,
    ).bind(userId, idsJson),
    db.prepare(
      `DELETE FROM shares WHERE user_id = ?1 AND note_id ${inTrash}
         AND ${stillTrashed('shares.note_id')}`,
    ).bind(userId, idsJson),
    db.prepare(
      `UPDATE attachments SET note_id = NULL WHERE user_id = ?1 AND note_id ${inTrash}
         AND ${stillTrashed('attachments.note_id')}`,
    ).bind(userId, idsJson),
    // The same chat-side cascade `purge` runs for one note; see the comment there for why each column is
    // nulled and why `chat_note_writes` is deleted instead.
    db.prepare(
      `UPDATE chat_artifacts SET note_id = NULL WHERE user_id = ?1 AND note_id ${inTrash}
         AND ${stillTrashed('chat_artifacts.note_id')}`,
    ).bind(userId, idsJson),
    db.prepare(
      `UPDATE chat_conversations SET note_id = NULL WHERE user_id = ?1 AND note_id ${inTrash}
         AND ${stillTrashed('chat_conversations.note_id')}`,
    ).bind(userId, idsJson),
    db.prepare(
      `DELETE FROM chat_note_writes WHERE user_id = ?1 AND note_id ${inTrash}
         AND ${stillTrashed('chat_note_writes.note_id')}`,
    ).bind(userId, idsJson),
    db.prepare(
      `UPDATE chat_memories SET note_id = NULL WHERE user_id = ?1 AND note_id ${inTrash}
         AND ${stillTrashed('chat_memories.note_id')}`,
    ).bind(userId, idsJson),
    db.prepare(
      `UPDATE chat_runs SET note_id = NULL WHERE user_id = ?1 AND note_id ${inTrash}
         AND ${stillTrashed('chat_runs.note_id')}`,
    ).bind(userId, idsJson),
    db.prepare(
      `DELETE FROM import_mappings WHERE user_id = ?1 AND entity = 'note' AND target_id ${inTrash}
         AND ${stillTrashed('import_mappings.target_id')}`,
    ).bind(userId, idsJson),
  ]
  if (ftsEnabled) {
    statements.push(
      db.prepare(
        `INSERT INTO fts_index_queue (user_id, note_id, kind, created_at)
         SELECT ?1, id, 'delete', ?3
           FROM notes WHERE user_id = ?1 AND deleted_at IS NOT NULL AND id ${inTrash}
         ${FTS_QUEUE_CONFLICT_SQL}`,
      ).bind(userId, idsJson, now),
    )
  }
  statements.push(
    db.prepare(
      `INSERT OR REPLACE INTO ai_index_queue (user_id, note_id, kind, created_at)
       SELECT ?1, id, 'delete', ?3
         FROM notes WHERE user_id = ?1 AND deleted_at IS NOT NULL AND id ${inTrash}
           AND ${aiDeleteNeededSql('?1', 'notes.id')}`,
    ).bind(userId, idsJson, now),
    db.prepare(
      `INSERT INTO changes (user_id, entity, entity_id, op, at)
       SELECT ?1, 'note', id, 'delete', ?3
         FROM notes WHERE user_id = ?1 AND deleted_at IS NOT NULL AND id ${inTrash}`,
    ).bind(userId, idsJson, now),
    // Snapshot which ids are actually leaving the trash so callers can reconcile their local
    // copies per batch instead of guessing from a row count; the DELETE below removes exactly these.
    db.prepare(
      `SELECT id FROM notes WHERE user_id = ?1 AND deleted_at IS NOT NULL AND id ${inTrash}`,
    ).bind(userId, idsJson),
    db.prepare(
      `DELETE FROM notes WHERE user_id = ?1 AND deleted_at IS NOT NULL AND id ${inTrash}`,
    ).bind(userId, idsJson),
  )
  return statements
}
