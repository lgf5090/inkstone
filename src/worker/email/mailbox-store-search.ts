
import { EMAIL_AUTO_DRAFT_LEASE_MS, EMAIL_PAGE_SIZE, EMAIL_MAX_PAGE_SIZE, EMAIL_SEND_RATE_LIMIT_DAY, EMAIL_SEND_RATE_LIMIT_HOUR } from '@shared/email/model'
import type { EmailDeliveryEvent, EmailDeliveryMetrics } from '@shared/email/model'
import { deliveryErrorCategory, deliveryEventFromRow, emptyDeliveryMetrics } from './delivery-observability'
import { parseEmailSearchTerms } from '@shared/email/search'
import { sanitizeStoredRawHeaders } from '@shared/email/authentication'
import { emailSnippet, normalizeSubject } from '@shared/email/format'
import { STATS_DAY_COUNT, escapeLikeTerm, pushFlagFilters, pushSnoozeFilter } from './mailbox-store-helpers'
import { DAY_MS, EMAIL_SEARCH_COLUMNS, EMAIL_SEARCH_TEXT_COLUMNS } from './mailbox-store-types'
import type { DraftSaveOutcome, EmailData, EmailRow, MailboxStats, OperationClaim, SearchOptions } from './mailbox-store-types'
import { MailboxStoreOrganize } from './mailbox-store-organize'
export abstract class MailboxStoreSearch extends MailboxStoreOrganize {

  searchEmails(options: SearchOptions): EmailRow[] {
    const built = this.buildSearch(options)
    const page = Math.max(1, Math.trunc(options.page ?? 1))
    const limit = Math.min(Math.max(Math.trunc(options.limit ?? EMAIL_PAGE_SIZE), 1), EMAIL_MAX_PAGE_SIZE)
    return this.rows<EmailRow>(
      `SELECT ${EMAIL_SEARCH_COLUMNS}, f.name AS folder_name FROM email_messages e
         LEFT JOIN email_folders f ON f.id = e.folder_id
        WHERE ${built.where}
        ORDER BY e.date DESC, e.id DESC LIMIT ? OFFSET ?`,
      ...built.bindings,
      limit,
      (page - 1) * limit,
    )
  }

  countSearchResults(options: SearchOptions): number {
    const built = this.buildSearch(options)
    const row = this.one<{ total: number }>(
      `SELECT COUNT(*) AS total FROM email_messages e WHERE ${built.where}`,
      ...built.bindings,
    )
    return Number(row?.total ?? 0)
  }

  buildSearch(options: SearchOptions): { where: string; bindings: unknown[] } {
    const like = (value: string) => `%${escapeLikeTerm(value)}%`
    const fromTerm = options.from ? like(options.from) : null
    const toTerm = options.to ? like(options.to) : null
    const ccTerm = options.cc ? like(options.cc) : null
    const subjectTerm = options.subject ? like(options.subject) : null
    const clauses = ['e.deleted_at IS NULL']
    const bindings: unknown[] = []
    pushSnoozeFilter(clauses, bindings, options.snoozed, 'e')
    for (const term of options.query ? parseEmailSearchTerms(options.query) : []) {
      const pattern = like(term.text)
      const match = `(${EMAIL_SEARCH_TEXT_COLUMNS.map((column) => `${column} LIKE ? ESCAPE '\\'`).join(' OR ')})`
      clauses.push(term.negated ? `NOT ${match}` : match)
      for (let index = 0; index < EMAIL_SEARCH_TEXT_COLUMNS.length; index += 1) bindings.push(pattern)
    }
    if (options.folder) {
      clauses.push(`e.folder_id = (SELECT id FROM email_folders WHERE id = ? OR name = ? COLLATE NOCASE LIMIT 1)`)
      bindings.push(options.folder, options.folder)
    }
    if (options.tag) {
      clauses.push(`EXISTS (
        SELECT 1 FROM email_message_tags mt JOIN email_tags t ON t.id = mt.tag_id
         WHERE mt.message_id = e.id AND t.name = ? COLLATE NOCASE)`)
      bindings.push(options.tag)
    }
    if (fromTerm) {
      clauses.push(`e.sender LIKE ? ESCAPE '\\'`)
      bindings.push(fromTerm)
    }
    if (toTerm) {
      clauses.push(`(e.recipient LIKE ? ESCAPE '\\' OR COALESCE(e.cc, '') LIKE ? ESCAPE '\\' OR COALESCE(e.bcc, '') LIKE ? ESCAPE '\\')`)
      bindings.push(toTerm, toTerm, toTerm)
    }
    if (ccTerm) {
      clauses.push(`(COALESCE(e.cc, '') LIKE ? ESCAPE '\\' OR COALESCE(e.bcc, '') LIKE ? ESCAPE '\\')`)
      bindings.push(ccTerm, ccTerm)
    }
    if (subjectTerm) {
      clauses.push(`e.subject LIKE ? ESCAPE '\\'`)
      bindings.push(subjectTerm)
    }
    if (options.dateStart !== undefined) {
      clauses.push(`e.date >= ?`)
      bindings.push(options.dateStart)
    }
    if (options.dateEnd !== undefined) {
      clauses.push(`e.date < ?`)
      bindings.push(options.dateEnd)
    }
    if (options.isRead !== undefined) {
      clauses.push(`e.read = ?`)
      bindings.push(options.isRead ? 1 : 0)
    }
    if (options.isStarred !== undefined) {
      clauses.push(`e.starred = ?`)
      bindings.push(options.isStarred ? 1 : 0)
    }
    if (options.focused !== undefined) {
      clauses.push(`e.focused = ?`)
      bindings.push(options.focused ? 1 : 0)
    }
    pushFlagFilters(clauses, bindings, options, 'e')
    if (options.hasAttachment !== undefined) {
      clauses.push(`e.has_attachment = ?`)
      bindings.push(options.hasAttachment ? 1 : 0)
    }
    for (const exclusion of options.exclude ?? []) {
      switch (exclusion.field) {
        case 'from':
          clauses.push(`e.sender NOT LIKE ? ESCAPE '\\'`)
          bindings.push(like(exclusion.value))
          break
        case 'to':
          clauses.push(`(e.recipient NOT LIKE ? ESCAPE '\\' AND COALESCE(e.cc, '') NOT LIKE ? ESCAPE '\\' AND COALESCE(e.bcc, '') NOT LIKE ? ESCAPE '\\')`)
          bindings.push(like(exclusion.value), like(exclusion.value), like(exclusion.value))
          break
        case 'cc':
          clauses.push(`(COALESCE(e.cc, '') NOT LIKE ? ESCAPE '\\' AND COALESCE(e.bcc, '') NOT LIKE ? ESCAPE '\\')`)
          bindings.push(like(exclusion.value), like(exclusion.value))
          break
        case 'subject':
          clauses.push(`e.subject NOT LIKE ? ESCAPE '\\'`)
          bindings.push(like(exclusion.value))
          break
        case 'folder':
          clauses.push(`e.folder_id NOT IN (SELECT id FROM email_folders WHERE id = ? OR name = ? COLLATE NOCASE)`)
          bindings.push(exclusion.value, exclusion.value)
          break
        case 'tag':
          clauses.push(`NOT EXISTS (
            SELECT 1 FROM email_message_tags mt JOIN email_tags t ON t.id = mt.tag_id
             WHERE mt.message_id = e.id AND t.name = ? COLLATE NOCASE)`)
          bindings.push(exclusion.value)
          break
        case 'isRead':
          clauses.push(`e.read = ?`)
          bindings.push(exclusion.value ? 1 : 0)
          break
        case 'isStarred':
          clauses.push(`e.starred = ?`)
          bindings.push(exclusion.value ? 1 : 0)
          break
        case 'important':
          clauses.push(`e.important = ?`)
          bindings.push(exclusion.value ? 1 : 0)
          break
        case 'muted':
          clauses.push(`e.muted = ?`)
          bindings.push(exclusion.value ? 1 : 0)
          break
        case 'focused':
          clauses.push(`e.focused = ?`)
          bindings.push(exclusion.value ? 1 : 0)
          break
        case 'followUp':
          clauses.push(exclusion.value ? `e.follow_up_at IS NOT NULL` : `e.follow_up_at IS NULL`)
          break
        case 'snoozed':
          clauses.push(exclusion.value
            ? `e.snoozed_until IS NOT NULL AND e.snoozed_until > ?`
            : `(e.snoozed_until IS NULL OR e.snoozed_until <= ?)`)
          bindings.push(Date.now())
          break
        case 'hasAttachment':
          clauses.push(`e.has_attachment = ?`)
          bindings.push(exclusion.value ? 1 : 0)
          break
        case 'dateStart': {
          const instant = Date.parse(exclusion.value)
          if (!Number.isFinite(instant)) throw new Error('Invalid email search exclusion date')
          clauses.push(`e.date >= ?`)
          bindings.push(instant)
          break
        }
        case 'dateEnd': {
          const instant = Date.parse(exclusion.value)
          if (!Number.isFinite(instant)) throw new Error('Invalid email search exclusion date')
          clauses.push(`e.date < ?`)
          bindings.push(instant)
          break
        }
      }
    }
    return { where: clauses.join(' AND '), bindings }
  }

  findThreadIdByMessageId(messageId: string): string | null {
    const canonical = messageId.trim().replace(/^<+/, '').replace(/>+$/, '')
    if (!canonical) return null
    const row = this.one<{ thread_id: string | null }>(
      `SELECT thread_id FROM email_messages
        WHERE deleted_at IS NULL
          AND (message_id = ?1 OR message_id = ?2 OR id = ?3 OR provider_message_id = ?4)
        ORDER BY date DESC LIMIT 1`,
      canonical,
      `<${canonical}>`,
      canonical,
      canonical,
    )
    return row?.thread_id ?? null
  }

  findThreadBySubject(subject: string, sender?: string): string | null {
    const normalized = normalizeSubject(subject)
    if (!normalized) return null
    const cutoff = Date.now() - 7 * 24 * 60 * 60 * 1000
    const rows = this.rows<{ thread_id: string; subject: string; senders: string; recipients: string }>(
      `SELECT thread_id, subject,
              GROUP_CONCAT(DISTINCT LOWER(sender)) AS senders,
              GROUP_CONCAT(DISTINCT LOWER(recipient)) AS recipients
         FROM email_messages
        WHERE thread_id IS NOT NULL AND thread_id != id AND date >= ?1 AND deleted_at IS NULL
        GROUP BY thread_id
        ORDER BY MAX(date) DESC LIMIT 50`,
      cutoff,
    )
    const normalizedSender = sender?.trim().toLowerCase()
    for (const row of rows) {
      if (normalizeSubject(row.subject) !== normalized) continue
      if (normalizedSender) {
        const participants = `${row.senders},${row.recipients}`
        if (!participants.includes(normalizedSender)) continue
      }
      return row.thread_id
    }
    return null
  }

  checkSendRateLimit(now = Date.now()): string | null {
    const hour = this.one<{ cnt: number }>(
      `SELECT COUNT(*) AS cnt FROM email_messages
        WHERE folder_id = 'sent' AND deleted_at IS NULL AND date >= ?1`,
      now - 60 * 60 * 1000,
    )
    if (Number(hour?.cnt ?? 0) >= EMAIL_SEND_RATE_LIMIT_HOUR) {
      return `Rate limit exceeded: max ${EMAIL_SEND_RATE_LIMIT_HOUR} emails per hour per mailbox`
    }
    const day = this.one<{ cnt: number }>(
      `SELECT COUNT(*) AS cnt FROM email_messages
        WHERE folder_id = 'sent' AND deleted_at IS NULL AND date >= ?1`,
      now - 24 * 60 * 60 * 1000,
    )
    if (Number(day?.cnt ?? 0) >= EMAIL_SEND_RATE_LIMIT_DAY) {
      return `Rate limit exceeded: max ${EMAIL_SEND_RATE_LIMIT_DAY} emails per day per mailbox`
    }
    return null
  }

  createEmail(folder: string, email: EmailData): boolean {
    const folderRow = this.one<{ id: string }>(
      `SELECT id FROM email_folders WHERE id = ?1 OR name = ?1 COLLATE NOCASE LIMIT 1`,
      folder,
    )
    if (!folderRow) return false
    const now = Date.now()
    const read = folderRow.id === 'sent' || folderRow.id === 'draft'
    this.sql.exec(
      `INSERT INTO email_messages (
         id, folder_id, subject, sender, recipient, cc, bcc, date, received_at,
         read, starred, important, muted, focused, follow_up_at, body, body_source, in_reply_to, email_references, thread_id,
         message_id, raw_headers, delivery_status, delivery_error, provider_message_id,
         attachments_skipped, has_attachment, size, deleted_at, snippet, created_at, updated_at
       ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15,
         ?16, ?17, ?18, ?19, ?20, ?21, ?22, ?23, ?24, ?25, ?26, ?27, ?28, NULL, ?29, ?30, ?30)`,
      email.id,
      folderRow.id,
      email.subject,
      email.sender,
      email.recipient,
      email.cc ?? null,
      email.bcc ?? null,
      email.date,
      email.date,
      read ? 1 : email.read ? 1 : 0,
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
      emailSnippet(email.body, 300),
      now,
    )
    return true
  }

  saveDraft(draftId: string | null, email: EmailData): string | null {
    const outcome = this.saveDraftChecked(draftId, email)
    return outcome.ok ? outcome.id : null
  }

  /**
   * Save a draft, optionally refusing to overwrite a newer write.
   *
   * The comparison happens inside the mailbox's own synchronous store, so there is no window between
   * reading `updated_at` and the write it guards: two tabs editing the same draft cannot both pass the
   * check. Without `expectedUpdatedAt` the save is the unconditional one the agent and import paths use.
   */
  saveDraftChecked(
    draftId: string | null,
    email: EmailData,
    expectedUpdatedAt?: number | null,
  ): DraftSaveOutcome {
    const id = draftId ?? email.id
    const existing = draftId
      ? this.one<{ id: string; updated_at: number; folder_id: string; deleted_at: number | null }>(
          `SELECT id, updated_at, folder_id, deleted_at FROM email_messages WHERE id = ?1`,
          draftId,
        )
      : null
    if (existing && (existing.folder_id !== 'draft' || existing.deleted_at !== null)) {
      return { ok: false, reason: 'failed' }
    }
    if (existing && expectedUpdatedAt !== undefined && expectedUpdatedAt !== null
      && existing.updated_at !== expectedUpdatedAt) {
      return { ok: false, reason: 'conflict' }
    }
    const now = Date.now()
    const updatedAt = existing ? email.date || now : now
    if (existing) {
      this.sql.exec(
        `UPDATE email_messages SET folder_id = 'draft', subject = ?1, sender = ?2, recipient = ?3,
           cc = ?4, bcc = ?5, body = ?6, body_source = ?7, snippet = ?8, in_reply_to = ?9,
           thread_id = ?10, date = ?11, read = 1, updated_at = ?11
         WHERE id = ?12 AND folder_id = 'draft' AND deleted_at IS NULL`,
        email.subject,
        email.sender,
        email.recipient,
        email.cc ?? null,
        email.bcc ?? null,
        email.body,
        email.bodySource ?? null,
        emailSnippet(email.body, 300),
        email.inReplyTo ?? null,
        email.threadId ?? null,
        email.date || now,
        id,
      )
      return { ok: true, id, updatedAt }
    }
    if (!this.createEmail('draft', { ...email, id, date: email.date || now })) {
      return { ok: false, reason: 'failed' }
    }
    return { ok: true, id, updatedAt: now }
  }

  sendDraft(draftId: string, fields: {
    body: string
    bodySource: string | null
    messageId: string
    date: number
    sender: string
    recipient: string
    cc: string | null
    bcc: string | null
    inReplyTo: string | null
    threadId: string | null
    emailReferences: string | null
    rawHeaders: string | null
    subject: string
  }): boolean {
    const existing = this.one<{ id: string }>(
      `SELECT id FROM email_messages WHERE id = ?1 AND folder_id = 'draft' AND deleted_at IS NULL`,
      draftId,
    )
    if (!existing) return false
    this.sql.exec(
      `UPDATE email_messages SET folder_id = 'sent', body = ?1, body_source = ?2, snippet = ?3, message_id = ?4,
         date = ?5, sender = ?6, recipient = ?7, cc = ?8, bcc = ?9, in_reply_to = ?10,
         thread_id = ?11, email_references = ?12, raw_headers = ?13, subject = ?14,
         read = 1, delivery_status = 'pending', delivery_error = NULL, updated_at = ?5
       WHERE id = ?15`,
      fields.body,
      fields.bodySource,
      emailSnippet(fields.body, 300),
      fields.messageId,
      fields.date,
      fields.sender,
      fields.recipient,
      fields.cc,
      fields.bcc,
      fields.inReplyTo,
      fields.threadId,
      fields.emailReferences,
      fields.rawHeaders,
      fields.subject,
      draftId,
    )
    return true
  }

  setHasAttachment(id: string, value: boolean): void {
    this.sql.exec(
      `UPDATE email_messages SET has_attachment = ?1, updated_at = ?2 WHERE id = ?3`,
      value ? 1 : 0,
      Date.now(),
      id,
    )
  }

  updateDelivery(id: string, status: string, error: string | null, providerMessageId: string | null = null): void {
    const now = Date.now()
    this.sql.exec(
      `UPDATE email_messages SET delivery_status = ?1, delivery_error = ?2,
         provider_message_id = COALESCE(?3, provider_message_id), updated_at = ?4 WHERE id = ?5`,
      status,
      error,
      providerMessageId,
      now,
      id,
    )
    const previous = this.one<{ count: number }>(
      `SELECT COUNT(*) AS count FROM email_delivery_events WHERE message_id = ?1`,
      id,
    )
    const attempt = Number(previous?.count ?? 0) + 1
    this.sql.exec(
      `INSERT INTO email_delivery_events
        (message_id, operation_id, status, error_category, provider_message_id, attempt, created_at)
       VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)`,
      id,
      this.deliveryOperationId(id),
      status,
      deliveryErrorCategory(status, error),
      providerMessageId,
      attempt,
      now,
    )
  }

  deliveryEvents(messageId: string): EmailDeliveryEvent[] {
    return this.rows<{
      status: string
      error_category: string | null
      provider_message_id: string | null
      attempt: number
      operation_id: string | null
      created_at: number
    }>(
      `SELECT status, error_category, provider_message_id, attempt, operation_id, created_at
         FROM email_delivery_events WHERE message_id = ?1 ORDER BY id ASC`,
      messageId,
    ).map(deliveryEventFromRow)
  }

  deliveryMetrics(): EmailDeliveryMetrics {
    const metrics = emptyDeliveryMetrics()
    const rows = this.rows<{ status: string; error_category: string | null; count: number }>(
      `SELECT status, error_category, COUNT(*) AS count FROM email_delivery_events GROUP BY status, error_category`,
    )
    for (const row of rows) {
      const count = Number(row.count)
      metrics.statuses[row.status] = (metrics.statuses[row.status] ?? 0) + count
      if (row.error_category) {
        metrics.errorCategories[row.error_category] = (metrics.errorCategories[row.error_category] ?? 0) + count
      }
    }
    return metrics
  }

  claimDeliveryRetry(id: string): boolean {
    const row = this.one<{ delivery_status: string | null }>(
      `SELECT delivery_status FROM email_messages WHERE id = ?1 AND deleted_at IS NULL`,
      id,
    )
    if (row?.delivery_status !== 'failed') return false
    this.sql.exec(
      `UPDATE email_messages SET delivery_status = 'pending', delivery_error = NULL, updated_at = ?1 WHERE id = ?2`,
      Date.now(),
      id,
    )
    return true
  }

  claimInbound(messageKey: string, now = Date.now()): boolean {
    const existing = this.one<{ status: string; created_at: number }>(
      `SELECT status, created_at FROM email_inbound_claims WHERE message_key = ?1`,
      messageKey,
    )
    if (existing?.status === 'done') return false
    if (existing) {
      if (now - existing.created_at < EMAIL_AUTO_DRAFT_LEASE_MS) return false
      this.sql.exec(
        `UPDATE email_inbound_claims SET status = 'pending', created_at = ?1 WHERE message_key = ?2`,
        now,
        messageKey,
      )
      return true
    }
    this.sql.exec(
      `INSERT INTO email_inbound_claims (message_key, status, created_at) VALUES (?1, 'pending', ?2)`,
      messageKey,
      now,
    )
    return true
  }

  completeInbound(messageKey: string): void {
    this.sql.exec(
      `UPDATE email_inbound_claims SET status = 'done' WHERE message_key = ?1`,
      messageKey,
    )
    this.sql.exec(`DELETE FROM email_inbound_claims WHERE created_at < ?1`, Date.now() - 90 * 24 * 60 * 60 * 1000)
  }

  releaseInbound(messageKey: string): void {
    this.sql.exec(`DELETE FROM email_inbound_claims WHERE message_key = ?1`, messageKey)
  }

  deliveryOperationId(messageId: string): string | null {
    const row = this.one<{ operation_id: string }>(
      `SELECT operation_id FROM email_operations WHERE message_id = ?1 ORDER BY created_at DESC LIMIT 1`,
      messageId,
    )
    return row?.operation_id ?? null
  }

  claimOperation(operationId: string, requestHash: string, messageId: string): OperationClaim {
    const existing = this.one<{ request_hash: string; message_id: string }>(
      `SELECT request_hash, message_id FROM email_operations WHERE operation_id = ?1`,
      operationId,
    )
    if (existing) {
      return existing.request_hash === requestHash
        ? { status: 'duplicate', messageId: existing.message_id }
        : { status: 'conflict' }
    }
    this.sql.exec(
      `INSERT INTO email_operations (operation_id, request_hash, message_id, created_at) VALUES (?1, ?2, ?3, ?4)`,
      operationId,
      requestHash,
      messageId,
      Date.now(),
    )
    this.sql.exec(`DELETE FROM email_operations WHERE created_at < ?1`, Date.now() - 30 * 24 * 60 * 60 * 1000)
    return { status: 'claimed', messageId }
  }

  mailboxStats(now = Date.now()): MailboxStats {
    const rows = this.rows<{
      folder_id: string
      total: number
      read: number
      unread: number
      starred: number
      with_attachments: number
    }>(
      `SELECT folder_id,
              COUNT(*) AS total,
              SUM(CASE WHEN read = 1 OR folder_id IN ('sent', 'draft') THEN 1 ELSE 0 END) AS read,
              SUM(CASE WHEN read = 0 AND folder_id NOT IN ('sent', 'draft') THEN 1 ELSE 0 END) AS unread,
              SUM(CASE WHEN starred = 1 THEN 1 ELSE 0 END) AS starred,
              SUM(CASE WHEN has_attachment = 1 THEN 1 ELSE 0 END) AS with_attachments
         FROM email_messages
        WHERE deleted_at IS NULL
          AND (snoozed_until IS NULL OR snoozed_until <= ?1)
        GROUP BY folder_id`,
      now,
    )
    const byFolder = new Map(rows.map((row) => [row.folder_id, row]))
    const folders = this.getFolders().map((folder) => {
      const row = byFolder.get(folder.id)
      return {
        folderId: folder.id,
        total: Number(row?.total ?? 0),
        read: Number(row?.read ?? 0),
        unread: Number(row?.unread ?? 0),
        starred: Number(row?.starred ?? 0),
        withAttachments: Number(row?.with_attachments ?? 0),
      }
    })
    const totals = rows.reduce(
      (sum, row) => ({
        total: sum.total + Number(row.total),
        read: sum.read + Number(row.read),
        unread: sum.unread + Number(row.unread),
        starred: sum.starred + Number(row.starred),
        withAttachments: sum.withAttachments + Number(row.with_attachments),
      }),
      { total: 0, read: 0, unread: 0, starred: 0, withAttachments: 0 },
    )
    const trashed = this.one<{ total: number }>(
      `SELECT COUNT(*) AS total FROM email_messages WHERE deleted_at IS NOT NULL`,
    )
    const dayStart = Math.floor(now / DAY_MS) * DAY_MS
    const rangeStart = dayStart - (STATS_DAY_COUNT - 1) * DAY_MS
    return {
      ...totals,
      sent: Number(byFolder.get('sent')?.total ?? 0),
      draft: Number(byFolder.get('draft')?.total ?? 0),
      trash: Number(trashed?.total ?? 0),
      folders,
      receivedLast7Days: this.dailyCounts(`folder_id NOT IN ('sent', 'draft')`, rangeStart, now, now),
      sentLast7Days: this.dailyCounts(`folder_id = 'sent'`, rangeStart, now, now),
    }
  }

  dailyCounts(condition: string, start: number, end: number, now: number): { date: string; count: number }[] {
    const rows = this.rows<{ day: number; total: number }>(
      `SELECT CAST(date / ?1 AS INTEGER) * ?1 AS day, COUNT(*) AS total
         FROM email_messages
        WHERE deleted_at IS NULL
          AND (snoozed_until IS NULL OR snoozed_until <= ?4)
          AND ${condition} AND date >= ?2 AND date <= ?3
        GROUP BY day`,
      DAY_MS,
      start,
      end,
      now,
    )
    const counts = new Map(rows.map((row) => [Number(row.day), Number(row.total)]))
    const out: { date: string; count: number }[] = []
    for (let index = 0; index < STATS_DAY_COUNT; index++) {
      const day = start + index * DAY_MS
      out.push({ date: new Date(day).toISOString().slice(0, 10), count: counts.get(day) ?? 0 })
    }
    return out
  }

  deleteAll(): void {
    for (const table of ['email_undo_entries', 'email_undo_operations', 'email_message_tags', 'email_tags', 'email_messages', 'email_folders', 'email_inbound_claims', 'email_operations', 'email_filters', 'email_blocked_senders', 'email_templates', 'email_saved_searches']) {
      this.sql.exec(`DELETE FROM ${table}`)
    }
  }
}
