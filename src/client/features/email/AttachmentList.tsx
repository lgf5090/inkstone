import { useState } from 'react'
import { CloudUpload, Download, File as FileIcon, FileArchive, FileText, Film, Image as ImageIcon, Music, Paperclip } from 'lucide-react'
import { emailAttachmentCategory, type EmailAttachment } from '@shared/email/model'
import { Button } from '../../components/primitives'
import { t } from '../../lib/i18n'
import { formatBytes } from '../../lib/time'
import { useUi } from '../../store/ui'
import { FilePreviewModal, type FilePreviewTarget } from "@/features/file-preview/index"
import { attachmentService } from './attachment-service'
import { emailErrorText } from './errors'

function attachmentIcon(attachment: EmailAttachment) {
  const category = emailAttachmentCategory(attachment.mime, attachment.filename)
  if (category === 'images') return ImageIcon
  if (category === 'audio') return Music
  if (category === 'video') return Film
  if (category === 'archives') return FileArchive
  if (category === 'docs' || category === 'code') return FileText
  return FileIcon
}

function visibleAttachments(attachments: readonly EmailAttachment[]): EmailAttachment[] {
  return attachments.filter((attachment) => {
    if (attachment.disposition?.toLowerCase() === 'inline') return false
    return !attachment.contentId
  })
}

export function AttachmentList({ attachments, label, accountId, messageId, archiveName }: {
  attachments: readonly EmailAttachment[]
  label: string
  accountId?: string
  messageId?: string
  archiveName?: string
}) {
  const [preview, setPreview] = useState<FilePreviewTarget | null>(null)
  const [zipping, setZipping] = useState(false)
  const [saving, setSaving] = useState(false)
  const visible = visibleAttachments(attachments)
  if (visible.length === 0) return null
  const totalSize = visible.reduce((sum, attachment) => sum + attachment.size, 0)
  const canDownloadAll = Boolean(accountId && messageId)

  const downloadAll = async (): Promise<void> => {
    if (!accountId || !messageId) return
    setZipping(true)
    try {
      await attachmentService.downloadZip(accountId, messageId, `${archiveName || 'attachments'}.zip`)
    } catch (reason) {
      useUi.getState().toast({
        title: t('email.attachments.download_failed'),
        description: emailErrorText(reason),
        tone: 'danger',
      })
    } finally {
      setZipping(false)
    }
  }

  const saveToClouddrive = async (): Promise<void> => {
    if (saving) return
    setSaving(true)
    try {
      const [{ useCloudDriveStore }, { useTransferStore }] = await Promise.all([
        import("@/features/clouddrive/store"),
        import("@/features/clouddrive/transfers/useTransferStore"),
      ])
      if (!useCloudDriveStore.getState().bootstrap) await useCloudDriveStore.getState().load()
      const mount = useCloudDriveStore.getState().bootstrap?.primaryMount
      if (!mount || !mount.enabled || mount.readOnly) throw new Error(t('email.attachments.clouddrive_unavailable'))
      const files: File[] = []
      for (const attachment of visible) {
        const response = await fetch(attachment.url, { credentials: 'same-origin' })
        if (!response.ok) throw new Error(t('email.attachments.clouddrive_failed'))
        files.push(new File([await response.blob()], attachment.filename, {
          type: attachment.mime || 'application/octet-stream',
        }))
      }
      useTransferStore.getState().enqueueUpload(files, { mountId: mount.id, parentPath: '/' })
      useUi.getState().toast({
        title: t('email.attachments.clouddrive_queued', { count: files.length }),
        tone: 'success',
      })
    } catch (reason) {
      useUi.getState().toast({
        title: t('email.attachments.clouddrive_failed'),
        description: emailErrorText(reason),
        tone: 'danger',
      })
    } finally {
      setSaving(false)
    }
  }

  return (
    <section aria-label={label} className="mt-3">
      <div className="mb-1 flex min-w-0 items-center gap-1.5 text-[length:var(--text-11)] font-medium text-[var(--text-tertiary)]">
        <Paperclip size={12} aria-hidden="true" />
        {t(visible.length === 1 ? 'email.attachments.title_one' : 'email.attachments.title_other', { count: visible.length })}
        <span className="tabular-nums text-[var(--text-quaternary)]">· {formatBytes(totalSize)}</span>
        {canDownloadAll && (
          <span className="ml-auto flex shrink-0 items-center gap-1">
            <Button
              size="sm"
              variant="ghost"
              className="h-6 px-1.5 text-[length:var(--text-11)]"
              icon={<FileArchive size={12} aria-hidden />}
              loading={zipping}
              onClick={() => { void downloadAll() }}
            >
              {t('email.attachments.download_all')}
            </Button>
            <Button
              size="sm"
              variant="ghost"
              className="h-6 px-1.5 text-[length:var(--text-11)]"
              icon={<CloudUpload size={12} aria-hidden />}
              loading={saving}
              onClick={() => { void saveToClouddrive() }}
            >
              {t('email.attachments.save_clouddrive')}
            </Button>
          </span>
        )}
      </div>
      <ul className="m-0 flex list-none flex-wrap gap-1.5 p-0">
        {visible.map((attachment) => {
          const Icon = attachmentIcon(attachment)
          const image = emailAttachmentCategory(attachment.mime, attachment.filename) === 'images'
          const target = { url: attachment.url, filename: attachment.filename, mime: attachment.mime, size: attachment.size }
          return (
            <li key={attachment.id} className="flex min-w-0 items-center gap-1 rounded-[var(--r-md)] border border-[var(--border-subtle)] bg-[var(--bg-inset)] pl-1 pr-0.5">
              <button
                type="button"
                onClick={() => setPreview(target)}
                aria-label={t('email.attachments.preview', { name: attachment.filename })}
                className="flex min-h-8 min-w-0 items-center gap-1.5 py-1 text-left"
              >
                {image
                  ? (
                      <img
                        src={attachment.url}
                        alt=""
                        loading="lazy"
                        decoding="async"
                        className="size-7 shrink-0 rounded-[var(--r-xs)] object-cover"
                      />
                    )
                  : <Icon size={13} aria-hidden="true" className="shrink-0 text-[var(--text-tertiary)]" />}
                <span className="min-w-0 max-w-40 truncate text-[length:var(--text-11-5)] text-[var(--text-primary)]">{attachment.filename}</span>
                <span className="shrink-0 text-[length:var(--text-10-5)] tabular-nums text-[var(--text-quaternary)]">{formatBytes(attachment.size)}</span>
              </button>
              <a
                href={attachment.url}
                download={attachment.filename}
                aria-label={t('email.attachments.download', { name: attachment.filename })}
                className="inline-flex size-7 shrink-0 items-center justify-center rounded-[var(--r-sm)] text-[var(--text-tertiary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
              >
                <Download size={13} aria-hidden="true" />
              </a>
            </li>
          )
        })}
      </ul>
      <FilePreviewModal
        open={preview !== null}
        onClose={() => setPreview(null)}
        file={preview ?? { url: '', filename: '', mime: '' }}
      />
    </section>
  )
}
