
import type { AssistantConversation } from '@shared/assistant'

import { idChunks } from '../db/writes'

import { deleteChatObject } from './chat-files'

import { ATTACHMENT_DELETE_BATCH, Query, parseJson } from './assistant-store-core'

import { AssistantStoreCatalog } from './assistant-store-catalog'

export abstract class AssistantStoreConversationLifecycle extends AssistantStoreCatalog {
async clearConversationNote(id: string): Promise<void> {
    await this.write(
      `UPDATE chat_conversations SET note_id = NULL WHERE user_id = ?1 AND id = ?2`,
      id,
    )
  }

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

async clearSummary(id: string): Promise<void> {
    await this.write(
      `UPDATE chat_conversations SET summary = NULL, summary_upto = NULL WHERE user_id = ?1 AND id = ?2`,
      id,
    )
  }

async recordNoteWrite(noteId: string, conversationId: string): Promise<void> {
    await this.write(
      `INSERT INTO chat_note_writes (user_id, note_id, conversation_id, created_at) VALUES (?1, ?2, ?3, ?4)
       ON CONFLICT (user_id, note_id, conversation_id) DO UPDATE SET created_at = excluded.created_at`,
      noteId, conversationId, Date.now(),
    )
  }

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

async allChatAttachments(): Promise<Array<{ id: string, key: string }>> {
    return await this.rows<{ id: string, key: string }>(
      `SELECT id, key FROM chat_attachments WHERE user_id = ?1`,
      this.userId,
    )
  }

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
