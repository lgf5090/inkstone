/** Backup attachment, message, and contact mapping helpers. */
import { type EmailBackupAttachment, type EmailBackupContact, type EmailBackupGroup, type EmailBackupGroupMember, type EmailBackupMessage, type EmailBackupRawMime } from '@shared/email/backup'
import type { Env } from '../env'
import { sha256Hex } from '../lib/encoding'
import { ApiError } from '../lib/errors'
import { getEmailAccount, listEmailAccounts, type EmailAccountRow } from './account-store'
import type { EmailAttachmentRow, EmailContactRow, EmailGroupMemberRow, EmailGroupRow, EmailMessageRow, EmailRestoreSummary } from './email-backup-types'
export async function selectedAccounts(
  db: D1Database,
  userId: string,
  accountId?: string,
): Promise<EmailAccountRow[]> {
  if (!accountId) return listEmailAccounts(db, userId)
  const account = await getEmailAccount(db, userId, accountId)
  if (!account) throw new ApiError(404, 'email_account_not_found', 'Mailbox not found')
  return [account]
}

export async function loadAccountAttachments(
  db: D1Database,
  userId: string,
  accountId: string,
): Promise<Map<string, EmailAttachmentRow[]>> {
  const { results } = await db.prepare(
    `SELECT id, email_id, account_id, filename, mime, size, width, height, content_id,
            disposition, object_key, storage, folder_id, is_starred, is_pinned, tags, locked, created_at
       FROM email_attachments
      WHERE user_id = ?1 AND account_id = ?2 AND email_id IS NOT NULL
      ORDER BY created_at ASC, id ASC`,
  ).bind(userId, accountId).all<EmailAttachmentRow>()
  const byMessage = new Map<string, EmailAttachmentRow[]>()
  for (const row of results) {
    if (!row.email_id) continue
    const list = byMessage.get(row.email_id) ?? []
    list.push(row)
    byMessage.set(row.email_id, list)
  }
  return byMessage
}

export async function attachmentSha256(env: Env, attachment: EmailAttachmentRow): Promise<string> {
  const object = await env.FILES!.get(attachment.object_key)
  if (!object) throw new Error(`Email attachment data is missing: ${attachment.filename}`)
  const bytes = new Uint8Array(await object.arrayBuffer())
  if (bytes.byteLength !== attachment.size) {
    throw new Error(`Email attachment size changed while the backup was running: ${attachment.filename}`)
  }
  return sha256Hex(bytes)
}

export async function openEmailAttachment(
  env: Env,
  attachment: EmailAttachmentRow,
): Promise<ReadableStream<Uint8Array>> {
  if (!env.FILES) throw new Error('R2 attachment storage is not configured')
  const object = await env.FILES.get(attachment.object_key)
  if (!object) throw new Error(`Email attachment data is missing: ${attachment.filename}`)
  if (object.size !== attachment.size) {
    await object.body.cancel().catch((error) => {
      console.warn('[inkstone] email attachment stream could not be cancelled:', (error as Error).message)
    })
    throw new Error(`Email attachment size changed while the backup was running: ${attachment.filename}`)
  }
  return object.body
}

export function attachmentTags(raw: string, attachmentId: string): string[] {
  try {
    const value: unknown = JSON.parse(raw)
    if (!Array.isArray(value) || value.some((tag) => typeof tag !== 'string')) {
      throw new Error('attachment tags are not a string array')
    }
    return value
  } catch (error) {
    throw new Error(`Email attachment tags could not be read (${attachmentId}): ${(error as Error).message}`)
  }
}

export function toBackupMessage(
  row: EmailMessageRow,
  attachments: EmailBackupAttachment[],
  rawMime?: EmailBackupRawMime,
): EmailBackupMessage {
  return {
    id: row.id,
    folderId: row.folder_id,
    subject: row.subject,
    sender: row.sender,
    recipient: row.recipient,
    cc: row.cc,
    bcc: row.bcc,
    date: row.date,
    receivedAt: row.received_at,
    read: row.read === 1,
    starred: row.starred === 1,
    important: row.important === 1,
    muted: row.muted === 1,
    focused: row.focused === 1,
    followUpAt: row.follow_up_at,
    snoozedUntil: row.snoozed_until,
    body: row.body,
    bodySource: row.body_source,
    inReplyTo: row.in_reply_to,
    emailReferences: row.email_references,
    threadId: row.thread_id,
    messageId: row.message_id,
    rawHeaders: row.raw_headers,
    deliveryStatus: row.delivery_status,
    deliveryError: row.delivery_error,
    providerMessageId: row.provider_message_id,
    attachmentsSkipped: row.attachments_skipped === 1,
    hasAttachment: row.has_attachment === 1,
    size: row.size,
    deletedAt: row.deleted_at,
    deletedFolderId: row.deleted_folder_id,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    attachments,
    ...(rawMime ? { rawMime } : {}),
  }
}

export async function loadAddressBook(db: D1Database, userId: string): Promise<{
  contacts: EmailBackupContact[]
  groups: EmailBackupGroup[]
  groupMembers: EmailBackupGroupMember[]
}> {
  const { results: contactRows } = await db.prepare(
    `SELECT id, email, name, company, notes, starred, pinned, avatar, usage_count, last_used_at, created_at, updated_at
       FROM email_contacts WHERE user_id = ?1 ORDER BY created_at ASC, id ASC`,
  ).bind(userId).all<EmailContactRow>()
  const { results: groupRows } = await db.prepare(
    `SELECT id, name, description, starred, pinned, avatar, created_at, updated_at
       FROM email_groups WHERE user_id = ?1 ORDER BY created_at ASC, id ASC`,
  ).bind(userId).all<EmailGroupRow>()
  const { results: memberRows } = await db.prepare(
    `SELECT group_id, contact_id, created_at FROM email_group_members
      WHERE user_id = ?1 ORDER BY created_at ASC, group_id ASC, contact_id ASC`,
  ).bind(userId).all<EmailGroupMemberRow>()
  return {
    contacts: contactRows.map((row) => ({
      id: row.id,
      email: row.email,
      name: row.name,
      company: row.company,
      notes: row.notes,
      starred: row.starred === 1,
      pinned: row.pinned === 1,
      avatar: row.avatar,
      usageCount: Number(row.usage_count),
      lastUsedAt: row.last_used_at,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    })),
    groups: groupRows.map((row) => ({
      id: row.id,
      name: row.name,
      description: row.description,
      starred: row.starred === 1,
      pinned: row.pinned === 1,
      avatar: row.avatar,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    })),
    groupMembers: memberRows.map((row) => ({
      groupId: row.group_id,
      contactId: row.contact_id,
      createdAt: row.created_at,
    })),
  }
}

export function emptySummary(): EmailRestoreSummary {
  return {
    accounts: 0,
    createdAccounts: 0,
    skippedAccounts: 0,
    folders: 0,
    createdFolders: 0,
    skippedFolders: 0,
    messages: 0,
    createdMessages: 0,
    skippedMessages: 0,
    attachments: 0,
    createdAttachments: 0,
    skippedAttachments: 0,
    restoredAttachmentBytes: 0,
    missingAttachments: 0,
    rawMime: 0,
    createdRawMime: 0,
    skippedRawMime: 0,
    restoredRawMimeBytes: 0,
    missingRawMime: 0,
    warnings: [],
  }
}
