/**
 * The speed screen.
 *
 * One measurement at a time, drawn as the three numbers the reference panel showed — bytes moved,
 * speed, bandwidth — plus the same controls around them: direction, duration, a node list, a thread
 * slider, two ceilings, latency readings, the live chart and the full-screen clock. Nothing here
 * invents its data: every number is read from the response stream the worker generates.
 */
import { useCallback, useMemo, useRef, useState } from 'react'
import {
  CalendarClock,
  Copy,
  Download,
  LineChart as LineChartIcon,
  Link2,
  Maximize2,
  Play,
  Settings2,
  Square,
  X,
} from 'lucide-react'
import type { MessageKey } from '@shared/locales/en-US'
import type { ChartConfiguration } from 'chart.js'
import {
  DOWNLOAD_PATH,
  DURATION_OPTIONS,
  NETWORK_PANEL_LIMITS,
  UPLOAD_PATH,
  type StopReason,
  type TransferDirection,
} from '@shared/tools/network-panel/types'
import {
  formatBandwidth,
  formatBytes,
  formatDuration,
  formatSpeed,
  predictUsage,
} from '@shared/tools/network-panel/engine'
import { qualityLabel } from '@shared/tools/network-panel/metrics'
import { Button, IconButton, SectionLabel } from '../../../components/primitives'
import { Segmented, Slider } from '../../../components/form'
import { SelectMenu } from '../../../components/select-menu'
import { Tooltip } from '../../../components/overlay'
import { ChartCanvas, withAlpha, type ChartColors } from '../../../components/chart-canvas'
import { cn } from '../../../lib/cn'
import { t } from '../../../lib/i18n'
import { useUi } from '../../../store/ui'
import { useNetworkPanelStore } from './store'
import type { SpeedEngineError } from './speed-engine'
import { CapDialog } from './components/CapDialog'
import { NodeManagerModal } from './components/NodeManagerModal'
import { MetricCard } from './components/MetricCard'
import { FullscreenScreen } from './FullscreenScreen'

const ERROR_KEY: Record<SpeedEngineError, MessageKey> = {
  fetch_failed: 'tools.network_panel.error.fetch_failed',
  empty_response: 'tools.network_panel.error.empty_response',
  http_error: 'tools.network_panel.error.http_error',
}

const REASON_KEY: Record<StopReason, MessageKey> = {
  manual: 'tools.network_panel.reason.manual',
  data_cap: 'tools.network_panel.reason.data_cap',
  hidden: 'tools.network_panel.reason.hidden',
  duration: 'tools.network_panel.reason.duration',
  failed: 'tools.network_panel.reason.failed',
}

function durationLabel(seconds: number): string {
  return seconds === 0
    ? t('tools.network_panel.duration.unlimited')
    : t('tools.network_panel.duration.seconds', { count: seconds })
}

/** Saves a canvas as a PNG on an opaque white sheet so dark-theme charts stay readable in viewers. */
function exportCanvasPng(canvas: HTMLCanvasElement): Promise<void> {
  return new Promise((resolve, reject) => {
    const sheet = document.createElement('canvas')
    sheet.width = canvas.width
    sheet.height = canvas.height
    const context = sheet.getContext('2d')
    if (!context) {
      reject(new Error('no 2d context'))
      return
    }
    context.fillStyle = '#ffffff'
    context.fillRect(0, 0, sheet.width, sheet.height)
    context.drawImage(canvas, 0, 0)
    const trigger = (href: string, temporary: boolean) => {
      const link = document.createElement('a')
      link.download = `network-panel-${Date.now()}.png`
      link.href = href
      document.body.appendChild(link)
      link.click()
      link.remove()
      if (temporary) window.setTimeout(() => URL.revokeObjectURL(href), 1000)
      resolve()
    }
    try {
      if (typeof sheet.toBlob === 'function') {
        sheet.toBlob((blob) => {
          if (blob) trigger(URL.createObjectURL(blob), true)
          else reject(new Error('no blob'))
        }, 'image/png')
      } else {
        trigger(sheet.toDataURL('image/png'), false)
      }
    } catch (error) {
      reject(error instanceof Error ? error : new Error('export failed'))
    }
  })
}

export function SpeedTestView() {
  const nodes = useNetworkPanelStore((s) => s.nodes)
  const loaded = useNetworkPanelStore((s) => s.loaded)
  const showChart = useNetworkPanelStore((s) => s.settings.showChart)
  const nodeId = useNetworkPanelStore((s) => s.settings.nodeId)
  const threads = useNetworkPanelStore((s) => s.settings.threads)
  const maxDataBytes = useNetworkPanelStore((s) => s.settings.maxDataBytes)
  const maxSpeedBps = useNetworkPanelStore((s) => s.settings.maxSpeedBps)
  const durationSec = useNetworkPanelStore((s) => s.settings.durationSec)
  const direction = useNetworkPanelStore((s) => s.settings.direction)
  const running = useNetworkPanelStore((s) => s.runtime.running)
  const bytesUsed = useNetworkPanelStore((s) => s.runtime.bytesUsed)
  const speedBps = useNetworkPanelStore((s) => s.runtime.speedBps)
  const elapsedMs = useNetworkPanelStore((s) => s.runtime.elapsedMs)
  const series = useNetworkPanelStore((s) => s.runtime.series)
  const stopReason = useNetworkPanelStore((s) => s.runtime.stopReason)
  const error = useNetworkPanelStore((s) => s.runtime.error)
  const activeLabel = useNetworkPanelStore((s) => s.runtime.activeLabel)
  const activeUrl = useNetworkPanelStore((s) => s.runtime.activeUrl)
  const latencyMs = useNetworkPanelStore((s) => s.runtime.latencyMs)
  const jitterMs = useNetworkPanelStore((s) => s.runtime.jitterMs)
  const loadedLatencyMs = useNetworkPanelStore((s) => s.runtime.loadedLatencyMs)
  const failureRate = useNetworkPanelStore((s) => s.runtime.failureRate)
  const score = useNetworkPanelStore((s) => s.runtime.qualityScore)
  const start = useNetworkPanelStore((s) => s.start)
  const stop = useNetworkPanelStore((s) => s.stop)
  const updateSettings = useNetworkPanelStore((s) => s.updateSettings)
  const setThreads = useNetworkPanelStore((s) => s.setThreads)
  const selectNode = useNetworkPanelStore((s) => s.selectNode)
  const clearError = useNetworkPanelStore((s) => s.clearError)
  const [nodesOpen, setNodesOpen] = useState(false)
  const [capKind, setCapKind] = useState<'data' | 'speed' | null>(null)
  const [fullscreen, setFullscreen] = useState(false)
  const [predictionOpen, setPredictionOpen] = useState(false)
  const closeFullscreen = useCallback(() => setFullscreen(false), [])
  const chartSection = useRef<HTMLElement>(null)

  const builtinLabel = t('tools.network_panel.node.builtin')
  const isUpload = direction === 'upload'
  const selected = nodeId !== 'builtin'
    ? nodes.find((node) => node.id === nodeId) ?? null
    : null
  const chosenUrl = isUpload ? UPLOAD_PATH : selected ? selected.url : DOWNLOAD_PATH
  const chosenLabel = isUpload ? builtinLabel : selected ? selected.label : builtinLabel
  const nodeUrl = running && activeUrl ? activeUrl : chosenUrl
  const nodeLabel = running && activeLabel ? activeLabel : chosenLabel

  const options = useMemo(
    () => [
      { value: 'builtin', label: builtinLabel },
      ...nodes.map((node) => ({ value: node.id, label: node.label })),
    ],
    [nodes, builtinLabel],
  )

  const directionOptions = useMemo(
    () => [
      { value: 'download' as TransferDirection, label: t('tools.network_panel.direction.download') },
      { value: 'upload' as TransferDirection, label: t('tools.network_panel.direction.upload') },
    ],
    [],
  )

  const durationOptions = useMemo(
    () => DURATION_OPTIONS.map((seconds) => ({
      value: String(seconds),
      label: durationLabel(seconds),
    })),
    [],
  )

  const copyUrl = async () => {
    try {
      await navigator.clipboard.writeText(new URL(nodeUrl, location.origin).toString())
      useUi.getState().toast({ title: t('tools.network_panel.node.copied'), tone: 'success' })
    } catch {
      useUi.getState().toast({ title: t('tools.network_panel.node.copy_failed'), tone: 'danger' })
    }
  }

  const exportChart = async () => {
    const canvas = chartSection.current?.querySelector('canvas')
    if (!canvas) {
      useUi.getState().toast({ title: t('tools.network_panel.chart.export_failed'), tone: 'danger' })
      return
    }
    try {
      await exportCanvasPng(canvas)
    } catch {
      useUi.getState().toast({ title: t('tools.network_panel.chart.export_failed'), tone: 'danger' })
    }
  }

  const { lastSpeed, peakSpeed } = useMemo(() => {
    let peak = 0
    for (const point of series) {
      if (point.v > peak) peak = point.v
    }
    return { lastSpeed: series.length > 0 ? series[series.length - 1]!.v : 0, peakSpeed: peak }
  }, [series])

  const chartBuild = useMemo(() => {
    const labels = series.map((point) => new Date(point.t * 1000).toLocaleTimeString())
    const values = series.map((point) => point.v)
    return (colors: ChartColors): ChartConfiguration<'line'> => ({
      type: 'line' as const,
      data: {
        labels,
        datasets: [
          {
            label: t('tools.network_panel.chart.series'),
            data: values,
            borderColor: colors.palette[0],
            backgroundColor: withAlpha(colors.palette[0], 0.14),
            borderWidth: 1.5,
            pointRadius: 0,
            fill: true,
            tension: 0.25,
          },
        ],
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        animation: false,
        interaction: { intersect: false, mode: 'index' as const },
        plugins: {
          legend: { display: false },
          tooltip: {
            callbacks: {
              label: (item) => formatSpeed(Number(item.parsed.y ?? 0)),
            },
          },
        },
        scales: {
          x: {
            ticks: { maxTicksLimit: 8, color: colors.text },
            grid: { color: colors.grid },
          },
          y: {
            beginAtZero: true,
            ticks: {
              color: colors.text,
              callback: (value: string | number) => formatSpeed(Number(value)),
            },
            grid: { color: colors.grid },
          },
        },
      },
    })
  }, [series])

  const prediction = predictUsage(speedBps)
  const predictionRows = [
    { label: t('tools.network_panel.predict.minute'), value: formatBytes(prediction.minute) },
    { label: t('tools.network_panel.predict.hour'), value: formatBytes(prediction.hour) },
    { label: t('tools.network_panel.predict.day'), value: formatBytes(prediction.day) },
    { label: t('tools.network_panel.predict.month'), value: formatBytes(prediction.month) },
  ]

  const statusText = running
    ? t('tools.network_panel.state.running')
    : stopReason
      ? t(REASON_KEY[stopReason])
      : t('tools.network_panel.state.idle')

  const remainingMs = running && durationSec > 0 ? Math.max(0, durationSec * 1000 - elapsedMs) : null
  const hasReading = running || stopReason !== null
  const qualityText = score !== null
    ? `${score} · ${t(`tools.network_panel.quality.${qualityLabel(score)}` as MessageKey)}`
    : '—'
  const secondaryMetrics = [
    { label: t('tools.network_panel.metric.latency'), value: latencyMs !== null ? `${Math.round(latencyMs)} ms` : '—' },
    { label: t('tools.network_panel.metric.jitter'), value: jitterMs !== null ? `${jitterMs} ms` : '—' },
    { label: t('tools.network_panel.metric.loaded_latency'), value: loadedLatencyMs !== null ? `${Math.round(loadedLatencyMs)} ms` : '—' },
    { label: t('tools.network_panel.metric.failure_rate'), value: hasReading ? `${(failureRate * 100).toFixed(1)}%` : '—' },
    { label: t('tools.network_panel.metric.quality'), value: qualityText },
  ]

  const chartSummary = t('tools.network_panel.chart.label', {
    last: formatSpeed(lastSpeed),
    peak: formatSpeed(peakSpeed),
  })

  return (
    <div className="flex h-full min-h-0 w-full flex-col gap-3 overflow-y-auto p-3 sm:p-4">
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <h2 className="text-[length:var(--text-16)] font-semibold text-[var(--text-primary)]">
            {t('tools.network_panel.speed.title')}
          </h2>
          <p className="mt-1 text-[length:var(--text-12)] text-[var(--text-tertiary)]">
            {isUpload
              ? t('tools.network_panel.speed.desc_upload')
              : t('tools.network_panel.speed.desc')}
          </p>
        </div>
        <div className="flex shrink-0 items-center gap-1">
          <Tooltip label={showChart ? t('tools.network_panel.chart.hide') : t('tools.network_panel.chart.show')}>
            <IconButton
              label={showChart ? t('tools.network_panel.chart.hide') : t('tools.network_panel.chart.show')}
              size="sm"
              active={showChart}
              onClick={() => updateSettings({ showChart: !showChart })}
            >
              <LineChartIcon size={15} />
            </IconButton>
          </Tooltip>
          <Tooltip label={t('tools.network_panel.fullscreen.open')}>
            <IconButton
              label={t('tools.network_panel.fullscreen.open')}
              size="sm"
              onClick={() => setFullscreen(true)}
            >
              <Maximize2 size={15} />
            </IconButton>
          </Tooltip>
        </div>
      </header>

      <section className="space-y-3 rounded-[var(--r-md)] border border-[var(--border-subtle)] bg-[var(--bg-sunken)] p-3">
        <div className="grid gap-3 sm:grid-cols-2">
          <div className="space-y-1.5">
            <SectionLabel>{t('tools.network_panel.direction.label')}</SectionLabel>
            <Segmented
              label={t('tools.network_panel.direction.label')}
              value={direction}
              options={directionOptions}
              disabled={running}
              onChange={(next) => updateSettings({ direction: next })}
            />
          </div>
          <div className="space-y-1.5">
            <SectionLabel>{t('tools.network_panel.duration.label')}</SectionLabel>
            <Segmented
              label={t('tools.network_panel.duration.label')}
              value={String(durationSec)}
              options={durationOptions}
              disabled={running}
              onChange={(next) => updateSettings({ durationSec: Number(next) })}
            />
          </div>
        </div>

        <div className="space-y-1.5">
          <SectionLabel>{t('tools.network_panel.node.label')}</SectionLabel>
          <div className="flex min-w-0 items-center gap-1.5">
            <div className="min-w-0 flex-1">
              <SelectMenu
                label={t('tools.network_panel.node.label')}
                value={isUpload ? 'builtin' : selected ? selected.id : 'builtin'}
                options={options}
                disabled={running || isUpload}
                onChange={selectNode}
              />
            </div>
            <Tooltip label={t('tools.network_panel.node.copy')}>
              <IconButton
                label={t('tools.network_panel.node.copy')}
                size="sm"
                disabled={running}
                onClick={() => { void copyUrl() }}
              >
                <Copy size={14} />
              </IconButton>
            </Tooltip>
            <Tooltip label={t('tools.network_panel.nodes.title')}>
              <IconButton
                label={t('tools.network_panel.nodes.title')}
                size="sm"
                onClick={() => setNodesOpen(true)}
              >
                <Settings2 size={14} />
              </IconButton>
            </Tooltip>
          </div>
          <p className="truncate text-[length:var(--text-11)] text-[var(--text-quaternary)]" title={nodeUrl}>
            {nodeLabel} · {nodeUrl}
          </p>
          {isUpload ? (
            <p className="text-[length:var(--text-11)] text-[var(--text-tertiary)]">
              {t('tools.network_panel.direction.upload_hint')}
            </p>
          ) : null}
        </div>

        <div className="space-y-1.5">
          <div className="flex items-center justify-between gap-2">
            <SectionLabel>{t('tools.network_panel.threads')}</SectionLabel>
            <span className="text-[length:var(--text-11)] tabular-nums text-[var(--text-tertiary)]">
              {threads} / {NETWORK_PANEL_LIMITS.maxThreads}
            </span>
          </div>
          <Slider
            label={t('tools.network_panel.threads')}
            value={threads}
            min={NETWORK_PANEL_LIMITS.minThreads}
            max={NETWORK_PANEL_LIMITS.maxThreads}
            showValue={false}
            valueText={t('tools.network_panel.history.threads_value', { count: threads })}
            onChange={setThreads}
          />
        </div>
      </section>

      <section className="grid grid-cols-1 gap-2 sm:grid-cols-3">
        <MetricCard
          label={t('tools.network_panel.metric.total')}
          value={formatBytes(bytesUsed)}
          cap={maxDataBytes > 0 ? formatBytes(maxDataBytes) : null}
          action={
            <Tooltip label={t('tools.network_panel.cap.data_title')}>
              <IconButton
                label={t('tools.network_panel.cap.data_title')}
                size="xs"
                onClick={() => setCapKind('data')}
              >
                <Settings2 size={13} />
              </IconButton>
            </Tooltip>
          }
        />
        <MetricCard
          label={running
            ? t('tools.network_panel.metric.speed_live')
            : t('tools.network_panel.metric.speed_average')}
          value={speedBps > 0 ? formatSpeed(speedBps) : '—'}
          accent
          action={
            <Tooltip label={t('tools.network_panel.predict.label')}>
              <IconButton
                label={t('tools.network_panel.predict.label')}
                size="xs"
                active={predictionOpen}
                aria-expanded={predictionOpen}
                aria-controls="network-panel-prediction"
                onClick={() => setPredictionOpen((open) => !open)}
              >
                <CalendarClock size={13} />
              </IconButton>
            </Tooltip>
          }
        />
        <MetricCard
          label={running
            ? t('tools.network_panel.metric.bandwidth_live')
            : t('tools.network_panel.metric.bandwidth_average')}
          value={speedBps > 0 ? formatBandwidth(speedBps) : '—'}
          cap={maxSpeedBps > 0 ? formatBandwidth(maxSpeedBps) : null}
          action={
            <Tooltip label={t('tools.network_panel.cap.speed_title')}>
              <IconButton
                label={t('tools.network_panel.cap.speed_title')}
                size="xs"
                onClick={() => setCapKind('speed')}
              >
                <Settings2 size={13} />
              </IconButton>
            </Tooltip>
          }
        />
      </section>

      <dl
        aria-label={t('tools.network_panel.metric.secondary_label')}
        className="grid grid-cols-2 gap-x-3 gap-y-2 rounded-[var(--r-md)] border border-[var(--border-subtle)] bg-[var(--bg-sunken)] p-3 sm:grid-cols-5"
      >
        {secondaryMetrics.map((metric) => (
          <div key={metric.label} className="min-w-0">
            <dt className="truncate text-[length:var(--text-11)] text-[var(--text-tertiary)]" title={metric.label}>
              {metric.label}
            </dt>
            <dd className="truncate text-[length:var(--text-13)] font-medium tabular-nums text-[var(--text-primary)]" title={metric.value}>
              {metric.value}
            </dd>
          </div>
        ))}
      </dl>

      {predictionOpen && (
        <section
          id="network-panel-prediction"
          aria-label={t('tools.network_panel.predict.label')}
          className="rounded-[var(--r-md)] border border-[var(--border-subtle)] bg-[var(--bg-sunken)] p-3"
        >
          <h3 className="mb-1.5 text-[length:var(--text-12)] font-semibold text-[var(--text-primary)]">
            {t('tools.network_panel.predict.label')}
          </h3>
          <dl className="grid grid-cols-2 gap-x-4 gap-y-1 sm:grid-cols-4">
            {predictionRows.map((row) => (
              <div key={row.label} className="min-w-0">
                <dt className="text-[length:var(--text-11)] text-[var(--text-tertiary)]">{row.label}</dt>
                <dd className="truncate text-[length:var(--text-13)] font-medium tabular-nums text-[var(--text-primary)]">
                  {row.value}
                </dd>
              </div>
            ))}
          </dl>
          <p className="mt-2 text-[length:var(--text-11)] leading-relaxed text-[var(--text-quaternary)]">
            {t('tools.network_panel.predict.hint')}
          </p>
        </section>
      )}

      {error && (
        <div role="alert" className="flex items-start gap-2 rounded-[var(--r-md)] border border-[var(--danger)]/40 bg-[var(--danger)]/10 p-3 text-[length:var(--text-12)] text-[var(--danger)]">
          <p className="min-w-0 flex-1">{t(ERROR_KEY[error])}</p>
          <Tooltip label={t('tools.network_panel.error.dismiss')} side="left">
            <IconButton label={t('tools.network_panel.error.dismiss')} size="xs" onClick={clearError}>
              <X size={12} />
            </IconButton>
          </Tooltip>
        </div>
      )}

      <section className="flex flex-wrap items-center justify-between gap-3 rounded-[var(--r-md)] border border-[var(--border-subtle)] bg-[var(--bg-sunken)] p-3">
        <div className="min-w-0">
          <p
            role="status"
            aria-live="polite"
            className="flex items-center gap-1.5 text-[length:var(--text-13)] font-medium text-[var(--text-primary)]"
          >
            <span
              aria-hidden="true"
              className={cn(
                'inline-block size-1.5 shrink-0 rounded-full',
                running ? 'bg-[var(--accent)]' : 'bg-[var(--border-strong)]',
              )}
            />
            {statusText}
          </p>
          <p className="mt-0.5 text-[length:var(--text-11)] tabular-nums text-[var(--text-tertiary)]">
            {t('tools.network_panel.state.elapsed')} {formatDuration(elapsedMs)}
            {bytesUsed > 0 && ` · ${formatBytes(bytesUsed)}`}
            {remainingMs !== null && ` · ${t('tools.network_panel.state.remaining')} ${formatDuration(remainingMs)}`}
          </p>
        </div>
        <Button
          variant={running ? 'danger' : 'primary'}
          size="lg"
          disabled={!loaded}
          icon={running ? <Square size={14} /> : <Play size={14} />}
          onClick={running ? () => stop('manual') : start}
        >
          {running ? t('tools.network_panel.stop') : t('tools.network_panel.start')}
        </Button>
      </section>

      {showChart && (
        <section ref={chartSection} className="rounded-[var(--r-md)] border border-[var(--border-subtle)] bg-[var(--bg-sunken)] p-3">
          <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-[length:var(--text-12)] font-semibold text-[var(--text-primary)]">
              {t('tools.network_panel.chart.title')}
            </h3>
            <div className="flex items-center gap-1.5">
              <span className="flex items-center gap-1 text-[length:var(--text-11)] text-[var(--text-quaternary)]">
                <Link2 size={12} aria-hidden="true" />
                {t('tools.network_panel.chart.source')}
              </span>
              {series.length > 1 && (
                <Tooltip label={t('tools.network_panel.chart.export')} side="left">
                  <IconButton
                    label={t('tools.network_panel.chart.export')}
                    size="xs"
                    onClick={() => { void exportChart() }}
                  >
                    <Download size={12} />
                  </IconButton>
                </Tooltip>
              )}
            </div>
          </div>
          {series.length > 1 ? (
            <ChartCanvas
              height="h-[220px]"
              structureKey="network-panel-speed"
              label={chartSummary}
              build={chartBuild}
            />
          ) : (
            <p className="grid h-[220px] place-items-center text-[length:var(--text-12)] text-[var(--text-tertiary)]">
              {t('tools.network_panel.chart.empty')}
            </p>
          )}
        </section>
      )}

      <NodeManagerModal open={nodesOpen} onClose={() => setNodesOpen(false)} />
      <CapDialog
        open={capKind !== null}
        kind={capKind ?? 'data'}
        value={capKind === 'speed' ? maxSpeedBps : maxDataBytes}
        onClose={() => setCapKind(null)}
        onApply={(value) => updateSettings(capKind === 'speed' ? { maxSpeedBps: value } : { maxDataBytes: value })}
      />
      <FullscreenScreen open={fullscreen} onClose={closeFullscreen} />
    </div>
  )
}