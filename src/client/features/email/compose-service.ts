import type { EmailDraftInput, EmailScheduledSendInput, EmailSendInput } from '@shared/email/model'
import { api, ApiError } from '../../lib/api'

export { ApiError }

export const composeService = {
  getEmail: (accountId: string, messageId: string) => api.email.getEmail(accountId, messageId),
  deleteEmail: (accountId: string, messageId: string, permanent = false) =>
    api.email.deleteEmail(accountId, messageId, permanent),
  saveDraft: (accountId: string, draft: EmailDraftInput) => api.email.saveDraft(accountId, draft),
  sendDraft: (accountId: string, draftId: string, input: EmailSendInput) =>
    api.email.sendDraft(accountId, draftId, input),
  scheduleDraftSend: (accountId: string, draftId: string, input: EmailScheduledSendInput) =>
    api.email.scheduleDraftSend(accountId, draftId, input),
  cancelScheduledSend: (accountId: string, jobId: string) => api.email.cancelScheduledSend(accountId, jobId),
  scheduledSendState: (accountId: string, jobId: string) => api.email.getScheduledSendState(accountId, jobId),
  linkAttachment: (
    accountId: string,
    draftId: string,
    attachmentId: string,
    options: { inline?: boolean, contentId?: string } = {},
  ) => api.email.linkAttachment(accountId, draftId, attachmentId, options),
  unlinkAttachment: (accountId: string, draftId: string, attachmentId: string) =>
    api.email.unlinkAttachment(accountId, draftId, attachmentId),
  listTemplates: (accountId: string) => api.email.listTemplates(accountId),
  attachmentUrl: (attachmentId: string) => api.email.attachmentUrl(attachmentId),
}
