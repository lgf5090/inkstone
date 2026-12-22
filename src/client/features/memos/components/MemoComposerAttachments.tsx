import { ChevronLeft, ChevronRight, Paperclip, X } from 'lucide-react'
import { t } from '../../../lib/i18n'
import { Button, Spinner } from '../../../components/primitives'
import { TooltipIconButton } from '../../../components/tooltip-icon-button'
import type { ComposerAttachment, UploadTask } from './use-memo-composer-uploads'

type MemoComposerAttachmentsProps = {
  attachmentItems: ComposerAttachment[]
  uploadTasks: UploadTask[]
  onMoveAttachment: (id: string, direction: -1 | 1) => void
  onRemoveAttachment: (id: string) => void
  onRetryUpload: (task: UploadTask) => void
  onCancelUpload: (task: UploadTask) => void
}

export function MemoComposerAttachments({
  attachmentItems, uploadTasks, onMoveAttachment, onRemoveAttachment, onRetryUpload, onCancelUpload,
}: MemoComposerAttachmentsProps) {
  return (
    <>
      {attachmentItems.length > 0 ? (
        <ul className="mt-1.5 space-y-1" aria-label={t('memos.composer.attachments')} data-memo-composer-attachments="">
          {attachmentItems.map((item, index) => (
            <li key={item.id} className="flex min-w-0 items-center gap-1.5 rounded-[var(--r-sm)] bg-[var(--bg-inset)] px-1.5 py-1">
              <Paperclip size={12} aria-hidden="true" className="shrink-0 text-[var(--text-quaternary)]" />
              <span className="min-w-0 flex-1 truncate text-[length:var(--text-11)] text-[var(--text-secondary)]">{item.filename}</span>
              <TooltipIconButton
                label={t('memos.composer.attachment_move_up')}
                size="xs"
                disabled={index === 0}
                onClick={() => onMoveAttachment(item.id, -1)}
              >
                <ChevronLeft size={12} />
              </TooltipIconButton>
              <TooltipIconButton
                label={t('memos.composer.attachment_move_down')}
                size="xs"
                disabled={index === attachmentItems.length - 1}
                onClick={() => onMoveAttachment(item.id, 1)}
              >
                <ChevronRight size={12} />
              </TooltipIconButton>
              <TooltipIconButton label={t('memos.composer.attachment_remove')} size="xs" onClick={() => onRemoveAttachment(item.id)}>
                <X size={12} />
              </TooltipIconButton>
            </li>
          ))}
        </ul>
      ) : null}
      {uploadTasks.length > 0 ? (
        <div className="mt-1.5 space-y-1" aria-live="polite">
          {uploadTasks.map((task) => (
            <div
              key={task.key}
              role={task.status === 'error' ? 'alert' : 'status'}
              className="flex min-w-0 items-center gap-1.5 text-[length:var(--text-11)] text-[var(--text-tertiary)]"
            >
              {task.status === 'uploading' ? <Spinner size={12} /> : null}
              <span className="min-w-0 flex-1 truncate">
                {task.status === 'error'
                  ? t('memos.composer.upload_failed', { name: task.name })
                  : t('memos.composer.uploading', { name: task.name })}
              </span>
              {task.status === 'error' ? (
                <>
                  <span className="text-[length:var(--text-11)] text-[var(--danger)]">{task.error}</span>
                  <Button size="sm" variant="ghost" className="h-7 px-1.5" onClick={() => onRetryUpload(task)}>
                    {t('memos.common.retry')}
                  </Button>
                </>
              ) : null}
              <TooltipIconButton
                label={t('memos.composer.cancel')}
                size="xs"
                onClick={() => onCancelUpload(task)}
              >
                <X size={11} />
              </TooltipIconButton>
            </div>
          ))}
        </div>
      ) : null}
    </>
  )
}
