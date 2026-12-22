/** Backup restore for folders, tags, contacts, and attachments. */
import { backupEmailAttachmentPath, backupEmailRawMimePath, type EmailBackupAccount, type EmailBackupAttachment, type EmailBackupBundle, type EmailBackupFolder } from '@shared/email/backup'
import { emailAttachmentObjectKey } from '../attachments/keys'
import type { Env } from '../env'
import { ApiError } from '../lib/errors'
import { newId } from '../lib/id'
import { hasReasonableImageDimensions, readImageSize, safeAttachmentMime } from '../lib/image'
import { sanitizeAttachmentFilename } from '../attachments/storage'
import { emailMailbox } from './mailbox-stub'
import type { EmailRestoreSummary } from './email-backup-types'
export async function restoreFolders(
  mailbox: ReturnType<typeof emailMailbox>,
  account: EmailBackupAccount,
  summary: EmailRestoreSummary,
): Promise<Map<string, string>> {
  const existing = await mailbox.getFolders()
  const byId = new Map(existing.map((folder) => [folder.id, folder.id]))
  const byName = new Map(existing.map((folder) => [
    `${folder.parent_id ?? ''}\u0000${folder.name.toLowerCase()}`,
    folder.id,
  ]))
  const mapping = new Map<string, string>()
  const depth = (folder: EmailBackupFolder): number => {
    let value = 0
    let current: EmailBackupFolder | undefined = folder
    while (current) {
      value++
      current = current.parentId ? account.folders.find((entry) => entry.id === current!.parentId) : undefined
    }
    return value
  }
  const folders = [...account.folders].sort((a, b) => depth(a) - depth(b) || a.sortOrder - b.sortOrder)
  for (const folder of folders) {
    summary.folders++
    const exact = byId.get(folder.id)
    if (exact) {
      mapping.set(folder.id, exact)
      summary.skippedFolders++
      continue
    }
    const parentId = folder.parentId ? mapping.get(folder.parentId) : null
    if (folder.parentId && !parentId) throw ApiError.badRequest('The email backup has an unresolved parent folder')
    const key = `${parentId ?? ''}\u0000${folder.name.toLowerCase()}`
    const named = byName.get(key)
    if (named) {
      mapping.set(folder.id, named)
      byId.set(folder.id, named)
      summary.skippedFolders++
      continue
    }
    const created = await mailbox.importFolder({
      id: folder.id,
      name: folder.name,
      isDeletable: folder.isDeletable,
      createdAt: folder.createdAt,
      parentId: parentId ?? null,
      color: folder.color,
      sortOrder: folder.sortOrder,
    })
    if (created) {
      mapping.set(folder.id, folder.id)
      byId.set(folder.id, folder.id)
      byName.set(key, folder.id)
      summary.createdFolders++
    } else {
      const refreshed = await mailbox.getFolders()
      const match = refreshed.find((row) => row.id === folder.id) ??
        refreshed.find((row) => (row.parent_id ?? null) === parentId && row.name.toLowerCase() === folder.name.toLowerCase())
      if (!match) throw ApiError.badRequest(`The email folder could not be restored: ${folder.name}`)
      mapping.set(folder.id, match.id)
      byId.set(folder.id, match.id)
      byName.set(`${match.parent_id ?? ''}\u0000${match.name.toLowerCase()}`, match.id)
      summary.skippedFolders++
    }
  }
  return mapping
}

export async function restoreTags(
  mailbox: ReturnType<typeof emailMailbox>,
  account: EmailBackupAccount,
): Promise<Map<string, string>> {
  const existing = await mailbox.listTags()
  const byId = new Map(existing.map((tag) => [tag.id, tag.id]))
  const byName = new Map(existing.map((tag) => [tag.name.toLowerCase(), tag.id]))
  const mapping = new Map<string, string>()
  for (const tag of account.tags) {
    const id = byId.get(tag.id) ?? byName.get(tag.name.toLowerCase())
    if (id) {
      mapping.set(tag.id, id)
      continue
    }
    if (await mailbox.importTag(tag)) {
      mapping.set(tag.id, tag.id)
      byId.set(tag.id, tag.id)
      byName.set(tag.name.toLowerCase(), tag.id)
      continue
    }
    const refreshed = await mailbox.listTags()
    const match = refreshed.find((entry) => entry.id === tag.id) ??
      refreshed.find((entry) => entry.name.toLowerCase() === tag.name.toLowerCase())
    if (!match) throw ApiError.badRequest(`The email tag could not be restored: ${tag.name}`)
    mapping.set(tag.id, match.id)
  }
  return mapping
}

export async function restoreAddressBook(db: D1Database, userId: string, bundle: EmailBackupBundle): Promise<void> {
  const { results: contactRows } = await db.prepare(
    `SELECT id, user_id, email_normalized FROM email_contacts`,
  ).all<{ id: string; user_id: string; email_normalized: string }>()
  const { results: groupRows } = await db.prepare(
    `SELECT id, user_id, name FROM email_groups`,
  ).all<{ id: string; user_id: string; name: string }>()
  const contactIds = new Set(contactRows.map((row) => row.id))
  const groupIds = new Set(groupRows.map((row) => row.id))
  const ownedContacts = new Map(contactRows.filter((row) => row.user_id === userId).map((row) => [row.email_normalized, row.id]))
  const ownedContactIds = new Map(contactRows.filter((row) => row.user_id === userId).map((row) => [row.id, row.id]))
  const ownedGroups = new Map(groupRows.filter((row) => row.user_id === userId).map((row) => [row.name.toLowerCase(), row.id]))
  const ownedGroupIds = new Map(groupRows.filter((row) => row.user_id === userId).map((row) => [row.id, row.id]))
  const contactMap = new Map<string, string>()
  const groupMap = new Map<string, string>()

  for (const contact of bundle.contacts) {
    const email = contact.email.toLowerCase()
    const existingId = ownedContactIds.get(contact.id) ?? ownedContacts.get(email)
    if (existingId) {
      contactMap.set(contact.id, existingId)
      continue
    }
    let id = contact.id
    while (contactIds.has(id)) id = newId()
    const result = await db.prepare(
      `INSERT OR IGNORE INTO email_contacts (
         id, user_id, email, email_normalized, name, company, notes, starred, pinned, avatar,
         usage_count, last_used_at, created_at, updated_at
       ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14)`,
    ).bind(
      id,
      userId,
      contact.email,
      email,
      contact.name,
      contact.company,
      contact.notes,
      contact.starred ? 1 : 0,
      contact.pinned ? 1 : 0,
      contact.avatar,
      contact.usageCount,
      contact.lastUsedAt,
      contact.createdAt,
      contact.updatedAt,
    ).run()
    if (!result.meta.changes) {
      const existing = await db.prepare(
        `SELECT id FROM email_contacts WHERE user_id = ?1 AND email_normalized = ?2`,
      ).bind(userId, email).first<{ id: string }>()
      if (!existing) throw new Error(`The email contact could not be restored: ${contact.email}`)
      contactMap.set(contact.id, existing.id)
      continue
    }
    contactIds.add(id)
    contactMap.set(contact.id, id)
  }

  for (const group of bundle.groups) {
    const name = group.name.toLowerCase()
    const existingId = ownedGroupIds.get(group.id) ?? ownedGroups.get(name)
    if (existingId) {
      groupMap.set(group.id, existingId)
      continue
    }
    let id = group.id
    while (groupIds.has(id)) id = newId()
    const result = await db.prepare(
      `INSERT OR IGNORE INTO email_groups (
         id, user_id, name, description, starred, pinned, avatar, created_at, updated_at
       ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)`,
    ).bind(
      id,
      userId,
      group.name,
      group.description,
      group.starred ? 1 : 0,
      group.pinned ? 1 : 0,
      group.avatar,
      group.createdAt,
      group.updatedAt,
    ).run()
    if (!result.meta.changes) {
      const existing = await db.prepare(
        `SELECT id FROM email_groups WHERE user_id = ?1 AND name = ?2 COLLATE NOCASE`,
      ).bind(userId, group.name).first<{ id: string }>()
      if (!existing) throw new Error(`The email group could not be restored: ${group.name}`)
      groupMap.set(group.id, existing.id)
      continue
    }
    groupIds.add(id)
    groupMap.set(group.id, id)
  }

  for (const member of bundle.groupMembers) {
    const groupId = groupMap.get(member.groupId)
    const contactId = contactMap.get(member.contactId)
    if (!groupId || !contactId) throw ApiError.badRequest('The email backup has an unresolved group member')
    await db.prepare(
      `INSERT OR IGNORE INTO email_group_members (user_id, group_id, contact_id, created_at)
       VALUES (?1, ?2, ?3, ?4)`,
    ).bind(userId, groupId, contactId, member.createdAt).run()
  }
}

export function declaredAttachmentPaths(bundle: EmailBackupBundle): Map<string, true> {
  const paths = new Map<string, true>()
  for (const account of bundle.accounts) {
    for (const message of account.messages) {
      if (message.rawMime) {
        const path = backupEmailRawMimePath(bundle.snapshot, account.id, message.id)
        if (paths.has(path.toLowerCase())) {
          throw ApiError.badRequest(`The email backup contains a duplicate raw MIME path: ${path}`)
        }
        paths.set(path.toLowerCase(), true)
      }
      for (const attachment of message.attachments) {
        const path = backupEmailAttachmentPath(
          bundle.snapshot,
          account.id,
          message.id,
          attachment.id,
          attachment.filename,
        )
        if (paths.has(path.toLowerCase())) {
          throw ApiError.badRequest(`The email backup contains a duplicate attachment path: ${path}`)
        }
        paths.set(path.toLowerCase(), true)
      }
    }
  }
  return paths
}

export async function loadExistingAttachmentIds(db: D1Database): Promise<Set<string>> {
  const { results } = await db.prepare(`SELECT id FROM email_attachments`).all<{ id: string }>()
  return new Set(results.map((row) => row.id))
}

export async function loadOwnedAttachmentIds(db: D1Database, userId: string): Promise<Set<string>> {
  const { results } = await db.prepare(`SELECT id FROM email_attachments WHERE user_id = ?1`)
    .bind(userId).all<{ id: string }>()
  return new Set(results.map((row) => row.id))
}

export async function allocateAttachmentId(
  env: Env,
  userId: string,
  attachment: EmailBackupAttachment,
  bytes: Uint8Array | undefined,
  existingIds: Set<string>,
): Promise<string> {
  const filename = sanitizeAttachmentFilename(attachment.filename)
  let mime = attachment.mime
  if (bytes) {
    mime = safeAttachmentMime(bytes, mime)
    if (!hasReasonableImageDimensions(readImageSize(bytes, mime))) mime = 'application/octet-stream'
  }
  let id = attachment.id
  for (;;) {
    const key = emailAttachmentObjectKey({ user_id: userId, id, mime, filename })
    if (!existingIds.has(id) && (!env.FILES || !await env.FILES.head(key))) return id
    id = newId()
  }
}

export async function insertAttachment(
  env: Env,
  userId: string,
  accountId: string,
  messageId: string,
  attachment: EmailBackupAttachment,
  objectKey: string,
): Promise<void> {
  await env.DB.prepare(
    `INSERT INTO email_attachments (
       id, user_id, account_id, email_id, filename, mime, size, width, height,
       content_id, disposition, object_key, storage, folder_id, is_starred,
       is_pinned, tags, locked, created_at
     ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, 'r2', ?13, ?14, ?15, ?16, ?17, ?18)`,
  ).bind(
    attachment.id,
    userId,
    accountId,
    messageId,
    attachment.filename,
    attachment.mime,
    attachment.size,
    attachment.width,
    attachment.height,
    attachment.contentId,
    attachment.disposition,
    objectKey,
    attachment.folderId,
    attachment.starred ? 1 : 0,
    attachment.pinned ? 1 : 0,
    JSON.stringify(attachment.tags),
    attachment.locked ? 1 : 0,
    attachment.createdAt,
  ).run()
}

export function addWarning(summary: EmailRestoreSummary, message: string): void {
  if (summary.warnings.length < 100) summary.warnings.push(message)
}

export function streamBytes(bytes: Uint8Array): ReadableStream<Uint8Array> {
  return new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(bytes)
      controller.close()
    },
  })
}
