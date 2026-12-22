/** Email config and account route registration. */
import type { Hono } from 'hono'
import type { AppBindings } from '../env'
import PostalMime from 'postal-mime'
import { EMAIL_ATTACHMENT_TOTAL_MAX_BYTES, EMAIL_BODY_MAX_BYTES, EmailConfig } from '@shared/email/model'
import { formatAddressList } from '../email/mailbox'
import { EMAIL_RESEND_KEY_MAX_CHARS, isValidDeploymentDomain, isValidResendFrom, normalizeDeploymentDomains, type EmailDeploymentPatch, type EmailSendingProvider } from '@shared/email/deployment'
import { isValidEmailDisplayName } from '@shared/email/format'
import { utf8ByteLength } from '@shared/text-utils'
import { createBackupArchive } from '../backup/archive'
import { buildEmailExportSnapshot } from '../backup/snapshot'
import { ApiError } from '../lib/errors'
import { newId } from '../lib/id'
import { acquireLease } from '../lib/lease'
import { JSON_BODY_LIMITS, readJson } from '../lib/request'
import { deleteScheduledSendsForAccount } from '../email/scheduled-send'
import { effectiveEmailDomains, publicEmailDeployment, readEmailDeployment, writeEmailDeployment } from '../email/deployment'
import { encryptEmailSecret } from '../lib/crypto'
import { createEmailAccount, deleteEmailAccount, deleteEmailAttachmentsForAccount, findEmailAccountByAddress, finishEmailAccountDeletion, getEmailAccount, latestAutoDraftJob, listEmailAccounts, listEmailAttachmentKeys, queueEmailAccountDeletion, readAccountSettings, toEmailAccount, updateEmailAccount } from '../email/account-store'
import { deleteEmailAttachmentObjects } from '../email/attachments'
import { emailMailbox } from '../email/mailbox-stub'
import { deleteEmailRawMimesForAccount } from '../email/raw-mime'
import { withEmailSettingsLock } from '../email/settings-lock'
import { settingsFrom } from '../email/settings'
import { buildAddress, configuredAddresses } from '../email/address-validation'
import { accountTimeZone } from '../db/schema-todo'
import { EXPORT_LEASE_RENEW_MS, EXPORT_LEASE_TTL_MS, mailboxNotFound, requireAccount, resolveFolder } from './email-support'

/** Email config and account route registration. */
export function registerEmailAccountRoutes(emailRoutes: Hono<AppBindings>): void {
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
    timeZone: await accountTimeZone(c.env.DB, c.get('userId')),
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
  if (body.displayName !== undefined && typeof body.displayName !== 'string') {
    throw ApiError.badRequest('The display name must be a string')
  }
  const displayName = typeof body.displayName === 'string' ? body.displayName.trim() : ''
  if (displayName && !isValidEmailDisplayName(displayName)) {
    throw ApiError.badRequest('The display name is not valid')
  }
  if (await findEmailAccountByAddress(c.env.DB, address)) {
    throw new ApiError(409, 'email_account_exists', 'That address is already in use')
  }
  const settings = settingsFrom(body.settings)
  const row = await createEmailAccount(c.env.DB, {
    userId: c.get('userId'),
    address,
    displayName: displayName || address.split('@')[0]!,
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
    const timeZone = await accountTimeZone(c.env.DB, userId)
    const snapshot = await buildEmailExportSnapshot(c.env, userId, row.id, { folderId, year, timeZone })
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
  if (body.displayName !== undefined && typeof body.displayName !== 'string') {
    throw ApiError.badRequest('The display name must be a string')
  }
  const displayName = typeof body.displayName === 'string' ? body.displayName.trim() : undefined
  if (displayName && !isValidEmailDisplayName(displayName)) {
    throw ApiError.badRequest('The display name is not valid')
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
      displayName,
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
}
