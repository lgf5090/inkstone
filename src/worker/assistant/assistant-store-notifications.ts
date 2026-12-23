
import { clipToolPayload } from '@shared/assistant'
import type { AssistantNotification, PendingAction } from '@shared/assistant'
import { MAX_CHAT_ATTACHMENTS } from '@shared/assistant'
import { type PendingActionStatus } from '@shared/assistant'

import { ApiError } from '../lib/errors'
import { newId } from '../lib/id'
import { toAction, toNotification, toPushSubscription } from './assistant-store-automation-rows'
import { PENDING_ACTION_TTL_MS, PUSH_SUBSCRIPTION_ERROR_CHARS, PUSH_SUBSCRIPTION_FAILURE_LIMIT, PUSH_SUBSCRIPTION_LIMIT } from './assistant-store-constants'
import { NOTIFICATION_LINK_MAX_CHARS, Query, decodeStringList, decodeTools } from './assistant-store-core'
import { idReadChunks } from './assistant-store-maintenance'

import type { ActionRow, NotificationRow, PushSubscriptionRow } from './assistant-store-automation-rows'
import type { AssistantPushSubscription } from './assistant-store-constants'
import type { NewNotification } from './assistant-store-task-contracts'

import { AssistantStoreTaskDetails } from './assistant-store-task-details'

export abstract class AssistantStoreNotifications extends AssistantStoreTaskDetails {
async listNotifications(opts: { unreadOnly?: boolean, limit?: number } = {}): Promise<AssistantNotification[]> {
    const q = new Query(this.userId)
    if (opts.unreadOnly) q.raw(`read_at IS NULL`)
    const limit = q.add(opts.limit ?? 50)
    const list = await this.rows<NotificationRow>(
      `SELECT * FROM chat_notifications WHERE ${q.where} ORDER BY created_at DESC LIMIT ${limit}`,
      ...q.binds,
    )
    return list.map(toNotification)
  }

notificationInsertStatement(input: NewNotification, at = Date.now(), guard?: { reminderId: string }): {
    statement: D1PreparedStatement
    notification: AssistantNotification
  } {
    const id = input.id ?? newId()
    const title = input.title.slice(0, 200)
    const body = input.body.slice(0, 8000)
    const link = (input.link ?? '').trim().slice(0, NOTIFICATION_LINK_MAX_CHARS) || null
    const automationId = input.automationId ?? null
    const subscriptionId = input.subscriptionId ?? null
    const statement = guard
      ? this.db.prepare(
          `INSERT INTO chat_notifications (id, user_id, title, body, automation_id, link, subscription_id, created_at)
           SELECT ?2, ?1, ?3, ?4, ?5, ?6, ?7, ?8
            WHERE EXISTS (
              SELECT 1 FROM todos_reminders WHERE user_id = ?1 AND id = ?9 AND fired_at = ?8
            )
              AND NOT EXISTS (
                SELECT 1 FROM chat_notifications WHERE user_id = ?1 AND automation_id = ?5
              )`,
        ).bind(this.userId, id, title, body, automationId, link, subscriptionId, at, guard.reminderId)
      : this.db.prepare(
          `INSERT INTO chat_notifications (id, user_id, title, body, automation_id, link, subscription_id, created_at)
           VALUES (?2, ?1, ?3, ?4, ?5, ?6, ?7, ?8)
           ON CONFLICT(user_id, id) DO NOTHING`,
        ).bind(this.userId, id, title, body, automationId, link, subscriptionId, at)
    return {
      statement,
      notification: { id, title, body, automationId, link, subscriptionId, readAt: null, createdAt: at },
    }
  }

async createNotification(input: NewNotification): Promise<AssistantNotification> {
    const { statement, notification } = this.notificationInsertStatement(input)
    await statement.run()
    return notification
  }

async unreadCount(): Promise<number> {
    const r = await this.one<{ n: number }>(
      `SELECT count(*) AS n FROM chat_notifications WHERE user_id = ?1 AND read_at IS NULL`,
      this.userId,
    )
    return r?.n ?? 0
  }

async listUnpushedNotificationIds(sinceAt: number, limit: number): Promise<string[]> {
    const q = new Query(this.userId)
    q.raw(`read_at IS NULL`)
      .raw(`pushed_at IS NULL`)
      .raw(`created_at >= ${q.add(sinceAt)}`)
    const list = await this.rows<{ id: string }>(
      `SELECT id FROM chat_notifications WHERE ${q.where} ORDER BY created_at LIMIT ${q.add(limit)}`,
      ...q.binds,
    )
    return list.map((row) => row.id)
  }

async markNotificationsPushed(ids: readonly string[], at = Date.now()): Promise<number> {
    let marked = 0
    for (const chunk of idReadChunks(ids)) {
      const q = new Query(this.userId)
      q.raw(`pushed_at IS NULL`).inList('id', chunk)
      // The stamped value is added last, so its number follows the id list it sits outside of in the text:
      // SQLite binds by index, and a `Query` cannot name a value it was never given.
      const stamp = q.add(at)
      marked += await this.runScoped(
        `UPDATE chat_notifications SET pushed_at = ${stamp} WHERE ${q.where}`,
        ...q.binds,
      )
    }
    return marked
  }

async markRead(id?: string): Promise<void> {
    if (id) {
      await this.write(`UPDATE chat_notifications SET read_at = ?2 WHERE user_id = ?1 AND id = ?3`, Date.now(), id)
      return
    }
    await this.write(`UPDATE chat_notifications SET read_at = ?2 WHERE user_id = ?1 AND read_at IS NULL`, Date.now())
  }

async deleteNotification(id: string): Promise<void> {
    await this.write(`DELETE FROM chat_notifications WHERE user_id = ?1 AND id = ?2`, id)
  }

async upsertPushSubscription(input: { endpoint: string, p256dh: string, auth: string }): Promise<AssistantPushSubscription> {
    const id = newId()
    // A renewed subscription overwrites its own keys and clears the failure ledger: the browser re-subscribing
    // at the same endpoint is evidence the device is still there, and a count carried over from the old keys
    // would delete a working subscription on the fifth send after the reader had just asked to be notified.
    // The conflict target is the account-qualified unique index, so two accounts can never overwrite
    // each other's row even if a push service ever handed out the same endpoint string twice.
    // The per-account ceiling is part of the same statement, so two registrations racing at the limit cannot
    // both slip in: a row for an endpoint the account already holds always renews, any other row is written
    // only while the account holds fewer than `PUSH_SUBSCRIPTION_LIMIT` devices.
    const written = await this.write(
      `INSERT INTO chat_push_subscriptions (id, user_id, endpoint, p256dh, auth, created_at, failures, last_error)
       SELECT ?2, ?1, ?3, ?4, ?5, ?6, 0, NULL
       WHERE EXISTS (SELECT 1 FROM chat_push_subscriptions WHERE user_id = ?1 AND endpoint = ?3)
          OR (SELECT count(*) FROM chat_push_subscriptions WHERE user_id = ?1) < ?7
       ON CONFLICT(user_id, endpoint) DO UPDATE SET p256dh = excluded.p256dh, auth = excluded.auth,
         failures = 0, last_error = NULL`,
      id, input.endpoint, input.p256dh, input.auth, Date.now(), PUSH_SUBSCRIPTION_LIMIT,
    )
    if (written === 0) {
      throw ApiError.badRequest(`This account already holds ${PUSH_SUBSCRIPTION_LIMIT} notification devices, the most one account may have. Remove one before adding another.`)
    }
    const row = await this.one<PushSubscriptionRow>(
      `SELECT * FROM chat_push_subscriptions WHERE user_id = ?1 AND endpoint = ?2`,
      this.userId, input.endpoint,
    )
    if (!row) throw new Error('the push subscription write produced no row')
    return toPushSubscription(row)
  }

async listPushSubscriptions(): Promise<AssistantPushSubscription[]> {
    const q = new Query(this.userId)
    // New accounts are held to `PUSH_SUBSCRIPTION_LIMIT` by the upsert; the hard cap here keeps a row set
    // written before that ceiling existed from turning every fan-out into an unbounded read and send loop.
    const list = await this.rows<PushSubscriptionRow>(
      `SELECT * FROM chat_push_subscriptions WHERE ${q.where} ORDER BY created_at LIMIT ${PUSH_SUBSCRIPTION_LIMIT}`,
      ...q.binds,
    )
    return list.map(toPushSubscription)
  }

async deletePushSubscription(endpoint: string): Promise<boolean> {
    return await this.write(`DELETE FROM chat_push_subscriptions WHERE user_id = ?1 AND endpoint = ?2`, endpoint) > 0
  }

async deletePushSubscriptionById(id: string): Promise<boolean> {
    return await this.write(`DELETE FROM chat_push_subscriptions WHERE user_id = ?1 AND id = ?2`, id) > 0
  }

async notePushFailure(endpoint: string, error: string): Promise<{ failures: number, dropped: boolean }> {
    const touched = await this.write(
      `UPDATE chat_push_subscriptions SET failures = failures + 1, last_error = ?2 WHERE user_id = ?1 AND endpoint = ?3`,
      error.slice(0, PUSH_SUBSCRIPTION_ERROR_CHARS), endpoint,
    )
    if (!touched) return { failures: 0, dropped: false }
    const row = await this.one<{ failures: number }>(
      `SELECT failures FROM chat_push_subscriptions WHERE user_id = ?1 AND endpoint = ?2`,
      this.userId, endpoint,
    )
    const failures = row?.failures ?? 0
    if (failures < PUSH_SUBSCRIPTION_FAILURE_LIMIT) return { failures, dropped: false }
    await this.deletePushSubscription(endpoint)
    return { failures, dropped: true }
  }

async createPendingAction(input: {
    conversationId: string, tool: string, targetId: string, targetLabel: string,
    /** Kept so an external call can be replayed after the reader approves it. */
    args?: Record<string, unknown>
  }): Promise<PendingAction> {
    const id = newId()
    const at = Date.now()
    const expires = at + PENDING_ACTION_TTL_MS
    const label = input.targetLabel.slice(0, 300)
    await this.write(
      `INSERT INTO chat_pending_actions
         (id, user_id, conversation_id, tool, target_id, target_label, args, status, created_at, expires_at)
       VALUES (?2, ?1, ?3, ?4, ?5, ?6, ?7, 'pending', ?8, ?9)`,
      id, input.conversationId, input.tool, input.targetId, label, JSON.stringify(input.args ?? {}), at, expires,
    )
    return {
      id,
      tool: input.tool,
      conversationId: input.conversationId,
      targetId: input.targetId,
      targetLabel: label,
      args: input.args ?? {},
      status: 'pending',
      error: null,
      createdAt: at,
      expiresAt: expires,
    }
  }

async getPendingAction(id: string): Promise<PendingAction | null> {
    const r = await this.one<ActionRow>(
      `SELECT * FROM chat_pending_actions WHERE user_id = ?1 AND id = ?2`,
      this.userId, id,
    )
    return r ? toAction(r) : null
  }

async claimPendingAction(id: string, status: 'approved' | 'cancelled'): Promise<boolean> {
    return await this.write(
      `UPDATE chat_pending_actions SET status = ?2, resolved_at = ?3
         WHERE user_id = ?1 AND id = ?4 AND status = 'pending'`,
      status, Date.now(), id,
    ) > 0
  }

async resolvePendingAction(id: string, patch: { status: PendingActionStatus, error?: string | null }): Promise<void> {
    await this.write(
      `UPDATE chat_pending_actions SET status = ?2, error = ?3, resolved_at = ?4 WHERE user_id = ?1 AND id = ?5`,
      patch.status, patch.error ?? null, Date.now(), id,
    )
  }

async actionStatesForConversation(conversationId: string): Promise<Map<string, PendingAction>> {
    const list = await this.rows<ActionRow>(
      `SELECT * FROM chat_pending_actions WHERE user_id = ?1 AND conversation_id = ?2`,
      this.userId, conversationId,
    )
    const out = new Map<string, PendingAction>()
    for (const r of list) {
      const action = toAction(r)
      out.set(action.id, action)
    }
    return out
  }

async attachActionToMessage(messageId: string, toolId: string, action: PendingAction, result?: string): Promise<void> {
    const r = await this.one<{ tools: string | null }>(
      `SELECT tools FROM chat_messages WHERE user_id = ?1 AND id = ?2`,
      this.userId, messageId,
    )
    if (!r) return
    const tools = decodeTools(r.tools).map((tool) => (tool.id === toolId
      ? { ...tool, approval: action, ...(result ? { result: clipToolPayload(result) } : {}) }
      : tool))
    await this.write(`UPDATE chat_messages SET tools = ?2 WHERE user_id = ?1 AND id = ?3`, JSON.stringify(tools), messageId)
  }

async pruneToolResults(conversationId: string, keepRecent: number): Promise<number> {
    const rows = await this.rows<{ id: string, tools: string | null }>(
      `SELECT id, tools FROM chat_messages
        WHERE user_id = ?1 AND conversation_id = ?2 AND role = 'assistant' AND tools IS NOT NULL
        ORDER BY created_at DESC, id DESC LIMIT 200`,
      this.userId, conversationId,
    )
    let changed = 0
    for (const row of rows.slice(Math.max(0, keepRecent))) {
      const tools = decodeTools(row.tools)
      if (!tools.length || tools.every((tool) => tool.pruned)) continue
      const next = tools.map((tool) => (tool.status === 'running' ? tool : { ...tool, pruned: true }))
      await this.write(`UPDATE chat_messages SET tools = ?2 WHERE user_id = ?1 AND id = ?3`, JSON.stringify(next), row.id)
      changed += 1
    }
    return changed
  }

async appendMessageAttachments(messageId: string, ids: readonly string[]): Promise<void> {
    if (!ids.length) return
    const row = await this.one<{ attachments: string | null }>(
      `SELECT attachments FROM chat_messages WHERE user_id = ?1 AND id = ?2`,
      this.userId, messageId,
    )
    if (!row) return
    const merged = [...new Set([...decodeStringList(row.attachments), ...ids])].slice(0, MAX_CHAT_ATTACHMENTS)
    await this.write(`UPDATE chat_messages SET attachments = ?2 WHERE user_id = ?1 AND id = ?3`, JSON.stringify(merged), messageId)
  }

async messageForAction(actionId: string): Promise<{ messageId: string, toolId: string } | null> {
    const list = await this.rows<{ id: string, tools: string | null }>(
      `SELECT id, tools FROM chat_messages WHERE user_id = ?1 AND tools LIKE ?2`,
      this.userId, `%${actionId}%`,
    )
    for (const r of list) {
      for (const tool of decodeTools(r.tools)) {
        if (tool.approval?.id === actionId) return { messageId: r.id, toolId: tool.id }
      }
    }
    return null
  }
}
