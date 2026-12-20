/** Shared export progress dialog with a cancel button for the long-image and notebook-file exports. */
import { useEffect, useRef, useState } from 'react'
import { t } from '../../../lib/i18n'
import { Button } from '../../../components/primitives'
import { Modal } from '../../../components/overlay'
import { useUi } from '../../../store/ui'

export interface ExportProgressOptions {
  onProgress: (done: number, total: number) => void
  isCancelled: () => boolean
}

interface Props {
  open: boolean
  onClose: () => void
  title: string
  hint?: string
  actionLabel: string
  doneMessage: string
  run: (options: ExportProgressOptions) => Promise<boolean>
}

export function ExportProgressDialog({ open, onClose, title, hint, actionLabel, doneMessage, run }: Props) {
  const toast = useUi((state) => state.toast)
  const [busy, setBusy] = useState(false)
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null)
  const [error, setError] = useState<string | null>(null)
  const cancelled = useRef(false)

  useEffect(() => {
    if (!open) return
    setBusy(false)
    setProgress(null)
    setError(null)
    cancelled.current = false
  }, [open])

  const start = async () => {
    cancelled.current = false
    setBusy(true)
    setError(null)
    setProgress({ done: 0, total: 0 })
    try {
      const done = await run({
        onProgress: (value, total) => setProgress({ done: value, total }),
        isCancelled: () => cancelled.current,
      })
      if (done) {
        toast({ title: doneMessage })
        onClose()
      } else if (cancelled.current) {
        toast({ title: t('inknote.export.cancelled') })
      }
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason))
    } finally {
      setBusy(false)
    }
  }

  return (
    <Modal open={open} onClose={busy ? () => { cancelled.current = true } : onClose} title={title} width={420}>
      <div className="space-y-3">
        {hint && <p className="text-[length:var(--text-12)] text-[var(--text-tertiary)]">{hint}</p>}
        {error && <p role="alert" className="text-[length:var(--text-11)] text-[var(--danger)]">{error}</p>}
        {busy && progress && progress.total > 0 && <p role="status" className="text-[length:var(--text-11)] text-[var(--text-tertiary)]">{t('inknote.export.progress', { done: String(progress.done), total: String(progress.total) })}</p>}
        <div className="flex justify-end gap-2">
          {busy
            ? <Button size="sm" variant="secondary" onClick={() => { cancelled.current = true }}>{t('inknote.export.cancel')}</Button>
            : <Button size="sm" variant="primary" onClick={() => void start()}>{actionLabel}</Button>}
        </div>
      </div>
    </Modal>
  )
}