/** Email agent message update, batch and draft actions. */
import type { EmailBatchAction, EmailSummary } from '@shared/email/model'
import { EMAIL_BATCH_ACTIONS, EMAIL_BATCH_MAX_MESSAGES, EMAIL_BODY_MAX_BYTES, EMAIL_SUBJECT_MAX_CHARS } from '@shared/email/model'
import { isValidEmailHeaderText, textToEmailHtml } from '@shared/email/format'
import { ApiError } from '../lib/errors'
import { isValidId } from '../lib/id'
import type { Env } from '../env'
import { emailMailbox } from './mailbox-stub'
import { invalidateScheduledSendsForDraft } from './scheduled-send'
import { resolveEmailAccount, toEmailSummary } from './tools'
import { matchFolder, timestamp } from './email-agent-views'
import type { EmailAgentMessageUpdate } from './email-agent-types'
export async function updateEmailMessageAgent(
  env: Env,
  userId: string,
  input: EmailAgentMessageUpdate,
): Promise<EmailSummary> {
  const account = await resolveEmailAccount(env, userId, input.accountId)
  const mailbox = emailMailbox(env, account.id)
  const current = await mailbox.getEmail(input.emailId, { includeDeleted: input.restore === true })
  if (!current) throw new ApiError(404, 'email_message_not_found', 'Email not found')
  let changed = false
  if (input.read !== undefined || input.starred !== undefined || input.important !== undefined) {
    const patch: { read?: boolean; starred?: boolean; important?: boolean } = {}
    if (input.read !== undefined) patch.read = input.read
    if (input.starred !== undefined) patch.starred = input.starred
    if (input.important !== undefined) patch.important = input.important
    const updated = await mailbox.updateEmail(input.emailId, patch)
    if (!updated) throw new ApiError(404, 'email_message_not_found', 'Email not found')
    changed = true
  }
  if (input.muted !== undefined) {
    await mailbox.muteThread(current.thread_id || current.id, input.muted)
    changed = true
  }
  if (input.folder !== undefined) {
    const folder = matchFolder(await mailbox.getFolders(), input.folder)
    if (!folder) throw new ApiError(404, 'email_folder_not_found', 'Folder not found')
    if (folder.id === 'trash') {
      if (!(await mailbox.trashEmail(input.emailId))) throw new ApiError(404, 'email_message_not_found', 'Email not found')
    } else if (!(await mailbox.moveEmail(input.emailId, folder.id))) {
      throw new ApiError(404, 'email_message_not_found', 'Email not found')
    }
    changed = true
  }
  if (input.restore === true) {
    if (!(await mailbox.restoreEmail(input.emailId))) throw new ApiError(404, 'email_message_not_found', 'Email not found')
    changed = true
  }
  if (input.snoozeUntil !== undefined) {
    if (input.snoozeUntil === null || input.snoozeUntil === '') {
      if (!(await mailbox.clearSnooze(input.emailId))) throw new ApiError(404, 'email_message_not_found', 'Email not found')
    } else {
      const until = timestamp(input.snoozeUntil, 'snooze time')
      if (until === null) throw ApiError.badRequest('The snooze time is not valid')
      if (!(await mailbox.snoozeEmail(input.emailId, until))) throw ApiError.badRequest('The email cannot be snoozed to that time')
    }
    changed = true
  }
  if (input.followUpAt !== undefined) {
    const at = input.followUpAt === null || input.followUpAt === '' ? null : timestamp(input.followUpAt, 'follow-up time')
    if (!(await mailbox.setFollowUp(input.emailId, at))) throw new ApiError(404, 'email_message_not_found', 'Email not found')
    changed = true
  }
  if (!changed) throw ApiError.badRequest('No email changes were supplied')
  const updated = await mailbox.getEmail(input.emailId)
  if (!updated) throw new ApiError(404, 'email_message_not_found', 'Email not found')
  return toEmailSummary(updated)
}

export async function batchEmailAgent(
  env: Env,
  userId: string,
  input: { accountId?: string; ids: readonly string[]; action: string; folder?: string },
): Promise<{ updated: number }> {
  const account = await resolveEmailAccount(env, userId, input.accountId)
  if (!Array.isArray(input.ids) || !input.ids.length) throw ApiError.badRequest('A non-empty list of message ids is required')
  if (input.ids.length > EMAIL_BATCH_MAX_MESSAGES) throw ApiError.badRequest(`At most ${EMAIL_BATCH_MAX_MESSAGES} messages can be changed at once`)
  for (const id of input.ids) if (!isValidId(id)) throw ApiError.badRequest('Every message id must be valid')
  if (!(EMAIL_BATCH_ACTIONS as readonly string[]).includes(input.action)) throw ApiError.badRequest('The batch action is not supported')
  const mailbox = emailMailbox(env, account.id)
  let folderId: string | undefined
  if (input.action === 'move') {
    const folder = matchFolder(await mailbox.getFolders(), input.folder ?? '')
    if (!folder) throw new ApiError(404, 'email_folder_not_found', 'Folder not found')
    folderId = folder.id
  }
  return mailbox.batchUpdate([...new Set(input.ids)], input.action as EmailBatchAction, folderId)
}

export async function updateEmailDraftAgent(
  env: Env,
  userId: string,
  input: { accountId?: string; draftId: string; to?: string; cc?: string | null; bcc?: string | null; subject?: string; body?: string },
): Promise<{ draftId: string; threadId: string; to: string; subject: string; body: string }> {
  const account = await resolveEmailAccount(env, userId, input.accountId)
  const mailbox = emailMailbox(env, account.id)
  const draft = await mailbox.getEmail(input.draftId)
  if (!draft || draft.folder_id !== 'draft') throw new ApiError(404, 'email_message_not_found', 'Draft not found')
  const to = input.to === undefined ? draft.recipient : input.to.trim().toLowerCase()
  const cc = input.cc === undefined ? draft.cc : input.cc?.trim() || null
  const bcc = input.bcc === undefined ? draft.bcc : input.bcc?.trim() || null
  const subject = input.subject === undefined ? draft.subject : input.subject
  if (subject.length > EMAIL_SUBJECT_MAX_CHARS) throw ApiError.badRequest('The subject is too long')
  if (!isValidEmailHeaderText(subject)) throw ApiError.badRequest('The subject contains invalid characters')
  const bodySource = input.body === undefined ? draft.body_source ?? '' : input.body.trim()
  const body = input.body === undefined ? draft.body : textToEmailHtml(bodySource)
  if (new TextEncoder().encode(body).byteLength > EMAIL_BODY_MAX_BYTES) throw ApiError.tooLarge('The draft body exceeds the 5 MB limit')
  const mutation = await invalidateScheduledSendsForDraft(env.DB, userId, account.id, draft.id)
  if (mutation.sending) throw new ApiError(409, 'email_scheduled_sending', 'The scheduled send is already being delivered')
  const saved = await mailbox.saveDraft(draft.id, {
    id: draft.id,
    subject,
    sender: account.address,
    recipient: to,
    cc,
    bcc,
    date: draft.date,
    body,
    bodySource,
    inReplyTo: draft.in_reply_to,
    threadId: draft.thread_id ?? draft.id,
  })
  if (!saved) throw ApiError.badRequest('The draft could not be saved')
  return { draftId: saved, threadId: draft.thread_id ?? draft.id, to, subject, body: bodySource }
}
