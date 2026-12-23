/** Cert hub DNS resolution page. */
import { useEffect, useState } from 'react'
import { RefreshCw, Trash2 } from 'lucide-react'
import { t } from '../../../lib/i18n'
import { cn } from '../../../lib/cn'
import { useUi } from '../../../store/ui'
import { Badge, Button } from '../../../components/primitives'
import { Field, Input, Textarea } from '../../../components/form'
import { SelectMenu } from '../../../components/select-menu'
import { Empty, Skeleton } from '../../../components/feedback'
import { Modal, confirm, prompt } from '../../../components/overlay'
import { dnsConnectionErrorKeys, dnsLabelErrorKey } from './rules'
import { relativeTime } from '../../../lib/time'
import type { CerthubDnsProviderView } from '../../../../shared/development/certhub/types'
import { api, toastDnsFailure, toastError } from './certhub-app-support'
import { Info } from './CerthubShared'
import { FormField, Panel } from './CerthubShared'
export function DnsPage({ compact }: { compact: boolean }) {
  const [items, setItems] = useState<CerthubDnsProviderView[]>([])
  const [loadState, setLoadState] = useState<'loading' | 'ready' | 'error'>('loading')
  const [kind, setKind] = useState<'cloudflare' | 'dcv-delegate'>('cloudflare')
  const [form, setForm] = useState({ label: '', zoneId: '', zoneName: '', email: '', token: '' })
  const [errors, setErrors] = useState<Record<string, string>>({})
  const [busy, setBusy] = useState(false)
  const [testing, setTesting] = useState(false)
  const [detail, setDetail] = useState<CerthubDnsProviderView | null>(null)
  const [edit, setEdit] = useState<{ provider: CerthubDnsProviderView; label: string; zoneId: string; zoneName: string; email: string; token: string; saving: boolean } | null>(null)
  const [testingId, setTestingId] = useState<string | null>(null)
  const load = () => {
    setLoadState('loading')
    return api<{ items: CerthubDnsProviderView[] }>('/dns-providers')
      .then((data) => { setItems(data.items); setLoadState('ready') })
      .catch((reason) => {
        console.warn('[certhub] DNS providers failed to load:', reason instanceof Error ? reason.name : 'unknown')
        setLoadState('error')
      })
  }
  useEffect(() => { void load() }, [])
  const connectionErrors = (): Record<string, string> => {
    const next = dnsConnectionErrorKeys(kind, form.zoneId, form.token) as Record<string, string>
    for (const [field, key] of Object.entries(next)) next[field] = t(key as never)
    return next
  }
  const create = async () => {
    const next: Record<string, string> = { ...connectionErrors() }
    const labelKey = dnsLabelErrorKey(form.label)
    if (labelKey) next.label = t(labelKey as never)
    setErrors(next)
    if (Object.keys(next).length > 0) return
    setBusy(true)
    try {
      await api('/dns-providers', { method: 'POST', body: { kind, label: form.label, zoneId: form.zoneId || '', zoneName: form.zoneName || '', accountEmail: form.email || '', secret: form.token || '' } })
      setForm({ label: '', zoneId: '', zoneName: '', email: '', token: '' })
      load()
    } catch (reason) { toastDnsFailure(reason) } finally { setBusy(false) }
  }
  const testForm = async () => {
    const next = connectionErrors()
    setErrors(next)
    if (Object.keys(next).length > 0) return
    setTesting(true)
    try {
      const result = await api<{ ok: boolean; degraded?: boolean }>('/dns-providers/test', {
        method: 'POST',
        body: { kind, label: form.label || 'test', zoneId: form.zoneId || '', zoneName: form.zoneName || '', accountEmail: form.email || '', secret: form.token || '' },
      })
      useUi.getState().toast({
        title: result.degraded ? t('development.certhub.dns.test_degraded') : t('development.certhub.dns.test_ok'),
        tone: result.degraded ? 'warning' : 'success',
      })
    } catch (reason) { toastDnsFailure(reason) } finally { setTesting(false) }
  }
  const remove = async (provider: CerthubDnsProviderView) => {
    // Deletion is refused server-side while an unfinished order still points at this provider; say so
    // here, before asking for the label, instead of letting a typed confirmation end in a bare 409.
    if (provider.pendingReferences > 0) {
      useUi.getState().toast({
        title: t('development.certhub.dns.delete_referenced').replace('{count}', String(provider.pendingReferences)),
        tone: 'warning',
      })
      return
    }
    const value = await prompt({ title: t('development.certhub.dns.delete'), description: t('development.certhub.dns.confirm'), placeholder: provider.label, confirmLabel: t('common.delete') })
    if (value !== provider.label) return
    try { await api(`/dns-providers/${provider.id}`, { method: 'DELETE', body: { confirm: value } }); load() } catch (reason) { toastDnsFailure(reason) }
  }
  const toggleEnabled = async (provider: CerthubDnsProviderView) => {
    const disable = provider.status !== 'disabled'
    if (disable && !(await confirm({ title: t('development.certhub.dns.disable'), description: t('development.certhub.dns.disable_hint'), tone: 'default' }))) return
    setTestingId(provider.id)
    try {
      await api(`/dns-providers/${provider.id}`, { method: 'PATCH', body: { disabled: disable } })
      useUi.getState().toast({ title: t('development.certhub.dns.state_saved'), tone: 'success' })
      load()
    } catch (reason) { toastDnsFailure(reason) } finally { setTestingId(null) }
  }
  const test = async (id: string) => {
    setTestingId(id)
    try {
      await api(`/dns-providers/${id}/test`, { method: 'POST' })
      useUi.getState().toast({ title: t('development.certhub.dns.test_ok'), tone: 'success' })
      load()
    } catch (reason) {
      toastDnsFailure(reason)
      load()
    } finally {
      setTestingId(null)
    }
  }
  const openEdit = (provider: CerthubDnsProviderView) => setEdit({
    provider,
    label: provider.label,
    zoneId: provider.zoneId,
    zoneName: provider.zoneName,
    email: provider.accountEmail,
    token: '',
    saving: false,
  })
  const saveEdit = async () => {
    if (!edit) return
    // Replacing the secret is a decision, not a field tweak: say explicitly that the stored token
    // is overwritten before the PATCH runs.
    if (edit.token.trim() && !(await confirm({ title: t('development.certhub.dns.edit_token'), description: t('development.certhub.dns.edit_token_overwrite'), tone: 'danger' }))) return
    setEdit({ ...edit, saving: true })
    try {
      await api(`/dns-providers/${edit.provider.id}`, {
        method: 'PATCH',
        body: {
          label: edit.label,
          zoneId: edit.zoneId,
          zoneName: edit.zoneName,
          accountEmail: edit.email,
          ...(edit.token.trim() ? { secret: edit.token } : {}),
        },
      })
      useUi.getState().toast({ title: t('development.certhub.dns.edit_saved'), tone: 'success' })
      setEdit(null)
      load()
    } catch (reason) {
      toastDnsFailure(reason)
      setEdit((current) => (current ? { ...current, saving: false } : current))
    }
  }
  return (
    <div className={cn('grid gap-3', compact ? 'grid-cols-1' : 'grid-cols-[minmax(0,1fr)_minmax(0,1fr)]')}>
      <Panel title={t('development.certhub.dns.title')}>
        {loadState === 'loading' && items.length === 0 ? <Skeleton className="h-32" /> : loadState === 'error' && items.length === 0 ? (
          <Empty art="search" title={t('development.certhub.error.generic')} action={<Button onClick={() => { void load() }}>{t('common.retry')}</Button>} compact />
        ) : items.length === 0 ? (
          <Empty art="starred" title={t('development.certhub.dns.empty')} description={t('development.certhub.dns.empty_hint')} compact />
        ) : (
          <div className="space-y-2">
            {items.map((provider) => (
              <div key={provider.id} className="rounded-[var(--r-md)] bg-[var(--bg-sunken)] p-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="font-medium">{provider.label}</span>
                  <div className="flex items-center gap-1.5">
                    <Badge tone={provider.status === 'active' ? 'success' : provider.status === 'error' ? 'danger' : 'neutral'}>{t(`development.certhub.dns.status_${provider.status}` as never)}</Badge>
                    <Badge tone={provider.configured ? 'success' : 'warning'}>{t(provider.configured ? 'development.certhub.dns.configured_yes' : 'development.certhub.dns.configured_no')}</Badge>
                    <Badge tone="neutral">{t(`development.certhub.dns.kind_${provider.kind}` as never)}</Badge>
                  </div>
                </div>
                <div className="mt-1 text-[length:var(--text-11)] text-[var(--text-quaternary)]">{provider.zoneName || provider.zoneId || '-'}</div>
                {provider.pendingReferences > 0 ? (
                  <p className="mt-1 text-[length:var(--text-11)] text-[var(--warning)]">
                    {t('development.certhub.dns.pending_references').replace('{count}', String(provider.pendingReferences))}
                  </p>
                ) : null}
                {provider.lastErrorCode ? (
                  <p className="mt-1 break-all text-[length:var(--text-11)] text-[var(--danger)]" title={provider.lastErrorMessage ?? ''}>
                    {provider.lastErrorCode}{provider.lastErrorMessage ? `: ${provider.lastErrorMessage}` : ''}
                  </p>
                ) : null}
                <div className="mt-2 flex flex-wrap gap-2">
                  <Button size="sm" onClick={() => setDetail(provider)}>{t('development.certhub.dns.view')}</Button>
                  <Button size="sm" onClick={() => openEdit(provider)}>{t('development.certhub.dns.edit')}</Button>
                  <Button size="sm" variant="ghost" onClick={() => toggleEnabled(provider)}>{provider.status === 'disabled' ? t('development.certhub.dns.enable') : t('development.certhub.dns.disable')}</Button>
                  <Button size="sm" loading={testingId === provider.id} onClick={() => test(provider.id)}>{t('development.certhub.dns.test')}</Button>
                  <Button size="sm" variant="danger" onClick={() => remove(provider)} icon={<Trash2 size={14} />}>{t('development.certhub.dns.delete')}</Button>
                </div>
              </div>
            ))}
          </div>
        )}
      </Panel>
      <Panel title={t('development.certhub.dns.add')}>
        <div className="space-y-2">
          <Field label={t('development.certhub.dns.kind')}><SelectMenu label={t('development.certhub.dns.kind')} value={kind} options={[{ value: 'cloudflare', label: t('development.certhub.dns.cloudflare') }, { value: 'dcv-delegate', label: t('development.certhub.dns.dcv') }]} onChange={(value) => { setKind(value); setErrors({}) }} /></Field>
          <FormField error={errors.label} label={t('development.certhub.dns.label')}><Input value={form.label} onChange={(event) => setForm({ ...form, label: event.target.value })} /></FormField>
          {kind === 'cloudflare' ? <>
            <FormField error={errors.zoneId} label={t('development.certhub.dns.zone_id')} hint={t('development.certhub.dns.zone_id_hint')}><Input value={form.zoneId} onChange={(event) => setForm({ ...form, zoneId: event.target.value })} /></FormField>
            <FormField label={t('development.certhub.dns.zone_name')}><Input value={form.zoneName} onChange={(event) => setForm({ ...form, zoneName: event.target.value })} /></FormField>
            <FormField label={t('development.certhub.dns.email')}><Input value={form.email} onChange={(event) => setForm({ ...form, email: event.target.value })} /></FormField>
            <FormField error={errors.token} label={t('development.certhub.dns.token')} hint={t('development.certhub.dns.token_hint')}><Textarea value={form.token} onChange={(event) => setForm({ ...form, token: event.target.value })} rows={3} /></FormField>
            {!form.token.trim() ? <p className="text-[length:var(--text-11-5)] text-[var(--warning)]">{t('development.certhub.dns.manual_only')}</p> : null}
          </> : <p className="text-[length:var(--text-11-5)] text-[var(--text-tertiary)]">{t('development.certhub.dns.dcv_hint')}</p>}
          <div className="flex flex-wrap gap-2">
            <Button onClick={testForm} loading={testing} disabled={busy} icon={<RefreshCw size={14} />}>{t('development.certhub.dns.test_connection')}</Button>
            <Button variant="primary" onClick={create} loading={busy} disabled={testing}>{t('development.certhub.dns.add')}</Button>
          </div>
        </div>
      </Panel>
      <Modal open={Boolean(detail)} onClose={() => setDetail(null)} title={t('development.certhub.dns.view')} width={440}>
        {detail ? (
          <div className="space-y-1.5 text-[length:var(--text-12)]">
            <Info label={t('development.certhub.dns.label')} value={detail.label} />
            <Info label={t('development.certhub.dns.kind')} value={t(`development.certhub.dns.kind_${detail.kind}` as never)} />
            <Info label={t('development.certhub.dns.zone_name')} value={detail.zoneName || '-'} />
            <Info label={t('development.certhub.dns.zone_id')} value={detail.zoneId || '-'} />
            <Info label={t('development.certhub.dns.email')} value={detail.accountEmail || '-'} />
            <Info label={t('development.certhub.dns.status')} value={t(`development.certhub.dns.status_${detail.status}` as never)} />
            <Info label={t('development.certhub.dns.last_checked')} value={detail.lastCheckedAt ? relativeTime(detail.lastCheckedAt) : '-'} />
            <Info label={t('development.certhub.dns.references')} value={String(detail.pendingReferences)} />
            {detail.lastErrorMessage ? <Info label={t('development.certhub.dns.last_error')} value={`${detail.lastErrorCode ?? ''}: ${detail.lastErrorMessage}`} /> : null}
          </div>
        ) : null}
      </Modal>
      <Modal open={Boolean(edit)} onClose={() => { if (!edit?.saving) setEdit(null) }} title={t('development.certhub.dns.edit')} width={460}>
        {edit ? (
          <div className="space-y-2">
            <FormField label={t('development.certhub.dns.label')}><Input value={edit.label} onChange={(event) => setEdit({ ...edit, label: event.target.value })} /></FormField>
            <FormField label={t('development.certhub.dns.zone_name')}><Input value={edit.zoneName} onChange={(event) => setEdit({ ...edit, zoneName: event.target.value })} /></FormField>
            <FormField label={t('development.certhub.dns.zone_id')}><Input value={edit.zoneId} onChange={(event) => setEdit({ ...edit, zoneId: event.target.value })} /></FormField>
            <FormField label={t('development.certhub.dns.email')}><Input value={edit.email} onChange={(event) => setEdit({ ...edit, email: event.target.value })} /></FormField>
            <FormField hint={t('development.certhub.dns.edit_token_hint')} label={t('development.certhub.dns.token')}>
              <Textarea value={edit.token} onChange={(event) => setEdit({ ...edit, token: event.target.value })} rows={3} placeholder={t('development.certhub.dns.edit_token_placeholder')} />
            </FormField>
            <div className="flex justify-end gap-2">
              <Button size="sm" variant="ghost" disabled={edit.saving} onClick={() => setEdit(null)}>{t('development.certhub.detail.cancel')}</Button>
              <Button size="sm" variant="primary" loading={edit.saving} disabled={edit.saving} onClick={saveEdit}>{t('development.certhub.common.confirm')}</Button>
            </div>
          </div>
        ) : null}
      </Modal>
    </div>
  )
}
