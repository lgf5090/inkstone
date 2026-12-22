import { LIMITS } from '../constants'
import { utf8ByteLength } from '../text-utils'
import { organizerColorOrNull } from '../organizer-colors'
import { EMAIL_BODY_MAX_BYTES, EMAIL_INBOUND_MAX_BYTES, EMAIL_SUBJECT_MAX_CHARS } from './model'
import type { EmailBackupAttachment, EmailBackupFolder, EmailBackupMessage, EmailBackupRawMime, EmailBackupVersion } from './email-backup-model'
import { FILENAME_MAX_CHARS, FOLDER_DEPTH_MAX, HASH_RE, ID_RE, MIME_RE, RAW_HEADERS_MAX_CHARS, RESERVED_FOLDER_NAMES, SORT_ORDER_MAX, SYSTEM_FOLDER_IDS, isEmailObjectKey, isFiniteNumber, isFolderId, isNullableString, isRecord, isTimestamp } from './email-backup-helpers'

export function parseFolders(value: unknown[], version: EmailBackupVersion): EmailBackupFolder[] | null {
  const folders: EmailBackupFolder[] = []
  const ids = new Set<string>()
  const siblingNames = new Set<string>()
  for (const raw of value) {
    if (!isRecord(raw)) return null
    if (typeof raw.id !== 'string' || !isFolderId(raw.id) || ids.has(raw.id)) return null
    if (
      typeof raw.name !== 'string' ||
      !raw.name ||
      raw.name.length > LIMITS.folderNameMaxLength ||
      raw.name.trim() !== raw.name ||
      /[\u0000-\u001f\u007f/\\]/.test(raw.name)
    ) return null
    const system = SYSTEM_FOLDER_IDS.has(raw.id)
    if (!system && RESERVED_FOLDER_NAMES.has(raw.name.toLowerCase())) return null
    if (typeof raw.isDeletable !== 'boolean' || (system && raw.isDeletable)) return null
    if (!isFiniteNumber(raw.createdAt)) return null

    const parentId = version === 1 ? null : raw.parentId
    if (parentId !== null && (typeof parentId !== 'string' || !isFolderId(parentId) || parentId === raw.id)) return null
    if (system && parentId !== null) return null
    const color = version === 1 ? null : raw.color
    if (color !== null && organizerColorOrNull(color) === null) return null
    const sortOrder = version === 1 ? 0 : raw.sortOrder
    if (!isFiniteNumber(sortOrder) || sortOrder > SORT_ORDER_MAX) return null

    const siblingKey = `${parentId ?? ''}\u0000${raw.name.toLowerCase()}`
    if (siblingNames.has(siblingKey)) return null
    ids.add(raw.id)
    siblingNames.add(siblingKey)
    folders.push({
      id: raw.id,
      name: raw.name,
      isDeletable: raw.isDeletable,
      createdAt: raw.createdAt,
      parentId,
      color: color === null ? null : organizerColorOrNull(color),
      sortOrder,
    })
  }

  const byId = new Map(folders.map((folder) => [folder.id, folder]))
  for (const folder of folders) {
    if (folder.parentId && !byId.has(folder.parentId)) return null
  }
  const depths = new Map<string, number>()
  const depthOf = (id: string): number => {
    const known = depths.get(id)
    if (known !== undefined) return known
    const folder = byId.get(id)!
    const depth = folder.parentId ? depthOf(folder.parentId) + 1 : 1
    depths.set(id, depth)
    return depth
  }
  const visiting = new Set<string>()
  const visit = (id: string): boolean => {
    if (visiting.has(id)) return false
    visiting.add(id)
    const parentId = byId.get(id)?.parentId
    if (parentId && !visit(parentId)) return false
    visiting.delete(id)
    return depthOf(id) <= FOLDER_DEPTH_MAX
  }
  return folders.every((folder) => visit(folder.id)) ? folders : null
}

export function parseMessages(
  value: unknown[],
  folders: EmailBackupFolder[],
  version: EmailBackupVersion,
  includesAttachments: boolean,
): EmailBackupMessage[] | null {
  const folderIds = new Set(folders.map((folder) => folder.id))
  const messages: EmailBackupMessage[] = []
  const ids = new Set<string>()
  const attachmentIds = new Set<string>()
  for (const raw of value) {
    if (!isRecord(raw)) return null
    if (typeof raw.id !== 'string' || !ID_RE.test(raw.id) || ids.has(raw.id)) return null
    if (typeof raw.folderId !== 'string' || !folderIds.has(raw.folderId)) return null
    if (
      typeof raw.subject !== 'string' ||
      raw.subject.length > EMAIL_SUBJECT_MAX_CHARS ||
      typeof raw.sender !== 'string' ||
      typeof raw.recipient !== 'string'
    ) return null
    if (
      !isNullableString(raw.cc) ||
      !isNullableString(raw.bcc) ||
      !isNullableString(raw.bodySource) ||
      !isNullableString(raw.inReplyTo) ||
      !isNullableString(raw.emailReferences) ||
      !isNullableString(raw.threadId) ||
      !isNullableString(raw.messageId) ||
      !isNullableString(raw.rawHeaders) ||
      !isNullableString(raw.deliveryStatus) ||
      !isNullableString(raw.deliveryError) ||
      !isNullableString(raw.providerMessageId)
    ) return null
    if (raw.deliveryStatus !== null && raw.deliveryStatus !== 'pending' && raw.deliveryStatus !== 'sent' && raw.deliveryStatus !== 'failed' && raw.deliveryStatus !== 'unknown') {
      return null
    }
    if (typeof raw.body !== 'string' || utf8ByteLength(raw.body) > EMAIL_BODY_MAX_BYTES) return null
    if (typeof raw.bodySource === 'string' && utf8ByteLength(raw.bodySource) > EMAIL_BODY_MAX_BYTES) return null
    if (typeof raw.rawHeaders === 'string' && raw.rawHeaders.length > RAW_HEADERS_MAX_CHARS) return null
    if (!isFiniteNumber(raw.date) || !isFiniteNumber(raw.receivedAt)) return null
    if (
      typeof raw.read !== 'boolean' ||
      typeof raw.starred !== 'boolean' ||
      typeof raw.attachmentsSkipped !== 'boolean' ||
      typeof raw.hasAttachment !== 'boolean'
    ) return null
    const important = raw.important === undefined ? false : raw.important
    const muted = raw.muted === undefined ? false : raw.muted
    const focused = raw.focused === undefined ? true : raw.focused
    const followUpAt = raw.followUpAt === undefined || raw.followUpAt === null ? null : raw.followUpAt
    const snoozedUntil = version === 1 ? null : raw.snoozedUntil
    if (typeof important !== 'boolean' || typeof muted !== 'boolean' || typeof focused !== 'boolean') return null
    if (followUpAt !== null && !isTimestamp(followUpAt)) return null
    if (snoozedUntil !== null && !isTimestamp(snoozedUntil)) return null
    if (!isFiniteNumber(raw.size) || !isTimestamp(raw.createdAt) || !isTimestamp(raw.updatedAt)) return null
    if (raw.deletedAt !== null && !isTimestamp(raw.deletedAt)) return null
    if (!Array.isArray(raw.attachments)) return null
    const attachments = parseAttachments(raw.attachments, version, includesAttachments, attachmentIds)
    if (!attachments) return null
    const rawMime = parseRawMime(raw.rawMime, version)
    if (rawMime === false) return null
    if (raw.deletedFolderId !== undefined && raw.deletedFolderId !== null &&
      (typeof raw.deletedFolderId !== 'string' || !folders.some((folder) => folder.id === raw.deletedFolderId))) return null

    ids.add(raw.id)
    messages.push({
      id: raw.id,
      folderId: raw.folderId,
      subject: raw.subject,
      sender: raw.sender,
      recipient: raw.recipient,
      cc: raw.cc,
      bcc: raw.bcc,
      date: raw.date,
      receivedAt: raw.receivedAt,
      read: raw.read,
      starred: raw.starred,
      important,
      muted,
      focused,
      followUpAt,
      snoozedUntil,
      body: raw.body,
      bodySource: raw.bodySource,
      inReplyTo: raw.inReplyTo,
      emailReferences: raw.emailReferences,
      threadId: raw.threadId,
      messageId: raw.messageId,
      rawHeaders: raw.rawHeaders,
      deliveryStatus: raw.deliveryStatus,
      deliveryError: raw.deliveryError,
      providerMessageId: raw.providerMessageId,
      attachmentsSkipped: raw.attachmentsSkipped,
      hasAttachment: raw.hasAttachment,
      size: raw.size,
      deletedAt: raw.deletedAt,
      ...(raw.deletedFolderId !== undefined ? { deletedFolderId: raw.deletedFolderId } : {}),
      createdAt: raw.createdAt,
      updatedAt: raw.updatedAt,
      attachments,
      ...(rawMime ? { rawMime } : {}),
    })
  }
  return messages
}

export function parseAttachments(
  value: unknown[],
  version: EmailBackupVersion,
  includesAttachments: boolean,
  attachmentIds: Set<string>,
): EmailBackupAttachment[] | null {
  const attachments: EmailBackupAttachment[] = []
  for (const raw of value) {
    if (!isRecord(raw)) return null
    if (typeof raw.id !== 'string' || !ID_RE.test(raw.id) || attachmentIds.has(raw.id)) return null
    if (
      typeof raw.filename !== 'string' ||
      !raw.filename ||
      raw.filename.length > FILENAME_MAX_CHARS ||
      /[\u0000-\u001f]/.test(raw.filename) ||
      typeof raw.mime !== 'string' ||
      raw.mime.length > 255 ||
      !MIME_RE.test(raw.mime)
    ) return null
    if (!isFiniteNumber(raw.size) || raw.size > LIMITS.attachmentMaxBytes) return null
    if (
      (raw.width !== null && !isFiniteNumber(raw.width)) ||
      (raw.height !== null && !isFiniteNumber(raw.height)) ||
      !isNullableString(raw.contentId) ||
      !isNullableString(raw.disposition)
    ) return null
    if ((typeof raw.contentId === 'string' && raw.contentId.length > 128) ||
      (typeof raw.disposition === 'string' && raw.disposition.length > 64)) return null
    if (typeof raw.objectKey !== 'string' || !isEmailObjectKey(raw.objectKey)) return null
    if (raw.storage !== 'r2') return null
    if (typeof raw.locked !== 'boolean' || !isTimestamp(raw.createdAt)) return null
    if (raw.sha256 !== undefined && raw.sha256 !== null && (typeof raw.sha256 !== 'string' || !HASH_RE.test(raw.sha256))) {
      return null
    }
    if (raw.missing !== undefined && typeof raw.missing !== 'boolean') return null
    if (version === 2 && includesAttachments && raw.missing !== true && typeof raw.sha256 !== 'string') return null

    const folderId = version === 1 ? null : raw.folderId
    if (folderId !== null && (typeof folderId !== 'string' || !folderId || folderId.length > 255 || /[\u0000-\u001f]/.test(folderId))) {
      return null
    }
    const starred = version === 1 ? false : raw.starred
    const pinned = version === 1 ? false : raw.pinned
    if (typeof starred !== 'boolean' || typeof pinned !== 'boolean') return null
    const tags = version === 1 ? [] : raw.tags
    if (!Array.isArray(tags) || tags.some((tag) => typeof tag !== 'string' || !tag || tag.length > 255)) return null

    attachmentIds.add(raw.id)
    attachments.push({
      id: raw.id,
      filename: raw.filename,
      mime: raw.mime,
      size: raw.size,
      width: raw.width,
      height: raw.height,
      contentId: raw.contentId,
      disposition: raw.disposition,
      objectKey: raw.objectKey,
      storage: raw.storage,
      locked: raw.locked,
      createdAt: raw.createdAt,
      folderId,
      starred,
      pinned,
      tags: [...new Set(tags)],
      ...(typeof raw.sha256 === 'string' ? { sha256: raw.sha256 } : {}),
      ...(raw.missing === true ? { missing: true } : {}),
    })
  }
  return attachments
}

export function parseRawMime(
  value: unknown,
  version: EmailBackupVersion,
): EmailBackupRawMime | null | undefined | false {
  if (version === 1 || value === undefined) return undefined
  if (!isRecord(value)) return false
  if (!isFiniteNumber(value.size) || value.size <= 0 || value.size > EMAIL_INBOUND_MAX_BYTES) return false
  if (typeof value.sha256 !== 'string' || !HASH_RE.test(value.sha256)) return false
  if (value.missing !== undefined && typeof value.missing !== 'boolean') return false
  return { size: value.size, sha256: value.sha256, ...(value.missing === true ? { missing: true } : {}) }
}
