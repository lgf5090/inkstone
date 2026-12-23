/**
 * The ledger of measurements.
 *
 * Rows are what the server kept, not what this tab remembers: a run survives a reload, a browser and
 * a device. The summary above the list is counted server-side over the whole filtered ledger rather
 * than the page on screen, so "average" means every matching run, not the last thirty. Paging follows
 * the server's cursor so a row arriving between two pages cannot shift or duplicate the boundary.
 */
import { useEffect, useMemo, useState } from 'react'
import { Trash2 } from 'lucide-react'
import type { ChartConfiguration } from 'chart.js'
import type {
  NetworkPanelHistory,
  NetworkPanelRun,
  NetworkPanelRunSummary,
  TransferDirection,
} from '@shared/tools/network-panel/types'
import type { MessageKey } from '@shared/locales/en-US'
import { NETWORK_PANEL_LIMITS, type StopReason } from '@shared/tools/network-panel/types'
import { formatBytes, formatDuration, formatSpeed } from '@shared/tools/network-panel/engine'
import { Button, IconButton, SectionLabel } from '../../../components/primitives'
import { LoadingBlock } from '../../../components/feedback'
import { Segmented } from '../../../components/form'
import { SelectMenu } from '../../../components/select-menu'
import { Tooltip, confirm } from '../../../components/overlay'
import { ChartCanvas, withAlpha, type ChartColors } from '../../../components/chart-canvas'
import { cn } from '../../../lib/cn'
import { getLocale, t } from '../../../lib/i18n'
import { useUi } from '../../../store/ui'
import { networkPanelApi } from './api'

const PAGE_SIZE = NETWORK_PANEL_LIMITS.runPageDefault

type DirectionFilter = 'all' | TransferDirection

const REASON_KEY: Record<StopReason, MessageKey> = {
  manual: 'tools.network_panel.reason.manual',
  data_cap: 'tools.network_panel.reason.data_cap',
  hidden: 'tools.network_panel.reason.hidden',
  duration: 'tools.network_panel.reason.duration',
  failed: 'tools.network_panel.reason.failed',
}

const CSV_COLUMNS = [
  'created_at',
  'node_label',
  'node_url',
  'direction',
  'bytes_used',
  'avg_speed_bps',
  'duration_ms',
  'threads',
  'stop_reason',
  'latency_ms',
  'jitter_ms',
  'loaded_latency_ms',
  'quality_score',
] as const

/** Spreadsheet cells that begin with a formula trigger are prefixed so Excel treats them as text. */
function csvCell(value: string | number | null | undefined): string {
  let text = value === null || value === undefined ? '' : String(value)
  if (/^[=+\-@\t\r]/.test(text)) text = `'${text}`
  if (/[",\n\r]/.test(text)) text = `"${text.replace(/"/g, '""')}"`
  return text
}

function downloadFile(filename: string, blob: Blob): void {
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.download = filename
  link.href = url
  document.body.appendChild(link)
  link.click()
  link.remove()
  window.setTimeout(() => URL.revokeObjectURL(url), 1000)
}

export function HistoryView() {
  const [history, setHistory] = useState<NetworkPanelHistory | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState(false)
  const [busy, setBusy] = useState(false)
  const [reload, setReload] = useState(0)
  const [directionFilter, setDirectionFilter] = useState<DirectionFilter>('all')
  const [nodeFilter, setNodeFilter] = useState('all')
  const [knownNodes, setKnownNodes] = useState<string[]>([])

  const directionOptions = useMemo(
    () => [
      { value: 'all' as DirectionFilter, label: t('tools.network_panel.history.filter_all') },
      { value: 'download' as DirectionFilter, label: t('tools.network_panel.direction.download') },
      { value: 'upload' as DirectionFilter, label: t('tools.network_panel.direction.upload') },
    ],
    [],
  )

  const nodeOptions = useMemo(
    () => [
      { value: 'all', label: t('tools.network_panel.history.filter_all') },
      ...knownNodes.map((label) => ({ value: label, label })),
    ],
    [knownNodes],
  )

  const mergeKnownNodes = (items: NetworkPanelRun[]) => {
    if (items.length === 0) return
    setKnownNodes((current) => {
      const merged = new Set(current)
      for (const item of items) merged.add(item.node_label)
      return merged.size === current.length ? current : [...merged]
    })
  }

  useEffect(() => {
    let cancelled = false
    setLoading(true)
    setError(false)
    const query = {
      ...(directionFilter !== 'all' ? { direction: directionFilter } : {}),
      ...(nodeFilter !== 'all' ? { node: nodeFilter } : {}),
    }
    networkPanelApi.listRuns(PAGE_SIZE, 0, query)
      .then((value) => {
        if (cancelled) return
        setHistory(value)
        mergeKnownNodes(value.items)
      })
      .catch(() => { if (!cancelled) setError(true) })
      .finally(() => { if (!cancelled) setLoading(false) })
    return () => { cancelled = true }
  }, [reload, directionFilter, nodeFilter])

  const loadMore = async () => {
    if (!history || busy || !history.next_cursor) return
    setBusy(true)
    try {
      const next = await networkPanelApi.listRuns(PAGE_SIZE, 0, {
        cursor: history.next_cursor,
        ...(directionFilter !== 'all' ? { direction: directionFilter } : {}),
        ...(nodeFilter !== 'all' ? { node: nodeFilter } : {}),
      })
      setHistory((current) => current
        ? { ...next, items: [...current.items, ...next.items] }
        : next)
      mergeKnownNodes(next.items)
    } catch {
      useUi.getState().toast({ title: t('tools.network_panel.history.load_failed'), tone: 'danger' })
    } finally {
      setBusy(false)
    }
  }

  const removeRun = async (run: NetworkPanelRun) => {
    const answer = await confirm({
      title: t('tools.network_panel.history.delete_confirm'),
      description: `${new Date(run.created_at * 1000).toLocaleString(getLocale())} · ${run.node_label}`,
      confirmLabel: t('common.delete'),
      cancelLabel: t('common.cancel'),
      tone: 'danger',
    })
    if (!answer) return
    try {
      const result = await networkPanelApi.deleteRun(run.id)
      setHistory((current) => current
        ? {
            ...current,
            items: current.items.filter((item) => item.id !== run.id),
            total: Math.max(0, current.total - 1),
            summary: result.summary,
          }
        : current)
      useUi.getState().toast({ title: t('tools.network_panel.history.deleted'), tone: 'success' })
    } catch {
      useUi.getState().toast({ title: t('tools.network_panel.history.delete_failed'), tone: 'danger' })
    }
  }

  const clearAll = async () => {
    const answer = await confirm({
      title: t('tools.network_panel.history.clear_confirm'),
      confirmLabel: t('common.delete'),
      cancelLabel: t('common.cancel'),
      tone: 'danger',
    })
    if (!answer) return
    try {
      const result = await networkPanelApi.clearRuns()
      setHistory((current) => current
        ? { items: [], total: 0, summary: emptySummary(), next_cursor: null }
        : current)
      useUi.getState().toast({
        title: t('tools.network_panel.history.cleared', { count: result.removed }),
        tone: 'success',
      })
    } catch {
      useUi.getState().toast({ title: t('tools.network_panel.history.clear_failed'), tone: 'danger' })
    }
  }

  const exportCsv = () => {
    if (!history || history.items.length === 0) return
    const lines = [CSV_COLUMNS.join(',')]
    for (const run of history.items) {
      lines.push(CSV_COLUMNS.map((column) => csvCell(run[column])).join(','))
    }
    downloadFile(
      `network-panel-history-${Date.now()}.csv`,
      new Blob([`\ufeff${lines.join('\r\n')}`], { type: 'text/csv;charset=utf-8' }),
    )
  }

  const exportJson = () => {
    if (!history || history.items.length === 0) return
    const payload = { exported_at: new Date().toISOString(), items: history.items }
    downloadFile(
      `network-panel-history-${Date.now()}.json`,
      new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json;charset=utf-8' }),
    )
  }

  const trendItems = useMemo(() => {
    const items = history?.items ?? []
    return [...items].sort((left, right) => left.created_at - right.created_at)
  }, [history?.items])

  const trendBuild = useMemo(() => {
    const labels = trendItems.map((run) => new Date(run.created_at * 1000).toLocaleString(getLocale()))
    const values = trendItems.map((run) => run.avg_speed_bps)
    return (colors: ChartColors): ChartConfiguration<'line'> => ({
      type: 'line' as const,
      data: {
        labels,
        datasets: [{
          label: t('tools.network_panel.chart.series'),
          data: values,
          borderColor: colors.palette[0],
          backgroundColor: withAlpha(colors.palette[0], 0.14),
          borderWidth: 1.5,
          pointRadius: 0,
          fill: true,
          tension: 0.25,
        }],
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        animation: false,
        plugins: {
          legend: { display: false },
          tooltip: { callbacks: { label: (item) => formatSpeed(Number(item.parsed.y ?? 0)) } },
        },
        scales: {
          x: { ticks: { maxTicksLimit: 6, color: colors.text }, grid: { color: colors.grid } },
          y: {
            beginAtZero: true,
            ticks: { color: colors.text, callback: (value: string | number) => formatSpeed(Number(value)) },
            grid: { color: colors.grid },
          },
        },
      },
    })
  }, [trendItems])

  const trendPeak = useMemo(() => trendItems.reduce((peak, run) => Math.max(peak, run.avg_speed_bps), 0), [trendItems])
  const trendLast = trendItems.length > 0 ? trendItems[trendItems.length - 1]!.avg_speed_bps : 0
  const trending = trendItems.length >= 2

  return (
    <div className="flex h-full min-h-0 w-full flex-col gap-3 overflow-y-auto p-3 sm:p-4">
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <h2 className="text-[length:var(--text-16)] font-semibold text-[var(--text-primary)]">
            {t('tools.network_panel.history.title')}
          </h2>
          <p className="mt-1 text-[length:var(--text-12)] text-[var(--text-tertiary)]">
            {t('tools.network_panel.history.desc')}
          </p>
        </div>
        <div className="flex shrink-0 flex-wrap items-center gap-1.5">
          <Button
            size="sm"
            variant="secondary"
            onClick={() => setReload((value) => value + 1)}
            disabled={loading}
          >
            {t('common.refresh')}
          </Button>
          <Button
            size="sm"
            variant="secondary"
            disabled={!history || history.items.length === 0}
            onClick={exportCsv}
          >
            {t('tools.network_panel.history.export_csv')}
          </Button>
          <Button
            size="sm"
            variant="secondary"
            disabled={!history || history.items.length === 0}
            onClick={exportJson}
          >
            {t('tools.network_panel.history.export_json')}
          </Button>
          <Button
            size="sm"
            variant="danger"
            icon={<Trash2 size={13} />}
            disabled={!history || history.total === 0}
            onClick={() => { void clearAll() }}
          >
            {t('tools.network_panel.history.clear')}
          </Button>
        </div>
      </header>

      <section className="flex flex-wrap items-center gap-3 rounded-[var(--r-md)] border border-[var(--border-subtle)] bg-[var(--bg-sunken)] p-3">
        <div className="min-w-0 space-y-1">
          <SectionLabel>{t('tools.network_panel.history.filter_direction')}</SectionLabel>
          <Segmented
            label={t('tools.network_panel.history.filter_direction')}
            size="sm"
            value={directionFilter}
            options={directionOptions}
            onChange={setDirectionFilter}
          />
        </div>
        <div className="min-w-0 space-y-1">
          <SectionLabel>{t('tools.network_panel.history.filter_node')}</SectionLabel>
          <SelectMenu
            label={t('tools.network_panel.history.filter_node')}
            size="sm"
            value={nodeFilter}
            options={nodeOptions}
            onChange={setNodeFilter}
          />
        </div>
      </section>

      {loading ? (
        <div className="rounded-[var(--r-md)] border border-[var(--border-subtle)]">
          <LoadingBlock label={t('tools.network_panel.history.loading')} />
        </div>
      ) : error || !history ? (
        <div role="alert" className="rounded-[var(--r-md)] border border-[var(--danger)]/40 bg-[var(--danger)]/10 p-4 text-[length:var(--text-12)] text-[var(--danger)]">
          <p>{t('tools.network_panel.history.load_failed')}</p>
          <Button size="sm" variant="secondary" className="mt-2" onClick={() => setReload((value) => value + 1)}>
            {t('common.retry')}
          </Button>
        </div>
      ) : history.total === 0 ? (
        <p className="rounded-[var(--r-md)] border border-dashed border-[var(--border-default)] bg-[var(--bg-sunken)] p-8 text-center text-[length:var(--text-12)] text-[var(--text-tertiary)]">
          {directionFilter !== 'all' || nodeFilter !== 'all'
            ? t('tools.network_panel.history.empty_filtered')
            : t('tools.network_panel.history.empty')}
        </p>
      ) : (
        <>
          <section className="grid grid-cols-2 gap-2 lg:grid-cols-4">
            <SummaryCell label={t('tools.network_panel.history.summary_count')} value={String(history.summary.count)} />
            <SummaryCell label={t('tools.network_panel.history.summary_bytes')} value={formatBytes(history.summary.bytes)} />
            <SummaryCell label={t('tools.network_panel.history.summary_best')} value={formatSpeed(history.summary.best_speed_bps)} />
            <SummaryCell label={t('tools.network_panel.history.summary_average')} value={formatSpeed(history.summary.avg_speed_bps)} />
          </section>

          {trending && (
            <section className="rounded-[var(--r-md)] border border-[var(--border-subtle)] bg-[var(--bg-sunken)] p-3">
              <h3 className="mb-2 text-[length:var(--text-12)] font-semibold text-[var(--text-primary)]">
                {t('tools.network_panel.history.trend_title')}
              </h3>
              <ChartCanvas
                height="h-[180px]"
                structureKey="network-panel-history"
                label={t('tools.network_panel.history.trend_label', {
                  last: formatSpeed(trendLast),
                  peak: formatSpeed(trendPeak),
                })}
                build={trendBuild}
              />
            </section>
          )}

          <ul className="space-y-1.5">
            {history.items.map((run) => {
              /**
               * Rows written before the thread count was clamped can carry `threads = 0`, which is also
               * the signature of the old global failure streak ending a run that was still moving bytes.
               * Their stored reason stays untouched, but the badge says the run was interrupted rather
               * than claiming a failure the current engine no longer produces.
               */
              const legacyFailure = run.stop_reason === 'failed' && run.threads < 1
              const upload = run.direction === 'upload'
              return (
              <li
                key={run.id}
                className="rounded-[var(--r-md)] border border-[var(--border-subtle)] bg-[var(--bg-sunken)] p-2.5"
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0 flex-1" title={run.node_url}>
                    <span className="block truncate text-[length:var(--text-13)] font-medium text-[var(--text-primary)]">
                      {run.node_label}
                    </span>
                    <span className="block truncate text-[length:var(--text-11)] text-[var(--text-quaternary)]">
                      {run.node_url}
                    </span>
                  </div>
                  <Tooltip label={t('tools.network_panel.history.delete')} side="left">
                    <IconButton
                      label={t('tools.network_panel.history.delete')}
                      size="sm"
                      onClick={() => { void removeRun(run) }}
                    >
                      <Trash2 size={13} />
                    </IconButton>
                  </Tooltip>
                </div>
                <div className="mt-1.5 flex flex-wrap items-center gap-x-4 gap-y-1 text-[length:var(--text-11)] text-[var(--text-tertiary)]">
                  <span className="tabular-nums">{new Date(run.created_at * 1000).toLocaleString(getLocale())}</span>
                  <span
                    className={cn(
                      'rounded-full border px-1.5 py-0.5',
                      upload
                        ? 'border-[var(--accent)]/35 text-[var(--accent)]'
                        : 'border-[var(--border-subtle)] text-[var(--text-quaternary)]',
                    )}
                  >
                    {upload
                      ? t('tools.network_panel.direction.upload')
                      : t('tools.network_panel.direction.download')}
                  </span>
                  <span>{formatBytes(run.bytes_used)}</span>
                  <span>{formatSpeed(run.avg_speed_bps)}</span>
                  <span>{formatDuration(run.duration_ms)}</span>
                  <span>{run.threads > 0
                    ? t('tools.network_panel.history.threads_value', { count: run.threads })
                    : t('tools.network_panel.history.threads_unknown')}</span>
                  {run.latency_ms > 0 && (
                    <span className="tabular-nums">
                      {t('tools.network_panel.metric.latency')} {t('tools.network_panel.history.ms_value', { value: Math.round(run.latency_ms) })}
                    </span>
                  )}
                  {run.jitter_ms > 0 && (
                    <span className="tabular-nums">
                      {t('tools.network_panel.metric.jitter')} {t('tools.network_panel.history.ms_value', { value: Math.round(run.jitter_ms * 10) / 10 })}
                    </span>
                  )}
                  {run.quality_score > 0 && (
                    <span className="tabular-nums">
                      {t('tools.network_panel.metric.quality')} {run.quality_score}
                    </span>
                  )}
                  <span
                    className={cn(
                      'rounded-full border px-1.5 py-0.5',
                      legacyFailure
                        ? 'border-[var(--warning)]/35 text-[var(--warning)]'
                        : run.stop_reason === 'failed'
                          ? 'border-[var(--danger)]/35 text-[var(--danger)]'
                          : run.stop_reason === 'data_cap'
                            ? 'border-[var(--warning)]/35 text-[var(--warning)]'
                            : run.stop_reason === 'duration'
                              ? 'border-[var(--accent)]/35 text-[var(--accent)]'
                              : 'border-[var(--border-subtle)] text-[var(--text-quaternary)]',
                    )}
                  >
                    {legacyFailure
                      ? t('tools.network_panel.history.legacy_failed')
                      : t(REASON_KEY[run.stop_reason])}
                  </span>
                </div>
              </li>
              )
            })}
          </ul>

          {history.next_cursor && (
            <Button
              variant="secondary"
              size="sm"
              block
              loading={busy}
              onClick={() => { void loadMore() }}
            >
              {t('tools.network_panel.history.load_more')}
            </Button>
          )}
        </>
      )}
    </div>
  )
}

function SummaryCell({ label, value }: { label: string; value: string }) {
  return (
    <div className="min-w-0 rounded-[var(--r-md)] border border-[var(--border-subtle)] bg-[var(--bg-sunken)] p-2.5">
      <SectionLabel>{label}</SectionLabel>
      <p className="mt-0.5 truncate text-[length:var(--text-16)] font-semibold tabular-nums text-[var(--text-primary)]">
        {value}
      </p>
    </div>
  )
}

function emptySummary(): NetworkPanelRunSummary {
  return { count: 0, bytes: 0, best_speed_bps: 0, avg_speed_bps: 0 }
}