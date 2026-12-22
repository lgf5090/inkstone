/** Email agent settings update and deletion actions. */
import { EMAIL_VACATION_BODY_MAX_CHARS, EMAIL_VACATION_SUBJECT_MAX_CHARS, normalizeEmailSignatures, normalizeEmailVacation } from '@shared/email/model'
import { isValidEmailDisplayName } from '@shared/email/format'
import { ApiError } from '../lib/errors'
import { isValidId } from '../lib/id'
import type { Env } from '../env'
import { getEmailAccount, readAccountSettings, updateEmailAccount } from './account-store'
import { withEmailSettingsLock } from './settings-lock'
import { deleteEmailAttachmentsForMessages } from './attachments'
import { deleteEmailRawMimesForMessages } from './raw-mime'
import { deleteEmailContact, deleteEmailGroup, getEmailContact, getEmailGroup } from './contacts'
import { emailMailbox } from './mailbox-stub'
import { resolveEmailAccount } from './tools'
import { matchFolder, settingsView, signatureView, timestamp, vacationView } from './email-agent-views'
import type { EmailAgentDeleteInput } from './email-agent-types'
export async function updateEmailSettingsAgent(
  env: Env,
  userId: string,
  input: {
    accountId?: string
    displayName?: string
    autoDraft?: boolean
    focusedInbox?: boolean
    agentSystemPrompt?: string
    vacation?: {
      enabled: boolean
      start?: string | number | null
      end?: string | number | null
      subject?: string
      body?: string
    }
  },
): Promise<Record<string, unknown>> {
  const account = await resolveEmailAccount(env, userId, input.accountId)
  return withEmailSettingsLock(env, account.id, async () => {
  const fresh = await getEmailAccount(env.DB, userId, account.id)
  if (!fresh) throw new ApiError(404, 'email_account_not_found', 'Mailbox not found')
  const settings = readAccountSettings(fresh.settings)
  let changed = false
  if (input.autoDraft !== undefined) {
    settings.autoDraft = input.autoDraft
    changed = true
  }
  if (input.focusedInbox !== undefined) {
    settings.focusedInbox = input.focusedInbox
    changed = true
  }
  if (input.agentSystemPrompt !== undefined) {
    settings.agentSystemPrompt = input.agentSystemPrompt.trim().slice(0, 8000)
    changed = true
  }
  if (input.vacation !== undefined) {
    const current = vacationView(settings)
    const start = input.vacation.start === undefined ? current.start : timestamp(input.vacation.start, 'vacation start')
    const end = input.vacation.end === undefined ? current.end : timestamp(input.vacation.end, 'vacation end')
    const subject = input.vacation.subject === undefined ? current.subject : input.vacation.subject
    const body = input.vacation.body === undefined ? current.body : input.vacation.body
    if (subject.length > EMAIL_VACATION_SUBJECT_MAX_CHARS) throw ApiError.badRequest('The vacation subject is too long')
    if (body.length > EMAIL_VACATION_BODY_MAX_CHARS) throw ApiError.badRequest('The vacation body is too long')
    if (start !== null && end !== null && start > end) throw ApiError.badRequest('The vacation window is not valid')
    settings.vacation = normalizeEmailVacation({
      vacation: {
        enabled: input.vacation.enabled,
        start,
        end,
        subject: subject.trim(),
        body,
      },
    })
    changed = true
  }
  if (!changed) throw ApiError.badRequest('No mailbox settings were supplied')
  const displayName = input.displayName?.trim()
  if (displayName && !isValidEmailDisplayName(displayName)) throw ApiError.badRequest('The display name is not valid')
  const saved = await updateEmailAccount(env.DB, userId, fresh.id, {
    ...(displayName ? { displayName } : {}),
    settings,
  })
  if (!saved) throw new ApiError(404, 'email_account_not_found', 'Mailbox not found')
  return { status: 'updated', settings: settingsView(saved) }
  })
}

export async function prepareDeleteEmailAgent(
  env: Env,
  userId: string,
  input: EmailAgentDeleteInput,
): Promise<{ targetId: string; targetLabel: string }> {
  const account = await resolveEmailAccount(env, userId, input.accountId)
  const mailbox = emailMailbox(env, account.id)
  if (input.kind === 'trash') return { targetId: 'trash', targetLabel: 'every message in Trash' }
  if (!input.id) throw ApiError.badRequest('An id is required')
  switch (input.kind) {
    case 'message': {
      const row = await mailbox.getEmail(input.id)
      if (!row) throw new ApiError(404, 'email_message_not_found', 'Email not found')
      const action = input.permanent ? 'permanently' : 'to Trash'
      return { targetId: row.id, targetLabel: `${row.recipient} - ${row.subject} (${action})` }
    }
    case 'folder': {
      const folder = matchFolder(await mailbox.getFolders(), input.id)
      if (!folder) throw new ApiError(404, 'email_folder_not_found', 'Folder not found')
      if (!folder.is_deletable) throw new ApiError(400, 'email_folder_not_deletable', 'System folders cannot be deleted')
      return { targetId: folder.id, targetLabel: folder.name }
    }
    case 'tag': {
      const tag = isValidId(input.id) ? await mailbox.getTag(input.id) : null
      if (!tag) throw new ApiError(404, 'not_found', 'Tag not found')
      return { targetId: tag.id, targetLabel: tag.name }
    }
    case 'rule': {
      const filter = isValidId(input.id) ? await mailbox.getFilter(input.id) : null
      if (!filter) throw new ApiError(404, 'not_found', 'Filter not found')
      return { targetId: filter.id, targetLabel: filter.name }
    }
    case 'template': {
      const template = isValidId(input.id) ? await mailbox.getTemplate(input.id) : null
      if (!template) throw new ApiError(404, 'not_found', 'Template not found')
      return { targetId: template.id, targetLabel: template.name }
    }
    case 'signature': {
      const signature = normalizeEmailSignatures(readAccountSettings(account.settings)).signatures.find((entry) => entry.id === input.id)
      if (!signature) throw new ApiError(404, 'not_found', 'Signature not found')
      return { targetId: signature.id, targetLabel: signature.name }
    }
    case 'search': {
      const search = isValidId(input.id) ? await mailbox.getSavedSearch(input.id) : null
      if (!search) throw new ApiError(404, 'not_found', 'Saved search not found')
      return { targetId: search.id, targetLabel: search.name }
    }
    case 'contact': {
      const contact = isValidId(input.id) ? await getEmailContact(env.DB, userId, input.id) : null
      if (!contact) throw new ApiError(404, 'not_found', 'Contact not found')
      return { targetId: contact.id, targetLabel: contact.name || contact.email }
    }
    case 'group': {
      const group = isValidId(input.id) ? await getEmailGroup(env.DB, userId, input.id) : null
      if (!group) throw new ApiError(404, 'not_found', 'Group not found')
      return { targetId: group.id, targetLabel: group.name }
    }
    default:
      throw ApiError.badRequest('The deletion kind is not supported')
  }
}

export async function deleteEmailAgent(
  env: Env,
  userId: string,
  input: EmailAgentDeleteInput,
): Promise<Record<string, unknown>> {
  const account = await resolveEmailAccount(env, userId, input.accountId)
  const mailbox = emailMailbox(env, account.id)
  const kind = input.kind
  if (kind === 'trash') {
    const ids = await mailbox.emptyTrash()
    if (ids.length) {
      await deleteEmailAttachmentsForMessages(env, userId, ids)
      await deleteEmailRawMimesForMessages(env, userId, account.id, ids)
    }
    return { status: 'emptied', deleted: ids.length }
  }
  if (!input.id) throw ApiError.badRequest('An id is required')
  if (kind === 'message') {
    const row = await mailbox.getEmail(input.id)
    if (!row) throw new ApiError(404, 'email_message_not_found', 'Email not found')
    if (input.permanent) {
      if (!(await mailbox.deleteEmail(input.id))) throw new ApiError(404, 'email_message_not_found', 'Email not found')
      await deleteEmailAttachmentsForMessages(env, userId, [input.id])
      await deleteEmailRawMimesForMessages(env, userId, account.id, [input.id])
      return { status: 'deleted', emailId: input.id }
    }
    if (!(await mailbox.trashEmail(input.id))) throw new ApiError(404, 'email_message_not_found', 'Email not found')
    return { status: 'trashed', emailId: input.id }
  }
  if (kind === 'folder') {
    const folder = matchFolder(await mailbox.getFolders(), input.id)
    if (!folder) throw new ApiError(404, 'email_folder_not_found', 'Folder not found')
    if (!folder.is_deletable) throw new ApiError(400, 'email_folder_not_deletable', 'System folders cannot be deleted')
    const result = await mailbox.deleteFolder(folder.id, input.deleteEmails === true)
    if (!result) throw new ApiError(404, 'email_folder_not_found', 'Folder not found')
    if (result.deletedMessageIds.length) {
      await deleteEmailAttachmentsForMessages(env, userId, result.deletedMessageIds)
      await deleteEmailRawMimesForMessages(env, userId, account.id, result.deletedMessageIds)
    }
    return { status: 'deleted', folderId: folder.id, deletedEmails: result.deletedMessageIds.length }
  }
  if (kind === 'tag') {
    if (!isValidId(input.id)) throw new ApiError(404, 'not_found', 'Tag not found')
    if (!(await mailbox.deleteTag(input.id))) throw new ApiError(404, 'not_found', 'Tag not found')
    return { status: 'deleted', tagId: input.id }
  }
  if (kind === 'rule') {
    if (!isValidId(input.id)) throw new ApiError(404, 'not_found', 'Filter not found')
    if (!(await mailbox.deleteFilter(input.id))) throw new ApiError(404, 'not_found', 'Filter not found')
    return { status: 'deleted', filterId: input.id }
  }
  if (kind === 'template') {
    if (!isValidId(input.id) || !(await mailbox.deleteTemplate(input.id))) throw new ApiError(404, 'not_found', 'Template not found')
    return { status: 'deleted', templateId: input.id }
  }
  if (kind === 'search') {
    if (!isValidId(input.id) || !(await mailbox.deleteSavedSearch(input.id))) throw new ApiError(404, 'not_found', 'Saved search not found')
    return { status: 'deleted', searchId: input.id }
  }
  if (kind === 'signature') {
    return withEmailSettingsLock(env, account.id, async () => {
      const fresh = await getEmailAccount(env.DB, userId, account.id)
      if (!fresh) throw new ApiError(404, 'email_account_not_found', 'Mailbox not found')
      const settings = readAccountSettings(fresh.settings)
      const current = normalizeEmailSignatures(settings)
      const signatures = current.signatures.filter((signature) => signature.id !== input.id)
      if (signatures.length === current.signatures.length) throw new ApiError(404, 'not_found', 'Signature not found')
      settings.signatures = signatures
      if (settings.defaultSignatureId === input.id) {
        settings.defaultSignatureId = signatures.find((signature) => signature.enabled)?.id
      }
      const saved = await updateEmailAccount(env.DB, userId, fresh.id, { settings })
      if (!saved) throw new ApiError(404, 'email_account_not_found', 'Mailbox not found')
      return { status: 'deleted', signatureId: input.id, signatures: signatureView(readAccountSettings(saved.settings)).signatures }
    })
  }
  if (kind === 'contact') {
    if (!isValidId(input.id) || !(await deleteEmailContact(env.DB, userId, input.id))) throw new ApiError(404, 'not_found', 'Contact not found')
    return { status: 'deleted', contactId: input.id }
  }
  if (!isValidId(input.id) || !(await deleteEmailGroup(env.DB, userId, input.id))) throw new ApiError(404, 'not_found', 'Group not found')
  return { status: 'deleted', groupId: input.id }
}
