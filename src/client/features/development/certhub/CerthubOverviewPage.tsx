/** Cert hub overview page and onboarding cards. */
import { useEffect, useState } from 'react'
import { CalendarClock, CircleAlert, CircleCheck, CircleHelp, Clock3, History, Plus, type LucideIcon } from 'lucide-react'
import { navigateToPath } from '../../../lib/app-history'
import { t } from '../../../lib/i18n'
import { cn } from '../../../lib/cn'
import { Button } from '../../../components/primitives'
import { Empty, LoadingBlock } from '../../../components/feedback'
import type { CerthubOrderStatus, CerthubOverview } from '../../../../shared/development/certhub/types'
import { api, statusKey } from './certhub-app-support'
import { EventList } from './CerthubCertificatesPage'
import { Panel, StatusBadge } from './CerthubShared'
export function OverviewPage({ compact }: { compact: boolean }) {
  const [data, setData] = useState<CerthubOverview | null>(null)
  const [error, setError] = useState<string | null>(null)
  const load = () => {
    setError(null)
    api<CerthubOverview>('/overview').then(setData).catch((reason) => setError(String(reason?.message ?? reason)))
  }
  useEffect(load, [])
  if (!data && !error) return <LoadingBlock />
  if (error) return <Empty art="search" title={t('development.certhub.error.generic')} description={error} action={<Button onClick={load}>{t('common.retry')}</Button>} />
  const counts = (data?.counts ?? {}) as Record<string, number>
  const quota = data?.quota
  const certUsage = quotaRatio(quota?.activeCerts, quota?.maxActiveCerts)
  const dailyUsage = quotaRatio(quota?.dailyUsed, quota?.dailyLimit)
  return (
    <div className="space-y-3">
      <IntroCard />
      <div className={cn('grid gap-3', compact ? 'grid-cols-1' : 'grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)]')}>
      <div className="min-w-0 space-y-3">
        <Panel title={t('development.certhub.overview.title')} subtitle={t('development.certhub.overview.subtitle')}>
          <div className="grid grid-cols-2 gap-2 lg:grid-cols-4">
            {OVERVIEW_CARDS.map(({ status, icon: Icon, tone }) => (
              <div key={status} className="min-w-0 rounded-[var(--r-md)] border border-[var(--border-subtle)] bg-[var(--bg-sunken)] p-2">
                <div className="flex min-w-0 items-center gap-1.5 text-[length:var(--text-11)] text-[var(--text-quaternary)]">
                  <Icon size={13} aria-hidden="true" className={cn('shrink-0', tone)} />
                  <span className="truncate">{t(statusKey(status) as never)}</span>
                </div>
                <div className={cn('mt-1 text-[length:var(--text-20)] font-semibold tabular', tone)}>{counts[status] ?? 0}</div>
              </div>
            ))}
          </div>
          <div className="mt-3 flex items-center justify-between rounded-[var(--r-md)] bg-[var(--bg-sunken)] px-3 py-2">
            <span className="flex items-center gap-1.5 text-[length:var(--text-12)] text-[var(--text-secondary)]">
              <CalendarClock size={13} aria-hidden="true" className={counts.expiringSoon ? 'text-[var(--warning)]' : 'text-[var(--text-quaternary)]'} />
              {t('development.certhub.overview.expiring')}
            </span>
            <span className={cn('text-[length:var(--text-13)] font-semibold tabular', counts.expiringSoon ? 'text-[var(--warning)]' : 'text-[var(--text-primary)]')}>{counts.expiringSoon ?? 0}</span>
          </div>
          <div className="mt-2 space-y-1.5 rounded-[var(--r-md)] bg-[var(--bg-sunken)] px-3 py-2 text-[length:var(--text-11-5)]">
            <QuotaLine label={t('development.certhub.overview.quota_certs')} used={quota?.activeCerts ?? 0} limit={quota?.maxActiveCerts ?? 0} ratio={certUsage} />
            <QuotaLine label={t('development.certhub.overview.quota_daily')} used={quota?.dailyUsed ?? 0} limit={quota?.dailyLimit ?? 0} ratio={dailyUsage} />
          </div>
        </Panel>
        <Panel title={t('development.certhub.overview.recent_orders')}>
          {data?.recentOrders.length ? (
            <div className="space-y-2">
              {data.recentOrders.map((order) => (
                <button key={order.id} type="button" onClick={() => navigateToPath(`/development/certhub/certificates/${order.id}`)} className="flex w-full items-center justify-between gap-2 rounded-[var(--r-md)] px-2 py-2 text-left hover:bg-[var(--bg-hover)]">
                  <span className="min-w-0 truncate text-[length:var(--text-12)] text-[var(--text-primary)]">{order.primaryDomain || order.id}</span>
                  <StatusBadge status={order.status} />
                </button>
              ))}
            </div>
          ) : (
            <Empty art="notes" title={t('development.certhub.overview.empty')} description={t('development.certhub.overview.empty_hint')} action={<Button icon={<Plus size={14} />} onClick={() => navigateToPath('/development/certhub/new')}>{t('development.certhub.cert.new')}</Button>} />
          )}
        </Panel>
      </div>
      <div className="min-w-0">
        <Panel title={t('development.certhub.overview.recent')}>
          {data?.recentEvents.length ? <EventList events={data.recentEvents} /> : <Empty art="search" title={t('development.certhub.detail.no_events')} compact />}
        </Panel>
      </div>
      </div>
    </div>
  )
}

export const INTRO_DISMISSED_KEY = 'certhub.intro.dismissed'

export function IntroCard() {
  const [dismissed, setDismissed] = useState(() => {
    try { return localStorage.getItem(INTRO_DISMISSED_KEY) === '1' } catch (reason) {
      console.warn('[certhub] intro preference read failed:', reason instanceof Error ? reason.name : 'unknown')
      return false
    }
  })
  if (dismissed) return null
  const dismiss = () => {
    try { localStorage.setItem(INTRO_DISMISSED_KEY, '1') } catch (reason) {
      console.warn('[certhub] intro preference write failed:', reason instanceof Error ? reason.name : 'unknown')
    }
    setDismissed(true)
  }
  return (
    <div className="flex flex-wrap items-start justify-between gap-3 rounded-[var(--r-xl)] border border-[var(--border-subtle)] bg-[var(--bg-raised)] p-3 md:p-4">
      <div className="flex min-w-0 items-start gap-2.5">
        <CircleHelp size={18} aria-hidden="true" className="mt-0.5 shrink-0 text-[var(--accent)]" />
        <div className="min-w-0">
          <p className="text-[length:var(--text-13)] font-semibold text-[var(--text-primary)]">{t('development.certhub.intro.title')}</p>
          <p className="mt-1 text-[length:var(--text-12)] leading-relaxed text-[var(--text-tertiary)]">{t('development.certhub.intro.body')}</p>
        </div>
      </div>
      <div className="flex shrink-0 gap-2">
        <Button size="sm" onClick={() => navigateToPath('/development/certhub/new')}>{t('development.certhub.intro.start')}</Button>
        <Button size="sm" variant="ghost" onClick={dismiss}>{t('development.certhub.intro.skip')}</Button>
      </div>
    </div>
  )
}

export const OVERVIEW_CARDS: Array<{ status: CerthubOrderStatus; icon: LucideIcon; tone: string }> = [
  { status: 'issued', icon: CircleCheck, tone: 'text-[var(--success)]' },
  { status: 'awaiting_dns', icon: Clock3, tone: 'text-[var(--warning)]' },
  { status: 'failed', icon: CircleAlert, tone: 'text-[var(--danger)]' },
  { status: 'expired', icon: History, tone: 'text-[var(--warning)]' },
]

export function quotaRatio(used = 0, limit = 0): number {
  return limit > 0 ? used / limit : 0
}

export function QuotaLine({ label, used, limit, ratio }: { label: string; used: number; limit: number; ratio: number }) {
  const tone = ratio >= 1 ? 'text-[var(--danger)]' : ratio >= 0.8 ? 'text-[var(--warning)]' : 'text-[var(--text-tertiary)]'
  return (
    <div className="flex items-center justify-between gap-2">
      <span className="text-[var(--text-tertiary)]">{label}</span>
      <span className={cn('font-medium tabular', tone)}>{t('development.certhub.overview.quota_value', { used, limit })}</span>
    </div>
  )
}
