/**
 * One headline number: a label, the value, an optional ceiling beside it and an optional action.
 *
 * The value is truncated on narrow screens, so the full string stays reachable through the native title.
 */
import type { ReactNode } from 'react'
import { cn } from '../../../../lib/cn'

export function MetricCard({
  label,
  value,
  cap,
  action,
  accent,
}: {
  label: string
  value: string
  cap?: string | null
  action?: ReactNode
  accent?: boolean
}) {
  return (
    <div className="min-w-0 rounded-[var(--r-md)] border border-[var(--border-subtle)] bg-[var(--bg-sunken)] p-3">
      <div className="flex items-center justify-between gap-2">
        <span className="truncate text-[length:var(--text-11-5)] text-[var(--text-tertiary)]" title={label}>
          {label}
        </span>
        {action}
      </div>
      <div className="mt-1 flex min-w-0 items-baseline gap-1">
        <span
          title={value}
          className={cn(
            'truncate text-[length:var(--text-18)] font-semibold tabular-nums tracking-[-0.01em] sm:text-[length:var(--text-22)]',
            accent ? 'text-[var(--accent)]' : 'text-[var(--text-primary)]',
          )}
        >
          {value}
        </span>
        {cap && (
          <span className="shrink-0 text-[length:var(--text-11)] text-[var(--text-quaternary)]">
            / {cap}
          </span>
        )}
      </div>
    </div>
  )
}