import { useEffect, useState } from 'react'
import { Loader2, RefreshCw } from 'lucide-react'
import { t } from '../../../lib/i18n'
import { Button, IconButton } from '../../../components/primitives'
import { Modal } from '../../../components/overlay'
import { buildColumnProfileQueries, toColumnProfile, type ColumnProfile } from './column-profile'
import type { StudioDriver } from './drivers'

export interface ColumnProfileTarget {
  column: string
  type: string
}

export interface ColumnProfileDialogProps {
  driver: StudioDriver | null
  table: string
  target: ColumnProfileTarget | null
  onClose: () => void
}

function formatValue(value: unknown): string {
  if (value === null || value === undefined) return 'NULL'
  if (value instanceof Uint8Array) return `[BLOB ${value.byteLength}]`
  if (typeof value === 'object') {
    const text = JSON.stringify(value)
    return text.length > 120 ? `${text.slice(0, 117)}…` : text
  }
  const text = String(value)
  return text.length > 120 ? `${text.slice(0, 117)}…` : text
}

function formatNumber(value: number): string {
  return value.toLocaleString()
}

export function ColumnProfileDialog({ driver, table, target, onClose }: ColumnProfileDialogProps) {
  const [profile, setProfile] = useState<ColumnProfile | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [revision, setRevision] = useState(0)

  useEffect(() => {
    if (!driver || !target) {
      setProfile(null)
      setError(null)
      return
    }
    let cancelled = false
    const run = async () => {
      setLoading(true)
      setError(null)
      try {
        const queries = buildColumnProfileQueries(table, target.column, target.type)
        const summary = await driver.query(queries.summary, [], { recordHistory: false })
        const top = await driver.query(queries.topValues, [], { recordHistory: false })
        if (!cancelled) setProfile(toColumnProfile(summary.rows[0], top.rows))
      } catch (cause) {
        if (!cancelled) {
          setProfile(null)
          setError(cause instanceof Error ? cause.message : String(cause))
        }
      } finally {
        if (!cancelled) setLoading(false)
      }
    }
    void run()
    return () => {
      cancelled = true
    }
  }, [driver, table, target, revision])

  return (
    <Modal
      open={target !== null}
      onClose={onClose}
      title={t('development.database.profile.title', { column: target?.column ?? '' })}
      description={t('development.database.profile.description')}
      width={520}
      footer={
        <>
          <Button variant="ghost" size="sm" onClick={() => setRevision((value) => value + 1)} disabled={loading || !driver}>
            <RefreshCw size={13} />
            {t('development.database.profile.refresh')}
          </Button>
          <Button variant="secondary" size="sm" onClick={onClose}>{t('development.database.common.close')}</Button>
        </>
      }
    >
      {loading && (
        <p role="status" className="flex items-center justify-center gap-2 py-8 text-[length:var(--text-12)] text-[var(--text-tertiary)]">
          <Loader2 size={14} className="animate-spin" />
          {t('development.database.profile.loading')}
        </p>
      )}
      {!loading && error && (
        <p role="alert" className="rounded-[var(--r-md)] border border-[var(--danger)]/30 bg-[var(--danger-soft)] p-2 text-[length:var(--text-12)] text-[var(--danger)]">
          {error}
        </p>
      )}
      {!loading && !error && profile && (
        <div className="space-y-3">
          <dl className="grid grid-cols-2 gap-2 sm:grid-cols-3">
            {[
              [t('development.database.profile.total'), formatNumber(profile.total)],
              [t('development.database.profile.non_null'), formatNumber(profile.nonNull)],
              [t('development.database.profile.null_percent'), `${profile.nullPercent.toFixed(1)}%`],
              [t('development.database.profile.distinct'), profile.distinct === null ? '—' : formatNumber(profile.distinct)],
              [t('development.database.profile.min'), formatValue(profile.min)],
              [t('development.database.profile.max'), formatValue(profile.max)],
            ].map(([label, value]) => (
              <div key={label} className="rounded-[var(--r-md)] border border-[var(--border-subtle)] bg-[var(--bg-inset)] px-2 py-1.5">
                <dt className="text-[length:var(--text-11)] text-[var(--text-tertiary)]">{label}</dt>
                <dd className="truncate font-mono text-[length:var(--text-13)] text-[var(--text-primary)]" title={value}>{value}</dd>
              </div>
            ))}
          </dl>
          <div>
            <div className="mb-1 flex items-center justify-between">
              <span className="text-[length:var(--text-12)] font-medium text-[var(--text-secondary)]">{t('development.database.profile.top_values')}</span>
              <IconButton label={t('development.database.profile.refresh')} size="xs" onClick={() => setRevision((value) => value + 1)}>
                <RefreshCw size={12} />
              </IconButton>
            </div>
            {profile.top.length === 0 ? (
              <p className="py-3 text-center text-[length:var(--text-11)] text-[var(--text-tertiary)]">{t('development.database.profile.no_values')}</p>
            ) : (
              <table className="w-full border-collapse text-[length:var(--text-11)]">
                <thead className="text-left text-[var(--text-tertiary)]">
                  <tr>
                    <th className="px-2 py-1 font-medium">{t('development.database.profile.value')}</th>
                    <th className="w-24 px-2 py-1 text-right font-medium">{t('development.database.profile.count')}</th>
                    <th className="w-16 px-2 py-1 text-right font-medium">%</th>
                  </tr>
                </thead>
                <tbody>
                  {profile.top.map((entry, index) => (
                    <tr key={`${index}-${String(entry.value)}`} className="border-t border-[var(--border-subtle)]">
                      <td className="max-w-0 truncate px-2 py-1 font-mono text-[var(--text-primary)]" title={formatValue(entry.value)}>{formatValue(entry.value)}</td>
                      <td className="px-2 py-1 text-right tabular-nums text-[var(--text-secondary)]">{formatNumber(entry.count)}</td>
                      <td className="px-2 py-1 text-right tabular-nums text-[var(--text-tertiary)]">
                        {profile.nonNull === 0 ? '—' : `${((entry.count / profile.nonNull) * 100).toFixed(1)}%`}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
        </div>
      )}
    </Modal>
  )
}
