import { LIMITS } from '@shared/constants'
/** Note create, merge, trash, and restore methods. */
import { countText, deriveExcerpt, extractTags, normalizeLinkKey, parseFrontMatter, setFrontMatterValue, sortTagNames } from '@shared/markdown-utils'
import { utf8ByteLength } from '@shared/text-utils'
import { NOTE_COLUMNS_FULL, splitTags, type NoteRow } from '../db/rows'
import { FTS_QUEUE_CONFLICT_SQL, LINK_TARGET_SUBQUERY, buildNoteDerivedStatements, shiftSqlPlaceholders } from '../db/writes'
import { aiDeleteNeededSql, noteIndexQueueStatement } from '../mcp/ai-search'
import { sha256Hex } from '../lib/encoding'
import { trashPurgeStatements } from './notes-purge'
import type { NoteCreateInput, NoteDuplicateInput, NoteMergeInput, NoteMergeResult, NoteMutationResult, NoteRestoreInput, NoteTrashInput, NoteWriteResult } from './notes-types'
import { NotesStoreReading } from './notes-store-reading'
export abstract class NotesStoreLifecycle extends NotesStoreReading {

  // ----------------------------------------------------------------- writes

  /**
   * A note to create: every column the route has already validated and derived.
   *
   * `contentHash`, `excerpt`, `words` and `chars` are computed by the route because they are rules
   * about the text, not about the row; the store must not be the place that decides them twice.
   */
  async create(input: NoteCreateInput): Promise<NoteWriteResult> {
    const insert = this.db.prepare(
      `INSERT OR IGNORE INTO notes (id, user_id, folder_id, title, content, excerpt, rev, word_count, char_count,
         is_pinned, is_starred, is_archived, position, content_hash, created_at, updated_at)
       SELECT ?1, ?2, ?3, ?4, ?5, ?6, 1, ?7, ?8, ?9, ?10, 0, ?11, ?12, ?13, ?13
        WHERE ?3 IS NULL OR EXISTS (
          SELECT 1 FROM folders WHERE id = ?3 AND user_id = ?2 AND deleted_at IS NULL
        )`,
    )
      .bind(
        input.id, this.userId, input.folderId, input.title, input.content, input.excerpt,
        input.words, input.chars, input.isPinned ? 1 : 0, input.isStarred ? 1 : 0,
        input.now, input.contentHash, input.now,
      )
    const derived = buildNoteDerivedStatements({
      db: this.db,
      userId: this.userId,
      noteId: input.id,
      title: input.title,
      content: input.content,
      ftsEnabled: this.ftsEnabled,
      expectedRev: 1,
      expectedContentHash: input.contentHash,
      expectedTitle: input.title,
      expectedUpdatedAt: input.now,
    }).statements
    const createChange = this.db.prepare(
      `INSERT INTO changes (user_id, entity, entity_id, op, at)
       SELECT ?1, 'note', ?2, 'upsert', ?3
        WHERE EXISTS (
          SELECT 1 FROM notes
           WHERE id = ?2 AND user_id = ?1 AND rev = 1
             AND content_hash = ?4 AND title = ?5 AND created_at = ?3 AND updated_at = ?3
        )
       RETURNING seq`,
    ).bind(this.userId, input.id, input.now, input.contentHash, input.title)
    const readback = this.db.prepare(
      `SELECT ${NOTE_COLUMNS_FULL} FROM notes n WHERE n.id = ?1 AND n.user_id = ?2`,
    ).bind(input.id, this.userId)
    // One batch: the `INSERT OR IGNORE`, its derived rows, the guarded change record and the readback
    // either all land against the same revision or none of them describe the note to anyone.
    const batchResults = await this.db.batch([
      insert,
      ...derived,
      noteIndexQueueStatement(this.db, this.userId, input.id, 'embed', input.now),
      createChange,
      readback,
    ])
    return {
      row: (batchResults.at(-1) as D1Result<NoteRow>).results?.[0] ?? null,
      changeSeq: (batchResults.at(-2) as D1Result<{ seq: number }>).results?.[0]?.seq,
      created: Boolean(batchResults[0]?.meta.changes),
    }
  }

  /**
   * A copy of an existing note, kept in the same folder and archive state as the original.
   *
   * Unlike `create` the insert is not `OR IGNORE`, and the change record is unconditional: the id was
   * chosen by this method or already proved free, so a lost race here is a real failure the route
   * reports after re-checking the id.
   */
  async duplicate(input: NoteDuplicateInput): Promise<NoteWriteResult> {
    const insert = this.db.prepare(
      `INSERT INTO notes (id, user_id, folder_id, title, content, excerpt, rev, word_count, char_count,
         is_pinned, is_starred, is_archived, position, content_hash, created_at, updated_at)
       VALUES (?1, ?2, ?3, ?4, ?5, ?6, 1, ?7, ?8, 0, 0, ?9, ?10, ?11, ?12, ?12)`,
    )
      .bind(
        input.id, this.userId, input.folderId, input.title, input.content, input.excerpt,
        input.words, input.chars, input.isArchived, input.now, input.contentHash, input.now,
      )
    const derived = buildNoteDerivedStatements({
      db: this.db,
      userId: this.userId,
      noteId: input.id,
      title: input.title,
      content: input.content,
      ftsEnabled: this.ftsEnabled,
      expectedRev: 1,
      expectedContentHash: input.contentHash,
      expectedTitle: input.title,
      expectedUpdatedAt: input.now,
    }).statements
    const change = this.db.prepare(
      `INSERT INTO changes (user_id, entity, entity_id, op, at) VALUES (?1, 'note', ?2, 'upsert', ?3) RETURNING seq`,
    ).bind(this.userId, input.id, input.now)
    const readback = this.db.prepare(
      `SELECT ${NOTE_COLUMNS_FULL} FROM notes n WHERE n.id = ?1 AND n.user_id = ?2`,
    ).bind(input.id, this.userId)
    const batchResults = await this.db.batch([
      insert,
      ...derived,
      noteIndexQueueStatement(this.db, this.userId, input.id, 'embed', input.now),
      change,
      readback,
    ])
    return {
      row: (batchResults.at(-1) as D1Result<NoteRow>).results?.[0] ?? null,
      changeSeq: (batchResults.at(-2) as D1Result<{ seq: number }>).results?.[0]?.seq,
      created: true,
    }
  }

  async merge(input: NoteMergeInput): Promise<NoteMergeResult> {
    const { target, sources, now } = input
    const targetTags = sortTagNames([...new Set([...splitTags(target.tag_names), ...extractTags(target.content)])])
    const mergedTags = sortTagNames([...new Set([
      ...targetTags,
      ...sources.flatMap((source) => [...splitTags(source.tag_names), ...extractTags(source.content)]),
    ])])
    const sections = [
      target.content.trimEnd(),
      ...sources.map((source) => {
        const title = source.title.replace(/\s+/g, ' ').trim()
        const body = parseFrontMatter(source.content).body.trim()
        return `## ${title}${body ? `\n\n${body}` : ''}`
      }),
    ].filter(Boolean)
    let content = sections.join('\n\n---\n\n')
    if (JSON.stringify(mergedTags) !== JSON.stringify(targetTags))
      content = setFrontMatterValue(content, 'tags', mergedTags)
    if (utf8ByteLength(content) > LIMITS.contentMaxBytes)
      return { row: target, changeSeq: undefined, applied: false, merged: 0, tooLarge: true }

    const contentHash = await sha256Hex(content)
    const { words, chars } = countText(content)
    const sourceIds = sources.map((source) => source.id)
    const sourceKeys = sources.map((source) => normalizeLinkKey(source.title))
    const sourceValues = sources.flatMap((source) => [source.id, this.userId, source.rev])
    const sourceChecks = sources.map(() =>
      'EXISTS (SELECT 1 FROM notes WHERE id = ? AND user_id = ? AND rev = ? AND deleted_at IS NULL)').join(' AND ')
    const sourceIdsJson = JSON.stringify(sourceIds)
    const idPlaceholders = sourceIds.map(() => '?').join(', ')
    const keyPlaceholders = sourceKeys.map(() => '?').join(', ')
    const targetKey = normalizeLinkKey(target.title)
    // A D1 batch runs every statement even when an earlier guard matched zero rows, so "all or
    // nothing" is only true if *every* statement carries a guard tying it to the same target row:
    //  - prefix statements run before the target UPDATE and must see the pre-image the route read
    //    (rev + content_hash + title + updated_at), plus every source at the revision it read;
    //  - suffix statements run after the UPDATE and must see the exact post-image `patch` wrote
    //    (next rev + new content_hash + title + updated_at), plus the same source checks.
    // Without these a concurrent edit to the target would fail the UPDATE (applied=false → 409)
    // after the sources had already been trashed and their attachments and revisions moved onto it.
    const targetChecks = `EXISTS (SELECT 1 FROM notes WHERE id = ? AND user_id = ? AND rev = ?
      AND content_hash = ? AND title = ? AND updated_at = ? AND deleted_at IS NULL AND is_encrypted = 0)`
    const targetValues = [target.id, this.userId, target.rev, target.content_hash, target.title, target.updated_at]
    const preMergeGuard = `(${sourceChecks}) AND ${targetChecks}`
    const preMergeGuardValues = [...sourceValues, ...targetValues]
    const postTargetChecks = `EXISTS (SELECT 1 FROM notes WHERE id = ? AND user_id = ? AND rev = ?
      AND content_hash = ? AND title = ? AND updated_at = ?)`
    const postTargetValues = [target.id, this.userId, target.rev + 1, contentHash, target.title, now]
    const postMergeGuard = `(${sourceChecks}) AND ${postTargetChecks}`
    const postMergeGuardValues = [...sourceValues, ...postTargetValues]
    const guardedMove = (table: string, column: string) => this.db.prepare(
      `UPDATE ${table} SET ${column} = ? WHERE user_id = ? AND ${column} IN (${idPlaceholders})
        AND ${preMergeGuard}`,
    ).bind(target.id, this.userId, ...sourceIds, ...preMergeGuardValues)

    const retargetLinks = this.db.prepare(
      `UPDATE links SET target_note_id = ?, target_key = ?, target_title = ?
        WHERE user_id = ? AND (target_note_id IN (${idPlaceholders}) OR target_key IN (${keyPlaceholders}))
          AND ${postMergeGuard}`,
    ).bind(target.id, targetKey, target.title, this.userId, ...sourceIds, ...sourceKeys, ...postMergeGuardValues)
    const prefixStatements = [
      guardedMove('attachments', 'note_id'),
      guardedMove('note_versions', 'note_id'),
      guardedMove('chat_artifacts', 'note_id'),
      guardedMove('chat_conversations', 'note_id'),
      guardedMove('chat_memories', 'note_id'),
      guardedMove('chat_runs', 'note_id'),
      this.db.prepare(
        `UPDATE blog_pages SET published_at = NULL WHERE user_id = ? AND note_id IN (${idPlaceholders})
          AND ${preMergeGuard}`,
      ).bind(this.userId, ...sourceIds, ...preMergeGuardValues),
      this.db.prepare(
        `UPDATE blog_posts SET status = 'withdrawn' WHERE user_id = ? AND note_id IN (${idPlaceholders})
          AND ${preMergeGuard}`,
      ).bind(this.userId, ...sourceIds, ...preMergeGuardValues),
    ]
    const suffixStatements = [
      retargetLinks,
      this.db.prepare(
        `UPDATE notes SET deleted_at = ?, updated_at = ?, rev = rev + 1
          WHERE user_id = ? AND deleted_at IS NULL AND id IN (${idPlaceholders}) AND ${postMergeGuard}`,
      ).bind(now, now, this.userId, ...sourceIds, ...postMergeGuardValues),
      this.db.prepare(`DELETE FROM note_properties WHERE user_id = ? AND note_id IN (${idPlaceholders}) AND ${postMergeGuard}`)
        .bind(this.userId, ...sourceIds, ...postMergeGuardValues),
      this.db.prepare(`DELETE FROM note_task_reminders WHERE user_id = ? AND note_id IN (${idPlaceholders}) AND ${postMergeGuard}`)
        .bind(this.userId, ...sourceIds, ...postMergeGuardValues),
      this.db.prepare(`DELETE FROM ai_note_embeddings WHERE user_id = ? AND note_id IN (${idPlaceholders}) AND ${postMergeGuard}`)
        .bind(this.userId, ...sourceIds, ...postMergeGuardValues),
      this.db.prepare(`DELETE FROM rewrite_queue WHERE user_id = ? AND source_id IN (${idPlaceholders}) AND ${postMergeGuard}`)
        .bind(this.userId, ...sourceIds, ...postMergeGuardValues),
      // Every statement below re-checks `deleted_at IS NOT NULL`, so they only fire once the
      // guarded UPDATE above has actually trashed the sources.
      ...trashPurgeStatements(this.db, this.userId, sourceIdsJson, now, this.ftsEnabled),
    ]
    const patched = await this.patch({
      current: target,
      expectedRev: target.rev,
      columns: {
        content,
        content_hash: contentHash,
        excerpt: deriveExcerpt(content),
        word_count: words,
        char_count: chars,
      },
      title: target.title,
      content,
      contentHash,
      now,
      contentChanged: true,
      titleChanged: false,
      derive: target.deleted_at === null,
      snapshot: { preserve: true, bigChange: true },
      extraGuard: { sql: preMergeGuard, values: preMergeGuardValues },
      prefixStatements,
      suffixStatements,
    })
    return {
      row: patched.next,
      changeSeq: patched.changeSeq,
      applied: patched.applied,
      merged: patched.applied ? sources.length : 0,
      tooLarge: false,
    }
  }

  /**
   * Purge one page of trashed notes through every dependent table.
   *
   * The caller reads the page, hands the ids over and gets the batch results back, because it counts
   * the notes actually deleted — the last statement of the batch, not the first.
   */
  async purgeTrashed(ids: string[], now: number): Promise<D1Result<unknown>[]> {
    return await this.db.batch(
      trashPurgeStatements(this.db, this.userId, JSON.stringify(ids), now, this.ftsEnabled),
    ) as D1Result<unknown>[]
  }

  /**
   * Move a live note to the trash.
   *
   * No readback: the caller answers with the row it already held, patched with the same `deleted_at`,
   * `updated_at` and `rev` this batch wrote, so the client's revision matches without a second query.
   */
  async trash(input: NoteTrashInput): Promise<NoteMutationResult> {
    const { current, now, nextRev } = input
    const id = current.id
    const guard = `EXISTS (SELECT 1 FROM notes
      WHERE id = ?1 AND user_id = ?2 AND rev = ?3 AND deleted_at IS NOT NULL)`
    const statements = [
      this.db.prepare(
        `UPDATE notes SET deleted_at = ?1, updated_at = ?1, rev = ?2
          WHERE id = ?3 AND user_id = ?4 AND rev = ?5 AND deleted_at IS NULL`,
      ).bind(now, nextRev, id, this.userId, current.rev),
      this.db.prepare(`DELETE FROM links WHERE source_note_id = ?1 AND ${shiftSqlPlaceholders(guard, 1)}`)
        .bind(id, id, this.userId, nextRev),
      this.db.prepare(
        `UPDATE links SET target_note_id = ${LINK_TARGET_SUBQUERY}
          WHERE target_note_id = ?1 AND user_id = ?2 AND ${shiftSqlPlaceholders(guard, 2)}`,
      ).bind(id, this.userId, id, this.userId, nextRev),
    ]
    if (this.ftsEnabled) {
      statements.push(
        this.db.prepare(
           `INSERT INTO fts_index_queue (user_id, note_id, kind, created_at)
            SELECT ?1, ?2, 'delete', ?3 WHERE ${shiftSqlPlaceholders(guard, 3)}
            ${FTS_QUEUE_CONFLICT_SQL}`,
        ).bind(this.userId, id, now, id, this.userId, nextRev),
      )
    }
    statements.push(
      this.db.prepare(
        `INSERT OR REPLACE INTO ai_index_queue (user_id, note_id, kind, created_at)
         SELECT ?1, ?2, 'delete', ?3 WHERE ${shiftSqlPlaceholders(guard, 3)}
           AND ${aiDeleteNeededSql('?1', '?2')}`,
      ).bind(this.userId, id, now, id, this.userId, nextRev),
    )
    statements.push(
      this.db.prepare(
        `INSERT INTO changes (user_id, entity, entity_id, op, at)
         SELECT ?1, 'note', ?2, 'upsert', ?3 WHERE ${shiftSqlPlaceholders(guard, 3)}
         RETURNING seq`,
      ).bind(this.userId, id, now, id, this.userId, nextRev),
    )
    const results = await this.db.batch(statements)
    return {
      row: null,
      changeSeq: (results.at(-1) as D1Result<{ seq: number }>).results?.[0]?.seq,
      applied: Boolean(results[0]?.meta.changes),
    }
  }

  /**
   * Bring a trashed note back, rebuilding the derived rows the trash dropped.
   *
   * The restore re-derives tags, links and index rows from the body as if the title had changed, so a
   * note that comes back is searchable again without the client having to save it once more.
   */
  async restore(input: NoteRestoreInput): Promise<NoteMutationResult> {
    const { current, now, nextRev } = input
    const update = this.db.prepare(
      `UPDATE notes SET deleted_at = NULL, updated_at = ?1, rev = ?2
        WHERE id = ?3 AND user_id = ?4 AND rev = ?5 AND deleted_at IS NOT NULL`,
    ).bind(now, nextRev, current.id, this.userId, current.rev)
    const derived = current.is_encrypted === 1
      ? []
      : buildNoteDerivedStatements({
          db: this.db,
          userId: this.userId,
          noteId: current.id,
          title: current.title,
          content: current.content,
          ftsEnabled: this.ftsEnabled,
          titleChanged: true,
          expectedRev: nextRev,
          expectedContentHash: current.content_hash,
          expectedTitle: current.title,
          expectedUpdatedAt: now,
        }).statements
    const change = this.db.prepare(
      `INSERT INTO changes (user_id, entity, entity_id, op, at)
       SELECT ?1, 'note', ?2, 'upsert', ?3
        WHERE EXISTS (SELECT 1 FROM notes WHERE id = ?2 AND user_id = ?1 AND rev = ?4 AND deleted_at IS NULL)
       RETURNING seq`,
    ).bind(this.userId, current.id, now, nextRev)
    const readback = this.db.prepare(
      `SELECT ${NOTE_COLUMNS_FULL} FROM notes n WHERE n.id = ?1 AND n.user_id = ?2`,
    ).bind(current.id, this.userId)
    const batchResults = await this.db.batch([
      update,
      ...derived,
      ...(current.is_encrypted === 1 ? [] : [noteIndexQueueStatement(this.db, this.userId, current.id, 'embed', now)]),
      change,
      readback,
    ])
    return {
      row: (batchResults.at(-1) as D1Result<NoteRow>).results?.[0] ?? null,
      changeSeq: (batchResults.at(-2) as D1Result<{ seq: number }>).results?.[0]?.seq,
      applied: Boolean(batchResults[0]?.meta.changes),
    }
  }

  /**
   * Delete a trashed note for good, along with everything that pointed at it.
   *
   * Every statement is guarded on the same `id`/`user_id`/`rev`/`deleted_at` shape and the note delete
   * rides in the same batch, so a note that came back to life mid-request loses nothing. The orphaned
   * tags are pruned last: they can only be judged once this note's rows are gone.
   */
  async purge(current: NoteRow): Promise<{ changeSeq: number | undefined; deleted: boolean }> {
    const id = current.id
    const guard = `EXISTS (SELECT 1 FROM notes
      WHERE id = ?1 AND user_id = ?2 AND rev = ?3 AND deleted_at IS NOT NULL)`
    const guarded = (sql: string) => this.db
      .prepare(`${sql} AND ${shiftSqlPlaceholders(guard, 1)}`)
      .bind(id, id, this.userId, current.rev)
    const statements: D1PreparedStatement[] = [
      guarded(`DELETE FROM note_tags WHERE note_id = ?1`),
      guarded(`DELETE FROM links WHERE source_note_id = ?1`),
      this.db.prepare(
        `UPDATE links SET target_note_id = ${LINK_TARGET_SUBQUERY}
          WHERE target_note_id = ?1 AND user_id = ?2 AND ${shiftSqlPlaceholders(guard, 2)}`,
      ).bind(id, this.userId, id, this.userId, current.rev),
      guarded(`DELETE FROM note_versions WHERE note_id = ?1`),
      this.db.prepare(
        `DELETE FROM note_properties
          WHERE user_id = ?1 AND note_id = ?2 AND ${shiftSqlPlaceholders(guard, 2)}`,
      ).bind(this.userId, id, id, this.userId, current.rev),
      this.db.prepare(
        `DELETE FROM note_task_reminders
          WHERE user_id = ?1 AND note_id = ?2 AND ${shiftSqlPlaceholders(guard, 2)}`,
      ).bind(this.userId, id, id, this.userId, current.rev),
      this.db.prepare(
        `DELETE FROM mcp_operations
          WHERE user_id = ?1 AND instr(response_json, ?2) > 0
            AND ${shiftSqlPlaceholders(guard, 2)}`,
      ).bind(this.userId, id, id, this.userId, current.rev),
      this.db.prepare(
        `DELETE FROM share_asset_sessions
          WHERE slug IN (SELECT slug FROM shares WHERE note_id = ?1 AND user_id = ?2)
            AND ${shiftSqlPlaceholders(guard, 2)}`,
      ).bind(id, this.userId, id, this.userId, current.rev),
      guarded(`DELETE FROM shares WHERE note_id = ?1`),
      guarded(`UPDATE attachments SET note_id = NULL WHERE note_id = ?1`),
      // The chat's side of the same cascade. These four columns are written by the assistant, so the
      // notes store names their tables directly — the dependency already runs the other way (the
      // assistant reads `notes`), both apps share this one database, and nothing but this batch can make
      // the cleanup land with the delete. `tests/worker-layering.test.ts` forbids SQL in a route and a
      // store importing a route; it does not forbid this, and every statement keeps `user_id`.
      //
      // Which columns are nulled and which are deleted is per column, not per table:
      //  - an artifact and a conversation keep their own text, so only the pointer to the gone note is
      //    dropped; deleting the row would destroy writing the reader never asked to lose;
      //  - `chat_note_writes` exists only to say "this note came from that thread", so with the note gone
      //    the row has no remaining meaning and is deleted rather than left pointing at nothing;
      //  - a memory is a fact the reader kept; the note it was once written out as is a detail, so the
      //    pointer goes and the memory stays.
      // `updated_at` is deliberately untouched on the two lists that sort by it: a note being purged is
      // not the reader editing their memory or reopening a thread, and it should not reorder either list.
      this.db.prepare(
        `UPDATE chat_artifacts SET note_id = NULL
          WHERE user_id = ?1 AND note_id = ?2 AND ${shiftSqlPlaceholders(guard, 2)}`,
      ).bind(this.userId, id, id, this.userId, current.rev),
      this.db.prepare(
        `UPDATE chat_conversations SET note_id = NULL
          WHERE user_id = ?1 AND note_id = ?2 AND ${shiftSqlPlaceholders(guard, 2)}`,
      ).bind(this.userId, id, id, this.userId, current.rev),
      this.db.prepare(
        `DELETE FROM chat_note_writes
          WHERE user_id = ?1 AND note_id = ?2 AND ${shiftSqlPlaceholders(guard, 2)}`,
      ).bind(this.userId, id, id, this.userId, current.rev),
      this.db.prepare(
        `UPDATE chat_memories SET note_id = NULL
          WHERE user_id = ?1 AND note_id = ?2 AND ${shiftSqlPlaceholders(guard, 2)}`,
      ).bind(this.userId, id, id, this.userId, current.rev),
      // The run row is the account's history of what a schedule did, so it stays while the pointer to the
      // note that no longer exists goes.
      this.db.prepare(
        `UPDATE chat_runs SET note_id = NULL
          WHERE user_id = ?1 AND note_id = ?2 AND ${shiftSqlPlaceholders(guard, 2)}`,
      ).bind(this.userId, id, id, this.userId, current.rev),
      this.db.prepare(
        `DELETE FROM import_mappings
          WHERE user_id = ?1 AND entity = 'note' AND target_id = ?2
            AND EXISTS (SELECT 1 FROM notes
              WHERE id = ?2 AND user_id = ?1 AND rev = ?3 AND deleted_at IS NOT NULL)`,
      ).bind(this.userId, id, current.rev),
    ]
    if (this.ftsEnabled) {
      statements.push(
        this.db.prepare(
           `INSERT INTO fts_index_queue (user_id, note_id, kind, created_at)
            SELECT ?1, ?2, 'delete', ?3 WHERE ${shiftSqlPlaceholders(guard, 3)}
            ${FTS_QUEUE_CONFLICT_SQL}`,
        ).bind(this.userId, id, Date.now(), id, this.userId, current.rev),
      )
    }
    statements.push(
      this.db.prepare(
        `INSERT OR REPLACE INTO ai_index_queue (user_id, note_id, kind, created_at)
         SELECT ?1, ?2, 'delete', ?3 WHERE ${shiftSqlPlaceholders(guard, 3)}
           AND ${aiDeleteNeededSql('?1', '?2')}`,
      ).bind(this.userId, id, Date.now(), id, this.userId, current.rev),
    )
    statements.push(
      this.db.prepare(
        `INSERT INTO changes (user_id, entity, entity_id, op, at)
         SELECT ?1, 'note', ?2, 'delete', ?3 WHERE ${shiftSqlPlaceholders(guard, 3)}
         RETURNING seq`,
      ).bind(this.userId, id, Date.now(), id, this.userId, current.rev),
      this.db.prepare(
        `DELETE FROM notes WHERE id = ?1 AND user_id = ?2 AND rev = ?3 AND deleted_at IS NOT NULL`,
      ).bind(id, this.userId, current.rev),
      this.db.prepare(`DELETE FROM tags
        WHERE user_id = ?1 AND is_manual = 0
          AND NOT EXISTS (SELECT 1 FROM note_tags WHERE tag_id = tags.id)`)
        .bind(this.userId),
    )
    const results = await this.db.batch(statements)
    return {
      changeSeq: (results.at(-3) as D1Result<{ seq: number }>).results?.[0]?.seq,
      deleted: Boolean(results.at(-2)?.meta.changes),
    }
  }
}
