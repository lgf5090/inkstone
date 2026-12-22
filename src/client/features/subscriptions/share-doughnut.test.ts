// @vitest-environment jsdom
/**
 * The share ring's tooltip, when the shares list carries a zero or negative amount.
 *
 * The ring plots only positive shares, but its tooltip and signature used to index the unfiltered list —
 * so a zero category first in the list made the ring name that category for a slice that belongs to
 * another one, and a later index pointed at a face that did not exist. These assert the tooltip names
 * the slice actually drawn.
 */
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { SubscriptionOverview } from '@shared/subscriptions/model'
import { initI18n } from '../../lib/i18n'
import { installTestGlobals } from '../../lib/test-render'
import { OverviewView } from './OverviewView'
import { useSubscriptions } from './store'

const captured = vi.hoisted(() => ({ configs: [] as unknown[] }))

vi.mock('chart.js/auto', () => ({
  default: class {
    constructor(_canvas: unknown, config: unknown) {
      captured.configs.push(config)
    }
    update() {}
    destroy() {}
    resize() {}
  },
}))

function overview(overrides: Partial<SubscriptionOverview> = {}): SubscriptionOverview {
  return {
    monthly: { amount: 100, trend: 100, direction: 'flat' },
    yearly: { amount: 1200, monthlyAverage: 100 },
    active: { active: 1, total: 1, expiringSoon: 0 },
    recentPayments: [],
    upcoming: [],
    byType: [],
    byCategory: [],
    months: [],
    daily: [],
    timezone: 'Asia/Shanghai',
    scheduler: null,
    history: [],
    budget: { limit: null, amount: 100, over: false },
    yearlyBudget: { limit: null, amount: 1200, over: false, monthsLeft: 0, perMonthLeft: null },
    categoryBudgets: [],
    committedYearly: 1200,
    trials: [],
    priceChanges: [],
    rates: { source: 'feed', at: 0, base: 'CNY', basePriced: true, unpriced: [], pinned: [], table: { CNY: 1 } },
    ...overrides,
  }
}

let root: Root | null = null

beforeEach(async () => {
  installTestGlobals()
  await initI18n()
  useSubscriptions.setState({ types: [], categories: [] })
  captured.configs.length = 0
})

afterEach(() => {
  act(() => { root?.unmount() })
  root = null
  document.body.innerHTML = ''
})

describe('the share ring', () => {
  it('names the positive slice in its tooltip even when a zero or negative share comes first', async () => {
    const shares = [
      { label: 'Zero first', amount: 0, percentage: 0 },
      { label: 'Refund', amount: -5, percentage: -5 },
      { label: 'Work', amount: 105, percentage: 105 },
    ]
    const host = document.createElement('div')
    document.body.append(host)
    root = createRoot(host)
    await act(async () => {
      root?.render(createElement(OverviewView, {
        overview: overview({ byCategory: shares }),
        loading: false,
        currency: 'CNY',
        refreshingRates: false,
        onRefreshRates: () => {},
        onOpenItem: () => {},
        onOpenLogs: () => {},
        onAdd: () => {},
      }))
    })
    await act(async () => { await Promise.resolve() })
    const ring = captured.configs.find((config) => {
      const data = (config as { data?: { labels?: string[] } }).data
      return data?.labels?.includes('Work') === true
    }) as {
      data: { labels: string[]; datasets: Array<{ data: number[] }> }
      options: { plugins: { tooltip: { callbacks: { label: (item: { dataIndex: number }) => string } } } }
    } | undefined
    expect(ring, 'the share ring was not built').toBeTruthy()
    expect(ring!.data.labels).toEqual(['Work'])
    expect(ring!.data.datasets[0]!.data).toEqual([105])
    const label = ring!.options.plugins.tooltip.callbacks.label({ dataIndex: 0 })
    expect(label).toContain('Work')
    expect(label).not.toContain('Zero first')
  })
})