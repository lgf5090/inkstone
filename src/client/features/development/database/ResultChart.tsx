import { useMemo, useRef, useState } from 'react'
import type { ChartConfiguration, ChartType } from 'chart.js'
import { t } from '../../../lib/i18n'
import { Button } from '../../../components/primitives'
import { Segmented, Input } from '../../../components/form'
import { SelectMenu } from '../../../components/select-menu'
import { ChartCanvas, withAlpha, type ChartColors } from '../../../components/chart-canvas'
import { downloadBlob } from './export-utils'
import { readJsonPreference, writeJsonPreference } from './preferences'

const MAX_POINTS = 200
const CHART_CONFIG_KEY = 'inkstone.development.database.chart'

type ChartKind = 'bar' | 'line' | 'area' | 'scatter' | 'pie'
const CHART_KINDS: readonly ChartKind[] = ['bar', 'line', 'area', 'scatter', 'pie']

interface StoredChartConfig {
  kind?: string
  labelColumn?: string
  valueColumn?: string
  xTitle?: string
  yTitle?: string
}

export interface ResultChartProps {
  columns: string[]
  rows: unknown[][]
  className?: string
}

function numericColumns(columns: string[], rows: unknown[][]): string[] {
  return columns.filter((_, index) => {
    let seen = 0
    let numeric = 0
    for (const row of rows.slice(0, 100)) {
      const value = row[index]
      if (value === null || value === undefined || value === '') continue
      seen += 1
      if (typeof value === 'number' && Number.isFinite(value)) numeric += 1
    }
    return seen > 0 && numeric === seen
  })
}

function loadChartConfig(): StoredChartConfig {
  const parsed = readJsonPreference<unknown>(CHART_CONFIG_KEY, {})
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {}
  const record = parsed as Record<string, unknown>
  return {
    ...(typeof record.kind === 'string' ? { kind: record.kind } : {}),
    ...(typeof record.labelColumn === 'string' ? { labelColumn: record.labelColumn } : {}),
    ...(typeof record.valueColumn === 'string' ? { valueColumn: record.valueColumn } : {}),
    ...(typeof record.xTitle === 'string' ? { xTitle: record.xTitle } : {}),
    ...(typeof record.yTitle === 'string' ? { yTitle: record.yTitle } : {}),
  }
}

export function ResultChart({ columns, rows, className }: ResultChartProps) {
  const numeric = useMemo(() => numericColumns(columns, rows), [columns, rows])
  const initial = useMemo(loadChartConfig, [])
  const [kind, setKind] = useState<ChartKind>(() => CHART_KINDS.includes(initial.kind as ChartKind) ? (initial.kind as ChartKind) : 'bar')
  const [labelColumn, setLabelColumn] = useState(() => {
    if (initial.labelColumn && columns.includes(initial.labelColumn)) return initial.labelColumn
    return columns.find((column) => !numeric.includes(column)) ?? columns[0] ?? ''
  })
  const [valueColumn, setValueColumn] = useState(() => {
    if (initial.valueColumn && numeric.includes(initial.valueColumn)) return initial.valueColumn
    return numeric[0] ?? ''
  })
  const [xTitle, setXTitle] = useState(initial.xTitle ?? '')
  const [yTitle, setYTitle] = useState(initial.yTitle ?? '')
  const containerRef = useRef<HTMLDivElement>(null)

  const persist = (next: Partial<StoredChartConfig>) => {
    writeJsonPreference(CHART_CONFIG_KEY, { kind, labelColumn, valueColumn, xTitle, yTitle, ...next })
  }

  const labelIndex = Math.max(0, columns.indexOf(labelColumn))
  const valueIndex = Math.max(0, columns.indexOf(valueColumn))

  const data = useMemo(() => {
    if (!valueColumn) return null
    const points = rows.slice(0, MAX_POINTS)
    return {
      labels: points.map((row, index) => {
        const raw = row[labelIndex]
        const text = raw === null || raw === undefined ? `#${index + 1}` : String(raw)
        return text.length > 24 ? `${text.slice(0, 24)}…` : text
      }),
      values: points.map((row) => {
        const raw = Number(row[valueIndex])
        return Number.isFinite(raw) ? raw : 0
      }),
    }
  }, [labelIndex, rows, valueColumn, valueIndex])

  const build = useMemo(() => {
    if (!data) return null
    return (colors: ChartColors): ChartConfiguration<ChartType> => {
      const isScatter = kind === 'scatter'
      const chartType: ChartType = kind === 'scatter' ? 'scatter' : kind === 'area' ? 'line' : kind
      const dataset = isScatter
        ? {
            label: valueColumn,
            data: data.values.map((value, index) => ({ x: index + 1, y: value })),
            backgroundColor: colors.palette[0]!,
            borderColor: colors.palette[0],
          }
        : {
            label: valueColumn,
            data: data.values,
            backgroundColor: kind === 'pie'
              ? data.values.map((_, index) => colors.palette[index % colors.palette.length]!)
              : kind === 'area' ? withAlpha(colors.palette[0]!, 0.25) : colors.palette[0]!,
            borderColor: colors.palette[0],
            borderWidth: kind === 'line' || kind === 'area' ? 2 : 0,
            fill: kind === 'area',
            tension: kind === 'line' || kind === 'area' ? 0.25 : 0,
          }
      return {
        type: chartType,
        data: {
          ...(isScatter ? {} : { labels: data.labels }),
          datasets: [dataset],
        },
        options: {
          responsive: true,
          maintainAspectRatio: false,
          animation: false,
          plugins: { legend: { display: kind === 'pie', labels: { color: colors.text } } },
          scales: kind === 'pie' ? {} : {
            x: {
              ...(isScatter ? { type: 'linear' as const } : {}),
              title: { display: xTitle.trim().length > 0, text: xTitle, color: colors.text },
              ticks: { color: colors.text, maxRotation: 0, autoSkip: true },
              grid: { color: colors.grid },
            },
            y: {
              title: { display: yTitle.trim().length > 0, text: yTitle, color: colors.text },
              ticks: { color: colors.text },
              grid: { color: colors.grid },
            },
          },
        },
      } as ChartConfiguration<ChartType>
    }
  }, [data, kind, valueColumn, xTitle, yTitle])

  const exportPng = () => {
    const canvas = containerRef.current?.querySelector('canvas')
    if (!canvas) return
    const url = canvas.toDataURL('image/png')
    const response = atob(url.split(',')[1] ?? '')
    const bytes = new Uint8Array(response.length)
    for (let index = 0; index < response.length; index += 1) bytes[index] = response.charCodeAt(index)
    downloadBlob(`${valueColumn || 'chart'}.png`, new Blob([bytes], { type: 'image/png' }))
  }

  if (numeric.length === 0) {
    return <p className="py-6 text-center text-[length:var(--text-12)] text-[var(--text-tertiary)]">{t('development.database.chart.no_numeric')}</p>
  }

  return (
    <div className={`flex min-h-0 flex-col gap-1.5 p-2 ${className ?? ''}`} ref={containerRef}>
      <div className="flex flex-wrap items-center gap-1.5">
        <Segmented
          value={kind}
          onChange={(value) => { setKind(value); persist({ kind: value }) }}
          label={t('development.database.chart.type')}
          options={[
            { value: 'bar', label: t('development.database.chart.bar') },
            { value: 'line', label: t('development.database.chart.line') },
            { value: 'area', label: t('development.database.chart.area') },
            { value: 'scatter', label: t('development.database.chart.scatter') },
            { value: 'pie', label: t('development.database.chart.pie') },
          ]}
        />
        <SelectMenu
          label={t('development.database.chart.label_column')}
          value={labelColumn}
          options={columns.map((column) => ({ value: column, label: column }))}
          onChange={(value) => { setLabelColumn(value); persist({ labelColumn: value }) }}
          className="w-40"
          size="sm"
        />
        <SelectMenu
          label={t('development.database.chart.value_column')}
          value={valueColumn}
          options={numeric.map((column) => ({ value: column, label: column }))}
          onChange={(value) => { setValueColumn(value); persist({ valueColumn: value }) }}
          className="w-40"
          size="sm"
        />
        <Input
          aria-label={t('development.database.chart.x_axis')}
          placeholder={t('development.database.chart.x_axis')}
          value={xTitle}
          onChange={(event) => { setXTitle(event.target.value); persist({ xTitle: event.target.value }) }}
          className="h-7 w-28 text-[length:var(--text-11)]"
        />
        <Input
          aria-label={t('development.database.chart.y_axis')}
          placeholder={t('development.database.chart.y_axis')}
          value={yTitle}
          onChange={(event) => { setYTitle(event.target.value); persist({ yTitle: event.target.value }) }}
          className="h-7 w-28 text-[length:var(--text-11)]"
        />
        <Button variant="ghost" size="sm" onClick={exportPng}>{t('development.database.chart.export_png')}</Button>
        {rows.length > MAX_POINTS && <span className="text-[length:var(--text-11)] text-[var(--text-tertiary)]">{t('development.database.chart.capped', { count: MAX_POINTS })}</span>}
      </div>
      {build ? <ChartCanvas<ChartType> height="240px" label={t('development.database.chart.label', { label: labelColumn, value: valueColumn })} build={build} /> : null}
    </div>
  )
}