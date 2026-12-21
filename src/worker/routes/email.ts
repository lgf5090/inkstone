import { Hono } from 'hono'
import { makeZip } from 'client-zip'
import PostalMime from 'postal-mime'
import { EMAIL_ATTACHMENT_TOTAL_MAX_BYTES, EMAIL_BATCH_MAX_MESSAGES, EMAIL_BODY_MAX_BYTES, EMAIL_SUBJECT_MAX_CHARS } from '@shared/email/model'
import { formatAddressList } from '../email/mailbox'
import type { EmailBatchResult, EmailConfig, EmailListResponse, EmailMailboxStats, EmailSnoozeResult } from '@shared/email/model'
import { emailFolderDepthAllowed, emailFolderNameTaken, emailFolderSubtreeHeight, emailFolderWouldCycle } from '@shared/email/folders'
import { emailUnsubscribeAction } from '@shared/email/unsubscribe'
import { EMAIL_RESEND_KEY_MAX_CHARS, isValidDeploymentDomain, isValidResendFrom, normalizeDeploymentDomains, type EmailDeploymentPatch, type EmailSendingProvider } from '@shared/email/deployment'
import { utf8ByteLength } from '@shared/text-utils'
import type { AppBindings } from '../env'
import { createBackupArchive } from '../backup/archive'
import { buildEmailExportSnapshot } from '../backup/snapshot'
import { ApiError } from '../lib/errors'
import { isValidId, newId } from '../lib/id'
import { acquireLease } from '../lib/lease'
import { isInlineSafe } from '../lib/image'
import { JSON_BODY_LIMITS, readJson } from '../lib/request'
import { deleteScheduledSendsForAccount } from '../email/scheduled-send'
import { effectiveEmailDomains, publicEmailDeployment, readEmailDeployment, writeEmailDeployment } from '../email/deployment'
import { encryptEmailSecret } from '../lib/crypto'
import { requireAuth, requireOwner } from '../middleware/auth'
import { createEmailAccount, deleteEmailAccount, deleteEmailAttachmentsForAccount, findEmailAccountByAddress, finishEmailAccountDeletion, getEmailAccount, latestAutoDraftJob, listEmailAccounts, listEmailAttachmentKeys, queueEmailAccountDeletion, readAccountSettings, toEmailAccount, updateEmailAccount } from '../email/account-store'
import { countEmailAttachments, deleteEmailAttachmentObject, deleteEmailAttachmentObjects, deleteEmailAttachmentsForMessages, getEmailAttachmentFileRow, getEmailAttachmentRow, linkEmailAttachment, loadEmailAttachments, sumEmailAttachmentBytes, unlinkEmailAttachment } from '../email/attachments'
import type { EmailRow, FolderPatch, TagPatch, TagRow } from '../email/mailbox-store'
import { emailMailbox } from '../email/mailbox-stub'
import { deleteEmailRawMimesForAccount } from '../email/raw-mime'
import { withEmailSettingsLock } from '../email/settings-lock'
import { settingsFrom } from '../email/settings'
import { buildAddress, configuredAddresses } from '../email/address-validation'
import { EXPORT_LEASE_RENEW_MS, EXPORT_LEASE_TTL_MS, REMOTE_IMAGE_MAX_BYTES, REMOTE_IMAGE_MAX_REDIRECTS, REMOTE_IMAGE_TIMEOUT_MS, REMOTE_IMAGE_TYPES, UNSUBSCRIBE_MAX_RESPONSE_BYTES, UNSUBSCRIBE_TIMEOUT_MS, archiveEntryName, attachmentETag, attachmentIdParam, attachmentNotFound, booleanQuery, contentIdParam, dateQuery, draftInvalid, encodeContentDispositionFilename, folderNotFound, folderRefs, followUpAt, mailboxNotFound, matchFolder, matchesETag, messageAttachments, messageIdParam, messageNotFound, pageParams, parseByteRange, parseHeaders, publicRemoteHttpsUrl, rawMimeResponse, readBatchAction, readCapped, readColor, readFolderName, readSortOrder, readTagPath, removeRawMimes, requireAccount, resolveFolder, snoozeUntil, tagIdParam, tagNotFound, tagQuery, toFolder, toMessage, toSummary, toTag } from './email-support'
import type { SummaryRow } from './email-support'
export const emailRoutes = new Hono<AppBindings>()

emailRoutes.use('*', requireAuth)

emailRoutes.use('*', requireOwner)

emailRoutes.get('/config', async (c) => {
  const deployment = await readEmailDeployment(c.env.DB)
  const resendReady = deployment?.provider === 'resend'
    && Boolean(deployment.resendKeyCiphertext)
    && Boolean(deployment.resendFrom.trim())
  const config: EmailConfig = {
    domains: await effectiveEmailDomains(c.env, c.env.DB),
    addresses: configuredAddresses(c.env),
    attachmentsAvailable: Boolean(c.env.FILES) && Boolean(c.env.EMAIL_MAILBOX),
    sendingAvailable: Boolean(c.env.EMAIL) || resendReady,
    autoDraftAvailable: Boolean(c.env.EMAIL_MAILBOX),
    canCreate: true,
  }
  return c.json(config)
})

emailRoutes.get('/deployment', async (c) => {
  return c.json(await publicEmailDeployment(c.env, c.env.DB))
})

emailRoutes.patch('/deployment', async (c) => {
  const body = await readJson<EmailDeploymentPatch>(c, JSON_BODY_LIMITS.settings)
  if (body.domains !== undefined && (!Array.isArray(body.domains) || body.domains.some((domain) => typeof domain !== 'string'))) {
    throw ApiError.badRequest('A mailbox domain is not valid')
  }
  if (body.provider !== undefined && body.provider !== 'resend' && body.provider !== 'cloudflare') {
    throw ApiError.badRequest('The sending provider is not valid')
  }
  if (body.resendFrom !== undefined && typeof body.resendFrom !== 'string') {
    throw ApiError.badRequest('The Resend sender is not valid')
  }
  if (body.resendApiKey !== undefined && body.resendApiKey !== null && typeof body.resendApiKey !== 'string') {
    throw ApiError.badRequest('The Resend API key is not valid')
  }
  const current = await publicEmailDeployment(c.env, c.env.DB)
  const domains = body.domains !== undefined
    ? normalizeDeploymentDomains(body.domains)
    : current.domains
  if (domains.some((domain) => !isValidDeploymentDomain(domain))) {
    throw ApiError.badRequest('A mailbox domain is not valid')
  }
  const provider: EmailSendingProvider = body.provider === 'resend'
    ? 'resend'
    : body.provider === 'cloudflare'
      ? 'cloudflare'
      : current.provider
  const resendFrom = body.resendFrom !== undefined ? body.resendFrom.trim() : current.resendFrom
  if (resendFrom && !isValidResendFrom(resendFrom)) {
    throw ApiError.badRequest('The Resend sender is not valid')
  }
  if (provider === 'resend' && !resendFrom) {
    throw ApiError.badRequest('A sender is required when Resend is selected')
  }
  let resendKeyCiphertext: string | undefined
  let resendKeyHint: string | undefined
  if (body.resendApiKey === null) {
    resendKeyCiphertext = ''
    resendKeyHint = ''
  } else if (typeof body.resendApiKey === 'string' && body.resendApiKey.trim()) {
    const key = body.resendApiKey.trim()
    if (key.length > EMAIL_RESEND_KEY_MAX_CHARS) throw ApiError.badRequest('The Resend API key is too long')
    resendKeyCiphertext = await encryptEmailSecret(c.env, c.get('userId'), key)
    resendKeyHint = key.slice(-4)
  }
  await writeEmailDeployment(c.env.DB, {
    domains,
    provider,
    resendFrom,
    ...(resendKeyCiphertext !== undefined ? { resendKeyCiphertext } : {}),
    ...(resendKeyHint !== undefined ? { resendKeyHint } : {}),
  })
  return c.json(await publicEmailDeployment(c.env, c.env.DB))
})

emailRoutes.get('/accounts', async (c) => {
  const rows = await listEmailAccounts(c.env.DB, c.get('userId'))
  return c.json(rows.map(toEmailAccount))
})

emailRoutes.post('/accounts', async (c) => {
  const body = await readJson<{ localPart?: unknown; domain?: unknown; displayName?: unknown; settings?: unknown }>(
    c,
    JSON_BODY_LIMITS.settings,
  )
  if (typeof body.localPart !== 'string' || typeof body.domain !== 'string') {
    throw ApiError.badRequest('A local part and a domain are required')
  }
  const address = buildAddress(body.localPart, body.domain, await effectiveEmailDomains(c.env, c.env.DB), c.env)
  if (await findEmailAccountByAddress(c.env.DB, address)) {
    throw new ApiError(409, 'email_account_exists', 'That address is already in use')
  }
  const settings = settingsFrom(body.settings)
  const row = await createEmailAccount(c.env.DB, {
    userId: c.get('userId'),
    address,
    displayName: typeof body.displayName === 'string' ? body.displayName : address.split('@')[0]!,
    settings: { ...settings, autoDraft: settings.autoDraft ?? true },
  })
  return c.json(toEmailAccount(row), 201)
})

emailRoutes.post('/accounts/ensure', async (c) => {
  const userId = c.get('userId')
  const wanted = configuredAddresses(c.env)
  if (!wanted.length) return c.json([])
  const existing = await listEmailAccounts(c.env.DB, userId)
  const known = new Set(existing.map((row) => row.address_normalized))
  const created = []
  for (const address of wanted) {
    if (known.has(address)) continue
    const [localPart, domain] = address.split('@')
    if (!localPart || !domain) continue
    try {
      const row = await createEmailAccount(c.env.DB, {
        userId,
        address,
        displayName: localPart,
      })
      created.push(toEmailAccount(row))
      known.add(address)
    } catch (error) {
      console.warn('[inkstone] configured mailbox could not be created:', (error as Error).message)
    }
  }
  return c.json(created, 201)
})

emailRoutes.get('/accounts/:id', async (c) => {
  const row = await requireAccount(c, c.req.param('id') ?? '')
  return c.json(toEmailAccount(row))
})

emailRoutes.get('/accounts/:id/export', async (c) => {
  const row = await requireAccount(c, c.req.param('id') ?? '')
  const userId = c.get('userId')
  const folderParam = c.req.query('folder')?.trim() ?? ''
  const yearParam = c.req.query('year')?.trim() ?? ''
  const folderId = folderParam ? (await resolveFolder(emailMailbox(c.env, row.id), folderParam)).id : undefined
  let year: number | undefined
  if (yearParam) {
    const parsed = Number(yearParam)
    if (!Number.isInteger(parsed) || parsed < 1970 || parsed > 2100) {
      throw ApiError.badRequest('The export year is not valid')
    }
    year = parsed
  }
  const release = await acquireLease(
    c.env.DB,
    `snapshot_lock:${userId}`,
    EXPORT_LEASE_TTL_MS,
    'A backup or export is already running. Try again later',
  )
  const abort = new AbortController()
  const heartbeat = setInterval(() => {
    void release.renew().then((ok) => {
      if (!ok) abort.abort(new Error('The export lease was lost'))
    }).catch((error) => {
      console.warn('[inkstone] Email export lease renewal failed:', error)
      abort.abort(error)
    })
  }, EXPORT_LEASE_RENEW_MS)
  let streaming = false
  const finish = async () => {
    clearInterval(heartbeat)
    await release()
  }
  try {
    const snapshot = await buildEmailExportSnapshot(c.env, userId, row.id, { folderId, year })
    let archive
    try {
      archive = createBackupArchive(snapshot)
    } catch (error) {
      if (error instanceof ApiError && error.status === 413) {
        throw new ApiError(413, 'email_export_too_large', error.message)
      }
      throw error
    }
    const fixed = new FixedLengthStream(archive.byteLength)
    const completed = archive.stream.pipeTo(fixed.writable, { signal: abort.signal }).catch((error) => {
      console.error('[inkstone] Streaming email export failed:', error)
    }).finally(finish)
    const response = new Response(fixed.readable as BodyInit, {
      headers: {
        'Content-Type': 'application/zip',
        'Content-Disposition': `attachment; filename="${archive.filename}"`,
        'Cache-Control': 'private, no-store',
      },
    })
    c.executionCtx.waitUntil(completed)
    streaming = true
    return response
  } finally {
    if (!streaming) await finish()
  }
})

emailRoutes.post('/accounts/:id/import/eml', async (c) => {
  const row = await requireAccount(c, c.req.param('id') ?? '')
  const mailbox = emailMailbox(c.env, row.id)
  const folderParam = c.req.query('folder')?.trim() ?? ''
  const folder = await resolveFolder(mailbox, folderParam || 'inbox')
  const declared = Number(c.req.header('content-length') ?? '')
  if (Number.isFinite(declared) && declared > EMAIL_ATTACHMENT_TOTAL_MAX_BYTES) {
    throw ApiError.tooLarge('The message file is too large to import')
  }
  const raw = new Uint8Array(await c.req.arrayBuffer())
  if (!raw.byteLength) throw ApiError.badRequest('The message file is empty')
  if (raw.byteLength > EMAIL_ATTACHMENT_TOTAL_MAX_BYTES) {
    throw ApiError.tooLarge('The message file is too large to import')
  }
  let parsed: Awaited<ReturnType<typeof PostalMime.parse>>
  try {
    parsed = await PostalMime.parse(raw, { attachmentEncoding: 'arraybuffer' })
  } catch {
    throw ApiError.badRequest('The message file could not be read as an email')
  }
  const html = parsed.html ?? ''
  const text = parsed.text ?? ''
  if (!html.trim() && !text.trim()) throw ApiError.badRequest('The message file has no body')
  if (utf8ByteLength(html || text) > EMAIL_BODY_MAX_BYTES) {
    throw ApiError.tooLarge('The message body is larger than the import limit')
  }
  const messageId = (parsed.messageId ?? '').trim().replace(/^<+/, '').replace(/>+$/, '') || null
  const date = parsed.date ? Date.parse(parsed.date) : Number.NaN
  const id = newId()
  const created = await mailbox.createEmail(folder.id, {
    id,
    subject: parsed.subject ?? '',
    sender: formatAddressList(parsed.from ? [parsed.from] : []) || row.address,
    recipient: formatAddressList(parsed.to) || row.address,
    cc: formatAddressList(parsed.cc) || null,
    bcc: formatAddressList(parsed.bcc) || null,
    date: Number.isFinite(date) ? date : Date.now(),
    body: html || text,
    bodySource: null,
    read: true,
    threadId: messageId ?? id,
    messageId,
    rawHeaders: JSON.stringify(parsed.headers.map((header) => ({ key: header.key, value: header.value }))),
    attachmentsSkipped: parsed.attachments.length > 0,
    hasAttachment: false,
    size: raw.byteLength,
  })
  if (!created) throw ApiError.badRequest('The mailbox did not accept the imported message')
  return c.json({ id, folderId: folder.id, attachmentsSkipped: parsed.attachments.length })
})

emailRoutes.get('/accounts/:id/auto-draft', async (c) => {
  const row = await requireAccount(c, c.req.param('id') ?? '')
  const job = await latestAutoDraftJob(c.env.DB, c.get('userId'), row.id)
  return c.json({
    status: job?.status ?? null,
    reason: job?.reason ?? null,
    attempts: job?.attempts ?? 0,
    updatedAt: job ? new Date(job.updated_at).toISOString() : null,
  })
})

emailRoutes.patch('/accounts/:id', async (c) => {
  const row = await requireAccount(c, c.req.param('id') ?? '')
  const body = await readJson<{ displayName?: unknown; settings?: unknown; expectedUpdatedAt?: unknown }>(c, JSON_BODY_LIMITS.settings)
  let expectedUpdatedAt: number | undefined
  if (body.expectedUpdatedAt !== undefined) {
    if (typeof body.expectedUpdatedAt !== 'number' || !Number.isSafeInteger(body.expectedUpdatedAt)) {
      throw ApiError.badRequest('The expected mailbox revision must be an integer timestamp')
    }
    expectedUpdatedAt = body.expectedUpdatedAt
  }
  const updated = await withEmailSettingsLock(c.env, row.id, async () => {
    const fresh = await getEmailAccount(c.env.DB, c.get('userId'), row.id)
    if (!fresh) throw mailboxNotFound()
    if (expectedUpdatedAt !== undefined && fresh.updated_at !== expectedUpdatedAt) {
      throw ApiError.conflict('The mailbox settings changed on another device', { server: toEmailAccount(fresh) })
    }
    const patch = body.settings === undefined ? undefined : settingsFrom(body.settings)
    const settings = patch === undefined
      ? undefined
      : { ...readAccountSettings(fresh.settings), ...patch }
    const saved = await updateEmailAccount(c.env.DB, c.get('userId'), row.id, {
      displayName: typeof body.displayName === 'string' ? body.displayName : undefined,
      settings,
      expectedUpdatedAt,
    })
    if (!saved) {
      const latest = await getEmailAccount(c.env.DB, c.get('userId'), row.id)
      if (latest) throw ApiError.conflict('The mailbox settings changed on another device', { server: toEmailAccount(latest) })
      throw mailboxNotFound()
    }
    return saved
  })
  return c.json(toEmailAccount(updated))
})

emailRoutes.delete('/accounts/:id', async (c) => {
  const row = await requireAccount(c, c.req.param('id') ?? '')
  const userId = c.get('userId')
  await queueEmailAccountDeletion(c.env.DB, userId, row.id)
  try {
    await emailMailbox(c.env, row.id).deleteAll()
  } catch (error) {
    console.error('[inkstone] mailbox object cleanup failed:', error)
    throw new ApiError(503, 'email_delete_failed', 'Mailbox data could not be deleted; retry the deletion')
  }
  const keys = await listEmailAttachmentKeys(c.env.DB, userId, row.id)
  const pending = await deleteEmailAttachmentObjects(c.env, userId, keys)
  if (pending) console.warn('[inkstone] Email attachment cleanup is pending for a deleted mailbox')
  await deleteEmailAttachmentsForAccount(c.env.DB, userId, row.id)
  const rawPending = await deleteEmailRawMimesForAccount(c.env, userId, row.id)
  if (rawPending.cleanupPending) console.warn('[inkstone] Email raw MIME cleanup is pending for a deleted mailbox')
  await deleteScheduledSendsForAccount(c.env.DB, userId, row.id)
  const removed = await deleteEmailAccount(c.env.DB, userId, row.id)
  if (!removed) throw mailboxNotFound()
  await finishEmailAccountDeletion(c.env.DB, userId, row.id)
  return c.body(null, 204)
})

emailRoutes.get('/accounts/:id/folders', async (c) => {
  const row = await requireAccount(c, c.req.param('id') ?? '')
  const folders = await emailMailbox(c.env, row.id).getFolders()
  return c.json(folders.map(toFolder))
})

emailRoutes.post('/accounts/:id/folders', async (c) => {
  const row = await requireAccount(c, c.req.param('id') ?? '')
  const mailbox = emailMailbox(c.env, row.id)
  const body = await readJson<{ name?: unknown; parentId?: unknown; color?: unknown }>(c, JSON_BODY_LIMITS.small)
  const name = readFolderName(body.name)
  const folders = await mailbox.getFolders()
  let parentId: string | null = null
  if (body.parentId !== undefined && body.parentId !== null) {
    if (typeof body.parentId !== 'string' || !body.parentId.trim()) {
      throw ApiError.badRequest('The parent folder must be a string or null')
    }
    const parent = matchFolder(folders, body.parentId)
    if (!parent) throw folderNotFound()
    parentId = parent.id
  }
  const refs = folderRefs(folders)
  if (!emailFolderDepthAllowed(refs, parentId)) {
    throw ApiError.badRequest('Folder nesting is limited to 5 levels')
  }
  if (emailFolderNameTaken(refs, parentId, name)) {
    throw new ApiError(409, 'email_folder_exists', 'A folder with that name already exists')
  }
  const folder = await mailbox.createFolder(name, parentId, readColor(body.color))
  if (!folder) throw new ApiError(409, 'email_folder_exists', 'A folder with that name already exists')
  return c.json(toFolder(folder), 201)
})

emailRoutes.patch('/accounts/:id/folders/:folderId', async (c) => {
  const row = await requireAccount(c, c.req.param('id') ?? '')
  const mailbox = emailMailbox(c.env, row.id)
  const folders = await mailbox.getFolders()
  const folder = matchFolder(folders, c.req.param('folderId') ?? '')
  if (!folder) throw folderNotFound()
  if (!folder.is_deletable) throw new ApiError(400, 'email_folder_reserved', 'System folders cannot be changed')
  const body = await readJson<{ name?: unknown; parentId?: unknown; color?: unknown; sortOrder?: unknown }>(
    c,
    JSON_BODY_LIMITS.small,
  )
  const patch: FolderPatch = {}
  if (body.name !== undefined) patch.name = readFolderName(body.name)
  if (body.parentId !== undefined) {
    if (body.parentId === null) patch.parentId = null
    else if (typeof body.parentId === 'string' && body.parentId.trim()) {
      const parent = matchFolder(folders, body.parentId)
      if (!parent) throw folderNotFound()
      patch.parentId = parent.id
    } else {
      throw ApiError.badRequest('The parent folder must be a string or null')
    }
  }
  if (body.color !== undefined) patch.color = readColor(body.color)
  if (body.sortOrder !== undefined) patch.sortOrder = readSortOrder(body.sortOrder)
  if (Object.keys(patch).length === 0) throw ApiError.badRequest('No folder changes were supplied')
  const refs = folderRefs(folders)
  if (patch.parentId !== undefined) {
    if (emailFolderWouldCycle(refs, folder.id, patch.parentId)) {
      throw ApiError.badRequest('A folder cannot be moved inside itself')
    }
    if (!emailFolderDepthAllowed(refs, patch.parentId, emailFolderSubtreeHeight(refs, folder.id))) {
      throw ApiError.badRequest('Folder nesting is limited to 5 levels')
    }
  }
  const nextParent = patch.parentId !== undefined ? patch.parentId : folder.parent_id ?? null
  const nextName = patch.name ?? folder.name
  if (emailFolderNameTaken(refs, nextParent, nextName, folder.id)) {
    throw new ApiError(409, 'email_folder_exists', 'A folder with that name already exists')
  }
  const updated = await mailbox.updateFolder(folder.id, patch)
  if (!updated) {
    const latest = await mailbox.getFolders()
    if (!latest.some((entry) => entry.id === folder.id)) throw folderNotFound()
    throw new ApiError(409, 'email_folder_exists', 'A folder with that name already exists')
  }
  return c.json(toFolder(updated))
})

emailRoutes.delete('/accounts/:id/folders/:folderId', async (c) => {
  const row = await requireAccount(c, c.req.param('id') ?? '')
  const mailbox = emailMailbox(c.env, row.id)
  const folder = await resolveFolder(mailbox, c.req.param('folderId') ?? '')
  if (!folder.is_deletable) throw new ApiError(400, 'email_folder_not_deletable', 'System folders cannot be deleted')
  const deleteEmails = booleanQuery(c.req.query('deleteEmails'), 'deleteEmails') ?? false
  const result = await mailbox.deleteFolder(folder.id, deleteEmails)
  if (!result) throw folderNotFound()
  if (result.deletedMessageIds.length) {
    const pending = await deleteEmailAttachmentsForMessages(c.env, c.get('userId'), result.deletedMessageIds)
    if (pending) console.warn('[inkstone] Email attachment cleanup is pending for a deleted folder')
    await removeRawMimes(c.env, c.get('userId'), row.id, result.deletedMessageIds, 'a deleted folder')
  }
  return c.body(null, 204)
})

emailRoutes.get('/accounts/:id/tags', async (c) => {
  const row = await requireAccount(c, c.req.param('id') ?? '')
  const tags = await emailMailbox(c.env, row.id).listTags()
  return c.json(tags.map(toTag))
})

emailRoutes.post('/accounts/:id/tags', async (c) => {
  const row = await requireAccount(c, c.req.param('id') ?? '')
  const body = await readJson<{ name?: unknown; color?: unknown }>(c, JSON_BODY_LIMITS.small)
  const name = readTagPath(body.name)
  const tag = await emailMailbox(c.env, row.id).createTag(name, readColor(body.color))
  if (!tag) throw new ApiError(409, 'conflict', 'A tag with that name already exists')
  return c.json(toTag(tag), 201)
})

emailRoutes.patch('/accounts/:id/tags/:tagId', async (c) => {
  const row = await requireAccount(c, c.req.param('id') ?? '')
  const mailbox = emailMailbox(c.env, row.id)
  const tag = await mailbox.getTag(tagIdParam(c.req.param('tagId') ?? ''))
  if (!tag) throw tagNotFound()
  const body = await readJson<{ name?: unknown; color?: unknown }>(c, JSON_BODY_LIMITS.small)
  const patch: TagPatch = {}
  if (body.name !== undefined) patch.name = readTagPath(body.name)
  if (body.color !== undefined) patch.color = readColor(body.color)
  if (Object.keys(patch).length === 0) throw ApiError.badRequest('No tag changes were supplied')
  const updated = await mailbox.updateTag(tag.id, patch)
  if (!updated) throw new ApiError(409, 'conflict', 'A tag with that name already exists')
  return c.json(toTag(updated))
})

emailRoutes.delete('/accounts/:id/tags/:tagId', async (c) => {
  const row = await requireAccount(c, c.req.param('id') ?? '')
  const mailbox = emailMailbox(c.env, row.id)
  const tagId = tagIdParam(c.req.param('tagId') ?? '')
  if (!(await mailbox.getTag(tagId))) throw tagNotFound()
  if (!(await mailbox.deleteTag(tagId))) throw tagNotFound()
  return c.body(null, 204)
})

emailRoutes.post('/accounts/:id/emails/:messageId/tags', async (c) => {
  const row = await requireAccount(c, c.req.param('id') ?? '')
  const mailbox = emailMailbox(c.env, row.id)
  const messageId = messageIdParam(c.req.param('messageId') ?? '')
  if (!(await mailbox.getEmail(messageId))) throw messageNotFound()
  const body = await readJson<{ tagId?: unknown; path?: unknown }>(c, JSON_BODY_LIMITS.small)
  let tag: TagRow | null = null
  if (body.tagId !== undefined) {
    if (typeof body.tagId !== 'string' || !isValidId(body.tagId)) {
      throw ApiError.badRequest('The tag id is not valid')
    }
    tag = await mailbox.getTag(body.tagId)
  } else if (body.path !== undefined) {
    tag = await mailbox.findTagByPath(readTagPath(body.path))
  } else {
    throw ApiError.badRequest('A tag id or path is required')
  }
  if (!tag) throw tagNotFound()
  if (!(await mailbox.attachTag(messageId, tag.id))) throw messageNotFound()
  return c.body(null, 204)
})

emailRoutes.delete('/accounts/:id/emails/:messageId/tags/:tagId', async (c) => {
  const row = await requireAccount(c, c.req.param('id') ?? '')
  const mailbox = emailMailbox(c.env, row.id)
  const messageId = messageIdParam(c.req.param('messageId') ?? '')
  if (!(await mailbox.getEmail(messageId))) throw messageNotFound()
  const tagId = tagIdParam(c.req.param('tagId') ?? '')
  if (!(await mailbox.getTag(tagId))) throw tagNotFound()
  await mailbox.detachTag(messageId, tagId)
  return c.body(null, 204)
})

emailRoutes.get('/accounts/:id/stats', async (c) => {
  const row = await requireAccount(c, c.req.param('id') ?? '')
  const stats = await emailMailbox(c.env, row.id).mailboxStats(Date.now())
  const attachmentBytes = await sumEmailAttachmentBytes(c.env.DB, c.get('userId'), row.id)
  return c.json({ ...stats, attachmentBytes } satisfies EmailMailboxStats)
})

emailRoutes.get('/accounts/:id/emails', async (c) => {
  const row = await requireAccount(c, c.req.param('id') ?? '')
  const mailbox = emailMailbox(c.env, row.id)
  const folderParam = c.req.query('folder')?.trim() ?? ''
  const threadId = c.req.query('thread_id')?.trim() || undefined
  const tag = tagQuery(c)
  const threaded = booleanQuery(c.req.query('threaded'), 'threaded') ?? false
  const important = booleanQuery(c.req.query('is_important'), 'is_important')
  const muted = booleanQuery(c.req.query('is_muted'), 'is_muted')
  const focused = booleanQuery(c.req.query('focused'), 'focused')
  const followUp = booleanQuery(c.req.query('is_followup'), 'is_followup')
  const snoozed = booleanQuery(c.req.query('is_snoozed'), 'is_snoozed')
  const isRead = booleanQuery(c.req.query('is_read'), 'is_read')
  let folder: string | undefined
  if (folderParam) folder = (await resolveFolder(mailbox, folderParam)).id
  else if (!threadId && !tag) folder = 'inbox'
  const { page, limit } = pageParams(c)
  const sortDirection = (c.req.query('sortDirection') ?? '').toUpperCase() === 'ASC' ? 'ASC' : 'DESC'
  const options = {
    folder,
    tag,
    threadId,
    important,
    muted,
    focused,
    followUp,
    snoozed,
    isRead,
    page,
    limit,
    sortColumn: c.req.query('sortColumn'),
    sortDirection,
  } as const
  const filtered = important !== undefined || muted !== undefined || focused !== undefined
    || followUp !== undefined || snoozed !== undefined || isRead !== undefined
  const grouped = threaded && Boolean(folder) && !threadId && !tag && !filtered
  const rows = grouped ? await mailbox.getThreadedEmails(options) : await mailbox.getEmails(options)
  const totalCount = grouped
    ? await mailbox.countThreadedEmails(folder!)
    : await mailbox.countEmails({ folder, tag, threadId, important, muted, focused, followUp, snoozed, isRead })
  return c.json({ emails: rows.map((entry) => toSummary(entry as unknown as SummaryRow)), totalCount })
})

emailRoutes.get('/accounts/:id/emails/:messageId', async (c) => {
  const row = await requireAccount(c, c.req.param('id') ?? '')
  const id = messageIdParam(c.req.param('messageId') ?? '')
  const message = await emailMailbox(c.env, row.id).getEmail(id)
  if (!message) throw messageNotFound()
  return c.json(toMessage(message, await messageAttachments(c.env, c.get('userId'), message)))
})

emailRoutes.get('/accounts/:id/emails/:messageId/raw', rawMimeResponse)

emailRoutes.on('HEAD', '/accounts/:id/emails/:messageId/raw', rawMimeResponse)

emailRoutes.patch('/accounts/:id/emails/:messageId', async (c) => {
  const row = await requireAccount(c, c.req.param('id') ?? '')
  const id = messageIdParam(c.req.param('messageId') ?? '')
  const body = await readJson<{ read?: unknown; starred?: unknown; important?: unknown; muted?: unknown; focused?: unknown }>(
    c,
    JSON_BODY_LIMITS.small,
  )
  const patch: { read?: boolean; starred?: boolean; important?: boolean; muted?: boolean; focused?: boolean } = {}
  if (body.read !== undefined) {
    if (typeof body.read !== 'boolean') throw ApiError.badRequest('The read flag must be a boolean')
    patch.read = body.read
  }
  if (body.starred !== undefined) {
    if (typeof body.starred !== 'boolean') throw ApiError.badRequest('The starred flag must be a boolean')
    patch.starred = body.starred
  }
  if (body.important !== undefined) {
    if (typeof body.important !== 'boolean') throw ApiError.badRequest('The important flag must be a boolean')
    patch.important = body.important
  }
  if (body.muted !== undefined) {
    if (typeof body.muted !== 'boolean') throw ApiError.badRequest('The muted flag must be a boolean')
    patch.muted = body.muted
  }
  if (body.focused !== undefined) {
    if (typeof body.focused !== 'boolean') throw ApiError.badRequest('The focused flag must be a boolean')
    patch.focused = body.focused
  }
  if (Object.keys(patch).length === 0) {
    throw ApiError.badRequest('A read, starred, important, muted or focused flag is required')
  }
  const message = await emailMailbox(c.env, row.id).updateEmail(id, patch)
  if (!message) throw messageNotFound()
  return c.json(toMessage(message, await messageAttachments(c.env, c.get('userId'), message)))
})

emailRoutes.delete('/accounts/:id/emails/:messageId', async (c) => {
  const row = await requireAccount(c, c.req.param('id') ?? '')
  const id = messageIdParam(c.req.param('messageId') ?? '')
  const mailbox = emailMailbox(c.env, row.id)
  const permanent = booleanQuery(c.req.query('permanent'), 'permanent') ?? false
  if (!permanent) {
    if (!(await mailbox.trashEmail(id))) throw messageNotFound()
    return c.body(null, 204)
  }
  if (!(await mailbox.deleteEmail(id))) throw messageNotFound()
  const pending = await deleteEmailAttachmentsForMessages(c.env, c.get('userId'), [id])
  if (pending) console.warn('[inkstone] Email attachment cleanup is pending for a deleted message')
  await removeRawMimes(c.env, c.get('userId'), row.id, [id], 'a deleted message')
  return c.body(null, 204)
})

emailRoutes.post('/accounts/:id/emails/:messageId/restore', async (c) => {
  const row = await requireAccount(c, c.req.param('id') ?? '')
  const id = messageIdParam(c.req.param('messageId') ?? '')
  if (!(await emailMailbox(c.env, row.id).restoreEmail(id))) {
    throw new ApiError(404, 'email_not_in_trash', 'Email is not in the trash')
  }
  return c.body(null, 204)
})

emailRoutes.post('/accounts/:id/emails/:messageId/unsubscribe', async (c) => {
  const row = await requireAccount(c, c.req.param('id') ?? '')
  const id = messageIdParam(c.req.param('messageId') ?? '')
  const body = await readJson<{ url?: unknown }>(c, JSON_BODY_LIMITS.small)
  if (typeof body.url !== 'string') throw ApiError.badRequest('The unsubscribe address is required')
  const message = await emailMailbox(c.env, row.id).getEmail(id)
  if (!message) throw messageNotFound()
  const action = emailUnsubscribeAction(parseHeaders(message.raw_headers))
  if (!action?.oneClick || !action.url || action.url !== body.url) {
    throw ApiError.badRequest('This message does not offer one-click unsubscribe at that address')
  }
  const target = publicRemoteHttpsUrl(action.url)
  if (!target) throw ApiError.badRequest('The unsubscribe address is not allowed')
  let response: Response
  try {
    response = await fetch(target, {
      method: 'POST',
      redirect: 'manual',
      signal: AbortSignal.timeout(UNSUBSCRIBE_TIMEOUT_MS),
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        'Accept': 'text/plain, */*',
      },
      body: 'List-Unsubscribe=One-Click',
    })
  } catch {
    throw new ApiError(502, 'email_unsubscribe_failed', 'The unsubscribe request could not be sent')
  }
  await readCapped(response, UNSUBSCRIBE_MAX_RESPONSE_BYTES)
  if (!response.ok) {
    throw new ApiError(502, 'email_unsubscribe_failed', 'The unsubscribe request was refused')
  }
  return c.json({ ok: true })
})

emailRoutes.post('/accounts/:id/emails/:messageId/snooze', async (c) => {
  const row = await requireAccount(c, c.req.param('id') ?? '')
  const id = messageIdParam(c.req.param('messageId') ?? '')
  const body = await readJson<{ until?: unknown }>(c, JSON_BODY_LIMITS.small)
  const until = snoozeUntil(body.until)
  const mailbox = emailMailbox(c.env, row.id)
  const message = await mailbox.getEmail(id)
  if (!message) throw messageNotFound()
  if (message.folder_id !== 'inbox' && message.folder_id !== 'archive') {
    const folder = (await mailbox.getFolders()).find((entry) => entry.id === message.folder_id)
    if (!folder?.is_deletable) throw ApiError.badRequest('This message cannot be snoozed')
  }
  const updated = await mailbox.snoozeEmail(id, until)
  if (!updated) throw messageNotFound()
  if (!updated.snoozed_until) throw new ApiError(500, 'internal', 'The message could not be snoozed')
  return c.json({
    id,
    snoozedUntil: new Date(updated.snoozed_until).toISOString(),
  } satisfies EmailSnoozeResult)
})

emailRoutes.delete('/accounts/:id/emails/:messageId/snooze', async (c) => {
  const row = await requireAccount(c, c.req.param('id') ?? '')
  const id = messageIdParam(c.req.param('messageId') ?? '')
  const message = await emailMailbox(c.env, row.id).clearSnooze(id)
  if (!message) throw messageNotFound()
  return c.body(null, 204)
})

emailRoutes.post('/accounts/:id/emails/:messageId/follow-up', async (c) => {
  const row = await requireAccount(c, c.req.param('id') ?? '')
  const id = messageIdParam(c.req.param('messageId') ?? '')
  const body = await readJson<{ at?: unknown }>(c, JSON_BODY_LIMITS.small)
  if (body.at === undefined) throw ApiError.badRequest('A follow-up time or null is required')
  const at = followUpAt(body.at)
  const message = await emailMailbox(c.env, row.id).setFollowUp(id, at)
  if (!message) throw messageNotFound()
  return c.json(toMessage(message, await messageAttachments(c.env, c.get('userId'), message)))
})

emailRoutes.post('/accounts/:id/emails/:messageId/move', async (c) => {
  const row = await requireAccount(c, c.req.param('id') ?? '')
  const id = messageIdParam(c.req.param('messageId') ?? '')
  const body = await readJson<{ folderId?: unknown }>(c, JSON_BODY_LIMITS.small)
  if (typeof body.folderId !== 'string' || !body.folderId.trim()) {
    throw ApiError.badRequest('A target folder is required')
  }
  const mailbox = emailMailbox(c.env, row.id)
  const folder = await resolveFolder(mailbox, body.folderId)
  const moved = folder.id === 'trash' ? (await mailbox.trashEmail(id)) !== null : await mailbox.moveEmail(id, folder.id)
  if (!moved) throw messageNotFound()
  return c.body(null, 204)
})

emailRoutes.post('/accounts/:id/emails/batch', async (c) => {
  const row = await requireAccount(c, c.req.param('id') ?? '')
  const body = await readJson<{ ids?: unknown; action?: unknown; folderId?: unknown }>(c, JSON_BODY_LIMITS.small)
  if (!Array.isArray(body.ids) || body.ids.length === 0) {
    throw ApiError.badRequest('A non-empty list of message ids is required')
  }
  if (body.ids.length > EMAIL_BATCH_MAX_MESSAGES) {
    throw ApiError.badRequest(`At most ${EMAIL_BATCH_MAX_MESSAGES} messages can be changed at once`)
  }
  const ids: string[] = []
  for (const value of body.ids) {
    if (typeof value !== 'string' || !isValidId(value)) {
      throw ApiError.badRequest('Every message id must be valid')
    }
    if (!ids.includes(value)) ids.push(value)
  }
  const action = readBatchAction(body.action)
  const mailbox = emailMailbox(c.env, row.id)
  let folderId: string | undefined
  if (action === 'move') {
    if (typeof body.folderId !== 'string' || !body.folderId.trim()) {
      throw ApiError.badRequest('A target folder is required')
    }
    folderId = (await resolveFolder(mailbox, body.folderId)).id
  }
  const result = await mailbox.batchUpdate(ids, action, folderId)
  return c.json({ updated: result.updated } satisfies EmailBatchResult)
})

emailRoutes.get('/accounts/:id/trash', async (c) => {
  const row = await requireAccount(c, c.req.param('id') ?? '')
  const mailbox = emailMailbox(c.env, row.id)
  const { page, limit } = pageParams(c)
  const rows = await mailbox.listTrash({ page, limit })
  const totalCount = await mailbox.countTrash()
  return c.json({ emails: rows.map((entry) => toSummary(entry as unknown as SummaryRow)), totalCount })
})

emailRoutes.delete('/accounts/:id/trash', async (c) => {
  const row = await requireAccount(c, c.req.param('id') ?? '')
  if (booleanQuery(c.req.query('confirm'), 'confirm') !== true) {
    throw ApiError.badRequest('Emptying the trash requires confirm=true')
  }
  const ids = await emailMailbox(c.env, row.id).emptyTrash()
  const pending = await deleteEmailAttachmentsForMessages(c.env, c.get('userId'), ids)
  if (pending) console.warn('[inkstone] Email attachment cleanup is pending for an emptied trash')
  await removeRawMimes(c.env, c.get('userId'), row.id, ids, 'an emptied trash')
  return c.body(null, 204)
})

emailRoutes.get('/accounts/:id/threads/:threadId', async (c) => {
  const row = await requireAccount(c, c.req.param('id') ?? '')
  const threadId = c.req.param('threadId') ?? ''
  if (!threadId) return c.json([])
  const rows = await emailMailbox(c.env, row.id).getThreadEmails(threadId)
  const attachments = await loadEmailAttachments(c.env.DB, c.get('userId'), rows.map((entry) => entry.id))
  return c.json(rows.map((entry) => toMessage(entry, attachments.get(entry.id) ?? [])))
})

emailRoutes.post('/accounts/:id/threads/:threadId/read', async (c) => {
  const row = await requireAccount(c, c.req.param('id') ?? '')
  const threadId = c.req.param('threadId') ?? ''
  if (threadId) await emailMailbox(c.env, row.id).markThreadRead(threadId)
  return c.body(null, 204)
})

emailRoutes.post('/accounts/:id/threads/:threadId/mute', async (c) => {
  const row = await requireAccount(c, c.req.param('id') ?? '')
  const threadId = c.req.param('threadId') ?? ''
  if (!threadId) throw messageNotFound()
  const body = await readJson<{ muted?: unknown }>(c, JSON_BODY_LIMITS.small)
  if (typeof body.muted !== 'boolean') throw ApiError.badRequest('The muted flag must be a boolean')
  const updated = await emailMailbox(c.env, row.id).muteThread(threadId, body.muted)
  if (updated === 0) throw messageNotFound()
  return c.body(null, 204)
})

emailRoutes.get('/accounts/:id/search', async (c) => {
  const row = await requireAccount(c, c.req.param('id') ?? '')
  const mailbox = emailMailbox(c.env, row.id)
  const folderParam = c.req.query('folder')?.trim() ?? ''
  const folder = folderParam ? (await resolveFolder(mailbox, folderParam)).id : undefined
  const { page, limit } = pageParams(c)
  const options = {
    query: c.req.query('query')?.trim() || undefined,
    from: c.req.query('from')?.trim() || undefined,
    to: c.req.query('to')?.trim() || undefined,
    cc: c.req.query('cc')?.trim() || undefined,
    subject: c.req.query('subject')?.trim() || undefined,
    folder,
    tag: tagQuery(c),
    dateStart: dateQuery(c.req.query('date_start'), 'date_start'),
    dateEnd: dateQuery(c.req.query('date_end'), 'date_end'),
    isRead: booleanQuery(c.req.query('is_read'), 'is_read'),
    isStarred: booleanQuery(c.req.query('is_starred'), 'is_starred'),
    important: booleanQuery(c.req.query('is_important'), 'is_important'),
    muted: booleanQuery(c.req.query('is_muted'), 'is_muted'),
    focused: booleanQuery(c.req.query('is_focused'), 'is_focused'),
    followUp: booleanQuery(c.req.query('is_followup'), 'is_followup'),
    snoozed: booleanQuery(c.req.query('is_snoozed'), 'is_snoozed'),
    hasAttachment: booleanQuery(c.req.query('has_attachment'), 'has_attachment'),
    page,
    limit,
  }
  const rows = await mailbox.searchEmails(options)
  const totalCount = await mailbox.countSearchResults(options)
  return c.json({
    emails: rows.map((entry) => {
      const summary = toSummary(entry as unknown as SummaryRow)
      return { ...summary, folderName: (entry as unknown as SummaryRow).folder_name ?? null }
    }),
    totalCount,
  } satisfies EmailListResponse)
})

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
  if (body.threadId !== undefined && body.threadId !== null && body.threadId !== '' && typeof body.threadId !== 'string') {
    throw draftInvalid('The thread id must be a string')
  }
  const mailbox = emailMailbox(c.env, row.id)
  let existing: EmailRow | null = null
  if (draftId) {
    existing = await mailbox.getEmail(draftId)
    if (!existing || existing.folder_id !== 'draft') throw messageNotFound()
  }
  const inReplyTo = typeof body.inReplyTo === 'string' && body.inReplyTo ? body.inReplyTo : null
  let threadId = typeof body.threadId === 'string' && body.threadId ? body.threadId : existing?.thread_id ?? null
  if (!threadId && inReplyTo) {
    const original = await mailbox.getEmail(inReplyTo)
    threadId = original?.thread_id ?? inReplyTo
  }
  const id = draftId ?? newId()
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
      const latest = await mailbox.getEmail(draftId)
      throw ApiError.conflict('The draft changed on another device', latest ? {
        server: {
          id: latest.id,
          subject: latest.subject,
          recipient: latest.recipient,
          cc: latest.cc,
          bcc: latest.bcc,
          body: latest.body,
          bodySource: latest.body_source,
          updatedAt: latest.updated_at,
        },
      } : undefined)
    }
    throw draftInvalid('The draft could not be saved')
  }
  return c.json({ draftId: saved.id, updatedAt: saved.updatedAt }, draftId ? 200 : 201)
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
  return c.json({
    attachmentId,
    contentId: inline ? contentId : attachment.content_id,
    disposition: inline ? 'inline' : attachment.disposition ?? 'attachment',
  })
})

emailRoutes.delete('/accounts/:id/drafts/:draftId/attachments/:attachmentId', async (c) => {
  const row = await requireAccount(c, c.req.param('id') ?? '')
  const draftId = messageIdParam(c.req.param('draftId') ?? '')
  const attachmentId = attachmentIdParam(c.req.param('attachmentId') ?? '')
  const attachment = await getEmailAttachmentRow(c.env.DB, c.get('userId'), attachmentId)
  if (!attachment || attachment.email_id !== draftId) throw attachmentNotFound()
  if (attachment.locked) throw new ApiError(409, 'email_attachment_locked', 'The attachment can no longer be changed')
  const objectKey = await unlinkEmailAttachment(c.env.DB, c.get('userId'), attachmentId, draftId)
  if (!objectKey) throw attachmentNotFound()
  const pending = await deleteEmailAttachmentObject(c.env, c.get('userId'), objectKey)
  if (pending) console.warn('[inkstone] Email attachment cleanup is pending for an unlinked draft attachment')
  const remaining = await countEmailAttachments(c.env.DB, c.get('userId'), draftId)
  await emailMailbox(c.env, row.id).setHasAttachment(draftId, remaining > 0)
  return c.body(null, 204)
})

emailRoutes.get('/images', async (c) => {
  let current = publicRemoteHttpsUrl(c.req.query('url') ?? '')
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
      const next = publicRemoteHttpsUrl(new URL(location, current).href)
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
