/** Mailbox rows, write inputs, filters and restore contracts. */
import type { EmailFolderPatch, EmailMailboxStats, EmailMatchResult, EmailSearchExclusion, EmailTagPatch } from '@shared/email/model'
import { type EmailFilterAction, type EmailFilterCondition, type EmailFilterMatchMode } from '@shared/email/rules'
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
  /** List only rows parked in Trash (`deleted_at IS NOT NULL`). */
  deletedOnly?: boolean
  /** Include trashed rows alongside normal rows; never enables Trash-only queries. */
  includeDeleted?: boolean
}

/** The columns free text and `-word` exclusions look at, in the order their bindings are pushed. */
export const EMAIL_SEARCH_TEXT_COLUMNS: readonly string[] = [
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
  exclude?: EmailSearchExclusion[]
  page?: number
  limit?: number
}

export interface OperationClaim {
  status: 'claimed' | 'duplicate' | 'conflict'
  messageId?: string
}

export const SORT_COLUMNS: Record<string, string> = {
  id: 'id',
  subject: 'subject',
  sender: 'sender',
  recipient: 'recipient',
  date: 'date',
  read: 'read',
  starred: 'starred',
}

export const EMAIL_LIST_COLUMNS = `id, folder_id, subject, sender, recipient, cc, bcc, date, received_at,
  read, starred, important, muted, focused, follow_up_at, in_reply_to, email_references, thread_id,
  message_id, delivery_status, delivery_error, provider_message_id, attachments_skipped, has_attachment,
  size, deleted_at, deleted_folder_id, snoozed_until, created_at, updated_at, snippet,
  '' AS body, NULL AS body_source, NULL AS raw_headers`

export const EMAIL_SEARCH_COLUMNS = `e.id, e.folder_id, e.subject, e.sender, e.recipient, e.cc, e.bcc, e.date, e.received_at,
  e.read, e.starred, e.important, e.muted, e.focused, e.follow_up_at, e.in_reply_to, e.email_references, e.thread_id,
  e.message_id, e.delivery_status, e.delivery_error, e.provider_message_id, e.attachments_skipped, e.has_attachment,
  e.size, e.deleted_at, e.deleted_folder_id, e.snoozed_until, e.created_at, e.updated_at, e.snippet,
  '' AS body, NULL AS body_source, NULL AS raw_headers`

export const NORMALIZED_SUBJECT_SQL = `LOWER(TRIM(
  REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(
    LOWER(subject),
    'aw: ', ''), 'wg: ', ''), 'réf: ', ''), 'sv: ', ''),
    're: ', ''), 'fwd: ', ''), 'fw: ', '')
))`

export const TAG_SELECT = `SELECT t.id, t.name, t.color, t.created_at,
  (SELECT COUNT(*) FROM email_message_tags mt
     JOIN email_messages m ON m.id = mt.message_id AND m.deleted_at IS NULL
    WHERE mt.tag_id = t.id) AS count
  FROM email_tags t`

export const DAY_MS = 24 * 60 * 60 * 1000
