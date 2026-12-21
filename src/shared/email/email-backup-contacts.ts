import { parseEmailContactInput, parseEmailGroupInput } from './contacts'
import type { EmailBackupContact, EmailBackupGroup, EmailBackupGroupMember } from './email-backup-model'
import { ID_RE, isFiniteNumber, isRecord, isTimestamp } from './email-backup-helpers'

export function parseContacts(value: unknown): EmailBackupContact[] | null {
  if (!Array.isArray(value)) return null
  const contacts: EmailBackupContact[] = []
  const ids = new Set<string>()
  const emails = new Set<string>()
  for (const raw of value) {
    if (!isRecord(raw)) return null
    if (typeof raw.id !== 'string' || !ID_RE.test(raw.id) || ids.has(raw.id)) return null
    const parsed = parseEmailContactInput(raw)
    if (!parsed || emails.has(parsed.email.toLowerCase())) return null
    if (!isFiniteNumber(raw.usageCount) || (raw.lastUsedAt !== null && !isTimestamp(raw.lastUsedAt))) return null
    if (!isTimestamp(raw.createdAt) || !isTimestamp(raw.updatedAt)) return null
    ids.add(raw.id)
    emails.add(parsed.email.toLowerCase())
    contacts.push({
      id: raw.id,
      ...parsed,
      usageCount: raw.usageCount,
      lastUsedAt: raw.lastUsedAt,
      createdAt: raw.createdAt,
      updatedAt: raw.updatedAt,
    })
  }
  return contacts
}

export function parseGroups(value: unknown): EmailBackupGroup[] | null {
  if (!Array.isArray(value)) return null
  const groups: EmailBackupGroup[] = []
  const ids = new Set<string>()
  const names = new Set<string>()
  for (const raw of value) {
    if (!isRecord(raw)) return null
    if (typeof raw.id !== 'string' || !ID_RE.test(raw.id) || ids.has(raw.id)) return null
    const parsed = parseEmailGroupInput(raw)
    if (!parsed || names.has(parsed.name.toLowerCase())) return null
    if (!isTimestamp(raw.createdAt) || !isTimestamp(raw.updatedAt)) return null
    ids.add(raw.id)
    names.add(parsed.name.toLowerCase())
    groups.push({ id: raw.id, ...parsed, createdAt: raw.createdAt, updatedAt: raw.updatedAt })
  }
  return groups
}

export function parseGroupMembers(
  value: unknown,
  contacts: EmailBackupContact[],
  groups: EmailBackupGroup[],
): EmailBackupGroupMember[] | null {
  if (!Array.isArray(value)) return null
  const contactIds = new Set(contacts.map((contact) => contact.id))
  const groupIds = new Set(groups.map((group) => group.id))
  const keys = new Set<string>()
  const members: EmailBackupGroupMember[] = []
  for (const raw of value) {
    if (!isRecord(raw)) return null
    if (typeof raw.groupId !== 'string' || !groupIds.has(raw.groupId)) return null
    if (typeof raw.contactId !== 'string' || !contactIds.has(raw.contactId)) return null
    const key = `${raw.groupId}\u0000${raw.contactId}`
    if (keys.has(key) || !isTimestamp(raw.createdAt)) return null
    keys.add(key)
    members.push({ groupId: raw.groupId, contactId: raw.contactId, createdAt: raw.createdAt })
  }
  return members
}
