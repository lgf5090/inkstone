import { LIMITS } from '@shared/constants'

export const EMAIL_SUBJECT_MAX_CHARS = 1000
export const EMAIL_BODY_MAX_BYTES = 1024 * 1024
export const EMAIL_INBOUND_MAX_BYTES = 25 * 1024 * 1024
export const EMAIL_EXPORT_MAX_MESSAGES = 20_000
export const EMAIL_EXPORT_MAX_BYTES = 32 * 1024 * 1024
export const EMAIL_ATTACHMENT_MAX_BYTES = 25 * 1024 * 1024
/** Every attachment of one message together; providers refuse more than this per send. */
export const EMAIL_ATTACHMENT_TOTAL_MAX_BYTES = 50 * 1024 * 1024
export const EMAIL_ATTACHMENT_QUOTA_BYTES = LIMITS.attachmentQuotaBytes
export const EMAIL_RECIPIENTS_MAX = 50
export const EMAIL_ACCOUNT_SETTINGS_MAX_BYTES = 64 * 1024
export const EMAIL_TRASH_RETENTION_DAYS = 30
export const EMAIL_AUTO_DRAFT_MAX_ATTEMPTS = 3
export const EMAIL_AUTO_DRAFT_LEASE_MS = 10 * 60 * 1000
export const EMAIL_SEND_RATE_LIMIT_HOUR = 20
export const EMAIL_SEND_RATE_LIMIT_DAY = 100
export const EMAIL_ATTACHMENT_R2_PREFIX = 'mail'
export const EMAIL_PAGE_SIZE = 25
export const EMAIL_MAX_PAGE_SIZE = 100
export const EMAIL_THREAD_MAX_MESSAGES = 50
export const EMAIL_SQLITE_MAX_IDS_PER_QUERY = 90
export const EMAIL_SEARCH_LIKE_MAX_BYTES = 50
export const EMAIL_BATCH_MAX_MESSAGES = 100
export const EMAIL_MATCH_MAX_MESSAGES = 500
export const EMAIL_SNOOZE_MAX_MS = 365 * 24 * 60 * 60 * 1000
export const EMAIL_SNOOZE_WAKE_BATCH = 200
export const EMAIL_FOLLOW_UP_MAX_MS = 365 * 24 * 60 * 60 * 1000
export const EMAIL_FOLLOW_UP_WAKE_BATCH = 200
export const EMAIL_SCHEDULE_MAX_MS = 365 * 24 * 60 * 60 * 1000
export const EMAIL_SCHEDULE_MAX_ATTEMPTS = 3
export const EMAIL_SCHEDULE_RETRY_MS = 5 * 60 * 1000
export const EMAIL_SCHEDULE_LEASE_MS = 10 * 60 * 1000
export const EMAIL_SCHEDULE_OPERATION_MAX_CHARS = 200
export const EMAIL_SIGNATURES_MAX = 8
export const EMAIL_REMOTE_IMAGE_SENDERS_MAX = 100
export const EMAIL_SIGNATURE_NAME_MAX_CHARS = 60
export const EMAIL_SIGNATURE_TEXT_MAX_CHARS = 4000
export const EMAIL_LEGACY_SIGNATURE_ID = 'legacy'
export const EMAIL_VACATION_SUBJECT_MAX_CHARS = 200
export const EMAIL_VACATION_BODY_MAX_CHARS = 4000
export const EMAIL_VACATION_AUTO_SUBJECT_PREFIX = 'Auto:'

export const EMAIL_BATCH_ACTIONS = [
  'read',
  'unread',
  'star',
  'unstar',
  'move',
  'archive',
  'trash',
  'spam',
  'notspam',
  'restore',
] as const

export type EmailBatchAction = (typeof EMAIL_BATCH_ACTIONS)[number]

export interface EmailBatchInput {
  ids: string[]
  action: EmailBatchAction
  folderId?: string
}

export interface EmailBatchResult {
  updated: number
  /** Opaque server record that can atomically put the moved messages back. */
  undoToken?: string
}

export const EMAIL_BATCH_ORGANIZE_ACTIONS = ['tag', 'untag', 'important', 'unimportant', 'snooze'] as const

export type EmailBatchOrganizeAction = (typeof EMAIL_BATCH_ORGANIZE_ACTIONS)[number]

export const EMAIL_BATCH_ORGANIZE_MAX_MESSAGES = 500

export interface EmailBatchOrganizeInput {
  ids: string[]
  action: EmailBatchOrganizeAction
  tagId?: string
  until?: string | number
}

export interface EmailBatchOrganizeResult {
  updated: number
  /** Ids that could not be changed (missing, ineligible, or rejected); safe to retry. */
  failedIds: string[]
}

export interface EmailUndoInput {
  tokens: string[]
}

export interface EmailUndoResult {
  restored: number
}

export type EmailMatchReadFilter = 'all' | 'unread' | 'read'
export type EmailMatchFocusFilter = 'all' | 'focused' | 'other'

/** The exact list query a cross-page selection resolves against; it mirrors the visible list filters. */
export interface EmailMatchScope {
  mode: 'folder' | 'search'
  folderId?: string | null
  query?: string
  readFilter?: EmailMatchReadFilter
  focusFilter?: EmailMatchFocusFilter
  threaded?: boolean
}

export interface EmailMatchInput {
  scope: EmailMatchScope
  limit?: number
}

export interface EmailMatchResult {
  ids: string[]
  totalCount: number
  capped: boolean
}

export interface EmailSnoozeResult {
  id: string
  snoozedUntil: string
}

export const EMAIL_ATTACHMENT_CATEGORIES = [
  'images',
  'docs',
  'audio',
  'video',
  'archives',
  'code',
  'other',
] as const

export type EmailAttachmentCategory = (typeof EMAIL_ATTACHMENT_CATEGORIES)[number]

export const EMAIL_SYSTEM_FOLDERS = ['inbox', 'sent', 'draft', 'archive', 'trash', 'spam'] as const

export type EmailSystemFolder = (typeof EMAIL_SYSTEM_FOLDERS)[number]

export const EMAIL_SIDEBAR_FOLDERS: readonly EmailSystemFolder[] = ['inbox', 'sent', 'draft', 'archive', 'spam', 'trash']

export const EMAIL_FOLDER_SEED_NAMES: Record<EmailSystemFolder, string> = {
  inbox: 'Inbox',
  sent: 'Sent',
  draft: 'Drafts',
  archive: 'Archive',
  trash: 'Trash',
  spam: 'Spam',
}

export type EmailDeliveryStatus = 'pending' | 'sent' | 'failed' | 'unknown'

export type EmailAutoDraftStatus = 'queued' | 'running' | 'done' | 'skipped' | 'failed'

export type EmailAutoDraftReason =
  | 'no_model'
  | 'injection'
  | 'rate_limited'
  | 'model_error'
  | 'no_body'
  | 'duplicate'
  | 'scanner_unavailable'
  | 'account_missing'
  | 'message_missing'
  | 'disabled'
  | 'invalid_output'

export interface EmailSignatureSettings {
  enabled: boolean
  text: string
}

export interface EmailSignature {
  id: string
  name: string
  text: string
  enabled?: boolean
}

export interface EmailVacationSettings {
  enabled: boolean
  start: number | null
  end: number | null
  subject: string
  body: string
}

export interface EmailRemoteImageSettings {
  /** Senders whose remote images load without asking again. */
  senders: string[]
}

/** What opening a message does to its read flag. */
export type EmailReadOnOpen = 'never' | 'message' | 'thread'

export interface EmailInboxSettings {
  /** Group the list by conversation instead of listing every message. */
  threadView: boolean
  readOnOpen: EmailReadOnOpen
  /** Seconds the undo toast holds a send back; 0 sends without the undo window. */
  undoSeconds: number
  /** Days a message may sit in the trash before the sweep purges it. */
  trashRetentionDays: number
  /** Whether the mailbox's single-key shortcuts are active. */
  shortcuts: boolean
}

export const EMAIL_UNDO_SECONDS_MAX = 30
export const EMAIL_TRASH_RETENTION_MIN_DAYS = 7
export const EMAIL_TRASH_RETENTION_MAX_DAYS = 90

export const EMAIL_INBOX_DEFAULTS: EmailInboxSettings = {
  threadView: true,
  readOnOpen: 'thread',
  undoSeconds: 9,
  trashRetentionDays: EMAIL_TRASH_RETENTION_DAYS,
  shortcuts: true,
}

function clampInteger(value: unknown, min: number, max: number, fallback: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback
  return Math.min(max, Math.max(min, Math.trunc(value)))
}

export function normalizeEmailInbox(settings?: EmailAccountSettings | null): EmailInboxSettings {
  const stored: unknown = settings?.inbox
  if (!stored || typeof stored !== 'object' || Array.isArray(stored)) return { ...EMAIL_INBOX_DEFAULTS }
  const raw = stored as Record<string, unknown>
  const readOnOpen: EmailReadOnOpen = raw.readOnOpen === 'never' || raw.readOnOpen === 'message' || raw.readOnOpen === 'thread'
    ? raw.readOnOpen
    : EMAIL_INBOX_DEFAULTS.readOnOpen
  return {
    threadView: typeof raw.threadView === 'boolean' ? raw.threadView : EMAIL_INBOX_DEFAULTS.threadView,
    readOnOpen,
    undoSeconds: clampInteger(raw.undoSeconds, 0, EMAIL_UNDO_SECONDS_MAX, EMAIL_INBOX_DEFAULTS.undoSeconds),
    trashRetentionDays: clampInteger(
      raw.trashRetentionDays,
      EMAIL_TRASH_RETENTION_MIN_DAYS,
      EMAIL_TRASH_RETENTION_MAX_DAYS,
      EMAIL_INBOX_DEFAULTS.trashRetentionDays,
    ),
    shortcuts: typeof raw.shortcuts === 'boolean' ? raw.shortcuts : EMAIL_INBOX_DEFAULTS.shortcuts,
  }
}

export interface EmailAccountSettings {
  signature?: EmailSignatureSettings
  signatures?: EmailSignature[]
  defaultSignatureId?: string
  agentSystemPrompt?: string
  autoDraft?: boolean
  vacation?: EmailVacationSettings
  focusedInbox?: boolean
  replyTo?: string
  remoteImages?: EmailRemoteImageSettings
  inbox?: EmailInboxSettings
}

export function normalizeEmailRemoteImages(settings?: EmailAccountSettings | null): EmailRemoteImageSettings {
  const stored = settings?.remoteImages
  const senders = Array.isArray(stored?.senders)
    ? [...new Set(stored.senders
      .filter((value): value is string => typeof value === 'string')
      .map((value) => value.trim().toLowerCase())
      .filter(Boolean))]
      .slice(0, EMAIL_REMOTE_IMAGE_SENDERS_MAX)
    : []
  return { senders }
}

export interface EmailSignatureSelection {
  signatures: EmailSignature[]
  defaultId: string | null
}

export function normalizeEmailSignatures(settings?: EmailAccountSettings | null): EmailSignatureSelection {
  const stored = settings?.signatures
  const signatures: EmailSignature[] = Array.isArray(stored)
    ? stored.map((signature) => ({
        id: signature.id,
        name: signature.name,
        text: signature.text,
        enabled: signature.enabled !== false,
      }))
    : settings?.signature && settings.signature.text.trim()
      ? [{
          id: EMAIL_LEGACY_SIGNATURE_ID,
          name: '',
          text: settings.signature.text,
          enabled: settings.signature.enabled,
        }]
      : []
  const requested = settings?.defaultSignatureId
  const explicit = signatures.find((signature) => signature.id === requested && signature.enabled)
  const fallback = signatures.find((signature) => signature.enabled) ?? signatures[0] ?? null
  return { signatures, defaultId: explicit?.id ?? fallback?.id ?? null }
}

function vacationTimestamp(value: unknown): number | null {
  if (value === undefined || value === null) return null
  if (typeof value === 'number') {
    return Number.isFinite(value) && value >= 0 ? Math.trunc(value) : null
  }
  if (typeof value === 'string') {
    const text = value.trim()
    if (!text) return null
    const time = Date.parse(text)
    return Number.isFinite(time) && time >= 0 ? time : null
  }
  return null
}

export function normalizeEmailVacation(settings?: EmailAccountSettings | null): EmailVacationSettings {
  const defaults: EmailVacationSettings = { enabled: false, start: null, end: null, subject: '', body: '' }
  const stored: unknown = settings?.vacation
  if (!stored || typeof stored !== 'object' || Array.isArray(stored)) return defaults
  const raw = stored as Record<string, unknown>
  if (typeof raw.enabled !== 'boolean' || typeof raw.subject !== 'string' || typeof raw.body !== 'string') {
    return defaults
  }
  const start = vacationTimestamp(raw.start)
  const end = vacationTimestamp(raw.end)
  if ((raw.start !== undefined && raw.start !== null && start === null)
    || (raw.end !== undefined && raw.end !== null && end === null)) {
    return defaults
  }
  if (start !== null && end !== null && start > end) return defaults
  return {
    enabled: raw.enabled,
    start,
    end,
    subject: raw.subject.slice(0, EMAIL_VACATION_SUBJECT_MAX_CHARS),
    body: raw.body.slice(0, EMAIL_VACATION_BODY_MAX_CHARS),
  }
}

export interface EmailAccount {
  id: string
  address: string
  displayName: string
  settings: EmailAccountSettings
  createdAt: string
  updatedAt: string
}

export interface EmailFolder {
  id: string
  name: string
  isDeletable: boolean
  unreadCount: number
  totalCount: number
  parentId: string | null
  color: string | null
  sortOrder: number
}

export interface EmailFolderInput {
  name: string
  parentId?: string | null
  color?: string | null
}

export interface EmailFolderPatch {
  name?: string
  parentId?: string | null
  color?: string | null
  sortOrder?: number
}

export interface EmailTag {
  id: string
  name: string
  color: string | null
  count: number
}

export interface EmailTagInput {
  name: string
  color?: string | null
}

export interface EmailTagPatch {
  name?: string
  color?: string | null
}

export interface EmailMessageTagInput {
  tagId?: string
  path?: string
}

export interface EmailFolderStats {
  folderId: string
  total: number
  read: number
  unread: number
  starred: number
  withAttachments: number
}

export interface EmailDailyCount {
  date: string
  count: number
}

export interface EmailMailboxStats {
  total: number
  read: number
  unread: number
  starred: number
  withAttachments: number
  sent: number
  draft: number
  trash: number
  attachmentBytes: number
  folders: EmailFolderStats[]
  receivedLast7Days: EmailDailyCount[]
  sentLast7Days: EmailDailyCount[]
}

export interface EmailAttachment {
  id: string
  filename: string
  mime: string
  size: number
  width: number | null
  height: number | null
  contentId: string | null
  disposition: string | null
  url: string
  createdAt: string
}

export interface EmailSummary {
  id: string
  folderId: string
  subject: string
  sender: string
  recipient: string
  cc: string | null
  bcc: string | null
  date: string
  read: boolean
  starred: boolean
  important?: boolean
  muted?: boolean
  focused?: boolean
  followUpAt?: string | null
  snoozedUntil?: string | null
  threadId: string | null
  threadCount?: number
  threadUnreadCount?: number
  participants?: string
  needsReply?: boolean
  hasDraft?: boolean
  hasAttachment?: boolean
  snippet?: string | null
  deliveryStatus?: EmailDeliveryStatus | null
  /** Set when the message is parked in Trash. */
  deletedAt?: string | null
}

export interface EmailMessage extends EmailSummary {
  body: string
  bodySource: string | null
  /** The row's write time, the token a draft save compares before it overwrites another device. */
  updatedAt?: number
  inReplyTo: string | null
  references: string[]
  messageId: string | null
  rawHeaders: { key: string; value: string }[]
  attachments: EmailAttachment[]
  deliveryError?: string | null
  attachmentsSkipped?: boolean
}

export interface EmailListResponse {
  emails: EmailSummary[]
  totalCount: number
}

export interface EmailDraftAttachmentRef {
  id: string
  /** The attachment's createdAt version; omitted only by older clients. */
  version?: string
}

export interface EmailDraftInput {
  to: string
  cc?: string
  bcc?: string
  subject: string
  body: string
  bodyHtml: string
  inReplyTo?: string
  threadId?: string
  draftId?: string
  /**
   * The `updatedAt` this save was written against.
   *
   * Present, the save refuses to overwrite a draft another device wrote since; absent, it is the
   * unconditional write the agent and import paths have always made.
   */
  expectedUpdatedAt?: number | null
  /** The attachment set this save was typed on; a mismatch is answered like a stale draft. */
  expectedAttachments?: EmailDraftAttachmentRef[]
}

export interface EmailSendInput extends EmailDraftInput {
  attachmentIds?: string[]
  operationId: string
}

export interface EmailSendResult {
  id: string
  status: EmailDeliveryStatus
  messageId?: string
  error?: string
}

export type EmailScheduledSendStatus = 'queued' | 'running' | 'sent' | 'failed' | 'cancelled'

export interface EmailScheduledSend {
  id: string
  accountId: string
  draftId: string
  /** The subject the snapshot will send, so a list of jobs is readable instead of a row of ids. */
  subject: string
  /** The snapshot's recipients, already joined for display. */
  recipients: string
  sendAt: string
  status: EmailScheduledSendStatus
  attempts: number
  lastError: string | null
  createdAt: string
  updatedAt: string
}

export interface EmailScheduledSendInput {
  sendAt: string | number
  operationId?: string
}

export type EmailScheduledSendState = 'cancelled' | 'sending' | 'sent' | 'failed' | 'unknown'

export interface EmailScheduledSendStateResult {
  jobId: string
  status: EmailScheduledSendState
  attempts: number
  lastError: string | null
  changed?: boolean
}

export interface EmailConfig {
  domains: string[]
  addresses: string[]
  attachmentsAvailable: boolean
  sendingAvailable: boolean
  autoDraftAvailable: boolean
  canCreate: boolean
  /** The account's IANA time zone used to interpret search dates and yearly exports. */
  timeZone?: string
}

export type EmailSearchExclusion =
  | { field: 'from' | 'to' | 'cc' | 'subject' | 'folder' | 'tag'; value: string }
  | { field: 'isRead' | 'isStarred' | 'important' | 'muted' | 'focused' | 'followUp' | 'snoozed' | 'hasAttachment'; value: boolean }
  | { field: 'dateStart' | 'dateEnd'; value: string }

export interface EmailSearchQuery {
  query: string
  from?: string
  to?: string
  cc?: string
  subject?: string
  folder?: string
  isRead?: boolean
  isStarred?: boolean
  important?: boolean
  muted?: boolean
  followUp?: boolean
  snoozed?: boolean
  focused?: boolean
  hasAttachment?: boolean
  tag?: string
  /** Inclusive start instant (ISO 8601). */
  dateStart?: string
  /** Exclusive end instant (ISO 8601): messages strictly before this moment. */
  dateEnd?: string
  /** Constraints accumulated from `-from:`, `-is:` and other negated operators. */
  exclude?: EmailSearchExclusion[]
}

export type EmailErrorCode =
  | 'email_account_not_found'
  | 'email_account_exists'
  | 'email_delete_failed'
  | 'email_address_invalid'
  | 'email_address_reserved'
  | 'email_domain_not_allowed'
  | 'email_forbidden'
  | 'email_mailbox_unavailable'
  | 'email_folder_not_found'
  | 'email_folder_exists'
  | 'email_folder_reserved'
  | 'email_folder_not_deletable'
  | 'email_message_not_found'
  | 'email_attachment_not_found'
  | 'email_attachment_locked'
  | 'email_attachment_too_large'
  | 'email_settings_invalid'
  | 'email_draft_invalid'
  | 'email_send_unavailable'
  | 'email_send_failed'
  | 'email_rate_limited'
  | 'email_quota_exceeded'
  | 'email_not_in_trash'
  | 'email_not_retryable'
  | 'email_auto_draft_unavailable'
  | 'email_export_too_large'
  | 'email_backup_no_target'

export function isEmailSystemFolder(value: unknown): value is EmailSystemFolder {
  return typeof value === 'string' && (EMAIL_SYSTEM_FOLDERS as readonly string[]).includes(value)
}

export function isEmailAttachmentCategory(value: unknown): value is EmailAttachmentCategory {
  return typeof value === 'string' && (EMAIL_ATTACHMENT_CATEGORIES as readonly string[]).includes(value)
}

const CODE_EXTENSIONS = new Set([
  'ts', 'tsx', 'js', 'jsx', 'mjs', 'cjs', 'py', 'go', 'rs', 'java', 'kt', 'swift', 'rb', 'php',
  'c', 'h', 'cpp', 'hpp', 'cs', 'css', 'scss', 'html', 'htm', 'xml', 'json', 'yaml', 'yml', 'toml',
  'sh', 'sql', 'md', 'txt', 'log', 'ini', 'conf', 'env', 'diff', 'patch',
])

const ARCHIVE_EXTENSIONS = new Set(['zip', 'zipx', '7z', 'rar', 'tar', 'gz', 'gzip', 'tgz', 'bz2', 'xz', 'zst', 'cab', 'iso', 'jar'])

export function emailAttachmentCategory(mime: string, filename: string): EmailAttachmentCategory {
  const type = mime.toLowerCase()
  const extension = filename.toLowerCase().split('.').pop() ?? ''
  if (type.startsWith('image/')) return 'images'
  if (type.startsWith('audio/')) return 'audio'
  if (type.startsWith('video/')) return 'video'
  if (ARCHIVE_EXTENSIONS.has(extension) || type.includes('zip') || type.includes('archive') || type.includes('compressed')) return 'archives'
  if (CODE_EXTENSIONS.has(extension)) return 'code'
  if (type.startsWith('text/') || type.includes('pdf') || type.includes('word') || type.includes('document') || type.includes('sheet') || type.includes('presentation')) return 'docs'
  return 'other'
}

