import { normalizeConversationSettings } from '@shared/assistant'
import type { AssistantConversation, AssistantConversationOrigin, AssistantConversationSettings, AssistantQuestion, AssistantQuestionAnswers, AssistantQuestionRow, ChatFolderNode, ChatProjectNode, ConversationTag } from '@shared/assistant'
import { likePattern } from '@shared/markdown-utils'
import { tagScopePredicate } from '../db/rows'
import { chunkMarks, idChunks } from '../db/writes'
import { ApiError } from '../lib/errors'

import { newId } from '../lib/id'
import { QUESTION_COLUMNS, toConversation, toQuestion } from './assistant-store-chat-rows'
import { Query, searchSnippet } from './assistant-store-core'
import { CONVERSATION_COLUMNS } from './assistant-store-model-rows'
import type { ConversationRow, QuestionRow } from './assistant-store-chat-rows'
import type { ConversationCursor } from './assistant-store-core'

import { AssistantStoreConversationLifecycle } from './assistant-store-conversation-lifecycle'

export abstract class AssistantStoreConversations extends AssistantStoreConversationLifecycle {
async listConversations(
    query?: string,
    filter: {
      folderId?: string | null
      projectId?: string | null
      /** Narrows to the threads started from one note; an exact id match, bounded by the account. */
      noteId?: string
      tagId?: string
      /** Narrows to one source: a routine's threads, a sub-agent's, an import's, or the reader's own. */
      origin?: AssistantConversationOrigin
      starred?: boolean
      pinned?: boolean
      archived?: boolean
      limit?: number
      /**
       * Where the previous page stopped. Absent means the first page; the caller passes the cursor it
       * was handed rather than an offset, because a row written between two requests would shift every
       * offset by one and the reader would see a conversation twice or not at all.
       */
      cursor?: ConversationCursor | null
    } = {},
  ): Promise<AssistantConversation[]> {
    const limit = Math.min(Math.max(1, filter.limit ?? 100), 200)
    const q = new Query(this.userId)
    if (filter.folderId !== undefined) {
      const ids = filter.folderId === null ? null : await this.folderSubtree(filter.folderId)
      if (ids && !ids.length) return []
      if (!ids) q.raw('folder_id IS NULL')
      else q.inList('folder_id', ids)
    }
    if (filter.projectId !== undefined) {
      // Projects do not nest the way folders do, so this is an equality rather than a subtree walk.
      if (filter.projectId === null) q.raw('project_id IS NULL')
      else q.eq('project_id', filter.projectId)
    }
    // A note has no thread-tree the way a folder does: the caller names one note, and the answer is the
    // threads started from it. The id is matched exactly, and `user_id = ?1` is already in `q.where`, so a
    // foreign note id can only ever reach this account's own rows.
    if (filter.noteId !== undefined) q.eq('note_id', filter.noteId)
    if (filter.origin !== undefined) q.eq('origin', filter.origin)
    if (filter.starred) q.raw('starred = 1')
    if (filter.pinned) q.raw('pinned = 1')
    // Absent means "either", which is what the backup and the assistant's own search want: an archived
    // conversation is put away, not gone, and a reader who asks for everything gets everything.
    if (filter.archived === true) q.raw('archived = 1')
    else if (filter.archived === false) q.raw('archived = 0')
    if (filter.tagId) {
      const scope = await this.tagName(filter.tagId)
      // An id the reader does not own scopes nothing, and the answer is an empty list rather than an
      // unfiltered one.
      if (scope === null) return []
      const nameParam = q.add(scope)
      const prefixParam = q.add(likePattern(`${scope}/`))
      q.raw(`EXISTS (SELECT 1 FROM chat_conversation_tags ct
        JOIN tags t ON t.id = ct.tag_id AND t.user_id = ct.user_id
        WHERE ct.user_id = ?1 AND ct.conversation_id = c.id
          AND ${tagScopePredicate('t.name', nameParam, prefixParam)})`)
    }
    let rankSql: string | null = null
    if (query) {
      const term = q.add(query)
      const inTitle = `instr(lower(c.title), lower(${term})) > 0`
      const inBody = `EXISTS (
        SELECT 1 FROM chat_messages m WHERE m.conversation_id = c.id
          AND m.user_id = ?1 AND instr(lower(m.content), lower(${term})) > 0)`
      const inNote = `EXISTS (
        SELECT 1 FROM notes n WHERE n.user_id = ?1 AND n.id = c.note_id AND n.deleted_at IS NULL
          AND instr(lower(n.content), lower(${term})) > 0)`
      rankSql = `CASE WHEN lower(c.title) = lower(${term}) THEN 0 WHEN ${inTitle} THEN 1 WHEN ${inNote} THEN 2 ELSE 3 END`
      q.raw(`(${inTitle} OR ${inBody} OR ${inNote})`)
    }
    const limitBind = q.add(limit)
    // A temporary conversation is never listed. Its reader reaches it by id, which is the only way anyone
    // has it: the list, the starred and pinned shortlists and the assistant's own search all come through
    // here, so this one clause is what keeps the promise the UI makes.
    q.raw('c.ephemeral = 0')
    if (filter.cursor) {
      const pinned = q.add(filter.cursor.pinned)
      const updatedAt = q.add(filter.cursor.updatedAt)
      const id = q.add(filter.cursor.id)
      const recency = `(c.updated_at < ${updatedAt} OR (c.updated_at = ${updatedAt} AND c.id < ${id}))`
      q.raw(rankSql
        ? `(c.pinned < ${pinned} OR (c.pinned = ${pinned} AND (${rankSql} > ${q.add(filter.cursor.rank ?? 0)}
            OR (${rankSql} = ${q.add(filter.cursor.rank ?? 0)} AND ${recency}))))`
        : `(c.pinned < ${pinned} OR (c.pinned = ${pinned} AND ${recency}))`)
    }
    // The tenant predicate here is not only scoping: `idx_chat_messages_conversation` leads with `user_id`,
    // so a correlated count that names just the conversation cannot use the index and reads every message
    // row once per conversation on the page.
    const list = await this.rows<ConversationRow>(
      `SELECT ${CONVERSATION_COLUMNS},
              (SELECT count(*) FROM chat_messages m
                 WHERE m.user_id = c.user_id AND m.conversation_id = c.id) AS message_count
              ${rankSql ? `, ${rankSql} AS match_rank` : ''}
         FROM chat_conversations c WHERE ${q.where}
         ORDER BY c.pinned DESC, ${rankSql ? 'match_rank ASC, ' : ''}c.updated_at DESC, c.id DESC LIMIT ${limitBind}`,
      ...q.binds,
    )
    const conversations = list.map(toConversation)
    if (conversations.length) {
      const tags = await this.tagsForConversations(conversations.map((entry) => entry.id))
      for (const conversation of conversations) conversation.tags = tags.get(conversation.id) ?? []
    }
    // One extra query, and only when the reader searched: the row shows where the word was found so the
    // click is not a guess about which thread to open.
    if (query && conversations.length) {
      const matches = await this.firstMatchingMessages(conversations.map((entry) => entry.id), query)
      for (const conversation of conversations) conversation.match = matches.get(conversation.id) ?? null
    }
    return conversations
  }

async firstMatchingMessages(
    conversationIds: readonly string[],
    query: string,
  ): Promise<Map<string, { messageId: string, snippet: string }>> {
    const found = new Map<string, { messageId: string, snippet: string }>()
    // The listing hands over a page of up to two hundred ids, and one statement may not name them
    // all: D1 binds at most 100 parameters, so the page is read in chunks and merged. The window
    // function keeps the earliest hit per conversation, which is the one the reader means.
    for (const chunk of idChunks(conversationIds)) {
      const q = new Query(this.userId)
      q.inList('conversation_id', chunk)
      const term = q.add(query)
      const rows = await this.rows<{ conversation_id: string, id: string, content: string }>(
        `SELECT conversation_id, id, content FROM (
           SELECT conversation_id, id, content,
                  ROW_NUMBER() OVER (PARTITION BY conversation_id ORDER BY created_at ASC, rowid ASC) AS rn
             FROM chat_messages
            WHERE ${q.where} AND instr(lower(content), lower(${term})) > 0
         ) WHERE rn = 1`,
        ...q.binds,
      )
      for (const row of rows) found.set(row.conversation_id, { messageId: row.id, snippet: searchSnippet(row.content, query) })
    }
    return found
  }

async conversationFolderSummary(): Promise<{ folders: ChatFolderNode[], unfiled: number }> {
    const rows = await this.rows<{ id: string, name: string, parent_id: string | null, icon: string | null, color: string | null, n: number }>(
      `SELECT f.id, f.name, f.parent_id, f.icon, f.color,
              (SELECT count(*) FROM chat_conversations c WHERE c.user_id = ?1 AND c.folder_id = f.id AND c.archived = 0 AND c.ephemeral = 0) AS n
         FROM folders f
        WHERE f.user_id = ?1 AND f.deleted_at IS NULL
        ORDER BY f.name`,
      this.userId,
    )
    const unfiled = await this.one<{ n: number }>(
      `SELECT count(*) AS n FROM chat_conversations WHERE user_id = ?1 AND folder_id IS NULL AND archived = 0 AND ephemeral = 0`,
      this.userId,
    )
    return {
      folders: rows.map((row) => ({
        id: row.id, name: row.name, parentId: row.parent_id ?? null,
        icon: row.icon ?? null, color: row.color ?? null, count: row.n ?? 0,
      })),
      unfiled: unfiled?.n ?? 0,
    }
  }

async conversationProjectSummary(): Promise<{ projects: ChatProjectNode[], unfiled: number }> {
    const rows = await this.rows<{ id: string, name: string, n: number }>(
      `SELECT p.id, p.name,
              (SELECT count(*) FROM chat_conversations c WHERE c.user_id = ?1 AND c.project_id = p.id AND c.archived = 0 AND c.ephemeral = 0) AS n
         FROM chat_projects p
        WHERE p.user_id = ?1
        ORDER BY p.name`,
      this.userId,
    )
    const unfiled = await this.one<{ n: number }>(
      `SELECT count(*) AS n FROM chat_conversations WHERE user_id = ?1 AND project_id IS NULL AND archived = 0 AND ephemeral = 0`,
      this.userId,
    )
    return {
      projects: rows.map((row) => ({ id: row.id, name: row.name, count: row.n ?? 0 })),
      unfiled: unfiled?.n ?? 0,
    }
  }

async folderSubtree(rootId: string): Promise<string[]> {
    const found = new Set<string>([rootId])
    let frontier = [rootId]
    for (let depth = 0; depth < 12 && frontier.length; depth++) {
      // A wide level is walked in chunks: D1 binds at most 100 parameters per statement, so a level
      // holding a hundred folders or more would fail the whole walk rather than the level.
      const next: string[] = []
      for (const chunk of idChunks(frontier)) {
        const q = new Query(this.userId)
        q.inList('parent_id', chunk)
        const rows = await this.rows<{ id: string }>(
          `SELECT id FROM folders WHERE ${q.where} AND deleted_at IS NULL`,
          ...q.binds,
        )
        for (const row of rows ?? []) {
          if (found.has(row.id)) continue
          found.add(row.id)
          next.push(row.id)
        }
      }
      frontier = next
    }
    return [...found]
  }

async setConversationProject(id: string, projectId: string | null): Promise<boolean> {
    if (projectId && !(await this.getProject(projectId))) return false
    const result = await this.write(
      `UPDATE chat_conversations SET project_id = ?3, updated_at = ?4 WHERE user_id = ?1 AND id = ?2`,
      id, projectId, Date.now(),
    )
    return result > 0
  }

async setConversationFolder(id: string, folderId: string | null): Promise<void> {
    if (folderId) {
      const folder = await this.one<{ id: string }>(
        `SELECT id FROM folders WHERE user_id = ?1 AND id = ?2 AND deleted_at IS NULL`,
        this.userId, folderId,
      )
      if (!folder) throw new Error(`unknown folder ${folderId}`)
    }
    await this.write(
      `UPDATE chat_conversations SET folder_id = ?2, updated_at = ?3 WHERE user_id = ?1 AND id = ?4`,
      folderId, Date.now(), id,
    )
  }

async tagsForConversations(ids: readonly string[]): Promise<Map<string, ConversationTag[]>> {
    const out = new Map<string, ConversationTag[]>()
    // Written out rather than through Query: a join makes the builder's unqualified `user_id = ?1`
    // ambiguous, and the failure is a 500 on every conversation list. The ids arrive a page at a
    // time, so they are cut into chunks before the join rather than named in one statement.
    for (const chunk of idChunks(ids)) {
      const rows = await this.rows<{ conversation_id: string, tag_id: string, name: string, color: string | null }>(
        `SELECT ct.conversation_id, t.id AS tag_id, t.name, t.color
           FROM chat_conversation_tags ct JOIN tags t ON t.user_id = ct.user_id AND t.id = ct.tag_id
          WHERE ct.user_id = ?1 AND ct.conversation_id IN (${chunkMarks(chunk)}) ORDER BY t.name`,
        this.userId, ...chunk,
      )
      for (const row of rows) {
        const list = out.get(row.conversation_id) ?? []
        list.push({ id: row.tag_id, name: row.name, color: row.color ?? null })
        out.set(row.conversation_id, list)
      }
    }
    return out
  }

async addConversationTag(conversationId: string, tagId: string): Promise<void> {
    await this.write(
      `INSERT OR IGNORE INTO chat_conversation_tags (user_id, conversation_id, tag_id, created_at)
       VALUES (?1, ?2, ?3, ?4)`,
      conversationId, tagId, Date.now(),
    )
    await this.write(`UPDATE chat_conversations SET updated_at = ?2 WHERE user_id = ?1 AND id = ?3`, Date.now(), conversationId)
  }

async removeConversationTag(conversationId: string, tagId: string): Promise<void> {
    await this.write(
      `DELETE FROM chat_conversation_tags WHERE user_id = ?1 AND conversation_id = ?2 AND tag_id = ?3`,
      conversationId, tagId,
    )
  }

async conversationTags(): Promise<ConversationTag[]> {
    const rows = await this.rows<{ id: string, name: string, color: string | null, is_pinned: number }>(
      // `COLLATE NOCASE` is what the notes tag list orders by, and without it `"Zebra"` beats
      // `"apple"`, which is the one ordering a reader notices.
      `SELECT id, name, color, is_pinned FROM tags WHERE user_id = ?1 ORDER BY name COLLATE NOCASE`,
      this.userId,
    )
    return rows.map((row) => ({
      id: row.id,
      name: row.name,
      color: row.color ?? null,
      isPinned: row.is_pinned === 1,
    }))
  }

async knownFolder(folderId: string): Promise<boolean> {
    return !!(await this.one<{ id: string }>(
      `SELECT id FROM folders WHERE user_id = ?1 AND id = ?2 AND deleted_at IS NULL`,
      this.userId, folderId,
    ))
  }

async knownNote(noteId: string): Promise<boolean> {
    return !!(await this.one<{ id: string }>(
      `SELECT id FROM notes WHERE user_id = ?1 AND id = ?2 AND deleted_at IS NULL`,
      this.userId, noteId,
    ))
  }

async assertTaskReferences(input: { noteId?: string | null, conversationId?: string | null }): Promise<void> {
    if (input.noteId && !(await this.knownNote(input.noteId))) throw ApiError.notFound('Note not found')
    if (input.conversationId && !(await this.getConversation(input.conversationId))) {
      throw ApiError.notFound('Conversation not found')
    }
  }

async knownTag(tagId: string): Promise<boolean> {
    return !!(await this.one<{ id: string }>(`SELECT id FROM tags WHERE user_id = ?1 AND id = ?2`, this.userId, tagId))
  }

async tagName(tagId: string): Promise<string | null> {
    const row = await this.one<{ name: string }>(
      `SELECT name FROM tags WHERE user_id = ?1 AND id = ?2`,
      this.userId, tagId,
    )
    return row?.name ?? null
  }

async conversationTagCounts(): Promise<Map<string, number>> {
    // Joined rather than counted off the join table alone, so a tag's number describes the conversations
    // the reader would actually find under it — an archived one is out of the list the number labels.
    const rows = await this.rows<{ tag_id: string, n: number }>(
      `SELECT ct.tag_id, count(*) AS n
         FROM chat_conversation_tags ct
         JOIN chat_conversations c ON c.user_id = ct.user_id AND c.id = ct.conversation_id AND c.archived = 0 AND c.ephemeral = 0
        WHERE ct.user_id = ?1 GROUP BY ct.tag_id`,
      this.userId,
    )
    return new Map(rows.map((row) => [row.tag_id, row.n]))
  }

async getConversation(id: string): Promise<AssistantConversation | null> {
    const r = await this.one<ConversationRow>(
      `SELECT ${CONVERSATION_COLUMNS},
              (SELECT count(*) FROM chat_messages m WHERE m.user_id = c.user_id AND m.conversation_id = c.id) AS message_count
         FROM chat_conversations c WHERE c.user_id = ?1 AND c.id = ?2`,
      this.userId, id,
    )
    return r ? toConversation(r) : null
  }

async createConversation(
    title: string,
    folderId: string | null = null,
    ephemeral = false,
    parentId: string | null = null,
    /** The note this thread was started from, when it was started from one. */
    noteId: string | null = null,
    /** Where it came from: a routine, a sub-agent, an import, or the reader. */
    origin: AssistantConversationOrigin = 'chat',
    forkSourceMessageId: string | null = null,
    forkTargetMessageId: string | null = null,
  ): Promise<AssistantConversation> {
    const id = newId()
    const at = Date.now()
    await this.write(
      `INSERT INTO chat_conversations (id, user_id, title, folder_id, ephemeral, parent_id, fork_source_message_id, fork_target_message_id, note_id, origin, created_at, updated_at) VALUES (?2, ?1, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12)`,
      id, title, folderId, ephemeral ? 1 : 0, parentId, forkSourceMessageId, forkTargetMessageId, noteId, origin, at, at,
    )
    return { id, title, pinned: false, starred: false, archived: false, ephemeral, parentId, forkSourceMessageId, forkTargetMessageId, folderId, noteId, settings: {}, origin, createdAt: at, updatedAt: at, messageCount: 0, tags: [], summary: null, summaryUpto: null }
  }

async setConversationNote(id: string, noteId: string): Promise<void> {
    await this.write(
      `UPDATE chat_conversations SET note_id = ?2 WHERE user_id = ?1 AND id = ?3 AND note_id IS NULL`,
      noteId, id,
    )
  }

async setConversationSettings(id: string, settings: AssistantConversationSettings): Promise<void> {
    await this.write(
      `UPDATE chat_conversations SET settings = ?2, updated_at = ?3 WHERE user_id = ?1 AND id = ?4`,
      JSON.stringify(normalizeConversationSettings(settings)), Date.now(), id,
    )
  }

async createQuestion(input: {
    conversationId: string
    callId: string
    questions: AssistantQuestion[]
    expiresAt: number
  }): Promise<AssistantQuestionRow> {
    const id = newId()
    const at = Date.now()
    await this.write(
      `INSERT INTO chat_questions (user_id, id, conversation_id, call_id, questions, status, answers, created_at, expires_at, answered_at)
       VALUES (?1, ?2, ?3, ?4, ?5, 'pending', NULL, ?6, ?7, NULL)`,
      id, input.conversationId, input.callId, JSON.stringify(input.questions), at, input.expiresAt,
    )
    return { id, conversationId: input.conversationId, callId: input.callId, questions: input.questions, status: 'pending', answers: null, createdAt: at, expiresAt: input.expiresAt }
  }

async getQuestion(id: string): Promise<AssistantQuestionRow | null> {
    const row = await this.one<QuestionRow>(`SELECT ${QUESTION_COLUMNS} FROM chat_questions WHERE user_id = ?1 AND id = ?2`, this.userId, id)
    if (!row) return null
    if (row.status === 'pending' && row.expires_at <= Date.now()) {
      await this.write(`UPDATE chat_questions SET status = 'expired' WHERE user_id = ?1 AND id = ?2 AND status = 'pending'`, id)
      return toQuestion({ ...row, status: 'expired' })
    }
    return toQuestion(row)
  }

async pendingQuestions(conversationId: string): Promise<AssistantQuestionRow[]> {
    await this.write(
      `UPDATE chat_questions SET status = 'expired' WHERE user_id = ?1 AND conversation_id = ?2 AND status = 'pending' AND expires_at <= ?3`,
      conversationId, Date.now(),
    )
    const rows = await this.rows<QuestionRow>(
      `SELECT ${QUESTION_COLUMNS} FROM chat_questions WHERE user_id = ?1 AND conversation_id = ?2 AND status = 'pending' ORDER BY created_at ASC`,
      this.userId, conversationId,
    )
    return rows.map(toQuestion)
  }

async answerQuestion(id: string, answers: AssistantQuestionAnswers): Promise<AssistantQuestionRow | null> {
    const at = Date.now()
    await this.write(
      `UPDATE chat_questions SET status = 'answered', answers = ?3, answered_at = ?4
        WHERE user_id = ?1 AND id = ?2 AND status = 'pending' AND expires_at > ?4`,
      id, JSON.stringify(answers), at,
    )
    const row = await this.getQuestion(id)
    return row?.status === 'answered' ? row : null
  }

async cancelQuestion(id: string): Promise<AssistantQuestionRow | null> {
    await this.write(
      `UPDATE chat_questions SET status = 'cancelled', answered_at = ?3
        WHERE user_id = ?1 AND id = ?2 AND status = 'pending'`,
      id, Date.now(),
    )
    const row = await this.getQuestion(id)
    return row && row.status !== 'pending' ? row : null
  }
}
