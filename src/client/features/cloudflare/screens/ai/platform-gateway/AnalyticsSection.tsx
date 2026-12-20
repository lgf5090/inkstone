/**
 * AI Gateway analytics: request totals over a selectable day window.
 */
import { useEffect, useState } from 'react'
import { LoadingBlock } from '../../../../../components/feedback'
import { SelectMenu } from '../../../../../components/select-menu'
import { aiGatewayPlatformApi, type PlatformAnalytics } from '../../../api/ai-gateway-platform'
import { useCfT } from '../../../i18n'
import { AiEmpty, AiError, AiPanel } from '../AiPanel'
import { number, permissionText } from './shared'

export function AnalyticsSection({ accountId, gatewayId }: { accountId: string; gatewayId: string }) {
  const t = useCfT()
  const [days, setDays] = useState(7)
  const [analytics, setAnalytics] = useState<PlatformAnalytics | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    let cancelled = false
    setLoading(true)
    aiGatewayPlatformApi.analytics(accountId, gatewayId, days)
      .then((body) => { if (!cancelled) { setAnalytics(body); setError(null) } })
      .catch((reason: unknown) => {
        if (cancelled) return
        setAnalytics(null)
        setError(permissionText(reason, t('cloudflare.ai_platform.plan_unsupported')))
      })
      .finally(() => { if (!cancelled) setLoading(false) })
    return () => { cancelled = true }
  }, [accountId, gatewayId, days, t])

  const rangeOptions = [
    { value: '1', label: t('cloudflare.ai_platform.analytics_1d') },
    { value: '7', label: t('cloudflare.ai_platform.analytics_7d') },
    { value: '30', label: t('cloudflare.ai_platform.analytics_30d') },
  ]
  const max = Math.max(1, ...(analytics?.series.map((point) => point.requests) ?? [0]))

  return (
    <AiPanel
      title={t('cloudflare.ai_platform.section_analytics')}
      actions={<SelectMenu label={t('cloudflare.ai_platform.analytics_range')} value={String(days)} options={rangeOptions} onChange={(value) => setDays(Number(value))} width={160} />}
      bodyClassName="space-y-3"
    >
      {loading ? <LoadingBlock label={t('cloudflare.ai_platform.loading')} /> : null}
      {error ? <AiError message={error} /> : null}
      {!loading && !error && analytics ? (
        <>
          <div className="grid gap-2 sm:grid-cols-2 xl:grid-cols-4">
            <div className="rounded-[var(--r-md)] border border-[var(--border-subtle)] p-2.5">
              <p className="text-[length:var(--text-11)] text-[var(--text-tertiary)]">{t('cloudflare.ai_platform.analytics_requests')}</p>
              <p className="mt-0.5 text-[length:var(--text-16)] font-semibold text-[var(--text-primary)]">{number(analytics.requests)}</p>
            </div>
            <div className="rounded-[var(--r-md)] border border-[var(--border-subtle)] p-2.5">
              <p className="text-[length:var(--text-11)] text-[var(--text-tertiary)]">{t('cloudflare.ai_platform.analytics_errors')}</p>
              <p className="mt-0.5 text-[length:var(--text-16)] font-semibold text-[var(--text-primary)]">{number(analytics.errors)}</p>
            </div>
            <div className="rounded-[var(--r-md)] border border-[var(--border-subtle)] p-2.5">
              <p className="text-[length:var(--text-11)] text-[var(--text-tertiary)]">{t('cloudflare.ai_platform.analytics_cost')}</p>
              <p className="mt-0.5 text-[length:var(--text-16)] font-semibold text-[var(--text-primary)]">{analytics.cost}</p>
            </div>
            <div className="rounded-[var(--r-md)] border border-[var(--border-subtle)] p-2.5">
              <p className="text-[length:var(--text-11)] text-[var(--text-tertiary)]">{t('cloudflare.ai_platform.analytics_cached')}</p>
              <p className="mt-0.5 text-[length:var(--text-16)] font-semibold text-[var(--text-primary)]">{number(analytics.cachedTokensIn + analytics.cachedTokensOut)}</p>
            </div>
          </div>
          {analytics.series.length === 0 ? (
            <AiEmpty>
              {t('cloudflare.ai_platform.analytics_empty')} {t('cloudflare.ai_platform.analytics_empty_hint')}
            </AiEmpty>
          ) : (
            <div role="img" aria-label={t('cloudflare.ai_platform.analytics_requests')} className="space-y-1">
              {analytics.series.slice(-24).map((point) => (
                <div key={point.label} className="flex items-center gap-2">
                  <span className="w-32 shrink-0 truncate text-[length:var(--text-10-5)] text-[var(--text-quaternary)]">{point.label}</span>
                  <span className="h-2 min-w-0 flex-1 rounded-full bg-[var(--bg-sunken)]">
                    <span className="block h-full rounded-full bg-[var(--accent)]" style={{ width: `${Math.round((point.requests / max) * 100)}%` }} />
                  </span>
                  <span className="w-12 shrink-0 text-right text-[length:var(--text-10-5)] text-[var(--text-tertiary)]">{number(point.requests)}</span>
                </div>
              ))}
            </div>
          )}
        </>
      ) : null}
    </AiPanel>
  )
}
