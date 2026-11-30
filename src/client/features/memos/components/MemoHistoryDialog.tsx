import { useEffect, useState, type ReactElement } from 'react'
import { RotateCcw } from 'lucide-react'
import type { MemoVersion } from '@shared/memos/types'
import { Button } from '../../../components/primitives'
import { LoadingBlock } from '../../../components/feedback'
import { Modal, confirm } from '../../../components/overlay'
import { t } from '../../../lib/i18n'
import { fullTime } from '../../../lib/time'
import { useUi } from '../../../store/ui'
import { memosApi } from '../api'
import { memoErrorMessage } from '../errors'
import { bump } from '../events'

export interface MemoHistoryDialogProps {
  memoId: string
  open: boolean
  onClose: () => void
  onRestored?: () => void
}

export function MemoHistoryDialog({ memoId, open, onClose, onRestored }: MemoHistoryDialogProps): ReactElement {
  const [versions, setVersions] = useState<MemoVersion[]>([])
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [busyId, setBusyId] = useState<string | null>(null)

  useEffect(() => {
    if (!open) return
    let active = true
    setLoading(true)
    setError(null)
    memosApi.versions.list(memoId)
      .then((result) => {
        if (active) setVersions(result.versions)
      })
      .catch((cause: unknown) => {
        if (active) setError(memoErrorMessage(cause))
      })
      .finally(() => {
        if (active) setLoading(false)
      })
    return () => {
      active = false
    }
  }, [memoId, open])

  const restore = async (version: MemoVersion): Promise<void> => {
    const confirmed = await confirm({
      title: t('memos.history.restore_title'),
      description: t('memos.history.restore_description'),
      confirmLabel: t('memos.history.restore_confirm'),
    })
    if (!confirmed) return
    setBusyId(version.id)
    setError(null)
    try {
      await memosApi.versions.restore(memoId, version.id)
      bump('detail')
      bump('list')
      useUi.getState().toast({ title: t('memos.history.restored'), tone: 'success' })
      onRestored?.()
      onClose()
    } catch (cause) {
      setError(memoErrorMessage(cause))
    } finally {
      setBusyId(null)
    }
  }

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={t('memos.history.title')}
      description={t('memos.history.description')}
      width={560}
      footer={<Button size="sm" variant="secondary" onClick={onClose}>{t('common.close')}</Button>}
    >
      <div className="space-y-2 pt-1">
        {loading ? <LoadingBlock label={t('memos.common.loading')} /> : null}
        {!loading && versions.length === 0 ? (
          <p className="text-[length:var(--text-12)] text-[var(--text-tertiary)]">{t('memos.history.empty')}</p>
        ) : null}
        {versions.map((version) => (
          <section key={version.id} className="rounded-[var(--r-md)] border border-[var(--border-subtle)] bg-[var(--bg-raised)] p-2.5">
            <div className="flex flex-wrap items-center gap-2">
              <time dateTime={new Date(version.createdAt * 1000).toISOString()} className="text-[length:var(--text-11-5)] font-medium text-[var(--text-secondary)]">
                {fullTime(version.createdAt * 1000)}
              </time>
              <span className="text-[length:var(--text-11)] text-[var(--text-tertiary)]">
                {t('memos.history.revision', { rev: version.rev })}
              </span>
              <Button
                size="sm"
                variant="ghost"
                icon={<RotateCcw size={13} />}
                loading={busyId === version.id}
                onClick={() => void restore(version)}
              >
                {t('memos.history.restore')}
              </Button>
            </div>
            <p className="mt-1 line-clamp-3 whitespace-pre-wrap break-words text-[length:var(--text-12)] text-[var(--text-tertiary)]">
              {version.encrypted ? t('memos.cipher.badge_locked') : version.preview}
            </p>
          </section>
        ))}
        {error ? <p role="alert" className="text-[length:var(--text-11.5)] text-[var(--danger)]">{error}</p> : null}
      </div>
    </Modal>
  )
}
