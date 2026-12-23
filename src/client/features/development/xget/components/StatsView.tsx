import { useEffect, useMemo, useRef, useState } from 'react'
import { Activity, BarChart3, CalendarDays, Database, Download, Gauge, Layers, PieChart, Trash2, TrendingUp } from 'lucide-react'
import type { ChartConfiguration } from 'chart.js'
import type { MessageKey } from '@shared/locales/en-US'
import { XGET_PLATFORM_BY_KEY } from '@shared/development/xget/catalog'
import { XGET_CATEGORIES, type XgetCategory, type XgetStatsRange, type XgetStatsSummary } from '@shared/development/xget/types'
import { t, getLocale } from '../../../../lib/i18n'
import { cn } from '../../../../lib/cn'
import { useThemeDark } from '../../../../lib/hooks'
import { useUiStore } from '../../../../lib/ui-store'
import { chartIdentityPalette } from '../../../../lib/markdown/chart/accent'
import { Button, buttonClass } from '../../../../components/primitives'
import { Segmented } from '../../../../components/form'
import { Empty, LoadingBlock } from '../../../../components/feedback'
import { confirm } from '../../../../components/overlay'
import { ChartCanvas, type ChartColors } from '../../../../components/chart-canvas'
import { xgetApi, describeXgetError } from '../api'
import { CATEGORY_LABEL_KEYS, CATEGORY_ORDER } from '../lib/category'
import { xgetTooltipOptions } from '../lib/chart-options'
import { PlatformIcon } from './PlatformIcon'

type RangeKey = '7' | '30' | 'all'

const RANGE_OPTIONS: { value: RangeKey; label: MessageKey }[] = [
  { value: '7', label: 'development.xget.stats.range7' },
  { value: '30', label: 'development.xget.stats.range30' },
  { value: 'all', label: 'development.xget.stats.range_all' },
]

function formatNumber(value: number): string {
  return value.toLocaleString(getLocale())
}

function DataTable({
  caption,
  headers,
  rows,
}: {
  caption: string
  headers: string[]
  rows: string[][]
}) {
  return (
    <div className="sr-only">
      <table>
        <caption>{caption}</caption>
        <thead>
          <tr>
            {headers.map((header) => (
              <th key={header} scope="col">
                {header}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr key={row[0]}>
              {row.map((cell, index) => (
                <td key={`${row[0]}-${index}`}>{cell}</td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

type CategoryFilter = XgetCategory | 'all'

export function StatsView({
  onBrowsePlatforms,
  canManage = false,
}: {
  onBrowsePlatforms?: () => void
  canManage?: boolean
} = {}) {
  const dark = useThemeDark()
  const locale = getLocale()
  const identities = useMemo(() => chartIdentityPalette(dark), [dark])
  const [range, setRange] = useState<XgetStatsRange>(7)
  const [category, setCategory] = useState<CategoryFilter>('all')
  const [summary, setSummary] = useState<XgetStatsSummary | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [clearing, setClearing] = useState(false)
  const requestId = useRef(0)

  async function fetchStats(next: XgetStatsRange, nextCategory: CategoryFilter): Promise<void> {
    const id = ++requestId.current
    setLoading(true)
    setError(null)
    try {
      const stats = await xgetApi.getStats(next, nextCategory)
      if (id === requestId.current) setSummary(stats)
    } catch (cause) {
      if (id === requestId.current) setError(describeXgetError(cause))
    } finally {
      if (id === requestId.current) setLoading(false)
    }
  }

  useEffect(() => {
    void fetchStats(7, 'all')
  }, [])

  function switchRange(next: XgetStatsRange): void {
    setRange(next)
    // The chart must never describe one range while the control says another.
    setSummary(null)
    void fetchStats(next, category)
  }

  function switchCategory(next: CategoryFilter): void {
    setCategory(next)
    setSummary(null)
    void fetchStats(range, next)
  }

  async function clearStats(): Promise<void> {
    const confirmed = await confirm({
      title: t('development.xget.stats.clear_title'),
      description: t('development.xget.stats.clear_message'),
      tone: 'danger',
      confirmLabel: t('development.xget.stats.clear'),
    })
    if (!confirmed) return
    setClearing(true)
    try {
      await xgetApi.clearStats()
      useUiStore.getState().toast(t('development.xget.stats.clear_done'), 'success')
      setSummary(null)
      await fetchStats(range, category)
    } catch (cause) {
      useUiStore.getState().toast(
        `${t('development.xget.stats.clear_failed')}: ${describeXgetError(cause)}`,
        'error',
      )
    } finally {
      setClearing(false)
    }
  }

  const categoryOptions: { value: CategoryFilter; label: string }[] = [
    { value: 'all', label: t('development.xget.stats.category_all') },
    ...XGET_CATEGORIES.map((entry) => ({ value: entry, label: t(CATEGORY_LABEL_KEYS[entry]) })),
  ]
  const exportHref = `/api/development/xget/stats/export?days=${encodeURIComponent(String(range))}&category=${encodeURIComponent(category)}`

  const kpis = [
    { label: t('development.xget.stats.total'), value: formatNumber(summary?.total ?? 0), icon: Activity },
    { label: t('development.xget.stats.today'), value: formatNumber(summary?.today ?? 0), icon: CalendarDays },
    { label: t('development.xget.stats.ok_rate'), value: `${summary?.okRate ?? 0}%`, icon: Gauge },
    { label: t('development.xget.stats.cache_hit_rate'), value: `${summary?.cache.hitRate ?? 0}%`, icon: Database },
    { label: t('development.xget.stats.platforms'), value: formatNumber(summary?.platformCount ?? 0), icon: Layers },
  ]

  const topPlatforms = (summary?.platforms ?? []).slice(0, 10)
  const maxCount = Math.max(1, ...topPlatforms.map((platform) => platform.count))
  const trend = summary?.trend ?? []
  const categoryTrend = summary?.trendByCategory ?? []
  const trendCountByDay = new Map(trend.map((point) => [point.day, point.count]))
  const unknownValues = categoryTrend.map((point) =>
    Math.max(
      0,
      (trendCountByDay.get(point.day) ?? 0) -
        XGET_CATEGORIES.reduce((sum, category) => sum + (point[category] ?? 0), 0),
    ),
  )
  const hasUnknown = unknownValues.some((value) => value > 0)
  const isEmpty = !error && !loading && summary !== null && summary.total === 0

  const trendBuild = useMemo(
    () => (colors: ChartColors): ChartConfiguration<'line'> => ({
      type: 'line',
      data: {
        labels: trend.map((point) => point.day.slice(5)),
        datasets: [
          {
            label: t('development.xget.stats.total'),
            data: trend.map((point) => point.count),
            borderColor: colors.identities[0] ?? colors.palette[0],
            backgroundColor: colors.identities[0] ?? colors.palette[0],
            pointRadius: trend.length <= 2 ? 3 : 0,
            pointHoverRadius: 3,
            borderWidth: 1.5,
            tension: 0,
            fill: false,
          },
        ],
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        animation: false,
        plugins: {
          legend: { display: false },
          tooltip: { enabled: true, ...xgetTooltipOptions(colors) },
        },
        scales: {
          x: { grid: { display: false }, ticks: { color: colors.text, maxTicksLimit: 8, font: { size: 10 } } },
          y: { beginAtZero: true, grid: { color: colors.grid }, ticks: { color: colors.text, precision: 0, font: { size: 10 } } },
        },
      },
    }),
    [trend, locale],
  )

  const visibleCategories = useMemo(
    () => (category === 'all' ? CATEGORY_ORDER : CATEGORY_ORDER.filter((entry) => entry === category)),
    [category],
  )
  const showUnknown = category === 'all' && hasUnknown

  const categoryBuild = useMemo(
    () => (colors: ChartColors): ChartConfiguration<'line'> => ({
      type: 'line',
      data: {
        labels: categoryTrend.map((point) => point.day.slice(5)),
        datasets: [
          ...visibleCategories.map((entry) => ({
            label: t(CATEGORY_LABEL_KEYS[entry]),
            data: categoryTrend.map((point) => point[entry] ?? 0),
            borderColor:
              colors.identities[CATEGORY_ORDER.indexOf(entry) % colors.identities.length] ??
              colors.palette[CATEGORY_ORDER.indexOf(entry) % colors.palette.length],
            backgroundColor:
              colors.identities[CATEGORY_ORDER.indexOf(entry) % colors.identities.length] ??
              colors.palette[CATEGORY_ORDER.indexOf(entry) % colors.palette.length],
            borderDash: CATEGORY_ORDER.indexOf(entry) % 2 === 1 ? [4, 3] : undefined,
            pointRadius: categoryTrend.length <= 2 ? 3 : 0,
            pointHoverRadius: 3,
            borderWidth: 1.5,
            tension: 0,
            fill: false,
          })),
          ...(showUnknown
            ? [{
                label: t('development.xget.stats.unknown_category'),
                data: unknownValues,
                borderColor: colors.identities[6 % colors.identities.length] ?? colors.palette[6 % colors.palette.length],
                backgroundColor: colors.identities[6 % colors.identities.length] ?? colors.palette[6 % colors.palette.length],
                borderDash: [2, 3],
                pointRadius: categoryTrend.length <= 2 ? 3 : 0,
                pointHoverRadius: 3,
                borderWidth: 1.5,
                tension: 0,
                fill: false,
              }]
            : []),
        ],
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        animation: false,
        plugins: {
          legend: { display: false },
          tooltip: { enabled: true, ...xgetTooltipOptions(colors) },
        },
        scales: {
          x: { grid: { display: false }, ticks: { color: colors.text, maxTicksLimit: 8, font: { size: 10 } } },
          y: { beginAtZero: true, grid: { color: colors.grid }, ticks: { color: colors.text, precision: 0, font: { size: 10 } } },
        },
      },
    }),
    [categoryTrend, hasUnknown, locale, showUnknown, visibleCategories],
  )

  return (
    <div className="flex flex-col gap-4" aria-busy={loading}>
      <div className="flex flex-wrap items-center gap-2">
        <div className="mr-auto flex min-w-0 items-center gap-2">
          <BarChart3 size={16} className="text-[var(--accent)]" />
          <h2 className="text-[length:var(--text-15)] font-semibold text-[var(--text-primary)]">{t('development.xget.stats.title')}</h2>
          <span className="text-[length:var(--text-12)] text-[var(--text-tertiary)]">
            {t('development.xget.stats.subtitle')}
          </span>
        </div>
        <Segmented
          value={range === 'all' ? 'all' : String(range) as RangeKey}
          options={RANGE_OPTIONS.map((option) => ({ value: option.value, label: t(option.label) }))}
          onChange={(next) => switchRange(next === 'all' ? 'all' : (Number(next) as 7 | 30))}
          size="sm"
          label={t('development.xget.stats.title')}
        />
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <Segmented
          value={category}
          options={categoryOptions}
          onChange={(next) => switchCategory(next)}
          size="sm"
          label={t('development.xget.stats.filter_category')}
          className="mr-auto"
        />
        <a
          href={exportHref}
          download
          className={buttonClass({ variant: 'secondary', size: 'sm', className: 'text-[length:var(--text-12)]' })}
        >
          <Download size={13} />
          <span>{t('development.xget.stats.export')}</span>
        </a>
        {canManage && (
          <Button
            variant="secondary"
            size="sm"
            icon={<Trash2 size={13} />}
            loading={clearing}
            disabled={clearing}
            onClick={() => void clearStats()}
            className="text-[length:var(--text-12)]"
          >
            {t('development.xget.stats.clear')}
          </Button>
        )}
      </div>

      {error ? (
        <div className="flex flex-col items-center gap-3 rounded-[var(--r-lg)] border border-[var(--border-subtle)] bg-[var(--bg-sunken)] px-4 py-10 text-center">
          <p role="alert" className="text-[length:var(--text-13)] text-[var(--danger)]">{error ?? t('development.xget.stats.load_failed')}</p>
          <Button variant="secondary" size="sm" onClick={() => void fetchStats(range, category)}>
            {t('development.xget.common.retry')}
          </Button>
        </div>
      ) : loading && !summary ? (
        <LoadingBlock />
      ) : isEmpty ? (
        <section className="rounded-[var(--r-lg)] border border-[var(--border-subtle)] bg-[var(--bg-sunken)]">
          <Empty
            title={t('development.xget.stats.empty')}
            description={t('development.xget.stats.empty_hint')}
            action={
              onBrowsePlatforms ? (
                <Button variant="secondary" size="sm" onClick={onBrowsePlatforms}>
                  {t('development.xget.stats.empty_cta')}
                </Button>
              ) : undefined
            }
          />
        </section>
      ) : (
        <>
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5">
            {kpis.map((kpi, index) => {
              const Icon = kpi.icon
              const color = identities[index % identities.length] ?? identities[0]!
              return (
                <div key={kpi.label} className="flex items-center gap-3 rounded-[var(--r-lg)] border border-[var(--border-subtle)] bg-[var(--bg-sunken)] p-4">
                  <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-[var(--r-md)]" style={{ color, backgroundColor: `color-mix(in oklab, ${color} 14%, transparent)` }}>
                    <Icon size={19} />
                  </span>
                  <span className="min-w-0">
                    <span className="block text-[length:var(--text-20)] leading-tight font-bold tabular text-[var(--text-primary)]">{kpi.value}</span>
                    <span className="mt-0.5 block truncate text-[length:var(--text-11)] text-[var(--text-tertiary)]">{kpi.label}</span>
                  </span>
                </div>
              )
            })}
          </div>

          <div className="grid gap-4 lg:grid-cols-2">
            <section className="rounded-[var(--r-lg)] border border-[var(--border-subtle)] bg-[var(--bg-sunken)]">
              <header className="flex items-center gap-2 border-b border-[var(--border-subtle)] px-4 py-2.5">
                <TrendingUp size={15} className="text-[var(--accent)]" />
                <h3 className="text-[length:var(--text-13)] font-semibold text-[var(--text-primary)]">{t('development.xget.stats.trend')}</h3>
              </header>
              <div className="p-3">
                {trend.length > 0 ? (
                  <>
                    <ChartCanvas height="h-40" label={t('development.xget.stats.chart_trend_label')} build={trendBuild} />
                    <DataTable
                      caption={t('development.xget.stats.chart_trend_label')}
                      headers={[
                        t('development.xget.stats.table_day'),
                        t('development.xget.stats.total'),
                        t('development.xget.stats.table_ok'),
                      ]}
                      rows={trend.map((point) => [
                        point.day,
                        formatNumber(point.count),
                        formatNumber(point.ok),
                      ])}
                    />
                  </>
                ) : (
                  <Empty compact title={t('development.xget.stats.empty')} description={t('development.xget.stats.empty_hint')} />
                )}
              </div>
            </section>

            <section className="rounded-[var(--r-lg)] border border-[var(--border-subtle)] bg-[var(--bg-sunken)]">
              <header className="flex items-center gap-2 border-b border-[var(--border-subtle)] px-4 py-2.5">
                <Activity size={15} className="text-[var(--accent)]" />
                <h3 className="text-[length:var(--text-13)] font-semibold text-[var(--text-primary)]">{t('development.xget.stats.top_platforms')}</h3>
              </header>
              <div className="space-y-2 p-3">
                {topPlatforms.length > 0 ? (
                  topPlatforms.map((platform, index) => {
                    const meta = XGET_PLATFORM_BY_KEY[platform.platform as keyof typeof XGET_PLATFORM_BY_KEY]
                    return (
                      <div key={platform.platform} className="flex flex-wrap items-center gap-x-2 gap-y-1 sm:flex-nowrap">
                        <span className="w-4 shrink-0 text-right font-mono text-[length:var(--text-11)] tabular text-[var(--text-tertiary)]">{index + 1}</span>
                        {meta ? (
                          <PlatformIcon platformKey={meta.key} category={meta.category} size="sm" />
                        ) : (
                          <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-[var(--r-sm)] bg-[var(--bg-raised)] text-[length:var(--text-10)] text-[var(--text-tertiary)]">?</span>
                        )}
                        <span className="min-w-[8rem] flex-1 truncate text-[length:var(--text-12)] text-[var(--text-primary)]">
                          {meta?.name ?? t('development.xget.stats.unknown_platform')}
                        </span>
                        <span className="hidden w-24 shrink-0 sm:block">
                          <span className="block h-1.5 w-full overflow-hidden rounded-full bg-[var(--bg-raised)]">
                            <span className="block h-full rounded-full" style={{ width: `${Math.round((platform.count / maxCount) * 100)}%`, backgroundColor: identities[index % identities.length] }} />
                          </span>
                        </span>
                        <span className="ml-auto shrink-0 text-right text-[length:var(--text-11)] tabular text-[var(--text-primary)] sm:ml-0 sm:w-20">
                          {formatNumber(platform.count)}
                          <span className="ml-1 text-[var(--text-tertiary)]">· {platform.pct}%</span>
                        </span>
                      </div>
                    )
                  })
                ) : (
                  <Empty compact title={t('development.xget.stats.empty')} description={t('development.xget.stats.empty_hint')} />
                )}
              </div>
            </section>
          </div>

          <section className="rounded-[var(--r-lg)] border border-[var(--border-subtle)] bg-[var(--bg-sunken)]">
            <header className="flex flex-wrap items-center gap-2 border-b border-[var(--border-subtle)] px-4 py-2.5">
              <PieChart size={15} className="text-[var(--accent)]" />
              <h3 className="text-[length:var(--text-13)] font-semibold text-[var(--text-primary)]">{t('development.xget.stats.category_trend')}</h3>
              <div className="flex flex-wrap gap-x-3 gap-y-1">
                {visibleCategories.map((entry) => (
                  <span key={entry} className="inline-flex items-center gap-1 text-[length:var(--text-10)] text-[var(--text-tertiary)]">
                    <span
                      className="h-2 w-2 rounded-full"
                      style={{
                        backgroundColor:
                          identities[CATEGORY_ORDER.indexOf(entry) % identities.length],
                      }}
                    />
                    {t(CATEGORY_LABEL_KEYS[entry])}
                  </span>
                ))}
                {showUnknown && (
                  <span className="inline-flex items-center gap-1 text-[length:var(--text-10)] text-[var(--text-tertiary)]">
                    <span className="h-2 w-2 rounded-full" style={{ backgroundColor: identities[6 % identities.length] }} />
                    {t('development.xget.stats.unknown_category')}
                  </span>
                )}
              </div>
            </header>
            <div className={cn('p-3')}>
              {categoryTrend.length > 0 ? (
                <>
                  <ChartCanvas height="h-44" label={t('development.xget.stats.chart_category_label')} build={categoryBuild} />
                  <DataTable
                    caption={t('development.xget.stats.chart_category_label')}
                    headers={[
                      t('development.xget.stats.table_day'),
                      ...visibleCategories.map((entry) => t(CATEGORY_LABEL_KEYS[entry])),
                      ...(showUnknown ? [t('development.xget.stats.unknown_category')] : []),
                    ]}
                    rows={categoryTrend.map((point, index) => [
                      point.day,
                      ...visibleCategories.map((entry) => formatNumber(point[entry] ?? 0)),
                      ...(showUnknown ? [formatNumber(unknownValues[index] ?? 0)] : []),
                    ])}
                  />
                </>
              ) : (
                <Empty compact title={t('development.xget.stats.empty')} description={t('development.xget.stats.empty_hint')} />
              )}
            </div>
          </section>
        </>
      )}
    </div>
  )
}
