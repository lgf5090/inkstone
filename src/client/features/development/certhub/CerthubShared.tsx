/** Cert hub shared panels, status badges, date formatting, and form controls. */
import { t } from '../../../lib/i18n'
import { Badge } from '../../../components/primitives'
import { Field, Switch } from '../../../components/form'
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
