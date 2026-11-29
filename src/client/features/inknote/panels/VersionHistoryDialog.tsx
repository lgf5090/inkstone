import { useCallback, useEffect, useState } from 'react'
import type { InknoteNoteVersion } from '@shared/inknote/api'
import { Button } from '../../../components/primitives'
import { Input } from '../../../components/form'
import { Modal, confirm } from '../../../components/overlay'
import { t } from '../../../lib/i18n'
import { useUi } from '../../../store/ui'
import { inknoteApi } from '../api'

interface VersionHistoryDialogProps {
  open: boolean
  onClose: () => void
  noteId: string
  onRestored: () => Promise<void>
}

export function VersionHistoryDialog({ open, onClose, noteId, onRestored }: VersionHistoryDialogProps) {
  const toast = useUi((state) => state.toast)
  const [versions, setVersions] = useState<InknoteNoteVersion[]>([])
  const [label, setLabel] = useState('')
  const [loading, setLoading] = useState(false)
  const [busy, setBusy] = useState(false)

  const load = useCallback(async () => {
    setLoading(true)
    try {
      setVersions((await inknoteApi.versions(noteId)).versions)
    } catch (error) {
      toast({ title: error instanceof Error ? error.message : String(error), tone: 'danger' })
    } finally {
      setLoading(false)
    }
  }, [noteId, toast])

  useEffect(() => {
    if (open) void load()
  }, [open, load])

  const create = async () => {
    setBusy(true)
    try {
      await inknoteApi.createVersion(noteId, label.trim() || undefined)
      setLabel('')
      await load()
    } catch (error) {
      toast({ title: error instanceof Error ? error.message : String(error), tone: 'danger' })
    } finally {
      setBusy(false)
    }
  }

  const remove = async (version: InknoteNoteVersion) => {
    const ok = await confirm({
      title: t('inknote.versions.delete'),
      description: t('inknote.versions.delete_confirm', { label: version.label }),
      confirmLabel: t('inknote.delete'),
      tone: 'danger',
    })
    if (!ok) return
    setBusy(true)
    try {
      await inknoteApi.deleteVersion(noteId, version.id)
      await load()
    } catch (error) {
      toast({ title: error instanceof Error ? error.message : String(error), tone: 'danger' })
    } finally {
      setBusy(false)
    }
  }

  const restore = async (version: InknoteNoteVersion) => {
    const ok = await confirm({
      title: t('inknote.versions.restore'),
      description: t('inknote.versions.restore_confirm', { label: version.label }),
      confirmLabel: t('inknote.versions.restore'),
      tone: 'danger',
    })
    if (!ok) return
    setBusy(true)
    try {
      await inknoteApi.restoreVersion(noteId, version.id)
      await onRestored()
      toast({ title: t('inknote.versions.restored') })
      onClose()
    } catch (error) {
      toast({ title: error instanceof Error ? error.message : String(error), tone: 'danger' })
    } finally {
      setBusy(false)
    }
  }

  return (
    <Modal open={open} onClose={onClose} title={t('inknote.versions.title')} width={560}>
      <div className="space-y-3">
        <div className="flex gap-2">
          <Input value={label} onChange={(event) => setLabel(event.target.value)} placeholder={t('inknote.versions.label')} aria-label={t('inknote.versions.label')} maxLength={120}/>
          <Button size="sm" onClick={() => void create()} disabled={busy || loading}>{t('inknote.versions.create')}</Button>
        </div>
        {loading ? <p className="py-6 text-center text-[length:var(--text-12)] text-[var(--text-tertiary)]">{t('inknote.versions.loading')}</p> : versions.length === 0 ? (
          <p className="py-6 text-center text-[length:var(--text-12)] text-[var(--text-tertiary)]">{t('inknote.versions.empty')}</p>
        ) : (
          <div className="max-h-[50vh] space-y-2 overflow-y-auto">
            {versions.map((version) => (
              <div key={version.id} className="flex items-center gap-2 rounded-[var(--r-md)] border border-[var(--border-subtle)] p-2">
                <div className="min-w-0 flex-1">
                  <p className="truncate text-[length:var(--text-12)] font-medium">{version.label}</p>
                  <p className="truncate text-[length:var(--text-11)] text-[var(--text-tertiary)]">{version.title} · {t('inknote.versions.pages', { count: String(version.pageCount) })} · {new Date(version.createdAt).toLocaleString()}</p>
                </div>
                <Button size="sm" variant="ghost" onClick={() => void restore(version)} disabled={busy}>{t('inknote.versions.restore')}</Button>
                <Button size="sm" variant="ghost" onClick={() => void remove(version)} disabled={busy}>{t('inknote.delete')}</Button>
              </div>
            ))}
          </div>
        )}
      </div>
    </Modal>
  )
}
