import { t } from '../../lib/i18n'
import { Button } from '../../components/primitives'
import { useNavStore } from './nav-store'
import { useNavApp } from './NavAppContext'

export function NavStatusBanners() {
  const { error } = useNavApp()
  const offlineDiscarded = useNavStore((state) => state.offlineDiscarded)
  const offlineDiscardError = useNavStore((state) => state.offlineDiscardError)
  const clearOfflineQueue = useNavStore((state) => state.clearOfflineQueue)
  const dismissOfflineDiscarded = useNavStore((state) => state.dismissOfflineDiscarded)
  const loadMoreError = useNavStore((state) => state.loadMoreError)
  const loadMore = useNavStore((state) => state.loadMore)
  return (
    <>
      {(error === 'offline' || error === 'offline_queue') && (
        <div role="status" className="flex shrink-0 flex-wrap items-center justify-center gap-2 border-b border-[var(--border-subtle)] bg-[var(--warning-soft)] px-3 py-1.5 text-center text-[length:var(--text-11-5)] text-[var(--warning)]">
          <span>{t(error === 'offline' ? 'nav.offline.active' : 'nav.offline.queued')}</span>
          {error === 'offline_queue' && (
            <Button size="sm" variant="ghost" onClick={clearOfflineQueue}>{t('nav.offline.clear_queue')}</Button>
          )}
        </div>
      )}
      {offlineDiscarded > 0 && (
        <div role="status" className="flex shrink-0 flex-wrap items-center justify-center gap-2 border-b border-[var(--border-subtle)] bg-[var(--danger-soft)] px-3 py-1.5 text-center text-[length:var(--text-11-5)] text-[var(--danger)]">
          <span>
            {t('nav.offline.discarded', { count: offlineDiscarded })}
            {offlineDiscardError ? ` · ${offlineDiscardError}` : ''}
          </span>
          <Button size="sm" variant="ghost" onClick={dismissOfflineDiscarded}>{t('nav.close')}</Button>
        </div>
      )}
      {loadMoreError && (
        <div role="alert" className="flex shrink-0 flex-wrap items-center justify-center gap-2 border-b border-[var(--border-subtle)] bg-[var(--danger-soft)] px-3 py-1.5 text-[length:var(--text-11-5)] text-[var(--danger)]">
          <span>{t('nav.load_more_failed')}</span>
          <Button size="sm" variant="ghost" onClick={() => void loadMore()}>{t('nav.retry')}</Button>
        </div>
      )}
    </>
  )
}