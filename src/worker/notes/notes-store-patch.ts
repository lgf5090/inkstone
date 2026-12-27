/** Note content patching and link redirection methods. */
import { extractTags, normalizeLinkKey } from '@shared/markdown-utils'
import { utf8ByteLength } from '@shared/text-utils'
import { TAG_SEP_CODE, splitTags, type NoteRow } from '../db/rows'
import { LINK_TARGET_SUBQUERY, buildNoteDerivedStatements, mcpOperationNoteIdSql, shiftSqlPlaceholders } from '../db/writes'
import { FTS_NOTE_MATCH_SQL } from '../db/fts'
import { noteIndexQueueStatement } from '../mcp/ai-search'
import { newId } from '../lib/id'
import { versionRetentionOffsetSql } from './version-policy'
import { SNAPSHOT_INTERVAL_MS, sameTagSet } from './notes-store-helpers'
import type { NotePatchInput, NotePatchResult } from './notes-types'
import { NotesStoreVersions } from './notes-store-versions'
export abstract class NotesStorePatch extends NotesStoreVersions {

  // ----------------------------------------------------------------- updates

  /**
   * Apply one validated edit to a note, with the revision, derived rows and change record it implies.
   *
   * `columns` is the update's SET list, in the order the caller wrote it: the route decides which
   * columns actually differ from the row it read, and this decides how they reach the database.
   * `updated_at` and `rev` are appended here because every guarded write of this method ends with the
   * same revision the change record is later matched against.
   */
  async patch(input: NotePatchInput): Promise<NotePatchResult> {
    const { current, now } = input
    const id = current.id
    const nextRev = current.rev + 1
    const sets: string[] = []
    const binds: unknown[] = []
    for (const [column, value] of Object.entries(input.columns)) {
      binds.push(value)
      sets.push(`${column} = ?`)
    }
    binds.push(now)
    sets.push('updated_at = ?')
    binds.push(nextRev)
    sets.push('rev = ?')
    binds.push(id, this.userId, input.expectedRev)

    const extraGuard = input.extraGuard
    const extraValues = extraGuard?.values ?? []
    const mutationGuard = `EXISTS (SELECT 1 FROM notes
      WHERE id = ?1 AND user_id = ?2 AND rev = ?3
        AND content_hash = ?4 AND title = ?5 AND updated_at = ?6)`
    const mutationValues = [id, this.userId, nextRev, input.contentHash, input.title, now] as const

    const changesFolder = Object.prototype.hasOwnProperty.call(input.columns, 'folder_id')
    const folderGuard = changesFolder
      ? ' AND (? IS NULL OR EXISTS (SELECT 1 FROM folders WHERE id = ? AND user_id = ? AND deleted_at IS NULL))'
      : ''
    if (changesFolder) binds.push(input.columns.folder_id, this.userId)
    const update = this.db.prepare(
      `UPDATE notes SET ${sets.join(', ')}
        WHERE id = ? AND user_id = ? AND rev = ?${folderGuard}${extraGuard ? ` AND (${extraGuard.sql})` : ''}`,
    ).bind(...binds, ...extraValues)

    const prefixStatements = input.prefixStatements ?? []
    const suffixStatements = input.suffixStatements ?? []
    const statements: D1PreparedStatement[] = [...prefixStatements, update]
    let tags: string[] | null = null

    if (input.snapshot) {
      const snapshotId = newId()
      statements.push(
        this.db.prepare(
          `INSERT INTO note_versions (id, note_id, user_id, title, content, size, created_at)
           SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?7
            WHERE ${shiftSqlPlaceholders(mutationGuard, 7)}
              AND (?14 = 1
                   OR NOT EXISTS (SELECT 1 FROM note_versions WHERE note_id = ?2)
                   OR ?15 - COALESCE((SELECT MAX(created_at) FROM note_versions WHERE note_id = ?2), 0) > ?16
                   OR ?17 = 1)`,
        ).bind(
          snapshotId, id, this.userId, current.title, current.content, utf8ByteLength(current.content), now,
          ...mutationValues,
          input.snapshot.preserve ? 1 : 0, now, SNAPSHOT_INTERVAL_MS, input.snapshot.bigChange ? 1 : 0,
        ),
        this.db.prepare(
          `DELETE FROM note_versions WHERE note_id = ?1
             AND EXISTS (SELECT 1 FROM note_versions WHERE id = ?8)
             AND ${shiftSqlPlaceholders(mutationGuard, 1)}
             AND id IN (
               SELECT id FROM note_versions WHERE note_id = ?1 ORDER BY created_at DESC, id DESC LIMIT -1 OFFSET ${versionRetentionOffsetSql('?3')})`,
        ).bind(id, ...mutationValues, snapshotId),
      )
    }

    if (input.derive) {
      const derived = buildNoteDerivedStatements({
        db: this.db,
        userId: this.userId,
        noteId: id,
        title: input.title,
        content: input.content,
        ftsEnabled: this.ftsEnabled,
        titleChanged: input.titleChanged,
        previousTitle: current.title,
        expectedRev: nextRev,
        expectedContentHash: input.contentHash,
        expectedTitle: input.title,
        expectedUpdatedAt: now,
      })
      statements.push(...derived.statements)
      tags = derived.tags
      // The automatic tags are rebuilt from the new body, so the ones this note no longer uses can go
      // — but only when the set really moved, or an unrelated save would prune tags another note needs.
      if (input.contentChanged && !sameTagSet(splitTags(current.tag_names), derived.tags)) {
        statements.push(
          this.db.prepare(
            `DELETE FROM tags WHERE user_id = ?1 AND is_manual = 0
               AND ${shiftSqlPlaceholders(mutationGuard, 1)}
               AND NOT EXISTS (SELECT 1 FROM note_tags WHERE tag_id = tags.id)`,
          ).bind(this.userId, ...mutationValues),
        )
      }
    }

    if ((input.contentChanged || input.titleChanged) && input.indexable !== false) {
      statements.push(noteIndexQueueStatement(this.db, this.userId, id, 'embed', now))
    }

    // Whether another note already answers to either title decides the wiki-link rewrite, so
    // it rides along with the mutation instead of costing the rename path its own round trip.
    let ambiguityIndex = -1
    if (input.titleChanged) {
      ambiguityIndex = prefixStatements.length + statements.length
      statements.push(this.db.prepare(
        `SELECT 1 AS found FROM notes
          WHERE user_id = ?1 AND id <> ?2 AND deleted_at IS NULL AND title_key IN (?3, ?4)
          LIMIT 1`,
      ).bind(this.userId, id, normalizeLinkKey(current.title), normalizeLinkKey(input.title)))
    }

    if (input.sealing) {
      const previousKey = normalizeLinkKey(current.title)
      const guarded = (sql: string, values: unknown[]) => this.db.prepare(
        `${sql} AND ${shiftSqlPlaceholders(mutationGuard, values.length)}`,
      ).bind(...values, ...mutationValues)
      statements.push(
        guarded(`DELETE FROM note_versions WHERE note_id = ?1 AND user_id = ?2`, [id, this.userId]),
        guarded(`DELETE FROM ai_note_embeddings WHERE user_id = ?1 AND note_id = ?2`, [this.userId, id]),
        guarded(`DELETE FROM ai_index_queue WHERE user_id = ?1 AND note_id = ?2`, [this.userId, id]),
        guarded(`DELETE FROM fts_index_queue WHERE user_id = ?1 AND note_id = ?2`, [this.userId, id]),
        guarded(`DELETE FROM links WHERE user_id = ?1 AND (source_note_id = ?2 OR target_note_id = ?2 OR target_key = ?3)`,
          [this.userId, id, previousKey]),
        guarded(`DELETE FROM rewrite_queue WHERE user_id = ?1 AND source_id = ?2`, [this.userId, id]),
        guarded(`DELETE FROM share_asset_sessions WHERE slug IN (
          SELECT slug FROM shares WHERE note_id = ?1 AND user_id = ?2
        )`, [id, this.userId]),
        guarded(`UPDATE shares SET is_enabled = 0 WHERE user_id = ?1 AND note_id = ?2`, [this.userId, id]),
        guarded(`UPDATE blog_pages SET published_at = NULL WHERE user_id = ?1 AND note_id = ?2`, [this.userId, id]),
        guarded(`UPDATE blog_posts SET status = 'withdrawn' WHERE user_id = ?1 AND note_id = ?2`, [this.userId, id]),
        // Tags, frontmatter properties and task reminders were all derived from the plaintext;
        // leaving them behind would keep tag names and due dates readable after the body is sealed.
        guarded(`DELETE FROM note_tags WHERE note_id = ?1 AND EXISTS (
          SELECT 1 FROM tags t WHERE t.id = note_tags.tag_id AND t.user_id = ?2
        )`, [id, this.userId]),
        guarded(`DELETE FROM note_properties WHERE user_id = ?1 AND note_id = ?2`, [this.userId, id]),
        guarded(`DELETE FROM note_task_reminders WHERE user_id = ?1 AND note_id = ?2`, [this.userId, id]),
        // Idempotency caches and unsent webhook payloads carry the plaintext title and excerpt;
        // both have to go with the seal, while already delivered webhook history ages out by retention.
        guarded(`DELETE FROM mcp_operations WHERE user_id = ?1
          AND (note_id = ?2 OR (note_id IS NULL AND ${mcpOperationNoteIdSql('mcp_operations.response_json')} = ?2))`, [this.userId, id]),
        guarded(`DELETE FROM note_webhook_deliveries
          WHERE user_id = ?1 AND status IN ('pending', 'failed') AND instr(payload, ?2) > 0`, [this.userId, id]),
        this.db.prepare(
          `DELETE FROM tags WHERE user_id = ?1 AND is_manual = 0
             AND ${shiftSqlPlaceholders(mutationGuard, 1)}
             AND NOT EXISTS (SELECT 1 FROM note_tags WHERE tag_id = tags.id)`,
        ).bind(this.userId, ...mutationValues),
      )
      if (this.ftsEnabled) {
        statements.push(guarded(`DELETE FROM notes_fts WHERE ${FTS_NOTE_MATCH_SQL} AND user_id = ?2`, [id, this.userId]))
      }
    }

    statements.push(...suffixStatements)
    statements.push(
      this.db.prepare(
        `INSERT INTO changes (user_id, entity, entity_id, op, at)
         SELECT ?1, 'note', ?2, 'upsert', ?3
          WHERE ${shiftSqlPlaceholders(mutationGuard, 3)}
         RETURNING seq`,
      ).bind(this.userId, id, now, ...mutationValues),
    )

    const results = await this.db.batch(statements)
    // The route answers with the row it already holds, patched with exactly what this batch wrote, so a
    // save costs one read rather than two — and the client's revision matches the server's either way.
    const nextTags = input.contentChanged ? (tags ?? extractTags(input.content)) : null
    const next: NoteRow = { ...current, ...input.columns, updated_at: now, rev: nextRev }
    if (nextTags !== null) next.tag_names = nextTags.join(String.fromCharCode(TAG_SEP_CODE))
    return {
      applied: Boolean(results[prefixStatements.length]?.meta.changes),
      changeSeq: (results.at(-1) as D1Result<{ seq: number }>).results?.[0]?.seq,
      next,
      ambiguous: input.titleChanged && (results[ambiguityIndex]?.results?.length ?? 0) > 0,
    }
  }

  /**
   * Re-point the saved links at this note when its new title collides with another note's.
   *
   * The rename cannot rewrite other people's text — both titles would mean the same `[[link]]` — so
   * only the link table's resolved target moves, and only while the guarded row is still as written.
   */
  async retargetAmbiguousLinks(input: {
    noteId: string
    previousTitle: string
    title: string
    nextRev: number
    now: number
  }): Promise<void> {
    await this.db.prepare(
      `UPDATE links SET target_note_id = ${LINK_TARGET_SUBQUERY}
        WHERE user_id = ?1 AND target_key = ?2
          AND EXISTS (SELECT 1 FROM notes
            WHERE id = ?3 AND user_id = ?1 AND rev = ?4
              AND title = ?5 AND updated_at = ?6 AND deleted_at IS NULL)`,
    ).bind(
      this.userId,
      normalizeLinkKey(input.previousTitle),
      input.noteId,
      input.nextRev,
      input.title,
      input.now,
    ).run()
  }
}
