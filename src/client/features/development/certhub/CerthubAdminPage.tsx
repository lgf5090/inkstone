/** Owner operations: deployment overview, filterable orders, order detail, and per-user quota edits. */
import { useEffect, useRef, useState } from 'react'
import { RefreshCw } from 'lucide-react'
import { t } from '../../../lib/i18n'
import { Button, SectionLabel } from '../../../components/primitives'
import { Field, Input } from '../../../components/form'
import { SelectMenu } from '../../../components/select-menu'
import { Empty, Skeleton } from '../../../components/feedback'
import { Modal } from '../../../components/overlay'
import { formatDate, EventList, Info, Panel, StatusBadge } from './CerthubShared'
import type { CerthubConfigView, CerthubEventView, CerthubOrderStatus, CerthubOrderView } from '../../../../shared/development/certhub/types'
import { api, caLabel, statusKey, toastError } from './certhub-app-support'

interface AdminOrderRow {
  id: string
  user_id: string
  status: CerthubOrderStatus
  ca: string
  primary_domain: string | null
  created_at: number
  updated_at: number
  cert_not_after: number | null
}

const ADMIN_STATUSES: CerthubOrderStatus[] = ['issued', 'revoking', 'revoked', 'expired', 'failed', 'canceled', 'awaiting_dns', 'awaiting_http', 'validating', 'finalizing', 'queued', 'creating_order']

export function AdminPage() {
  const [overview, setOverview] = useState<{ counts: Array<{ status: string; c: number }>; failures24h: number; queue: CerthubConfigView } | null>(null)
  const [orders, setOrders] = useState<AdminOrderRow[]>([])
  const [nextCursor, setNextCursor] = useState<string | null>(null)
  const [query, setQuery] = useState('')
  const [status, setStatus] = useState('')
  const [loading, setLoading] = useState(false)
  const [failed, setFailed] = useState(false)
  const [config, setConfig] = useState<CerthubConfigView | null>(null)
  const [detail, setDetail] = useState<{ userId: string; order: CerthubOrderView; events: CerthubEventView[] } | null>(null)
  const [detailLoading, setDetailLoading] = useState(false)
  const [quotaUser, setQuotaUser] = useState('')
  const [quotaMax, setQuotaMax] = useState('')
  const [quotaLoadedFor, setQuotaLoadedFor] = useState<string | null>(null)
  const [quotaBusy, setQuotaBusy] = useState(false)
  const orderSeq = useRef(0)
  const loadOverview = () => {
    api<{ counts: Array<{ status: string; c: number }>; failures24h: number; queue: CerthubConfigView }>('/admin/overview')
      .then(setOverview)
      .catch((reason) => {
        console.warn('[certhub] admin overview failed:', reason instanceof Error ? reason.name : 'unknown')
        toastError(reason)
      })
    api<{ config: CerthubConfigView }>('/admin/config')
      .then((data) => setConfig(data.config))
      .catch((reason) => {
        console.warn('[certhub] admin config failed:', reason instanceof Error ? reason.name : 'unknown')
        toastError(reason)
      })
  }
  const loadOrders = (cursor?: string) => {
    const seq = ++orderSeq.current
    setLoading(true)
    setFailed(false)
    const params = new URLSearchParams({ limit: '20' })
    if (query.trim()) params.set('q', query.trim())
    if (status) params.set('status', status)
    if (cursor) params.set('cursor', cursor)
    api<{ items: AdminOrderRow[]; nextCursor: string | null }>(`/admin/orders?${params.toString()}`)
      .then((data) => {
        if (seq !== orderSeq.current) return
        setOrders((current) => (cursor ? [...current, ...data.items] : data.items))
        setNextCursor(data.nextCursor)
      })
      .catch((reason) => {
        if (seq !== orderSeq.current) return
        console.warn('[certhub] admin orders failed:', reason instanceof Error ? reason.name : 'unknown')
        setFailed(true)
      })
      .finally(() => { if (seq === orderSeq.current) setLoading(false) })
  }
  useEffect(() => {
    loadOverview()
    loadOrders()
    return () => { orderSeq.current += 1 }
  }, [])
  const openDetail = async (orderId: string) => {
    setDetailLoading(true)
    setDetail(null)
    try {
      const data = await api<{ userId: string; order: CerthubOrderView; events: CerthubEventView[] }>(`/admin/orders/${orderId}`)
      setDetail(data)
    } catch (reason) {
      console.warn('[certhub] admin order detail failed:', reason instanceof Error ? reason.name : 'unknown')
      toastError(reason)
    } finally {
      setDetailLoading(false)
    }
  }
  const loadQuota = async () => {
    const userId = quotaUser.trim()
    if (!userId || quotaBusy) return
    setQuotaBusy(true)
    try {
      const data = await api<{ settings: { maxActiveCerts: number } }>(`/admin/users/${encodeURIComponent(userId)}/limits`)
      setQuotaMax(String(data.settings.maxActiveCerts))
      setQuotaLoadedFor(userId)
    } catch (reason) {
      console.warn('[certhub] quota load failed:', reason instanceof Error ? reason.name : 'unknown')
      toastError(reason)
    } finally {
      setQuotaBusy(false)
    }
  }
  const saveQuota = async () => {
    const userId = quotaLoadedFor
    const maxActiveCerts = Number(quotaMax)
    if (!userId || !Number.isInteger(maxActiveCerts) || maxActiveCerts < 0 || quotaBusy) return
    setQuotaBusy(true)
    try {
      await api(`/admin/users/${encodeURIComponent(userId)}/limits`, { method: 'PUT', body: { maxActiveCerts } })
      loadQuota()
    } catch (reason) {
      console.warn('[certhub] quota save failed:', reason instanceof Error ? reason.name : 'unknown')
      toastError(reason)
    } finally {
      setQuotaBusy(false)
    }
  }
  const statusOptions = [
    { value: '', label: t('development.certhub.cert.all') },
    ...ADMIN_STATUSES.map((value) => ({ value, label: t(statusKey(value) as never) })),
  ]
  return (
    <div className="grid gap-3">
      <Panel title={t('development.certhub.admin.title')} actions={<Button size="sm" icon={<RefreshCw size={14} />} onClick={() => { loadOverview(); loadOrders() }}>{t('development.certhub.cert.refresh')}</Button>}>
        <div className="grid grid-cols-2 gap-2 text-[length:var(--text-12)] sm:grid-cols-3 md:grid-cols-4">
          {(overview?.counts ?? []).map((row) => <Info key={row.status} label={t(statusKey(row.status) as never)} value={String(row.c)} />)}
          <Info label={t('development.certhub.admin.failed')} value={String(overview?.failures24h ?? 0)} />
        </div>
      </Panel>
      <Panel title={t('development.certhub.admin.orders')}>
        <form className="mb-3 flex flex-wrap items-center gap-2" onSubmit={(event) => { event.preventDefault(); loadOrders() }}>
          <Input value={query} onChange={(event) => setQuery(event.target.value)} placeholder={t('development.certhub.admin.search')} className="min-w-[180px] flex-1" />
          <SelectMenu label={t('development.certhub.admin.status_filter')} value={status} options={statusOptions} onChange={setStatus} size="sm" width={180} />
          <Button type="submit" size="sm" loading={loading}>{t('development.certhub.admin.search_action')}</Button>
        </form>
        {failed && !loading ? <Empty art="search" title={t('development.certhub.error.generic')} action={<Button onClick={() => loadOrders()}>{t('common.retry')}</Button>} compact /> : null}
        {!failed && !loading && orders.length === 0 ? <Empty art="starred" title={t('development.certhub.cert.empty')} compact /> : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[620px] text-left text-[length:var(--text-11-5)]">
              <thead className="text-[var(--text-quaternary)]">
                <tr>
                  <th className="px-2 py-1">{t('development.certhub.cert.domain')}</th>
                  <th className="px-2 py-1">{t('development.certhub.admin.user')}</th>
                  <th className="px-2 py-1">{t('development.certhub.apply.ca')}</th>
                  <th className="px-2 py-1">{t('development.certhub.cert.status')}</th>
                  <th className="px-2 py-1">{t('development.certhub.admin.updated')}</th>
                  <th className="px-2 py-1" />
                </tr>
              </thead>
              <tbody>
                {orders.map((order) => (
                  <tr key={order.id} className="border-t border-[var(--border-subtle)]">
                    <td className="px-2 py-1"><span className="block max-w-[200px] truncate">{order.primary_domain || order.id}</span></td>
                    <td className="px-2 py-1"><span className="block max-w-[140px] truncate">{order.user_id}</span></td>
                    <td className="px-2 py-1">{caLabel(order.ca)}</td>
                    <td className="px-2 py-1"><StatusBadge status={order.status} /></td>
                    <td className="px-2 py-1">{formatDate(order.updated_at)}</td>
                    <td className="px-2 py-1 text-right"><Button size="sm" onClick={() => openDetail(order.id)}>{t('development.certhub.admin.detail')}</Button></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {nextCursor ? <div className="mt-3 flex justify-center"><Button size="sm" loading={loading} disabled={loading} onClick={() => loadOrders(nextCursor)}>{t('development.certhub.cert.more')}</Button></div> : null}
      </Panel>
      <Panel title={t('development.certhub.admin.quota_title')}>
        <div className="flex flex-wrap items-end gap-2">
          <Field label={t('development.certhub.admin.user_id')}>
            <Input value={quotaUser} onChange={(event) => { setQuotaUser(event.target.value); setQuotaLoadedFor(null) }} disabled={quotaBusy} />
          </Field>
          <Button size="sm" loading={quotaBusy} disabled={!quotaUser.trim() || quotaBusy} onClick={loadQuota}>{t('development.certhub.admin.quota_load')}</Button>
          {quotaLoadedFor ? (
            <>
              <Field label={t('development.certhub.admin.quota_max_active')}>
                <Input type="number" min={0} max={500} value={quotaMax} onChange={(event) => setQuotaMax(event.target.value)} disabled={quotaBusy} />
              </Field>
              <Button size="sm" variant="primary" loading={quotaBusy} disabled={quotaBusy} onClick={saveQuota}>{t('development.certhub.admin.quota_save')}</Button>
            </>
          ) : null}
        </div>
      </Panel>
      {config ? (
        <Panel title={t('development.certhub.admin.config')}>
          <div className="grid grid-cols-2 gap-2 text-[length:var(--text-12)] md:grid-cols-3">
            <Info label={t('development.certhub.admin.enabled_cas')} value={config.enabledCas.join(', ')} />
            <Info label={t('development.certhub.admin.daily')} value={String(config.maxOrdersPerDay)} />
            <Info label={t('development.certhub.admin.monthly')} value={String(config.maxOrdersPerMonth)} />
            <Info label={t('development.certhub.admin.queue')} value={String(config.jobBatchSize)} />
          </div>
        </Panel>
      ) : null}
      <Modal open={detailLoading || Boolean(detail)} onClose={() => { if (!detailLoading) setDetail(null) }} title={t('development.certhub.admin.detail')} width={620}>
        {detailLoading ? <Skeleton className="h-32" /> : detail ? (
          <div className="space-y-3 text-[length:var(--text-12)]">
            <SectionLabel>{t('development.certhub.detail.title')}</SectionLabel>
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              <Info label={t('development.certhub.cert.domain')} value={detail.order.primaryDomain || detail.order.id} />
              <Info label={t('development.certhub.admin.user')} value={detail.userId} />
              <Info label={t('development.certhub.cert.status')} value={t(statusKey(detail.order.status) as never)} />
              <Info label={t('development.certhub.apply.ca')} value={caLabel(detail.order.ca)} />
              <Info label={t('development.certhub.accounts.environment')} value={t(detail.order.environment === 'staging' ? 'development.certhub.apply.environment_staging' : 'development.certhub.apply.environment_production')} />
              <Info label={t('development.certhub.cert.expires')} value={formatDate(detail.order.certNotAfter)} />
            </div>
            <SectionLabel>{t('development.certhub.detail.events')}</SectionLabel>
            {detail.events.length ? <EventList events={detail.events} subject={detail.order.primaryDomain} /> : <Empty art="search" title={t('development.certhub.detail.no_events')} compact />}
          </div>
        ) : null}
      </Modal>
    </div>
  )
}