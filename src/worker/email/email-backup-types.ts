/** 邮箱备份与恢复的共享类型定义。 */
import { type EmailBackupAccount, type EmailBackupBundle } from '@shared/email/backup'
import { type EmailAccountSettings } from '@shared/email/model'
import { type EmailAccountRow } from './account-store'
export interface EmailBackupFile {
  path: string
  byteLength: number
  sha256: string
  contentType: string
  kind: 'email' | 'email-attachment' | 'email-raw-mime'
  open: () => Promise<ReadableStream<Uint8Array>>
}

export interface ReadBackupEmailOptions {
  includeAttachments: boolean
  snapshot: string
  accountId?: string
  /** Narrow the export to one folder, so a large mailbox leaves in restorable volumes. */
  folderId?: string
  /** Narrow the export to one calendar year in the account's time zone for the same reason. */
  year?: number
  /** The account's IANA time zone; UTC when absent. */
  timeZone?: string
}

export interface ReadBackupEmailResult {
  file: EmailBackupFile | null
  attachments: EmailBackupFile[]
  includesAttachments: boolean
  accountCount: number
  messageCount: number
  attachmentCount: number
  rawMimeCount: number
  rawMimeBytes: number
}

export interface EmailBackupArchive {
  bundle: EmailBackupBundle
  attachments: ReadonlyMap<string, Uint8Array>
}

export interface EmailRestoreSummary {
  accounts: number
  createdAccounts: number
  skippedAccounts: number
  folders: number
  createdFolders: number
  skippedFolders: number
  messages: number
  createdMessages: number
  skippedMessages: number
  attachments: number
  createdAttachments: number
  skippedAttachments: number
  restoredAttachmentBytes: number
  missingAttachments: number
  rawMime: number
  createdRawMime: number
  skippedRawMime: number
  restoredRawMimeBytes: number
  missingRawMime: number
  warnings: string[]
}

export interface EmailAttachmentRow {
  id: string
  email_id: string | null
  account_id: string | null
  filename: string
  mime: string
  size: number
  width: number | null
  height: number | null
  content_id: string | null
  disposition: string | null
  object_key: string
  storage: string
  folder_id: string | null
  is_starred: number
  is_pinned: number
  tags: string
  locked: number
  created_at: number
}

export interface EmailMessageRow {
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

export interface EmailContactRow {
  id: string
  email: string
  name: string
  company: string
  notes: string
  starred: number
  pinned: number
  avatar: string
  usage_count: number
  last_used_at: number | null
  created_at: number
  updated_at: number
}

export interface EmailGroupRow {
  id: string
  name: string
  description: string
  starred: number
  pinned: number
  avatar: string
  created_at: number
  updated_at: number
}

export interface EmailGroupMemberRow {
  group_id: string
  contact_id: string
  created_at: number
}

export interface PreparedAccount {
  backup: EmailBackupAccount
  address: string
  settings: EmailAccountSettings
  existing: EmailAccountRow | null
}

export const encoder = new TextEncoder()
