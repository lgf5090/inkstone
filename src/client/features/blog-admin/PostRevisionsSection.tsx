import { useState } from 'react'
import { Badge, Button, SectionLabel } from '../../components/primitives'
import { confirm } from '../../components/overlay'
import { api } from '../../lib/api'
import { t } from '../../lib/i18n'
import { useUi } from '../../store/ui'
import { AdminEmpty, AdminError, AdminLoading, formatDateTime, useAdminResource } from './shared'

export function PostRevisionsSection({ postId, currentHash, onRestored }: {
  postId: string
  currentHash: string
  onRestored: () => Promise<void>
}) {
  const toast = useUi((state) => state.toast)
  const [busyHash, setBusyHash] = useState('')
  const revisions = useAdminResource(() => api.blog.revisions(postId), [postId, currentHash])

  const restore = async (contentHash: string) => {
    if (busyHash) return
    const ok = await confirm({
      title: t('blog.admin.snapshot_revision_restore_title'),
      description: t('blog.admin.snapshot_revision_restore_desc'),
      confirmLabel: t('blog.admin.snapshot_revision_restore'),
      tone: 'danger',
    })
    if (!ok) return
    setBusyHash(contentHash)
    try {
      await api.blog.restoreRevision(postId, contentHash)
      toast({ title: t('blog.admin.snapshot_revision_restored'), tone: 'success' })
      await onRestored()
      await revisions.reload()
    } catch (error) {
      toast({ title: t('blog.admin.snapshot_revision_restore_failed'), description: error instanceof Error ? error.message : String(error), tone: 'danger' })
    } finally {
      setBusyHash('')
    }
  }

  return (
    <section aria-label={t('blog.admin.snapshot_revisions')}>
      <SectionLabel>{t('blog.admin.snapshot_revisions')}</SectionLabel>
      <div className="rounded-[var(--r-lg)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-3">
        {revisions.error ? (
          <AdminError message={revisions.error} onRetry={() => void revisions.reload()} />
        ) : !revisions.data ? (
          <AdminLoading />
        ) : revisions.data.items.length === 0 ? (
          <AdminEmpty>{t('blog.admin.snapshot_revisions_empty')}</AdminEmpty>
        ) : (
          <ul className="divide-y divide-[var(--border-subtle)]">
            {revisions.data.items.map((revision) => (
              <li key={revision.contentHash} className="flex flex-wrap items-center gap-2 py-2 first:pt-0 last:pb-0">
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-1.5">
                    <span className="text-[length:var(--text-12)] text-[var(--text-primary)]">{formatDateTime(revision.createdAt)}</span>
                    {revision.current && <Badge tone="success">{t('blog.admin.snapshot_revision_current')}</Badge>}
                  </div>
                  <span className="block truncate text-[length:var(--text-10-5)] text-[var(--text-quaternary)]">{revision.rendererVersion} · {revision.contentHash.slice(0, 12)}</span>
                </div>
                {!revision.current && (
                  <Button size="sm" variant="ghost" loading={busyHash === revision.contentHash} onClick={() => void restore(revision.contentHash)}>
                    {t('blog.admin.snapshot_revision_restore')}
                  </Button>
                )}
              </li>
            ))}
          </ul>
        )}
      </div>
    </section>
  )
}
