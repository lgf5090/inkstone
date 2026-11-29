import { useCallback, useEffect, useState } from 'react'
import { RotateCcw, Trash2 } from 'lucide-react'
import type { NavTrashEntry } from '@shared/nav/model'
import { Modal, confirm } from '../../components/overlay'
import { Button } from '../../components/primitives'
import { Select } from '../../components/form'
import { Empty, LoadingBlock } from '../../components/feedback'
import { t } from '../../lib/i18n'
import { relativeTime } from '../../lib/time'
import { useUi } from '../../store/ui'
import { categoryDisplayName, navApi } from './api'
import { navErrorToast } from './errors'
import { requestTokens, useNavStore } from './nav-store'

export function NavTrashModal({ open, onClose }: { open: boolean; onClose: () => void }) {
  const categories = useNavStore((state) => state.categories)
  const toast = useUi((state) => state.toast)
  const [entries, setEntries] = useState<NavTrashEntry[]>([])
  const [fallbacks, setFallbacks] = useState<Record<string, string>>({})
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [busyId, setBusyId] = useState<string | null>(null)

  const load = useCallback(async () => {
    setLoading(true)
    setError(null)
    try {
      const result = await navApi.trash(requestTokens(useNavStore.getState().unlocks))
      setEntries(result.entries)
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'load_failed')
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    if (!open) return
    let active = true
    setLoading(true)
    setError(null)
    void navApi.trash(requestTokens(useNavStore.getState().unlocks))
      .then((result) => { if (active) setEntries(result.entries) })
      .catch((reason) => { if (active) setError(reason instanceof Error ? reason.message : 'load_failed') })
      .finally(() => { if (active) setLoading(false) })
    return () => { active = false }
  }, [open])

  async function restore(entry: NavTrashEntry): Promise<void> {
    const categoryExists = categories.some((category) => category.id === entry.link.categoryId)
    const fallback = fallbacks[entry.link.id] ?? categories[0]?.id
    if (!categoryExists && !fallback) return
    setBusyId(entry.link.id)
    try {
      await navApi.restoreTrash(entry.link.id, categoryExists ? undefined : fallback, requestTokens(useNavStore.getState().unlocks))
      await useNavStore.getState().load(true)
      await load()
      toast({ title: t('nav.trash.restored'), tone: 'success' })
    } catch (reason) {
      toast({ ...navErrorToast(reason), tone: 'danger' })
    } finally {
      setBusyId(null)
    }
  }

  async function purge(entry: NavTrashEntry): Promise<void> {
    const confirmed = await confirm({ title: t('nav.trash.purge_confirm'), description: entry.link.title, confirmLabel: t('nav.delete'), tone: 'danger' })
    if (!confirmed) return
    setBusyId(entry.link.id)
    try {
      await navApi.purgeTrash(entry.link.id, requestTokens(useNavStore.getState().unlocks))
      await load()
      toast({ title: t('nav.trash.purged'), tone: 'success' })
    } catch (reason) {
      toast({ ...navErrorToast(reason), tone: 'danger' })
    } finally {
      setBusyId(null)
    }
  }

  return (
    <Modal open={open} onClose={onClose} title={t('nav.trash.title')} width={680} className="nav-surface" footer={<Button variant="ghost" onClick={onClose}>{t('nav.close')}</Button>}>
      <div className="flex flex-col gap-3">
        {error && <p role="alert" className="text-[length:var(--text-12)] text-[var(--danger)]">{error}</p>}
        {loading && entries.length === 0 ? <LoadingBlock label={t('common.loading')} /> : entries.length === 0 ? (
          <Empty art="folder" title={t('nav.trash.empty')} />
        ) : entries.map((entry) => {
          const categoryExists = categories.some((category) => category.id === entry.link.categoryId)
          return (
            <section key={entry.link.id} className="rounded-[var(--r-md)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-3">
              <div className="flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between sm:gap-3">
                <div className="min-w-0">
                  <p className="truncate text-[length:var(--text-13)] font-medium text-[var(--text-primary)]">{entry.link.title}</p>
                  <p className="truncate text-[length:var(--text-11.5)] text-[var(--text-tertiary)]">{entry.link.url}</p>
                  <p className="mt-1 text-[length:var(--text-10-5)] text-[var(--text-quaternary)]">{relativeTime(entry.deletedAt)}</p>
                </div>
                <div className="flex shrink-0 flex-wrap gap-1">
                  <Button size="sm" variant="secondary" icon={<RotateCcw size={13} />} loading={busyId === entry.link.id} disabled={!categoryExists && categories.length === 0} onClick={() => void restore(entry)}>{t('nav.trash.restore')}</Button>
                  <Button size="sm" variant="ghost" icon={<Trash2 size={13} />} loading={busyId === entry.link.id} onClick={() => void purge(entry)}>{t('nav.trash.purge')}</Button>
                </div>
              </div>
              {!categoryExists && categories.length > 0 && (
                <label className="mt-2 block text-[length:var(--text-11.5)] text-[var(--text-secondary)]">
                  {t('nav.trash.fallback')}
                  <Select value={fallbacks[entry.link.id] ?? categories[0]!.id} onChange={(event) => setFallbacks((current) => ({ ...current, [entry.link.id]: event.target.value }))} className="mt-1 w-full">
                    {categories.map((category) => <option key={category.id} value={category.id}>{categoryDisplayName(category.name, category.kind)}</option>)}
                  </Select>
                </label>
              )}
            </section>
          )
        })}
      </div>
    </Modal>
  )
}
