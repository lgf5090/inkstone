/** 邮箱路由的类型、远程抓取校验、响应转换与 EML 辅助。 */
import { type Context } from 'hono'
import { LIMITS } from '@shared/constants'
import { EMAIL_BATCH_ACTIONS, EMAIL_BATCH_ORGANIZE_ACTIONS, EMAIL_FOLDER_SEED_NAMES, EMAIL_FOLLOW_UP_MAX_MS, EMAIL_MAX_PAGE_SIZE, EMAIL_PAGE_SIZE, EMAIL_SNOOZE_MAX_MS, EMAIL_SYSTEM_FOLDERS } from '@shared/email/model'
import type { EmailAttachment, EmailBatchAction, EmailBatchOrganizeAction, EmailFolder, EmailMessage, EmailSummary, EmailTag } from '@shared/email/model'
import { type EmailFolderLike } from '@shared/email/folders'
import { isValidEmailTagPath, normalizeEmailTagPath } from '@shared/email/tags'
import { organizerColorOrNull } from '@shared/organizer-colors'
import type { AppBindings, Env } from '../env'
import { emailDayBounds, normalizeEmailTimeZone } from '@shared/email/search'
import { ApiError } from '../lib/errors'
import { isValidId } from '../lib/id'
import { clampInt } from '../lib/request'
import { getEmailAccount } from '../email/account-store'
import { loadEmailAttachments } from '../email/attachments'
import type { EmailRow, FolderRow, TagRow } from '../email/mailbox-store'
import { emailMailbox } from '../email/mailbox-stub'
import { deleteEmailRawMimesForMessages, getEmailRawMimeMetadata, readEmailRawMime, readEmailRawMimeRange } from '../email/raw-mime'
export type Ctx = Context<AppBindings>

export type Mailbox = ReturnType<typeof emailMailbox>

export type SummaryRow = EmailRow & {
  snippet?: string | null
  folder_name?: string | null
  thread_count?: number | null
  thread_unread_count?: number | null
  participants?: string | null
  needs_reply?: number | null
  has_draft?: number | null
}

export const MAX_PAGE = 1_000_000

export const EXPORT_LEASE_TTL_MS = 15 * 60_000

export const EXPORT_LEASE_RENEW_MS = 5 * 60_000

export const RESERVED_FOLDER_NAMES = new Set<string>([
  ...EMAIL_SYSTEM_FOLDERS,
  ...Object.values(EMAIL_FOLDER_SEED_NAMES).map((name) => name.toLowerCase()),
])

export const EML_HEADER_NAME_RE = /^[A-Za-z0-9!#$%&'*+.^_`|~-]+$/

export const EML_LINE_LIMIT = 78

export const EML_FILENAME_MAX_CHARS = 100

export const EML_RESERVED_HEADERS = new Set<string>([
  'from', 'to', 'cc', 'bcc', 'subject', 'date', 'message-id', 'in-reply-to', 'references',
  'mime-version', 'content-type', 'content-transfer-encoding', 'content-disposition',
])

export const EMAIL_CONTENT_ID_RE = /^[A-Za-z0-9._@-]{1,128}$/

export const REMOTE_IMAGE_MAX_BYTES = 5 * 1024 * 1024

export const REMOTE_IMAGE_TIMEOUT_MS = 10_000

export const REMOTE_IMAGE_MAX_REDIRECTS = 3

export const REMOTE_IMAGE_TYPES = new Set([
  'image/png',
  'image/jpeg',
  'image/gif',
  'image/webp',
  'image/avif',
  'image/bmp',
  'image/x-icon',
  'image/vnd.microsoft.icon',
])

export const PRIVATE_HOST_SUFFIXES = ['.localhost', '.local', '.internal', '.lan', '.home.arpa', '.localdomain']

export const UNSUBSCRIBE_TIMEOUT_MS = 10_000

export const UNSUBSCRIBE_MAX_RESPONSE_BYTES = 64 * 1024

/** The remote hosts mail content may reach: neither the LAN nor a bare name may be dialled. */
export function isPublicRemoteHost(hostname: string): boolean {
  const host = hostname.trim().toLowerCase().replace(/\.$/, '')
  if (!host || host === 'localhost' || host.endsWith('.localhost')) return false
  if (host.includes(':') || host.startsWith('[')) return false
  if (/^\d{1,3}(?:\.\d{1,3}){3}$/.test(host)) return false
  if (PRIVATE_HOST_SUFFIXES.some((suffix) => host.endsWith(suffix))) return false
  return host.includes('.')
}

/** A remote https URL the worker may fetch for mail content, or null. */
export function publicRemoteHttpsUrl(value: string): URL | null {
  let url: URL
  try {
    url = new URL(value)
  } catch {
    return null
  }
  if (url.protocol !== 'https:' || url.username || url.password) return null
  if (!isPublicRemoteHost(url.hostname)) return null
  return url
}

/** Read a response body, refusing to buffer more than `cap` bytes. */
export async function readCapped(response: Response, cap: number): Promise<Uint8Array | null> {
  if (!response.body) return new Uint8Array(0)
  const reader = response.body.getReader()
  const chunks: Uint8Array[] = []
  let size = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    if (!value?.byteLength) continue
    size += value.byteLength
    if (size > cap) {
      await reader.cancel().catch(() => undefined)
      return null
    }
    chunks.push(value)
  }
  const bytes = new Uint8Array(size)
  let offset = 0
  for (const chunk of chunks) {
    bytes.set(chunk, offset)
    offset += chunk.byteLength
  }
  return bytes
}

export function mailboxNotFound(): ApiError {
  return new ApiError(404, 'email_account_not_found', 'Mailbox not found')
}

export async function requireAccount(c: Ctx, id: string) {
  if (!isValidId(id)) throw mailboxNotFound()
  const account = await getEmailAccount(c.env.DB, c.get('userId'), id)
  if (!account) throw mailboxNotFound()
  return account
}

export function messageNotFound(): ApiError {
  return new ApiError(404, 'email_message_not_found', 'Email not found')
}

export function folderNotFound(): ApiError {
  return new ApiError(404, 'email_folder_not_found', 'Folder not found')
}

export function attachmentNotFound(): ApiError {
  return new ApiError(404, 'email_attachment_not_found', 'Attachment not found')
}

export function draftInvalid(message: string): ApiError {
  return new ApiError(400, 'email_draft_invalid', message)
}

export function messageIdParam(value: string): string {
  if (!isValidId(value)) throw messageNotFound()
  return value
}

export function readBatchAction(value: unknown): EmailBatchAction {
  if (typeof value !== 'string' || !(EMAIL_BATCH_ACTIONS as readonly string[]).includes(value)) {
    throw ApiError.badRequest('The batch action is not supported')
  }
  return value as EmailBatchAction
}

export function readBatchOrganizeAction(value: unknown): EmailBatchOrganizeAction {
  if (typeof value !== 'string' || !(EMAIL_BATCH_ORGANIZE_ACTIONS as readonly string[]).includes(value)) {
    throw ApiError.badRequest('The batch organize action is not supported')
  }
  return value as EmailBatchOrganizeAction
}

export function attachmentIdParam(value: string): string {
  if (!isValidId(value)) throw attachmentNotFound()
  return value
}

export function contentIdParam(value: string): string {
  const trimmed = value.trim().replace(/^<+/, '').replace(/>+$/, '')
  if (!EMAIL_CONTENT_ID_RE.test(trimmed)) throw draftInvalid('The content id is not valid')
  return trimmed
}

export function pageParams(c: Ctx): { page: number; limit: number } {
  return {
    page: clampInt(c.req.query('page'), 1, MAX_PAGE, 1),
    limit: clampInt(c.req.query('limit'), 1, EMAIL_MAX_PAGE_SIZE, EMAIL_PAGE_SIZE),
  }
}

export function booleanQuery(value: string | undefined, name: string): boolean | undefined {
  if (value === undefined || value === '') return undefined
  const normalized = value.toLowerCase()
  if (normalized === 'true' || normalized === '1') return true
  if (normalized === 'false' || normalized === '0') return false
  throw ApiError.badRequest(`The ${name} filter must be true or false`)
}

export function dateQuery(value: string | undefined, name: string, timeZone = 'UTC'): number | undefined {
  if (!value) return undefined
  if (/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    const bounds = emailDayBounds(value, normalizeEmailTimeZone(timeZone))
    if (!bounds) throw ApiError.badRequest(`The ${name} filter is not a valid date`)
    return bounds.start
  }
  const parsed = /^\d+$/.test(value) ? Number(value) : Date.parse(value)
  if (!Number.isSafeInteger(parsed) || parsed < 0) throw ApiError.badRequest(`The ${name} filter is not a valid date`)
  return parsed
}

export function snoozeUntil(value: unknown): number {
  if (typeof value !== 'number' && typeof value !== 'string') {
    throw ApiError.badRequest('A snooze time is required')
  }
  const parsed = typeof value === 'number'
    ? value
    : /^\d+$/.test(value)
      ? Number(value)
      : Date.parse(value)
  if (!Number.isSafeInteger(parsed)) throw ApiError.badRequest('The snooze time is not a valid date')
  const now = Date.now()
  if (parsed <= now) throw ApiError.badRequest('The snooze time must be in the future')
  if (parsed > now + EMAIL_SNOOZE_MAX_MS) throw ApiError.badRequest('The snooze time must be within one year')
  return parsed
}

export function followUpAt(value: unknown): number | null {
  if (value === null) return null
  if (typeof value !== 'number' && typeof value !== 'string') {
    throw ApiError.badRequest('A follow-up time is required')
  }
  const parsed = typeof value === 'number'
    ? value
    : /^\d+$/.test(value)
      ? Number(value)
      : Date.parse(value)
  if (!Number.isSafeInteger(parsed)) throw ApiError.badRequest('The follow-up time is not a valid date')
  const now = Date.now()
  if (parsed <= now) throw ApiError.badRequest('The follow-up time must be in the future')
  if (parsed > now + EMAIL_FOLLOW_UP_MAX_MS) throw ApiError.badRequest('The follow-up time must be within one year')
  return parsed
}

export function tagQuery(c: Ctx): string | undefined {
  const raw = c.req.query('tag')?.trim() ?? ''
  if (!raw) return undefined
  const path = normalizeEmailTagPath(raw)
  if (!isValidEmailTagPath(path)) throw ApiError.badRequest('The tag filter is not valid')
  return path
}

export function readFolderName(value: unknown): string {
  if (typeof value !== 'string') throw ApiError.badRequest('A folder name is required')
  const name = value.trim()
  if (!name) throw ApiError.badRequest('A folder name is required')
  if (name.length > LIMITS.folderNameMaxLength) throw ApiError.badRequest('The folder name is too long')
  if (/[\u0000-\u001f\u007f/\\]/.test(name)) {
    throw ApiError.badRequest('The folder name contains invalid characters')
  }
  if (RESERVED_FOLDER_NAMES.has(name.toLowerCase())) {
    throw new ApiError(400, 'email_folder_reserved', 'That folder name is reserved')
  }
  return name
}

export function toFolder(row: FolderRow): EmailFolder {
  return {
    id: row.id,
    name: row.name,
    isDeletable: Boolean(row.is_deletable),
    unreadCount: Number(row.unread_count ?? 0),
    totalCount: Number(row.total_count ?? 0),
    parentId: row.parent_id ?? null,
    color: row.color ?? null,
    sortOrder: Number(row.sort_order ?? 0),
  }
}

export function toTag(row: TagRow): EmailTag {
  return {
    id: row.id,
    name: row.name,
    color: row.color ?? null,
    count: Number(row.count ?? 0),
  }
}

export function folderRefs(folders: readonly FolderRow[]): EmailFolderLike[] {
  return folders.map((folder) => ({
    id: folder.id,
    name: folder.name,
    parentId: folder.parent_id ?? null,
    sortOrder: Number(folder.sort_order ?? 0),
  }))
}

export function matchFolder(folders: readonly FolderRow[], value: string): FolderRow | null {
  const wanted = value.trim()
  if (!wanted) return null
  const byId = folders.find((folder) => folder.id === wanted)
  if (byId) return byId
  const named = folders.filter((folder) => folder.name.toLowerCase() === wanted.toLowerCase())
  return named.length === 1 ? named[0]! : null
}

export function readColor(value: unknown): string | null {
  if (value === undefined || value === null) return null
  const color = organizerColorOrNull(value)
  if (!color) throw ApiError.badRequest('The color is not valid')
  return color
}

export function readSortOrder(value: unknown): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0 || value > 1_000_000) {
    throw ApiError.badRequest('The sort order must be a non-negative integer')
  }
  return value
}

export function readTagPath(value: unknown): string {
  if (typeof value !== 'string') throw ApiError.badRequest('A tag name is required')
  const path = normalizeEmailTagPath(value)
  if (!isValidEmailTagPath(path)) throw ApiError.badRequest('The tag name is not valid')
  return path
}

export function tagNotFound(): ApiError {
  return new ApiError(404, 'not_found', 'Tag not found')
}

export function tagIdParam(value: string): string {
  if (!isValidId(value)) throw tagNotFound()
  return value
}

export function toSummary(row: SummaryRow): EmailSummary {
  return {
    id: row.id,
    folderId: row.folder_id,
    subject: row.subject,
    sender: row.sender,
    recipient: row.recipient,
    cc: row.cc ?? null,
    bcc: row.bcc ?? null,
    date: new Date(row.date).toISOString(),
    read: Boolean(row.read),
    starred: Boolean(row.starred),
    important: Boolean(row.important),
    muted: Boolean(row.muted),
    focused: Boolean(row.focused),
    followUpAt: row.follow_up_at == null ? null : new Date(row.follow_up_at).toISOString(),
    snoozedUntil: row.snoozed_until == null ? null : new Date(row.snoozed_until).toISOString(),
    threadId: row.thread_id ?? null,
    hasAttachment: Boolean(row.has_attachment),
    snippet: row.snippet ?? null,
    deliveryStatus: row.delivery_status as EmailSummary['deliveryStatus'],
    ...(row.thread_count != null ? { threadCount: Number(row.thread_count) } : {}),
    ...(row.thread_unread_count != null ? { threadUnreadCount: Number(row.thread_unread_count) } : {}),
    ...(row.participants ? { participants: row.participants } : {}),
    ...(row.needs_reply != null ? { needsReply: Boolean(row.needs_reply) } : {}),
    ...(row.has_draft != null ? { hasDraft: Boolean(row.has_draft) } : {}),
  }
}

export function parseHeaders(raw: string | null): { key: string; value: string }[] {
  if (!raw) return []
  try {
    const value: unknown = JSON.parse(raw)
    if (!Array.isArray(value)) return []
    return value.flatMap((entry) => {
      if (!entry || typeof entry !== 'object') return []
      const row = entry as Record<string, unknown>
      const key = typeof row.key === 'string' ? row.key : typeof row.name === 'string' ? row.name : ''
      return key ? [{ key, value: String(row.value ?? '') }] : []
    })
  } catch (error) {
    console.warn('[inkstone] Email headers could not be parsed:', (error as Error).message)
    return []
  }
}

export function parseReferences(raw: string | null): string[] {
  if (!raw) return []
  try {
    const value: unknown = JSON.parse(raw)
    return Array.isArray(value) ? value.filter((entry): entry is string => typeof entry === 'string') : []
  } catch (error) {
    console.warn('[inkstone] Email references could not be parsed:', (error as Error).message)
    return []
  }
}

export function emlHeaderValue(value: string): string {
  return value.replace(/[\r\n]+/g, ' ').replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim()
}

export function foldEmlHeader(name: string, value: string): string {
  const clean = emlHeaderValue(value)
  const first = `${name}: `
  if (first.length + clean.length <= EML_LINE_LIMIT) return `${first}${clean}`
  const lines: string[] = []
  let current = first
  for (const word of clean.split(' ')) {
    if (!word) continue
    if (current !== first && current.length + 1 + word.length > EML_LINE_LIMIT) {
      lines.push(current)
      current = ` ${word}`
    } else {
      current = current === first ? `${current}${word}` : `${current} ${word}`
    }
  }
  lines.push(current)
  return lines.join('\r\n')
}

export function emlExtraHeaders(raw: string | null): { key: string; value: string }[] {
  return parseHeaders(raw).flatMap(({ key, value }) => {
    const name = key.trim()
    if (!EML_HEADER_NAME_RE.test(name) || EML_RESERVED_HEADERS.has(name.toLowerCase())) return []
    const clean = emlHeaderValue(value)
    return clean ? [{ key: name, value: clean }] : []
  })
}

export function emlFilename(subject: string): string {
  const clean = subject
    .replace(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])/g, ' ')
    .replace(/(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g, ' ')
    .replace(/[\\/:*?"<>|\u0000-\u001f\u007f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  const name = clean ? Array.from(clean).slice(0, EML_FILENAME_MAX_CHARS).join('') : 'message'
  return `${name}.eml`
}

export function emlAsciiFilename(filename: string): string {
  return filename.replace(/[^\x20-\x7e]/g, '_')
}

export function buildEml(message: EmailRow, domain: string): string {
  const lines = [
    foldEmlHeader('From', message.sender),
    foldEmlHeader('To', message.recipient),
  ]
  if (message.cc) lines.push(foldEmlHeader('Cc', message.cc))
  if (message.bcc) lines.push(foldEmlHeader('Bcc', message.bcc))
  lines.push(foldEmlHeader('Subject', message.subject))
  lines.push(foldEmlHeader('Date', new Date(message.date).toUTCString()))
  const messageId = emlHeaderValue(message.message_id ?? '') || `<${message.id}@${domain}>`
  lines.push(foldEmlHeader('Message-ID', messageId))
  if (message.in_reply_to) lines.push(foldEmlHeader('In-Reply-To', message.in_reply_to))
  const references = parseReferences(message.email_references)
  if (references.length) lines.push(foldEmlHeader('References', references.join(' ')))
  lines.push('MIME-Version: 1.0')
  lines.push('Content-Type: text/html; charset=utf-8')
  lines.push('Content-Transfer-Encoding: 8bit')
  if (message.has_attachment) lines.push('X-Inkstone-Attachments-Omitted: true')
  for (const header of emlExtraHeaders(message.raw_headers)) {
    lines.push(foldEmlHeader(header.key, header.value))
  }
  const ending = message.body.endsWith('\n') ? '' : '\r\n'
  return `${lines.join('\r\n')}\r\n\r\n${message.body}${ending}`
}

export async function rawMimeResponse(c: Ctx): Promise<Response> {
  const account = await requireAccount(c, c.req.param('id') ?? '')
  const userId = c.get('userId')
  const id = messageIdParam(c.req.param('messageId') ?? '')
  const message = await emailMailbox(c.env, account.id).getEmail(id)
  if (!message) throw messageNotFound()
  const raw = await getEmailRawMimeMetadata(c.env.DB, userId, account.id, id)
  const stored = raw ? await readEmailRawMime(c.env, raw) : null
  if (raw && !stored) throw new Error(`Email raw MIME data is missing for message ${id}`)
  const domain = account.address.split('@')[1] ?? 'inkstone.local'
  const bytes = stored ?? new TextEncoder().encode(buildEml(message, domain))
  const filename = emlFilename(message.subject)
  const headers: Record<string, string> = {
    'Content-Type': 'message/rfc822',
    'Content-Disposition': `attachment; filename="${emlAsciiFilename(filename)}"; filename*=UTF-8''${encodeContentDispositionFilename(filename)}`,
    'Cache-Control': 'private, no-store',
    'X-Content-Type-Options': 'nosniff',
    'Accept-Ranges': 'bytes',
    'Content-Length': String(bytes.byteLength),
    'X-Inkstone-Raw-Mime': raw ? 'original' : 'reconstructed',
  }
  if (raw) headers.ETag = `"${raw.sha256}"`
  if (c.req.method === 'HEAD') return c.body(null, 200, headers)
  const rangeHeader = c.req.header('range')
  if (rangeHeader) {
    const range = parseByteRange(rangeHeader, bytes.byteLength)
    if (range === 'invalid') {
      return new Response(null, {
        status: 416,
        headers: { ...headers, 'Content-Length': '0', 'Content-Range': `bytes */${bytes.byteLength}` },
      })
    }
    const length = range.end - range.start + 1
    const part = raw
      ? await readEmailRawMimeRange(c.env, raw, range.start, length)
      : bytes.slice(range.start, range.end + 1)
    if (!part) throw new Error(`Email raw MIME data is missing for message ${id}`)
    return new Response(part, {
      status: 206,
      headers: {
        ...headers,
        'Content-Length': String(length),
        'Content-Range': `bytes ${range.start}-${range.end}/${bytes.byteLength}`,
      },
    })
  }
  return new Response(bytes, { status: 200, headers })
}

export async function removeRawMimes(
  env: Env,
  userId: string,
  accountId: string,
  messageIds: readonly string[],
  operation: string,
): Promise<void> {
  const result = await deleteEmailRawMimesForMessages(env, userId, accountId, messageIds)
  if (result.cleanupPending) console.warn(`[inkstone] Email raw MIME cleanup is pending for ${operation}`)
}

export function toMessage(row: EmailRow, attachments: EmailAttachment[]): EmailMessage {
  const snippet = (row as SummaryRow).snippet ?? null
  return {
    ...toSummary(row),
    body: row.body,
    bodySource: row.body_source,
    updatedAt: row.updated_at,
    inReplyTo: row.in_reply_to,
    references: parseReferences(row.email_references),
    messageId: row.message_id,
    rawHeaders: parseHeaders(row.raw_headers),
    attachments,
    deliveryError: row.delivery_error,
    attachmentsSkipped: Boolean(row.attachments_skipped),
    deletedAt: row.deleted_at === null || row.deleted_at === undefined ? null : new Date(row.deleted_at).toISOString(),
    snippet: snippet ?? row.body.slice(0, 300),
  }
}

export async function resolveFolder(mailbox: Mailbox, value: string): Promise<FolderRow> {
  const match = matchFolder(await mailbox.getFolders(), value)
  if (!match) throw folderNotFound()
  return match
}

export async function messageAttachments(env: AppBindings['Bindings'], userId: string, row: EmailRow): Promise<EmailAttachment[]> {
  return (await loadEmailAttachments(env.DB, userId, [row.id])).get(row.id) ?? []
}

export function encodeContentDispositionFilename(filename: string): string {
  return encodeURIComponent(filename).replace(/['()*]/g, (character) =>
    `%${character.charCodeAt(0).toString(16).toUpperCase()}`,
  )
}

export function attachmentETag(object: R2Object): string {
  const sha = object.customMetadata?.sha256
  return sha ? `"${sha}"` : object.httpEtag
}

export function matchesETag(header: string, tag: string): boolean {
  const target = tag.replace(/^W\//i, '').replace(/^"|"$/g, '')
  return header.split(',').some((item) => {
    const trimmed = item.trim().replace(/^W\//i, '').replace(/^"|"$/g, '')
    return trimmed === '*' || trimmed === target
  })
}

export function parseByteRange(header: string, size: number): { start: number; end: number } | 'invalid' {
  const match = /^bytes=(\d*)-(\d*)$/.exec(header.trim())
  if (!match || size <= 0) return 'invalid'
  const rawStart = match[1] ?? ''
  const rawEnd = match[2] ?? ''
  if (!rawStart && !rawEnd) return 'invalid'
  let start: number
  let end: number
  if (!rawStart) {
    const suffix = Number(rawEnd)
    if (!Number.isSafeInteger(suffix) || suffix <= 0) return 'invalid'
    start = Math.max(0, size - suffix)
    end = size - 1
  } else {
    start = Number(rawStart)
    end = rawEnd ? Number(rawEnd) : size - 1
    if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start > end || start >= size) return 'invalid'
    end = Math.min(end, size - 1)
  }
  return { start, end }
}

/** A name that is safe inside a ZIP entry and unique among its siblings. */
export function archiveEntryName(name: string, used: Set<string>): string {
  const base = name.replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_').trim().slice(0, 120) || 'attachment'
  let candidate = base
  let index = 2
  while (used.has(candidate.toLowerCase())) {
    const dot = base.lastIndexOf('.')
    const stem = dot > 0 ? base.slice(0, dot) : base
    const extension = dot > 0 ? base.slice(dot) : ''
    candidate = `${stem} (${index})${extension}`
    index += 1
  }
  used.add(candidate.toLowerCase())
  return candidate
}
