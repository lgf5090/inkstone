import type { EmailContactInput, EmailGroupInput } from './contacts'
import type { EmailAccountSettings } from './model'
import type { EmailFilterAction, EmailFilterCondition, EmailFilterMatchMode } from './rules'

export const EMAIL_BACKUP_FORMAT = 'inkstone-email-backup'
export const EMAIL_BACKUP_VERSION = 2 as const
export type EmailBackupVersion = 1 | typeof EMAIL_BACKUP_VERSION
export const EMAIL_BACKUP_ATTACHMENTS_ROOT = 'email-attachments'
export const EMAIL_BACKUP_RAW_MIME_ROOT = 'email-raw-mime'
export const EMAIL_BACKUP_V1_MISSING_FIELDS = [
  'folders.parentId',
  'folders.color',
  'folders.sortOrder',
  'accounts.settings.signatures',
  'accounts.settings.defaultSignatureId',
  'accounts.settings.vacation',
  'accounts.settings.replyTo',
  'messages.snoozedUntil',
  'messages.deletedFolderId',
  'messages.rawMime',
  'accounts.tags',
  'accounts.messageTags',
  'accounts.filters',
  'accounts.blockedSenders',
  'accounts.templates',
  'accounts.savedSearches',
  'contacts',
  'groups',
  'groupMembers',
] as const

export interface EmailBackupFolder {
  id: string
  name: string
  isDeletable: boolean
  createdAt: number
  parentId: string | null
  color: string | null
  sortOrder: number
}

export interface EmailBackupAttachment {
  id: string
  filename: string
  mime: string
  size: number
  width: number | null
  height: number | null
  contentId: string | null
  disposition: string | null
  objectKey: string
  storage: string
  locked: boolean
  createdAt: number
  folderId: string | null
  starred: boolean
  pinned: boolean
  tags: string[]
  sha256?: string
  missing?: boolean
}

export interface EmailBackupRawMime {
  size: number
  sha256: string
  missing?: boolean
}

export interface EmailBackupMessage {
  id: string
  folderId: string
  subject: string
  sender: string
  recipient: string
  cc: string | null
  bcc: string | null
  date: number
  receivedAt: number
  read: boolean
  starred: boolean
  important: boolean
  muted: boolean
  focused: boolean
  followUpAt: number | null
  snoozedUntil: number | null
  body: string
  bodySource: string | null
  inReplyTo: string | null
  emailReferences: string | null
  threadId: string | null
  messageId: string | null
  rawHeaders: string | null
  deliveryStatus: string | null
  deliveryError: string | null
  providerMessageId: string | null
  attachmentsSkipped: boolean
  hasAttachment: boolean
  size: number
  deletedAt: number | null
  deletedFolderId?: string | null
  createdAt: number
  updatedAt: number
  attachments: EmailBackupAttachment[]
  rawMime?: EmailBackupRawMime
}

export interface EmailBackupTag {
  id: string
  name: string
  color: string | null
  createdAt: number
}

export interface EmailBackupMessageTag {
  messageId: string
  tagId: string
  createdAt: number
}

export interface EmailBackupFilter {
  id: string
  name: string
  enabled: boolean
  sortOrder: number
  matchMode?: EmailFilterMatchMode
  conditions: EmailFilterCondition[]
  actions: EmailFilterAction[]
  stopProcessing?: boolean
  createdAt: number
}

export interface EmailBackupBlockedSender {
  address: string
  createdAt: number
}

export interface EmailBackupTemplate {
  id: string
  name: string
  subject: string
  body: string
  createdAt: number
  updatedAt: number
}

export interface EmailBackupSavedSearch {
  id: string
  name: string
  query: string
  createdAt: number
}

export interface EmailBackupAccount {
  id: string
  address: string
  displayName: string
  settings: EmailAccountSettings
  createdAt: number
  updatedAt: number
  folders: EmailBackupFolder[]
  messages: EmailBackupMessage[]
  tags: EmailBackupTag[]
  messageTags: EmailBackupMessageTag[]
  filters: EmailBackupFilter[]
  blockedSenders: EmailBackupBlockedSender[]
  templates: EmailBackupTemplate[]
  savedSearches: EmailBackupSavedSearch[]
}

export interface EmailBackupContact extends EmailContactInput {
  id: string
  usageCount: number
  lastUsedAt: number | null
  createdAt: number
  updatedAt: number
}

export interface EmailBackupGroup extends EmailGroupInput {
  id: string
  createdAt: number
  updatedAt: number
}

export interface EmailBackupGroupMember {
  groupId: string
  contactId: string
  createdAt: number
}

export interface EmailBackupBundle {
  format: typeof EMAIL_BACKUP_FORMAT
  version: EmailBackupVersion
  exportedAt: string
  snapshot: string
  includesAttachments: boolean
  accounts: EmailBackupAccount[]
  contacts: EmailBackupContact[]
  groups: EmailBackupGroup[]
  groupMembers: EmailBackupGroupMember[]
  /** v1 is normalized to the v2 shape; this names everything the old file could not carry. */
  missingFields: string[]
}
