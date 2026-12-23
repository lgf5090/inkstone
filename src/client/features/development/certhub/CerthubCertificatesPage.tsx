import { useEffect, useMemo, useRef, useState } from 'react'
import { Plus, RefreshCw } from 'lucide-react'
import { navigateToPath, replaceAddress, useSearch } from '../../../lib/app-history'
import { orderSortFromSearch } from '../../../../shared/development/certhub/sorting'
import { t } from '../../../lib/i18n'
import { useUi } from '../../../store/ui'
import { Button } from '../../../components/primitives'
import { Input, Field, Textarea } from '../../../components/form'
import { SelectMenu } from '../../../components/select-menu'
import { Empty, Skeleton } from '../../../components/feedback'
import { Modal, confirm, prompt } from '../../../components/overlay'
import { CopyButton } from '../../../components/copy-button'
import { TagPill } from '../../../components/TagChip'
import { Panel, StatusBadge, formatDate } from './CerthubShared'
import type { CerthubAction, CerthubDnsProviderView, CerthubDomainView, CerthubEventView, CerthubOrderStatus, CerthubOrderSummary, CerthubOrderView } from '../../../../shared/development/certhub/types'
import { BASE, ORDER_ACTIVE_STATUSES, ORDER_DNS_BINDABLE_STATUSES, ORDER_FINISHED_STATUSES, api, notifyActionResult, statusKey, toastActionError, toastError, toastResponseError, type CerthubActionResult } from './certhub-app-support'

/**
 * Downloads the issued chain without asking for a password: the list has no private key to protect,
 * and `/download?kind=fullchain` only requires the session the list already has.
 */
export async function downloadOrderCertificate(order: CerthubOrderSummary): Promise<void> {
  try {
    const response = await fetch(`${BASE}/orders/${order.id}/download?kind=fullchain`, { headers: { 'X-Client': '1' } })
    if (!response.ok) {
      await toastResponseError(response)
      return
    }
    const blob = await response.blob()
    const name = `${(order.primaryDomain || order.id).replace(/[^a-z0-9.-]/gi, '_')}-fullchain.pem`
    const url = URL.createObjectURL(blob)
    const anchor = document.createElement('a')
    anchor.href = url
    anchor.download = name
    anchor.click()
    window.setTimeout(() => URL.revokeObjectURL(url), 0)
    useUi.getState().toast({ title: t('development.certhub.cert.downloaded'), tone: 'success' })
  } catch (reason) {
    console.warn('[certhub] certificate list download failed:', reason instanceof Error ? reason.name : 'unknown')
    toastError(reason)
  }
}

export function inventoryCsv(items: CerthubOrderSummary[]): string {
  const columns: Array<[string, (order: CerthubOrderSummary) => string | number | boolean | null]> = [
    ['id', (order) => order.id],
    ['primaryDomain', (order) => order.primaryDomain],
    ['status', (order) => order.status],
    ['ca', (order) => order.ca],
    ['keyAlgorithm', (order) => order.keyAlgorithm],
    ['autoRenew', (order) => order.autoRenew],
    ['domainCount', (order) => order.domainCount],
    ['source', (order) => order.source],
    ['tags', (order) => order.tags.join(';')],
    ['note', (order) => order.note],
    ['createdAt', (order) => (order.createdAt ? new Date(order.createdAt).toISOString() : '')],
    ['certNotAfter', (order) => (order.certNotAfter ? new Date(order.certNotAfter).toISOString() : '')],
    ['renewAt', (order) => (order.renewAt ? new Date(order.renewAt).toISOString() : '')],
    ['daysLeft', (order) => order.daysLeft ?? ''],
    ['failureCode', (order) => order.failureCode ?? ''],
  ]
  const cell = (value: string | number | boolean | null): string => {
    const text = value === null ? '' : String(value)
    return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text
  }
  const lines = [columns.map(([name]) => name).join(',')]
  for (const item of items) lines.push(columns.map(([, read]) => cell(read(item))).join(','))
  return lines.join('\r\n')
}

export function CertificatesPage({ compact }: { compact: boolean }) {
  const search = useSearch()
  const sort = orderSortFromSearch(search)
  const statusFromSearch = new URLSearchParams(search).get('status') ?? ''
  const expiringFromSearch = new URLSearchParams(search).get('expiring') ?? ''
  const expiringDays = /^\d+$/.test(expiringFromSearch) ? expiringFromSearch : ''
  const [exporting, setExporting] = useState<'csv' | 'json' | null>(null)
  const [items, setItems] = useState<CerthubOrderSummary[]>([])
  const [next, setNext] = useState<string | null>(null)
  const [query, setQuery] = useState('')
  const [tagFilter, setTagFilter] = useState('')
  const [sourceFilter, setSourceFilter] = useState('')
  const [status, setStatus] = useState<string>(statusFromSearch)
  const [loading, setLoading] = useState(true)
  const [failed, setFailed] = useState(false)
  const [providers, setProviders] = useState<CerthubDnsProviderView[]>([])
  const [actionBusy, setActionBusy] = useState<string | null>(null)
  const [bindOrder, setBindOrder] = useState<{ orderId: string; domains: CerthubDomainView[]; domainId: string; providerId: string; loading: boolean; saving: boolean } | null>(null)
  const [importOpen, setImportOpen] = useState(false)
  const [importCert, setImportCert] = useState('')
  const [importKey, setImportKey] = useState('')
  const [importTags, setImportTags] = useState('')
  const [importNote, setImportNote] = useState('')
  const [importSaving, setImportSaving] = useState(false)
  const requestSeq = useRef(0)
  const bindSeq = useRef(0)
  const load = (cursor?: string) => {
    const seq = ++requestSeq.current
    setLoading(true)
    setFailed(false)
    const params = new URLSearchParams({ limit: '30', sort })
    if (query.trim()) params.set('q', query.trim())
    if (status) params.set('status', status)
    if (tagFilter.trim()) params.set('tag', tagFilter.trim())
    if (sourceFilter) params.set('source', sourceFilter)
    if (expiringDays) params.set('expiring', expiringDays)
    if (cursor) params.set('cursor', cursor)
    api<{ items: CerthubOrderSummary[]; nextCursor: string | null }>(`/orders?${params.toString()}`)
      .then((result) => {
        if (seq !== requestSeq.current) return
        setItems((current) => (cursor ? [...current, ...result.items] : result.items))
        setNext(result.nextCursor)
      })
      .catch((reason) => {
        if (seq !== requestSeq.current) return
        console.warn('[certhub] order list failed to load:', reason instanceof Error ? reason.name : 'unknown')
        setFailed(true)
      })
      .finally(() => {
        if (seq === requestSeq.current) setLoading(false)
      })
  }
  useEffect(() => () => { requestSeq.current += 1 }, [])
  useEffect(() => { setStatus(statusFromSearch) }, [statusFromSearch])
  useEffect(() => { load() }, [status, sort, expiringDays, sourceFilter])
  const exportInventory = async (format: 'csv' | 'json') => {
    if (exporting) return
    setExporting(format)
    try {
      const base = new URLSearchParams({ limit: '100', sort })
      if (query.trim()) base.set('q', query.trim())
      if (status) base.set('status', status)
      if (tagFilter.trim()) base.set('tag', tagFilter.trim())
      if (sourceFilter) base.set('source', sourceFilter)
      if (expiringDays) base.set('expiring', expiringDays)
      const collected: CerthubOrderSummary[] = []
      let cursor: string | null = null
      for (let page = 0; page < 10; page += 1) {
        const params = new URLSearchParams(base)
        if (cursor) params.set('cursor', cursor)
        const result = await api<{ items: CerthubOrderSummary[]; nextCursor: string | null }>(`/orders?${params.toString()}`)
        collected.push(...result.items)
        cursor = result.nextCursor
        if (!cursor) break
      }
      const content = format === 'json'
        ? JSON.stringify({ exportedAt: new Date().toISOString(), items: collected }, null, 2)
        : inventoryCsv(collected)
      const url = URL.createObjectURL(new Blob([content], { type: format === 'json' ? 'application/json;charset=utf-8' : 'text/csv;charset=utf-8' }))
      const anchor = document.createElement('a')
      anchor.href = url
      anchor.download = `certhub-inventory-${new Date().toISOString().slice(0, 10)}.${format}`
      anchor.click()
      window.setTimeout(() => URL.revokeObjectURL(url), 0)
      useUi.getState().toast({ title: t('development.certhub.cert.exported', { count: collected.length }), tone: 'success' })
    } catch (reason) {
      console.warn('[certhub] inventory export failed:', reason instanceof Error ? reason.name : 'unknown')
      toastError(reason)
    } finally {
      setExporting(null)
    }
  }
  useEffect(() => {
    let cancelled = false
    api<{ items: CerthubDnsProviderView[] }>('/dns-providers')
      .then((data) => { if (!cancelled) setProviders(data.items) })
      .catch((reason) => {
        console.warn('[certhub] DNS providers failed to load:', reason instanceof Error ? reason.name : 'unknown')
        if (!cancelled) setProviders([])
      })
    return () => { cancelled = true }
  }, [])
  const statusOptions = useMemo(() => [
    { value: '', label: t('development.certhub.cert.all') },
    ...(['issued', 'revoking', 'awaiting_dns', 'awaiting_http', 'validating', 'failed', 'expired', 'revoked', 'canceled'] as CerthubOrderStatus[]).map((value) => ({ value, label: t(statusKey(value) as never) })),
  ], [])
  const sortOptions = useMemo(() => ([
    { value: 'updated', label: t('development.certhub.cert.sort.updated') },
    { value: 'expires', label: t('development.certhub.cert.sort.expires') },
    { value: 'name', label: t('development.certhub.cert.sort.name') },
  ]), [])
  const sourceOptions = useMemo(() => [
    { value: '', label: t('development.certhub.cert.source_all') },
    ...(['web', 'api', 'renewal', 'import'] as const).map((value) => ({ value, label: t(`development.certhub.source.${value}` as never) })),
  ], [])
  const runOrderAction = async (orderId: string, action: CerthubAction, extra: Record<string, unknown> = {}) => {
    if (actionBusy) return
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
  const confirmTypedId = (title: string, description: string): Promise<string | null> => prompt({
    title,
    description,
    placeholder: t('development.certhub.detail.copy_id'),
    confirmLabel: t('development.certhub.common.confirm'),
  })
  const openBind = async (order: CerthubOrderSummary) => {
    const seq = ++bindSeq.current
    setBindOrder({ orderId: order.id, domains: [], domainId: '', providerId: '', loading: true, saving: false })
    try {
      const detail = await api<{ order: CerthubOrderView; events: CerthubEventView[] }>(`/orders/${order.id}`)
      if (seq !== bindSeq.current) return
      const domains = detail.order.domains.filter((domain) => domain.challengeMode === 'dns-01')
      if (domains.length === 0) {
        setBindOrder(null)
        toastActionError(new Error(t('development.certhub.cert.reason_bind')))
        return
      }
      const first = domains[0]!
      setBindOrder({ orderId: order.id, domains, domainId: first.id, providerId: first.dnsProviderId, loading: false, saving: false })
    } catch (reason) {
      if (seq !== bindSeq.current) return
      setBindOrder(null)
      toastActionError(reason)
    }
  }
  const saveBind = async () => {
    if (!bindOrder || bindOrder.saving || bindOrder.loading) return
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
      if (typed === order.id) await runOrderAction(order.id, 'purge_key', { confirm: order.id })
      return
    }
    if (value === 'revoke') {
      const typed = await confirmTypedId(t('development.certhub.detail.revoke'), t('development.certhub.detail.confirm_revoke'))
      if (typed === order.id) await runOrderAction(order.id, 'revoke', { confirm: order.id })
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
  const closeBind = () => {
    if (bindOrder?.saving) return
    bindSeq.current += 1
    setBindOrder(null)
  }
  const closeImport = () => {
    if (importSaving) return
    setImportOpen(false)
  }
  const submitImport = async () => {
    if (importSaving || !importCert.trim()) return
    setImportSaving(true)
    try {
      const tags = Array.from(new Map(importTags.split(/[,\uFF0C]/).map((tag) => tag.trim()).filter(Boolean).map((tag) => [tag.toLowerCase(), tag] as const)).values())
      await api('/orders/import', {
        method: 'POST',
        body: {
          certPem: importCert.trim(),
          ...(importKey.trim() ? { keyPem: importKey.trim() } : {}),
          tags,
          note: importNote.trim(),
        },
      })
      setImportOpen(false)
      setImportCert('')
      setImportKey('')
      setImportTags('')
      setImportNote('')
      useUi.getState().toast({ title: t('development.certhub.cert.import_saved'), tone: 'success' })
      load()
    } catch (reason) {
      toastActionError(reason)
    } finally {
      setImportSaving(false)
    }
  }
  return (
    <Panel title={t('development.certhub.cert.title')} subtitle={t('development.certhub.cert.subtitle')}>
      <form className="mb-3 flex flex-wrap items-center gap-2" onSubmit={(event) => { event.preventDefault(); load() }}>
        <Input type="search" aria-label={t('development.certhub.cert.search')} value={query} onChange={(event) => setQuery(event.target.value)} placeholder={t('development.certhub.cert.search')} className="min-w-[180px] flex-1" />
        <Input aria-label={t('development.certhub.cert.tag_filter')} value={tagFilter} onChange={(event) => setTagFilter(event.target.value)} placeholder={t('development.certhub.cert.tag_placeholder')} className="w-[140px]" />
        <Button type="submit" icon={<RefreshCw size={14} />} loading={loading}>{t('development.certhub.cert.refresh')}</Button>
        <SelectMenu label={t('development.certhub.cert.filter')} value={status} options={statusOptions} onChange={setStatus} size="sm" width={200} />
        <SelectMenu label={t('development.certhub.cert.source_filter')} value={sourceFilter} options={sourceOptions} onChange={setSourceFilter} size="sm" width={180} />
        <SelectMenu label={t('development.certhub.cert.sort')} value={sort} options={sortOptions} onChange={(value) => replaceAddress('/development/certhub/certificates', `sort=${value}`)} size="sm" width={200} />
        <Button size="sm" variant="ghost" disabled={Boolean(exporting)} onClick={() => { void exportInventory('csv') }}>{t('development.certhub.cert.export_csv')}</Button>
        <Button size="sm" variant="ghost" disabled={Boolean(exporting)} onClick={() => { void exportInventory('json') }}>{t('development.certhub.cert.export_json')}</Button>
        <Button size="sm" variant="ghost" onClick={() => setImportOpen(true)}>{t('development.certhub.cert.import')}</Button>
      </form>
      <div aria-live="polite" className="sr-only">{loading ? t('development.certhub.cert.loading') : ''}</div>
      {loading && items.length === 0 ? <Skeleton className="h-40" /> : null}
      {failed && !loading ? <Empty art="search" title={t('development.certhub.error.generic')} action={<Button onClick={() => load()}>{t('common.retry')}</Button>} /> : null}
      {!failed && !loading && items.length === 0 ? <Empty art="starred" title={t('development.certhub.cert.empty')} description={t('development.certhub.cert.empty_hint')} action={<Button onClick={() => navigateToPath('/development/certhub/new')} icon={<Plus size={14} />}>{t('development.certhub.cert.new')}</Button>} /> : null}
      {items.length > 0 && (compact ? (
        <div className="space-y-2">
          {items.map((order) => (
            <div key={order.id} className="rounded-[var(--r-lg)] border border-[var(--border-subtle)] bg-[var(--bg-sunken)] p-3">
              <button type="button" onClick={() => navigateToPath(`/development/certhub/certificates/${order.id}`)} className="flex w-full flex-col gap-1.5 text-left">
                <div className="flex items-center justify-between gap-2"><span className="truncate text-[length:var(--text-13)] font-medium">{order.primaryDomain || order.id}</span><StatusBadge status={order.status} /></div>
                <div className="flex flex-wrap items-center gap-1.5 text-[length:var(--text-11-5)] text-[var(--text-quaternary)]">
                  <span>{formatDate(order.certNotAfter)}</span>
                  <span>· {t(`development.certhub.source.${order.source}` as never)}</span>
                  {order.tags.map((tag) => <TagPill key={tag} label={tag} />)}
                </div>
              </button>
              <div className="mt-2">{renderRowActions(order)}</div>
            </div>
          ))}
        </div>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full min-w-[640px] border-collapse text-left text-[length:var(--text-12)]">
            <caption className="sr-only">{t('development.certhub.cert.title')}</caption>
            <thead className="text-[var(--text-quaternary)]">
              <tr>
                <th className="border-b border-[var(--border-subtle)] px-2 py-2">{t('development.certhub.cert.domain')}</th>
                <th className="border-b border-[var(--border-subtle)] px-2 py-2">{t('development.certhub.cert.status')}</th>
                <th className="border-b border-[var(--border-subtle)] px-2 py-2">{t('development.certhub.cert.issued')}</th>
                <th className="border-b border-[var(--border-subtle)] px-2 py-2">{t('development.certhub.cert.expires')}</th>
                <th className="border-b border-[var(--border-subtle)] px-2 py-2">{t('development.certhub.cert.source_filter')}</th>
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
                  <td className="border-b border-[var(--border-subtle)] px-2 py-1.5">
                    <div className="flex flex-wrap items-center gap-1">
                      <span>{t(`development.certhub.source.${order.source}` as never)}</span>
                      {order.tags.map((tag) => <TagPill key={tag} label={tag} />)}
                    </div>
                  </td>
                  <td className="border-b border-[var(--border-subtle)] px-2 py-2">{renderRowActions(order)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ))}
      {next ? <div className="mt-3 flex justify-center"><Button onClick={() => load(next)} loading={loading} disabled={loading}>{t('development.certhub.cert.more')}</Button></div> : null}
      <Modal open={Boolean(bindOrder)} onClose={closeBind} title={t('development.certhub.detail.bind_provider')} width={440}>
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
                  disabled={bindOrder.saving}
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
                disabled={bindOrder.saving}
              />
            </Field>
            <p className="text-[length:var(--text-11-5)] text-[var(--text-tertiary)]">{t('development.certhub.cert.bind_hint')}</p>
            <div className="flex justify-end gap-2">
              <Button size="sm" variant="ghost" disabled={bindOrder.saving} onClick={closeBind}>{t('development.certhub.detail.cancel')}</Button>
              <Button size="sm" variant="primary" loading={bindOrder.saving} disabled={bindOrder.saving} onClick={saveBind}>{t('development.certhub.common.confirm')}</Button>
            </div>
          </div>
        ) : null}
      </Modal>
      <Modal open={importOpen} onClose={closeImport} title={t('development.certhub.cert.import_title')} width={560}>
        <div className="space-y-3 text-[length:var(--text-12)]">
          <Field label={t('development.certhub.cert.import_cert')}>
            <Textarea
              value={importCert}
              onChange={(event) => setImportCert(event.target.value)}
              rows={5}
              placeholder={'-----BEGIN CERTIFICATE-----'}
              disabled={importSaving}
              className="font-mono text-[length:var(--text-11-5)]"
            />
          </Field>
          <Field label={t('development.certhub.cert.import_key')}>
            <Textarea
              value={importKey}
              onChange={(event) => setImportKey(event.target.value)}
              rows={4}
              placeholder={'-----BEGIN PRIVATE KEY-----'}
              disabled={importSaving}
              className="font-mono text-[length:var(--text-11-5)]"
            />
          </Field>
          <Field label={t('development.certhub.detail.tags')}>
            <Input
              value={importTags}
              onChange={(event) => setImportTags(event.target.value)}
              placeholder={t('development.certhub.detail.tags_placeholder')}
              disabled={importSaving}
            />
          </Field>
          <Field label={t('development.certhub.detail.note')}>
            <Textarea
              value={importNote}
              onChange={(event) => setImportNote(event.target.value)}
              rows={2}
              placeholder={t('development.certhub.detail.note_placeholder')}
              disabled={importSaving}
            />
          </Field>
          <p className="text-[length:var(--text-11-5)] text-[var(--text-tertiary)]">{t('development.certhub.cert.import_hint')}</p>
          <div className="flex justify-end gap-2">
            <Button size="sm" variant="ghost" disabled={importSaving} onClick={closeImport}>{t('development.certhub.detail.cancel')}</Button>
            <Button size="sm" variant="primary" loading={importSaving} disabled={importSaving || !importCert.trim()} onClick={() => { void submitImport() }}>{t('development.certhub.cert.import_submit')}</Button>
          </div>
        </div>
      </Modal>
    </Panel>
  )
}