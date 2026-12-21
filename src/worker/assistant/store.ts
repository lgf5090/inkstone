import { CHAT_ATTACHMENT_PURGE_LIMIT } from './assistant-store-maintenance'

import { CHAT_ATTACHMENT_RETENTION_DAYS, EPHEMERAL_CONVERSATION_RETENTION_DAYS } from '@shared/assistant'
import type { Env } from '../env'
import { deleteChatObject } from './chat-files'


export * from './assistant-store-constants'
export * from './assistant-store-core'
export * from './assistant-store-messages'
export * from './assistant-store-task-contracts'
export * from './assistant-store-maintenance'
export * from './assistant-store-provider-rows'
export * from './assistant-store-model-rows'
export * from './assistant-store-chat-rows'
export * from './assistant-store-task-rows'
export * from './assistant-store-automation-rows'

import { AssistantStoreRuns } from './assistant-store-runs'

export class AssistantStore extends AssistantStoreRuns {
}

export async function purgeExpiredEphemeralConversations(
  db: D1Database,
  env: Env,
  now = Date.now(),
  limit = 20,
): Promise<number> {
  const before = now - EPHEMERAL_CONVERSATION_RETENTION_DAYS * 24 * 60 * 60 * 1000
  const { results } = await db.prepare(
    `SELECT user_id FROM chat_conversations
      WHERE ephemeral = 1 AND updated_at < ?1
      GROUP BY user_id ORDER BY min(updated_at) LIMIT ?2`,
  ).bind(before, limit).all<{ user_id: string }>()
  let removed = 0
  for (const row of results ?? []) {
    removed += await new AssistantStore(db, row.user_id, env).purgeEphemeral(before)
  }
  return removed
}

export async function purgeExpiredChatAttachments(
  db: D1Database,
  env: Env,
  now = Date.now(),
  limit = CHAT_ATTACHMENT_PURGE_LIMIT,
): Promise<number> {
  const cutoff = now - CHAT_ATTACHMENT_RETENTION_DAYS * 24 * 60 * 60 * 1000
  const capped = Math.min(CHAT_ATTACHMENT_PURGE_LIMIT, Math.max(1, Math.trunc(limit)))
  const { results } = await db.prepare(
    `SELECT a.user_id, a.id FROM chat_attachments a
      WHERE a.created_at < ?1
        AND NOT EXISTS (
          SELECT 1 FROM chat_messages m
          JOIN json_each(CASE WHEN json_valid(m.attachments) THEN m.attachments ELSE '[]' END) j
          WHERE m.user_id = a.user_id AND j.value = a.id
        )
        AND NOT EXISTS (
          SELECT 1 FROM chat_answer_versions v
          JOIN json_each(CASE WHEN json_valid(v.attachments) THEN v.attachments ELSE '[]' END) j
          WHERE v.user_id = a.user_id AND j.value = a.id
        )
      ORDER BY a.created_at ASC, a.id ASC LIMIT ?2`,
  ).bind(cutoff, capped).all<{ user_id: string, id: string }>()
  const byUser = new Map<string, string[]>()
  for (const row of results ?? []) {
    const ids = byUser.get(row.user_id) ?? []
    ids.push(row.id)
    byUser.set(row.user_id, ids)
  }
  let removed = 0
  for (const [userId, ids] of byUser) {
    const store = new AssistantStore(db, userId, env)
    const files = await store.chatAttachmentRows(ids)
    await store.deleteChatAttachments(ids)
    removed += ids.length
    for (const file of files) {
      try {
        await deleteChatObject(env, file.key)
      } catch (error) {
        console.warn('[inkstone] expired chat attachment cleanup failed', error instanceof Error ? error.message : 'unknown')
      }
    }
  }
  return removed
}
