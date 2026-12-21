/** Email agent section enum, mutation payloads and reserved folder names. */
import { EMAIL_FOLDER_SEED_NAMES, EMAIL_SYSTEM_FOLDERS } from '@shared/email/model'
export const RESERVED_FOLDER_NAMES = new Set<string>([
  ...EMAIL_SYSTEM_FOLDERS,
  ...Object.values(EMAIL_FOLDER_SEED_NAMES).map((name) => name.toLowerCase()),
])

export type EmailAgentSection =
  | 'overview'
  | 'folders'
  | 'tags'
  | 'searches'
  | 'rules'
  | 'templates'
  | 'contacts'
  | 'settings'
  | 'scheduled'
  | 'stats'

export interface EmailAgentMessageUpdate {
  accountId?: string
  emailId: string
  read?: boolean
  starred?: boolean
  important?: boolean
  muted?: boolean
  folder?: string
  restore?: boolean
  snoozeUntil?: string | number | null
  followUpAt?: string | number | null
}

export interface EmailAgentSendInput {
  accountId?: string
  mode: 'draft' | 'new' | 'reply' | 'forward'
  draftId?: string
  emailId?: string
  to?: string
  subject?: string
  body?: string
}

export interface EmailAgentScheduleInput {
  accountId?: string
  action: 'schedule' | 'cancel'
  scheduledId?: string
  mode?: 'draft' | 'new' | 'reply' | 'forward'
  draftId?: string
  emailId?: string
  to?: string
  subject?: string
  body?: string
  sendAt?: string | number
}

export interface EmailAgentDeleteInput {
  accountId?: string
  kind: 'message' | 'folder' | 'tag' | 'rule' | 'template' | 'signature' | 'search' | 'contact' | 'group' | 'trash'
  id?: string
  permanent?: boolean
  deleteEmails?: boolean
}
