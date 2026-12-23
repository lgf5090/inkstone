import { useEffect, useState } from 'react'
import { History, RotateCcw } from 'lucide-react'
import type { GistItem, GithubGistRevision } from '@shared/development/github/types'
import { t } from '../../../../lib/i18n'
import { githubApi } from '../api'
import { formatDate } from '../lib/format'
import { Button, Spinner } from '../../../../components/primitives'
import { Empty } from '../../../../components/feedback'
import { Modal, confirm } from '../../../../components/overlay'
import { GistCode } from './GistCode'

export function GistHistoryDialog({
  open,
  onClose,
  gistId,
  accountId,
  onRestore,
}: {
  open: boolean
  onClose: () => void
  gistId: string
  accountId?: string | null
  onRestore?: (revision: GistItem) => Promise<boolean>
}) {
  const [revisions, setRevisions] = useState<GithubGistRevision[]>([])
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const [reloadToken, setReloadToken] = useState(0)
  const [selected, setSelected] = useState('')
  const [preview, setPreview] = useState<GistItem | null>(null)
  const [previewLoading, setPreviewLoading] = useState(false)
  const [previewError, setPreviewError] = useState('')
  const [restoring, setRestoring] = useState(false)

  useEffect(() => {
    if (!open || !gistId) return
    const controller = new AbortController()
    setLoading(true)
    setError('')
    setSelected('')
    setPreview(null)
    githubApi.gistRevisions(gistId, accountId, controller.signal)
      .then((items) => {
        if (!controller.signal.aborted) setRevisions(items)
      })
      .catch((cause: unknown) => {
        if (!controller.signal.aborted) setError(cause instanceof Error ? cause.message : t('development.github.common.load_failed'))
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false)
      })
    return () => controller.abort()
  }, [open, gistId, accountId, reloadToken])

  useEffect(() => {
    if (!open || !gistId || !selected) return
    const controller = new AbortController()
    setPreview(null)
    setPreviewError('')
    setPreviewLoading(true)
    githubApi.gistRevision(gistId, selected, accountId, controller.signal)
      .then((gist) => {
        if (!controller.signal.aborted) setPreview(gist)
      })
      .catch((cause: unknown) => {
        if (!controller.signal.aborted) setPreviewError(cause instanceof Error ? cause.message : t('development.github.common.load_failed'))
      })
      .finally(() => {
        if (!controller.signal.aborted) setPreviewLoading(false)
      })
    return () => controller.abort()
  }, [open, gistId, selected, accountId])

  const restore = async () => {
    if (!preview || !onRestore) return
    const ok = await confirm({
      title: t('development.github.gists.history_restore'),
      description: t('development.github.gists.history_restore_confirm'),
      confirmLabel: t('development.github.gists.history_restore'),
      tone: 'warning',
    })
    if (!ok) return
    setRestoring(true)
    try {
      const restored = await onRestore(preview)
      if (restored) onClose()
    } finally {
      setRestoring(false)
    }
  }

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={t('development.github.gists.history_title')}
      description={t('development.github.gists.history_desc')}
      width={760}
      footer={<Button variant="secondary" onClick={onClose}>{t('common.close')}</Button>}
    >
      {loading ? (
        <div className="flex items-center justify-center gap-2 py-10 text-[length:var(--text-12)] text-[var(--text-tertiary)]"><Spinner size={14} />{t('development.github.common.loading')}</div>
      ) : error ? (
        <div className="flex flex-col items-center gap-2 py-8 text-center">
          <p className="text-[length:var(--text-12)] text-[var(--danger)]" role="alert">{error}</p>
          <Button variant="secondary" size="sm" onClick={() => setReloadToken((value) => value + 1)}>{t('development.github.common.retry')}</Button>
        </div>
      ) : revisions.length === 0 ? (
        <Empty art="notes" title={t('development.github.gists.history_empty')} />
      ) : (
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-[260px_minmax(0,1fr)]">
          <ul className="max-h-[420px] divide-y divide-[var(--border-subtle)] overflow-y-auto rounded-[var(--r-md)] border border-[var(--border-subtle)]">
            {revisions.map((revision) => (
              <li key={revision.version}>
                <button
                  type="button"
                  className={`w-full px-2.5 py-2 text-left text-[length:var(--text-11)] hover:bg-[var(--bg-hover)] ${selected === revision.version ? 'bg-[var(--accent-soft)]' : ''}`}
                  aria-pressed={selected === revision.version}
                  onClick={() => setSelected(revision.version)}
                >
                  <span className="flex items-center gap-1.5">
                    <History size={11} className="shrink-0 text-[var(--text-tertiary)]" />
                    <code className="font-mono text-[var(--text-secondary)]">{revision.version.slice(0, 7)}</code>
                    <span className="ml-auto shrink-0 text-[length:var(--text-10)] text-[var(--text-quaternary)]">{formatDate(revision.committedAt)}</span>
                  </span>
                  <span className="mt-0.5 flex items-center gap-2 text-[length:var(--text-10)] text-[var(--text-tertiary)]">
                    <span className="min-w-0 truncate">{revision.authorLogin || '—'}</span>
                    <span className="ml-auto shrink-0 tabular-nums text-[var(--success)]">+{revision.additions}</span>
                    <span className="shrink-0 tabular-nums text-[var(--danger)]">−{revision.deletions}</span>
                  </span>
                </button>
              </li>
            ))}
          </ul>
          <div className="min-w-0 rounded-[var(--r-md)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-2.5">
            {!selected ? <p className="p-6 text-center text-[length:var(--text-11)] text-[var(--text-tertiary)]">{t('development.github.gists.history_select_hint')}</p> : previewLoading ? (
              <div className="flex items-center justify-center gap-2 py-10 text-[length:var(--text-11)] text-[var(--text-tertiary)]"><Spinner size={13} />{t('development.github.common.loading')}</div>
            ) : previewError ? <p className="p-4 text-center text-[length:var(--text-11)] text-[var(--danger)]" role="alert">{previewError}</p> : preview ? (
              <div className="space-y-2">
                <div className="flex flex-wrap items-center gap-2">
                  <p className="min-w-0 flex-1 truncate text-[length:var(--text-12)] font-medium">{preview.description || t('development.github.store.no_description')}</p>
                  {onRestore && <Button variant="secondary" size="sm" loading={restoring} disabled={restoring} onClick={() => void restore()}><RotateCcw size={11} />{t('development.github.gists.history_restore')}</Button>}
                </div>
                <div className="max-h-[360px] space-y-2 overflow-y-auto">
                  {preview.files.map((file) => (
                    <div key={file.filename} className="rounded-[var(--r-sm)] border border-[var(--border-subtle)] bg-[var(--bg-inset)]">
                      <div className="border-b border-[var(--border-subtle)] px-2 py-1 text-[length:var(--text-10)] font-medium text-[var(--text-secondary)]">{file.filename}</div>
                      <pre className="max-h-48 overflow-auto p-2 text-[length:var(--text-11)] leading-relaxed"><GistCode content={file.content} language={file.language} /></pre>
                    </div>
                  ))}
                </div>
              </div>
            ) : null}
          </div>
        </div>
      )}
    </Modal>
  )
}