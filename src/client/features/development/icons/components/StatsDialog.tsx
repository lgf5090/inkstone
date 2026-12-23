import { useEffect, useState } from 'react'
import type { IconUsageStats } from '@shared/development/icons/types'
import { t } from '../../../../lib/i18n'
import { Modal } from '../../../../components/overlay'
import { Button } from '../../../../components/primitives'
import { fetchStats } from '../api'

const RANGES = [7, 30, 90, 365] as const

// Usage panel backed by the existing `/stats` endpoint; bars stay SVG-free so no chart dependency is needed.
export function StatsDialog({ open, onClose, onOpenAsset }: {
  open: boolean
  onClose: () => void
  onOpenAsset: (id: string) => void
}) {
  const [days, setDays] = useState<(typeof RANGES)[number]>(30)
  const [data, setData] = useState<IconUsageStats | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')

  useEffect(() => {
    if (!open) return
    let cancelled = false
    setLoading(true)
    setError('')
    fetchStats(days)
      .then((result) => { if (!cancelled) setData(result) })
      .catch((cause: unknown) => { if (!cancelled) setError(cause instanceof Error ? cause.message : t('development.icons.grid.error')) })
      .finally(() => { if (!cancelled) setLoading(false) })
    return () => { cancelled = true }
  }, [days, open])

  const daily = data?.daily ?? []
  const max = Math.max(1, ...daily.map((entry) => entry.count))

  return (
    <Modal open={open} onClose={onClose} title={t('development.icons.stats.title')} width={560}>
      <div className="space-y-4">
        <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label={t('development.icons.stats.days')}>
          {RANGES.map((value) => (
            <Button key={value} size="sm" variant={days === value ? 'primary' : 'secondary'} onClick={() => setDays(value)}>
              {t(`development.icons.stats.days_${value}` as never)}
            </Button>
          ))}
        </div>
        {error && <div role="alert" className="text-[length:var(--text-11)] text-[var(--danger)]">{error}</div>}
        {loading && <div className="py-6 text-center text-[length:var(--text-12)] text-[var(--text-tertiary)]">{t('development.icons.grid.loading')}</div>}
        {!loading && !error && (
          <>
            <div>
              <div className="mb-2 text-[length:var(--text-11)] font-semibold uppercase tracking-wide text-[var(--text-tertiary)]">{t('development.icons.stats.daily')}</div>
              {daily.length ? (
                <div className="flex h-32 items-end gap-1" role="img" aria-label={t('development.icons.stats.daily')}>
                  {daily.map((entry) => (
                    <div key={entry.day} className="flex min-w-0 flex-1 flex-col items-center gap-1" title={`${entry.day}: ${entry.count}`}>
                      <div className="flex h-24 w-full items-end">
                        <div className="w-full rounded-t-[var(--r-sm)] bg-[var(--accent)]" style={{ height: `${Math.max(2, Math.round((entry.count / max) * 96))}%` }} />
                      </div>
                      <span className="max-w-full truncate text-[length:var(--text-9)] text-[var(--text-quaternary)]">{entry.day.slice(5)}</span>
                    </div>
                  ))}
                </div>
              ) : <p className="text-[length:var(--text-12)] text-[var(--text-tertiary)]">{t('development.icons.stats.empty')}</p>}
            </div>
            <div>
              <div className="mb-2 text-[length:var(--text-11)] font-semibold uppercase tracking-wide text-[var(--text-tertiary)]">{t('development.icons.stats.top')}</div>
              {(data?.top ?? []).length ? (
                <div className="space-y-1">
                  {(data?.top ?? []).map((entry) => (
                    <button key={entry.id} type="button" onClick={() => onOpenAsset(entry.id)} className="flex w-full items-center justify-between gap-2 rounded-[var(--r-sm)] border border-[var(--border-subtle)] px-2 py-1.5 text-left hover:bg-[var(--bg-hover)]">
                      <span className="truncate text-[length:var(--text-12)] text-[var(--text-primary)]">{entry.name}</span>
                      <span className="tabular-nums text-[length:var(--text-11)] text-[var(--text-tertiary)]">{entry.count}</span>
                    </button>
                  ))}
                </div>
              ) : <p className="text-[length:var(--text-12)] text-[var(--text-tertiary)]">{t('development.icons.stats.top_empty')}</p>}
            </div>
          </>
        )}
      </div>
    </Modal>
  )
}