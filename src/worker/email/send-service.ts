import type { EmailSendInput, EmailSendResult } from '@shared/email/model'
import { buildOutgoingHeaders, buildThreadingHeaders, formatMessageId, loadOutgoingAttachments, normalizeRecipients, outgoingMessageId, replyToHeader, sendViaProvider, sendFailureDisposition, validateBody, type SendBindingParams } from './outbound'
import { formatEmailAddress } from '@shared/email/format'
import { ApiError } from '../lib/errors'
import { sha256Hex } from '../lib/encoding'
import type { Env } from '../env'
import { readAccountSettings, type EmailAccountRow } from './account-store'
import { emailMailbox } from './mailbox-stub'
import type { EmailRow } from './mailbox-store'
import { loadEmailAttachments, lockEmailAttachments } from './attachments'
import { rememberRecipientAddresses } from './contacts'
import { reserveEmailSendBudget } from './send-budget'

export function sender(account: EmailAccountRow): string | { email: string; name: string } {
  return account.display_name && account.display_name !== account.address
    ? { email: account.address, name: account.display_name }
    : account.address
}

export function headerList(
  account: EmailAccountRow,
  input: EmailSendInput,
  outgoingId: string,
  threading?: Record<string, string>,
): string {
  const to = normalizeRecipients(input.to, 'to')
  const cc = normalizeRecipients(input.cc, 'cc')
  const bcc = normalizeRecipients(input.bcc, 'bcc')
  const headers = threading ?? {
    ...(input.inReplyTo ? buildThreadingHeaders(input.inReplyTo, []) : {}),
    ...replyToHeader(readAccountSettings(account.settings)),
  }
  return JSON.stringify([
    { key: 'from', value: formatEmailAddress(account.display_name, account.address) },
    { key: 'to', value: to.join(', ') },
    ...(cc.length ? [{ key: 'cc', value: cc.join(', ') }] : []),
    ...(bcc.length ? [{ key: 'bcc', value: bcc.join(', ') }] : []),
    { key: 'subject', value: input.subject },
    { key: 'date', value: new Date().toISOString() },
    { key: 'message-id', value: formatMessageId(outgoingId) },
    ...Object.entries(headers).map(([key, value]) => ({ key: key.toLowerCase(), value })),
  ])
}

export async function alreadySent(env: Env, accountId: string, messageId: string): Promise<EmailSendResult | null> {
  const row = await emailMailbox(env, accountId).getEmail(messageId)
  if (!row) return null
  if (row.delivery_status !== 'sent' && row.delivery_status !== 'pending' && row.delivery_status !== 'failed' && row.delivery_status !== 'unknown') {
    throw ApiError.conflict('The email delivery status is unconfirmed')
  }
  return {
    id: messageId,
    status: row.delivery_status,
    ...(row.delivery_status === 'sent' && row.provider_message_id ? { messageId: row.provider_message_id } : {}),
    ...((row.delivery_status === 'failed' || row.delivery_status === 'unknown') && row.delivery_error ? { error: row.delivery_error } : {}),
  }
}

interface DeliveryMailbox {
  updateDelivery(id: string, status: string, error: string | null, providerMessageId?: string | null): Promise<void>
}

async function persistDelivery(
  mailbox: DeliveryMailbox,
  messageId: string,
  status: 'sent' | 'failed' | 'unknown',
  error: string | null,
  providerMessageId: string | null,
): Promise<boolean> {
  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      await mailbox.updateDelivery(messageId, status, error, providerMessageId)
      return true
    } catch (cause) {
      if (attempt === 2) {
        console.error('[inkstone] email delivery status could not be stored:', status, (cause as Error).message)
        return false
      }
      await new Promise((resolve) => setTimeout(resolve, 25 * (attempt + 1)))
    }
  }
  return false
}

function deliveryFailure(error: unknown): { status: 'failed' | 'unknown'; message: string } {
  const message = error instanceof Error ? error.message : 'The email could not be sent'
  if (sendFailureDisposition(error) === 'rejected') return { status: 'failed', message }
  return { status: 'unknown', message: `Delivery status is unknown: ${message}` }
}

export async function deliverStoredMessage(
  env: Env,
  userId: string,
  mailbox: DeliveryMailbox,
  messageId: string,
  params: SendBindingParams,
): Promise<EmailSendResult> {
  try {
    const sent = await sendViaProvider(env, userId, params)
    await persistDelivery(mailbox, messageId, 'sent', null, sent.messageId)
    return { id: messageId, status: 'sent', messageId: sent.messageId }
  } catch (error) {
    const failure = deliveryFailure(error)
    await persistDelivery(mailbox, messageId, failure.status, failure.message, null)
    return { id: messageId, status: failure.status, error: failure.message }
  }
}

export interface DraftSendOutcome {
  result: EmailSendResult
  replayed: boolean
}

export async function sendDraftEmail(
  env: Env,
  userId: string,
  account: EmailAccountRow,
  draftId: string,
  input: EmailSendInput,
  options: { attachmentMode?: 'merge' | 'snapshot' } = {},
): Promise<DraftSendOutcome> {
  const mailbox = emailMailbox(env, account.id)
  let draft = await mailbox.getEmail(draftId)
  if (!draft || (draft.folder_id !== 'draft' && draft.folder_id !== 'sent')) throw ApiError.notFound('Draft not found')
  const to = normalizeRecipients(input.to, 'to')
  const cc = normalizeRecipients(input.cc, 'cc')
  const bcc = normalizeRecipients(input.bcc, 'bcc')
  const body = validateBody(input)
  const loadAttachments = async () => await loadOutgoingAttachments(env, userId, draftId, [...new Set([
    ...(input.attachmentIds ?? []),
    ...(options.attachmentMode === 'snapshot'
      ? []
      : ((await loadEmailAttachments(env.DB, userId, [draftId])).get(draftId) ?? []).map((entry) => entry.id)),
  ])], true)
  const operationId = input.operationId.trim()
  let attachments: Awaited<ReturnType<typeof loadAttachments>> | undefined
  const requestHash = await sha256Hex(JSON.stringify({ mode: 'draft', account: account.id, draftId, input }))
  const claim = await mailbox.claimOperation(operationId, requestHash, draftId)
  if (claim.status === 'conflict') throw ApiError.conflict('operationId was already used with different arguments')
  if (claim.status === 'duplicate') {
    const current = await mailbox.getEmail(draftId)
    if (current?.folder_id === 'draft' && current.delivery_status === null) {
      draft = current
      attachments ??= await loadAttachments()
    } else {
      const result = await alreadySent(env, account.id, draftId)
      if (!result) throw ApiError.notFound('Draft not found')
      return { result, replayed: true }
    }
  }
  if (draft.folder_id !== 'draft') throw ApiError.notFound('Draft not found')
  const rate = await reserveEmailSendBudget(env, userId)
  if (rate) throw new ApiError(429, 'email_rate_limited', rate)
  attachments ??= await loadAttachments()
  let references: string[] = []
  let threadId = draft.thread_id || draftId
  let inReplyTo = draft.in_reply_to
  const original = inReplyTo ? await mailbox.getEmail(inReplyTo) : null
  if (original) {
    try {
      const parsed: unknown = JSON.parse(original.email_references ?? '[]')
      references = Array.isArray(parsed) ? parsed.filter((entry): entry is string => typeof entry === 'string') : []
    } catch {
      references = []
    }
    const originalMsgId = original.message_id || original.id
    references = [...references, originalMsgId]
    inReplyTo = originalMsgId
    threadId = original.thread_id || original.id
  }
  const outgoingId = outgoingMessageId(draftId, account.address)
  const headers = buildOutgoingHeaders(outgoingId, {
    ...(inReplyTo ? buildThreadingHeaders(inReplyTo, references) : {}),
    ...replyToHeader(readAccountSettings(account.settings)),
  })
  const hasHeaders = Object.keys(headers).length > 0
  const moved = await mailbox.sendDraft(draftId, {
    body: body.html,
    bodySource: input.body,
    messageId: outgoingId,
    date: Date.now(),
    sender: account.address,
    recipient: to.join(', '),
    cc: cc.length ? cc.join(', ') : null,
    bcc: bcc.length ? bcc.join(', ') : null,
    inReplyTo,
    threadId,
    emailReferences: references.length ? JSON.stringify(references) : null,
    rawHeaders: headerList(account, input, outgoingId, headers),
    subject: input.subject,
  })
  if (!moved) throw ApiError.notFound('Draft not found')
  const result = await deliverStoredMessage(env, userId, mailbox, draftId, {
    to: to.length === 1 ? to[0]! : to,
    cc: cc.length ? (cc.length === 1 ? cc[0]! : cc) : undefined,
    bcc: bcc.length ? (bcc.length === 1 ? bcc[0]! : bcc) : undefined,
    from: sender(account),
    subject: input.subject,
    html: body.html,
    text: body.text,
    ...(attachments.length ? { attachments } : {}),
    ...(hasHeaders ? { headers } : {}),
    idempotencyKey: operationId,
  })
  if (result.status !== 'sent') return { result, replayed: false }
  try {
    await lockEmailAttachments(env.DB, userId, draftId)
  } catch (error) {
    console.warn('[inkstone] sent attachments could not be locked:', (error as Error).message)
  }
  void rememberRecipientAddresses(env.DB, userId, [...to, ...cc, ...bcc]).catch((error) => {
    console.warn('[inkstone] sent recipients could not be saved as contacts:', (error as Error).message)
  })
  if (inReplyTo) {
    try {
      await mailbox.markThreadRead(threadId)
    } catch (error) {
      console.warn('[inkstone] sent thread could not be marked read:', (error as Error).message)
    }
  }
  return { result, replayed: false }
}

export async function sendStoredEmail(
  env: Env,
  userId: string,
  account: EmailAccountRow,
  row: EmailRow,
): Promise<EmailSendResult> {
  if (row.delivery_status !== 'failed') {
    throw new ApiError(409, 'email_not_retryable', 'Only a failed send can be retried')
  }
  const mailbox = emailMailbox(env, account.id)
  const rate = await reserveEmailSendBudget(env, userId)
  if (rate) throw new ApiError(429, 'email_rate_limited', rate)
  const to = normalizeRecipients(row.recipient, 'to')
  const cc = normalizeRecipients(row.cc ?? undefined, 'cc')
  const bcc = normalizeRecipients(row.bcc ?? undefined, 'bcc')
  const references = (() => {
    try {
      const parsed: unknown = JSON.parse(row.email_references ?? '[]')
      return Array.isArray(parsed) ? parsed.filter((entry): entry is string => typeof entry === 'string') : []
    } catch {
      return []
    }
  })()
  const outgoingId = row.message_id || outgoingMessageId(row.id, account.address)
  const headers = buildOutgoingHeaders(outgoingId, {
    ...(row.in_reply_to ? buildThreadingHeaders(row.in_reply_to, references) : {}),
    ...replyToHeader(readAccountSettings(account.settings)),
  })
  const hasHeaders = Object.keys(headers).length > 0
  let attachments: Awaited<ReturnType<typeof loadOutgoingAttachments>> = []
  if (row.has_attachment) {
    const attached = (await loadEmailAttachments(env.DB, userId, [row.id])).get(row.id) ?? []
    attachments = await loadOutgoingAttachments(env, userId, row.id, attached.map((entry) => entry.id), false)
  }
  if (!(await mailbox.claimDeliveryRetry(row.id))) {
    throw new ApiError(409, 'email_not_retryable', 'Only a failed send can be retried')
  }
  const idempotencyKey = (await mailbox.deliveryOperationId(row.id)) ?? `email-retry:${row.id}`
  const result = await deliverStoredMessage(env, userId, mailbox, row.id, {
    to: to.length === 1 ? to[0]! : to,
    cc: cc.length ? (cc.length === 1 ? cc[0]! : cc) : undefined,
    bcc: bcc.length ? (bcc.length === 1 ? bcc[0]! : bcc) : undefined,
    from: sender(account),
    subject: row.subject,
    html: row.body,
    text: validateBody({ to: row.recipient, subject: row.subject, body: row.body_source ?? '', bodyHtml: row.body, operationId: 'retry' }).text,
    ...(attachments.length ? { attachments } : {}),
    ...(hasHeaders ? { headers } : {}),
    idempotencyKey,
  })
  if (result.status === 'sent') {
    void rememberRecipientAddresses(env.DB, userId, [...to, ...cc, ...bcc]).catch((error) => {
      console.warn('[inkstone] sent recipients could not be saved as contacts:', (error as Error).message)
    })
  }
  return result
}
