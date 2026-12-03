import { normalizeEmailInbox } from '@shared/email/model'
import type { Env } from '../env'
import { readAccountSettings } from './account-store'
import { deleteEmailAttachmentsForMessagesWithCount } from './attachments'
import { emailMailbox } from './mailbox-stub'
import { deleteEmailRawMimesForMessages } from './raw-mime'

export const EMAIL_TRASH_ACCOUNT_PAGE_SIZE = 50

const DAY_MS = 24 * 60 * 60 * 1000

interface OwnerAccountRow {
  id: string
  user_id: string
  settings: string
}

export interface EmailTrashCleanupResult {
  accounts: number
  messages: number
  attachments: number
}

export async function runEmailTrashCleanup(
  env: Env,
  now = Date.now(),
): Promise<EmailTrashCleanupResult> {
  const result: EmailTrashCleanupResult = { accounts: 0, messages: 0, attachments: 0 }
  if (!env.EMAIL_MAILBOX) {
    console.warn('[inkstone] email trash cleanup skipped: EMAIL_MAILBOX is not configured')
    return result
  }

  let cursor = ''
  for (;;) {
    const { results } = await env.DB.prepare(
      `SELECT a.id, a.user_id, a.settings FROM email_accounts a
         JOIN users u ON u.id = a.user_id
        WHERE u.role = 'owner' AND a.id > ?1
        ORDER BY a.id ASC LIMIT ?2`,
    ).bind(cursor, EMAIL_TRASH_ACCOUNT_PAGE_SIZE).all<OwnerAccountRow>()
    if (!results.length) break

    for (const account of results) {
      try {
        const retentionDays = normalizeEmailInbox(readAccountSettings(account.settings)).trashRetentionDays
        const accountCutoff = now - retentionDays * DAY_MS
        const messageIds = await emailMailbox(env, account.id).purgeExpiredTrash(accountCutoff)
        if (!messageIds.length) continue
        result.messages += messageIds.length
        await removeAttachments(env, account.user_id, messageIds, result)
        const raw = await deleteEmailRawMimesForMessages(env, account.user_id, account.id, messageIds)
        if (raw.cleanupPending) console.warn('[inkstone] Email raw MIME cleanup is pending for expired trash')
      } catch (error) {
        console.warn('[inkstone] email trash cleanup failed for one mailbox', error)
      }
    }

    result.accounts += results.length
    cursor = results[results.length - 1]!.id
    if (results.length < EMAIL_TRASH_ACCOUNT_PAGE_SIZE) break
  }
  return result
}

async function removeAttachments(
  env: Env,
  userId: string,
  messageIds: readonly string[],
  result: EmailTrashCleanupResult,
): Promise<void> {
  const deleted = await deleteEmailAttachmentsForMessagesWithCount(env, userId, messageIds)
  result.attachments += deleted.attachments
  if (deleted.cleanupPending) {
    console.warn('[inkstone] Email attachment cleanup is pending for expired trash')
  }
}
