/** 邮件草稿、附件、图片与文件路由注册。 */
import type { Hono } from 'hono'
import type { AppBindings } from '../env'
import { makeZip } from 'client-zip'
import { isValidEmailHeaderText } from '@shared/email/format'
import { EMAIL_BODY_MAX_BYTES, EMAIL_SUBJECT_MAX_CHARS, type EmailAttachment, type EmailDraftAttachmentRef } from '@shared/email/model'
import { utf8ByteLength } from '@shared/text-utils'
import { ApiError } from '../lib/errors'
import { isValidId, newId } from '../lib/id'
import { isInlineSafe } from '../lib/image'
import { JSON_BODY_LIMITS, readJson } from '../lib/request'
import { countEmailAttachments, deleteEmailAttachmentObject, getEmailAttachmentFileRow, getEmailAttachmentRow, linkEmailAttachment, unlinkEmailAttachment } from '../email/attachments'
import { EmailRow } from '../email/mailbox-store'
import { emailMailbox } from '../email/mailbox-stub'
import { invalidateScheduledSendsForDraft } from '../email/scheduled-send'
import { REMOTE_IMAGE_MAX_BYTES, REMOTE_IMAGE_MAX_REDIRECTS, REMOTE_IMAGE_TIMEOUT_MS, REMOTE_IMAGE_TYPES, archiveEntryName, attachmentETag, attachmentIdParam, attachmentNotFound, contentIdParam, draftInvalid, encodeContentDispositionFilename, matchesETag, messageAttachments, messageIdParam, messageNotFound, parseByteRange, readCapped, requireAccount } from './email-support'
import { resolvePublicRemoteUrl } from '../email/public-url'

type DraftMailbox = ReturnType<typeof emailMailbox>

function conflictAttachments(attachments: EmailAttachment[]): Array<{
  id: string
  filename: string
  mime: string
  size: number
  contentId: string | null
  disposition: string | null
  version: string
}> {
  return attachments.map((entry) => ({
    id: entry.id,
    filename: entry.filename,
    mime: entry.mime,
    size: entry.size,
    contentId: entry.contentId,
    disposition: entry.disposition,
    version: entry.createdAt,
  }))
}

async function draftConflictError(
  env: AppBindings['Bindings'],
  userId: string,
  mailbox: DraftMailbox,
  draftId: string,
): Promise<ApiError> {
  const latest = await mailbox.getEmail(draftId)
  if (!latest) return ApiError.conflict('The draft changed on another device')
  const attachments = conflictAttachments(await messageAttachments(env, userId, latest))
  return ApiError.conflict('The draft changed on another device', {
    server: {
      id: latest.id,
      subject: latest.subject,
      recipient: latest.recipient,
      cc: latest.cc,
      bcc: latest.bcc,
      body: latest.body,
      bodySource: latest.body_source,
      updatedAt: latest.updated_at,
      attachments,
    },
  })
}

function parseExpectedAttachments(value: unknown): EmailDraftAttachmentRef[] | undefined {
  if (value === undefined || value === null) return undefined
  if (!Array.isArray(value) || value.length > 1000) throw draftInvalid('The expected attachments must be a list')
  const refs: EmailDraftAttachmentRef[] = []
  const seen = new Set<string>()
  for (const item of value) {
    if (!item || typeof item !== 'object') throw draftInvalid('Each expected attachment must be an object')
    const record = item as Record<string, unknown>
    if (typeof record.id !== 'string' || !isValidId(record.id) || seen.has(record.id)) {
      throw draftInvalid('Each expected attachment needs a unique valid id')
    }
    if (record.version !== undefined && typeof record.version !== 'string') {
      throw draftInvalid('The attachment version must be a string')
    }
    seen.add(record.id)
    refs.push({ id: record.id, ...(typeof record.version === 'string' ? { version: record.version } : {}) })
  }
  return refs
}

/** 邮件草稿、附件、图片与文件路由注册。 */
export function registerEmailContentRoutes(emailRoutes: Hono<AppBindings>): void {
emailRoutes.post('/accounts/:id/drafts', async (c) => {
  const row = await requireAccount(c, c.req.param('id') ?? '')
  const body = await readJson<Record<string, unknown>>(c, JSON_BODY_LIMITS.note)
  if (typeof body.to !== 'string' || typeof body.subject !== 'string') {
    throw draftInvalid('The recipients and subject must be strings')
  }
  if (typeof body.body !== 'string' || typeof body.bodyHtml !== 'string') {
    throw draftInvalid('The draft body must include both markdown and HTML')
  }
  if (typeof body.cc !== 'undefined' && body.cc !== null && typeof body.cc !== 'string') {
    throw draftInvalid('The cc field must be a string')
  }
  if (typeof body.bcc !== 'undefined' && body.bcc !== null && typeof body.bcc !== 'string') {
    throw draftInvalid('The bcc field must be a string')
  }
  if (utf8ByteLength(body.body) > EMAIL_BODY_MAX_BYTES || utf8ByteLength(body.bodyHtml) > EMAIL_BODY_MAX_BYTES) {
    throw ApiError.tooLarge('The draft body exceeds the 1 MiB limit')
  }
  if (body.subject.length > EMAIL_SUBJECT_MAX_CHARS) throw draftInvalid('The subject is too long')
  if (!isValidEmailHeaderText(body.subject)) throw draftInvalid('The subject contains invalid characters')
  let draftId: string | null = null
  if (body.draftId !== undefined && body.draftId !== null && body.draftId !== '') {
    if (typeof body.draftId !== 'string' || !isValidId(body.draftId)) throw draftInvalid('The draft id is not valid')
    draftId = body.draftId
  }
  if (body.inReplyTo !== undefined && body.inReplyTo !== null && body.inReplyTo !== '' && typeof body.inReplyTo !== 'string') {
    throw draftInvalid('The in-reply-to value must be a string')
  }
  let expectedUpdatedAt: number | null = null
  if (body.expectedUpdatedAt !== undefined && body.expectedUpdatedAt !== null) {
    if (typeof body.expectedUpdatedAt !== 'number' || !Number.isSafeInteger(body.expectedUpdatedAt)) {
      throw draftInvalid('The expected revision must be an integer timestamp')
    }
    expectedUpdatedAt = body.expectedUpdatedAt
  }
  const expectedAttachments = parseExpectedAttachments(body.expectedAttachments)
  if (body.threadId !== undefined && body.threadId !== null && body.threadId !== '' && typeof body.threadId !== 'string') {
    throw draftInvalid('The thread id must be a string')
  }
  const mailbox = emailMailbox(c.env, row.id)
  let existing: EmailRow | null = null
  if (draftId) {
    existing = await mailbox.getEmail(draftId)
    if (!existing || existing.folder_id !== 'draft') throw messageNotFound()
  }
  if (existing && expectedAttachments !== undefined) {
    const current = await messageAttachments(c.env, c.get('userId'), existing)
    const matches = current.length === expectedAttachments.length && expectedAttachments.every((ref) => {
      const attachment = current.find((entry) => entry.id === ref.id)
      return Boolean(attachment) && (ref.version === undefined || attachment?.createdAt === ref.version)
    })
    if (!matches) throw await draftConflictError(c.env, c.get('userId'), mailbox, existing.id)
  }
  const inReplyTo = typeof body.inReplyTo === 'string' && body.inReplyTo ? body.inReplyTo : null
  let threadId = typeof body.threadId === 'string' && body.threadId ? body.threadId : existing?.thread_id ?? null
  if (!threadId && inReplyTo) {
    const original = await mailbox.getEmail(inReplyTo)
    threadId = original?.thread_id ?? inReplyTo
  }
  const id = draftId ?? newId()
  let scheduledInvalidated = false
  if (draftId) {
    const mutation = await invalidateScheduledSendsForDraft(c.env.DB, c.get('userId'), row.id, draftId)
    if (mutation.sending) {
      throw new ApiError(409, 'email_scheduled_sending', 'The scheduled send is already being delivered')
    }
    scheduledInvalidated = mutation.cancelled > 0
  }
  const saved = await mailbox.saveDraftChecked(draftId, {
    id,
    subject: body.subject,
    sender: row.address,
    recipient: body.to.trim(),
    cc: typeof body.cc === 'string' && body.cc.trim() ? body.cc.trim() : null,
    bcc: typeof body.bcc === 'string' && body.bcc.trim() ? body.bcc.trim() : null,
    date: Date.now(),
    body: body.bodyHtml,
    bodySource: body.body,
    inReplyTo,
    threadId: threadId ?? id,
  }, expectedUpdatedAt)
  if (!saved.ok) {
    if (saved.reason === 'conflict' && draftId) {
      // The reader's other tab (or another device) wrote this draft after the copy this save was
      // typed on. Answer with that copy so the surface can ask which text survives.
      throw await draftConflictError(c.env, c.get('userId'), mailbox, draftId)
    }
    throw draftInvalid('The draft could not be saved')
  }
  return c.json({ draftId: saved.id, updatedAt: saved.updatedAt, ...(scheduledInvalidated ? { scheduledInvalidated: true } : {}) }, draftId ? 200 : 201)
})

emailRoutes.post('/accounts/:id/drafts/:draftId/attachments', async (c) => {
  const row = await requireAccount(c, c.req.param('id') ?? '')
  const draftId = messageIdParam(c.req.param('draftId') ?? '')
  const body = await readJson<{ attachmentId?: unknown; inline?: unknown; contentId?: unknown }>(
    c,
    JSON_BODY_LIMITS.small,
  )
  if (typeof body.attachmentId !== 'string') throw attachmentNotFound()
  if (body.inline !== undefined && typeof body.inline !== 'boolean') {
    throw draftInvalid('The inline flag must be a boolean')
  }
  const inline = body.inline === true
  let contentId: string | null = null
  if (inline) {
    if (body.contentId !== undefined && body.contentId !== null && typeof body.contentId !== 'string') {
      throw draftInvalid('The content id must be a string')
    }
    contentId = typeof body.contentId === 'string' && body.contentId.trim()
      ? contentIdParam(body.contentId)
      : newId()
  } else if (body.contentId !== undefined && body.contentId !== null) {
    throw draftInvalid('The content id requires an inline attachment')
  }
  const attachmentId = attachmentIdParam(body.attachmentId)
  const mailbox = emailMailbox(c.env, row.id)
  const draft = await mailbox.getEmail(draftId)
  if (!draft || draft.folder_id !== 'draft') throw messageNotFound()
  const attachment = await getEmailAttachmentRow(c.env.DB, c.get('userId'), attachmentId)
  if (!attachment || (attachment.account_id && attachment.account_id !== row.id)) throw attachmentNotFound()
  if (attachment.locked) throw new ApiError(409, 'email_attachment_locked', 'The attachment can no longer be changed')
  if (attachment.email_id !== null) throw attachmentNotFound()
  if (inline && !isInlineSafe(attachment.mime)) {
    throw new ApiError(400, 'bad_request', 'Only image attachments can be inline')
  }
  const mutation = await invalidateScheduledSendsForDraft(c.env.DB, c.get('userId'), row.id, draftId)
  if (mutation.sending) {
    throw new ApiError(409, 'email_scheduled_sending', 'The scheduled send is already being delivered')
  }
  const linked = await linkEmailAttachment(
    c.env.DB,
    c.get('userId'),
    attachmentId,
    row.id,
    draftId,
    inline ? contentId : null,
  )
  if (!linked) {
    const latest = await getEmailAttachmentRow(c.env.DB, c.get('userId'), attachmentId)
    if (latest?.locked) throw new ApiError(409, 'email_attachment_locked', 'The attachment can no longer be changed')
    throw attachmentNotFound()
  }
  await mailbox.setHasAttachment(draftId, true)
  const latest = await mailbox.getEmail(draftId)
  return c.json({
    attachmentId,
    contentId: inline ? contentId : attachment.content_id,
    disposition: inline ? 'inline' : attachment.disposition ?? 'attachment',
    createdAt: new Date(attachment.created_at).toISOString(),
    updatedAt: latest?.updated_at ?? Date.now(),
    ...(mutation.cancelled > 0 ? { scheduledInvalidated: true } : {}),
  })
})

emailRoutes.delete('/accounts/:id/drafts/:draftId/attachments/:attachmentId', async (c) => {
  const row = await requireAccount(c, c.req.param('id') ?? '')
  const draftId = messageIdParam(c.req.param('draftId') ?? '')
  const attachmentId = attachmentIdParam(c.req.param('attachmentId') ?? '')
  const attachment = await getEmailAttachmentRow(c.env.DB, c.get('userId'), attachmentId)
  if (!attachment || attachment.email_id !== draftId) throw attachmentNotFound()
  if (attachment.locked) throw new ApiError(409, 'email_attachment_locked', 'The attachment can no longer be changed')
  const mutation = await invalidateScheduledSendsForDraft(c.env.DB, c.get('userId'), row.id, draftId)
  if (mutation.sending) {
    throw new ApiError(409, 'email_scheduled_sending', 'The scheduled send is already being delivered')
  }
  const objectKey = await unlinkEmailAttachment(c.env.DB, c.get('userId'), attachmentId, draftId)
  if (!objectKey) throw attachmentNotFound()
  const pending = await deleteEmailAttachmentObject(c.env, c.get('userId'), objectKey)
  if (pending) console.warn('[inkstone] Email attachment cleanup is pending for an unlinked draft attachment')
  const remaining = await countEmailAttachments(c.env.DB, c.get('userId'), draftId)
  const mailbox = emailMailbox(c.env, row.id)
  await mailbox.setHasAttachment(draftId, remaining > 0)
  const latest = await mailbox.getEmail(draftId)
  return c.json({
    scheduledInvalidated: mutation.cancelled > 0,
    updatedAt: latest?.updated_at ?? Date.now(),
  })
})

emailRoutes.get('/images', async (c) => {
  let current = await resolvePublicRemoteUrl(c.req.query('url') ?? '')
  if (!current) throw ApiError.badRequest('The image address is not allowed')
  for (let hop = 0; hop <= REMOTE_IMAGE_MAX_REDIRECTS; hop += 1) {
    let response: Response
    try {
      response = await fetch(current, {
        redirect: 'manual',
        signal: AbortSignal.timeout(REMOTE_IMAGE_TIMEOUT_MS),
        headers: { Accept: 'image/*' },
      })
    } catch {
      throw new ApiError(502, 'email_image_failed', 'The image could not be loaded')
    }
    if (response.status >= 300 && response.status < 400) {
      const location = response.headers.get('location')
      if (!location || hop === REMOTE_IMAGE_MAX_REDIRECTS) break
      const next = await resolvePublicRemoteUrl(new URL(location, current).href)
      if (!next) break
      current = next
      continue
    }
    if (!response.ok) throw new ApiError(502, 'email_image_failed', 'The image could not be loaded')
    const type = (response.headers.get('content-type') ?? '').split(';')[0]?.trim().toLowerCase() ?? ''
    if (!REMOTE_IMAGE_TYPES.has(type)) {
      throw new ApiError(415, 'email_image_type', 'The remote content is not an image')
    }
    const declared = Number(response.headers.get('content-length') ?? '')
    if (Number.isFinite(declared) && declared > REMOTE_IMAGE_MAX_BYTES) {
      throw ApiError.tooLarge('The remote image is too large')
    }
    const body = await readCapped(response, REMOTE_IMAGE_MAX_BYTES)
    if (!body) throw ApiError.tooLarge('The remote image is too large')
    return new Response(body as BodyInit, {
      headers: {
        'Content-Type': type,
        'Content-Length': String(body.byteLength),
        'Cache-Control': 'private, max-age=86400',
        'X-Content-Type-Options': 'nosniff',
      },
    })
  }
  throw new ApiError(502, 'email_image_failed', 'The image could not be loaded')
})

emailRoutes.get('/files/:attachmentId', async (c) => {
  const attachmentId = attachmentIdParam(c.req.param('attachmentId') ?? '')
  const row = await getEmailAttachmentFileRow(c.env.DB, c.get('userId'), attachmentId)
  if (!row) throw attachmentNotFound()
  if (!c.env.FILES) {
    throw new ApiError(503, 'storage_unavailable', 'Email attachments require R2 storage')
  }
  if (row.storage !== 'r2') {
    throw new ApiError(503, 'storage_unavailable', 'This attachment storage is not available')
  }
  const cacheControl = 'private, no-store'
  const ifNoneMatch = c.req.header('if-none-match')
  if (ifNoneMatch) {
    const head = await c.env.FILES.head(row.object_key)
    if (!head) throw attachmentNotFound()
    const etag = attachmentETag(head)
    if (matchesETag(ifNoneMatch, etag)) {
      return new Response(null, {
        status: 304,
        headers: { 'ETag': etag, 'Cache-Control': cacheControl },
      })
    }
  }
  const rangeHeader = c.req.header('range')
  const range = rangeHeader === undefined ? null : parseByteRange(rangeHeader, row.size)
  if (range === 'invalid') {
    return new Response(null, {
      status: 416,
      headers: {
        'Content-Range': `bytes */${row.size}`,
        'Accept-Ranges': 'bytes',
        'Cache-Control': cacheControl,
      },
    })
  }
  const object = range
    ? await c.env.FILES.get(row.object_key, { range: { offset: range.start, length: range.end - range.start + 1 } })
    : await c.env.FILES.get(row.object_key)
  if (!object) throw attachmentNotFound()
  const length = range ? range.end - range.start + 1 : row.size
  const headers = new Headers({
    'Content-Type': row.mime,
    'Content-Length': String(length),
    'Content-Disposition': `${isInlineSafe(row.mime) ? 'inline' : 'attachment'}; filename*=UTF-8''${encodeContentDispositionFilename(row.filename)}`,
    'Cache-Control': cacheControl,
    'ETag': attachmentETag(object),
    'X-Content-Type-Options': 'nosniff',
    'Accept-Ranges': 'bytes',
  })
  if (range) headers.set('Content-Range', `bytes ${range.start}-${range.end}/${row.size}`)
  return new Response(object.body as BodyInit, { status: range ? 206 : 200, headers })
})

emailRoutes.get('/accounts/:id/emails/:messageId/attachments.zip', async (c) => {
  const row = await requireAccount(c, c.req.param('id') ?? '')
  const id = messageIdParam(c.req.param('messageId') ?? '')
  if (!c.env.FILES) throw new ApiError(503, 'storage_unavailable', 'Email attachments require R2 storage')
  const message = await emailMailbox(c.env, row.id).getEmail(id)
  if (!message) throw messageNotFound()
  const attachments = await messageAttachments(c.env, c.get('userId'), message)
  const used = new Set<string>()
  const files: { name: string, size: number, input: ReadableStream<Uint8Array> }[] = []
  for (const attachment of attachments) {
    if (attachment.contentId) continue
    const file = await getEmailAttachmentFileRow(c.env.DB, c.get('userId'), attachment.id)
    if (!file || file.storage !== 'r2') continue
    const object = await c.env.FILES.get(file.object_key)
    if (!object) continue
    files.push({
      name: archiveEntryName(file.filename, used),
      size: file.size,
      input: object.body as ReadableStream<Uint8Array>,
    })
  }
  if (files.length === 0) throw attachmentNotFound()
  const zipName = `${archiveEntryName(message.subject || 'attachments', new Set()).replace(/\.zip$/i, '')}.zip`
  return new Response(makeZip(files), {
    headers: {
      'Content-Type': 'application/zip',
      'Content-Disposition': `attachment; filename*=UTF-8''${encodeContentDispositionFilename(zipName)}`,
      'Cache-Control': 'private, no-store',
    },
  })
})
}
