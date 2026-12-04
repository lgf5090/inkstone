import { api } from '../../lib/api'

export const attachmentService = {
  downloadZip: (accountId: string, messageId: string, filename: string) =>
    api.email.downloadAttachmentsZip(accountId, messageId, filename),
}
