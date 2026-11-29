import { useCallback, useEffect, useState } from 'react'
import { Copy, Trash2 } from 'lucide-react'
import type { NavDuplicateGroup } from '@shared/nav/model'
import { Modal, confirm } from '../../components/overlay'
import { Button } from '../../components/primitives'
import { Select } from '../../components/form'
import { Empty, LoadingBlock } from '../../components/feedback'
import { t } from '../../lib/i18n'
import { useUi } from '../../store/ui'
import { categoryDisplayName, navApi } from './api'
import { navErrorToast } from './errors'
import { requestTokens, useNavStore } from './nav-store'

export function NavDuplicatesModal({ open, onClose }: { open: boolean; onClose: () => void }) {
  const categories = useNavStore((state) => state.categories)
  const toast = useUi((state) => state.toast)
  const [groups, setGroups] = useState<NavDuplicateGroup[]>([])
  const [keepers, setKeepers] = useState<Record<string, string>>({})
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [busyKey, setBusyKey] = useState<string | null>(null)

  const load = useCallback(async () => {
    setLoading(true)
    setError(null)
    try {
      const result = await navApi.duplicates(requestTokens(useNavStore.getState().unlocks))
      setGroups(result.groups)
      setKeepers(Object.fromEntries(result.groups.map((group) => [group.key, group.links[0]!.id])))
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
    void navApi.duplicates(requestTokens(useNavStore.getState().unlocks))
      .then((result) => {
        if (!active) return
        setGroups(result.groups)
        setKeepers(Object.fromEntries(result.groups.map((group) => [group.key, group.links[0]!.id])))
      })
      .catch((reason) => { if (active) setError(reason instanceof Error ? reason.message : 'load_failed') })
      .finally(() => { if (active) setLoading(false) })
    return () => { active = false }
  }, [open])

  async function merge(group: NavDuplicateGroup): Promise<void> {
    const keeper = keepers[group.key] ?? group.links[0]!.id
    const ids = group.links.filter((link) => link.id !== keeper).map((link) => link.id)
    if (!ids.length) return
    const confirmed = await confirm({
      title: t('nav.duplicates.delete_confirm'),
      description: t('nav.duplicates.delete_hint', { count: ids.length }),
      confirmLabel: t('nav.delete'),
      tone: 'danger',
    })
    if (!confirmed) return
    setBusyKey(group.key)
    try {
      const result = await useNavStore.getState().batch({ action: 'delete', ids })
      await load()
      if (result.failed.length) {
        toast({ title: t('nav.duplicates.partial', { succeeded: ids.length - result.failed.length, failed: result.failed.length }), tone: 'danger' })
      } else {
        toast({ title: t('nav.duplicates.merged'), tone: 'success' })
      }
    } catch (reason) {
      toast({ ...navErrorToast(reason), tone: 'danger' })
    } finally {
      setBusyKey(null)
    }
  }

  const categoryNames = new Map(categories.map((category) => [category.id, categoryDisplayName(category.name, category.kind)]))
  return (
    <Modal open={open} onClose={onClose} title={t('nav.duplicates.title')} width={720} className="nav-surface" footer={<Button variant="ghost" onClick={onClose}>{t('nav.close')}</Button>}>
      <div className="flex flex-col gap-3">
        {error && <p role="alert" className="text-[length:var(--text-12)] text-[var(--danger)]">{error}</p>}
        {loading && groups.length === 0 ? <LoadingBlock label={t('common.loading')} /> : groups.length === 0 ? (
          <Empty art="folder" title={t('nav.duplicates.empty')} />
        ) : groups.map((group) => (
          <section key={group.key} className="rounded-[var(--r-md)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-3">
            <div className="mb-2 flex items-start gap-2">
              <Copy size={14} className="mt-0.5 shrink-0 text-[var(--text-tertiary)]" />
              <p className="min-w-0 flex-1 break-all font-mono text-[length:var(--text-11.5)] text-[var(--text-secondary)]">{group.key}</p>
            </div>
            <div className="flex flex-col gap-2 sm:flex-row sm:items-end">
              <label className="min-w-0 flex-1 text-[length:var(--text-11.5)] text-[var(--text-secondary)]">
                {t('nav.duplicates.keeper')}
                <Select value={keepers[group.key] ?? group.links[0]!.id} onChange={(event) => setKeepers((current) => ({ ...current, [group.key]: event.target.value }))} className="mt-1 w-full">
                  {group.links.map((link) => <option key={link.id} value={link.id}>{link.title} · {categoryNames.get(link.categoryId) ?? t('nav.uncategorized')}</option>)}
                </Select>
              </label>
              <Button size="sm" variant="danger" icon={<Trash2 size={13} />} loading={busyKey === group.key} onClick={() => void merge(group)}>{t('nav.duplicates.merge')}</Button>
            </div>
          </section>
        ))}
      </div>
    </Modal>
  )
}
