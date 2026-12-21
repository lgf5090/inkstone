/** Conversation listing, folders, tags, questions, branches and cleanup. */
import { normalizeConversationSettings } from '@shared/assistant'
import type { AssistantConversation, AssistantConversationOrigin, AssistantConversationSettings, AssistantQuestion, AssistantQuestionAnswers, AssistantQuestionRow, ChatFolderNode, ChatProjectNode, ConversationTag } from '@shared/assistant'
import { likePattern } from '@shared/markdown-utils'
import { tagScopePredicate } from '../db/rows'
import { chunkMarks, idChunks } from '../db/writes'
import { ApiError } from '../lib/errors'
import { deleteChatObject } from './chat-files'
import { newId } from '../lib/id'
import { QUESTION_COLUMNS, toConversation, toQuestion } from './assistant-store-chat-rows'
import { ATTACHMENT_DELETE_BATCH, Query, parseJson, searchSnippet } from './assistant-store-core'
import { CONVERSATION_COLUMNS } from './assistant-store-model-rows'
import type { ConversationRow, QuestionRow } from './assistant-store-chat-rows'
import type { ConversationCursor } from './assistant-store-core'
import { AssistantStoreCatalog } from './assistant-store-catalog'
export abstract class AssistantStoreConversations extends AssistantStoreCatalog {

  // ----------------------------------------------------------- conversations

  /**
   * The list, optionally narrowed to one folder (with its subfolders) or one tag (with its subtree).
   *
   * Both halves nest for the same reason: a reader who files things underneath a project, or labels
   * them `work/meeting`, expects the parent to show the lot — which is how the notebook's folder rows
   * and the notes list already behave. A tag filter that matched the exact id alone hid the
   * conversations it was supposed to gather.
   */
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

  /**
   * The earliest message in each conversation that contains the search term.
   *
   * `ROW_NUMBER` rather than a per-conversation query: the list is a page of at most a hundred rows, and
   * one statement over the ids is one round trip instead of a hundred. The earliest hit is the one a
   * reader looking for "where did we talk about this" means, and it is also the one a transcript opens at.
   */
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

  /** The note folder tree with conversation counts, plus how many conversations hold no folder. */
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

  /** How many conversations answer under each project, and how many answer under none. */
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

  /** The folder and every folder beneath it, walked to a depth no real tree reaches. */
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

  /**
   * Files a conversation under a project, which is what gives it the project's instructions.
   *
   * A project that no longer exists is refused rather than silently kept: a conversation whose project
   * row vanished must not go on answering under instructions nobody can see or edit.
   */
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

  /** The tags on these conversations, keyed by conversation id. */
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

  /** The reader's own tags, straight from the notebook's tag table. */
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

  /** A folder the reader actually owns and has not deleted; the route turns a false into a 400. */
  async knownFolder(folderId: string): Promise<boolean> {
    return !!(await this.one<{ id: string }>(
      `SELECT id FROM folders WHERE user_id = ?1 AND id = ?2 AND deleted_at IS NULL`,
      this.userId, folderId,
    ))
  }

  /** Whether this account owns a live note, so a conversation cannot be labelled with a stranger's. */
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

  /**
   * The name a tag id carries, or `null` when the reader has no such tag.
   *
   * A chat filter arrives as an id, but the tag subtree is spelled in names, so the id has to become
   * its name before `tagScopePredicate()` can gather the descendants. `null` rather than a throw:
   * a filter naming a tag the reader does not own answers "nothing", which is what the route wants.
   */
  async tagName(tagId: string): Promise<string | null> {
    const row = await this.one<{ name: string }>(
      `SELECT name FROM tags WHERE user_id = ?1 AND id = ?2`,
      this.userId, tagId,
    )
    return row?.name ?? null
  }

  /** How many conversations carry each tag, for the filter row. */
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

  /**
   * Records where a thread came from, once.
   *
   * The first note wins: a conversation that has already said which note it belongs to is not re-labelled
   * by a later turn read beside another one, or the chip would change meaning under the reader.
   */
  async setConversationNote(id: string, noteId: string): Promise<void> {
    await this.write(
      `UPDATE chat_conversations SET note_id = ?2 WHERE user_id = ?1 AND id = ?3 AND note_id IS NULL`,
      noteId, id,
    )
  }

  /**
   * Replaces this thread's overrides whole.
   *
   * A merge would leave a field the reader cleared in place: the client sends the settings it means,
   * and a key it stopped sending is a key that must stop applying.
   */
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

  /** The row as it stands now, with a lapsed pending question marked expired before it is answered from. */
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

  /** Only a pending question can be answered; a second submission returns null rather than overwriting. */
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

  /**
   * Lets the thread go of the note it was started from.
   *
   * The write-once rule above is what keeps a later turn from re-labelling a thread under the reader; it is
   * not a reason a wrong label has to stay. A thread mislabelled at creation would otherwise go on showing
   * up in that note's backlink panel forever, with nothing the reader can do about it. This one is not
   * guarded by `note_id IS NULL` — that is the row it is asked to clear.
   */
  async clearConversationNote(id: string): Promise<void> {
    await this.write(
      `UPDATE chat_conversations SET note_id = NULL WHERE user_id = ?1 AND id = ?2`,
      id,
    )
  }

  /**
   * The branch a conversation sits on: the thread it was forked from, and the threads forked off the same
   * point.
   *
   * Siblings are found by parent, not by a copied ancestor id, because a fork's parent is the only thing
   * that records where it came from. A root conversation has no parent and therefore no siblings — the
   * threads forked off it are its children, which is a different question and is answered by their own
   * `parentId`.
   */
  async conversationBranches(id: string): Promise<{
    parent: { id: string, title: string, messageId: string | null } | null,
    siblings: Array<{ id: string, title: string, updatedAt: number, messageId: string | null }>,
  } | null> {
    const conversation = await this.getConversation(id)
    if (!conversation) return null
    const parentId = conversation.parentId
    if (!parentId) return { parent: null, siblings: [] }
    const parent = await this.one<{ id: string, title: string, has_source: number }>(
      `SELECT c.id, c.title, EXISTS (
         SELECT 1 FROM chat_messages m
          WHERE m.user_id = c.user_id AND m.conversation_id = c.id AND m.id = ?3
       ) AS has_source
         FROM chat_conversations c WHERE c.user_id = ?1 AND c.id = ?2`,
      this.userId, parentId, conversation.forkSourceMessageId,
    )
    const siblings = await this.rows<{ id: string, title: string, updated_at: number, fork_target_message_id: string | null }>(
      `SELECT c.id, c.title, c.updated_at, m.id AS fork_target_message_id
         FROM chat_conversations c
         LEFT JOIN chat_messages m
           ON m.user_id = c.user_id AND m.conversation_id = c.id AND m.id = c.fork_target_message_id
        WHERE c.user_id = ?1 AND c.parent_id = ?2
        ORDER BY c.created_at, c.id`,
      this.userId, parentId,
    )
    return {
      parent: parent ? { id: parent.id, title: parent.title, messageId: parent.has_source ? conversation.forkSourceMessageId ?? null : null } : null,
      siblings: siblings.map((row) => ({ id: row.id, title: row.title, updatedAt: row.updated_at, messageId: row.fork_target_message_id })),
    }
  }

  async messageBranches(conversationId: string, messageIds: readonly string[]): Promise<Map<string, Array<{ id: string, title: string, targetMessageId: string }>>> {
    const found = new Map<string, Array<{ id: string, title: string, targetMessageId: string }>>()
    for (const chunk of idChunks(messageIds)) {
      const rows = await this.rows<{ id: string, title: string, source: string, target: string }>(
        `SELECT id, title, fork_source_message_id AS source, fork_target_message_id AS target
           FROM chat_conversations
          WHERE user_id = ?1 AND parent_id = ?2 AND fork_target_message_id IS NOT NULL
            AND EXISTS (SELECT 1 FROM chat_messages m
              WHERE m.user_id = chat_conversations.user_id AND m.conversation_id = chat_conversations.id
                AND m.id = chat_conversations.fork_target_message_id)
            AND fork_source_message_id IN (SELECT value FROM json_each(?3))
          ORDER BY created_at, id`,
        this.userId, conversationId, JSON.stringify(chunk),
      )
      for (const row of rows) {
        const list = found.get(row.source) ?? []
        list.push({ id: row.id, title: row.title, targetMessageId: row.target })
        found.set(row.source, list)
      }
    }
    return found
  }

  /**
   * A new conversation holding this one up to and including one message.
   *
   * The point of branching is to try a different answer without losing the thread that led there, so the
   * rows are copied rather than referenced: the two conversations then diverge freely, and deleting
   * either leaves the other whole. The copied turns keep their words, their thinking, their tools and
   * their verdicts, and the fork keeps the note the thread started from; only the ids and the timestamps
   * are new, because the rowid is what orders a thread.
   *
   * The summary is deliberately not copied. It describes a conversation that ended somewhere else, and
   * carrying it would have the fork summarised by a rollup of turns it does not have.
   */
  async forkConversation(from: string, uptoMessageId: string, title: string, ephemeral = false, sourceMessageId = uptoMessageId): Promise<AssistantConversation | null> {
    const source = await this.getConversation(from)
    if (!source) return null
    // Every turn of the source, because the cut can be anywhere in it: a fork made from one page would
    // copy the end of a conversation and leave its beginning behind, and the reader would never be told.
    const rows = await this.allMessages(from)
    const cut = rows.findIndex((row) => row.id === uptoMessageId)
    if (cut < 0) return null
    const fork = await this.createConversation(title, source.folderId, ephemeral, from, source.noteId, 'chat', sourceMessageId)
    const base = Date.now()
    let targetMessageId: string | null = null
    try {
      for (const [index, row] of rows.slice(0, cut + 1).entries()) {
        const copied = await this.addMessage({
          conversationId: fork.id,
          role: row.role,
          content: row.content,
          reasoning: row.reasoning ?? '',
          tools: row.tools.map(({ approval: _approval, ...tool }) => tool),
          attachments: row.attachments ?? [],
          status: row.status,
          error: row.error,
          source: row.source,
          usage: row.usage ?? null,
          durationMs: row.durationMs,
          modelLabel: row.modelLabel,
          ...(row.sources ? { sources: row.sources } : {}),
          ...(row.scopes ? { scopes: row.scopes } : {}),
          createdAt: base + index,
        })
        if (row.id === uptoMessageId) targetMessageId = copied.id
      }
      if (targetMessageId) {
        await this.write(
          `UPDATE chat_conversations SET fork_target_message_id = ?2 WHERE user_id = ?1 AND id = ?3`,
          targetMessageId, fork.id,
        )
      }
    } catch (error) {
      await this.deleteConversation(fork.id)
      throw error
    }
    return (await this.getConversation(fork.id)) ?? fork
  }

  async renameConversation(id: string, title: string): Promise<void> {
    await this.write(
      `UPDATE chat_conversations SET title = ?2, updated_at = ?3 WHERE user_id = ?1 AND id = ?4`,
      title, Date.now(), id,
    )
  }

  async setConversationStarred(id: string, starred: boolean): Promise<void> {
    await this.write(
      `UPDATE chat_conversations SET starred = ?2 WHERE user_id = ?1 AND id = ?3`,
      starred ? 1 : 0, id,
    )
  }

  async setConversationPinned(id: string, pinned: boolean): Promise<void> {
    await this.write(
      `UPDATE chat_conversations SET pinned = ?2 WHERE user_id = ?1 AND id = ?3`,
      pinned ? 1 : 0, id,
    )
  }

  /**
   * Put a conversation away, or take it back out.
   *
   * Archiving is not deleting and not starring: the thread stays whole, stays searchable and stays in the
   * backup, and only the everyday list stops showing it. That is why it is a column of its own rather than
   * a second meaning for one of the two flags already here.
   */
  async setConversationArchived(id: string, archived: boolean): Promise<void> {
    await this.write(
      `UPDATE chat_conversations SET archived = ?2 WHERE user_id = ?1 AND id = ?3`,
      archived ? 1 : 0, id,
    )
  }

  async setSummary(id: string, summary: string, upto: number): Promise<void> {
    await this.write(
      `UPDATE chat_conversations SET summary = ?2, summary_upto = ?3 WHERE user_id = ?1 AND id = ?4`,
      summary.slice(0, 4000), upto, id,
    )
  }

  /**
   * Drop the rollup a conversation was carrying.
   *
   * The summary is a paragraph about a span of rows, and the next turn only ever rolls forward from the
   * mark it was written at. A transcript that lost a turn — or whose turn was retyped — is no longer the
   * one that paragraph describes, so it goes rather than standing over words that have changed.
   */
  async clearSummary(id: string): Promise<void> {
    await this.write(
      `UPDATE chat_conversations SET summary = NULL, summary_upto = NULL WHERE user_id = ?1 AND id = ?2`,
      id,
    )
  }

  /**
   * Note that a conversation wrote a note.
   *
   * Written after the note's own write succeeded, so a thread that tried and failed does not claim a
   * note it never touched. One row per (note, conversation): a thread that appends three times is one
   * origin, and the panel lists threads rather than edits. The timestamp is refreshed on every later
   * write, because the question the panel answers is "which exchange produced this", and the most
   * recent one is the useful answer.
   */
  async recordNoteWrite(noteId: string, conversationId: string): Promise<void> {
    await this.write(
      `INSERT INTO chat_note_writes (user_id, note_id, conversation_id, created_at) VALUES (?1, ?2, ?3, ?4)
       ON CONFLICT (user_id, note_id, conversation_id) DO UPDATE SET created_at = excluded.created_at`,
      noteId, conversationId, Date.now(),
    )
  }

  /** The conversations that wrote this note, newest first: the note's "from a conversation" backlinks. */
  async noteWriteOrigins(noteId: string, limit = 5): Promise<Array<{ id: string, title: string, updatedAt: number }>> {
    const rows = await this.rows<{ id: string, title: string, updated_at: number }>(
      `SELECT c.id AS id, c.title AS title, c.updated_at AS updated_at
         FROM chat_note_writes w
         JOIN chat_conversations c ON c.user_id = w.user_id AND c.id = w.conversation_id
        WHERE w.user_id = ?1 AND w.note_id = ?2
        ORDER BY w.created_at DESC LIMIT ?3`,
      this.userId, noteId, Math.max(1, Math.min(20, limit)),
    )
    return rows.map((row) => ({ id: row.id, title: row.title, updatedAt: row.updated_at }))
  }

  /**
   * Every file the conversation's turns carried.
   *
   * Read before the rows go, because the ids live inside each message's JSON: once the turns are
   * deleted there is nothing left to say which objects belonged to them, and the bytes would sit in
   * storage for a conversation that no longer exists.
   */
  async conversationAttachmentIds(id: string): Promise<string[]> {
    const rows = await this.rows<{ attachments: string | null }>(
      `SELECT attachments FROM chat_messages WHERE user_id = ?1 AND conversation_id = ?2`,
      this.userId, id,
    )
    const ids = new Set<string>()
    for (const row of rows) {
      const parsed = parseJson(row.attachments)
      if (!Array.isArray(parsed)) continue
      for (const value of parsed) if (typeof value === 'string' && /^[0-9a-hjkmnp-tv-z]{6,64}$/.test(value)) ids.add(value)
    }
    return [...ids]
  }

  /** Every attachment row this account owns, so "delete everything" can take the bytes too. */
  async allChatAttachments(): Promise<Array<{ id: string, key: string }>> {
    return await this.rows<{ id: string, key: string }>(
      `SELECT id, key FROM chat_attachments WHERE user_id = ?1`,
      this.userId,
    )
  }

  /**
   * The rows behind any number of ids, in batches.
   *
   * `chatAttachments` caps at one turn's worth because that is what a turn carries; deleting a whole
   * thread asks about every file it ever used, which can be far more than one statement's parameter
   * budget allows.
   */
  async chatAttachmentRows(ids: readonly string[]): Promise<Array<{ id: string, key: string }>> {
    const out: Array<{ id: string, key: string }> = []
    for (let index = 0; index < ids.length; index += ATTACHMENT_DELETE_BATCH) {
      const q = new Query(this.userId)
      q.inList('id', ids.slice(index, index + ATTACHMENT_DELETE_BATCH))
      out.push(...await this.rows<{ id: string, key: string }>(
        `SELECT id, key FROM chat_attachments WHERE ${q.where}`,
        ...q.binds,
      ))
    }
    return out
  }

  /** Removes the rows of files whose objects are about to go (or already have). */
  async deleteChatAttachments(ids: readonly string[]): Promise<void> {
    for (let index = 0; index < ids.length; index += ATTACHMENT_DELETE_BATCH) {
      const q = new Query(this.userId)
      q.inList('id', ids.slice(index, index + ATTACHMENT_DELETE_BATCH))
      await this.runScoped(`DELETE FROM chat_attachments WHERE ${q.where}`, ...q.binds)
    }
  }

  async deleteConversation(id: string): Promise<void> {
    const tables = [
      'chat_messages', 'chat_answer_versions', 'chat_pending_actions', 'chat_active_runs', 'chat_run_events',
      'chat_conversation_tags', 'chat_artifact_versions', 'chat_artifacts', 'chat_note_writes',
      'chat_questions', 'chat_share_links',
    ]
    await this.db.batch([
      ...tables.map((table) => this.db.prepare(`DELETE FROM ${table} WHERE user_id = ?1 AND conversation_id = ?2`).bind(this.userId, id)),
      this.db.prepare(`DELETE FROM chat_conversations WHERE user_id = ?1 AND id = ?2`).bind(this.userId, id),
    ])
  }

  async deleteAllConversations(): Promise<number> {
    const before = await this.one<{ n: number }>(
      `SELECT count(*) AS n FROM chat_conversations WHERE user_id = ?1`,
      this.userId,
    )
    const tables = [
      'chat_messages', 'chat_answer_versions', 'chat_pending_actions', 'chat_active_runs', 'chat_run_events', 'chat_research_runs',
      'chat_conversation_tags', 'chat_artifact_versions', 'chat_artifacts', 'chat_note_writes',
      'chat_questions', 'chat_share_links',
    ]
    await this.db.batch([
      ...tables.map((table) => this.db.prepare(`DELETE FROM ${table} WHERE user_id = ?1`).bind(this.userId)),
      this.db.prepare(`DELETE FROM chat_conversations WHERE user_id = ?1`).bind(this.userId),
    ])
    return before?.n ?? 0
  }

  /**
   * Delete the temporary conversations whose retention has run out.
   *
   * Measured from `updated_at` rather than `created_at`, so a thread the reader came back to is not
   * deleted under them. The cascade is the reader's own delete, because a message or a draft left behind
   * by a sweep is exactly the trace this feature exists to leave behind.
   */
  async purgeEphemeral(before: number, limit = 50): Promise<number> {
    const rows = await this.rows<{ id: string }>(
      `SELECT id FROM chat_conversations
        WHERE user_id = ?1 AND ephemeral = 1 AND updated_at < ?2
        ORDER BY updated_at LIMIT ?3`,
      this.userId, before, limit,
    )
    for (const row of rows) {
      const attachmentIds = await this.conversationAttachmentIds(row.id)
      const files = await this.chatAttachmentRows(attachmentIds)
      await this.deleteConversation(row.id)
      await this.deleteChatAttachments(attachmentIds)
      for (const file of files) {
        try {
          await deleteChatObject(this.env, file.key)
        } catch (error) {
          console.warn('[inkstone] temporary chat attachment cleanup failed', error instanceof Error ? error.message : 'unknown')
        }
      }
    }
    return rows.length
  }
}
