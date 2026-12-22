/** Email agent draft, send and schedule preparation actions. */
import { EMAIL_SUBJECT_MAX_CHARS } from '@shared/email/model'
import { isValidEmailHeaderText } from '@shared/email/format'
import { ApiError } from '../lib/errors'
import { sha256Hex } from '../lib/encoding'
import { isValidId, newId } from '../lib/id'
import type { Env } from '../env'
import { emailMailbox } from './mailbox-stub'
import { cancelScheduledSend, listScheduledSends, scheduleDraftSend } from './scheduled-send'
import { sendDraftEmail } from './send-service'
import { draftEmailReplyTool, draftEmailTool, resolveEmailAccount } from './tools'
import { bareAddress, readableTime, timestamp } from './email-agent-views'
import type { EmailAgentScheduleInput, EmailAgentSendInput } from './email-agent-types'
export async function createDraftForSend(
  env: Env,
  userId: string,
  accountId: string,
  input: EmailAgentSendInput,
  options: { operationId?: string } = {},
): Promise<string> {
  const account = await resolveEmailAccount(env, userId, accountId)
  if (input.mode === 'draft') {
    if (!input.draftId || !isValidId(input.draftId)) throw ApiError.badRequest('A draft id is required')
    const draft = await emailMailbox(env, account.id).getEmail(input.draftId)
    if (!draft || draft.folder_id !== 'draft') throw new ApiError(404, 'email_message_not_found', 'Draft not found')
    return draft.id
  }
  const mailbox = emailMailbox(env, account.id)
  const claimDraftId = async (): Promise<string | undefined> => {
    if (!options.operationId?.trim()) return undefined
    const operationId = `agent-draft:${options.operationId.trim()}`
    const requestHash = await sha256Hex(JSON.stringify({ accountId: account.id, input }))
    const candidateId = newId()
    const claim = await mailbox.claimOperation(operationId, requestHash, candidateId)
    if (claim.status === 'conflict') throw ApiError.conflict('operationId was already used with different arguments')
    return claim.messageId
  }
  const body = (input.body ?? '').trim()
  if (!body) throw ApiError.badRequest('A message body is required')
  if (input.mode === 'new') {
    const to = bareAddress(input.to ?? '')
    const subject = (input.subject ?? '').trim()
    if (!to) throw ApiError.badRequest('A recipient is required')
    if (subject.length > EMAIL_SUBJECT_MAX_CHARS) throw ApiError.badRequest('The subject is too long')
    if (!isValidEmailHeaderText(subject)) throw ApiError.badRequest('The subject contains invalid characters')
    const draftId = await claimDraftId()
    if (draftId && await mailbox.getEmail(draftId)) return draftId
    return (await draftEmailTool(env, userId, { accountId: account.id, draftId, to, subject, body })).draftId
  }
  const originalId = input.emailId
  if (!originalId) throw ApiError.badRequest('The original email id is required')
  const original = await mailbox.getEmail(originalId)
  if (!original) throw new ApiError(404, 'email_message_not_found', 'Email not found')
  const to = bareAddress(input.to ?? original.sender)
  const prefix = input.mode === 'forward' ? 'Fwd:' : 'Re:'
  const subject = (input.subject ?? `${prefix} ${original.subject}`).trim().slice(0, EMAIL_SUBJECT_MAX_CHARS)
  if (!isValidEmailHeaderText(subject)) throw ApiError.badRequest('The subject contains invalid characters')
  const draftId = await claimDraftId()
  if (draftId && await mailbox.getEmail(draftId)) return draftId
  return (await draftEmailReplyTool(env, userId, {
    accountId: account.id,
    draftId,
    originalEmailId: original.id,
    to,
    subject,
    body,
  }))!.draftId
}

export async function sendEmailAgent(
  env: Env,
  userId: string,
  input: EmailAgentSendInput & { operationId: string },
): Promise<{ status: string; messageId?: string; draftId: string; to: string; subject: string; error?: string }> {
  const account = await resolveEmailAccount(env, userId, input.accountId)
  const draftId = await createDraftForSend(env, userId, account.id, input, { operationId: input.operationId })
  const mailbox = emailMailbox(env, account.id)
  const draft = await mailbox.getEmail(draftId)
  if (!draft) throw new ApiError(404, 'email_message_not_found', 'Draft not found')
  if (!draft.recipient.trim()) throw ApiError.badRequest('The draft has no recipient')
  const body = draft.body_source?.trim() || draft.body
  const outcome = await sendDraftEmail(env, userId, account, draftId, {
    operationId: input.operationId,
    to: draft.recipient,
    cc: draft.cc ?? undefined,
    bcc: draft.bcc ?? undefined,
    subject: draft.subject,
    body,
    bodyHtml: draft.body,
  })
  return {
    status: outcome.result.status,
    ...(outcome.result.messageId ? { messageId: outcome.result.messageId } : {}),
    draftId,
    to: draft.recipient,
    subject: draft.subject,
    ...(outcome.result.error ? { error: outcome.result.error } : {}),
  }
}

export async function scheduleEmailAgent(
  env: Env,
  userId: string,
  input: EmailAgentScheduleInput,
  options: { operationId?: string } = {},
): Promise<Record<string, unknown>> {
  const account = await resolveEmailAccount(env, userId, input.accountId)
  if (input.action === 'cancel') {
    if (!input.scheduledId || !isValidId(input.scheduledId)) throw ApiError.badRequest('A scheduled send id is required')
    if (!(await cancelScheduledSend(env, userId, input.scheduledId, account.id))) {
      throw new ApiError(404, 'not_found', 'No queued scheduled send matches that id')
    }
    return { status: 'cancelled', scheduledId: input.scheduledId }
  }
  const at = timestamp(input.sendAt, 'send time')
  if (at === null) throw ApiError.badRequest('A send time is required')
  if (!input.mode) throw ApiError.badRequest('A send mode is required')
  const draftId = await createDraftForSend(env, userId, account.id, {
    mode: input.mode,
    draftId: input.draftId,
    emailId: input.emailId,
    to: input.to,
    subject: input.subject,
    body: input.body,
  }, { operationId: options.operationId })
  const scheduled = await scheduleDraftSend(
    env,
    userId,
    account.id,
    draftId,
    at,
    options.operationId?.trim() || `agent-schedule:${draftId}`,
  )
  return {
    status: 'scheduled',
    scheduledId: scheduled.id,
    draftId,
    sendAt: scheduled.sendAt,
  }
}

export async function prepareSendEmailAgent(
  env: Env,
  userId: string,
  input: EmailAgentSendInput,
): Promise<{ targetId: string; targetLabel: string }> {
  const account = await resolveEmailAccount(env, userId, input.accountId)
  if (input.mode === 'draft') {
    if (!input.draftId || !isValidId(input.draftId)) throw ApiError.badRequest('A draft id is required')
    const draft = await emailMailbox(env, account.id).getEmail(input.draftId)
    if (!draft || draft.folder_id !== 'draft') throw new ApiError(404, 'email_message_not_found', 'Draft not found')
    return { targetId: draft.id, targetLabel: `${draft.recipient} - ${draft.subject}` }
  }
  if (!(input.body ?? '').trim()) throw ApiError.badRequest('A message body is required')
  if (input.mode === 'new') {
    const to = bareAddress(input.to ?? '')
    if (!to) throw ApiError.badRequest('A recipient is required')
    const subject = (input.subject ?? '').trim()
    return { targetId: `new-${newId()}`, targetLabel: `${to} - ${subject || '(no subject)'}` }
  }
  if (!input.emailId) throw ApiError.badRequest('The original email id is required')
  const original = await emailMailbox(env, account.id).getEmail(input.emailId)
  if (!original) throw new ApiError(404, 'email_message_not_found', 'Email not found')
  const to = bareAddress(input.to ?? original.sender)
  const prefix = input.mode === 'forward' ? 'Fwd:' : 'Re:'
  return { targetId: `reply-${newId()}`, targetLabel: `${to} - ${input.subject?.trim() || `${prefix} ${original.subject}`}` }
}

export async function prepareScheduleEmailAgent(
  env: Env,
  userId: string,
  input: EmailAgentScheduleInput,
  options: { timezone?: string; locale?: string } = {},
): Promise<{ targetId: string; targetLabel: string }> {
  const account = await resolveEmailAccount(env, userId, input.accountId)
  if (input.action === 'cancel') {
    if (!input.scheduledId || !isValidId(input.scheduledId)) throw ApiError.badRequest('A scheduled send id is required')
    const jobs = await listScheduledSends(env, userId, account.id, 200)
    const job = jobs.find((entry) => entry.id === input.scheduledId)
    if (!job || job.status !== 'queued') throw new ApiError(404, 'not_found', 'No queued scheduled send matches that id')
    return { targetId: job.id, targetLabel: `cancel ${readableTime(Date.parse(job.sendAt), options.timezone, options.locale)} ${job.draftId}` }
  }
  const at = timestamp(input.sendAt, 'send time')
  if (at === null) throw ApiError.badRequest('A send time is required')
  if (at <= Date.now()) throw ApiError.badRequest('The send time must be in the future')
  if (!input.mode) throw ApiError.badRequest('A send mode is required')
  const when = readableTime(at, options.timezone, options.locale)
  if (input.mode === 'draft') {
    if (!input.draftId || !isValidId(input.draftId)) throw ApiError.badRequest('A draft id is required')
    const draft = await emailMailbox(env, account.id).getEmail(input.draftId)
    if (!draft || draft.folder_id !== 'draft') throw new ApiError(404, 'email_message_not_found', 'Draft not found')
    return { targetId: `schedule-${draft.id}`, targetLabel: `${when} ${draft.recipient} - ${draft.subject}` }
  }
  if (!(input.body ?? '').trim()) throw ApiError.badRequest('A message body is required')
  if (input.mode === 'new') {
    const to = bareAddress(input.to ?? '')
    if (!to) throw ApiError.badRequest('A recipient is required')
    return { targetId: `schedule-new-${newId()}`, targetLabel: `${when} ${to} - ${input.subject?.trim() || '(no subject)'}` }
  }
  if (!input.emailId) throw ApiError.badRequest('The original email id is required')
  const original = await emailMailbox(env, account.id).getEmail(input.emailId)
  if (!original) throw new ApiError(404, 'email_message_not_found', 'Email not found')
  return { targetId: `schedule-reply-${newId()}`, targetLabel: `${when} ${bareAddress(original.sender)} - ${input.subject?.trim() || original.subject}` }
}
