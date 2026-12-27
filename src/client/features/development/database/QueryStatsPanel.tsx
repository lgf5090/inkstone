import { BarChart3 } from 'lucide-react'
import type { QueryHistoryEntry } from '@shared/development/database/types'
import { t } from '../../../lib/i18n'
import { formatByteSize, summarizeQueryHistory } from './query-stats'

export function QueryStatsPanel({ history }: { history: QueryHistoryEntry[] }) {
  const stats = summarizeQueryHistory(history)
  return (
    <details className="relative shrink-0">
      <summary className="inline-flex h-7 cursor-pointer list-none items-center gap-1 rounded-[var(--r-sm)] px-2 text-[length:var(--text-11)] text-[var(--text-tertiary)] hover:bg-[var(--bg-hover)] [&::-webkit-details-marker]:hidden">
        <BarChart3 size={12} aria-hidden="true" />
        {t('development.database.stats.title')}
      </summary>
      <div className="absolute right-0 top-7 z-30 w-80 rounded-[var(--r-lg)] border border-[var(--border-default)] bg-[var(--bg-overlay)] p-3 text-[length:var(--text-11)] shadow-[var(--shadow-pop)]">
        <dl className="mb-2 grid grid-cols-3 gap-2">
          <div>
            <dt className="text-[var(--text-tertiary)]">{t('development.database.stats.total')}</dt>
            <dd className="font-semibold text-[var(--text-primary)]">{stats.total}</dd>
          </div>
          <div>
            <dt className="text-[var(--text-tertiary)]">{t('development.database.stats.success_rate')}</dt>
            <dd className="font-semibold text-[var(--text-primary)]">{stats.successRate}%</dd>
          </div>
          <div>
            <dt className="text-[var(--text-tertiary)]">{t('development.database.stats.average_ms')}</dt>
            <dd className="font-semibold text-[var(--text-primary)]">{stats.averageMs}{t('development.database.query.ms')}</dd>
          </div>
          <div>
            <dt className="text-[var(--text-tertiary)]">{t('development.database.stats.total_rows')}</dt>
            <dd className="font-semibold text-[var(--text-primary)]">{stats.totalRows}</dd>
          </div>
          <div>
            <dt className="text-[var(--text-tertiary)]">{t('development.database.stats.total_bytes')}</dt>
            <dd className="font-semibold text-[var(--text-primary)]">{formatByteSize(stats.totalBytes)}</dd>
          </div>
        </dl>
        <div className="border-t border-[var(--border-subtle)] pt-2">
          <p className="mb-1 text-[var(--text-tertiary)]">{t('development.database.stats.slow_queries', { count: stats.slowCount })}</p>
          {stats.slowest.length === 0 ? (
            <p className="text-[var(--text-tertiary)]">{t('development.database.stats.no_slow')}</p>
          ) : (
            <ol className="space-y-1">
              {stats.slowest.map((entry) => (
                <li key={entry.id} className="flex items-center gap-2">
                  <span className="min-w-0 flex-1 truncate font-mono text-[var(--text-secondary)]">{entry.query}</span>
                  <span className="shrink-0 text-[var(--warning)]">{entry.durationMs}{t('development.database.query.ms')}</span>
                </li>
              ))}
            </ol>
          )}
        </div>
      </div>
    </details>
  )
}