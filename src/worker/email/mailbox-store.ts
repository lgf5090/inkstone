import { newId } from '../lib/id'
import {
  EMAIL_AUTO_DRAFT_LEASE_MS,
  EMAIL_BATCH_MAX_MESSAGES,
  EMAIL_FOLLOW_UP_MAX_MS,
  EMAIL_FOLLOW_UP_WAKE_BATCH,
  EMAIL_PAGE_SIZE,
  EMAIL_MAX_PAGE_SIZE,
  EMAIL_SEND_RATE_LIMIT_DAY,
  EMAIL_SEND_RATE_LIMIT_HOUR,
  EMAIL_SEARCH_LIKE_MAX_BYTES,
  EMAIL_SNOOZE_MAX_MS,
  EMAIL_SNOOZE_WAKE_BATCH,
  EMAIL_SQLITE_MAX_IDS_PER_QUERY,
  EMAIL_THREAD_MAX_MESSAGES,
} from '@shared/email/model'
import { parseEmailSearchTerms } from '@shared/email/search'
import { utf8ByteLength } from '@shared/text-utils'
import { emailSnippet, normalizeSubject } from '@shared/email/format'
import type { EmailBatchAction, EmailFolderPatch, EmailMailboxStats, EmailTagPatch } from '@shared/email/model'
import {
  emailFolderDepthAllowed,
  emailFolderMoveAllowed,
  emailFolderNameTaken,
  type EmailFolderLike,
} from '@shared/email/folders'
import {
  EMAIL_FILTER_ACTION_TYPES,
  EMAIL_FILTER_MAX_RULES,
  isBlockableSenderAddress,
  parseEmailFilterActions,
  parseEmailFilterConditions,
  parseEmailFilterInput,
  type EmailFilterAction,
  type EmailFilterCondition,
  type EmailFilterInput,
  type EmailFilterMatchMode,
  type EmailFilterPatch,
} from '@shared/email/rules'
import { isValidEmailTagPath, normalizeEmailTagPath } from '@shared/email/tags'
import {
  EMAIL_SAVED_SEARCH_MAX,
  normalizeEmailSavedSearchName,
  normalizeEmailSavedSearchQuery,
  type EmailSavedSearchInput,
  type EmailSavedSearchPatch,
} from '@shared/email/searches'
import {
  EMAIL_TEMPLATE_MAX,
  parseEmailTemplateInput,
  type EmailTemplateInput,
  type EmailTemplatePatch,
} from '@shared/email/templates'
import { parseEmailSavedSearchInput } from '@shared/email/searches'
import type { SqlExec } from './mailbox-schema'

export interface EmailData {
  id: string
  subject: string
  sender: string
  recipient: string
  cc?: string | null
  bcc?: string | null
  date: number
  body: string
  bodySource?: string | null
  read?: boolean
  starred?: boolean
  important?: boolean
  muted?: boolean
  focused?: boolean
  followUpAt?: number | null
  inReplyTo?: string | null
  emailReferences?: string | null
  threadId?: string | null
  messageId?: string | null
  rawHeaders?: string | null
  deliveryStatus?: string | null
  deliveryError?: string | null
  providerMessageId?: string | null
  attachmentsSkipped?: boolean
  hasAttachment?: boolean
  size?: number
}

export interface EmailRow {
  id: string
  folder_id: string
  subject: string
  sender: string
  recipient: string
  cc: string | null
  bcc: string | null
  date: number
  received_at: number
  read: number
  starred: number
  important: number
  muted: number
  focused: number
  follow_up_at: number | null
  body: string
  body_source: string | null
  snippet: string
  in_reply_to: string | null
  email_references: string | null
  thread_id: string | null
  message_id: string | null
  raw_headers: string | null
  delivery_status: string | null
  delivery_error: string | null
  provider_message_id: string | null
  attachments_skipped: number
  has_attachment: number
  size: number
  deleted_at: number | null
  deleted_folder_id: string | null
  snoozed_until: number | null
  created_at: number
  updated_at: number
}

/** What one draft save did: the row it wrote, or why it wrote nothing. */
export type DraftSaveOutcome =
  | { ok: true; id: string; updatedAt: number }
  | { ok: false; reason: 'conflict' | 'failed' }

export interface FolderRow {
  id: string
  name: string
  is_deletable: number
  created_at: number
  parent_id: string | null
  color: string | null
  sort_order: number
  unread_count?: number
  total_count?: number
}

export interface TagRow {
  id: string
  name: string
  color: string | null
  created_at: number
  count?: number
}

export interface EmailFilterRow {
  id: string
  name: string
  enabled: number
  sort_order: number
  conditions_json: string
  actions_json: string
  created_at: number
}

export interface EmailFilterRecord {
  id: string
  name: string
  enabled: boolean
  sortOrder: number
  matchMode: EmailFilterMatchMode
  conditions: EmailFilterCondition[]
  actions: EmailFilterAction[]
  stopProcessing: boolean
  createdAt: number
}

export interface BlockedSenderRow {
  email_normalized: string
  created_at: number
}

export interface EmailTemplateRow {
  id: string
  name: string
  subject: string
  body: string
  created_at: number
  updated_at: number
}

export interface EmailSavedSearchRow {
  id: string
  name: string
  query: string
  created_at: number
}

export interface InboundRuleInput {
  sender: string
  senderAddress: string
  recipient: string
  cc: string | null
  bcc: string | null
  subject: string
  hasAttachment: boolean
  size: number
}

export interface InboundRulePlan {
  blocked: boolean
  folderId: string
  read: boolean
  starred: boolean
  trash: boolean
  tagPaths: string[]
}

export interface FolderRestoreData {
  id: string
  name: string
  isDeletable: boolean
  createdAt: number
  parentId: string | null
  color: string | null
  sortOrder: number
}

export interface TagRestoreData {
  id: string
  name: string
  color: string | null
  createdAt: number
}

export interface MessageTagRestoreData {
  messageId: string
  tagId: string
  createdAt: number
}

export type FilterRestoreData = Omit<EmailFilterRecord, 'matchMode' | 'stopProcessing'> & {
  matchMode?: EmailFilterMatchMode
  stopProcessing?: boolean
}

export interface BlockedSenderRestoreData {
  address: string
  createdAt: number
}

export interface TemplateRestoreData {
  id: string
  name: string
  subject: string
  body: string
  createdAt: number
  updatedAt: number
}

export interface SavedSearchRestoreData {
  id: string
  name: string
  query: string
  createdAt: number
}

export type FolderPatch = EmailFolderPatch

export type TagPatch = EmailTagPatch

export type MailboxStats = Omit<EmailMailboxStats, 'attachmentBytes'>

export interface EmailRestoreData extends EmailData {
  folderId: string
  receivedAt: number
  deletedAt: number | null
  deletedFolderId?: string | null
  snoozedUntil: number | null
  createdAt: number
  updatedAt: number
}

export interface ListOptions {
  folder?: string
  tag?: string
  threadId?: string
  important?: boolean
  muted?: boolean
  focused?: boolean
  followUp?: boolean
  snoozed?: boolean
  isRead?: boolean
  page?: number
  limit?: number
  sortColumn?: string
  sortDirection?: 'ASC' | 'DESC'
}

/** The columns free text and `-word` exclusions look at, in the order their bindings are pushed. */
const EMAIL_SEARCH_TEXT_COLUMNS: readonly string[] = [
  'e.subject',
  'e.body',
  'e.sender',
  'e.recipient',
  "COALESCE(e.cc, '')",
  "COALESCE(e.bcc, '')",
]

export interface SearchOptions {
  query?: string
  folder?: string
  tag?: string
  from?: string
  to?: string
  cc?: string
  subject?: string
  dateStart?: number
  dateEnd?: number
  isRead?: boolean
  isStarred?: boolean
  important?: boolean
  muted?: boolean
  focused?: boolean
  followUp?: boolean
  snoozed?: boolean
  hasAttachment?: boolean
  page?: number
  limit?: number
}

export interface OperationClaim {
  status: 'claimed' | 'duplicate' | 'conflict'
  messageId?: string
}

const SORT_COLUMNS: Record<string, string> = {
  id: 'id',
  subject: 'subject',
  sender: 'sender',
  recipient: 'recipient',
  date: 'date',
  read: 'read',
  starred: 'starred',
}

const EMAIL_LIST_COLUMNS = `id, folder_id, subject, sender, recipient, cc, bcc, date, received_at,
  read, starred, important, muted, focused, follow_up_at, in_reply_to, email_references, thread_id,
  message_id, delivery_status, delivery_error, provider_message_id, attachments_skipped, has_attachment,
  size, deleted_at, deleted_folder_id, snoozed_until, created_at, updated_at, snippet,
  '' AS body, NULL AS body_source, NULL AS raw_headers`

const EMAIL_SEARCH_COLUMNS = `e.id, e.folder_id, e.subject, e.sender, e.recipient, e.cc, e.bcc, e.date, e.received_at,
  e.read, e.starred, e.important, e.muted, e.focused, e.follow_up_at, e.in_reply_to, e.email_references, e.thread_id,
  e.message_id, e.delivery_status, e.delivery_error, e.provider_message_id, e.attachments_skipped, e.has_attachment,
  e.size, e.deleted_at, e.deleted_folder_id, e.snoozed_until, e.created_at, e.updated_at, e.snippet,
  '' AS body, NULL AS body_source, NULL AS raw_headers`

const NORMALIZED_SUBJECT_SQL = `LOWER(TRIM(
  REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(
    LOWER(subject),
    'aw: ', ''), 'wg: ', ''), 'réf: ', ''), 'sv: ', ''),
    're: ', ''), 'fwd: ', ''), 'fw: ', '')
))`

const TAG_SELECT = `SELECT t.id, t.name, t.color, t.created_at,
  (SELECT COUNT(*) FROM email_message_tags mt
     JOIN email_messages m ON m.id = mt.message_id AND m.deleted_at IS NULL
    WHERE mt.tag_id = t.id) AS count
  FROM email_tags t`

const DAY_MS = 24 * 60 * 60 * 1000

const STATS_DAY_COUNT = 7

function escapeLike(value: string): string {
  return value.replace(/[\\%_]/g, (char) => `\\${char}`)
}

/**
 * Escapes a search term for `LIKE`, stopping at the byte ceiling the mailbox's SQLite enforces on a
 * pattern (`%term%`), so a pasted paragraph searches its prefix instead of failing the query.
 */
function escapeLikeTerm(value: string, maxBytes = EMAIL_SEARCH_LIKE_MAX_BYTES - 2): string {
  let escaped = ''
  let bytes = 0
  for (const char of value) {
    const piece = escapeLike(char)
    const size = utf8ByteLength(piece)
    if (bytes + size > maxBytes) break
    escaped += piece
    bytes += size
  }
  return escaped
}

function chunkIds(ids: readonly string[]): string[][] {
  const chunks: string[][] = []
  for (let offset = 0; offset < ids.length; offset += EMAIL_SQLITE_MAX_IDS_PER_QUERY) {
    chunks.push(ids.slice(offset, offset + EMAIL_SQLITE_MAX_IDS_PER_QUERY))
  }
  return chunks
}

function pushFlagFilters(
  clauses: string[],
  bindings: unknown[],
  options: { important?: boolean; muted?: boolean; focused?: boolean; followUp?: boolean; isRead?: boolean },
  prefix = '',
): void {
  const column = (name: string): string => (prefix ? `${prefix}.${name}` : name)
  if (options.important !== undefined) {
    clauses.push(`${column('important')} = ?`)
    bindings.push(options.important ? 1 : 0)
  }
  if (options.muted !== undefined) {
    clauses.push(`${column('muted')} = ?`)
    bindings.push(options.muted ? 1 : 0)
  }
  if (options.focused !== undefined) {
    clauses.push(`${column('focused')} = ?`)
    bindings.push(options.focused ? 1 : 0)
  }
  if (options.followUp !== undefined) {
    clauses.push(options.followUp ? `${column('follow_up_at')} IS NOT NULL` : `${column('follow_up_at')} IS NULL`)
  }
  if (options.isRead !== undefined) {
    clauses.push(`${column('read')} = ?`)
    bindings.push(options.isRead ? 1 : 0)
  }
}

/**
 * A snoozed message is hidden from every ordinary view until its wake time.
 *
 * `snoozed: true` turns that around: it lists exactly the messages the wake cron
 * has not reached yet, which is what the Snoozed view reads.
 */
function pushSnoozeFilter(
  clauses: string[],
  bindings: unknown[],
  snoozed: boolean | undefined,
  prefix = '',
): void {
  const column = (name: string): string => (prefix ? `${prefix}.${name}` : name)
  clauses.push(snoozed
    ? `${column('snoozed_until')} IS NOT NULL AND ${column('snoozed_until')} > ?`
    : `(${column('snoozed_until')} IS NULL OR ${column('snoozed_until')} <= ?)`)
  bindings.push(Date.now())
}

interface StoredEmailFilterConditions {
  conditions: EmailFilterCondition[]
  matchMode: EmailFilterMatchMode
  stopProcessing: boolean
}

function parseStoredEmailFilterConditions(value: unknown): StoredEmailFilterConditions | null {
  if (!value || typeof value !== 'object') return null
  const raw = Array.isArray(value) ? { conditions: value } : value as Record<string, unknown>
  const matchMode = raw.matchMode
  const stopProcessing = raw.stopProcessing
  if (matchMode !== undefined && matchMode !== 'all' && matchMode !== 'any') return null
  if (stopProcessing !== undefined && typeof stopProcessing !== 'boolean') return null
  const conditions = parseEmailFilterConditions(raw.conditions)
  if (!conditions) return null
  return {
    conditions,
    matchMode: matchMode ?? 'all',
    stopProcessing: stopProcessing ?? false,
  }
}

function serializeEmailFilterConditions(
  conditions: readonly EmailFilterCondition[],
  matchMode: EmailFilterMatchMode = 'all',
  stopProcessing = false,
): string {
  return JSON.stringify({ conditions, matchMode, stopProcessing })
}

function emailFilterMatches(
  conditions: readonly EmailFilterCondition[],
  matchMode: EmailFilterMatchMode,
  input: InboundRuleInput,
): boolean {
  const sender = input.sender.toLowerCase()
  const recipients = `${input.recipient} ${input.cc ?? ''} ${input.bcc ?? ''}`.toLowerCase()
  const subject = input.subject.toLowerCase()
  const matches = (condition: EmailFilterCondition): boolean => {
    let matched: boolean
    switch (condition.field) {
      case 'fromContains':
        matched = sender.includes(condition.value.toLowerCase())
        break
      case 'toContains':
        matched = recipients.includes(condition.value.toLowerCase())
        break
      case 'subjectContains':
        matched = subject.includes(condition.value.toLowerCase())
        break
      case 'hasAttachment':
        matched = input.hasAttachment === condition.value
        break
      case 'minBytes':
        matched = input.size >= condition.value
        break
    }
    return condition.negate ? !matched : matched
  }
  return matchMode === 'any' ? conditions.some(matches) : conditions.every(matches)
}

function resolveFilterFolder(folders: readonly FolderRow[], reference: string): FolderRow | null {
  const byId = folders.find((folder) => folder.id === reference)
  if (byId) return byId
  const normalized = reference.toLowerCase()
  const named = folders.filter((folder) => folder.name.toLowerCase() === normalized)
  return named.length === 1 ? named[0]! : null
}

export class MailboxStore {
  constructor(
    private readonly sql: SqlExec,
    private readonly storage?: { transactionSync<T>(closure: () => T): T },
  ) {}

  private rows<T>(query: string, ...bindings: unknown[]): T[] {
    return [...this.sql.exec<T>(query, ...bindings)]
  }

  private one<T>(query: string, ...bindings: unknown[]): T | null {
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

  private folderRows(): FolderRow[] {
    return this.rows<FolderRow>(
      `SELECT id, name, is_deletable, parent_id, color, sort_order, created_at
         FROM email_folders ORDER BY created_at ASC, id ASC`,
    )
  }

  private folderRefs(): EmailFolderLike[] {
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
      email.rawHeaders ?? null,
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

  getEmails(options: ListOptions = {}): EmailRow[] {
    const page = Math.max(1, Math.trunc(options.page ?? 1))
    const limit = Math.min(Math.max(Math.trunc(options.limit ?? EMAIL_PAGE_SIZE), 1), EMAIL_MAX_PAGE_SIZE)
    const sortColumn = SORT_COLUMNS[options.sortColumn ?? 'date'] ?? 'date'
    const direction = options.sortDirection === 'ASC' ? 'ASC' : 'DESC'
    const clauses = ['deleted_at IS NULL']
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
    const clauses = ['deleted_at IS NULL']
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

  getEmail(id: string): EmailRow | null {
    return this.one<EmailRow>(`SELECT * FROM email_messages WHERE id = ?1 AND deleted_at IS NULL`, id)
  }

  getThreadEmails(threadId: string, limit = EMAIL_THREAD_MAX_MESSAGES): EmailRow[] {
    const capped = Math.max(1, Math.min(Math.trunc(limit) || EMAIL_THREAD_MAX_MESSAGES, EMAIL_MAX_PAGE_SIZE * 2))
    return this.rows<EmailRow>(
      `SELECT * FROM (
         SELECT * FROM email_messages
          WHERE thread_id = ?1 AND deleted_at IS NULL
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

  batchUpdate(ids: string[], action: EmailBatchAction, folderId?: string): { updated: number } {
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
    const run = (): { updated: number } => {
      const scope = action === 'restore' ? 'deleted_at IS NOT NULL' : 'deleted_at IS NULL'
      const now = Date.now()
      let updated = 0
      for (const chunk of chunkIds(unique)) {
        const placeholders = chunk.map(() => '?').join(', ')
        const matched = this.rows<{ id: string }>(
          `SELECT id FROM email_messages WHERE id IN (${placeholders}) AND ${scope}`,
          ...chunk,
        ).length
        if (matched === 0) continue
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
        updated += matched
      }
      return { updated }
    }
    return this.storage ? this.storage.transactionSync(run) : run()
  }

  listTags(): TagRow[] {
    return this.rows<TagRow>(`${TAG_SELECT} ORDER BY t.name COLLATE NOCASE ASC, t.id ASC`)
  }

  listMessageTags(): MessageTagRestoreData[] {
    return this.rows<MessageTagRestoreData>(
      `SELECT message_id AS messageId, tag_id AS tagId, created_at AS createdAt
         FROM email_message_tags ORDER BY created_at ASC, message_id ASC, tag_id ASC`,
    )
  }

  getTag(id: string): TagRow | null {
    return this.one<TagRow>(`${TAG_SELECT} WHERE t.id = ?1`, id)
  }

  findTagByPath(name: string): TagRow | null {
    return this.one<TagRow>(`${TAG_SELECT} WHERE t.name = ?1 COLLATE NOCASE`, name)
  }

  createTag(name: string, color: string | null = null): TagRow | null {
    const existing = this.one<{ id: string }>(`SELECT id FROM email_tags WHERE name = ?1 COLLATE NOCASE`, name)
    if (existing) return null
    const id = newId()
    this.sql.exec(
      `INSERT INTO email_tags (id, name, color, created_at) VALUES (?1, ?2, ?3, ?4)`,
      id,
      name,
      color,
      Date.now(),
    )
    return this.getTag(id)
  }

  updateTag(id: string, patch: TagPatch): TagRow | null {
    const existing = this.one<TagRow>(`SELECT id, name, color, created_at FROM email_tags WHERE id = ?1`, id)
    if (!existing) return null
    if (patch.name !== undefined) {
      const duplicate = this.one<{ id: string }>(
        `SELECT id FROM email_tags WHERE name = ?1 COLLATE NOCASE AND id != ?2`,
        patch.name,
        id,
      )
      if (duplicate) return null
    }
    const sets: string[] = []
    const bindings: unknown[] = []
    if (patch.name !== undefined) {
      sets.push('name = ?')
      bindings.push(patch.name)
    }
    if (patch.color !== undefined) {
      sets.push('color = ?')
      bindings.push(patch.color)
    }
    if (!sets.length) return this.getTag(id)
    bindings.push(id)
    this.sql.exec(`UPDATE email_tags SET ${sets.join(', ')} WHERE id = ?`, ...bindings)
    return this.getTag(id)
  }

  deleteTag(id: string): boolean {
    const existing = this.one<{ id: string }>(`SELECT id FROM email_tags WHERE id = ?1`, id)
    if (!existing) return false
    const run = () => {
      this.sql.exec(`DELETE FROM email_message_tags WHERE tag_id = ?1`, id)
      this.sql.exec(`DELETE FROM email_tags WHERE id = ?1`, id)
    }
    if (this.storage) this.storage.transactionSync(run)
    else run()
    return true
  }

  attachTag(messageId: string, tagId: string): boolean {
    const message = this.one<{ id: string }>(
      `SELECT id FROM email_messages WHERE id = ?1 AND deleted_at IS NULL`,
      messageId,
    )
    if (!message) return false
    const tag = this.one<{ id: string }>(`SELECT id FROM email_tags WHERE id = ?1`, tagId)
    if (!tag) return false
    this.sql.exec(
      `INSERT OR IGNORE INTO email_message_tags (message_id, tag_id, created_at) VALUES (?1, ?2, ?3)`,
      messageId,
      tagId,
      Date.now(),
    )
    return true
  }

  detachTag(messageId: string, tagId: string): boolean {
    const existing = this.one<{ message_id: string }>(
      `SELECT message_id FROM email_message_tags WHERE message_id = ?1 AND tag_id = ?2`,
      messageId,
      tagId,
    )
    if (!existing) return false
    this.sql.exec(
      `DELETE FROM email_message_tags WHERE message_id = ?1 AND tag_id = ?2`,
      messageId,
      tagId,
    )
    return true
  }

  private filterRecord(row: EmailFilterRow): EmailFilterRecord | null {
    let conditionsValue: unknown
    let actionsValue: unknown
    try {
      conditionsValue = JSON.parse(row.conditions_json)
      actionsValue = JSON.parse(row.actions_json)
    } catch (error) {
      console.warn('[inkstone] email filter JSON could not be read', row.id, error)
      return null
    }
    const storedConditions = parseStoredEmailFilterConditions(conditionsValue)
    const actions = parseEmailFilterActions(actionsValue)
    if (!storedConditions || !actions) {
      console.warn('[inkstone] email filter contents are not valid', row.id)
      return null
    }
    return {
      id: row.id,
      name: row.name,
      enabled: Boolean(row.enabled),
      sortOrder: Number(row.sort_order),
      matchMode: storedConditions.matchMode,
      conditions: storedConditions.conditions,
      actions,
      stopProcessing: storedConditions.stopProcessing,
      createdAt: Number(row.created_at),
    }
  }

  listFilters(): EmailFilterRecord[] {
    const records: EmailFilterRecord[] = []
    for (const row of this.rows<EmailFilterRow>(
      `SELECT * FROM email_filters ORDER BY sort_order ASC, created_at ASC, id ASC`,
    )) {
      const record = this.filterRecord(row)
      if (record) records.push(record)
    }
    return records
  }

  getFilter(id: string): EmailFilterRecord | null {
    const row = this.one<EmailFilterRow>(`SELECT * FROM email_filters WHERE id = ?1`, id)
    return row ? this.filterRecord(row) : null
  }

  createFilter(input: EmailFilterInput): EmailFilterRecord | null {
    const count = this.one<{ total: number }>(`SELECT COUNT(*) AS total FROM email_filters`)
    if (Number(count?.total ?? 0) >= EMAIL_FILTER_MAX_RULES) return null
    const next = this.one<{ next_order: number }>(
      `SELECT COALESCE(MAX(sort_order), -1) + 1 AS next_order FROM email_filters`,
    )
    const id = newId()
    this.sql.exec(
      `INSERT INTO email_filters (id, name, enabled, sort_order, conditions_json, actions_json, created_at)
       VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)`,
      id,
      input.name,
      input.enabled ? 1 : 0,
      Number(next?.next_order ?? 0),
      serializeEmailFilterConditions(input.conditions, input.matchMode, input.stopProcessing),
      JSON.stringify(input.actions),
      Date.now(),
    )
    return this.getFilter(id)
  }

  updateFilter(id: string, patch: EmailFilterPatch): EmailFilterRecord | null {
    const row = this.one<EmailFilterRow>(`SELECT * FROM email_filters WHERE id = ?1`, id)
    if (!row) return null
    const changesConditions = patch.conditions !== undefined
      || patch.matchMode !== undefined
      || patch.stopProcessing !== undefined
    const existing = changesConditions ? this.filterRecord(row) : null
    const sets: string[] = []
    const bindings: unknown[] = []
    if (patch.name !== undefined) {
      sets.push('name = ?')
      bindings.push(patch.name)
    }
    if (patch.enabled !== undefined) {
      sets.push('enabled = ?')
      bindings.push(patch.enabled ? 1 : 0)
    }
    if (changesConditions) {
      const conditions = patch.conditions ?? existing?.conditions
      if (!conditions) return null
      sets.push('conditions_json = ?')
      bindings.push(serializeEmailFilterConditions(
        conditions,
        patch.matchMode ?? existing?.matchMode,
        patch.stopProcessing ?? existing?.stopProcessing,
      ))
    }
    if (patch.actions !== undefined) {
      sets.push('actions_json = ?')
      bindings.push(JSON.stringify(patch.actions))
    }
    if (!sets.length) return this.getFilter(id)
    bindings.push(id)
    this.sql.exec(`UPDATE email_filters SET ${sets.join(', ')} WHERE id = ?`, ...bindings)
    return this.getFilter(id)
  }

  deleteFilter(id: string): boolean {
    const existing = this.one<{ id: string }>(`SELECT id FROM email_filters WHERE id = ?1`, id)
    if (!existing) return false
    this.sql.exec(`DELETE FROM email_filters WHERE id = ?1`, id)
    return true
  }

  listTemplates(): EmailTemplateRow[] {
    return this.rows<EmailTemplateRow>(
      `SELECT id, name, subject, body, created_at, updated_at FROM email_templates
        ORDER BY name COLLATE NOCASE ASC, id ASC`,
    )
  }

  countTemplates(): number {
    const row = this.one<{ total: number }>(`SELECT COUNT(*) AS total FROM email_templates`)
    return Number(row?.total ?? 0)
  }

  getTemplate(id: string): EmailTemplateRow | null {
    return this.one<EmailTemplateRow>(
      `SELECT id, name, subject, body, created_at, updated_at FROM email_templates WHERE id = ?1`,
      id,
    )
  }

  createTemplate(input: EmailTemplateInput): EmailTemplateRow | null {
    if (this.countTemplates() >= EMAIL_TEMPLATE_MAX) return null
    if (this.one<{ id: string }>(`SELECT id FROM email_templates WHERE name = ?1 COLLATE NOCASE`, input.name)) {
      return null
    }
    const id = newId()
    const now = Date.now()
    this.sql.exec(
      `INSERT INTO email_templates (id, name, subject, body, created_at, updated_at)
       VALUES (?1, ?2, ?3, ?4, ?5, ?5)`,
      id,
      input.name,
      input.subject,
      input.body,
      now,
    )
    return this.getTemplate(id)
  }

  updateTemplate(id: string, patch: EmailTemplatePatch): EmailTemplateRow | null {
    const existing = this.one<{ id: string }>(`SELECT id FROM email_templates WHERE id = ?1`, id)
    if (!existing) return null
    if (patch.name !== undefined) {
      const duplicate = this.one<{ id: string }>(
        `SELECT id FROM email_templates WHERE name = ?1 COLLATE NOCASE AND id != ?2`,
        patch.name,
        id,
      )
      if (duplicate) return null
    }
    const sets: string[] = []
    const bindings: unknown[] = []
    if (patch.name !== undefined) {
      sets.push('name = ?')
      bindings.push(patch.name)
    }
    if (patch.subject !== undefined) {
      sets.push('subject = ?')
      bindings.push(patch.subject)
    }
    if (patch.body !== undefined) {
      sets.push('body = ?')
      bindings.push(patch.body)
    }
    if (!sets.length) return this.getTemplate(id)
    sets.push('updated_at = ?')
    bindings.push(Date.now(), id)
    this.sql.exec(`UPDATE email_templates SET ${sets.join(', ')} WHERE id = ?`, ...bindings)
    return this.getTemplate(id)
  }

  deleteTemplate(id: string): boolean {
    if (!this.one<{ id: string }>(`SELECT id FROM email_templates WHERE id = ?1`, id)) return false
    this.sql.exec(`DELETE FROM email_templates WHERE id = ?1`, id)
    return true
  }

  listSavedSearches(): EmailSavedSearchRow[] {
    return this.rows<EmailSavedSearchRow>(
      `SELECT id, name, query, created_at FROM email_saved_searches
        ORDER BY created_at ASC, id ASC`,
    )
  }

  countSavedSearches(): number {
    const row = this.one<{ total: number }>(`SELECT COUNT(*) AS total FROM email_saved_searches`)
    return Number(row?.total ?? 0)
  }

  getSavedSearch(id: string): EmailSavedSearchRow | null {
    return this.one<EmailSavedSearchRow>(
      `SELECT id, name, query, created_at FROM email_saved_searches WHERE id = ?1`,
      id,
    )
  }

  createSavedSearch(input: EmailSavedSearchInput): EmailSavedSearchRow | null {
    const name = normalizeEmailSavedSearchName(input.name)
    const query = normalizeEmailSavedSearchQuery(input.query)
    if (!name || !query) return null
    if (this.countSavedSearches() >= EMAIL_SAVED_SEARCH_MAX) return null
    if (this.one<{ id: string }>(`SELECT id FROM email_saved_searches WHERE name = ?1 COLLATE NOCASE`, name)) {
      return null
    }
    const id = newId()
    this.sql.exec(
      `INSERT INTO email_saved_searches (id, name, query, created_at) VALUES (?1, ?2, ?3, ?4)`,
      id,
      name,
      query,
      Date.now(),
    )
    return this.getSavedSearch(id)
  }

  updateSavedSearch(id: string, patch: EmailSavedSearchPatch): EmailSavedSearchRow | null {
    if (!this.one<{ id: string }>(`SELECT id FROM email_saved_searches WHERE id = ?1`, id)) return null
    const sets: string[] = []
    const bindings: unknown[] = []
    if (patch.name !== undefined) {
      const name = normalizeEmailSavedSearchName(patch.name)
      if (!name) return null
      const duplicate = this.one<{ id: string }>(
        `SELECT id FROM email_saved_searches WHERE name = ?1 COLLATE NOCASE AND id != ?2`,
        name,
        id,
      )
      if (duplicate) return null
      sets.push('name = ?')
      bindings.push(name)
    }
    if (patch.query !== undefined) {
      const query = normalizeEmailSavedSearchQuery(patch.query)
      if (!query) return null
      sets.push('query = ?')
      bindings.push(query)
    }
    if (!sets.length) return this.getSavedSearch(id)
    bindings.push(id)
    this.sql.exec(`UPDATE email_saved_searches SET ${sets.join(', ')} WHERE id = ?`, ...bindings)
    return this.getSavedSearch(id)
  }

  deleteSavedSearch(id: string): boolean {
    if (!this.one<{ id: string }>(`SELECT id FROM email_saved_searches WHERE id = ?1`, id)) return false
    this.sql.exec(`DELETE FROM email_saved_searches WHERE id = ?1`, id)
    return true
  }

  listBlockedSenders(): BlockedSenderRow[] {
    return this.rows<BlockedSenderRow>(
      `SELECT email_normalized, created_at FROM email_blocked_senders
        ORDER BY created_at DESC, email_normalized ASC`,
    )
  }

  getBlockedSender(address: string): BlockedSenderRow | null {
    const normalized = address.trim().toLowerCase()
    if (!normalized) return null
    return this.one<BlockedSenderRow>(
      `SELECT email_normalized, created_at FROM email_blocked_senders WHERE email_normalized = ?1`,
      normalized,
    )
  }

  addBlockedSender(address: string): BlockedSenderRow | null {
    const normalized = address.trim().toLowerCase()
    if (!normalized) return null
    this.sql.exec(
      `INSERT OR IGNORE INTO email_blocked_senders (email_normalized, created_at) VALUES (?1, ?2)`,
      normalized,
      Date.now(),
    )
    return this.getBlockedSender(normalized)
  }

  removeBlockedSender(address: string): boolean {
    const normalized = address.trim().toLowerCase()
    if (!normalized) return false
    if (!this.getBlockedSender(normalized)) return false
    this.sql.exec(`DELETE FROM email_blocked_senders WHERE email_normalized = ?1`, normalized)
    return true
  }

  isBlockedSender(address: string): boolean {
    const normalized = address.trim().toLowerCase()
    if (!normalized) return false
    return Boolean(this.one<{ email_normalized: string }>(
      `SELECT email_normalized FROM email_blocked_senders WHERE email_normalized = ?1`,
      normalized,
    ))
  }

  evaluateInboundRules(input: InboundRuleInput): InboundRulePlan {
    if (input.senderAddress && this.isBlockedSender(input.senderAddress)) {
      return { blocked: true, folderId: 'spam', read: true, starred: false, trash: false, tagPaths: [] }
    }
    const folders = this.folderRows()
    let folderId = 'inbox'
    let read = false
    let starred = false
    let trash = false
    const tagPaths: string[] = []
    for (const filter of this.listFilters()) {
      if (!filter.enabled || !emailFilterMatches(filter.conditions, filter.matchMode ?? 'all', input)) continue
      for (const type of EMAIL_FILTER_ACTION_TYPES) {
        for (const action of filter.actions) {
          if (action.type !== type) continue
          if (action.type === 'moveTo') {
            const target = resolveFilterFolder(folders, action.folder)
            if (!target) {
              console.warn('[inkstone] email filter move target was not found', filter.id, action.folder)
              continue
            }
            folderId = target.id
            if (target.id === 'trash') trash = true
          } else if (action.type === 'addTag') {
            if (!tagPaths.some((path) => path.toLowerCase() === action.tag.toLowerCase())) {
              tagPaths.push(action.tag)
            }
          } else if (action.type === 'markRead') {
            read = true
          } else if (action.type === 'star') {
            starred = true
          } else if (action.type === 'trash') {
            trash = true
          }
        }
      }
      if (filter.stopProcessing) break
    }
    return { blocked: false, folderId, read, starred, trash, tagPaths }
  }

  attachTagPaths(messageId: string, paths: readonly string[]): string[] {
    const applied: string[] = []
    for (const path of paths) {
      const normalized = normalizeEmailTagPath(path)
      if (!isValidEmailTagPath(normalized)) {
        console.warn('[inkstone] email filter tag path is not valid', path)
        continue
      }
      let tag = this.findTagByPath(normalized)
      if (!tag) tag = this.createTag(normalized, null)
      if (!tag) tag = this.findTagByPath(normalized)
      if (!tag) {
        console.warn('[inkstone] email filter tag could not be created', normalized)
        continue
      }
      if (!this.attachTag(messageId, tag.id)) {
        console.warn('[inkstone] email filter tag could not be attached', messageId, normalized)
        continue
      }
      applied.push(tag.name)
    }
    return applied
  }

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

  private buildSearch(options: SearchOptions): { where: string; bindings: unknown[] } {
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
      clauses.push(`e.date <= ?`)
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
      email.rawHeaders ?? null,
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
    this.sql.exec(
      `UPDATE email_messages SET delivery_status = ?1, delivery_error = ?2,
         provider_message_id = COALESCE(?3, provider_message_id), updated_at = ?4 WHERE id = ?5`,
      status,
      error,
      providerMessageId,
      Date.now(),
      id,
    )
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

  private dailyCounts(condition: string, start: number, end: number, now: number): { date: string; count: number }[] {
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
    for (const table of ['email_message_tags', 'email_tags', 'email_messages', 'email_folders', 'email_inbound_claims', 'email_operations', 'email_filters', 'email_blocked_senders', 'email_templates', 'email_saved_searches']) {
      this.sql.exec(`DELETE FROM ${table}`)
    }
  }
}
