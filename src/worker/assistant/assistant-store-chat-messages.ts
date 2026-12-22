import { MAX_TURN_SCOPES, clipSuggestionList } from '@shared/assistant'
import type { AssistantMessage, AssistantSource, AssistantTurnScope, MessageFeedback, ToolActivity, SavedMessage } from '@shared/assistant'
import { MAX_ANSWER_VERSIONS, MAX_CHAT_ATTACHMENTS, clipReasoning, type AssistantAnswerVersion } from '@shared/assistant'
import { newId } from '../lib/id'

import { ATTACHMENT_DELETE_BATCH, Query, num } from './assistant-store-core'
import { idReadChunks } from './assistant-store-maintenance'
import { ANSWER_VERSION_COLUMNS, MESSAGE_COLUMNS, MESSAGE_ORDER, MESSAGE_VERSION_COUNT, SAVED_MESSAGE_EXCERPT_READ_CHARS, encodeFeedback, excerptOf, toAnswerVersion, toMessage } from './assistant-store-messages'

import { MESSAGE_READ_PAGE } from './assistant-store-task-contracts'
import type { AnswerVersionRow, MessageRow, SavedMessageRow } from './assistant-store-messages'

import { AssistantStoreConversations } from './assistant-store-conversations'

export abstract class AssistantStoreMessages extends AssistantStoreConversations {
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

async getMessage(id: string): Promise<AssistantMessage | null> {
    const r = await this.one<MessageRow>(
      `SELECT ${MESSAGE_COLUMNS}, ${MESSAGE_VERSION_COUNT} FROM chat_messages WHERE user_id = ?1 AND id = ?2`,
      this.userId, id,
    )
    return r ? toMessage(r) : null
  }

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

async setMessageFeedback(id: string, feedback: MessageFeedback | null, reason?: string): Promise<boolean> {
    const result = await this.write(
      `UPDATE chat_messages SET feedback = ?3 WHERE user_id = ?1 AND id = ?2`,
      id, encodeFeedback(feedback, feedback === 'down' ? reason : undefined),
    )
    return result > 0
  }

async setMessageSuggestions(id: string, suggestions: readonly string[]): Promise<boolean> {
    const result = await this.write(
      `UPDATE chat_messages SET suggestions = ?3 WHERE user_id = ?1 AND id = ?2`,
      id, JSON.stringify(clipSuggestionList(suggestions)),
    )
    return result > 0
  }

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

async updateMessageContent(id: string, content: string): Promise<void> {
    await this.write(
      `UPDATE chat_messages SET content = ?2 WHERE user_id = ?1 AND id = ?3`,
      content, id,
    )
  }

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

async deleteAnswerVersionsForConversation(conversationId: string): Promise<void> {
    await this.write(`DELETE FROM chat_answer_versions WHERE user_id = ?1 AND conversation_id = ?2`, conversationId)
  }
}
