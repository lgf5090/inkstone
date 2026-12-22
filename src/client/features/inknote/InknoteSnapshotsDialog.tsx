import { useCallback, useEffect, useState } from 'react'

import { t } from '../../lib/i18n'

import { Button } from '../../components/primitives'
import { Modal, confirm } from '../../components/overlay'
import { LoadingBlock } from '../../components/feedback'
import { useUi } from '../../store/ui'

import { inknoteApi } from './api'

import { useInknoteStore, type InknoteSaveState } from './store'

export function saveStateLabel(state: InknoteSaveState): string {
  if (state === 'saving') return t('inknote.saving')
  if (state === 'pending') return t('inknote.save')
  if (state === 'offline') return t('inknote.offline')
  if (state === 'error') return t('inknote.save_failed')
  if (state === 'conflict') return t('inknote.conflict')
  if (state === 'idle') return t('inknote.not_saved')
  return t('inknote.saved')
}

export function snapSize(bytes: number): string {
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`
}

export function SnapshotsDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const toast = useUi((state) => state.toast)
  const [items, setItems] = useState<{ id: string; label: string; noteCount: number; size: number; createdAt: number }[]>([])
  const [busy, setBusy] = useState(false)
  const [loading, setLoading] = useState(false)
  const [loadError, setLoadError] = useState(false)
  const load = useCallback(() => {
    if (!open) return
    setLoading(true)
    setLoadError(false)
    void inknoteApi.snapshots().then((response) => {
      setItems(response.snapshots)
      setLoading(false)
    }).catch(() => {
      setLoadError(true)
      setLoading(false)
    })
  }, [open])
  useEffect(() => { void load() }, [load])
  return (
    <Modal open={open} onClose={onClose} title={t('inknote.settings.snapshots')} width={520}>
      <div className="space-y-1">
        <div className="mb-2 flex items-center gap-2">
          <Button size="sm" variant="primary" loading={busy} onClick={() => { setBusy(true); void inknoteApi.createSnapshot('manual').then(load).catch((error) => toast({ title: error instanceof Error ? error.message : String(error), tone: 'danger' })).finally(() => setBusy(false)) }}>{t('inknote.settings.snapshots')}</Button>
          <span className="text-[length:var(--text-10-5)] text-[var(--text-tertiary)]">{t('inknote.snapshots.retention')}</span>
        </div>
        {loading && <LoadingBlock />}
        {loadError && (
          <div role="alert" className="py-4 text-center">
            <p className="text-[length:var(--text-12)] text-[var(--danger)]">{t('inknote.load_failed')}</p>
            <Button size="sm" variant="secondary" className="mt-2" onClick={load}>{t('inknote.retry')}</Button>
          </div>
        )}
        {!loading && !loadError && items.length === 0 && <p className="py-4 text-center text-[length:var(--text-12)] text-[var(--text-tertiary)]">{t('inknote.snapshots.empty')}</p>}
        {!loading && !loadError && items.map((item) => (
          <div key={item.id} className="flex items-center gap-2 rounded-[var(--r-sm)] border border-[var(--border-subtle)] px-2 py-1.5">
            <span className="min-w-0 flex-1 truncate text-[length:var(--text-12)]">{new Date(item.createdAt).toLocaleString()} · {t('inknote.snapshots.notes', { count: String(item.noteCount) })} · {snapSize(item.size)}{item.label !== 'manual' ? ` · ${item.label}` : ''}</span>
            <button type="button" className="text-[length:var(--text-11)] underline" onClick={() => void (async () => {
              const ok = await confirm({ title: t('inknote.restore'), description: t('inknote.snapshots.restore_confirm'), confirmLabel: t('inknote.restore') })
              if (!ok) return
              try {
                await inknoteApi.restoreSnapshot(item.id)
                onClose()
                void useInknoteStore.getState().bootstrap()
              } catch (error) {
                toast({ title: String(error), tone: 'danger' })
              }
            })()}>{t('inknote.restore')}</button>
            <button type="button" className="text-[length:var(--text-11)] text-[var(--danger)]" onClick={() => void inknoteApi.deleteSnapshot(item.id).then(load).catch((error) => toast({ title: error instanceof Error ? error.message : String(error), tone: 'danger' }))}>{t('inknote.delete')}</button>
          </div>
        ))}
      </div>
    </Modal>
  )
}

