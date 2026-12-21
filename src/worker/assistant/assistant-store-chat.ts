/** Artifacts, messages, saved messages and answer versions. */
import { MAX_ARTIFACT_VERSIONS, MAX_TURN_SCOPES, clipSuggestionList } from '@shared/assistant'
import type { AssistantArtifact, AssistantArtifactVersion, AssistantMessage, AssistantSource, AssistantTurnScope, MessageFeedback, ToolActivity, SavedMessage } from '@shared/assistant'
import { MAX_ARTIFACT_CONTENT_CHARS, MAX_ARTIFACT_TITLE_CHARS, MAX_ANSWER_VERSIONS, MAX_CHAT_ATTACHMENTS, clipReasoning, type AssistantAnswerVersion } from '@shared/assistant'
import { newId } from '../lib/id'
import { ArtifactVersionConflictError } from './assistant-store-chat-rows'
import { ATTACHMENT_DELETE_BATCH, Query, num } from './assistant-store-core'
import { idReadChunks } from './assistant-store-maintenance'
import { ANSWER_VERSION_COLUMNS, MESSAGE_COLUMNS, MESSAGE_ORDER, MESSAGE_VERSION_COUNT, SAVED_MESSAGE_EXCERPT_READ_CHARS, encodeFeedback, excerptOf, toAnswerVersion, toMessage } from './assistant-store-messages'
import { ARTIFACT_COLUMNS, ARTIFACT_VERSION_COLUMNS, toArtifact, toArtifactVersion } from './assistant-store-model-rows'
import { MESSAGE_READ_PAGE } from './assistant-store-task-contracts'
import type { AnswerVersionRow, MessageRow, SavedMessageRow } from './assistant-store-messages'
import type { ArtifactRow, ArtifactVersionRow } from './assistant-store-model-rows'
import { AssistantStoreConversations } from './assistant-store-conversations'
export abstract class AssistantStoreChat extends AssistantStoreConversations {

  // -------------------------------------------------------------------- drafts
  /**
   * The drafts one conversation keeps, newest change first.
   *
   * Ordered by when they were last touched rather than when they were made: a reader working across three
   * of them wants the one they were just in at the top, and the created-at order would bury it.
   */
  async listArtifacts(conversationId: string): Promise<AssistantArtifact[]> {
    const list = await this.rows<ArtifactRow>(
      `SELECT ${ARTIFACT_COLUMNS} FROM chat_artifacts
        WHERE user_id = ?1 AND conversation_id = ?2
        ORDER BY updated_at DESC, id DESC`,
      this.userId, conversationId,
    )
    return list.map(toArtifact)
  }

  async getArtifact(id: string): Promise<AssistantArtifact | null> {
    const row = await this.one<ArtifactRow>(
      `SELECT ${ARTIFACT_COLUMNS} FROM chat_artifacts WHERE user_id = ?1 AND id = ?2`,
      this.userId, id,
    )
    return row ? toArtifact(row) : null
  }

  /** How many a conversation already carries, so the route can refuse one past the cap before inserting it. */
  async countArtifacts(conversationId: string): Promise<number> {
    const row = await this.one<{ n: number }>(
      `SELECT count(*) AS n FROM chat_artifacts WHERE user_id = ?1 AND conversation_id = ?2`,
      this.userId, conversationId,
    )
    return row?.n ?? 0
  }

  /**
   * Make a draft, optionally already linked to the note it became.
   *
   * `note_id` is the link the panel syncs through. It is set at creation only when a caller is making a
   * draft out of an existing note; the ordinary draft starts unlinked and gains the link when the reader
   * files it. The first version is written with the draft so a history opened on a brand-new draft is a
   * list of one rather than an empty panel.
   */
  async createArtifact(input: {
    conversationId: string
    title: string
    content: string
    noteId?: string | null
    source?: 'user' | 'assistant'
    messageId?: string | null
  }): Promise<AssistantArtifact> {
    const id = newId()
    const at = Date.now()
    const title = input.title.slice(0, MAX_ARTIFACT_TITLE_CHARS)
    const content = input.content.slice(0, MAX_ARTIFACT_CONTENT_CHARS)
    const noteId = input.noteId ?? null
    const source = input.source ?? 'user'
    await this.db.batch([
      this.db.prepare(
        `INSERT INTO chat_artifacts (id, user_id, conversation_id, title, content, note_id, version, created_at, updated_at)
         VALUES (?2, ?1, ?3, ?4, ?5, ?6, 1, ?7, ?7)`,
      ).bind(this.userId, id, input.conversationId, title, content, noteId, at),
      this.db.prepare(
        `INSERT INTO chat_artifact_versions
           (id, user_id, artifact_id, conversation_id, version, title, content, source, message_id, created_at)
         VALUES (?2, ?1, ?3, ?4, 1, ?5, ?6, ?7, ?8, ?9)`,
      ).bind(this.userId, newId(), id, input.conversationId, title, content, source, input.messageId ?? null, at),
    ])
    return {
      id,
      conversationId: input.conversationId,
      title,
      content,
      noteId,
      version: 1,
      createdAt: at,
      updatedAt: at,
    }
  }

  /**
   * Rewrite a draft's name, its body, or the note it is linked to.
   *
   * A field that is not named keeps what it had, so a title typed after a body edit does not blank the
   * body. `noteId: null` is a real answer — it unlinks the draft — which is why it is tested against
   * `undefined` rather than for truthiness.
   *
   * A manual edit updates the head version in place: the reader is still working on the same draft, and
   * a version per keystroke would make the history useless. An assistant edit appends, because its whole
   * point is that the text before it can be returned to. `baseVersion` is the optimistic guard: a writer
   * that read version 4 must not overwrite a version 5 that arrived while it was thinking.
   */
  async updateArtifact(
    id: string,
    patch: { title?: string, content?: string, noteId?: string | null },
    options: { source?: 'user' | 'assistant', baseVersion?: number, messageId?: string | null } = {},
  ): Promise<AssistantArtifact | null> {
    const existing = await this.getArtifact(id)
    if (!existing) return null
    if (options.baseVersion !== undefined && options.baseVersion !== existing.version) {
      throw new ArtifactVersionConflictError(existing)
    }
    const title = patch.title === undefined ? existing.title : patch.title.slice(0, MAX_ARTIFACT_TITLE_CHARS)
    const content = patch.content === undefined ? existing.content : patch.content.slice(0, MAX_ARTIFACT_CONTENT_CHARS)
    const noteId = patch.noteId === undefined ? existing.noteId : patch.noteId
    const at = Date.now()
    const contentChanged = title !== existing.title || content !== existing.content
    const assistant = options.source === 'assistant' && contentChanged
    const nextVersion = assistant ? existing.version + 1 : existing.version
    const statements: D1PreparedStatement[] = [
      // A draft restored from a backup written before versions has no head row. Writing it first keeps
      // the in-place update below from matching zero rows and leaving history without the head.
      this.db.prepare(
        `INSERT OR IGNORE INTO chat_artifact_versions
           (id, user_id, artifact_id, conversation_id, version, title, content, source, message_id, created_at)
         VALUES (?2, ?1, ?3, ?4, ?5, ?6, ?7, 'user', NULL, ?8)`,
      ).bind(this.userId, newId(), id, existing.conversationId, existing.version, existing.title, existing.content, existing.updatedAt),
    ]
    if (assistant) {
      statements.push(
        this.db.prepare(
          `INSERT INTO chat_artifact_versions
             (id, user_id, artifact_id, conversation_id, version, title, content, source, message_id, created_at)
           VALUES (?2, ?1, ?3, ?4, ?5, ?6, ?7, 'assistant', ?8, ?9)`,
        ).bind(this.userId, newId(), id, existing.conversationId, nextVersion, title, content, options.messageId ?? null, at),
      )
    } else if (contentChanged) {
      statements.push(
        this.db.prepare(
          `UPDATE chat_artifact_versions SET title = ?4, content = ?5
            WHERE user_id = ?1 AND artifact_id = ?2 AND version = ?3`,
        ).bind(this.userId, id, existing.version, title, content),
      )
    }
    statements.push(
      this.db.prepare(
        `UPDATE chat_artifacts SET title = ?3, content = ?4, note_id = ?5, version = ?6, updated_at = ?7
          WHERE user_id = ?1 AND id = ?2`,
      ).bind(this.userId, id, title, content, noteId, nextVersion, at),
    )
    // The head is always among the newest fifty: the cutoff is strictly below the version just written,
    // so this can never prune the row the artifact points at.
    const cutoff = nextVersion - MAX_ARTIFACT_VERSIONS
    if (cutoff > 0) {
      statements.push(
        this.db.prepare(
          `DELETE FROM chat_artifact_versions
            WHERE user_id = ?1 AND artifact_id = ?2 AND version <= ?3`,
        ).bind(this.userId, id, cutoff),
      )
    }
    await this.db.batch(statements)
    return { ...existing, title, content, noteId, version: nextVersion, updatedAt: at }
  }

  /**
   * The versions of one draft, newest first, without their bodies.
   *
   * A list of fifty snapshots is not a list if each row carries the document. The single read carries the
   * body. A draft that predates versions (an old backup) gets its head row written here, once; the unique
   * key makes two concurrent reads harmless.
   */
  async listArtifactVersions(artifactId: string): Promise<AssistantArtifactVersion[]> {
    const rows = await this.rows<ArtifactVersionRow>(
      `SELECT id, artifact_id, conversation_id, version, title, '' AS content, source, message_id, created_at
         FROM chat_artifact_versions
        WHERE user_id = ?1 AND artifact_id = ?2
        ORDER BY version DESC`,
      this.userId, artifactId,
    )
    if (rows.length) return rows.map((row) => toArtifactVersion(row, false))
    const artifact = await this.getArtifact(artifactId)
    if (!artifact) return []
    // The id has to be the one the row was written with: the list is the handle the history view uses to
    // read the body, and a synthetic empty id would make the first click on an old draft fail.
    const id = newId()
    await this.db.prepare(
      `INSERT OR IGNORE INTO chat_artifact_versions
         (id, user_id, artifact_id, conversation_id, version, title, content, source, message_id, created_at)
       VALUES (?2, ?1, ?3, ?4, ?5, ?6, ?7, 'import', NULL, ?8)`,
    ).bind(this.userId, id, artifact.id, artifact.conversationId, artifact.version, artifact.title, artifact.content, artifact.updatedAt).run()
    // Read the row back rather than trusting the generated id: a concurrent first read may have won the
    // insert, and the id it wrote is the only one that exists.
    const row = await this.one<ArtifactVersionRow>(
      `SELECT id, artifact_id, conversation_id, version, title, '' AS content, source, message_id, created_at
         FROM chat_artifact_versions
        WHERE user_id = ?1 AND artifact_id = ?2 AND version = ?3`,
      this.userId, artifactId, artifact.version,
    )
    return row ? [toArtifactVersion(row, false)] : []
  }

  async getArtifactVersion(artifactId: string, versionId: string): Promise<AssistantArtifactVersion | null> {
    const row = await this.one<ArtifactVersionRow>(
      `SELECT ${ARTIFACT_VERSION_COLUMNS} FROM chat_artifact_versions
        WHERE user_id = ?1 AND artifact_id = ?2 AND id = ?3`,
      this.userId, artifactId, versionId,
    )
    return row ? toArtifactVersion(row, true) : null
  }

  /**
   * Bring an old version back as a new head.
   *
   * Append-only on purpose: restoring v2 while the head is v5 must not delete v3..v5 — the reader asked
   * to return to a text, not to forget the way back. The new row is the one the artifact points at.
   */
  async restoreArtifactVersion(artifactId: string, versionId: string): Promise<AssistantArtifact | null> {
    const [existing, old] = await Promise.all([
      this.getArtifact(artifactId),
      this.getArtifactVersion(artifactId, versionId),
    ])
    if (!existing || !old) return null
    const at = Date.now()
    const nextVersion = existing.version + 1
    const statements: D1PreparedStatement[] = [
      this.db.prepare(
        `INSERT OR IGNORE INTO chat_artifact_versions
           (id, user_id, artifact_id, conversation_id, version, title, content, source, message_id, created_at)
         VALUES (?2, ?1, ?3, ?4, ?5, ?6, ?7, 'user', NULL, ?8)`,
      ).bind(this.userId, newId(), artifactId, existing.conversationId, existing.version, existing.title, existing.content, existing.updatedAt),
      this.db.prepare(
        `INSERT INTO chat_artifact_versions
           (id, user_id, artifact_id, conversation_id, version, title, content, source, message_id, created_at)
         VALUES (?2, ?1, ?3, ?4, ?5, ?6, ?7, 'restore', NULL, ?8)`,
      ).bind(this.userId, newId(), artifactId, existing.conversationId, nextVersion, old.title, old.content ?? '', at),
      this.db.prepare(
        `UPDATE chat_artifacts SET title = ?3, content = ?4, version = ?5, updated_at = ?6
          WHERE user_id = ?1 AND id = ?2`,
      ).bind(this.userId, artifactId, old.title, old.content ?? '', nextVersion, at),
    ]
    const cutoff = nextVersion - MAX_ARTIFACT_VERSIONS
    if (cutoff > 0) {
      statements.push(
        this.db.prepare(
          `DELETE FROM chat_artifact_versions
            WHERE user_id = ?1 AND artifact_id = ?2 AND version <= ?3`,
        ).bind(this.userId, artifactId, cutoff),
      )
    }
    await this.db.batch(statements)
    return { ...existing, title: old.title, content: old.content ?? '', version: nextVersion, updatedAt: at }
  }

  async deleteArtifact(id: string): Promise<boolean> {
    const [, artifact] = await this.db.batch([
      this.db.prepare(`DELETE FROM chat_artifact_versions WHERE user_id = ?1 AND artifact_id = ?2`).bind(this.userId, id),
      this.db.prepare(`DELETE FROM chat_artifacts WHERE user_id = ?1 AND id = ?2`).bind(this.userId, id),
    ])
    return (artifact.meta?.changes ?? 0) > 0
  }

  /**
   * One page of a thread, newest last — not the whole thread.
   *
   * Bounded on purpose: opening a conversation costs the newest page, and the context window the model is
   * sent asks the same way. Anything that has to see every turn (an export, a fork, a delete by position)
   * goes through {@link allMessages}, which walks this cursor back to the first row instead of making one
   * page bigger and moving the cliff.
   */
  async messages(
    conversationId: string,
    limit = MESSAGE_READ_PAGE,
    page: {
      /**
       * The oldest message already on screen. Absent reads the newest page; present reads the page just
       * before it, so "load earlier" walks backwards without an offset that a new turn would shift.
       */
      before?: { createdAt: number, id: string } | null
      /**
       * Read the page that *ends* at this message instead of the newest one.
       *
       * A search hit can be hundreds of turns up. Opening the thread at the newest page and walking back
       * would take as many round trips as the hit is old, so the window is asked for around the hit.
       */
      upto?: { createdAt: number, id: string } | null
    } = {},
  ): Promise<AssistantMessage[]> {
    const before = page.before ?? null
    const upto = page.upto ?? null
    const boundary = before
      ? `AND (created_at < ?4 OR (created_at = ?4 AND rowid < (
           SELECT rowid FROM chat_messages WHERE user_id = ?1 AND conversation_id = ?2 AND id = ?5)))`
      : upto
        ? `AND (created_at < ?4 OR (created_at = ?4 AND rowid <= (
             SELECT rowid FROM chat_messages WHERE user_id = ?1 AND conversation_id = ?2 AND id = ?5)))`
        : ''
    const list = boundary
      ? await this.rows<MessageRow>(
        `SELECT ${MESSAGE_COLUMNS}, version_count FROM (
           SELECT rowid AS seq, ${MESSAGE_COLUMNS}, ${MESSAGE_VERSION_COUNT} FROM chat_messages
            WHERE user_id = ?1 AND conversation_id = ?2 ${boundary}
            ORDER BY created_at DESC, seq DESC LIMIT ?3
         ) ORDER BY ${MESSAGE_ORDER}`,
        this.userId, conversationId, limit, (before ?? upto)!.createdAt, (before ?? upto)!.id,
      )
      : await this.rows<MessageRow>(
        `SELECT ${MESSAGE_COLUMNS}, version_count FROM (
           SELECT rowid AS seq, ${MESSAGE_COLUMNS}, ${MESSAGE_VERSION_COUNT} FROM chat_messages
            WHERE user_id = ?1 AND conversation_id = ?2
            ORDER BY created_at DESC, seq DESC LIMIT ?3
         ) ORDER BY ${MESSAGE_ORDER}`,
        this.userId, conversationId, limit,
      )
    return list.map(toMessage)
  }

  /**
   * The whole thread, oldest first.
   *
   * Walks {@link messages} backwards from its newest page until the rows run out, because one page is not
   * the conversation: an export that took only it silently dropped the beginning and handed back a file
   * that looked complete, and a fork or an edit that looked for a turn above that page found nothing to
   * act on. Raising the page size instead would only move the cliff to wherever the next number lands.
   */
  async allMessages(conversationId: string, page = MESSAGE_READ_PAGE): Promise<AssistantMessage[]> {
    const pages: AssistantMessage[][] = []
    let before: { createdAt: number, id: string } | null = null
    for (;;) {
      const rows = await this.messages(conversationId, page, { before })
      if (!rows.length) break
      pages.unshift(rows)
      if (rows.length < page) break
      // The cursor names the oldest row read so far, so the next page cannot repeat it even when a whole
      // turn was written in the same millisecond.
      before = { createdAt: rows[0]!.createdAt, id: rows[0]!.id }
    }
    return pages.flat()
  }

  /**
   * The turns that follow one message, oldest first, up to `limit` of them.
   *
   * Positioned from the message itself rather than from the newest page, so a turn hundreds of rows up is
   * still found: editing a question has to remove the answer under it, and deleting one has to know what
   * pairs with it. Absent `limit` is the rest of the thread, which is what an edit takes with it.
   */
  async messagesAfter(conversationId: string, messageId: string, limit?: number): Promise<AssistantMessage[]> {
    const anchor = await this.getMessage(messageId)
    if (!anchor || anchor.conversationId !== conversationId) return []
    const q = new Query(this.userId)
    q.eq('conversation_id', conversationId)
    const createdAt = q.add(anchor.createdAt)
    const anchorId = q.add(anchor.id)
    // The rowid breaks a tie the way every other read of a thread does: two turns written in one
    // millisecond still have an order, and `id` is a ULID that says nothing about it.
    q.raw(`(created_at > ${createdAt} OR (created_at = ${createdAt} AND rowid > (
       SELECT rowid FROM chat_messages WHERE user_id = ?1 AND conversation_id = ?2 AND id = ${anchorId})))`)
    const cap = limit === undefined ? '' : `LIMIT ${q.add(limit)}`
    const rows = await this.rows<MessageRow>(
      `SELECT ${MESSAGE_COLUMNS}, version_count FROM (
         SELECT rowid AS seq, ${MESSAGE_COLUMNS}, ${MESSAGE_VERSION_COUNT} FROM chat_messages
          WHERE ${q.where}
          ORDER BY created_at ASC, seq ASC ${cap}
       ) ORDER BY ${MESSAGE_ORDER}`,
      ...q.binds,
    )
    return rows.map(toMessage)
  }

  async addMessage(input: {
    conversationId: string
    role: 'user' | 'assistant'
    content: string
    reasoning?: string
    tools?: ToolActivity[]
    attachments?: string[]
    status?: AssistantMessage['status']
    error?: string | null
    id?: string
    usage?: { inputTokens: number, outputTokens: number, cachedInputTokens?: number } | null
    durationMs?: number
    modelLabel?: string
    source?: 'chat' | 'import'
    sources?: AssistantSource[]
    /** What this turn was allowed to read, kept so the transcript can say why an answer knew so little. */
    scopes?: AssistantTurnScope[]
    /** Follow-up chips the naming pass volunteered for this answer, clipped to the same shape the read uses. */
    suggestions?: string[]
    createdAt?: number
  }): Promise<AssistantMessage> {
    const id = input.id ?? newId()
    const at = input.createdAt ?? Date.now()
    const tools = input.tools ?? []
    const attachments = (input.attachments ?? []).slice(0, MAX_CHAT_ATTACHMENTS)
    const status = input.status ?? 'complete'
    const error = input.error ?? null
    const source = input.source ?? 'chat'
    const usage = input.usage ?? null
    const durationMs = Math.max(0, Math.round(input.durationMs ?? 0))
    // The reader's own words are stored as written; a trace is bounded before it lands, because a thinking
    // model can produce more of it than a row should carry.
    const reasoning = clipReasoning(input.reasoning ?? '')
    const suggestionList = clipSuggestionList(input.suggestions ?? [])
    await this.write(
      `INSERT INTO chat_messages
         (id, user_id, conversation_id, role, content, reasoning, tools, attachments, status, error, source, input_tokens, output_tokens, cached_input_tokens, duration_ms, model_label, feedback, sources, scopes, suggestions, created_at)
       VALUES (?2, ?1, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?20, ?14, ?15, '', ?17, ?18, ?19, ?16)
       ON CONFLICT(user_id, id) DO UPDATE SET
         conversation_id = excluded.conversation_id,
         role = excluded.role,
         content = excluded.content,
         reasoning = excluded.reasoning,
         tools = excluded.tools,
         attachments = excluded.attachments,
         status = excluded.status,
         error = excluded.error,
         source = excluded.source,
         input_tokens = excluded.input_tokens,
         output_tokens = excluded.output_tokens,
         cached_input_tokens = excluded.cached_input_tokens,
         duration_ms = excluded.duration_ms,
         model_label = excluded.model_label,
         sources = excluded.sources,
         scopes = excluded.scopes,
         suggestions = excluded.suggestions,
         created_at = excluded.created_at`,
      id, input.conversationId, input.role, input.content, reasoning, JSON.stringify(tools), JSON.stringify(attachments),
      status, error, source, usage?.inputTokens ?? 0, usage?.outputTokens ?? 0, durationMs, input.modelLabel ?? '', at,
      JSON.stringify(input.sources ?? []),
      JSON.stringify((input.scopes ?? []).slice(0, MAX_TURN_SCOPES)),
      JSON.stringify(suggestionList),
      usage?.cachedInputTokens || null,
    )
    await this.write(
      `UPDATE chat_conversations SET updated_at = ?2 WHERE user_id = ?1 AND id = ?3`,
      Math.max(at, Date.now()), input.conversationId,
    )
    return {
      id,
      conversationId: input.conversationId,
      role: input.role,
      content: input.content,
      reasoning,
      tools,
      attachments,
      status,
      error,
      source,
      createdAt: at,
      usage: usage ? (usage.cachedInputTokens ? usage : { inputTokens: usage.inputTokens, outputTokens: usage.outputTokens }) : usage,
      durationMs,
      modelLabel: input.modelLabel ?? '',
      // The pages this answer leaned on are filed above, so they belong on the row handed back: the live
      // turn is rendered from *this* object, and a return that drops them shows an answer that searched
      // with no citation under it until the thread is opened again and read from the table.
      sources: input.sources ?? [],
      ...(suggestionList.length ? { suggestions: suggestionList } : {}),
    }
  }

  /** One message by id, for the routes that have to check it belongs to the thread they were given. */
  async getMessage(id: string): Promise<AssistantMessage | null> {
    const r = await this.one<MessageRow>(
      `SELECT ${MESSAGE_COLUMNS}, ${MESSAGE_VERSION_COUNT} FROM chat_messages WHERE user_id = ?1 AND id = ?2`,
      this.userId, id,
    )
    return r ? toMessage(r) : null
  }

  /**
   * Deletes a set of turns the reader picked out, without the pairing a single delete applies.
   *
   * One message's own delete takes its neighbour with it, because half a turn is not a turn. A selection
   * is different: the reader pointed at exactly these rows, and adding the ones they did not point at
   * would delete something they can see on screen. Ids that are not this conversation's are ignored
   * rather than refused, so a stale screen cannot delete a stranger's row.
   */
  async deleteMessages(conversationId: string, ids: readonly string[]): Promise<string[]> {
    const wanted = [...new Set(ids.filter((id) => /^[0-9a-hjkmnp-tv-z]{6,64}$/.test(id)))]
    if (!wanted.length) return []
    // Named by id and read straight out of the table. Looking them up in one page of the thread would
    // ignore a turn the reader selected in a long conversation, and the selection would come back short
    // with no word about why. Batched because a list of ids becomes a list of bind parameters.
    const removed: { id: string, createdAt: number, seq: number }[] = []
    for (let start = 0; start < wanted.length; start += ATTACHMENT_DELETE_BATCH) {
      const q = new Query(this.userId)
      q.eq('conversation_id', conversationId)
      q.inList('id', wanted.slice(start, start + ATTACHMENT_DELETE_BATCH))
      const rows = await this.rows<{ id: string, created_at: number, seq: number }>(
        `SELECT id, rowid AS seq, created_at FROM chat_messages WHERE ${q.where} ORDER BY created_at ASC, seq ASC`,
        ...q.binds,
      )
      removed.push(...rows.map((row) => ({ id: row.id, createdAt: row.created_at, seq: row.seq })))
    }
    const chosen = removed
      .sort((left, right) => left.createdAt - right.createdAt || left.seq - right.seq)
      .map((row) => row.id)
    if (chosen.length) {
      const ids = JSON.stringify(chosen)
      await this.db.batch([
        this.db.prepare(`DELETE FROM chat_messages WHERE user_id = ?1 AND conversation_id = ?2 AND id IN (SELECT value FROM json_each(?3))`)
          .bind(this.userId, conversationId, ids),
        this.db.prepare(`DELETE FROM chat_answer_versions WHERE user_id = ?1 AND message_id IN (SELECT value FROM json_each(?2))`)
          .bind(this.userId, ids),
        this.db.prepare(`UPDATE chat_conversations SET summary = NULL, summary_upto = NULL WHERE user_id = ?1 AND id = ?2`)
          .bind(this.userId, conversationId),
      ])
    }
    return chosen
  }

  /**
   * Records the reader's verdict on one answer, or clears it.
   *
   * One row is touched and nothing else: the verdict is about this answer, and rewriting the turn would
   * change its place in the transcript and its version count. A message that is not this account's is
   * not found rather than updated, which is what the caller's 404 is built on.
   *
   * `reason` is kept with the verdict rather than in its own column: `feedback` already exists, and
   * widening that value keeps a downvote's reason travelling through the backup the way the verdict already
   * does, instead of adding a column the import row handling would have to name. `null` clears both.
   */
  async setMessageFeedback(id: string, feedback: MessageFeedback | null, reason?: string): Promise<boolean> {
    const result = await this.write(
      `UPDATE chat_messages SET feedback = ?3 WHERE user_id = ?1 AND id = ?2`,
      id, encodeFeedback(feedback, feedback === 'down' ? reason : undefined),
    )
    return result > 0
  }

  /**
   * Pin the follow-up chips a naming pass volunteered onto the answer that produced them.
   *
   * A separate statement rather than part of `addMessage`, because the answer is filed the moment the model
   * stops, and the chips arrive a beat later out of a second, best-effort call: the row must exist and be
   * complete before there is anything to hang off it. Scoped by `user_id` so a naming pass can only ever write
   * its own account's row — the same guard every message-column write here carries. The list is clipped again
   * on the way in, so a caller that passed a longer one cannot overfill the row. `[]` clears them.
   */
  async setMessageSuggestions(id: string, suggestions: readonly string[]): Promise<boolean> {
    const result = await this.write(
      `UPDATE chat_messages SET suggestions = ?3 WHERE user_id = ?1 AND id = ?2`,
      id, JSON.stringify(clipSuggestionList(suggestions)),
    )
    return result > 0
  }

  /**
   * Flip the reader's keep on one answer, and report what the row now holds.
   *
   * A toggle rather than a set, because the press is the whole request: the reader pointing at a bubble
   * either puts it on the shelf or takes it back, and a client that sent the state it wanted would be
   * trusted by nothing but itself. The flip is one statement — `CASE` reads the column the write is
   * already holding — so two presses that land together cannot both decide the answer is "kept".
   *
   * The value returned is read back after the write rather than computed from the intent, and null means
   * no row of this account matched: the caller's 404 is built on the same fact `setMessageFeedback`'s
   * boolean is, and neither one says anything about a row it did not look at.
   */
  async toggleMessageSaved(id: string, now = Date.now()): Promise<{ saved: boolean, savedAt: number | null } | null> {
    const changed = await this.write(
      `UPDATE chat_messages SET saved_at = CASE WHEN saved_at IS NULL THEN ?2 ELSE NULL END
        WHERE user_id = ?1 AND id = ?3`,
      now, id,
    )
    if (!changed) return null
    const row = await this.one<{ saved_at: number | null }>(
      `SELECT saved_at FROM chat_messages WHERE user_id = ?1 AND id = ?2`,
      this.userId, id,
    )
    // The row is this account's but the read came back with nothing, which leaves only a delete between
    // the two statements — a turn removed while the press was in flight. Reported as not found rather
    // than as a keep nobody stored.
    if (!row) return null
    const savedAt = num(row.saved_at)
    return { saved: savedAt !== null, savedAt }
  }

  /**
   * The answers this account kept, most recently kept first, each with the thread it belongs to.
   *
   * Keyset paging on `(saved_at, id)`, the same shape every list here uses: an offset would shift under a
   * keep made while the reader was scrolling, and the shelf is exactly the place where a keep is being
   * made. `id` breaks the tie because two answers can be kept in one millisecond, and the order has to be
   * one the next page can resume from.
   *
   * A temporary conversation is not listed, matching every other read of this table — the reader asked for
   * a thread that would not be kept, and its keeps are part of it. Its turns are deleted with it anyway, so
   * the exclusion only covers the window before the sweep.
   */
  async listSavedMessages(options: {
    limit: number
    /** Where the previous page stopped: the last kept row it showed, as the caller was given it. */
    before?: { savedAt: number, id: string } | null
  }): Promise<SavedMessage[]> {
    const q = new Query(this.userId)
    q.raw('saved_at IS NOT NULL')
    q.raw(`NOT EXISTS (SELECT 1 FROM chat_conversations c
              WHERE c.user_id = chat_messages.user_id AND c.id = chat_messages.conversation_id AND c.ephemeral = 1)`)
    const before = options.before ?? null
    if (before) {
      const savedAt = q.add(before.savedAt)
      const id = q.add(before.id)
      q.raw(`(saved_at < ${savedAt} OR (saved_at = ${savedAt} AND id < ${id}))`)
    }
    const limit = q.add(options.limit)
    // Read past the excerpt's own length: the flattening below drops leading whitespace and code fences
    // would otherwise arrive as a row of blanks, and a shorter slice than the row shows is cheaper than a
    // whole reply per row on a shelf that is only a pointer into the thread.
    const rows = await this.rows<SavedMessageRow>(
      `SELECT id, conversation_id, role, created_at, saved_at,
              substr(content, 1, ?${q.binds.length + 1}) AS excerpt
         FROM chat_messages WHERE ${q.where}
        ORDER BY saved_at DESC, id DESC LIMIT ${limit}`,
      ...q.binds, SAVED_MESSAGE_EXCERPT_READ_CHARS,
    )
    if (!rows.length) return []
    const titles = await this.conversationTitles(rows.map((row) => row.conversation_id))
    return rows.map((row) => ({
      id: row.id,
      conversationId: row.conversation_id,
      conversationTitle: titles.get(row.conversation_id) ?? '',
      role: row.role === 'assistant' ? 'assistant' : 'user',
      excerpt: excerptOf(row.excerpt),
      savedAt: Number(row.saved_at),
      createdAt: row.created_at,
    }))
  }

  /**
   * The titles of the threads one shelf page points into, in one read.
   *
   * The shelf shows the thread's current name rather than one copied when the answer was kept — the reader
   * renames a conversation and expects every pointer to it to follow. A thread that is gone (its turns
   * deleted under an open shelf) simply is not in the map, and the row falls back to the untitled name the
   * list already shows rather than claiming a title nobody has.
   */
  async conversationTitles(ids: readonly string[]): Promise<Map<string, string>> {
    const titles = new Map<string, string>()
    for (const chunk of idReadChunks([...new Set(ids)])) {
      const q = new Query(this.userId)
      q.inList('id', chunk)
      const rows = await this.rows<{ id: string, title: string }>(
        `SELECT id, title FROM chat_conversations WHERE ${q.where}`, ...q.binds,
      )
      for (const row of rows) titles.set(row.id, row.title)
    }
    return titles
  }

  async deleteMessage(id: string): Promise<void> {    await this.deleteMessageRow(id)
    // A displaced answer is worth nothing once its turn is gone, and leaving it behind would keep the
    // pager's count alive over a row that no longer exists.
    await this.write(`DELETE FROM chat_answer_versions WHERE user_id = ?1 AND message_id = ?2`, id)
  }

  /**
   * Rewrite what the reader asked.
   *
   * Only the words change here: the answer that followed them was drawn from the text that is now gone,
   * so the caller removes that turn and writes a new one. Nothing edits an answer — a model's own output
   * is what it said, and the way to replace it is to ask again.
   */
  async updateMessageContent(id: string, content: string): Promise<void> {
    await this.write(
      `UPDATE chat_messages SET content = ?2 WHERE user_id = ?1 AND id = ?3`,
      content, id,
    )
  }

  /**
   * Remove the turn's row and keep what it displaced.
   *
   * A regeneration is the only caller: it files the outgoing answer, then writes the new one back under
   * the same id. Deleting through `deleteMessage` there would erase the history it just extended.
   */
  async deleteMessageRow(id: string): Promise<void> {
    await this.write(`DELETE FROM chat_messages WHERE user_id = ?1 AND id = ?2`, id)
  }

  async lastMessage(conversationId: string): Promise<AssistantMessage | null> {
    const r = await this.one<MessageRow>(
      `SELECT ${MESSAGE_COLUMNS} FROM chat_messages
        WHERE user_id = ?1 AND conversation_id = ?2 ORDER BY created_at DESC, rowid DESC LIMIT 1`,
      this.userId, conversationId,
    )
    return r ? toMessage(r) : null
  }

  async lastUserMessage(conversationId: string): Promise<AssistantMessage | null> {
    const r = await this.one<MessageRow>(
      `SELECT ${MESSAGE_COLUMNS} FROM chat_messages
        WHERE user_id = ?1 AND conversation_id = ?2 AND role = 'user'
        ORDER BY created_at DESC, rowid DESC LIMIT 1`,
      this.userId, conversationId,
    )
    return r ? toMessage(r) : null
  }

  // ---------------------------------------------------------------- answer versions

  /**
   * File the answer a retry is displacing.
   *
   * Returns null for an answer with no words in it: a turn stopped before the first token, or one that
   * failed, is nothing the reader can page back to, and filing it would push a real answer out of the
   * retained window.
   */
  async archiveAnswerVersion(input: {
    messageId: string
    conversationId: string
    content: string
    reasoning?: string
    tools?: ToolActivity[]
    sources?: AssistantSource[]
    attachments?: string[]
    suggestions?: string[]
    modelLabel?: string
    usage?: { inputTokens: number, outputTokens: number, cachedInputTokens?: number } | null
    durationMs?: number
    createdAt?: number
  }): Promise<AssistantAnswerVersion | null> {
    if (!input.content.trim())
      return null
    const id = newId()
    const at = input.createdAt ?? Date.now()
    const tools = input.tools ?? []
    const sources = input.sources ?? []
    const attachments = input.attachments ?? []
    const suggestions = input.suggestions ?? []
    const usage = input.usage ?? null
    const durationMs = Math.max(0, Math.round(input.durationMs ?? 0))
    const modelLabel = input.modelLabel ?? ''
    await this.write(
      `INSERT INTO chat_answer_versions
         (id, user_id, message_id, conversation_id, content, reasoning, tools, sources, attachments, suggestions, model_label, input_tokens, output_tokens, duration_ms, created_at)
       VALUES (?2, ?1, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15)`,
      id, input.messageId, input.conversationId, input.content, input.reasoning ?? '', JSON.stringify(tools),
      JSON.stringify(sources), JSON.stringify(attachments), JSON.stringify(suggestions), modelLabel,
      usage?.inputTokens ?? 0, usage?.outputTokens ?? 0, durationMs, at,
    )
    await this.write(
      `DELETE FROM chat_answer_versions
        WHERE user_id = ?1 AND message_id = ?2
          AND id NOT IN (SELECT id FROM chat_answer_versions
                          WHERE user_id = ?1 AND message_id = ?2
                          ORDER BY created_at DESC, rowid DESC LIMIT ?3)`,
      input.messageId, MAX_ANSWER_VERSIONS,
    )
    return {
      id,
      messageId: input.messageId,
      conversationId: input.conversationId,
      content: input.content,
      reasoning: input.reasoning ?? '',
      tools,
      sources,
      attachments,
      suggestions,
      modelLabel,
      usage: usage ? (usage.cachedInputTokens ? usage : { inputTokens: usage.inputTokens, outputTokens: usage.outputTokens }) : usage,
      durationMs,
      createdAt: at,
    }
  }

  /** The displaced answers of one turn, oldest first: a pager counts from the first thing it said. */
  async listAnswerVersions(messageId: string): Promise<AssistantAnswerVersion[]> {
    const rows = await this.rows<AnswerVersionRow>(
      `SELECT ${ANSWER_VERSION_COLUMNS}
         FROM chat_answer_versions
        WHERE user_id = ?1 AND message_id = ?2
        ORDER BY created_at ASC, rowid ASC`,
      this.userId, messageId,
    )
    return rows.map(toAnswerVersion)
  }

  /**
   * Exchange the turn's live answer for one of its earlier ones.
   *
   * A swap, not a copy: the displaced answer takes the slot the chosen one vacated, so the pager keeps
   * the same count and the same order while the reader looks at something else. The notes app's version
   * history restores the same way, for the same reason — a reader has to be able to get back.
   */
  async swapAnswerVersion(messageId: string, versionId: string): Promise<AssistantMessage | null> {
    const current = await this.one<MessageRow>(
      `SELECT ${MESSAGE_COLUMNS} FROM chat_messages WHERE user_id = ?1 AND id = ?2 AND role = 'assistant'`,
      this.userId, messageId,
    )
    const chosen = await this.one<AnswerVersionRow>(
      `SELECT ${ANSWER_VERSION_COLUMNS} FROM chat_answer_versions WHERE user_id = ?1 AND id = ?2 AND message_id = ?3`,
      this.userId, versionId, messageId,
    )
    if (!current || !chosen)
      return null
    await this.write(
      `UPDATE chat_answer_versions
          SET content = ?2, reasoning = ?3, tools = ?4, sources = ?5, attachments = ?6, suggestions = ?7,
              model_label = ?8, input_tokens = ?9, output_tokens = ?10, duration_ms = ?11
        WHERE user_id = ?1 AND id = ?12`,
      current.content, current.reasoning ?? '', current.tools, current.sources ?? '[]', current.attachments ?? '[]', current.suggestions ?? '[]',
      current.model_label ?? '', current.input_tokens ?? 0, current.output_tokens ?? 0, current.duration_ms ?? 0, versionId,
    )
    await this.write(
      `UPDATE chat_messages
          SET content = ?2, reasoning = ?3, tools = ?4, status = 'complete', error = NULL, model_label = ?5,
              input_tokens = ?6, output_tokens = ?7, duration_ms = ?8, sources = ?9, attachments = ?10, suggestions = ?11
        WHERE user_id = ?1 AND id = ?12`,
      chosen.content, chosen.reasoning ?? '', chosen.tools, chosen.model_label,
      chosen.input_tokens ?? 0, chosen.output_tokens ?? 0, chosen.duration_ms ?? 0,
      chosen.sources, chosen.attachments, chosen.suggestions, messageId,
    )
    const reread = await this.one<MessageRow>(
      `SELECT ${MESSAGE_COLUMNS}, ${MESSAGE_VERSION_COUNT} FROM chat_messages WHERE user_id = ?1 AND id = ?2`,
      this.userId, messageId,
    )
    return reread ? toMessage(reread) : null
  }

  /** Drop a conversation's whole answer history with it, so deleting a thread leaves nothing behind. */
  async deleteAnswerVersionsForConversation(conversationId: string): Promise<void> {
    await this.write(`DELETE FROM chat_answer_versions WHERE user_id = ?1 AND conversation_id = ?2`, conversationId)
  }
}
