import { utf8ByteLength } from '../text-utils'
import { EMAIL_EXPORT_MAX_BYTES, EMAIL_EXPORT_MAX_MESSAGES } from './model'
import { isValidEmailAddress, isValidEmailDisplayName } from './format'
import { EMAIL_BACKUP_FORMAT, EMAIL_BACKUP_VERSION, EMAIL_BACKUP_V1_MISSING_FIELDS, type EmailBackupAccount, type EmailBackupBundle } from './email-backup-model'
import { ID_RE, STAMP_RE, isRecord, isTimestamp } from './email-backup-helpers'
import { parseFolders, parseMessages } from './email-backup-messages'
import { accountSettings, parseBlockedSenders, parseFilters, parseMessageTags, parseSavedSearches, parseTags, parseTemplates } from './email-backup-account'
import { parseContacts, parseGroupMembers, parseGroups } from './email-backup-contacts'

export function parseEmailBackupBundle(value: unknown): EmailBackupBundle | null {
  if (!isRecord(value)) return null
  if (value.format !== EMAIL_BACKUP_FORMAT || (value.version !== 1 && value.version !== EMAIL_BACKUP_VERSION)) return null
  if (typeof value.exportedAt !== 'string' || !Number.isFinite(Date.parse(value.exportedAt))) return null
  if (typeof value.snapshot !== 'string' || !STAMP_RE.test(value.snapshot)) return null
  if (typeof value.includesAttachments !== 'boolean') return null
  if (!Array.isArray(value.accounts)) return null

  const version = value.version
  const accounts: EmailBackupAccount[] = []
  const accountIds = new Set<string>()
  const accountAddresses = new Set<string>()
  for (const raw of value.accounts) {
    if (!isRecord(raw)) return null
    if (typeof raw.id !== 'string' || !ID_RE.test(raw.id) || accountIds.has(raw.id)) return null
    if (typeof raw.address !== 'string' || !isValidEmailAddress(raw.address)) return null
    const normalizedAddress = raw.address.trim().toLowerCase()
    if (accountAddresses.has(normalizedAddress)) return null
    if (typeof raw.displayName !== 'string' || !isValidEmailDisplayName(raw.displayName)) return null
    const settings = accountSettings(raw.settings)
    if (!settings) return null
    if (!isTimestamp(raw.createdAt) || !isTimestamp(raw.updatedAt)) return null
    if (!Array.isArray(raw.folders) || !Array.isArray(raw.messages)) return null

    const folders = parseFolders(raw.folders, version)
    if (!folders) return null
    const messages = parseMessages(raw.messages, folders, version, value.includesAttachments)
    if (!messages) return null
    const tags = parseTags(version === 1 ? [] : raw.tags)
    if (!tags) return null
    const messageTags = parseMessageTags(version === 1 ? [] : raw.messageTags, messages, tags)
    if (!messageTags) return null
    const filters = parseFilters(version === 1 ? [] : raw.filters)
    if (!filters) return null
    const blockedSenders = parseBlockedSenders(version === 1 ? [] : raw.blockedSenders)
    if (!blockedSenders) return null
    const templates = parseTemplates(version === 1 ? [] : raw.templates)
    if (!templates) return null
    const savedSearches = parseSavedSearches(version === 1 ? [] : raw.savedSearches)
    if (!savedSearches) return null

    accountIds.add(raw.id)
    accountAddresses.add(normalizedAddress)
    accounts.push({
      id: raw.id,
      address: raw.address,
      displayName: raw.displayName,
      settings,
      createdAt: raw.createdAt,
      updatedAt: raw.updatedAt,
      folders,
      messages,
      tags,
      messageTags,
      filters,
      blockedSenders,
      templates,
      savedSearches,
    })
  }

  const contacts = parseContacts(version === 1 ? [] : value.contacts)
  if (!contacts) return null
  const groups = parseGroups(version === 1 ? [] : value.groups)
  if (!groups) return null
  const groupMembers = parseGroupMembers(version === 1 ? [] : value.groupMembers, contacts, groups)
  if (!groupMembers) return null

  const messageCount = accounts.reduce((total, account) => total + account.messages.length, 0)
  if (messageCount > EMAIL_EXPORT_MAX_MESSAGES) return null
  const bundle: EmailBackupBundle = {
    format: EMAIL_BACKUP_FORMAT,
    version,
    exportedAt: value.exportedAt,
    snapshot: value.snapshot,
    includesAttachments: value.includesAttachments,
    accounts,
    contacts,
    groups,
    groupMembers,
    missingFields: version === 1 ? [...EMAIL_BACKUP_V1_MISSING_FIELDS] : [],
  }
  return utf8ByteLength(JSON.stringify(bundle)) <= EMAIL_EXPORT_MAX_BYTES ? bundle : null
}
