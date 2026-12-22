
import { EMAIL_BATCH_MAX_MESSAGES, EMAIL_BATCH_ORGANIZE_MAX_MESSAGES, EMAIL_FOLLOW_UP_MAX_MS, EMAIL_FOLLOW_UP_WAKE_BATCH, EMAIL_PAGE_SIZE, EMAIL_MAX_PAGE_SIZE, EMAIL_SNOOZE_MAX_MS, EMAIL_SNOOZE_WAKE_BATCH, EMAIL_THREAD_MAX_MESSAGES } from '@shared/email/model'
import type { EmailBatchAction, EmailBatchOrganizeAction, EmailBatchOrganizeResult, EmailBatchResult, EmailMatchResult, EmailUndoResult } from '@shared/email/model'
import { newId } from '../lib/id'
import { chunkIds, pushFlagFilters, pushSnoozeFilter } from './mailbox-store-helpers'
import { EMAIL_LIST_COLUMNS, NORMALIZED_SUBJECT_SQL, SORT_COLUMNS } from './mailbox-store-types'
import type { EmailRow, ListOptions } from './mailbox-store-types'
import { MailboxStoreFolders } from './mailbox-store-folders'

/** How long a server-recorded move stays reversible. */
const EMAIL_UNDO_TTL_MS = 24 * 60 * 60 * 1000

export abstract class MailboxStoreListing extends MailboxStoreFolders {

  getEmails(options: ListOptions = {}): EmailRow[] {
    const page = Math.max(1, Math.trunc(options.page ?? 1))
    const limit = Math.min(Math.max(Math.trunc(options.limit ?? EMAIL_PAGE_SIZE), 1), EMAIL_MAX_PAGE_SIZE)
    const sortColumn = SORT_COLUMNS[options.sortColumn ?? 'date'] ?? 'date'
    const direction = options.sortDirection === 'ASC' ? 'ASC' : 'DESC'
    const clauses = [options.deletedOnly ? 'deleted_at IS NOT NULL' : options.includeDeleted ? '1 = 1' : 'deleted_at IS NULL']
    const bindings: unknown[] = []
    pushSnoozeFilter(clauses, bindings, options.snoozed)
    if (options.folder) {
      clauses.push(`folder_id = (SELECT id FROM email_folders WHERE id = ? OR name = ? COLLATE NOCASE LIMIT 1)`)
      bindings.push(options.folder, options.folder)
    }
    if (options.tag) {
      clauses.push(`EXISTS (
        SELECT 1 FROM email_message_tags mt JOIN email_tags t ON t.id = mt.tag_id
         WHERE mt.message_id = email_messages.id AND t.name = ? COLLATE NOCASE)`)
      bindings.push(options.tag)
    }
    if (options.threadId) {
      clauses.push(`thread_id = ?`)
      bindings.push(options.threadId)
    }
    pushFlagFilters(clauses, bindings, options)
    bindings.push(limit, (page - 1) * limit)
    return this.rows<EmailRow>(
      `SELECT ${EMAIL_LIST_COLUMNS} FROM email_messages WHERE ${clauses.join(' AND ')}
        ORDER BY ${sortColumn} ${direction}, id ${direction} LIMIT ? OFFSET ?`,
      ...bindings,
    )
  }

  countEmails(options: ListOptions = {}): number {
    const clauses = [options.deletedOnly ? 'deleted_at IS NOT NULL' : options.includeDeleted ? '1 = 1' : 'deleted_at IS NULL']
    const bindings: unknown[] = []
    pushSnoozeFilter(clauses, bindings, options.snoozed)
    if (options.folder) {
      clauses.push(`folder_id = (SELECT id FROM email_folders WHERE id = ? OR name = ? COLLATE NOCASE LIMIT 1)`)
      bindings.push(options.folder, options.folder)
    }
    if (options.tag) {
      clauses.push(`EXISTS (
        SELECT 1 FROM email_message_tags mt JOIN email_tags t ON t.id = mt.tag_id
         WHERE mt.message_id = email_messages.id AND t.name = ? COLLATE NOCASE)`)
      bindings.push(options.tag)
    }
    if (options.threadId) {
      clauses.push(`thread_id = ?`)
      bindings.push(options.threadId)
    }
    pushFlagFilters(clauses, bindings, options)
    const row = this.one<{ total: number }>(
      `SELECT COUNT(*) AS total FROM email_messages WHERE ${clauses.join(' AND ')}`,
      ...bindings,
    )
    return Number(row?.total ?? 0)
  }

  getThreadedEmails(options: ListOptions = {}): Record<string, unknown>[] {
    if (!options.folder) return this.getEmails(options) as unknown as Record<string, unknown>[]
    const page = Math.max(1, Math.trunc(options.page ?? 1))
    const limit = Math.min(Math.max(Math.trunc(options.limit ?? EMAIL_PAGE_SIZE), 1), EMAIL_MAX_PAGE_SIZE)
    const offset = (page - 1) * limit
    if (options.folder === 'draft') {
      return this.rows<Record<string, unknown>>(
        `WITH folder_emails AS (
           SELECT ${EMAIL_LIST_COLUMNS}, COALESCE(in_reply_to, id) AS draft_group_key
             FROM email_messages
            WHERE deleted_at IS NULL
              AND (snoozed_until IS NULL OR snoozed_until <= ?4)
              AND folder_id = (SELECT id FROM email_folders WHERE id = ?1 OR name = ?1 COLLATE NOCASE LIMIT 1)
         ),
         draft_stats AS (
           SELECT draft_group_key, COUNT(*) AS thread_count,
                  SUM(CASE WHEN read = 0 AND folder_id NOT IN ('sent', 'draft') THEN 1 ELSE 0 END) AS thread_unread_count,
                  GROUP_CONCAT(DISTINCT sender) AS participants
             FROM folder_emails GROUP BY draft_group_key
         ),
         latest_per_group AS (
           SELECT fe.*, ROW_NUMBER() OVER (PARTITION BY fe.draft_group_key ORDER BY fe.date DESC) AS rn
             FROM folder_emails fe
         )
         SELECT lp.id, lp.subject, lp.sender, lp.recipient, lp.date,
                lp.read, lp.starred, lp.important, lp.muted, lp.focused, lp.follow_up_at,
                lp.thread_id, lp.folder_id,
                lp.cc, lp.bcc, lp.has_attachment, lp.delivery_status,
                lp.in_reply_to, lp.email_references,
                lp.snippet,
                ds.thread_count, ds.thread_unread_count, ds.participants
           FROM latest_per_group lp
           JOIN draft_stats ds ON lp.draft_group_key = ds.draft_group_key
          WHERE lp.rn = 1
          ORDER BY lp.date DESC LIMIT ?2 OFFSET ?3`,
        options.folder,
        limit,
        offset,
        Date.now(),
      )
    }
    return this.rows<Record<string, unknown>>(
      `WITH folder_emails AS (
         SELECT ${EMAIL_LIST_COLUMNS}, COALESCE(thread_id, id) AS raw_thread_id,
                ${NORMALIZED_SUBJECT_SQL} AS normalized_subject
           FROM email_messages
          WHERE deleted_at IS NULL
            AND (snoozed_until IS NULL OR snoozed_until <= ?4)
            AND folder_id = (SELECT id FROM email_folders WHERE id = ?1 OR name = ?1 COLLATE NOCASE LIMIT 1)
       ),
       thread_to_conversation AS (
         SELECT raw_thread_id, normalized_subject,
                CASE WHEN thread_id IS NOT NULL THEN raw_thread_id
                     ELSE MIN(raw_thread_id) OVER (PARTITION BY normalized_subject) END AS conversation_id
           FROM folder_emails
          GROUP BY raw_thread_id, normalized_subject, thread_id
       ),
       all_emails_with_conversation AS (
         SELECT e.id, e.thread_id, e.date, e.read, e.folder_id, e.sender,
                COALESCE(tc.conversation_id, COALESCE(e.thread_id, e.id)) AS conversation_id
           FROM email_messages e
           LEFT JOIN thread_to_conversation tc ON COALESCE(e.thread_id, e.id) = tc.raw_thread_id
          WHERE e.deleted_at IS NULL
            AND (e.snoozed_until IS NULL OR e.snoozed_until <= ?4)
       ),
       conversation_stats AS (
         SELECT conversation_id, COUNT(*) AS thread_count,
                SUM(CASE WHEN read = 0 AND folder_id NOT IN ('sent', 'draft') THEN 1 ELSE 0 END) AS thread_unread_count,
                SUM(CASE WHEN read = 1 THEN 1 ELSE 0 END) AS thread_read_count,
                GROUP_CONCAT(DISTINCT sender) AS participants,
                SUM(CASE WHEN folder_id = 'draft' THEN 1 ELSE 0 END) AS has_draft
           FROM all_emails_with_conversation
          WHERE conversation_id IN (
            SELECT DISTINCT conversation_id FROM all_emails_with_conversation
             WHERE folder_id = (SELECT id FROM email_folders WHERE id = ?1 OR name = ?1 COLLATE NOCASE LIMIT 1)
          )
          GROUP BY conversation_id
       ),
       latest_message_per_conversation AS (
         SELECT conversation_id, folder_id,
                ROW_NUMBER() OVER (PARTITION BY conversation_id ORDER BY date DESC) AS rn
           FROM all_emails_with_conversation
       ),
       latest_in_folder AS (
         SELECT fe.*, COALESCE(tc.conversation_id, fe.raw_thread_id) AS conversation_id,
                ROW_NUMBER() OVER (PARTITION BY COALESCE(tc.conversation_id, fe.raw_thread_id) ORDER BY fe.date DESC) AS rn
           FROM folder_emails fe
           LEFT JOIN thread_to_conversation tc ON fe.raw_thread_id = tc.raw_thread_id
       )
       SELECT lif.id, lif.subject, lif.sender, lif.recipient, lif.date,
              lif.read, lif.starred, lif.important, lif.muted, lif.focused, lif.follow_up_at,
              lif.thread_id, lif.folder_id,
              lif.cc, lif.bcc, lif.has_attachment, lif.delivery_status,
              lif.in_reply_to, lif.email_references,
              lif.snippet,
              cs.thread_count, cs.thread_unread_count, cs.participants,
              CASE WHEN lmc.folder_id != 'sent' AND lmc.folder_id != 'draft' AND cs.thread_read_count > 0
                   THEN 1 ELSE 0 END AS needs_reply,
              CASE WHEN cs.has_draft > 0 THEN 1 ELSE 0 END AS has_draft
         FROM latest_in_folder lif
         JOIN conversation_stats cs ON lif.conversation_id = cs.conversation_id
         LEFT JOIN latest_message_per_conversation lmc
           ON lmc.conversation_id = lif.conversation_id AND lmc.rn = 1
        WHERE lif.rn = 1
        ORDER BY lif.date DESC LIMIT ?2 OFFSET ?3`,
      options.folder,
      limit,
      offset,
      Date.now(),
    )
  }

  findMatchingListIds(options: ListOptions, grouped: boolean, limit: number): EmailMatchResult {
    return this.collectMatchingIds(
      limit,
      grouped ? this.countThreadedEmails(options.folder ?? '') : this.countEmails(options),
      (page, pageSize) => (grouped
        ? this.getThreadedEmails({ ...options, page, limit: pageSize })
        : this.getEmails({ ...options, page, limit: pageSize }))
        .map((entry) => String(entry.id)),
    )
  }

  findMatchingSearchIds(options: SearchOptions, limit: number): EmailMatchResult {
    return this.collectMatchingIds(
      limit,
      this.countSearchResults(options),
      (page, pageSize) => this.searchEmails({ ...options, page, limit: pageSize }).map((entry) => entry.id),
    )
  }

  private collectMatchingIds(
    limit: number,
    totalCount: number,
    pageIds: (page: number, pageSize: number) => string[],
  ): EmailMatchResult {
    const cap = Math.max(1, Math.min(Math.trunc(limit), EMAIL_MAX_PAGE_SIZE * 10))
    const ids: string[] = []
    for (let page = 1; ids.length < cap; page += 1) {
      const rows = pageIds(page, EMAIL_MAX_PAGE_SIZE)
      const before = ids.length
      for (const id of rows) {
        if (!ids.includes(id)) ids.push(id)
      }
      if (rows.length < EMAIL_MAX_PAGE_SIZE || ids.length === before) break
      if (ids.length >= totalCount) break
    }
    return {
      ids: ids.slice(0, cap),
      totalCount,
      capped: totalCount > cap || ids.length > cap,
    }
  }

  countThreadedEmails(folder: string): number {
    const now = Date.now()
    if (folder === 'draft') {
      const row = this.one<{ total: number }>(
        `SELECT COUNT(DISTINCT COALESCE(in_reply_to, id)) AS total
           FROM email_messages
          WHERE deleted_at IS NULL
            AND (snoozed_until IS NULL OR snoozed_until <= ?2)
            AND folder_id = (SELECT id FROM email_folders WHERE id = ?1 OR name = ?1 COLLATE NOCASE LIMIT 1)`,
        folder,
        now,
      )
      return Number(row?.total ?? 0)
    }
    const row = this.one<{ total: number }>(
      `WITH folder_emails AS (
         SELECT COALESCE(thread_id, id) AS raw_thread_id, thread_id,
                ${NORMALIZED_SUBJECT_SQL} AS normalized_subject
           FROM email_messages
          WHERE deleted_at IS NULL
            AND (snoozed_until IS NULL OR snoozed_until <= ?2)
            AND folder_id = (SELECT id FROM email_folders WHERE id = ?1 OR name = ?1 COLLATE NOCASE LIMIT 1)
       ),
       thread_to_conversation AS (
         SELECT raw_thread_id,
                CASE WHEN thread_id IS NOT NULL THEN raw_thread_id
                     WHEN normalized_subject != '' THEN MIN(raw_thread_id) OVER (PARTITION BY normalized_subject)
                     ELSE raw_thread_id END AS conversation_id
           FROM folder_emails
          GROUP BY raw_thread_id, normalized_subject, thread_id
       )
       SELECT COUNT(DISTINCT conversation_id) AS total FROM thread_to_conversation`,
      folder,
      now,
    )
    return Number(row?.total ?? 0)
  }

  getEmail(id: string, options: { includeDeleted?: boolean } = {}): EmailRow | null {
    return options.includeDeleted
      ? this.one<EmailRow>(`SELECT * FROM email_messages WHERE id = ?1`, id)
      : this.one<EmailRow>(`SELECT * FROM email_messages WHERE id = ?1 AND deleted_at IS NULL`, id)
  }

  getThreadEmails(threadId: string, limit = EMAIL_THREAD_MAX_MESSAGES, options: { includeDeleted?: boolean } = {}): EmailRow[] {
    const capped = Math.max(1, Math.min(Math.trunc(limit) || EMAIL_THREAD_MAX_MESSAGES, EMAIL_MAX_PAGE_SIZE * 2))
    const deletedClause = options.includeDeleted ? '' : ' AND deleted_at IS NULL'
    return this.rows<EmailRow>(
      `SELECT * FROM (
         SELECT * FROM email_messages
          WHERE thread_id = ?1${deletedClause}
          ORDER BY date DESC, id DESC LIMIT ?2
       ) ORDER BY date ASC, id ASC`,
      threadId,
      capped,
    )
  }

  hasThread(threadId: string): boolean {
    return Boolean(this.one<{ id: string }>(
      `SELECT id FROM email_messages WHERE thread_id = ?1 LIMIT 1`,
      threadId,
    ))
  }

  hasSenderHistory(address: string): boolean {
    const normalized = address.trim().toLowerCase()
    if (!normalized) return false
    return Boolean(this.one<{ id: string }>(
      `SELECT id FROM email_messages
        WHERE lower(sender) = ?1 OR instr(lower(sender), '<' || ?1 || '>') > 0
        LIMIT 1`,
      normalized,
    ))
  }

  updateEmail(id: string, patch: { read?: boolean; starred?: boolean; important?: boolean; muted?: boolean; focused?: boolean }): EmailRow | null {
    const sets: string[] = []
    const bindings: unknown[] = []
    if (patch.read !== undefined) {
      sets.push('read = ?')
      bindings.push(patch.read ? 1 : 0)
    }
    if (patch.starred !== undefined) {
      sets.push('starred = ?')
      bindings.push(patch.starred ? 1 : 0)
    }
    if (patch.important !== undefined) {
      sets.push('important = ?')
      bindings.push(patch.important ? 1 : 0)
    }
    if (patch.muted !== undefined) {
      sets.push('muted = ?')
      bindings.push(patch.muted ? 1 : 0)
    }
    if (patch.focused !== undefined) {
      sets.push('focused = ?')
      bindings.push(patch.focused ? 1 : 0)
    }
    if (!sets.length) return this.getEmail(id)
    sets.push('updated_at = ?')
    bindings.push(Date.now(), id)
    this.sql.exec(`UPDATE email_messages SET ${sets.join(', ')} WHERE id = ? AND deleted_at IS NULL`, ...bindings)
    return this.getEmail(id)
  }

  isThreadMuted(threadId: string): boolean {
    return Boolean(this.one<{ id: string }>(
      `SELECT id FROM email_messages WHERE thread_id = ?1 AND muted = 1 LIMIT 1`,
      threadId,
    ))
  }

  muteThread(threadId: string, muted: boolean): number {
    const row = this.one<{ total: number }>(
      `SELECT COUNT(*) AS total FROM email_messages WHERE thread_id = ?1`,
      threadId,
    )
    const total = Number(row?.total ?? 0)
    if (total === 0) return 0
    this.sql.exec(
      `UPDATE email_messages SET muted = ?1, updated_at = ?2 WHERE thread_id = ?3`,
      muted ? 1 : 0,
      Date.now(),
      threadId,
    )
    return total
  }

  setFollowUp(id: string, at: number | null): EmailRow | null {
    const now = Date.now()
    if (at !== null && (!Number.isSafeInteger(at) || at <= now || at > now + EMAIL_FOLLOW_UP_MAX_MS)) {
      return null
    }
    if (!this.one<{ id: string }>(`SELECT id FROM email_messages WHERE id = ?1 AND deleted_at IS NULL`, id)) {
      return null
    }
    if (at === null) {
      this.sql.exec(
        `UPDATE email_messages SET follow_up_at = NULL, updated_at = ?1 WHERE id = ?2`,
        now,
        id,
      )
    } else {
      this.sql.exec(
        `UPDATE email_messages SET follow_up_at = ?1, important = 1, updated_at = ?2 WHERE id = ?3`,
        at,
        now,
        id,
      )
    }
    return this.getEmail(id)
  }

  wakeFollowUps(now = Date.now(), limit = EMAIL_FOLLOW_UP_WAKE_BATCH): string[] {
    const run = (): string[] => {
      const due = this.rows<{ id: string }>(
        `SELECT id FROM email_messages
          WHERE follow_up_at IS NOT NULL AND follow_up_at <= ?1 AND deleted_at IS NULL
          ORDER BY follow_up_at ASC, id ASC LIMIT ?2`,
        now,
        limit,
      ).map((row) => row.id)
      for (const chunk of chunkIds(due)) {
        const placeholders = chunk.map(() => '?').join(', ')
        this.sql.exec(
          `UPDATE email_messages SET follow_up_at = NULL, important = 1, read = 0, updated_at = ?
            WHERE id IN (${placeholders})`,
          now,
          ...chunk,
        )
      }
      return due
    }
    return this.storage ? this.storage.transactionSync(run) : run()
  }

  snoozeEmail(id: string, until: number): EmailRow | null {
    const now = Date.now()
    if (!Number.isSafeInteger(until) || until <= now || until > now + EMAIL_SNOOZE_MAX_MS) return null
    const message = this.one<{ folder_id: string }>(
      `SELECT folder_id FROM email_messages WHERE id = ?1 AND deleted_at IS NULL`,
      id,
    )
    if (!message) return null
    if (message.folder_id !== 'inbox' && message.folder_id !== 'archive') {
      const custom = this.one<{ id: string }>(
        `SELECT id FROM email_folders WHERE id = ?1 AND is_deletable = 1`,
        message.folder_id,
      )
      if (!custom) return null
    }
    this.sql.exec(
      `UPDATE email_messages SET snoozed_until = ?1, updated_at = ?2
        WHERE id = ?3 AND deleted_at IS NULL`,
      until,
      now,
      id,
    )
    return this.getEmail(id)
  }

  clearSnooze(id: string): EmailRow | null {
    const message = this.one<{ id: string }>(
      `SELECT id FROM email_messages WHERE id = ?1 AND deleted_at IS NULL`,
      id,
    )
    if (!message) return null
    this.sql.exec(
      `UPDATE email_messages SET snoozed_until = NULL, updated_at = ?1 WHERE id = ?2`,
      Date.now(),
      id,
    )
    return this.getEmail(id)
  }

  wakeSnoozed(now = Date.now(), limit = EMAIL_SNOOZE_WAKE_BATCH): string[] {
    const run = (): string[] => {
      const due = this.rows<{ id: string }>(
        `SELECT id FROM email_messages
          WHERE snoozed_until IS NOT NULL AND snoozed_until <= ?1
          ORDER BY snoozed_until ASC, id ASC LIMIT ?2`,
        now,
        limit,
      ).map((row) => row.id)
      for (const chunk of chunkIds(due)) {
        const placeholders = chunk.map(() => '?').join(', ')
        this.sql.exec(
          `UPDATE email_messages SET snoozed_until = NULL, read = 0, updated_at = ?
            WHERE id IN (${placeholders})`,
          now,
          ...chunk,
        )
      }
      return due
    }
    return this.storage ? this.storage.transactionSync(run) : run()
  }

  markThreadRead(threadId: string): void {
    this.sql.exec(
      `UPDATE email_messages SET read = 1, updated_at = ?1
        WHERE thread_id = ?2 AND deleted_at IS NULL AND read = 0`,
      Date.now(),
      threadId,
    )
  }

  trashEmail(id: string): string | null {
    const row = this.one<{ folder_id: string }>(
      `SELECT folder_id FROM email_messages WHERE id = ?1 AND deleted_at IS NULL`,
      id,
    )
    if (!row) return null
    const now = Date.now()
    this.sql.exec(
      `UPDATE email_messages SET folder_id = 'trash', deleted_at = ?1, deleted_folder_id = folder_id, snoozed_until = NULL, updated_at = ?1
        WHERE id = ?2 AND deleted_at IS NULL`,
      now,
      id,
    )
    return row.folder_id
  }

  restoreEmail(id: string): boolean {
    const row = this.one<{ deleted_at: number | null }>(
      `SELECT deleted_at FROM email_messages WHERE id = ?1`,
      id,
    )
    if (!row?.deleted_at) return false
    const now = Date.now()
    this.sql.exec(
      `UPDATE email_messages
          SET folder_id = CASE WHEN EXISTS (SELECT 1 FROM email_folders WHERE id = deleted_folder_id AND id != 'trash')
            THEN deleted_folder_id ELSE 'inbox' END,
            deleted_at = NULL, deleted_folder_id = NULL, snoozed_until = NULL, updated_at = ?1
        WHERE id = ?2`,
      now,
      id,
    )
    return true
  }

  listTrash(options: { page?: number; limit?: number } = {}): EmailRow[] {
    const page = Math.max(1, Math.trunc(options.page ?? 1))
    const limit = Math.min(Math.max(Math.trunc(options.limit ?? EMAIL_PAGE_SIZE), 1), EMAIL_MAX_PAGE_SIZE)
    return this.rows<EmailRow>(
      `SELECT ${EMAIL_LIST_COLUMNS} FROM email_messages WHERE deleted_at IS NOT NULL
        ORDER BY deleted_at DESC, id DESC LIMIT ?1 OFFSET ?2`,
      limit,
      (page - 1) * limit,
    )
  }

  countTrash(): number {
    const row = this.one<{ total: number }>(`SELECT COUNT(*) AS total FROM email_messages WHERE deleted_at IS NOT NULL`)
    return Number(row?.total ?? 0)
  }

  emptyTrash(): string[] {
    const ids = this.rows<{ id: string }>(`SELECT id FROM email_messages WHERE deleted_at IS NOT NULL`).map((row) => row.id)
    if (ids.length) {
      const run = () => {
        this.sql.exec(
          `DELETE FROM email_message_tags
            WHERE message_id IN (SELECT id FROM email_messages WHERE deleted_at IS NOT NULL)`,
        )
        this.sql.exec(`DELETE FROM email_messages WHERE deleted_at IS NOT NULL`)
      }
      if (this.storage) this.storage.transactionSync(run)
      else run()
    }
    return ids
  }

  purgeExpiredTrash(cutoff: number): string[] {
    const ids = this.rows<{ id: string }>(
      `SELECT id FROM email_messages WHERE deleted_at IS NOT NULL AND deleted_at < ?1`,
      cutoff,
    ).map((row) => row.id)
    if (ids.length) {
      const run = () => {
        this.sql.exec(
          `DELETE FROM email_message_tags
            WHERE message_id IN (SELECT id FROM email_messages WHERE deleted_at IS NOT NULL AND deleted_at < ?1)`,
          cutoff,
        )
        this.sql.exec(`DELETE FROM email_messages WHERE deleted_at IS NOT NULL AND deleted_at < ?1`, cutoff)
      }
      if (this.storage) this.storage.transactionSync(run)
      else run()
    }
    return ids
  }

  deleteEmail(id: string): boolean {
    const row = this.one<{ id: string }>(`SELECT id FROM email_messages WHERE id = ?1`, id)
    if (!row) return false
    const run = () => {
      this.sql.exec(`DELETE FROM email_message_tags WHERE message_id = ?1`, id)
      this.sql.exec(`DELETE FROM email_messages WHERE id = ?1`, id)
    }
    if (this.storage) this.storage.transactionSync(run)
    else run()
    return true
  }

  moveEmail(id: string, folderId: string): boolean {
    const folder = this.one<{ id: string }>(`SELECT id FROM email_folders WHERE id = ?1`, folderId)
    if (!folder) return false
    const message = this.one<{ id: string }>(
      `SELECT id FROM email_messages WHERE id = ?1 AND deleted_at IS NULL`,
      id,
    )
    if (!message) return false
    this.sql.exec(
      `UPDATE email_messages SET folder_id = ?1, deleted_at = NULL, updated_at = ?2 WHERE id = ?3`,
      folderId,
      Date.now(),
      id,
    )
    return true
  }

  batchOrganize(
    ids: string[],
    action: EmailBatchOrganizeAction,
    params: { tagId?: string; until?: number } = {},
  ): EmailBatchOrganizeResult {
    const unique = [...new Set(ids)]
    if (unique.length === 0 || unique.length > EMAIL_BATCH_ORGANIZE_MAX_MESSAGES) {
      return { updated: 0, failedIds: unique }
    }
    if ((action === 'tag' || action === 'untag') && (!params.tagId || !this.getTag(params.tagId))) {
      return { updated: 0, failedIds: unique }
    }
    const now = Date.now()
    const until = action === 'snooze' ? params.until : undefined
    if (action === 'snooze' && (
      until === undefined
      || !Number.isSafeInteger(until)
      || until <= now
      || until > now + EMAIL_SNOOZE_MAX_MS
    )) {
      return { updated: 0, failedIds: unique }
    }
    const run = (): EmailBatchOrganizeResult => {
      const failedIds: string[] = []
      let updated = 0
      for (const chunk of chunkIds(unique)) {
        const placeholders = chunk.map(() => '?').join(', ')
        const rows = this.rows<{ id: string; folder_id: string }>(
          `SELECT id, folder_id FROM email_messages WHERE id IN (${placeholders}) AND deleted_at IS NULL`,
          ...chunk,
        )
        const byId = new Map(rows.map((row) => [row.id, row]))
        if (action === 'tag') {
          for (const id of chunk) {
            if (!byId.has(id)) {
              failedIds.push(id)
              continue
            }
            this.sql.exec(
              `INSERT OR IGNORE INTO email_message_tags (message_id, tag_id, created_at) VALUES (?1, ?2, ?3)`,
              id,
              params.tagId,
              now,
            )
            updated += 1
          }
          continue
        }
        if (action === 'untag') {
          for (const id of chunk) {
            if (!byId.has(id)) {
              failedIds.push(id)
              continue
            }
            this.sql.exec(
              `DELETE FROM email_message_tags WHERE message_id = ?1 AND tag_id = ?2`,
              id,
              params.tagId,
            )
            updated += 1
          }
          continue
        }
        if (action === 'important' || action === 'unimportant') {
          const important = action === 'important' ? 1 : 0
          this.sql.exec(
            `UPDATE email_messages SET important = ?1, updated_at = ?2
              WHERE id IN (${placeholders}) AND deleted_at IS NULL`,
            important,
            now,
            ...chunk,
          )
          for (const id of chunk) {
            if (!byId.has(id)) {
              failedIds.push(id)
              continue
            }
            updated += 1
          }
          continue
        }
        const customFolders = new Set(
          this.rows<{ id: string }>(`SELECT id FROM email_folders WHERE is_deletable = 1`).map((row) => row.id),
        )
        for (const id of chunk) {
          const row = byId.get(id)
          const allowed = row !== undefined && (
            row.folder_id === 'inbox'
            || row.folder_id === 'archive'
            || customFolders.has(row.folder_id)
          )
          if (!allowed) {
            failedIds.push(id)
            continue
          }
          this.sql.exec(
            `UPDATE email_messages SET snoozed_until = ?1, updated_at = ?2
              WHERE id = ?3 AND deleted_at IS NULL`,
            until,
            now,
            id,
          )
          updated += 1
        }
      }
      return { updated, failedIds }
    }
    return this.storage ? this.storage.transactionSync(run) : run()
  }

  batchUpdate(ids: string[], action: EmailBatchAction, folderId?: string): EmailBatchResult {
    if (ids.length === 0 || ids.length > EMAIL_BATCH_MAX_MESSAGES) return { updated: 0 }
    const unique = [...new Set(ids)]
    let targetFolder: string | null = null
    if (action === 'move') {
      if (!folderId) return { updated: 0 }
      targetFolder = folderId
    } else if (action === 'archive') {
      targetFolder = 'archive'
    } else if (action === 'spam') {
      targetFolder = 'spam'
    } else if (action === 'notspam') {
      targetFolder = 'inbox'
    }
    if (targetFolder && !this.one<{ id: string }>(
      `SELECT id FROM email_folders WHERE id = ?1`,
      targetFolder,
    )) return { updated: 0 }
    const trackUndo = action === 'move' || action === 'archive' || action === 'trash'
      || action === 'spam' || action === 'notspam'
    const undoToken = trackUndo ? newId() : null
    const undoExpiresAt = Date.now() + EMAIL_UNDO_TTL_MS
    const run = (): EmailBatchResult => {
      const scope = action === 'restore' ? 'deleted_at IS NOT NULL' : 'deleted_at IS NULL'
      const now = Date.now()
      let updated = 0
      let recorded = 0
      for (const chunk of chunkIds(unique)) {
        const placeholders = chunk.map(() => '?').join(', ')
        const matched = this.rows<{
          id: string
          folder_id: string
          deleted_at: number | null
          deleted_folder_id: string | null
          snoozed_until: number | null
        }>(
          `SELECT id, folder_id, deleted_at, deleted_folder_id, snoozed_until
             FROM email_messages WHERE id IN (${placeholders}) AND ${scope}`,
          ...chunk,
        )
        if (matched.length === 0) continue
        if (undoToken) {
          for (const row of matched) {
            this.sql.exec(
              `INSERT OR REPLACE INTO email_undo_entries
                 (token, message_id, folder_id, deleted_at, deleted_folder_id, snoozed_until)
               VALUES (?1, ?2, ?3, ?4, ?5, ?6)`,
              undoToken,
              row.id,
              row.folder_id,
              row.deleted_at,
              row.deleted_folder_id,
              row.snoozed_until,
            )
          }
          recorded += matched.length
        }
        if (action === 'read' || action === 'unread') {
          this.sql.exec(
            `UPDATE email_messages SET read = ?, updated_at = ? WHERE id IN (${placeholders}) AND deleted_at IS NULL`,
            action === 'read' ? 1 : 0,
            now,
            ...chunk,
          )
        } else if (action === 'star' || action === 'unstar') {
          this.sql.exec(
            `UPDATE email_messages SET starred = ?, updated_at = ? WHERE id IN (${placeholders}) AND deleted_at IS NULL`,
            action === 'star' ? 1 : 0,
            now,
            ...chunk,
          )
        } else if (action === 'move' || action === 'archive' || action === 'spam' || action === 'notspam') {
          if (!targetFolder) return { updated: 0 }
          if (targetFolder === 'trash') {
            this.sql.exec(
              `UPDATE email_messages SET folder_id = 'trash', deleted_at = ?, deleted_folder_id = folder_id, snoozed_until = NULL, updated_at = ?
                WHERE id IN (${placeholders}) AND deleted_at IS NULL`,
              now,
              now,
              ...chunk,
            )
          } else {
            this.sql.exec(
              `UPDATE email_messages SET folder_id = ?, deleted_at = NULL, snoozed_until = NULL, updated_at = ?
                WHERE id IN (${placeholders}) AND deleted_at IS NULL`,
              targetFolder,
              now,
              ...chunk,
            )
          }
        } else if (action === 'trash') {
          this.sql.exec(
            `UPDATE email_messages SET folder_id = 'trash', deleted_at = ?, deleted_folder_id = folder_id, snoozed_until = NULL, updated_at = ?
              WHERE id IN (${placeholders}) AND deleted_at IS NULL`,
            now,
            now,
            ...chunk,
          )
        } else if (action === 'restore') {
          this.sql.exec(
            `UPDATE email_messages
                SET folder_id = CASE WHEN EXISTS (SELECT 1 FROM email_folders WHERE id = deleted_folder_id AND id != 'trash')
                  THEN deleted_folder_id ELSE 'inbox' END,
                    deleted_at = NULL, deleted_folder_id = NULL, snoozed_until = NULL, updated_at = ?
              WHERE id IN (${placeholders}) AND deleted_at IS NOT NULL`,
            now,
            ...chunk,
          )
        } else {
          return { updated: 0 }
        }
        updated += matched.length
      }
      if (undoToken && recorded > 0) {
        this.sql.exec(
          `INSERT INTO email_undo_operations (token, expires_at, created_at) VALUES (?1, ?2, ?3)`,
          undoToken,
          undoExpiresAt,
          now,
        )
        this.sql.exec(`DELETE FROM email_undo_entries WHERE token IN
          (SELECT token FROM email_undo_operations WHERE expires_at < ?1)`, now)
        this.sql.exec(`DELETE FROM email_undo_operations WHERE expires_at < ?1`, now)
        return { updated, undoToken }
      }
      return { updated }
    }
    return this.storage ? this.storage.transactionSync(run) : run()
  }

  undoBatch(tokens: readonly string[]): EmailUndoResult {
    const unique = [...new Set(tokens.filter(Boolean))]
    if (unique.length === 0) return { restored: 0 }
    const run = (): EmailUndoResult => {
      const now = Date.now()
      let restored = 0
      for (const token of unique) {
        const operation = this.one<{ expires_at: number }>(
          `SELECT expires_at FROM email_undo_operations WHERE token = ?1`,
          token,
        )
        if (!operation || operation.expires_at < now) continue
        const entries = this.rows<{
          message_id: string
          folder_id: string
          deleted_at: number | null
          deleted_folder_id: string | null
          snoozed_until: number | null
        }>(
          `SELECT message_id, folder_id, deleted_at, deleted_folder_id, snoozed_until
             FROM email_undo_entries WHERE token = ?1`,
          token,
        )
        for (const entry of entries) {
          const exists = this.one<{ id: string }>(`SELECT id FROM email_messages WHERE id = ?1`, entry.message_id)
          if (!exists) continue
          this.sql.exec(
            `UPDATE email_messages
                SET folder_id = CASE WHEN EXISTS (SELECT 1 FROM email_folders WHERE id = ?1)
                  THEN ?1 ELSE 'inbox' END,
                    deleted_at = ?2, deleted_folder_id = ?3, snoozed_until = ?4, updated_at = ?5
              WHERE id = ?6`,
            entry.folder_id,
            entry.deleted_at,
            entry.deleted_folder_id,
            entry.snoozed_until,
            now,
            entry.message_id,
          )
          restored += 1
        }
        this.sql.exec(`DELETE FROM email_undo_entries WHERE token = ?1`, token)
        this.sql.exec(`DELETE FROM email_undo_operations WHERE token = ?1`, token)
      }
      return { restored }
    }
    return this.storage ? this.storage.transactionSync(run) : run()
  }
}
