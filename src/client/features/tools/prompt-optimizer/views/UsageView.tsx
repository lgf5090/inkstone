/**
 * Token and cost dashboard. Aggregates call usage by model, workspace and day, applies local
 * per-model prices, and warns when the month-to-date estimate approaches the local budget.
 */
import { useEffect, useMemo, useState } from 'react'
import { Download, RefreshCw } from 'lucide-react'
import { Badge, Button } from '../../../../components/primitives'
import { Field, Input } from '../../../../components/form'
import { SelectMenu } from '../../../../components/select-menu'
import { t } from '../../../../lib/i18n'
import { useUiStore } from '../../../../lib/ui-store'
import { escapeCsvField } from '@shared/lib/csv'
import { WORKSPACES, type UsageStatRow, type UsageStats, type Workspace } from '@shared/tools/prompt-optimizer/types'
import { promptOptimizerApi } from '../api'
import { navViewLabel } from '../store'

interface ModelPrice { input: number; output: number; cached: number }
interface PriceStore { prices: Record<string, ModelPrice>; monthlyBudget: number }

const STORAGE_KEY = 'inkstone.prompt-optimizer.usage-pricing.v1'
const DAY_MS = 86_400_000

function loadPrices(): PriceStore {
  try {
    const raw = typeof localStorage === 'undefined' ? '' : localStorage.getItem(STORAGE_KEY)
    if (!raw) return { prices: {}, monthlyBudget: 0 }
    const parsed = JSON.parse(raw) as Partial<PriceStore>
    return {
      prices: parsed.prices && typeof parsed.prices === 'object' ? parsed.prices : {},
      monthlyBudget: typeof parsed.monthlyBudget === 'number' && parsed.monthlyBudget >= 0 ? parsed.monthlyBudget : 0,
    }
  } catch {
    // Corrupted or unavailable local storage falls back to empty prices; the dashboard still works.
    return { prices: {}, monthlyBudget: 0 }
  }
}

function savePrices(value: PriceStore): void {
  try {
    if (typeof localStorage !== 'undefined') localStorage.setItem(STORAGE_KEY, JSON.stringify(value))
  } catch {
    // Storage can be blocked (private mode / quota); pricing stays in memory for this session.
  }
}

function rowCost(row: UsageStatRow, price: ModelPrice | undefined): number {
  if (!price) return 0
  const cached = Math.min(row.cachedInputTokens, row.inputTokens)
  const fresh = Math.max(0, row.inputTokens - cached)
  return (fresh * price.input + row.outputTokens * price.output + cached * price.cached) / 1_000_000
}

function formatMoney(value: number): string {
  if (!Number.isFinite(value)) return '$0.0000'
  if (value === 0) return '$0.00'
  if (value < 0.0001) return `$${value.toFixed(6)}`
  return `$${value.toFixed(4)}`
}

function formatNumber(value: number): string {
  return new Intl.NumberFormat().format(value)
}

function BarList({ rows, costOf }: { rows: UsageStatRow[]; costOf: (row: UsageStatRow) => number }) {
  const max = Math.max(1, ...rows.map((row) => row.inputTokens + row.outputTokens))
  return (
    <ul className="flex flex-col gap-1.5">
      {rows.map((row) => (
        <li key={row.key} className="text-[length:var(--text-12)]">
          <div className="mb-0.5 flex items-center gap-2">
            <span className="truncate text-[var(--text-primary)]">{row.label}</span>
            <span className="ml-auto text-[length:var(--text-11)] text-[var(--text-tertiary)]">
              {t('tools.prompt_optimizer.usage.calls').replace('{count}', formatNumber(row.calls))}
            </span>
            <span className="w-20 text-right font-mono text-[length:var(--text-11)] text-[var(--text-secondary)]">{formatMoney(costOf(row))}</span>
          </div>
          <div className="h-1.5 overflow-hidden rounded-full bg-[var(--bg-sunken)]">
            <div className="h-full rounded-full bg-[var(--accent)]" style={{ width: `${Math.max(2, Math.round((row.inputTokens + row.outputTokens) / max * 100))}%` }} />
          </div>
          <div className="mt-0.5 text-[length:var(--text-11)] text-[var(--text-tertiary)]">
            {t('tools.prompt_optimizer.usage.token_breakdown')
              .replace('{input}', formatNumber(row.inputTokens))
              .replace('{output}', formatNumber(row.outputTokens))
              .replace('{cached}', formatNumber(row.cachedInputTokens))}
          </div>
        </li>
      ))}
    </ul>
  )
}

export function UsageView() {
  const toast = useUiStore.getState().toast
  const [days, setDays] = useState<7 | 30 | 90>(30)
  const [stats, setStats] = useState<UsageStats | null>(null)
  const [loading, setLoading] = useState(false)
  const [store, setStore] = useState<PriceStore>(() => loadPrices())
  const [editingModel, setEditingModel] = useState('')
  const [newPrice, setNewPrice] = useState<ModelPrice>({ input: 0, output: 0, cached: 0 })

  const load = async (rangeDays: number) => {
    setLoading(true)
    try {
      const to = Date.now()
      const from = to - rangeDays * DAY_MS
      setStats(await promptOptimizerApi.usageStats(from, to))
    } catch (error) {
      toast(error instanceof Error ? error.message : t('tools.prompt_optimizer.usage.load_failed'), 'error')
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => { void load(days) }, [days])

  const updateStore = (next: PriceStore) => {
    setStore(next)
    savePrices(next)
  }

  const modelRows = stats?.byModel ?? []
  const priceOf = (row: UsageStatRow) => store.prices[row.key] ?? store.prices[row.label]

  const totalCost = useMemo(() => modelRows.reduce((sum, row) => sum + rowCost(row, priceOf(row)), 0), [modelRows, store])

  const monthToDateCost = useMemo(() => {
    if (!stats) return 0
    const monthPrefix = new Date().toISOString().slice(0, 7)
    const currentMonthRows = stats.byDay.filter((row) => row.key.startsWith(monthPrefix))
    const share = stats.totals.inputTokens + stats.totals.outputTokens > 0
      ? currentMonthRows.reduce((sum, row) => sum + row.inputTokens + row.outputTokens, 0) / (stats.totals.inputTokens + stats.totals.outputTokens)
      : 0
    return totalCost * share
  }, [stats, totalCost])

  const budgetRatio = store.monthlyBudget > 0 ? monthToDateCost / store.monthlyBudget : 0
  const hasUsage = Boolean(stats && stats.totals.calls > 0)

  const exportCsv = () => {
    if (!stats) return
    const rows: [string, UsageStatRow][] = [
      ...stats.byModel.map((row): [string, UsageStatRow] => ['model', row]),
      ...stats.byWorkspace.map((row): [string, UsageStatRow] => ['workspace', row]),
      ...stats.byDay.map((row): [string, UsageStatRow] => ['day', row]),
    ]
    const lines = [
      ['scope', 'key', 'label', 'calls', 'inputTokens', 'outputTokens', 'cachedInputTokens', 'cacheMissTokens', 'costUSD'].join(','),
      ...rows.map(([scope, item]) => `${scope},${escapeCsvField(item.key)},${escapeCsvField(item.label)},${item.calls},${item.inputTokens},${item.outputTokens},${item.cachedInputTokens},${item.cacheMissTokens},${rowCost(item, scope === 'model' ? priceOf(item) : { input: 0, output: 0, cached: 0 }).toFixed(6)}`),
    ]
    const url = URL.createObjectURL(new Blob([lines.join('\n')], { type: 'text/csv;charset=utf-8' }))
    const link = document.createElement('a')
    link.href = url
    link.download = `prompt-optimizer-usage-${days}d.csv`
    link.click()
    URL.revokeObjectURL(url)
  }

  const saveNewPrice = () => {
    if (!editingModel.trim()) return
    updateStore({
      ...store,
      prices: { ...store.prices, [editingModel.trim()]: { input: Math.max(0, newPrice.input), output: Math.max(0, newPrice.output), cached: Math.max(0, newPrice.cached) } },
    })
    setEditingModel('')
    setNewPrice({ input: 0, output: 0, cached: 0 })
  }

  return (
    <div className="flex h-full min-h-0 flex-col overflow-y-auto p-3">
      <div className="mb-3 flex flex-wrap items-center gap-2">
        <h1 className="text-[length:var(--text-15)] font-semibold text-[var(--text-primary)]">
          {t('tools.prompt_optimizer.usage.title')}
        </h1>
        <SelectMenu
          label={t('tools.prompt_optimizer.usage.range')}
          value={String(days)}
          options={[
            { value: '7', label: t('tools.prompt_optimizer.usage.days').replace('{count}', '7') },
            { value: '30', label: t('tools.prompt_optimizer.usage.days').replace('{count}', '30') },
            { value: '90', label: t('tools.prompt_optimizer.usage.days').replace('{count}', '90') },
          ]}
          onChange={(value) => setDays(Number(value) as 7 | 30 | 90)}
          width={150}
        />
        <div className="ml-auto flex items-center gap-1">
          <Button variant="ghost" size="sm" disabled={!stats} onClick={exportCsv}>
            <Download size={13} />
            {t('tools.prompt_optimizer.usage.export')}
          </Button>
          <Button variant="ghost" size="sm" loading={loading} onClick={() => void load(days)}>
            <RefreshCw size={13} />
            {t('tools.prompt_optimizer.common.reload')}
          </Button>
        </div>
      </div>

      <div className="mb-3 flex flex-col gap-2 rounded-[var(--r-md)] border border-[var(--border-subtle)] bg-[var(--bg-sunken)] p-3">
        <div className="flex flex-wrap items-center gap-2">
          <h2 className="text-[length:var(--text-13)] font-semibold text-[var(--text-primary)]">{t('tools.prompt_optimizer.usage.pricing_title')}</h2>
          <span className="text-[length:var(--text-11)] text-[var(--text-tertiary)]">{t('tools.prompt_optimizer.usage.pricing_hint')}</span>
        </div>
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
          <Field label={t('tools.prompt_optimizer.usage.budget')}>
            <Input
              type="number"
              min={0}
              step="0.01"
              value={store.monthlyBudget || ''}
              aria-label={t('tools.prompt_optimizer.usage.budget')}
              onChange={(event) => updateStore({ ...store, monthlyBudget: Math.max(0, Number(event.target.value) || 0) })}
            />
          </Field>
          <Field label={t('tools.prompt_optimizer.usage.model')}>
            <Input value={editingModel} list="po-usage-models" onChange={(event) => setEditingModel(event.target.value)} placeholder={t('tools.prompt_optimizer.usage.model_placeholder')} />
          </Field>
          <Field label={t('tools.prompt_optimizer.usage.input_price')}>
            <Input type="number" min={0} step="0.01" value={newPrice.input || ''} aria-label={t('tools.prompt_optimizer.usage.input_price')} onChange={(event) => setNewPrice((p) => ({ ...p, input: Number(event.target.value) || 0 }))} />
          </Field>
          <Field label={t('tools.prompt_optimizer.usage.output_price')}>
            <Input type="number" min={0} step="0.01" value={newPrice.output || ''} aria-label={t('tools.prompt_optimizer.usage.output_price')} onChange={(event) => setNewPrice((p) => ({ ...p, output: Number(event.target.value) || 0 }))} />
          </Field>
        </div>
        <datalist id="po-usage-models">
          {modelRows.map((row) => <option key={row.key} value={row.key}>{row.label}</option>)}
        </datalist>
        <div className="flex flex-wrap items-center gap-2">
          <Field label={t('tools.prompt_optimizer.usage.cached_price')}>
            <Input type="number" min={0} step="0.01" value={newPrice.cached || ''} aria-label={t('tools.prompt_optimizer.usage.cached_price')} onChange={(event) => setNewPrice((p) => ({ ...p, cached: Number(event.target.value) || 0 }))} />
          </Field>
          <Button variant="secondary" size="sm" className="self-end" disabled={!editingModel.trim()} onClick={saveNewPrice}>
            {t('tools.prompt_optimizer.usage.save_price')}
          </Button>
        </div>
        {Object.keys(store.prices).length > 0 && (
          <ul className="flex flex-wrap gap-1">
            {Object.entries(store.prices).map(([model, price]) => (
              <li key={model} className="flex items-center gap-1 rounded-[var(--r-sm)] border border-[var(--border-subtle)] bg-[var(--bg-raised)] px-2 py-1 text-[length:var(--text-11)] text-[var(--text-secondary)]">
                <span className="font-mono">{model}</span>
                <span>${price.input}/${price.output}/${price.cached}</span>
                <button
                  type="button"
                  className="text-[var(--text-tertiary)] hover:text-[var(--danger)]"
                  aria-label={t('tools.prompt_optimizer.common.delete')}
                  onClick={() => {
                    const nextPrices = { ...store.prices }
                    delete nextPrices[model]
                    updateStore({ ...store, prices: nextPrices })
                  }}
                >
                  ×
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>

      {store.monthlyBudget > 0 && budgetRatio >= 0.8 && (
        <div role="alert" className={`mb-3 rounded-[var(--r-sm)] border px-3 py-2 text-[length:var(--text-12)] ${budgetRatio >= 1 ? 'border-[var(--danger)] bg-[var(--danger-soft)] text-[var(--danger)]' : 'border-[var(--warning)] bg-[var(--warning-soft)] text-[var(--warning)]'}`}>
          {t('tools.prompt_optimizer.usage.budget_alert')
            .replace('{spent}', formatMoney(monthToDateCost))
            .replace('{budget}', formatMoney(store.monthlyBudget))
            .replace('{percent}', String(Math.round(budgetRatio * 100)))}
        </div>
      )}

      {!stats || !hasUsage ? (
        <p className="p-6 text-center text-[length:var(--text-12)] text-[var(--text-tertiary)]">
          {loading ? t('tools.prompt_optimizer.common.loading') : t('tools.prompt_optimizer.usage.empty')}
        </p>
      ) : (
        <div className="flex flex-col gap-3">
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
            <div className="rounded-[var(--r-md)] border border-[var(--border-subtle)] bg-[var(--bg-sunken)] p-3">
              <div className="text-[length:var(--text-11)] text-[var(--text-tertiary)]">{t('tools.prompt_optimizer.usage.total_calls')}</div>
              <div className="text-[length:var(--text-18)] font-semibold text-[var(--text-primary)]">{formatNumber(stats.totals.calls)}</div>
            </div>
            <div className="rounded-[var(--r-md)] border border-[var(--border-subtle)] bg-[var(--bg-sunken)] p-3">
              <div className="text-[length:var(--text-11)] text-[var(--text-tertiary)]">{t('tools.prompt_optimizer.usage.total_input')}</div>
              <div className="text-[length:var(--text-18)] font-semibold text-[var(--text-primary)]">{formatNumber(stats.totals.inputTokens)}</div>
            </div>
            <div className="rounded-[var(--r-md)] border border-[var(--border-subtle)] bg-[var(--bg-sunken)] p-3">
              <div className="text-[length:var(--text-11)] text-[var(--text-tertiary)]">{t('tools.prompt_optimizer.usage.total_output')}</div>
              <div className="text-[length:var(--text-18)] font-semibold text-[var(--text-primary)]">{formatNumber(stats.totals.outputTokens)}</div>
            </div>
            <div className="rounded-[var(--r-md)] border border-[var(--border-subtle)] bg-[var(--bg-sunken)] p-3">
              <div className="flex items-center gap-1 text-[length:var(--text-11)] text-[var(--text-tertiary)]">
                {t('tools.prompt_optimizer.usage.total_cost')}
                <Badge tone="neutral">{t('tools.prompt_optimizer.usage.estimate')}</Badge>
              </div>
              <div className="text-[length:var(--text-18)] font-semibold text-[var(--text-primary)]">{formatMoney(totalCost)}</div>
            </div>
          </div>

          <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
            <section className="rounded-[var(--r-md)] border border-[var(--border-subtle)] bg-[var(--bg-sunken)] p-3">
              <h2 className="mb-2 text-[length:var(--text-13)] font-semibold text-[var(--text-primary)]">{t('tools.prompt_optimizer.usage.by_model')}</h2>
              <BarList rows={modelRows} costOf={(row) => rowCost(row, priceOf(row))} />
            </section>
            <section className="rounded-[var(--r-md)] border border-[var(--border-subtle)] bg-[var(--bg-sunken)] p-3">
              <h2 className="mb-2 text-[length:var(--text-13)] font-semibold text-[var(--text-primary)]">{t('tools.prompt_optimizer.usage.by_workspace')}</h2>
              <BarList rows={stats.byWorkspace.map((row) => ({ ...row, label: (WORKSPACES as readonly string[]).includes(row.key) ? navViewLabel(row.key as Workspace) : row.label }))} costOf={() => 0} />
            </section>
          </div>

          <section className="rounded-[var(--r-md)] border border-[var(--border-subtle)] bg-[var(--bg-sunken)] p-3">
            <h2 className="mb-2 text-[length:var(--text-13)] font-semibold text-[var(--text-primary)]">{t('tools.prompt_optimizer.usage.by_day')}</h2>
            <div className="overflow-x-auto">
              <table className="w-full border-collapse text-[length:var(--text-12)]">
                <thead>
                  <tr className="text-left text-[var(--text-tertiary)]">
                    <th className="py-1 pr-2 font-medium">{t('tools.prompt_optimizer.usage.day')}</th>
                    <th className="py-1 pr-2 font-medium">{t('tools.prompt_optimizer.usage.calls_label')}</th>
                    <th className="py-1 pr-2 font-medium">{t('tools.prompt_optimizer.usage.input_label')}</th>
                    <th className="py-1 pr-2 font-medium">{t('tools.prompt_optimizer.usage.output_label')}</th>
                  </tr>
                </thead>
                <tbody>
                  {stats.byDay.map((row) => (
                    <tr key={row.key} className="border-t border-[var(--border-subtle)] text-[var(--text-secondary)]">
                      <td className="py-1 pr-2 font-mono">{row.key}</td>
                      <td className="py-1 pr-2">{formatNumber(row.calls)}</td>
                      <td className="py-1 pr-2">{formatNumber(row.inputTokens)}</td>
                      <td className="py-1 pr-2">{formatNumber(row.outputTokens)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>
        </div>
      )}
    </div>
  )
}