/**
 * Small helpers shared by the Cloudflare-hosted AI Gateway sections: date and number formatting,
 * permission-error wording, the definition-list field and the page stepper.
 */
import type { ReactNode } from 'react'
import { Button } from '../../../../../components/primitives'
import { cfErrorText } from '../../../api/client'
import type { PlatformPage } from '../../../api/ai-gateway-platform'

export function isoDay(value: string, endOfDay = false): string {
  if (!value) return ''
  return `${value}T${endOfDay ? '23:59:59' : '00:00:00'}Z`
}

export function when(value: string | number | null | undefined): string {
  if (value === null || value === undefined || value === '') return '—'
  const date = typeof value === 'number' ? new Date(value) : new Date(value)
  return Number.isNaN(date.getTime()) ? String(value) : date.toLocaleString()
}

export function number(value: number): string {
  return value.toLocaleString()
}

export function permissionText(error: unknown, fallback: string): string {
  const details = (error as { details?: { upstream_status?: number } } | null)?.details
  if (details?.upstream_status === 403) return fallback
  return cfErrorText(error)
}

export function errorCode(error: unknown): number | undefined {
  return (error as { details?: { cf_code?: number } } | null)?.details?.cf_code
}


export function GatewayField({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="min-w-0">
      <dt className="text-[length:var(--text-11)] tracking-wide text-[var(--text-quaternary)] uppercase">{label}</dt>
      <dd className="mt-0.5 text-[length:var(--text-12-5)] break-words text-[var(--text-primary)]">{children}</dd>
    </div>
  )
}

export function Pager({
  page,
  onPage,
  label,
}: {
  page: PlatformPage<unknown>
  onPage: (page: number) => void
  label: string
}) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-2 px-2.5 py-2 text-[length:var(--text-11-5)] text-[var(--text-tertiary)]">
      <span>{label}</span>
      <div className="flex items-center gap-1">
        <Button size="sm" variant="secondary" disabled={page.page <= 1} onClick={() => onPage(page.page - 1)}>
          ‹
        </Button>
        <span>
          {page.page} / {page.totalPages}
        </span>
        <Button size="sm" variant="secondary" disabled={page.page >= page.totalPages} onClick={() => onPage(page.page + 1)}>
          ›
        </Button>
      </div>
    </div>
  )
}
