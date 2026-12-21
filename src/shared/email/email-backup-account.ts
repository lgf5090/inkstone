import { utf8ByteLength } from '../text-utils'
import { organizerColorOrNull } from '../organizer-colors'
import { EMAIL_ACCOUNT_SETTINGS_MAX_BYTES, EMAIL_SIGNATURE_NAME_MAX_CHARS, EMAIL_SIGNATURE_TEXT_MAX_CHARS, EMAIL_SIGNATURES_MAX, EMAIL_VACATION_BODY_MAX_CHARS, EMAIL_VACATION_SUBJECT_MAX_CHARS, type EmailAccountSettings, type EmailSignature, type EmailVacationSettings } from './model'
import { EMAIL_FILTER_MAX_RULES, EMAIL_FILTER_NAME_MAX_CHARS, parseEmailFilterActions, parseEmailFilterConditions } from './rules'
import { EMAIL_SAVED_SEARCH_MAX, parseEmailSavedSearchInput } from './searches'
import { EMAIL_TEMPLATE_MAX, parseEmailTemplateInput } from './templates'
import { isValidEmailTagPath, normalizeEmailTagPath } from './tags'
import { isValidEmailAddress } from './format'
import type { EmailBackupBlockedSender, EmailBackupFilter, EmailBackupMessage, EmailBackupMessageTag, EmailBackupSavedSearch, EmailBackupTag, EmailBackupTemplate } from './email-backup-model'
import { ID_RE, SIGNATURE_ID_RE, SORT_ORDER_MAX, isFiniteNumber, isRecord, isTimestamp } from './email-backup-helpers'

export function parseTags(value: unknown): EmailBackupTag[] | null {
  if (!Array.isArray(value)) return null
  const tags: EmailBackupTag[] = []
  const ids = new Set<string>()
  const names = new Set<string>()
  for (const raw of value) {
    if (!isRecord(raw)) return null
    if (typeof raw.id !== 'string' || !ID_RE.test(raw.id) || ids.has(raw.id)) return null
    if (typeof raw.name !== 'string') return null
    const name = normalizeEmailTagPath(raw.name)
    if (!isValidEmailTagPath(name) || names.has(name.toLowerCase())) return null
    const color = raw.color === undefined ? null : raw.color
    if (color !== null && organizerColorOrNull(color) === null) return null
    if (!isTimestamp(raw.createdAt)) return null
    ids.add(raw.id)
    names.add(name.toLowerCase())
    tags.push({ id: raw.id, name, color: color === null ? null : organizerColorOrNull(color), createdAt: raw.createdAt })
  }
  return tags
}

export function parseMessageTags(
  value: unknown,
  messages: EmailBackupMessage[],
  tags: EmailBackupTag[],
): EmailBackupMessageTag[] | null {
  if (!Array.isArray(value)) return null
  const messageIds = new Set(messages.map((message) => message.id))
  const tagIds = new Set(tags.map((tag) => tag.id))
  const keys = new Set<string>()
  const links: EmailBackupMessageTag[] = []
  for (const raw of value) {
    if (!isRecord(raw)) return null
    if (typeof raw.messageId !== 'string' || !messageIds.has(raw.messageId)) return null
    if (typeof raw.tagId !== 'string' || !tagIds.has(raw.tagId)) return null
    const key = `${raw.messageId}\u0000${raw.tagId}`
    if (keys.has(key) || !isTimestamp(raw.createdAt)) return null
    keys.add(key)
    links.push({ messageId: raw.messageId, tagId: raw.tagId, createdAt: raw.createdAt })
  }
  return links
}

export function parseFilters(value: unknown): EmailBackupFilter[] | null {
  if (!Array.isArray(value) || value.length > EMAIL_FILTER_MAX_RULES) return null
  const filters: EmailBackupFilter[] = []
  const ids = new Set<string>()
  for (const raw of value) {
    if (!isRecord(raw)) return null
    if (typeof raw.id !== 'string' || !ID_RE.test(raw.id) || ids.has(raw.id)) return null
    if (typeof raw.name !== 'string' || typeof raw.enabled !== 'boolean') return null
    const name = raw.name.trim()
    if (!name || name.length > EMAIL_FILTER_NAME_MAX_CHARS) return null
    if (!isFiniteNumber(raw.sortOrder) || raw.sortOrder > SORT_ORDER_MAX || !isTimestamp(raw.createdAt)) return null
    const conditions = parseEmailFilterConditions(raw.conditions)
    const actions = parseEmailFilterActions(raw.actions)
    if (!conditions || !actions) return null
    if (raw.matchMode !== undefined && raw.matchMode !== 'all' && raw.matchMode !== 'any') return null
    if (raw.stopProcessing !== undefined && typeof raw.stopProcessing !== 'boolean') return null
    ids.add(raw.id)
    filters.push({
      id: raw.id,
      name,
      enabled: raw.enabled,
      sortOrder: raw.sortOrder,
      matchMode: raw.matchMode ?? 'all',
      conditions,
      actions,
      stopProcessing: raw.stopProcessing ?? false,
      createdAt: raw.createdAt,
    })
  }
  return filters
}

export function parseBlockedSenders(value: unknown): EmailBackupBlockedSender[] | null {
  if (!Array.isArray(value)) return null
  const addresses = new Set<string>()
  const blocked: EmailBackupBlockedSender[] = []
  for (const raw of value) {
    if (!isRecord(raw) || typeof raw.address !== 'string' || !isValidEmailAddress(raw.address) || !isTimestamp(raw.createdAt)) {
      return null
    }
    const address = raw.address.trim().toLowerCase()
    if (addresses.has(address)) return null
    addresses.add(address)
    blocked.push({ address, createdAt: raw.createdAt })
  }
  return blocked
}

export function parseTemplates(value: unknown): EmailBackupTemplate[] | null {
  if (!Array.isArray(value) || value.length > EMAIL_TEMPLATE_MAX) return null
  const templates: EmailBackupTemplate[] = []
  const ids = new Set<string>()
  const names = new Set<string>()
  for (const raw of value) {
    if (!isRecord(raw)) return null
    if (typeof raw.id !== 'string' || !ID_RE.test(raw.id) || ids.has(raw.id)) return null
    const parsed = parseEmailTemplateInput(raw)
    if (!parsed || names.has(parsed.name.toLowerCase())) return null
    if (!isTimestamp(raw.createdAt) || !isTimestamp(raw.updatedAt)) return null
    ids.add(raw.id)
    names.add(parsed.name.toLowerCase())
    templates.push({ id: raw.id, ...parsed, createdAt: raw.createdAt, updatedAt: raw.updatedAt })
  }
  return templates
}

export function parseSavedSearches(value: unknown): EmailBackupSavedSearch[] | null {
  if (!Array.isArray(value) || value.length > EMAIL_SAVED_SEARCH_MAX) return null
  const searches: EmailBackupSavedSearch[] = []
  const ids = new Set<string>()
  const names = new Set<string>()
  for (const raw of value) {
    if (!isRecord(raw)) return null
    if (typeof raw.id !== 'string' || !ID_RE.test(raw.id) || ids.has(raw.id)) return null
    const parsed = parseEmailSavedSearchInput(raw)
    if (!parsed || names.has(parsed.name.toLowerCase()) || !isTimestamp(raw.createdAt)) return null
    ids.add(raw.id)
    names.add(parsed.name.toLowerCase())
    searches.push({ id: raw.id, ...parsed, createdAt: raw.createdAt })
  }
  return searches
}

export function accountSettings(value: unknown): EmailAccountSettings | null {
  if (value === undefined) return {}
  if (!isRecord(value)) return null
  const settings: EmailAccountSettings = {}
  if (value.signature !== undefined) {
    if (!isRecord(value.signature)) return null
    if (
      typeof value.signature.enabled !== 'boolean' ||
      typeof value.signature.text !== 'string' ||
      value.signature.text.length > EMAIL_SIGNATURE_TEXT_MAX_CHARS
    ) return null
    settings.signature = { enabled: value.signature.enabled, text: value.signature.text }
  }
  if (value.signatures !== undefined) {
    if (!Array.isArray(value.signatures) || value.signatures.length > EMAIL_SIGNATURES_MAX) return null
    const signatures: EmailSignature[] = []
    const ids = new Set<string>()
    for (const raw of value.signatures) {
      if (!isRecord(raw) || typeof raw.id !== 'string' || !SIGNATURE_ID_RE.test(raw.id) || ids.has(raw.id)) return null
      if (typeof raw.name !== 'string' || typeof raw.text !== 'string') return null
      const name = raw.name.trim()
      if (!name || name.length > EMAIL_SIGNATURE_NAME_MAX_CHARS || raw.text.length > EMAIL_SIGNATURE_TEXT_MAX_CHARS) return null
      if (raw.enabled !== undefined && typeof raw.enabled !== 'boolean') return null
      ids.add(raw.id)
      signatures.push({ id: raw.id, name, text: raw.text, enabled: raw.enabled !== false })
    }
    settings.signatures = signatures
  }
  if (value.defaultSignatureId !== undefined) {
    if (typeof value.defaultSignatureId !== 'string') return null
    if (value.defaultSignatureId !== '' && !settings.signatures?.some((signature) => signature.id === value.defaultSignatureId)) return null
    settings.defaultSignatureId = value.defaultSignatureId
  }
  if (value.agentSystemPrompt !== undefined) {
    if (typeof value.agentSystemPrompt !== 'string' || value.agentSystemPrompt.length > 8000) return null
    settings.agentSystemPrompt = value.agentSystemPrompt
  }
  if (value.autoDraft !== undefined) {
    if (typeof value.autoDraft !== 'boolean') return null
    settings.autoDraft = value.autoDraft
  }
  if (value.focusedInbox !== undefined) {
    if (typeof value.focusedInbox !== 'boolean') return null
    settings.focusedInbox = value.focusedInbox
  }
  if (value.replyTo !== undefined) {
    if (typeof value.replyTo !== 'string' || value.replyTo.length > 320) return null
    const replyTo = value.replyTo.trim()
    if (replyTo && !isValidEmailAddress(replyTo)) return null
    settings.replyTo = replyTo
  }
  if (value.vacation !== undefined) {
    const vacation = parseVacation(value.vacation)
    if (!vacation) return null
    settings.vacation = vacation
  }
  if (utf8ByteLength(JSON.stringify(settings)) > EMAIL_ACCOUNT_SETTINGS_MAX_BYTES) return null
  return settings
}

export function parseVacation(value: unknown): EmailVacationSettings | null {
  if (!isRecord(value) || typeof value.enabled !== 'boolean') return null
  if (value.subject !== undefined && typeof value.subject !== 'string') return null
  if (value.body !== undefined && typeof value.body !== 'string') return null
  if (typeof value.subject === 'string' && value.subject.length > EMAIL_VACATION_SUBJECT_MAX_CHARS) return null
  if (typeof value.body === 'string' && value.body.length > EMAIL_VACATION_BODY_MAX_CHARS) return null
  const start = vacationTimestamp(value.start)
  const end = vacationTimestamp(value.end)
  if (start === false || end === false || (start !== null && end !== null && start > end)) return null
  return {
    enabled: value.enabled,
    start,
    end,
    subject: typeof value.subject === 'string' ? value.subject.trim() : '',
    body: typeof value.body === 'string' ? value.body : '',
  }
}

export function vacationTimestamp(value: unknown): number | null | false {
  if (value === undefined || value === null || value === '') return null
  if (typeof value === 'number') {
    return Number.isSafeInteger(value) && value >= 0 ? value : false
  }
  if (typeof value === 'string') {
    const parsed = Date.parse(value)
    return Number.isFinite(parsed) && parsed >= 0 ? parsed : false
  }
  return false
}
