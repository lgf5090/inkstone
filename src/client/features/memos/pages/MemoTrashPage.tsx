import { useCallback, useEffect, useRef, useState, type ReactElement } from 'react'
import { RotateCcw, Trash2 } from 'lucide-react'
import type { MemoTrashEntry } from '@shared/memos/types'
import { Button } from '../../../components/primitives'
import { Empty, LoadingBlock } from '../../../components/feedback'
import { confirm } from '../../../components/overlay'
import { t } from '../../../lib/i18n'
import { fullTime } from '../../../lib/time'
import { useUi } from '../../../store/ui'
import { memosApi } from '../api'
import { memoErrorMessage } from '../errors'
import { bump, useRevision } from '../events'
import { useMemoResource } from '../use-resource'

const REFRESH_DOMAINS = ['list', 'detail', 'stats', 'attachments'] as const

export function MemoTrashPage(): ReactElement {
  const revision = useRevision('list')
  const [more, setMore] = useState<MemoTrashEntry[]>([])
  const [cursor, setCursor] = useState<string | null>(null)
  const [loadingMore, setLoadingMore] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [busyId, setBusyId] = useState<string | null>(null)
  const ticket = useRef(0)
  const resource = useMemoResource((signal) => memosApi.trash.list(null, signal), [revision])

  useEffect(() => {
    ticket.current += 1
    setMore([])
    setCursor(null)
    setLoadingMore(false)
    setError(null)
  }, [revision])

  const firstIds = new Set((resource.data?.items ?? []).map((entry) => entry.id))
  const items = [...(resource.data?.items ?? []), ...more.filter((entry) => !firstIds.has(entry.id))]
  const nextCursor = cursor ?? resource.data?.nextCursor ?? null

  const loadMore = useCallback(async (): Promise<void> => {
    if (!nextCursor || loadingMore) return
    const currentTicket = ++ticket.current
    setLoadingMore(true)
    setError(null)
    try {
      const page = await memosApi.trash.list(nextCursor)
      if (currentTicket !== ticket.current) return
      setMore((current) => [...current, ...page.items])
      setCursor(page.nextCursor)
    } catch (cause) {
      if (currentTicket === ticket.current) setError(memoErrorMessage(cause))
    } finally {
      if (currentTicket === ticket.current) setLoadingMore(false)
    }
  }, [loadingMore, nextCursor])

  const restore = async (id: string): Promise<void> => {
    setBusyId(id)
    setError(null)
    try {
      await memosApi.restore(id)
      for (const domain of REFRESH_DOMAINS) bump(domain)
    } catch (cause) {
      setError(memoErrorMessage(cause))
    } finally {
      setBusyId(null)
    }
  }

  const purge = async (id: string): Promise<void> => {
    const confirmed = await confirm({
      title: t('memos.trash.purge_title'),
      description: t('memos.trash.purge_description'),
      confirmLabel: t('memos.trash.purge_confirm'),
      tone: 'danger',
    })
    if (!confirmed) return
    setBusyId(id)
    setError(null)
    try {
      await memosApi.purge(id)
      for (const domain of REFRESH_DOMAINS) bump(domain)
      useUi.getState().toast({ title: t('memos.trash.purged'), tone: 'success' })
    } catch (cause) {
      setError(memoErrorMessage(cause))
    } finally {
      setBusyId(null)
    }
  }

  return (
    <div className="h-full min-h-0 overflow-y-auto" data-memos-trash="">
      <div className="mx-auto w-full max-w-[var(--memo-page-width)] px-3 py-3 md:px-5 md:py-4">
        <h2 className="text-[length:var(--text-15)] font-semibold text-[var(--text-primary)]">{t('memos.nav.trash')}</h2>
        <p className="mt-0.5 text-[length:var(--text-11-5)] leading-relaxed text-[var(--text-tertiary)]">
          {t('memos.trash.description')}
        </p>
        {resource.status === 'loading' && !resource.data ? <LoadingBlock label={t('memos.common.loading')} /> : null}
        {resource.status === 'error' && !resource.data ? (
          <Empty
            art="notes"
            title={t('memos.trash.error')}
            description={resource.error ?? t('memos.feed.error_description')}
            action={<Button size="sm" onClick={resource.reload}>{t('memos.common.retry')}</Button>}
          />
        ) : null}
        {resource.status === 'ready' && items.length === 0 ? (
          <Empty art="archive" title={t('memos.trash.empty_title')} description={t('memos.trash.empty_description')} />
        ) : null}
        {items.length > 0 ? (
          <ul className="mt-3 space-y-2">
            {items.map((entry) => (
              <li key={entry.id} className="rounded-[var(--r-lg)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-3">
                <p className="whitespace-pre-wrap break-words text-[length:var(--text-12-5)] text-[var(--text-primary)]">
                  {entry.encrypted ? t('memos.cipher.badge_locked') : entry.content || entry.snippet}
                </p>
                <div className="mt-2 flex flex-wrap items-center gap-2">
                  <time dateTime={new Date(entry.deletedAt * 1000).toISOString()} className="text-[length:var(--text-11)] text-[var(--text-tertiary)]">
                    {t('memos.trash.deleted_at', { time: fullTime(entry.deletedAt * 1000) })}
                  </time>
                  <div className="ml-auto flex gap-1.5">
                    <Button size="sm" variant="secondary" icon={<RotateCcw size={13} />} loading={busyId === entry.id} onClick={() => void restore(entry.id)}>
                      {t('memos.card.restore')}
                    </Button>
                    <Button size="sm" variant="ghost" icon={<Trash2 size={13} />} loading={busyId === entry.id} onClick={() => void purge(entry.id)}>
                      {t('memos.trash.purge')}
                    </Button>
                  </div>
                </div>
              </li>
            ))}
          </ul>
        ) : null}
        {nextCursor ? (
          <div className="mt-3 flex justify-center">
            <Button size="sm" variant="secondary" loading={loadingMore} onClick={() => void loadMore()}>
              {loadingMore ? t('memos.inbox.loading_more') : t('memos.inbox.load_more')}
            </Button>
          </div>
        ) : null}
        {error ? <p role="alert" className="mt-2 text-[length:var(--text-11-5)] text-[var(--danger)]">{error}</p> : null}
      </div>
    </div>
  )
}
