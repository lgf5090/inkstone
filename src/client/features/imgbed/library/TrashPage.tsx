import { useCallback, useEffect, useState, type ReactElement } from 'react'
import { FileText, RefreshCw, RotateCcw, Trash2 } from 'lucide-react'
import type { ImgbedListResult } from '@shared/imgbed/model'
import { formatBytes } from '@shared/byte-format'
import { Button, IconButton } from '../../../components/primitives'
import { Checkbox } from '../../../components/form'
import { Empty, LoadingBlock } from '../../../components/feedback'
import { confirm } from '../../../components/overlay'
import { t } from '../../../lib/i18n'
import { useUi } from '../../../store/ui'
import { imgbedPurgeTrash, imgbedRestoreTrash, imgbedTrash } from '../api'

const PAGE_SIZE = 50

export function TrashPage(): ReactElement {
  const [data, setData] = useState<ImgbedListResult | null>(null)
  const [loading, setLoading] = useState(true)
  const [loadingMore, setLoadingMore] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const toast = useUi((state) => state.toast)

  const load = useCallback(async (reset = true): Promise<void> => {
    if (reset) setLoading(true)
    else setLoadingMore(true)
    setError('')
    try {
      const next = await imgbedTrash({ count: PAGE_SIZE, start: reset ? 0 : data?.files.length ?? 0 })
      setData((current) => reset ? next : current ? { ...next, files: [...current.files, ...next.files] } : next)
      if (reset) setSelected(new Set())
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : t('imgbed.common.error'))
    } finally {
      setLoading(false)
      setLoadingMore(false)
    }
  }, [data?.files.length])

  useEffect(() => { void load() }, [])

  const restore = async (ids: string[]): Promise<void> => {
    if (!ids.length) return
    if (!(await confirm({ title: t('imgbed.trash.restore_confirm', { count: ids.length }), confirmLabel: t('imgbed.trash.restore') }))) return
    setBusy(true)
    try {
      const result = await imgbedRestoreTrash(ids)
      if (result.failed.length) toast({ title: t('imgbed.common.error'), tone: 'danger' })
      else toast({ title: t('imgbed.trash.restored'), tone: 'success' })
      await load()
    } catch (reason) {
      toast({ title: reason instanceof Error ? reason.message : t('imgbed.common.error'), tone: 'danger' })
    } finally {
      setBusy(false)
    }
  }

  const purge = async (ids: string[]): Promise<void> => {
    if (!ids.length) return
    if (!(await confirm({ title: t('imgbed.trash.purge_confirm', { count: ids.length }), tone: 'danger', confirmLabel: t('imgbed.trash.purge') }))) return
    setBusy(true)
    try {
      const result = await imgbedPurgeTrash(ids)
      if (result.failed.length) toast({ title: t('imgbed.common.error'), tone: 'danger' })
      else toast({ title: t('imgbed.trash.purged'), tone: 'success' })
      await load()
    } catch (reason) {
      toast({ title: reason instanceof Error ? reason.message : t('imgbed.common.error'), tone: 'danger' })
    } finally {
      setBusy(false)
    }
  }

  const ids = [...selected]
  const allSelected = Boolean(data?.files.length) && data!.files.every((file) => selected.has(file.id))
  const toggle = (id: string): void => {
    setSelected((current) => {
      const next = new Set(current)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  return (
    <div className="flex flex-col gap-3 p-3 md:p-5">
      <div className="flex flex-wrap items-center gap-2">
        <h2 className="min-w-0 flex-1 text-[length:var(--text-13)] font-semibold text-[var(--text-primary)]">{t('imgbed.trash.title')}</h2>
        <IconButton label={t('imgbed.common.refresh')} onClick={() => void load()} disabled={busy}><RefreshCw size={15} /></IconButton>
      </div>
      <p className="text-[length:var(--text-11)] text-[var(--text-tertiary)]">{t('imgbed.trash.hint')}</p>
      <div className="flex flex-wrap items-center gap-2">
        <Checkbox checked={allSelected} onChange={() => setSelected(allSelected ? new Set() : new Set(data?.files.map((file) => file.id) ?? []))} label={t('imgbed.library.select_page')} />
        {ids.length > 0 ? <span className="text-[length:var(--text-11)] text-[var(--text-tertiary)]">{t('imgbed.library.selected', { count: ids.length })}</span> : null}
        {ids.length > 0 ? <>
          <Button size="sm" variant="secondary" icon={<RotateCcw size={13} />} loading={busy} onClick={() => void restore(ids)}>{t('imgbed.trash.restore')}</Button>
          <Button size="sm" variant="danger" icon={<Trash2 size={13} />} loading={busy} onClick={() => void purge(ids)}>{t('imgbed.trash.purge')}</Button>
        </> : null}
      </div>
      {loading ? <LoadingBlock label={t('imgbed.common.loading')} /> : error ? (
        <Empty art="search" title={error} action={<Button onClick={() => void load()}>{t('imgbed.common.retry')}</Button>} />
      ) : !data?.files.length ? (
        <Empty art="search" title={t('imgbed.trash.empty')} />
      ) : (
        <ul className="divide-y divide-[var(--border-subtle)] rounded-[var(--r-md)] border border-[var(--border-subtle)] bg-[var(--bg-surface)]">
          {data.files.map((file) => (
            <li key={file.id} className="flex flex-wrap items-center gap-2 px-3 py-2">
              <Checkbox checked={selected.has(file.id)} onChange={() => toggle(file.id)} ariaLabel={t('imgbed.library.select_file', { name: file.fileName })} />
              <FileText size={16} className="shrink-0 text-[var(--text-quaternary)]" aria-hidden="true" />
              <div className="min-w-0 flex-1">
                <div className="truncate text-[length:var(--text-12)] text-[var(--text-primary)]" title={file.id}>{file.fileName}</div>
                <div className="truncate text-[length:var(--text-10-5)] text-[var(--text-quaternary)]">{formatBytes(file.sizeBytes)} · {t('imgbed.trash.deleted_at')} {file.deletedAt ? new Date(file.deletedAt).toLocaleString() : '—'}</div>
              </div>
              <Button size="sm" variant="secondary" icon={<RotateCcw size={13} />} disabled={busy} onClick={() => void restore([file.id])}>{t('imgbed.trash.restore')}</Button>
              <IconButton label={t('imgbed.trash.purge_file', { name: file.fileName })} disabled={busy} onClick={() => void purge([file.id])}><Trash2 size={14} /></IconButton>
            </li>
          ))}
        </ul>
      )}
      {data && data.files.length < data.totalCount ? <div className="flex justify-center"><Button size="sm" variant="secondary" loading={loadingMore} onClick={() => void load(false)}>{t('imgbed.library.load_more')}</Button></div> : null}
    </div>
  )
}
