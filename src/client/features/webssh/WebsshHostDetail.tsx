
import { ArrowLeft, Pencil, ShieldCheck, SquareTerminal, Trash2 } from 'lucide-react'

import type { WebsshHost, WebsshHostPreflight, WebsshProvider } from '@shared/webssh/types'
import { Button, IconButton } from '../../components/primitives'

import { t } from '../../lib/i18n'

import { HostIcon, providerText } from './HostIcon'

import '@xterm/xterm/css/xterm.css'
import './webssh.css'
import { issueLabel } from './webssh-app-helpers'

export function HostDetail({ host, groupName, providers, credentialLabel, keyLabel, preflight, onBack, onConnect, onEdit, onDelete, onCheck, onFingerprints }: {
  host: WebsshHost
  groupName: string | null
  providers: WebsshProvider[]
  credentialLabel: string | null
  keyLabel: string | null
  preflight: WebsshHostPreflight | null
  onBack?: () => void
  onConnect: () => void
  onEdit: () => void
  onDelete: () => void
  onCheck: () => void
  onFingerprints: () => void
}) {
  return (
    <section aria-label={host.name} className="min-h-0 flex-1 overflow-y-auto p-4 md:p-6">
      <div className="mx-auto max-w-[720px] space-y-5">
        <div className="flex items-start gap-2">
          {onBack && (
            <IconButton label={t('webssh.actions.back')} size="sm" onClick={onBack} className="mt-0.5 shrink-0">
              <ArrowLeft size={15} aria-hidden="true" />
            </IconButton>
          )}
          <div className="min-w-0 flex-1">
            <div className="flex min-w-0 items-center gap-2">
              <HostIcon host={host} providers={providers} size={22} />
              <h2 className="truncate text-[length:var(--text-18)] font-semibold text-[var(--text-primary)]">{host.name}</h2>
              {host.pinned && <span className="text-[length:var(--text-10-5)] text-[var(--text-quaternary)]">{t('webssh.host.pinned')}</span>}
            </div>
            <p className="mt-0.5 truncate font-mono text-[length:var(--text-12-5)] text-[var(--text-tertiary)]">
              {host.username}@{host.host}:{host.port}
            </p>
          </div>
          <div className="flex shrink-0 items-center gap-1">
            <Button size="sm" onClick={onEdit} icon={<Pencil size={13} aria-hidden="true" />}>{t('webssh.actions.edit')}</Button>
            <IconButton label={t('webssh.actions.delete')} size="sm" onClick={onDelete}>
              <Trash2 size={14} aria-hidden="true" />
            </IconButton>
          </div>
        </div>

        <dl className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <DetailRow label={t('webssh.host.provider')} value={providerText(host.provider, providers)} />
          <DetailRow label={t('webssh.host.group')} value={groupName ?? t('webssh.group.none')} />
          <DetailRow
            label={t('webssh.host.auth_method')}
            value={host.authMethod === 'password' ? t('webssh.host.auth_password') : t('webssh.host.auth_key')}
          />
          <DetailRow
            label={host.authMethod === 'password' ? t('webssh.host.credential') : t('webssh.host.key')}
            value={(host.authMethod === 'password' ? credentialLabel : keyLabel) ?? t('webssh.host.missing_reference')}
          />
          <DetailRow
            label={t('webssh.host.last_connected')}
            value={host.lastConnectedAt ? new Date(host.lastConnectedAt).toLocaleString() : t('webssh.host.never_connected')}
          />
          <DetailRow label={t('webssh.host.term_type')} value={host.termType} />
          <DetailRow label={t('webssh.host.encoding')} value={host.encoding} />
          {host.initialCommand && <DetailRow label={t('webssh.host.initial_command')} value={host.initialCommand} mono />}
        </dl>

        {host.tags.length > 0 && (
          <div className="flex flex-wrap gap-1">
            {host.tags.map((tag) => (
              <span key={tag} className="rounded-[var(--r-xs)] bg-[var(--bg-inset)] px-2 py-0.5 text-[length:var(--text-11)] text-[var(--text-tertiary)]">
                {tag}
              </span>
            ))}
          </div>
        )}

        {host.notes && (
          <div>
            <h3 className="mb-1 text-[length:var(--text-12)] font-medium text-[var(--text-secondary)]">{t('webssh.host.notes')}</h3>
            <p className="whitespace-pre-wrap text-[length:var(--text-12-5)] leading-relaxed text-[var(--text-tertiary)]">{host.notes}</p>
          </div>
        )}

        <div className="flex flex-wrap items-center gap-2 border-t border-[var(--border-subtle)] pt-4">
          <Button variant="primary" onClick={onConnect} icon={<SquareTerminal size={13} aria-hidden="true" />}>
            {t('webssh.actions.open_terminal')}
          </Button>
          <Button onClick={onCheck}>{t('webssh.actions.check_connection')}</Button>
          <Button onClick={onFingerprints} icon={<ShieldCheck size={13} aria-hidden="true" />}>{t('webssh.actions.fingerprints')}</Button>
        </div>

        {preflight && (
          <div className="rounded-[var(--r-md)] border border-[var(--border-subtle)] bg-[var(--bg-sunken)] p-3">
            <p className="text-[length:var(--text-12-5)] font-medium text-[var(--text-secondary)]">
              {preflight.ready ? t('webssh.host.ready') : t('webssh.host.not_ready')}
            </p>
            {preflight.issues.length > 0 && (
              <ul className="mt-1 list-inside list-disc text-[length:var(--text-11-5)] text-[var(--danger)]">
                {preflight.issues.map((issue) => <li key={issue}>{issueLabel(issue)}</li>)}
              </ul>
            )}
          </div>
        )}
      </div>
    </section>
  )
}

export function DetailRow({ label, value, mono }: { label: string; value: string; mono?: boolean }) {
  return (
    <div className="min-w-0">
      <dt className="text-[length:var(--text-11)] font-medium uppercase tracking-wide text-[var(--text-quaternary)]">{label}</dt>
      <dd className={`mt-0.5 break-words text-[length:var(--text-12-5)] text-[var(--text-primary)] ${mono ? 'font-mono' : ''}`}>{value}</dd>
    </div>
  )
}

