/** Folder management, mailbox listing and backup import methods. */
import { newId } from '../lib/id'
import { emailSnippet } from '@shared/email/format'
import { sanitizeStoredRawHeaders } from '@shared/email/authentication'
import { emailFolderDepthAllowed, emailFolderMoveAllowed, emailFolderNameTaken, type EmailFolderLike } from '@shared/email/folders'
import { EMAIL_FILTER_MAX_RULES, isBlockableSenderAddress, parseEmailFilterInput } from '@shared/email/rules'
import { isValidEmailTagPath, normalizeEmailTagPath } from '@shared/email/tags'
import { EMAIL_SAVED_SEARCH_MAX } from '@shared/email/searches'
import { EMAIL_TEMPLATE_MAX, parseEmailTemplateInput } from '@shared/email/templates'
import { parseEmailSavedSearchInput } from '@shared/email/searches'
import { serializeEmailFilterConditions } from './mailbox-store-helpers'
import type { BlockedSenderRestoreData, EmailRestoreData, EmailRow, FilterRestoreData, FolderPatch, FolderRestoreData, FolderRow, MessageTagRestoreData, SavedSearchRestoreData, TagRestoreData, TemplateRestoreData } from './mailbox-store-types'
import { MailboxStoreBase } from './mailbox-store-base'
export abstract class MailboxStoreFolders extends MailboxStoreBase {

  rows<T>(query: string, ...bindings: unknown[]): T[] {
    return [...this.sql.exec<T>(query, ...bindings)]
  }

  one<T>(query: string, ...bindings: unknown[]): T | null {
    return this.rows<T>(query, ...bindings)[0] ?? null
  }

  getFolders(): FolderRow[] {
    return this.rows<FolderRow>(
      `SELECT f.id, f.name, f.is_deletable, f.parent_id, f.color, f.sort_order, f.created_at,
              COALESCE(SUM(CASE WHEN m.read = 0 AND m.folder_id NOT IN ('sent', 'draft') AND m.deleted_at IS NULL
                AND (m.snoozed_until IS NULL OR m.snoozed_until <= ?1) THEN 1 ELSE 0 END), 0) AS unread_count,
              COALESCE(SUM(CASE WHEN m.id IS NOT NULL AND (
                (f.id = 'trash' AND m.deleted_at IS NOT NULL)
                OR (f.id <> 'trash' AND m.deleted_at IS NULL
                  AND (m.snoozed_until IS NULL OR m.snoozed_until <= ?1))
              ) THEN 1 ELSE 0 END), 0) AS total_count
         FROM email_folders f
         LEFT JOIN email_messages m ON m.folder_id = f.id
        GROUP BY f.id, f.name, f.is_deletable, f.parent_id, f.color, f.sort_order, f.created_at
        ORDER BY CASE f.id
          WHEN 'inbox' THEN 0 WHEN 'sent' THEN 1 WHEN 'draft' THEN 2
          WHEN 'archive' THEN 3 WHEN 'trash' THEN 4 WHEN 'spam' THEN 5 ELSE 6 END,
          CASE WHEN f.parent_id IS NULL THEN 0 ELSE 1 END,
          f.parent_id,
          f.sort_order ASC,
          f.created_at ASC,
          f.name COLLATE NOCASE ASC`,
      Date.now(),
    )
  }

  folderRows(): FolderRow[] {
    return this.rows<FolderRow>(
      `SELECT id, name, is_deletable, parent_id, color, sort_order, created_at
         FROM email_folders ORDER BY created_at ASC, id ASC`,
    )
  }

  folderRefs(): EmailFolderLike[] {
    return this.folderRows().map((folder) => ({
      id: folder.id,
      name: folder.name,
      parentId: folder.parent_id ?? null,
      sortOrder: Number(folder.sort_order ?? 0),
    }))
  }

  createFolder(name: string, parentId: string | null = null, color: string | null = null): FolderRow | null {
    const parent = parentId ?? null
    const folders = this.folderRefs()
    if (parent && !folders.some((folder) => folder.id === parent)) return null
    if (emailFolderNameTaken(folders, parent, name)) return null
    if (!emailFolderDepthAllowed(folders, parent)) return null
    const id = newId()
    this.sql.exec(
      `INSERT INTO email_folders (id, name, is_deletable, created_at, parent_id, color, sort_order)
       VALUES (?1, ?2, 1, ?3, ?4, ?5, 0)`,
      id,
      name,
      Date.now(),
      parent,
      color,
    )
    return this.one<FolderRow>(`SELECT * FROM email_folders WHERE id = ?1`, id)
  }

  updateFolder(id: string, patch: FolderPatch): FolderRow | null {
    const existing = this.one<FolderRow>(
      `SELECT id, name, is_deletable, parent_id, color, sort_order, created_at
         FROM email_folders WHERE id = ?1`,
      id,
    )
    if (!existing || existing.is_deletable === 0) return null
    const folders = this.folderRefs()
    const parentChanged = patch.parentId !== undefined
    const nextParent = parentChanged ? patch.parentId ?? null : existing.parent_id ?? null
    const nextName = patch.name ?? existing.name
    if (nextParent && !folders.some((folder) => folder.id === nextParent)) return null
    if (parentChanged && !emailFolderMoveAllowed(folders, id, nextParent)) return null
    if (
      (patch.name !== undefined || parentChanged) &&
      emailFolderNameTaken(folders, nextParent, nextName, id)
    ) return null
    const sets: string[] = []
    const bindings: unknown[] = []
    if (patch.name !== undefined) {
      sets.push('name = ?')
      bindings.push(patch.name)
    }
    if (parentChanged) {
      sets.push('parent_id = ?')
      bindings.push(nextParent)
    }
    if (patch.color !== undefined) {
      sets.push('color = ?')
      bindings.push(patch.color)
    }
    if (patch.sortOrder !== undefined) {
      sets.push('sort_order = ?')
      bindings.push(patch.sortOrder)
    }
    if (!sets.length) return existing
    bindings.push(id)
    this.sql.exec(
      `UPDATE email_folders SET ${sets.join(', ')} WHERE id = ? AND is_deletable = 1`,
      ...bindings,
    )
    return this.one<FolderRow>(`SELECT * FROM email_folders WHERE id = ?1`, id)
  }

  deleteFolder(id: string, deleteEmails = false): { deletedMessageIds: string[] } | null {
    const folder = this.one<FolderRow>(`SELECT * FROM email_folders WHERE id = ?1`, id)
    if (!folder || folder.is_deletable === 0) return null
    const deletedMessageIds = deleteEmails
      ? this.rows<{ id: string }>(`SELECT id FROM email_messages WHERE folder_id = ?1`, id).map((row) => row.id)
      : []
    const targetParent = folder.parent_id ?? null
    const siblings = this.rows<{ name: string }>(
      `SELECT name FROM email_folders
        WHERE COALESCE(parent_id, '') = COALESCE(?1, '') AND id != ?2`,
      targetParent,
      id,
    )
    const taken = new Set(siblings.map((row) => row.name.toLowerCase()))
    const children = this.rows<{ id: string; name: string }>(
      `SELECT id, name FROM email_folders WHERE parent_id = ?1
        ORDER BY sort_order ASC, created_at ASC, id ASC`,
      id,
    )
    const run = () => {
      for (const child of children) {
        let name = child.name
        if (taken.has(name.toLowerCase())) {
          const base = child.name.slice(0, 100)
          let suffix = 2
          do {
            name = `${base} (${suffix++})`
          } while (taken.has(name.toLowerCase()))
        }
        taken.add(name.toLowerCase())
        this.sql.exec(
          `UPDATE email_folders SET parent_id = ?1, name = ?2 WHERE id = ?3`,
          targetParent,
          name,
          child.id,
        )
      }
      if (deleteEmails) {
        this.sql.exec(
          `DELETE FROM email_message_tags
            WHERE message_id IN (SELECT id FROM email_messages WHERE folder_id = ?1)`,
          id,
        )
        this.sql.exec(`DELETE FROM email_messages WHERE folder_id = ?1`, id)
      } else {
        this.sql.exec(
          `UPDATE email_messages SET folder_id = 'inbox', updated_at = ?1 WHERE folder_id = ?2`,
          Date.now(),
          id,
        )
      }
      this.sql.exec(`DELETE FROM email_folders WHERE id = ?1`, id)
    }
    if (this.storage) this.storage.transactionSync(run)
    else run()
    return { deletedMessageIds }
  }

  listAllEmails(): EmailRow[] {
    return this.rows<EmailRow>(`SELECT * FROM email_messages ORDER BY id ASC`)
  }

  listAllEmailsPage(afterId = '', limit = 100): EmailRow[] {
    return this.rows<EmailRow>(
      `SELECT * FROM email_messages WHERE id > ?1 ORDER BY id ASC LIMIT ?2`,
      afterId,
      Math.max(1, Math.min(500, Math.trunc(limit))),
    )
  }

  importFolder(folder: FolderRestoreData): boolean {
    const existing = this.one<{ id: string }>(`SELECT id FROM email_folders WHERE id = ?1`, folder.id)
    if (existing) return false
    const refs = this.folderRefs()
    const parentId = folder.parentId ?? null
    if (parentId && !refs.some((entry) => entry.id === parentId)) return false
    if (emailFolderNameTaken(refs, parentId, folder.name)) return false
    if (!emailFolderDepthAllowed(refs, parentId)) return false
    this.sql.exec(
      `INSERT INTO email_folders (id, name, is_deletable, created_at, parent_id, color, sort_order)
       VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)`,
      folder.id,
      folder.name,
      folder.isDeletable ? 1 : 0,
      folder.createdAt,
      parentId,
      folder.color,
      folder.sortOrder,
    )
    return true
  }

  importEmail(email: EmailRestoreData): boolean {
    const existing = this.one<{ id: string }>(`SELECT id FROM email_messages WHERE id = ?1`, email.id)
    if (existing) return false
    const folder = this.one<{ id: string }>(`SELECT id FROM email_folders WHERE id = ?1`, email.folderId)
    if (!folder) return false
    const deletedFolderId = email.deletedFolderId ?? null
    if (deletedFolderId && !this.one<{ id: string }>(`SELECT id FROM email_folders WHERE id = ?1`, deletedFolderId)) return false
    this.sql.exec(
      `INSERT INTO email_messages (
         id, folder_id, subject, sender, recipient, cc, bcc, date, received_at,
         read, starred, important, muted, focused, follow_up_at, body, body_source, in_reply_to, email_references, thread_id,
         message_id, raw_headers, delivery_status, delivery_error, provider_message_id,
         attachments_skipped, has_attachment, size, deleted_at, deleted_folder_id, snoozed_until, snippet, created_at, updated_at
       ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15,
         ?16, ?17, ?18, ?19, ?20, ?21, ?22, ?23, ?24, ?25, ?26, ?27, ?28, ?29, ?30, ?31, ?32, ?33, ?34)`,
      email.id,
      email.folderId,
      email.subject,
      email.sender,
      email.recipient,
      email.cc ?? null,
      email.bcc ?? null,
      email.date,
      email.receivedAt,
      email.read ? 1 : 0,
      email.starred ? 1 : 0,
      email.important ? 1 : 0,
      email.muted ? 1 : 0,
      email.focused === false ? 0 : 1,
      email.followUpAt ?? null,
      email.body,
      email.bodySource ?? null,
      email.inReplyTo ?? null,
      email.emailReferences ?? null,
      email.threadId ?? null,
      email.messageId ?? null,
      sanitizeStoredRawHeaders(email.rawHeaders),
      email.deliveryStatus ?? null,
      email.deliveryError ?? null,
      email.providerMessageId ?? null,
      email.attachmentsSkipped ? 1 : 0,
      email.hasAttachment ? 1 : 0,
      email.size ?? 0,
      email.deletedAt,
      deletedFolderId,
      email.snoozedUntil,
      emailSnippet(email.body, 300),
      email.createdAt,
      email.updatedAt,
    )
    return true
  }

  importTag(tag: TagRestoreData): boolean {
    if (this.one<{ id: string }>(`SELECT id FROM email_tags WHERE id = ?1`, tag.id)) return false
    const name = normalizeEmailTagPath(tag.name)
    if (!isValidEmailTagPath(name)) return false
    if (this.one<{ id: string }>(`SELECT id FROM email_tags WHERE name = ?1 COLLATE NOCASE`, name)) return false
    this.sql.exec(
      `INSERT INTO email_tags (id, name, color, created_at) VALUES (?1, ?2, ?3, ?4)`,
      tag.id,
      name,
      tag.color,
      tag.createdAt,
    )
    return true
  }

  importMessageTag(link: MessageTagRestoreData): boolean {
    if (!this.one<{ id: string }>(`SELECT id FROM email_messages WHERE id = ?1`, link.messageId)) return false
    if (!this.one<{ id: string }>(`SELECT id FROM email_tags WHERE id = ?1`, link.tagId)) return false
    if (this.one<{ message_id: string }>(
      `SELECT message_id FROM email_message_tags WHERE message_id = ?1 AND tag_id = ?2`,
      link.messageId,
      link.tagId,
    )) return false
    this.sql.exec(
      `INSERT INTO email_message_tags (message_id, tag_id, created_at) VALUES (?1, ?2, ?3)`,
      link.messageId,
      link.tagId,
      link.createdAt,
    )
    return true
  }

  importFilter(filter: FilterRestoreData): boolean {
    if (this.one<{ id: string }>(`SELECT id FROM email_filters WHERE id = ?1`, filter.id)) return false
    const count = this.one<{ total: number }>(`SELECT COUNT(*) AS total FROM email_filters`)
    if (Number(count?.total ?? 0) >= EMAIL_FILTER_MAX_RULES) return false
    const parsed = parseEmailFilterInput({
      name: filter.name,
      enabled: filter.enabled,
      matchMode: filter.matchMode,
      conditions: filter.conditions,
      actions: filter.actions,
      stopProcessing: filter.stopProcessing,
    })
    if (!parsed || !Number.isSafeInteger(filter.sortOrder) || filter.sortOrder < 0 || !Number.isSafeInteger(filter.createdAt)) {
      return false
    }
    this.sql.exec(
      `INSERT INTO email_filters (id, name, enabled, sort_order, conditions_json, actions_json, created_at)
       VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)`,
      filter.id,
      parsed.name,
      parsed.enabled ? 1 : 0,
      filter.sortOrder,
      serializeEmailFilterConditions(parsed.conditions, parsed.matchMode, parsed.stopProcessing),
      JSON.stringify(parsed.actions),
      filter.createdAt,
    )
    return true
  }

  importBlockedSender(blocked: BlockedSenderRestoreData): boolean {
    const address = blocked.address.trim().toLowerCase()
    if (!isBlockableSenderAddress(address)) return false
    if (this.getBlockedSender(address)) return false
    this.sql.exec(
      `INSERT INTO email_blocked_senders (email_normalized, created_at) VALUES (?1, ?2)`,
      address,
      blocked.createdAt,
    )
    return true
  }

  importTemplate(template: TemplateRestoreData): boolean {
    if (this.one<{ id: string }>(`SELECT id FROM email_templates WHERE id = ?1`, template.id)) return false
    if (this.countTemplates() >= EMAIL_TEMPLATE_MAX) return false
    if (this.one<{ id: string }>(`SELECT id FROM email_templates WHERE name = ?1 COLLATE NOCASE`, template.name)) {
      return false
    }
    const parsed = parseEmailTemplateInput(template)
    if (!parsed || !Number.isSafeInteger(template.createdAt) || template.createdAt <= 0
      || !Number.isSafeInteger(template.updatedAt) || template.updatedAt <= 0) return false
    this.sql.exec(
      `INSERT INTO email_templates (id, name, subject, body, created_at, updated_at)
       VALUES (?1, ?2, ?3, ?4, ?5, ?6)`,
      template.id,
      parsed.name,
      parsed.subject,
      parsed.body,
      template.createdAt,
      template.updatedAt,
    )
    return true
  }

  importSavedSearch(search: SavedSearchRestoreData): boolean {
    if (this.one<{ id: string }>(`SELECT id FROM email_saved_searches WHERE id = ?1`, search.id)) return false
    if (this.countSavedSearches() >= EMAIL_SAVED_SEARCH_MAX) return false
    const parsed = parseEmailSavedSearchInput(search)
    if (!parsed || !Number.isSafeInteger(search.createdAt) || search.createdAt <= 0) return false
    if (this.one<{ id: string }>(`SELECT id FROM email_saved_searches WHERE name = ?1 COLLATE NOCASE`, parsed.name)) {
      return false
    }
    this.sql.exec(
      `INSERT INTO email_saved_searches (id, name, query, created_at) VALUES (?1, ?2, ?3, ?4)`,
      search.id,
      parsed.name,
      parsed.query,
      search.createdAt,
    )
    return true
  }
}
