/** Certificate list, details, events, and download helpers. */
import { useEffect, useMemo, useState } from 'react'
import { CircleAlert, Download, FileKey2, Plus, RefreshCw } from 'lucide-react'
import { navigateToPath, replaceAddress, useSearch } from '../../../lib/app-history'
import { orderSortFromSearch } from '../../../../shared/development/certhub/sorting'
import { t } from '../../../lib/i18n'
import { cn } from '../../../lib/cn'
import { useUi } from '../../../store/ui'
import { Button, SectionLabel } from '../../../components/primitives'
import { Field, Input } from '../../../components/form'
import { SelectMenu } from '../../../components/select-menu'
import { Empty, LoadingBlock, Skeleton } from '../../../components/feedback'
import { Modal, confirm, prompt } from '../../../components/overlay'
import { CopyButton } from '../../../components/copy-button'
import { TagPill } from '../../../components/TagChip'
import { eventLabel, eventStyle, eventToneText } from './events'
import { relativeTime } from '../../../lib/time'
import type { CerthubAction, CerthubDnsProviderView, CerthubDomainView, CerthubEventView, CerthubOrderStatus, CerthubOrderSummary, CerthubOrderView } from '../../../../shared/development/certhub/types'
import { BASE, ORDER_ACTIVE_STATUSES, ORDER_DNS_BINDABLE_STATUSES, ORDER_FINISHED_STATUSES, PROVIDER_BINDABLE_STATUSES, api, notifyActionResult, providerName, statusKey, toastActionError, toastError, type CerthubActionResult } from './certhub-app-support'
import { Panel, StatusBadge, formatDate } from './CerthubShared'
/**
 * Downloads the issued chain without asking for a password: the list has no private key to protect,
 * and `/download?kind=fullchain` only requires the session the list already has.
 */
export async function downloadOrderCertificate(order: CerthubOrderSummary): Promise<void> {
  const response = await fetch(`${BASE}/orders/${order.id}/download?kind=fullchain`, { headers: { 'X-Client': '1' } })
  if (!response.ok) {
    const body = await response.json().catch(() => null)
    toastError(new Error(body?.error?.message ?? `HTTP ${response.status}`))
    return
  }
  const blob = await response.blob()
  const name = `${(order.primaryDomain || order.id).replace(/[^a-z0-9.-]/gi, '_')}-fullchain.pem`
  const url = URL.createObjectURL(blob)
  const anchor = document.createElement('a')
  anchor.href = url
  anchor.download = name
  anchor.click()
  URL.revokeObjectURL(url)
  useUi.getState().toast({ title: t('development.certhub.cert.downloaded'), tone: 'success' })
}

export function CertificatesPage({ compact }: { compact: boolean }) {
  const search = useSearch()
  const sort = orderSortFromSearch(search)
  const [items, setItems] = useState<CerthubOrderSummary[]>([])
  const [next, setNext] = useState<string | null>(null)
  const [query, setQuery] = useState('')
  const [status, setStatus] = useState<string>('')
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [providers, setProviders] = useState<CerthubDnsProviderView[]>([])
  const [actionBusy, setActionBusy] = useState<string | null>(null)
  const [bindOrder, setBindOrder] = useState<{ orderId: string; domains: CerthubDomainView[]; domainId: string; providerId: string; loading: boolean; saving: boolean } | null>(null)
  const load = (cursor?: string) => {
    setLoading(true)
    setError(null)
    const params = new URLSearchParams({ limit: '30', sort })
    if (query.trim()) params.set('q', query.trim())
    if (status) params.set('status', status)
    if (cursor) params.set('cursor', cursor)
    api<{ items: CerthubOrderSummary[]; nextCursor: string | null }>(`/orders?${params.toString()}`)
      .then((result) => {
        setItems((current) => (cursor ? [...current, ...result.items] : result.items))
        setNext(result.nextCursor)
      })
      .catch((reason) => setError(String(reason?.message ?? reason)))
      .finally(() => setLoading(false))
  }
  useEffect(() => { load() }, [status, sort])
  useEffect(() => {
    api<{ items: CerthubDnsProviderView[] }>('/dns-providers').then((data) => setProviders(data.items)).catch(() => setProviders([]))
  }, [])
  const statusOptions = useMemo(() => [
    { value: '', label: t('development.certhub.cert.all') },
    ...(['issued', 'awaiting_dns', 'awaiting_http', 'validating', 'failed', 'expired', 'revoked', 'canceled'] as CerthubOrderStatus[]).map((value) => ({ value, label: t(statusKey(value) as never) })),
  ], [])
  const sortOptions = useMemo(() => ([
    { value: 'updated', label: t('development.certhub.cert.sort.updated') },
    { value: 'expires', label: t('development.certhub.cert.sort.expires') },
    { value: 'name', label: t('development.certhub.cert.sort.name') },
  ]), [])
  const runOrderAction = async (orderId: string, action: CerthubAction, extra: Record<string, unknown> = {}) => {
    setActionBusy(orderId)
    try {
      const result = await api<CerthubActionResult>(`/orders/${orderId}/actions`, { method: 'POST', body: { action, ...extra } })
      notifyActionResult(result)
      load()
    } catch (reason) {
      toastActionError(reason)
    } finally {
      setActionBusy(null)
    }
  }
  const confirmTypedId = async (title: string, description: string): Promise<string | null> => {
    const value = await prompt({ title, description, placeholder: t('development.certhub.detail.copy_id'), confirmLabel: t('development.certhub.common.confirm') })
    return value
  }
  const openBind = async (order: CerthubOrderSummary) => {
    setBindOrder({ orderId: order.id, domains: [], domainId: '', providerId: '', loading: true, saving: false })
    try {
      const detail = await api<{ order: CerthubOrderView; events: CerthubEventView[] }>(`/orders/${order.id}`)
      const domains = detail.order.domains.filter((domain) => domain.challengeMode === 'dns-01')
      if (domains.length === 0) {
        setBindOrder(null)
        toastActionError(new Error(t('development.certhub.cert.reason_bind')))
        return
      }
      const first = domains[0]!
      setBindOrder({ orderId: order.id, domains, domainId: first.id, providerId: first.dnsProviderId, loading: false, saving: false })
    } catch (reason) {
      setBindOrder(null)
      toastActionError(reason)
    }
  }
  const saveBind = async () => {
    if (!bindOrder) return
    setBindOrder({ ...bindOrder, saving: true })
    try {
      await api(`/orders/${bindOrder.orderId}/domains/${bindOrder.domainId}/provider`, {
        method: 'POST',
        body: { dnsProviderId: bindOrder.providerId },
      })
      setBindOrder(null)
      useUi.getState().toast({ title: t('development.certhub.detail.provider_bound'), tone: 'success' })
      load()
    } catch (reason) {
      setBindOrder((current) => (current ? { ...current, saving: false } : current))
      toastActionError(reason)
    }
  }
  const optionsFor = (order: CerthubOrderSummary) => {
    const active = ORDER_ACTIVE_STATUSES.includes(order.status)
    const finished = ORDER_FINISHED_STATUSES.includes(order.status)
    const issued = order.status === 'issued' || order.status === 'expired'
    const bindable = ORDER_DNS_BINDABLE_STATUSES.includes(order.status)
    const finishedReason = t('development.certhub.cert.reason_finished')
    const issuedReason = t('development.certhub.cert.reason_issued')
    return [
      { value: 'view', label: t('development.certhub.cert.view_detail') },
      { value: 'verify', label: t('development.certhub.detail.verify'), disabled: !active, reason: finishedReason },
      { value: 'regenerate', label: t('development.certhub.detail.regenerate'), disabled: !active, reason: finishedReason },
      { value: 'bind', label: t('development.certhub.detail.bind_provider'), disabled: !bindable, reason: t('development.certhub.cert.reason_bind') },
      { value: 'download', label: t('development.certhub.detail.cert'), disabled: !order.hasCertificate, reason: t('development.certhub.cert.reason_download') },
      { value: 'renew', label: t('development.certhub.detail.renew'), disabled: !issued, reason: issuedReason },
      { value: 'revoke', label: t('development.certhub.detail.revoke'), disabled: !issued, reason: issuedReason },
      { value: 'cancel', label: t('development.certhub.detail.cancel'), disabled: !active, reason: finishedReason },
      { value: 'purge', label: t('development.certhub.detail.purge'), disabled: !order.hasPrivateKey, reason: t('development.certhub.cert.reason_purge') },
      { value: 'delete', label: t('development.certhub.detail.delete'), disabled: !finished, reason: t('development.certhub.cert.reason_delete') },
    ]
  }
  const handleOrderOption = async (order: CerthubOrderSummary, value: string) => {
    if (value === 'view') {
      navigateToPath(`/development/certhub/certificates/${order.id}`)
      return
    }
    if (value === 'verify') {
      await runOrderAction(order.id, 'advance')
      return
    }
    if (value === 'regenerate') {
      if (await confirm({ title: t('development.certhub.detail.regenerate'), description: t('development.certhub.cert.confirm_regenerate'), tone: 'danger' })) {
        await runOrderAction(order.id, 'regenerate')
      }
      return
    }
    if (value === 'cancel') {
      if (await confirm({ title: t('development.certhub.detail.cancel'), description: t('development.certhub.cert.confirm_cancel'), tone: 'danger' })) {
        await runOrderAction(order.id, 'cancel')
      }
      return
    }
    if (value === 'renew') {
      if (await confirm({ title: t('development.certhub.detail.renew'), description: t('development.certhub.cert.confirm_renew'), tone: 'default' })) {
        await runOrderAction(order.id, 'renew')
      }
      return
    }
    if (value === 'download') {
      await downloadOrderCertificate(order)
      return
    }
    if (value === 'bind') {
      await openBind(order)
      return
    }
    if (value === 'purge') {
      const typed = await confirmTypedId(t('development.certhub.detail.purge'), t('development.certhub.detail.confirm_purge'))
      if (typed === order.id) await runOrderAction(order.id, 'purge_key')
      return
    }
    if (value === 'revoke') {
      const typed = await confirmTypedId(t('development.certhub.detail.revoke'), t('development.certhub.detail.confirm_revoke'))
      if (typed === order.id) await runOrderAction(order.id, 'revoke')
      return
    }
    if (value === 'delete') {
      const typed = await confirmTypedId(t('development.certhub.detail.delete'), t('development.certhub.detail.confirm_delete'))
      if (typed === order.id) await runOrderAction(order.id, 'delete', { confirm: order.id })
    }
  }
  const renderRowActions = (order: CerthubOrderSummary) => (
    <div className="flex flex-wrap items-center gap-1">
      <Button size="sm" onClick={() => navigateToPath(`/development/certhub/certificates/${order.id}`)}>{t('development.certhub.cert.view')}</Button>
      <CopyButton text={order.id} label={t('development.certhub.detail.copy_id')} />
      <div className="w-[96px]">
        <SelectMenu
          label={t('development.certhub.cert.more_actions')}
          value=""
          placeholder={t('development.certhub.cert.more_actions')}
          options={optionsFor(order)}
          onChange={(value) => { void handleOrderOption(order, value) }}
          size="sm"
          width={236}
          align="end"
          disabled={actionBusy === order.id}
        />
      </div>
    </div>
  )
  return (
    <Panel title={t('development.certhub.cert.title')} subtitle={t('development.certhub.cert.subtitle')}>
      <div className="mb-3 flex flex-wrap items-center gap-2">
        <Input value={query} onChange={(event) => setQuery(event.target.value)} placeholder={t('development.certhub.cert.search')} className="min-w-[200px] flex-1" />
        <Button onClick={() => load()} icon={<RefreshCw size={14} />}>{t('common.retry')}</Button>
        <SelectMenu label={t('development.certhub.cert.filter')} value={status} options={statusOptions} onChange={setStatus} size="sm" width={200} />
        <SelectMenu label={t('development.certhub.cert.sort')} value={sort} options={sortOptions} onChange={(value) => replaceAddress('/development/certhub/certificates', `sort=${value}`)} size="sm" width={200} />
      </div>
      {loading && items.length === 0 ? <Skeleton className="h-40" /> : null}
      {error ? <Empty art="search" title={t('development.certhub.error.generic')} description={error} action={<Button onClick={() => load()}>{t('common.retry')}</Button>} /> : null}
      {!error && !loading && items.length === 0 ? <Empty art="starred" title={t('development.certhub.cert.empty')} description={t('development.certhub.cert.empty_hint')} action={<Button onClick={() => navigateToPath('/development/certhub/new')} icon={<Plus size={14} />}>{t('development.certhub.cert.new')}</Button>} /> : null}
      {items.length > 0 && (compact ? (
        <div className="space-y-2">
          {items.map((order) => (
            <div key={order.id} className="rounded-[var(--r-lg)] border border-[var(--border-subtle)] bg-[var(--bg-sunken)] p-3">
              <button type="button" onClick={() => navigateToPath(`/development/certhub/certificates/${order.id}`)} className="flex w-full flex-col gap-1.5 text-left">
                <div className="flex items-center justify-between gap-2"><span className="truncate text-[length:var(--text-13)] font-medium">{order.primaryDomain || order.id}</span><StatusBadge status={order.status} /></div>
                <div className="text-[length:var(--text-11-5)] text-[var(--text-quaternary)]">{formatDate(order.certNotAfter)}</div>
              </button>
              <div className="mt-2">{renderRowActions(order)}</div>
            </div>
          ))}
        </div>
      ) : (
        <table className="w-full border-collapse text-left text-[length:var(--text-12)]">
          <caption className="sr-only">{t('development.certhub.cert.title')}</caption>
          <thead className="text-[var(--text-quaternary)]">
            <tr>
              <th className="border-b border-[var(--border-subtle)] px-2 py-2">{t('development.certhub.cert.domain')}</th>
              <th className="border-b border-[var(--border-subtle)] px-2 py-2">{t('development.certhub.cert.status')}</th>
              <th className="border-b border-[var(--border-subtle)] px-2 py-2">{t('development.certhub.cert.issued')}</th>
              <th className="border-b border-[var(--border-subtle)] px-2 py-2">{t('development.certhub.cert.expires')}</th>
              <th className="border-b border-[var(--border-subtle)] px-2 py-2">{t('development.certhub.cert.actions')}</th>
            </tr>
          </thead>
          <tbody>
            {items.map((order) => (
              <tr key={order.id} className="hover:bg-[var(--bg-hover)]">
                <td className="border-b border-[var(--border-subtle)] px-2 py-2">{order.primaryDomain || order.id}</td>
                <td className="border-b border-[var(--border-subtle)] px-2 py-2"><StatusBadge status={order.status} /></td>
                <td className="border-b border-[var(--border-subtle)] px-2 py-2">{formatDate(order.createdAt)}</td>
                <td className="border-b border-[var(--border-subtle)] px-2 py-2">{formatDate(order.certNotAfter)}</td>
                <td className="border-b border-[var(--border-subtle)] px-2 py-2">{renderRowActions(order)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      ))}
      {next ? <div className="mt-3 flex justify-center"><Button onClick={() => load(next)} loading={loading}>{t('development.certhub.cert.more')}</Button></div> : null}
      <Modal open={Boolean(bindOrder)} onClose={() => setBindOrder(null)} title={t('development.certhub.detail.bind_provider')} width={440}>
        {bindOrder?.loading ? <Skeleton className="h-24" /> : bindOrder ? (
          <div className="space-y-3 text-[length:var(--text-12)]">
            {bindOrder.domains.length > 1 ? (
              <Field label={t('development.certhub.cert.domain')}>
                <SelectMenu
                  label={t('development.certhub.cert.domain')}
                  value={bindOrder.domainId}
                  options={bindOrder.domains.map((domain) => ({ value: domain.id, label: domain.fqdn }))}
                  onChange={(value) => {
                    const domain = bindOrder.domains.find((entry) => entry.id === value)
                    setBindOrder({ ...bindOrder, domainId: value, providerId: domain?.dnsProviderId ?? '' })
                  }}
                />
              </Field>
            ) : (
              <div className="rounded-[var(--r-md)] bg-[var(--bg-sunken)] p-2">
                {t('development.certhub.cert.domain')}: {bindOrder.domains[0]?.fqdn ?? '-'}
              </div>
            )}
            <Field label={t('development.certhub.detail.provider')}>
              <SelectMenu
                label={t('development.certhub.detail.provider')}
                value={bindOrder.providerId}
                options={[{ value: '', label: t('development.certhub.apply.provider_none') }, ...providers.map((provider) => ({ value: provider.id, label: provider.label }))]}
                onChange={(value) => setBindOrder({ ...bindOrder, providerId: value })}
              />
            </Field>
            <p className="text-[length:var(--text-11-5)] text-[var(--text-tertiary)]">{t('development.certhub.cert.bind_hint')}</p>
            <div className="flex justify-end gap-2">
              <Button size="sm" variant="ghost" onClick={() => setBindOrder(null)}>{t('development.certhub.detail.cancel')}</Button>
              <Button size="sm" variant="primary" loading={bindOrder.saving} onClick={saveBind}>{t('development.certhub.common.confirm')}</Button>
            </div>
          </div>
        ) : null}
      </Modal>
    </Panel>
  )
}

export function DetailPage({ id, compact }: { id: string; compact: boolean }) {
  const [order, setOrder] = useState<CerthubOrderView | null>(null)
  const [events, setEvents] = useState<CerthubEventView[]>([])
  const [providers, setProviders] = useState<CerthubDnsProviderView[]>([])
  const [providerDraft, setProviderDraft] = useState<Record<string, string>>({})
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [pfxPassword, setPfxPassword] = useState('')
  const load = () => {
    setError(null)
    api<{ order: CerthubOrderView; events: CerthubEventView[] }>(`/orders/${id}`)
      .then((data) => { setOrder(data.order); setEvents(data.events) })
      .catch((reason) => setError(String(reason?.message ?? reason)))
  }
  useEffect(load, [id])
  useEffect(() => {
    api<{ items: CerthubDnsProviderView[] }>('/dns-providers').then((data) => setProviders(data.items)).catch(toastError)
  }, [])
  useEffect(() => {
    if (!order) return
    const active = ['queued', 'creating_order', 'awaiting_dns', 'awaiting_http', 'validating', 'ready', 'finalizing'].includes(order.status)
    if (!active) return
    const timer = window.setInterval(load, 5000)
    return () => window.clearInterval(timer)
  }, [order?.status, id])
  const runAction = async (action: CerthubAction, extra: Record<string, unknown> = {}) => {
    if (!order) return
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
  const bindProvider = async (domainId: string, providerId: string) => {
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
  const askPassword = async (): Promise<string | null> => {
    const value = await prompt({
      title: t('development.certhub.detail.reauth'),
      description: t('development.certhub.detail.reauth_hint'),
      placeholder: t('development.certhub.detail.reauth'),
      confirmLabel: t('development.certhub.common.confirm'),
    })
    return value
  }
  const download = async (kind: string, exportKind?: 'zip' | 'pfx') => {
    if (!order) return
    // Only the private key and the bundles that carry it need the re-auth gate; a certificate alone
    // is public material and asking for a password made the "Certificate" button look broken.
    const needsPassword = kind === 'key' || Boolean(exportKind)
    let password = ''
    if (needsPassword) {
      const value = await askPassword()
      if (value === null) return
      password = value
    }
    const path = exportKind ? `/orders/${id}/export?kind=${exportKind}` : `/orders/${id}/download?kind=${kind}`
    const response = await fetch(`${BASE}${path}`, {
      headers: { 'X-Client': '1', ...(password ? { 'X-Certhub-Reauth': password } : {}) },
    })
    if (!response.ok) {
      toastError(new Error((await response.json().catch(() => null))?.error?.message ?? `HTTP ${response.status}`))
      return
    }
    if (exportKind === 'pfx') {
      const payload = await response.json() as {
        ok: boolean
        data?: { filename: string; contentType: string; password: string; base64: string }
        error?: { message?: string }
      }
      if (!payload.ok || !payload.data) {
        toastError(new Error(payload.error?.message ?? `HTTP ${response.status}`))
        return
      }
      const binary = atob(payload.data.base64)
      const bytes = new Uint8Array(binary.length)
      for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index)
      const url = URL.createObjectURL(new Blob([bytes], { type: payload.data.contentType }))
      const anchor = document.createElement('a')
      anchor.href = url
      anchor.download = payload.data.filename
      anchor.click()
      URL.revokeObjectURL(url)
      setPfxPassword(payload.data.password)
      return
    }
    const blob = await response.blob()
    const disposition = response.headers.get('Content-Disposition') ?? ''
    const name = disposition.match(/filename="?([^";]+)"?/)?.[1] ?? `${order.id}.${exportKind ?? 'pem'}`
    const url = URL.createObjectURL(blob)
    const anchor = document.createElement('a')
    anchor.href = url
    anchor.download = name
    anchor.click()
    URL.revokeObjectURL(url)
  }
  const typedConfirm = async (title: string, label: string): Promise<boolean> => {
    const value = await prompt({ title, description: label, placeholder: order?.id, confirmLabel: t('development.certhub.common.confirm') })
    return value === order?.id
  }
  if (!order && !error) return <LoadingBlock />
  if (error) return <Empty art="search" title={t('development.certhub.error.generic')} description={error} action={<Button onClick={load}>{t('common.retry')}</Button>} />
  if (!order) return null
  return (
    <div className={cn('grid gap-3', compact ? 'grid-cols-1' : 'grid-cols-[1.5fr_1fr]')}>
      <Panel title={t('development.certhub.detail.title')} subtitle={order.primaryDomain} actions={<StatusBadge status={order.status} />}>
        <div className="mb-3 flex flex-wrap gap-2">
          <Button size="sm" onClick={() => runAction('advance')} loading={busy} icon={<RefreshCw size={14} />}>{t('development.certhub.detail.verify')}</Button>
          <Button size="sm" variant="ghost" onClick={load} icon={<RefreshCw size={14} />}>{t('development.certhub.detail.refresh')}</Button>
          {['queued', 'creating_order', 'awaiting_dns', 'awaiting_http', 'validating', 'ready', 'finalizing'].includes(order.status) ? <Button size="sm" variant="ghost" onClick={async () => { if (await confirm({ title: t('development.certhub.detail.regenerate'), description: t('development.certhub.cert.confirm_regenerate'), tone: 'danger' })) runAction('regenerate') }}>{t('development.certhub.detail.regenerate')}</Button> : null}
          {['queued', 'creating_order', 'awaiting_dns', 'awaiting_http', 'validating', 'ready', 'finalizing'].includes(order.status) ? <Button size="sm" variant="ghost" onClick={async () => { if (await typedConfirm(t('development.certhub.detail.confirm_cancel'), order.id)) runAction('cancel') }}>{t('development.certhub.detail.cancel')}</Button> : null}
          <CopyButton text={order.id} label={t('development.certhub.detail.copy_id')} />
          {order.status === 'issued' || order.status === 'expired' ? <Button size="sm" onClick={() => runAction('renew')}>{t('development.certhub.detail.renew')}</Button> : null}
          {order.status === 'issued' || order.status === 'expired' ? <Button size="sm" variant="danger" onClick={async () => { if (await typedConfirm(t('development.certhub.detail.confirm_revoke'), order.id)) runAction('revoke') }}>{t('development.certhub.detail.revoke')}</Button> : null}
          {order.hasPrivateKey ? <Button size="sm" variant="ghost" onClick={async () => { if (await typedConfirm(t('development.certhub.detail.confirm_purge'), order.id)) runAction('purge_key') }}>{t('development.certhub.detail.purge')}</Button> : null}
          {['failed', 'canceled', 'revoked', 'expired'].includes(order.status) ? <Button size="sm" variant="ghost" onClick={async () => { if (await typedConfirm(t('development.certhub.detail.confirm_delete'), order.id)) runAction('delete', { confirm: order.id }) }}>{t('development.certhub.detail.delete')}</Button> : null}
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
        <div className="grid grid-cols-2 gap-2 text-[length:var(--text-12)]">
          <Info label={t('development.certhub.apply.ca')} value={order.ca} />
          <Info label={t('development.certhub.apply.algorithm')} value={order.keyAlgorithm} />
          <Info label={t('development.certhub.cert.issued')} value={formatDate(order.issuedAt)} />
          <Info label={t('development.certhub.cert.expires')} value={formatDate(order.certNotAfter)} />
          <Info label={t('development.certhub.accounts.fingerprint')} value={order.keyFingerprint || '-'} />
          <Info label={t('development.certhub.detail.progress')} value={t('development.certhub.detail.domain_count').replace('{count}', String(order.domains.length))} />
          <Info label={t('development.certhub.detail.last_checked')} value={relativeTime(order.updatedAt)} />
        </div>
        <div className="mt-4">
          <SectionLabel>{t('development.certhub.detail.download')}</SectionLabel>
          <div className="mt-2 flex flex-wrap gap-2">
            {order.hasCertificate ? <Button size="sm" icon={<Download size={14} />} onClick={() => download('fullchain')}>{t('development.certhub.detail.cert')}</Button> : null}
            {order.hasPrivateKey ? <Button size="sm" icon={<FileKey2 size={14} />} onClick={() => download('key')}>{t('development.certhub.detail.key')}</Button> : null}
            {order.hasCertificate && order.hasPrivateKey ? <Button size="sm" onClick={() => download('', 'zip')}>{t('development.certhub.detail.zip')}</Button> : null}
            {order.hasCertificate && order.hasPrivateKey ? <Button size="sm" onClick={() => download('', 'pfx')}>{t('development.certhub.detail.pfx')}</Button> : null}
          </div>
        </div>
        <div className="mt-4 space-y-2">
          {order.domains.map((domain) => (
            <div key={domain.id} className="rounded-[var(--r-lg)] border border-[var(--border-subtle)] bg-[var(--bg-sunken)] p-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="font-medium text-[length:var(--text-12-5)]">{domain.fqdn}</span>
                <div className="flex items-center gap-2"><TagPill label={domain.challengeMode} /><StatusBadge status={domain.status} /></div>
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
                      disabled={(providerDraft[domain.id] ?? domain.dnsProviderId) === domain.dnsProviderId}
                      onClick={() => bindProvider(domain.id, providerDraft[domain.id] ?? domain.dnsProviderId)}
                    >
                      {t('development.certhub.detail.bind_provider')}
                    </Button>
                  </div>
                ) : null}
              </div>
              <div className="mt-2"><Button size="sm" onClick={() => runAction('verify_domain', { domainId: domain.id })}>{t('development.certhub.detail.verify')}</Button></div>
            </div>
          ))}
        </div>
      </Panel>
      <Panel title={t('development.certhub.detail.events')}>
        {events.length ? <EventList events={events} subject={order.primaryDomain} /> : <Empty art="search" title={t('development.certhub.detail.no_events')} compact />}
      </Panel>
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

export function Info({ label, value }: { label: string; value: string }) {
  return <div className="rounded-[var(--r-md)] bg-[var(--bg-sunken)] p-2"><div className="text-[var(--text-quaternary)]">{label}</div><div className="mt-1 break-all text-[var(--text-primary)]">{value}</div></div>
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

export function eventSubject(event: CerthubEventView, fallback?: string): string {
  const detail = event.detail ?? {}
  const candidate = [detail['name'], detail['domain'], detail['fqdn'], fallback]
    .find((value) => typeof value === 'string' && value.trim())
  if (typeof candidate !== 'string') return ''
  const value = candidate.trim()
  // An event row can outlive the order it describes; a raw identifier is worse than nothing.
  return value === event.orderId || value === event.id ? '' : value
}

export function failureHint(code: string | null): string {
  const key = `development.certhub.failure.${code ?? 'unknown'}`
  const text = t(key as never)
  return text === key ? t('development.certhub.failure.unknown' as never) : text
}
