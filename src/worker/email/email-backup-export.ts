/** Email backup file reading and archive export. */
import { LIMITS } from '@shared/constants'
import { backupEmailAttachmentPath, backupEmailPath, backupEmailRawMimePath, EMAIL_BACKUP_FORMAT, EMAIL_BACKUP_VERSION, type EmailBackupAccount, type EmailBackupAttachment, type EmailBackupBlockedSender, type EmailBackupBundle, type EmailBackupFilter, type EmailBackupFolder, type EmailBackupMessage, type EmailBackupMessageTag, type EmailBackupRawMime, type EmailBackupSavedSearch, type EmailBackupTag, type EmailBackupTemplate } from '@shared/email/backup'
import { EMAIL_EXPORT_MAX_BYTES, EMAIL_EXPORT_MAX_MESSAGES } from '@shared/email/model'
import { emailLocalYear } from '@shared/email/search'
import type { Env } from '../env'
import { sha256Hex } from '../lib/encoding'
import { ApiError } from '../lib/errors'
import { readAccountSettings } from './account-store'
import { emailMailbox } from './mailbox-stub'
import { listEmailRawMimesForAccount, openEmailRawMime, readEmailRawMime } from './raw-mime'
import { settingsFrom } from './settings'
import { attachmentSha256, attachmentTags, loadAccountAttachments, loadAddressBook, openEmailAttachment, selectedAccounts, toBackupMessage } from './email-backup-mappers'
import { streamBytes } from './email-backup-restore'
import { encoder } from './email-backup-types'
import type { EmailBackupFile, ReadBackupEmailOptions, ReadBackupEmailResult } from './email-backup-types'
export async function readBackupEmail(
  env: Env,
  userId: string,
  options: ReadBackupEmailOptions,
): Promise<ReadBackupEmailResult> {
  const accounts = await selectedAccounts(env.DB, userId, options.accountId)
  if (!accounts.length) {
    return {
      file: null,
      attachments: [],
      includesAttachments: options.includeAttachments,
      accountCount: 0,
      messageCount: 0,
      attachmentCount: 0,
      rawMimeCount: 0,
      rawMimeBytes: 0,
    }
  }
  if (options.includeAttachments && !env.FILES) {
    throw new ApiError(503, 'storage_unavailable', 'Email attachments require R2 storage')
  }

  const { contacts, groups, groupMembers } = await loadAddressBook(env.DB, userId)
  const attachmentFiles: EmailBackupFile[] = []
  const backupAccounts: EmailBackupAccount[] = []
  let messageCount = 0
  let attachmentCount = 0
  let attachmentBytes = 0
  let rawMimeCount = 0
  let rawMimeBytes = 0

  for (const account of accounts) {
    const mailbox = emailMailbox(env, account.id)
    const folderRows = await mailbox.getFolders()
    const attachmentsByMessage = await loadAccountAttachments(env.DB, userId, account.id)
    const rawByMessage = new Map((await listEmailRawMimesForAccount(env.DB, userId, account.id))
      .map((row) => [row.message_id, row]))
    const folders: EmailBackupFolder[] = folderRows.map((folder) => ({
      id: folder.id,
      name: folder.name,
      isDeletable: folder.is_deletable === 1,
      createdAt: folder.created_at,
      parentId: folder.parent_id ?? null,
      color: folder.color ?? null,
      sortOrder: Number(folder.sort_order ?? 0),
    }))
    const tags: EmailBackupTag[] = (await mailbox.listTags()).map((tag) => ({
      id: tag.id,
      name: tag.name,
      color: tag.color ?? null,
      createdAt: tag.created_at,
    }))
    const messageTags: EmailBackupMessageTag[] = await mailbox.listMessageTags()
    const filters: EmailBackupFilter[] = await mailbox.listFilters()
    const blockedSenders: EmailBackupBlockedSender[] = (await mailbox.listBlockedSenders()).map((entry) => ({
      address: entry.email_normalized,
      createdAt: entry.created_at,
    }))
    const templates: EmailBackupTemplate[] = (await mailbox.listTemplates()).map((template) => ({
      id: template.id,
      name: template.name,
      subject: template.subject,
      body: template.body,
      createdAt: template.created_at,
      updatedAt: template.updated_at,
    }))
    const savedSearches: EmailBackupSavedSearch[] = (await mailbox.listSavedSearches()).map((search) => ({
      id: search.id,
      name: search.name,
      query: search.query,
      createdAt: search.created_at,
    }))

    const messages: EmailBackupMessage[] = []
    let afterId = ''
    let exportBytes = 0
    for (;;) {
      const messageRows = await mailbox.listAllEmailsPage(afterId, 100)
      if (!messageRows.length) break
      for (const row of messageRows) {
        if (options.folderId && row.folder_id !== options.folderId) continue
        if (options.year !== undefined && emailLocalYear(row.date, options.timeZone) !== options.year) continue
        const rows = attachmentsByMessage.get(row.id) ?? []
        const attachments: EmailBackupAttachment[] = []
        for (const attachment of rows) {
          attachmentCount++
          const path = backupEmailAttachmentPath(
            options.snapshot,
            account.id,
            row.id,
            attachment.id,
            attachment.filename,
          )
          const meta: EmailBackupAttachment = {
            id: attachment.id,
            filename: attachment.filename,
            mime: attachment.mime,
            size: attachment.size,
            width: attachment.width,
            height: attachment.height,
            contentId: attachment.content_id,
            disposition: attachment.disposition,
            objectKey: attachment.object_key,
            storage: attachment.storage,
            locked: attachment.locked === 1,
            createdAt: attachment.created_at,
            folderId: attachment.folder_id,
            starred: attachment.is_starred === 1,
            pinned: attachment.is_pinned === 1,
            tags: attachmentTags(attachment.tags, attachment.id),
          }
          if (options.includeAttachments) {
            attachmentBytes += attachment.size
            if (attachmentBytes > LIMITS.attachmentQuotaBytes) {
              throw new ApiError(
                413,
                'email_export_too_large',
                `Email attachments exceed the ${LIMITS.attachmentQuotaBytes}-byte account budget`,
              )
            }
            const object = await env.FILES!.head(attachment.object_key)
            if (!object) {
              meta.missing = true
            } else {
              if (object.size !== attachment.size) {
                throw new Error(`Email attachment size changed while the backup was running: ${attachment.filename}`)
              }
              const sha256 = await attachmentSha256(env, attachment)
              meta.sha256 = sha256
              attachmentFiles.push({
                path,
                byteLength: attachment.size,
                sha256,
                contentType: attachment.mime,
                kind: 'email-attachment',
                open: () => openEmailAttachment(env, attachment),
              })
            }
          }
          attachments.push(meta)
        }
        const rawRow = rawByMessage.get(row.id)
        let rawMime: EmailBackupRawMime | undefined
        if (rawRow) {
          rawMimeCount++
          rawMime = { size: rawRow.size, sha256: rawRow.sha256 }
          if (options.includeAttachments) {
            const object = await env.FILES!.head(rawRow.object_key)
            if (!object) {
              rawMime.missing = true
            } else {
              if (object.size !== rawRow.size) throw new Error(`Email raw MIME size changed while the backup was running: ${row.id}`)
              const bytes = await readEmailRawMime(env, rawRow)
              if (!bytes) throw new Error(`Email raw MIME data is missing: ${row.id}`)
              rawMimeBytes += rawRow.size
              attachmentBytes += rawRow.size
              if (attachmentBytes > LIMITS.attachmentQuotaBytes) {
                throw new ApiError(
                  413,
                  'email_export_too_large',
                  `Email files exceed the ${LIMITS.attachmentQuotaBytes}-byte account budget`,
                )
              }
              const path = backupEmailRawMimePath(options.snapshot, account.id, row.id)
              attachmentFiles.push({
                path,
                byteLength: rawRow.size,
                sha256: rawRow.sha256,
                contentType: 'message/rfc822',
                kind: 'email-raw-mime',
                open: () => openEmailRawMime(env, rawRow),
              })
            }
          }
        }
        const message = toBackupMessage(row, attachments, rawMime)
        exportBytes += encoder.encode(JSON.stringify(message)).byteLength
        if (messageCount + messages.length >= EMAIL_EXPORT_MAX_MESSAGES || exportBytes > EMAIL_EXPORT_MAX_BYTES) {
          throw ApiError.tooLarge('The email export exceeds the safe mailbox export budget')
        }
        messages.push(message)
      }
      afterId = messageRows[messageRows.length - 1]!.id
    }

    backupAccounts.push({
      id: account.id,
      address: account.address,
      displayName: account.display_name,
      settings: settingsFrom(readAccountSettings(account.settings)),
      createdAt: account.created_at,
      updatedAt: account.updated_at,
      folders,
      messages,
      tags,
      messageTags,
      filters,
      blockedSenders,
      templates,
      savedSearches,
    })
    messageCount += messages.length
  }

  const bundle: EmailBackupBundle = {
    format: EMAIL_BACKUP_FORMAT,
    version: EMAIL_BACKUP_VERSION,
    exportedAt: new Date().toISOString(),
    snapshot: options.snapshot,
    includesAttachments: options.includeAttachments,
    accounts: backupAccounts,
    contacts,
    groups,
    groupMembers,
    missingFields: [],
  }
  const bytes = encoder.encode(JSON.stringify(bundle))
  if (bytes.byteLength > EMAIL_EXPORT_MAX_BYTES) {
    throw ApiError.tooLarge('The email export exceeds the safe mailbox export budget')
  }
  const file: EmailBackupFile = {
    path: backupEmailPath(options.snapshot),
    byteLength: bytes.byteLength,
    sha256: await sha256Hex(bytes),
    contentType: 'application/json; charset=utf-8',
    kind: 'email',
    open: async () => streamBytes(bytes),
  }
  return {
    file,
    attachments: attachmentFiles,
    includesAttachments: options.includeAttachments,
    accountCount: accounts.length,
    messageCount,
    attachmentCount,
    rawMimeCount,
    rawMimeBytes,
  }
}
