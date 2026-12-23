/** Cert hub overview page and onboarding cards. */
import { useEffect, useState } from 'react'
import { CalendarClock, ChevronRight, CircleAlert, CircleCheck, CircleHelp, Clock3, History, Plus, type LucideIcon } from 'lucide-react'
import { navigateToAddress, navigateToPath } from '../../../lib/app-history'
import { t } from '../../../lib/i18n'
import { cn } from '../../../lib/cn'
import { Button } from '../../../components/primitives'
import { Empty, LoadingBlock } from '../../../components/feedback'
import type { CerthubOrderStatus, CerthubOverview } from '../../../../shared/development/certhub/types'
import { api, caLabel, statusKey } from './certhub-app-support'
import { EventList, Panel, StatusBadge, formatDate } from './CerthubShared'
export function OverviewPage({ compact }: { compact: boolean }) {
  const [data, setData] = useState<CerthubOverview | null>(null)
  const [failed, setFailed] = useState(false)
  const load = () => {
    setFailed(false)
    api<CerthubOverview>('/overview')
      .then(setData)
      .catch((reason) => {
        console.warn('[certhub] overview failed to load:', reason instanceof Error ? reason.name : 'unknown')
        setFailed(true)
      })
  }
  useEffect(load, [])
  if (!data && !failed) return <LoadingBlock />
  if (failed && !data) return <Empty art="search" title={t('development.certhub.error.generic')} action={<Button onClick={load}>{t('common.retry')}</Button>} />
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
              <button
                key={status}
                type="button"
                onClick={() => navigateToAddress('/development/certhub/certificates', `status=${status}`)}
                className="min-w-0 rounded-[var(--r-md)] border border-[var(--border-subtle)] bg-[var(--bg-sunken)] p-2 text-left transition-colors duration-[var(--dur-fast)] hover:bg-[var(--bg-hover)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent)]"
              >
                <div className="flex min-w-0 items-center gap-1.5 text-[length:var(--text-11)] text-[var(--text-quaternary)]">
                  <Icon size={13} aria-hidden="true" className={cn('shrink-0', tone)} />
                  <span className="truncate">{t(statusKey(status) as never)}</span>
                  <ChevronRight size={12} aria-hidden="true" className="ml-auto shrink-0" />
                </div>
                <div className={cn('mt-1 text-[length:var(--text-20)] font-semibold tabular', tone)}>{counts[status] ?? 0}</div>
              </button>
            ))}
          </div>
          <button
            type="button"
            onClick={() => navigateToAddress('/development/certhub/certificates', 'expiring=30&sort=expires')}
            aria-label={`${t('development.certhub.overview.expiring')}: ${counts.expiringSoon ?? 0}`}
            className="mt-3 flex w-full items-center justify-between rounded-[var(--r-md)] bg-[var(--bg-sunken)] px-3 py-2 text-left transition-colors duration-[var(--dur-fast)] hover:bg-[var(--bg-hover)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent)]"
          >
            <span className="flex items-center gap-1.5 text-[length:var(--text-12)] text-[var(--text-secondary)]">
              <CalendarClock size={13} aria-hidden="true" className={counts.expiringSoon ? 'text-[var(--warning)]' : 'text-[var(--text-quaternary)]'} />
              {t('development.certhub.overview.expiring')}
            </span>
            <span className="flex items-center gap-1">
              <span className={cn('text-[length:var(--text-13)] font-semibold tabular', counts.expiringSoon ? 'text-[var(--warning)]' : 'text-[var(--text-primary)]')}>{counts.expiringSoon ?? 0}</span>
              <ChevronRight size={14} aria-hidden="true" className="text-[var(--text-quaternary)]" />
            </span>
          </button>
          <div className="mt-2 space-y-1.5 rounded-[var(--r-md)] bg-[var(--bg-sunken)] px-3 py-2 text-[length:var(--text-11-5)]">
            <QuotaLine label={t('development.certhub.overview.quota_certs')} used={quota?.activeCerts ?? 0} limit={quota?.maxActiveCerts ?? 0} ratio={certUsage} />
            <QuotaLine label={t('development.certhub.overview.quota_daily')} used={quota?.dailyUsed ?? 0} limit={quota?.dailyLimit ?? 0} ratio={dailyUsage} />
          </div>
        </Panel>
        <Panel title={t('development.certhub.overview.recent_orders')}>
          {data?.recentOrders.length ? (
            <div className="space-y-2">
              {data.recentOrders.map((order) => (
                <button key={order.id} type="button" onClick={() => navigateToAddress(`/development/certhub/certificates/${order.id}`)} className="flex w-full flex-wrap items-center justify-between gap-2 rounded-[var(--r-md)] px-2 py-2 text-left hover:bg-[var(--bg-hover)]">
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-[length:var(--text-12)] text-[var(--text-primary)]">{order.primaryDomain || order.id}</span>
                    <span className="mt-0.5 block truncate text-[length:var(--text-11)] text-[var(--text-quaternary)]">
                      {caLabel(order.ca)} · {t('development.certhub.cert.expires')}: {formatDate(order.certNotAfter)}{order.autoRenew ? ` · ${t('development.certhub.overview.auto_renew')}` : ''}
                    </span>
                  </span>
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
          <ol className="mt-2 grid gap-1.5 text-[length:var(--text-12)] text-[var(--text-tertiary)] sm:grid-cols-3">
            <li className="rounded-[var(--r-md)] bg-[var(--bg-sunken)] px-2 py-1.5">{t('development.certhub.intro.step1')}</li>
            <li className="rounded-[var(--r-md)] bg-[var(--bg-sunken)] px-2 py-1.5">{t('development.certhub.intro.step2')}</li>
            <li className="rounded-[var(--r-md)] bg-[var(--bg-sunken)] px-2 py-1.5">{t('development.certhub.intro.step3')}</li>
          </ol>
          <p className="mt-1.5 text-[length:var(--text-12)] leading-relaxed text-[var(--text-tertiary)]">{t('development.certhub.intro.body')}</p>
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
  const percent = Math.min(100, Math.max(0, Math.round(ratio * 100)))
  const barTone = ratio >= 1 ? 'bg-[var(--danger)]' : ratio >= 0.8 ? 'bg-[var(--warning)]' : 'bg-[var(--accent)]'
  return (
    <div className="space-y-1">
      <div className="flex items-center justify-between gap-2">
        <span className="text-[var(--text-tertiary)]">{label}</span>
        <span className={cn('font-medium tabular', tone)}>{t('development.certhub.overview.quota_value', { used, limit })}</span>
      </div>
      <div role="progressbar" aria-label={label} aria-valuemin={0} aria-valuemax={limit} aria-valuenow={Math.min(used, limit)} aria-valuetext={`${percent}%`} className="h-1.5 overflow-hidden rounded-full bg-[var(--bg-hover)]">
        <div className={cn('h-full rounded-full', barTone)} style={{ width: `${percent}%` }} />
      </div>
    </div>
  )
}
