import { useEffect, useRef, useState } from 'react'
import { CircleAlert, Download, FileKey2, RefreshCw } from 'lucide-react'
import { navigateToPath } from '../../../lib/app-history'
import { t } from '../../../lib/i18n'
import { cn } from '../../../lib/cn'
import { useUi } from '../../../store/ui'
import { Button, SectionLabel } from '../../../components/primitives'
import { Field, Input } from '../../../components/form'
import { SelectMenu } from '../../../components/select-menu'
import { Empty, LoadingBlock } from '../../../components/feedback'
import { Modal, confirm, prompt } from '../../../components/overlay'
import { CopyButton } from '../../../components/copy-button'
import { TagPill } from '../../../components/TagChip'
import { relativeTime } from '../../../lib/time'
import type { CerthubAction, CerthubDnsProviderView, CerthubEventView, CerthubOrderView } from '../../../../shared/development/certhub/types'
import { BASE, ORDER_ACTIVE_STATUSES, PROVIDER_BINDABLE_STATUSES, api, caLabel, keyAlgorithmLabel, notifyActionResult, providerName, toastActionError, toastError, toastResponseError, type CerthubActionResult } from './certhub-app-support'
import { EventList, Info, Panel, StatusBadge, failureHint, formatDate } from './CerthubShared'

const CERT_ACTIVE_STATUSES = ['queued', 'creating_order', 'awaiting_dns', 'awaiting_http', 'validating', 'ready', 'finalizing']
const DOMAIN_VERIFIABLE_STATUSES = ['queued', 'creating_order', 'awaiting_dns', 'awaiting_http', 'validating']
const DELETABLE_STATUSES = ['failed', 'canceled', 'revoked', 'expired']
const CHALLENGE_KEYS: Record<string, string> = {
  'dns-01': 'development.certhub.challenge.dns_01',
  'http-01': 'development.certhub.challenge.http_01',
}

export function challengeLabel(mode: string): string {
  const key = CHALLENGE_KEYS[mode]
  return key ? t(key as never) : mode
}

export function DetailPage({ id, compact }: { id: string; compact: boolean }) {
  const [order, setOrder] = useState<CerthubOrderView | null>(null)
  const [events, setEvents] = useState<CerthubEventView[]>([])
  const [providers, setProviders] = useState<CerthubDnsProviderView[]>([])
  const [providerDraft, setProviderDraft] = useState<Record<string, string>>({})
  const [failed, setFailed] = useState(false)
  const [busy, setBusy] = useState(false)
  const [pfxPassword, setPfxPassword] = useState('')
  const [metaOpen, setMetaOpen] = useState(false)
  const [metaTags, setMetaTags] = useState('')
  const [metaNote, setMetaNote] = useState('')
  const [metaSaving, setMetaSaving] = useState(false)
  const requestSeq = useRef(0)
  const load = () => {
    const seq = ++requestSeq.current
    setFailed(false)
    api<{ order: CerthubOrderView; events: CerthubEventView[] }>(`/orders/${id}`)
      .then((data) => {
        if (seq !== requestSeq.current) return
        setOrder(data.order)
        setEvents(data.events)
      })
      .catch((reason) => {
        if (seq !== requestSeq.current) return
        console.warn('[certhub] order detail failed to load:', reason instanceof Error ? reason.name : 'unknown')
        setFailed(true)
      })
  }
  useEffect(() => {
    setOrder(null)
    setEvents([])
    load()
    return () => { requestSeq.current += 1 }
  }, [id])
  useEffect(() => {
    let cancelled = false
    api<{ items: CerthubDnsProviderView[] }>('/dns-providers')
      .then((data) => { if (!cancelled) setProviders(data.items) })
      .catch((reason) => {
        console.warn('[certhub] DNS providers failed to load:', reason instanceof Error ? reason.name : 'unknown')
      })
    return () => { cancelled = true }
  }, [])
  useEffect(() => {
    if (!order || !CERT_ACTIVE_STATUSES.includes(order.status)) return
    const timer = window.setInterval(() => {
      if (document.visibilityState === 'visible') load()
    }, 5000)
    return () => window.clearInterval(timer)
  }, [order?.status, id])
  const runAction = async (action: CerthubAction, extra: Record<string, unknown> = {}) => {
    if (!order || busy) return
    setBusy(true)
    try {
      const result = await api<CerthubActionResult>(`/orders/${id}/actions`, { method: 'POST', body: { action, ...extra } })
      notifyActionResult(result)
      if ('deleted' in result) {
        navigateToPath('/development/certhub/certificates')
        return
      }
      load()
    } catch (reason) {
      toastActionError(reason)
    } finally {
      setBusy(false)
    }
  }
  const redeploy = async () => {
    if (!order || busy) return
    setBusy(true)
    try {
      await api(`/orders/${id}/deploy`, { method: 'POST' })
      useUi.getState().toast({ title: t('development.certhub.detail.deploy_sent'), tone: 'success' })
      load()
    } catch (reason) {
      console.warn('[certhub] deployment failed:', reason instanceof Error ? reason.name : 'unknown')
      toastError(new Error(t('development.certhub.detail.deploy_failed')))
    } finally {
      setBusy(false)
    }
  }
  const bindProvider = async (domainId: string, providerId: string) => {
    if (busy) return
    setBusy(true)
    try {
      await api(`/orders/${id}/domains/${domainId}/provider`, { method: 'POST', body: { dnsProviderId: providerId } })
      setProviderDraft((current) => {
        const next = { ...current }
        delete next[domainId]
        return next
      })
      useUi.getState().toast({ title: t('development.certhub.detail.provider_bound'), tone: 'success' })
      load()
    } catch (reason) {
      toastActionError(reason)
    } finally {
      setBusy(false)
    }
  }
  const openMeta = () => {
    if (!order) return
    setMetaTags(order.tags.join(', '))
    setMetaNote(order.note)
    setMetaOpen(true)
  }
  const saveMeta = async () => {
    if (!order || metaSaving) return
    const tags = Array.from(new Map(metaTags.split(/[,\uFF0C]/).map((tag) => tag.trim()).filter(Boolean).map((tag) => [tag.toLowerCase(), tag] as const)).values())
    setMetaSaving(true)
    try {
      const result = await api<{ order: CerthubOrderView }>(`/orders/${id}`, { method: 'PATCH', body: { tags, note: metaNote.trim() } })
      setOrder(result.order)
      setMetaOpen(false)
      useUi.getState().toast({ title: t('development.certhub.detail.meta_saved'), tone: 'success' })
      load()
    } catch (reason) {
      toastError(reason)
    } finally {
      setMetaSaving(false)
    }
  }
  const askPassword = (): Promise<string | null> => prompt({
    title: t('development.certhub.detail.reauth'),
    description: t('development.certhub.detail.reauth_hint'),
    placeholder: t('development.certhub.detail.reauth'),
    confirmLabel: t('development.certhub.common.confirm'),
    inputType: 'password',
  })
  const saveBlob = (blob: Blob, filename: string) => {
    const url = URL.createObjectURL(blob)
    const anchor = document.createElement('a')
    anchor.href = url
    anchor.download = filename
    anchor.click()
    window.setTimeout(() => URL.revokeObjectURL(url), 0)
  }
  const download = async (kind: string, exportKind?: 'zip' | 'pfx') => {
    if (!order) return
    const needsPassword = kind === 'key' || Boolean(exportKind)
    let password = ''
    if (needsPassword) {
      const value = await askPassword()
      if (value === null) return
      password = value
    }
    const path = exportKind ? `/orders/${id}/export?kind=${exportKind}` : `/orders/${id}/download?kind=${kind}`
    try {
      const response = await fetch(`${BASE}${path}`, {
        headers: { 'X-Client': '1', ...(password ? { 'X-Certhub-Reauth': password } : {}) },
      })
      if (!response.ok) {
        await toastResponseError(response)
        return
      }
      if (exportKind === 'pfx') {
        const payload = await response.json() as {
          ok: boolean
          data?: { filename: string; contentType: string; password: string; base64: string }
          error?: { code?: string; message?: string }
        }
        if (!payload.ok || !payload.data) {
          toastError(new Error('PFX export failed'))
          return
        }
        const binary = atob(payload.data.base64)
        const bytes = new Uint8Array(binary.length)
        for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index)
        saveBlob(new Blob([bytes], { type: payload.data.contentType }), payload.data.filename)
        setPfxPassword(payload.data.password)
        return
      }
      const blob = await response.blob()
      const disposition = response.headers.get('Content-Disposition') ?? ''
      const name = disposition.match(/filename="?([^";]+)"?/)?.[1] ?? `${order.id}.${exportKind ?? 'pem'}`
      saveBlob(blob, name)
    } catch (reason) {
      console.warn('[certhub] certificate download failed:', reason instanceof Error ? reason.name : 'unknown')
      toastError(reason)
    }
  }
  const typedConfirm = async (title: string, label: string): Promise<boolean> => {
    const value = await prompt({ title, description: label, placeholder: order?.id, confirmLabel: t('development.certhub.common.confirm') })
    return value === order?.id
  }
  if (!order && !failed) return <LoadingBlock />
  if (failed) return <Empty art="search" title={t('development.certhub.error.generic')} action={<Button onClick={load}>{t('common.retry')}</Button>} compact />
  if (!order) return null
  const active = ORDER_ACTIVE_STATUSES.includes(order.status)
  const verifiable = DOMAIN_VERIFIABLE_STATUSES.includes(order.status)
  const issued = order.status === 'issued' || order.status === 'expired'
  const deletable = DELETABLE_STATUSES.includes(order.status)
  return (
    <div className={cn('grid gap-3', compact ? 'grid-cols-1' : 'grid-cols-[1.5fr_1fr]')}>
      <Panel title={t('development.certhub.detail.title')} subtitle={order.primaryDomain} actions={<StatusBadge status={order.status} />}>
        <div className="mb-3 flex flex-wrap gap-2">
          <Button size="sm" onClick={() => runAction('advance')} loading={busy} disabled={!active || busy} icon={<RefreshCw size={14} />}>{t('development.certhub.detail.verify')}</Button>
          <Button size="sm" variant="ghost" onClick={load} icon={<RefreshCw size={14} />}>{t('development.certhub.detail.refresh')}</Button>
          {active ? <Button size="sm" variant="ghost" disabled={busy} onClick={async () => { if (await confirm({ title: t('development.certhub.detail.regenerate'), description: t('development.certhub.cert.confirm_regenerate'), tone: 'danger' })) runAction('regenerate') }}>{t('development.certhub.detail.regenerate')}</Button> : null}
          {active ? <Button size="sm" variant="ghost" disabled={busy} onClick={async () => { if (await typedConfirm(t('development.certhub.detail.confirm_cancel'), order.id)) runAction('cancel') }}>{t('development.certhub.detail.cancel')}</Button> : null}
          <CopyButton text={order.id} label={t('development.certhub.detail.copy_id')} />
          {issued ? <Button size="sm" disabled={busy} onClick={() => runAction('renew')}>{t('development.certhub.detail.renew')}</Button> : null}
          {issued ? <Button size="sm" variant="ghost" disabled={busy} onClick={() => { void redeploy() }}>{t('development.certhub.detail.deploy')}</Button> : null}
          {issued ? <Button size="sm" variant="danger" disabled={busy} onClick={async () => { if (await typedConfirm(t('development.certhub.detail.confirm_revoke'), order.id)) runAction('revoke', { confirm: order.id }) }}>{t('development.certhub.detail.revoke')}</Button> : null}
          {order.hasPrivateKey ? <Button size="sm" variant="ghost" disabled={busy} onClick={async () => { if (await typedConfirm(t('development.certhub.detail.confirm_purge'), order.id)) runAction('purge_key', { confirm: order.id }) }}>{t('development.certhub.detail.purge')}</Button> : null}
          {deletable ? <Button size="sm" variant="ghost" disabled={busy} onClick={async () => { if (await typedConfirm(t('development.certhub.detail.confirm_delete'), order.id)) runAction('delete', { confirm: order.id }) }}>{t('development.certhub.detail.delete')}</Button> : null}
        </div>
        {order.status === 'failed' ? (
          <div className="mb-3 rounded-[var(--r-md)] border border-[var(--danger)] bg-[color-mix(in_oklab,var(--danger)_10%,transparent)] p-3">
            <div className="flex items-center gap-1.5 text-[var(--danger)]">
              <CircleAlert size={14} aria-hidden="true" />
              <span className="text-[length:var(--text-12-5)] font-medium">{t('development.certhub.failure.title')}</span>
            </div>
            {order.failureMessage ? <p className="mt-1 break-words text-[length:var(--text-12)] text-[var(--text-secondary)]">{order.failureMessage}</p> : null}
            <p className="mt-1 text-[length:var(--text-12)] leading-relaxed text-[var(--text-tertiary)]">{failureHint(order.failureCode)}</p>
            <div className="mt-2"><Button size="sm" onClick={() => navigateToPath('/development/certhub/new')}>{t('development.certhub.failure.retry')}</Button></div>
          </div>
        ) : null}
        <div className="grid grid-cols-1 gap-2 text-[length:var(--text-12)] sm:grid-cols-2">
          <Info label={t('development.certhub.apply.ca')} value={caLabel(order.ca)} />
          <Info label={t('development.certhub.apply.algorithm')} value={keyAlgorithmLabel(order.keyAlgorithm)} />
          <Info label={t('development.certhub.accounts.environment')} value={t(order.environment === 'staging' ? 'development.certhub.apply.environment_staging' : 'development.certhub.apply.environment_production')} />
          <Info label={t('development.certhub.cert.issued')} value={formatDate(order.issuedAt)} />
          <Info label={t('development.certhub.cert.expires')} value={formatDate(order.certNotAfter)} />
          <Info label={t('development.certhub.accounts.fingerprint')} value={order.keyFingerprint || '-'} />
          <Info label={t('development.certhub.detail.progress')} value={t('development.certhub.detail.domain_count').replace('{count}', String(order.domains.length))} />
          <Info label={t('development.certhub.detail.last_checked')} value={relativeTime(order.updatedAt)} />
          <Info label={t('development.certhub.detail.source')} value={t(`development.certhub.source.${order.source}` as never)} />
        </div>
        <div className="mt-4 rounded-[var(--r-lg)] border border-[var(--border-subtle)] p-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <SectionLabel>{t('development.certhub.detail.meta')}</SectionLabel>
            <Button size="sm" variant="ghost" onClick={openMeta}>{t('development.certhub.detail.meta_edit')}</Button>
          </div>
          {order.tags.length > 0 ? (
            <div className="mt-2 flex flex-wrap gap-1.5">
              {order.tags.map((tag) => <TagPill key={tag} label={tag} />)}
            </div>
          ) : null}
          {order.note ? <p className="mt-2 whitespace-pre-wrap break-words text-[length:var(--text-12)] text-[var(--text-secondary)]">{order.note}</p> : null}
          {order.tags.length === 0 && !order.note ? <p className="mt-2 text-[length:var(--text-11-5)] text-[var(--text-tertiary)]">{t('development.certhub.detail.meta_empty')}</p> : null}
        </div>
        <div className="mt-4">
          <SectionLabel>{t('development.certhub.detail.download')}</SectionLabel>
          <div className="mt-2 flex flex-wrap gap-2">
            {order.hasCertificate ? <Button size="sm" icon={<Download size={14} />} onClick={() => download('fullchain')}>{t('development.certhub.detail.cert')}</Button> : null}
            {order.hasPrivateKey ? <Button size="sm" icon={<FileKey2 size={14} />} onClick={() => download('key')}>{t('development.certhub.detail.key')}</Button> : null}
            {order.hasCertificate && order.hasPrivateKey ? <Button size="sm" onClick={() => download('', 'zip')}>{t('development.certhub.detail.zip')}</Button> : null}
            {order.hasCertificate && order.hasPrivateKey ? <Button size="sm" onClick={() => download('', 'pfx')}>{t('development.certhub.detail.pfx')}</Button> : null}
          </div>
          <p aria-live="polite" className="mt-1 text-[length:var(--text-11)] text-[var(--text-quaternary)]">{t('development.certhub.detail.download_hint')}</p>
        </div>
        <div className="mt-4 space-y-2">
          {order.domains.map((domain) => (
            <div key={domain.id} className="rounded-[var(--r-lg)] border border-[var(--border-subtle)] bg-[var(--bg-sunken)] p-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="font-medium text-[length:var(--text-12-5)]">{domain.fqdn}</span>
                <div className="flex items-center gap-2"><TagPill label={challengeLabel(domain.challengeMode)} /><StatusBadge status={domain.status} /></div>
              </div>
              <div className="mt-2 grid gap-1 text-[length:var(--text-11-5)] text-[var(--text-tertiary)]">
                <div className="break-all">{t('development.certhub.detail.record')}: {domain.recordName || '-'} · {domain.recordType}</div>
                <div className="flex min-w-0 items-center gap-1"><span className="truncate">{t('development.certhub.detail.record_value')}: {domain.recordValue || '-'}</span><CopyButton text={domain.recordValue} label={t('development.certhub.detail.copy')} /></div>
              </div>
              <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
                <span className="text-[length:var(--text-11-5)] text-[var(--text-quaternary)]">
                  {t('development.certhub.detail.provider')}: {providerName(providers, domain.dnsProviderId)}
                </span>
                {domain.challengeMode === 'dns-01' && PROVIDER_BINDABLE_STATUSES.includes(order.status) ? (
                  <div className="flex flex-wrap items-center gap-2">
                    <SelectMenu
                      label={t('development.certhub.detail.bind_provider')}
                      value={providerDraft[domain.id] ?? domain.dnsProviderId}
                      options={[{ value: '', label: t('development.certhub.apply.provider_none') }, ...providers.map((provider) => ({ value: provider.id, label: provider.label }))]}
                      onChange={(value) => setProviderDraft((current) => ({ ...current, [domain.id]: value }))}
                      size="sm"
                      width={200}
                    />
                    <Button
                      size="sm"
                      loading={busy}
                      disabled={busy || (providerDraft[domain.id] ?? domain.dnsProviderId) === domain.dnsProviderId}
                      onClick={() => bindProvider(domain.id, providerDraft[domain.id] ?? domain.dnsProviderId)}
                    >
                      {t('development.certhub.detail.bind_provider')}
                    </Button>
                  </div>
                ) : null}
              </div>
              <div className="mt-2"><Button size="sm" disabled={!verifiable || busy} onClick={() => runAction('verify_domain', { domainId: domain.id })}>{t('development.certhub.detail.verify')}</Button></div>
            </div>
          ))}
        </div>
      </Panel>
      <Panel title={t('development.certhub.detail.events')}>
        {events.length ? <EventList events={events} subject={order.primaryDomain} /> : <Empty art="search" title={t('development.certhub.detail.no_events')} compact />}
      </Panel>
      <Modal open={metaOpen} onClose={() => { if (!metaSaving) setMetaOpen(false) }} title={t('development.certhub.detail.meta_edit')} width={440}>
        <div className="space-y-3">
          <Field label={t('development.certhub.detail.tags')}><Input value={metaTags} onChange={(event) => setMetaTags(event.target.value)} placeholder={t('development.certhub.detail.tags_placeholder')} aria-label={t('development.certhub.detail.tags')} /></Field>
          <Field label={t('development.certhub.detail.note')}><Input value={metaNote} onChange={(event) => setMetaNote(event.target.value)} placeholder={t('development.certhub.detail.note_placeholder')} aria-label={t('development.certhub.detail.note')} maxLength={500} /></Field>
          <div className="flex justify-end gap-2">
            <Button variant="ghost" disabled={metaSaving} onClick={() => setMetaOpen(false)}>{t('development.certhub.common.cancel')}</Button>
            <Button variant="primary" loading={metaSaving} disabled={metaSaving} onClick={() => { void saveMeta() }}>{t('development.certhub.common.confirm')}</Button>
          </div>
        </div>
      </Modal>
      <Modal open={Boolean(pfxPassword)} onClose={() => setPfxPassword('')} title={t('development.certhub.detail.pfx')} width={420}>
        <div className="space-y-2 text-[length:var(--text-12)]">
          <p>{t('development.certhub.settings.token_reveal')}</p>
          <code className="block break-all rounded-[var(--r-md)] bg-[var(--bg-sunken)] p-2">{pfxPassword}</code>
          <CopyButton text={pfxPassword} label={t('common.copy')} />
        </div>
      </Modal>
    </div>
  )
}