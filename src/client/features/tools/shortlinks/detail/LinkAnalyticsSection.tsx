import { useMemo } from 'react'
import type { ChartConfiguration } from 'chart.js'
import { ChartCanvas, withAlpha, type ChartColors } from '../../../../components/chart-canvas'
import { Button } from '../../../../components/primitives'
import { t, type MessageKey } from '../../../../lib/i18n'
import { countryFlag, countryName } from '@shared/country'
import type { ClickStats, HeatmapData, TimelineData } from '@shared/tools/shortlinks/types'
import { useShortlinksStore } from '../store'

const WEEKDAY_KEYS: readonly MessageKey[] = [
  'tools.shortlinks.detail.heatmap_weekday_0',
  'tools.shortlinks.detail.heatmap_weekday_1',
  'tools.shortlinks.detail.heatmap_weekday_2',
  'tools.shortlinks.detail.heatmap_weekday_3',
  'tools.shortlinks.detail.heatmap_weekday_4',
  'tools.shortlinks.detail.heatmap_weekday_5',
  'tools.shortlinks.detail.heatmap_weekday_6',
]

function share(count: number, total: number): number {
  return total > 0 ? Math.min(100, Math.round((count / total) * 100)) : 0
}

function BreakdownCard({
  title,
  dimension,
  items,
  total,
  renderName,
}: {
  title: string
  dimension: string
  items: { name: string; count: number }[]
  total: number
  renderName?: (name: string) => React.ReactNode
}) {
  const openBreakdown = useShortlinksStore((s) => s.openBreakdown)
  return (
    <div className="rounded-[var(--r-lg)] border border-[var(--border-subtle)] bg-[var(--bg-sunken)] p-5">
      <div className="flex items-center justify-between mb-3">
        <h3 className="text-[length:var(--text-13)] font-semibold text-[var(--text-primary)]">{title}</h3>
        <Button
          variant="ghost"
          size="sm"
          onClick={() => void openBreakdown(dimension)}
          className="text-[length:var(--text-11)] h-6 px-1.5 text-[var(--accent)]"
        >
          {t('tools.shortlinks.detail.view_all')}
        </Button>
      </div>
      {items.length === 0 ? (
        <div className="py-8 text-center text-[var(--text-tertiary)] text-[length:var(--text-12)]">
          {t('tools.shortlinks.dashboard.no_data')}
        </div>
      ) : (
        <div className="space-y-2">
          {items.map((item) => (
            <div key={item.name} className="flex items-center justify-between text-[length:var(--text-12)]">
              <span className="flex items-center gap-1.5 truncate font-medium text-[var(--text-primary)] max-w-[70%]">
                {renderName ? renderName(item.name) : item.name}
              </span>
              <span className="font-mono text-[var(--text-secondary)] text-[length:var(--text-11)]">
                {item.count.toLocaleString()} ({share(item.count, total)}%)
              </span>
            </div>
          ))}
        </div>
      )}
    </div>
  )
}

interface LinkAnalyticsSectionProps {
  stats: ClickStats | null
  timeline: TimelineData | null
  heatmap: HeatmapData | null
  loading: boolean
}

export function LinkAnalyticsSection({ stats, timeline, heatmap, loading }: LinkAnalyticsSectionProps) {
  const chartBuilder = useMemo(() => {
    if (!timeline) return null
    const labels = timeline.buckets.map((b) => b.label)
    const values = timeline.buckets.map((b) => b.count)
    if (labels.length === 0) return null

    return (colors: ChartColors): ChartConfiguration<'line'> => ({
      type: 'line',
      data: {
        labels,
        datasets: [
          {
            label: t('tools.shortlinks.links.clicks'),
            data: values,
            borderColor: colors.palette[0] ?? colors.text,
            backgroundColor: withAlpha(colors.palette[0] ?? colors.text, 0.15),
            fill: true,
            tension: 0.35,
            borderWidth: 2,
            pointRadius: labels.length > 20 ? 0 : 3,
            pointHoverRadius: 5,
          },
        ],
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        plugins: {
          legend: { display: false },
          tooltip: {
            mode: 'index',
            intersect: false,
            backgroundColor: colors.grid,
            titleColor: colors.text,
            bodyColor: colors.text,
          },
        },
        scales: {
          x: {
            grid: { display: false },
            ticks: { color: colors.text, maxTicksLimit: 7, font: { size: 11 } },
          },
          y: {
            beginAtZero: true,
            grid: { color: colors.grid },
            ticks: { color: colors.text, precision: 0, font: { size: 11 } },
          },
        },
      },
    })
  }, [timeline])

  const total = stats?.total_clicks ?? 0

  return (
    <>
      <div className="rounded-[var(--r-lg)] border border-[var(--border-subtle)] bg-[var(--bg-sunken)] p-5">
        <h3 className="text-[length:var(--text-13)] font-semibold text-[var(--text-primary)] mb-4">
          {t('tools.shortlinks.dashboard.click_trends')}
        </h3>
        <div className="h-60 w-full relative">
          {chartBuilder ? (
            <ChartCanvas<'line'>
              height="h-60"
              label={t('tools.shortlinks.dashboard.click_trends')}
              build={chartBuilder}
            />
          ) : (
            <div className="h-full flex items-center justify-center text-[var(--text-tertiary)] text-[length:var(--text-13)]">
              {loading ? t('common.loading') : t('tools.shortlinks.dashboard.no_data')}
            </div>
          )}
        </div>
      </div>

      <div className="rounded-[var(--r-lg)] border border-[var(--border-subtle)] bg-[var(--bg-sunken)] p-5">
        <h3 className="text-[length:var(--text-13)] font-semibold text-[var(--text-primary)] mb-4">
          {t('tools.shortlinks.detail.heatmap_title')}
        </h3>
        {!heatmap || heatmap.cells.every((cell) => cell.count === 0) ? (
          <div className="py-8 text-center text-[var(--text-tertiary)] text-[length:var(--text-12)]">
            {loading ? t('common.loading') : t('tools.shortlinks.dashboard.no_data')}
          </div>
        ) : (
          <div className="overflow-x-auto">
            <div className="grid grid-cols-[auto_repeat(24,minmax(10px,1fr))] gap-1 min-w-[520px]">
              <span />
              {Array.from({ length: 24 }, (_, hour) => (
                <span key={`h-${hour}`} className="text-center font-mono text-[length:var(--text-10)] text-[var(--text-tertiary)]">
                  {hour}
                </span>
              ))}
              {[1, 2, 3, 4, 5, 6, 0].map((weekday) => (
                <div key={`w-${weekday}`} className="contents">
                  <span className="pr-2 text-[length:var(--text-10)] text-[var(--text-secondary)]">
                    {t(WEEKDAY_KEYS[weekday])}
                  </span>
                  {heatmap.cells
                    .filter((cell) => cell.weekday === weekday)
                    .sort((a, b) => a.hour - b.hour)
                    .map((cell) => {
                      const label = t('tools.shortlinks.detail.heatmap_cell', {
                        weekday: t(WEEKDAY_KEYS[weekday]),
                        hour: cell.hour,
                        count: cell.count,
                      })
                      return (
                        <span
                          key={`${weekday}-${cell.hour}`}
                          role="img"
                          tabIndex={0}
                          aria-label={label}
                          title={label}
                          className="block h-3.5 rounded-[2px] focus:outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent)]"
                          style={{
                            backgroundColor:
                              cell.count > 0
                                ? `color-mix(in srgb, var(--accent) ${Math.max(12, Math.round((cell.count / heatmap.max) * 100))}%, transparent)`
                                : 'var(--bg-inset)',
                          }}
                        />
                      )
                    })}
                </div>
              ))}
            </div>
          </div>
        )}
      </div>

      <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
        <BreakdownCard
          title={t('tools.shortlinks.detail.countries')}
          dimension="countries"
          items={(stats?.countries ?? []).slice(0, 6)}
          total={total}
          renderName={(name) => (
            <>
              <span>{countryFlag(name)}</span>
              <span>{countryName(name)}</span>
            </>
          )}
        />
        <BreakdownCard
          title={t('tools.shortlinks.detail.referrers')}
          dimension="referrer_hosts"
          items={(stats?.referrer_hosts ?? []).slice(0, 6)}
          total={total}
          renderName={(name) => name || t('tools.shortlinks.detail.direct')}
        />
        <BreakdownCard
          title={t('tools.shortlinks.detail.devices')}
          dimension="devices"
          items={stats?.devices ?? []}
          total={total}
          renderName={(name) => <span className="capitalize">{name}</span>}
        />
        <BreakdownCard
          title={t('tools.shortlinks.detail.operating_systems')}
          dimension="operating_systems"
          items={(stats?.operating_systems ?? []).slice(0, 6)}
          total={total}
        />
        <BreakdownCard
          title={t('tools.shortlinks.detail.browsers')}
          dimension="browsers"
          items={(stats?.browsers ?? []).slice(0, 6)}
          total={total}
        />
      </div>
    </>
  )
}