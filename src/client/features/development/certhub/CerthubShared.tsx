/** Cert hub shared panels, status badges, date formatting, and form controls. */
import { t } from '../../../lib/i18n'
import { cn } from '../../../lib/cn'
import { relativeTime } from '../../../lib/time'
import { Badge } from '../../../components/primitives'
import { Field, Switch } from '../../../components/form'
import type { CerthubEventView } from '../../../../shared/development/certhub/types'
import { eventLabel, eventStyle, eventToneText } from './events'
import { STATUS_TONES, statusKey } from './certhub-app-support'
export function Panel({ title, subtitle, actions, children }: { title: string; subtitle?: string; actions?: React.ReactNode; children: React.ReactNode }) {
  return (
    <section className="rounded-[var(--r-xl)] border border-[var(--border-subtle)] bg-[var(--bg-raised)] p-3 md:p-4">
      <div className="mb-3 flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <h2 className="text-[length:var(--text-14)] font-semibold text-[var(--text-primary)]">{title}</h2>
          {subtitle ? <p className="mt-0.5 text-[length:var(--text-11-5)] text-[var(--text-quaternary)]">{subtitle}</p> : null}
        </div>
        {actions}
      </div>
      {children}
    </section>
  )
}

export function StatusBadge({ status }: { status: string }) {
  return <Badge tone={STATUS_TONES[status] ?? 'neutral'}>{t(statusKey(status) as never)}</Badge>
}

export function formatDate(value: number | null): string {
  return value ? new Date(value).toLocaleString() : t('development.certhub.common.not_available')
}

export function FormField({ label, hint, error, children }: { label: string; hint?: string; error?: string; children: React.ReactNode }) {
  return (
    <div className="space-y-1">
      <Field label={label} hint={hint}>{children}</Field>
      {error ? <p role="alert" className="text-[length:var(--text-11)] text-[var(--danger)]">{error}</p> : null}
    </div>
  )
}

export function Toggle({ label, checked, onChange }: { label: string; checked: boolean; onChange: (value: boolean) => void }) {
  return <div className="flex items-center justify-between gap-2 text-[length:var(--text-12)]"><span>{label}</span><Switch checked={checked} onChange={onChange} label={label} /></div>
}

export function Info({ label, value }: { label: string; value: string }) {
  return <div className="rounded-[var(--r-md)] bg-[var(--bg-sunken)] p-2"><div className="text-[var(--text-quaternary)]">{label}</div><div className="mt-1 break-all text-[var(--text-primary)]">{value}</div></div>
}

export function failureHint(code: string | null): string {
  const key = `development.certhub.failure.${code ?? 'unknown'}`
  const text = t(key as never)
  return text === key ? t('development.certhub.failure.unknown' as never) : text
}

export function eventSubject(event: CerthubEventView, fallback?: string): string {
  const detail = event.detail ?? {}
  const candidate = [detail['name'], detail['domain'], detail['fqdn'], fallback]
    .find((value) => typeof value === 'string' && value.trim())
  if (typeof candidate !== 'string') return ''
  const value = candidate.trim()
  // An event row can outlive the order it describes; a raw identifier is worse than nothing.
  return value === event.orderId || value === event.id ? '' : value
}

export function EventList({ events, subject }: { events: CerthubEventView[]; subject?: string }) {
  return (
    <ol className="space-y-1.5">
      {events.map((event) => {
        const style = eventStyle(event.kind)
        const Icon = style.icon
        const name = eventSubject(event, subject)
        return (
          <li key={event.id} className="rounded-[var(--r-md)] bg-[var(--bg-sunken)] p-2 text-[length:var(--text-11-5)]">
            <div className="flex items-center gap-2">
              <Icon size={13} aria-hidden="true" className={cn('shrink-0', eventToneText(style.tone))} />
              <span className="min-w-0 flex-1 truncate font-medium text-[var(--text-secondary)]">{eventLabel(event.kind)}</span>
              <time dateTime={new Date(event.createdAt).toISOString()} title={formatDate(event.createdAt)} className="shrink-0 text-[var(--text-quaternary)]">{relativeTime(event.createdAt)}</time>
            </div>
            {name ? <div className="mt-0.5 truncate pl-[21px] text-[var(--text-tertiary)]">{name}</div> : null}
          </li>
        )
      })}
    </ol>
  )
}
