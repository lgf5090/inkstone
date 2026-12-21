import { EMAIL_BACKUP_ATTACHMENTS_ROOT, EMAIL_BACKUP_RAW_MIME_ROOT, EMAIL_BACKUP_VERSION, type EmailBackupVersion } from './email-backup-model'
import { ID_RE, STAMP_RE, safeFilename } from './email-backup-helpers'

export function backupEmailPath(snapshot: string, version: EmailBackupVersion = EMAIL_BACKUP_VERSION): string {
  if (version !== 1 && version !== EMAIL_BACKUP_VERSION) throw new Error('Unsupported email backup version')
  if (!STAMP_RE.test(snapshot)) throw new Error('Invalid backup snapshot name')
  return `email-${snapshot}.json`
}

export function backupEmailAttachmentPath(
  snapshot: string,
  accountId: string,
  messageId: string,
  attachmentId: string,
  filename: string,
): string {
  if (!STAMP_RE.test(snapshot)) throw new Error('Invalid backup snapshot name')
  if (!ID_RE.test(accountId) || !ID_RE.test(messageId) || !ID_RE.test(attachmentId)) {
    throw new Error('Invalid email backup attachment id')
  }
  return `${EMAIL_BACKUP_ATTACHMENTS_ROOT}/${snapshot}/${accountId}/${messageId}/${attachmentId}/${safeFilename(filename)}`
}

export function backupEmailRawMimePath(
  snapshot: string,
  accountId: string,
  messageId: string,
): string {
  if (!STAMP_RE.test(snapshot)) throw new Error('Invalid backup snapshot name')
  if (!ID_RE.test(accountId) || !ID_RE.test(messageId)) throw new Error('Invalid email backup raw MIME id')
  return `${EMAIL_BACKUP_RAW_MIME_ROOT}/${snapshot}/${accountId}/${messageId}.eml`
}

export function emailBackupAttachmentPrefix(snapshot: string): string {
  if (!STAMP_RE.test(snapshot)) throw new Error('Invalid backup snapshot name')
  return `${EMAIL_BACKUP_ATTACHMENTS_ROOT}/${snapshot}/`
}
