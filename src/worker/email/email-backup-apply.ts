/** Email backup import and main flow application. */
import { LIMITS } from '@shared/constants'
import { backupEmailAttachmentPath, backupEmailRawMimePath, parseEmailBackupBundle } from '@shared/email/backup'
import { emailAttachmentObjectKey } from '../attachments/keys'
import type { Env } from '../env'
import { sha256Hex } from '../lib/encoding'
import { ApiError } from '../lib/errors'
import { persistEmailAttachment } from '../attachments/storage'
import { findEmailAccountByAddress, getEmailAccount } from './account-store'
import { validateMailboxAddress } from './address-validation'
import { effectiveEmailDomains } from './deployment'
import { emailMailbox } from './mailbox-stub'
import { getEmailRawMimeOwner, saveEmailRawMime, sumEmailRawMimeBytes } from './raw-mime'
import { settingsFrom } from './settings'
import { assertEmailOwner } from './tools'
import { emptySummary } from './email-backup-mappers'
import { addWarning, allocateAttachmentId, declaredAttachmentPaths, insertAttachment, loadExistingAttachmentIds, loadOwnedAttachmentIds, restoreAddressBook, restoreFolders, restoreTags } from './email-backup-restore'
import type { EmailBackupArchive, EmailRestoreSummary, PreparedAccount } from './email-backup-types'
export async function applyBackupEmail(
  env: Env,
  userId: string,
  archive: EmailBackupArchive,
): Promise<EmailRestoreSummary> {
  await assertEmailOwner(env, userId)
  const bundle = parseEmailBackupBundle(archive.bundle)
  if (!bundle) throw ApiError.badRequest('The email backup is not valid')
  const summary = emptySummary()
  summary.accounts = bundle.accounts.length
  if (bundle.version === 1) {
    addWarning(summary, `This v1 email backup does not contain: ${bundle.missingFields.join(', ')}`)
  }

  const declared = bundle.includesAttachments ? declaredAttachmentPaths(bundle) : new Map<string, true>()
  for (const path of archive.attachments.keys()) {
    if (!declared.has(path.toLowerCase())) {
      throw ApiError.badRequest(`The email attachment is not listed in the backup: ${path}`)
    }
  }
  for (const account of bundle.accounts) {
    for (const message of account.messages) {
      if (message.rawMime) {
        const path = backupEmailRawMimePath(bundle.snapshot, account.id, message.id).toLowerCase()
        const bytes = archive.attachments.get(path)
        if (!bytes) continue
        if (message.rawMime.missing === true) throw ApiError.badRequest('Missing raw MIME cannot include file bytes')
        if (bytes.byteLength !== message.rawMime.size) {
          throw ApiError.badRequest(`The email raw MIME size does not match: ${message.id}`)
        }
        if (await sha256Hex(bytes) !== message.rawMime.sha256) {
          throw ApiError.badRequest(`The email raw MIME checksum does not match: ${message.id}`)
        }
      }
      for (const attachment of message.attachments) {
        const path = backupEmailAttachmentPath(
          bundle.snapshot,
          account.id,
          message.id,
          attachment.id,
          attachment.filename,
        ).toLowerCase()
        const bytes = archive.attachments.get(path)
        if (!bytes) continue
        if (attachment.missing === true) throw ApiError.badRequest('A missing attachment cannot include file bytes')
        if (bytes.byteLength !== attachment.size) {
          throw ApiError.badRequest(`The email attachment size does not match: ${attachment.filename}`)
        }
        if (attachment.sha256 && await sha256Hex(bytes) !== attachment.sha256) {
          throw ApiError.badRequest(`The email attachment checksum does not match: ${attachment.filename}`)
        }
      }
    }
  }

  const domains = await effectiveEmailDomains(env, env.DB)
  const prepared: PreparedAccount[] = []
  for (const account of bundle.accounts) {
    const owner = await env.DB.prepare(`SELECT user_id FROM email_accounts WHERE id = ?1`)
      .bind(account.id).first<{ user_id: string }>()
    if (owner && owner.user_id !== userId) {
      throw ApiError.badRequest('The email backup contains an account owned by another user')
    }
    const address = validateMailboxAddress(account.address, domains, env)
    const settings = settingsFrom(account.settings)
    const existing = await getEmailAccount(env.DB, userId, account.id)
    const addressOwner = await findEmailAccountByAddress(env.DB, address)
    if (addressOwner && addressOwner.id !== account.id) {
      summary.skippedAccounts++
      addWarning(summary, `The mailbox ${account.address} is already in use`)
      continue
    }
    prepared.push({ backup: account, address, settings, existing })
  }

  const rawToRestore = new Set<string>()
  for (const { backup } of prepared) {
    for (const message of backup.messages) {
      if (!message.rawMime) continue
      const owner = await getEmailRawMimeOwner(env.DB, message.id)
      if (owner && (owner.user_id !== userId || owner.account_id !== backup.id)) {
        throw ApiError.badRequest('The email backup contains raw MIME owned by another account')
      }
      if (!owner) rawToRestore.add(`${backup.id}\u0000${message.id}`)
    }
  }

  const existingAttachmentIds = await loadExistingAttachmentIds(env.DB)
  const ownedAttachmentIds = await loadOwnedAttachmentIds(env.DB, userId)
  const usage = await env.DB.prepare(
    `SELECT COALESCE(SUM(size), 0) AS bytes FROM email_attachments WHERE user_id = ?1`,
  ).bind(userId).first<{ bytes: number }>()
  let plannedBytes = Number(usage?.bytes ?? 0) + await sumEmailRawMimeBytes(env.DB, userId)
  for (const { backup } of prepared) {
    for (const message of backup.messages) {
      if (bundle.includesAttachments && message.rawMime && !message.rawMime.missing &&
        rawToRestore.has(`${backup.id}\u0000${message.id}`) &&
        archive.attachments.has(backupEmailRawMimePath(bundle.snapshot, backup.id, message.id).toLowerCase())) {
        plannedBytes += message.rawMime.size
      }
      for (const attachment of message.attachments) {
        if (!ownedAttachmentIds.has(attachment.id)) plannedBytes += attachment.size
      }
    }
  }
  if (plannedBytes > LIMITS.attachmentQuotaBytes) {
    throw ApiError.tooLarge('The account email storage quota has been reached')
  }

  await restoreAddressBook(env.DB, userId, bundle)
  for (const { backup: account, address, settings, existing } of prepared) {
    if (existing) {
      summary.skippedAccounts++
    } else {
      await env.DB.prepare(
        `INSERT INTO email_accounts (
           id, user_id, address, address_normalized, display_name, settings, created_at, updated_at
         ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)`,
      ).bind(
        account.id,
        userId,
        address,
        address,
        account.displayName,
        JSON.stringify(settings),
        account.createdAt,
        account.updatedAt,
      ).run()
      summary.createdAccounts++
    }

    const mailbox = emailMailbox(env, account.id)
    const folderMap = await restoreFolders(mailbox, account, summary)
    const tagMap = await restoreTags(mailbox, account)
    for (const filter of account.filters) {
      const actions = filter.actions.map((action) => action.type === 'moveTo'
        ? { ...action, folder: folderMap.get(action.folder) ?? action.folder }
        : action)
      await mailbox.importFilter({ ...filter, actions })
    }
    for (const blocked of account.blockedSenders) await mailbox.importBlockedSender(blocked)
    for (const template of account.templates) await mailbox.importTemplate(template)
    for (const search of account.savedSearches) await mailbox.importSavedSearch(search)

    for (const message of account.messages) {
      summary.messages++
      const folderId = folderMap.get(message.folderId)
      if (!folderId) throw ApiError.badRequest(`The email folder could not be restored: ${message.folderId}`)
      const inserted = await mailbox.importEmail({
        id: message.id,
        folderId,
        subject: message.subject,
        sender: message.sender,
        recipient: message.recipient,
        cc: message.cc,
        bcc: message.bcc,
        date: message.date,
        receivedAt: message.receivedAt,
        read: message.read,
        starred: message.starred,
        important: message.important,
        muted: message.muted,
        focused: message.focused,
        followUpAt: message.followUpAt,
        snoozedUntil: message.snoozedUntil,
        body: message.body,
        bodySource: message.bodySource,
        inReplyTo: message.inReplyTo,
        emailReferences: message.emailReferences,
        threadId: message.threadId,
        messageId: message.messageId,
        rawHeaders: message.rawHeaders,
        deliveryStatus: message.deliveryStatus,
        deliveryError: message.deliveryError,
        providerMessageId: message.providerMessageId,
        attachmentsSkipped: message.attachmentsSkipped,
        hasAttachment: message.hasAttachment,
        size: message.size,
        deletedAt: message.deletedAt,
        deletedFolderId: message.deletedFolderId,
        createdAt: message.createdAt,
        updatedAt: message.updatedAt,
      })
      if (inserted) summary.createdMessages++
      else summary.skippedMessages++

      if (message.rawMime) {
        summary.rawMime++
        const rawKey = `${account.id}\u0000${message.id}`
        if (!rawToRestore.has(rawKey)) {
          summary.skippedRawMime++
        } else if (!bundle.includesAttachments) {
          summary.skippedRawMime++
        } else {
          const path = backupEmailRawMimePath(bundle.snapshot, account.id, message.id).toLowerCase()
          const bytes = archive.attachments.get(path)
          if (bytes) {
            const saved = await saveEmailRawMime(env, {
              userId,
              accountId: account.id,
              messageId: message.id,
              receivedAt: message.receivedAt,
              bytes,
            })
            summary.createdRawMime++
            summary.restoredRawMimeBytes += saved.size
          } else {
            summary.missingRawMime++
          }
        }
      }

      for (const attachment of message.attachments) {
        summary.attachments++
        if (ownedAttachmentIds.has(attachment.id)) {
          summary.skippedAttachments++
          continue
        }
        const path = backupEmailAttachmentPath(
          bundle.snapshot,
          account.id,
          message.id,
          attachment.id,
          attachment.filename,
        ).toLowerCase()
        const bytes = archive.attachments.get(path)
        const id = await allocateAttachmentId(env, userId, attachment, bytes, existingAttachmentIds)
        if (attachment.missing === true) summary.missingAttachments++
        else if (bundle.includesAttachments && !bytes) summary.missingAttachments++

        if (bytes) {
          const persisted = await persistEmailAttachment(env, {
            id,
            userId,
            accountId: account.id,
            emailId: message.id,
            filename: attachment.filename,
            reportedMime: attachment.mime,
            bytes,
            contentId: attachment.contentId,
            disposition: attachment.disposition,
            locked: attachment.locked,
            createdAt: attachment.createdAt,
          })
          await env.DB.prepare(
            `UPDATE email_attachments SET folder_id = ?1, is_starred = ?2, is_pinned = ?3, tags = ?4
              WHERE user_id = ?5 AND id = ?6`,
          ).bind(
            attachment.folderId,
            attachment.starred ? 1 : 0,
            attachment.pinned ? 1 : 0,
            JSON.stringify(attachment.tags),
            userId,
            persisted.id,
          ).run()
          summary.restoredAttachmentBytes += persisted.size
        } else {
          const objectKey = emailAttachmentObjectKey({
            user_id: userId,
            id,
            mime: attachment.mime,
            filename: attachment.filename,
          })
          await insertAttachment(env, userId, account.id, message.id, { ...attachment, id }, objectKey)
        }
        summary.createdAttachments++
        ownedAttachmentIds.add(id)
        existingAttachmentIds.add(id)
      }
    }

    for (const link of account.messageTags) {
      const tagId = tagMap.get(link.tagId)
      if (tagId) await mailbox.importMessageTag({ ...link, tagId })
    }
  }

  if (summary.missingRawMime > 0) {
    addWarning(summary, `${summary.missingRawMime} original email MIME files were not present in the backup`)
  }
  return summary
}
