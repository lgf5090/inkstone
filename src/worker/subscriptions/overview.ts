/**
 * The dashboard, as one answer.
 *
 * Every number here is derived rather than stored: a total that was written down would be wrong the
 * moment a receipt was edited, and a subscription app is exactly the place where a reader goes back and
 * fixes a typo in last month's amount.
 *
 * The exchange rates are the one thing fetched from outside. They are cached in `app_meta` for a day
 * because they move slowly, and a failed fetch falls back to a table rather than failing the dashboard
 * — a reader opening the app on a plane should still see what they spent.
 */
import { getMeta, setMeta } from '../db/metadata'
import type { Env } from '../env'
import {
  annualisedCost,
  applyRateOverrides,
  calculateMonthlyExpense,
  calculateYearlyExpense,
  categoryBudgetsOf,
  dailySpend,
  expenseByMonth,
  findPriceChanges,
  getExpenseByCategory,
  getExpenseByType,
  getRecentPayments,
  getUpcomingRenewals,
  hasRate,
  mergeCnyRates,
  rateTableFor,
  trialsEnding,
  unpricedCurrencies,
  yearlyBudgetOf,
  type PaymentSample,
  type RateTable,
} from '@shared/subscriptions/currency'
import { isPausedAt, SOON_DAYS, TREND_MONTHS, type SubscriptionOverview, type SubscriptionSettings } from '@shared/subscriptions/model'
import { recentScheduleSummaries } from './logs'
import { SubscriptionsStore } from './store'

const RATES_KEY = 'subscriptions:rates-v2'
const RATES_TTL_MS = 24 * 60 * 60 * 1000
const RATES_FAILURE_TTL_MS = 10 * 60 * 1000
const RATES_ENDPOINT = 'https://api.frankfurter.dev/v1/latest?base=CNY'
const RATES_TIMEOUT_MS = 10_000
const rateRefreshes = new Map<string, Promise<RatesResult>>()
const rateLoads = new Map<string, Promise<RatesResult>>()

/**
 * The day's rates against CNY, and how much they can be trusted.
 *
 * The host is fixed, so there is nothing here for a caller to steer; the timeout is what keeps a slow
 * currency service from holding up a dashboard that only wanted a number.
 *
 * Cached in this app's own convention (`1 unit = N CNY`) rather than the feed's, so a cache hit is a
 * read rather than a second translation. The key carries a version because the entry written before
 * this inversion was fixed is the wrong way round, and a twenty-four-hour TTL is the only migration a
 * cache gets.
 *
 * Which of the two ways the numbers came in — a day somebody published, or our own table after nobody
 * could be reached — travels with them, because a dashboard that adds foreign money up has to be able to
 * say how good the rate behind the sum is.
 */
export interface RatesResult {
  table: RateTable
  /** `feed`: published by the rate service. `approximate`: ours, because the fetch failed. */
  source: 'feed' | 'approximate'
  /** When those numbers were taken, in epoch milliseconds; null for the built-in table. */
  at: number | null
}

function isRateTable(value: unknown): value is RateTable {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const entries = Object.entries(value as Record<string, unknown>)
  if (entries.length === 0) return false
  if ((value as Record<string, unknown>).CNY !== 1) return false
  return entries.every(([code, rate]) => code.length > 0 && typeof rate === 'number' && Number.isFinite(rate) && rate > 0)
}

function startRateLoad(env: Env, now: number): Promise<RatesResult> {
  const load = loadRatesUncached(env, now).finally(() => {
    if (rateLoads.get(RATES_ENDPOINT) === load) rateLoads.delete(RATES_ENDPOINT)
  })
  rateLoads.set(RATES_ENDPOINT, load)
  return load
}

export function loadRates(env: Env, now = Date.now()): Promise<RatesResult> {
  return rateLoads.get(RATES_ENDPOINT) ?? startRateLoad(env, now)
}

async function loadRatesUncached(env: Env, now: number): Promise<RatesResult> {
  const approximate: RatesResult = { table: mergeCnyRates(null), source: 'approximate', at: null }
  try {
    const cached = await getMeta(env.DB, RATES_KEY)
    if (cached) {
      const parsed = JSON.parse(cached) as { at?: unknown; failedAt?: unknown; rates?: unknown }
      if (typeof parsed.failedAt === 'number' && now - parsed.failedAt < RATES_FAILURE_TTL_MS) return approximate
      if (typeof parsed.at === 'number' && now - parsed.at < RATES_TTL_MS && isRateTable(parsed.rates)) {
        return { table: parsed.rates, source: 'feed', at: parsed.at }
      }
    }
  } catch {
    // A cache that cannot be read is a cache miss; the fetch below is the answer either way.
  }

  try {
    const response = await fetch(RATES_ENDPOINT, {
      headers: { accept: 'application/json' },
      signal: AbortSignal.timeout(RATES_TIMEOUT_MS),
    })
    if (!response.ok) throw new Error(`rates_http_${response.status}`)
    const body = await response.json() as { rates?: unknown }
    const rates = mergeCnyRates(body.rates)
    await setMeta(env.DB, RATES_KEY, JSON.stringify({ at: now, rates }))
    return { table: rates, source: 'feed', at: now }
  } catch (error) {
    console.warn('[inkstone] subscription rates fetch failed:', error instanceof Error ? error.message : String(error))
    await setMeta(env.DB, RATES_KEY, JSON.stringify({ failedAt: now })).catch((writeError: unknown) => {
      console.warn('[inkstone] subscription rates failure cache write failed:', writeError instanceof Error ? writeError.message : String(writeError))
    })
    return approximate
  }
}

/**
 * Forget the cached day, so the next read goes to the feed.
 *
 * Writing an empty value rather than deleting the row is what `getMeta` treats as no entry: the refresh
 * button is a reader saying "the day I have is not the day I want", and it must not need a TTL to pass.
 */
export function refreshRates(env: Env, now = Date.now()): Promise<RatesResult> {
  const running = rateRefreshes.get(RATES_ENDPOINT)
  if (running) return running
  const refresh = (async () => {
    await setMeta(env.DB, RATES_KEY, '')
    return startRateLoad(env, now)
  })()
  rateRefreshes.set(RATES_ENDPOINT, refresh)
  void refresh.then(() => {
    if (rateRefreshes.get(RATES_ENDPOINT) === refresh) rateRefreshes.delete(RATES_ENDPOINT)
  }, () => {
    if (rateRefreshes.get(RATES_ENDPOINT) === refresh) rateRefreshes.delete(RATES_ENDPOINT)
  })
  return refresh
}

export async function buildOverview(
  env: Env,
  db: D1Database,
  userId: string,
  settings: SubscriptionSettings,
  now = Date.now(),
): Promise<SubscriptionOverview> {
  const store = new SubscriptionsStore(db, userId)
  const [items, payments, ratesToday, history] = await Promise.all([
    store.list({ timezone: settings.timezone, paymentLimit: settings.paymentHistoryLimit, now }, 'live', { paymentTotals: false }),
    store.allPayments(),
    loadRates(env, now),
    recentScheduleSummaries(db, userId, 8),
  ])
  // The feed is one answer for everybody; the pins are this account's, and the base is applied last.
  const cnyRates = applyRateOverrides(ratesToday.table, settings.rateOverrides)
  const rates = rateTableFor(cnyRates, settings.baseCurrency)
  // Every currency the account writes money in, from the two places that can name one. A plan's own
  // currency and a receipt's can differ, and both end up in a total.
  const used = new Set<string>([
    ...items.map((item) => item.currency),
    ...payments.map((payment) => payment.currency),
    settings.baseCurrency,
  ])

  const samples: PaymentSample[] = payments.map((payment) => ({
    subscriptionId: payment.subscriptionId,
    paidAt: payment.paidAt,
    amount: payment.amount,
    currency: payment.currency as PaymentSample['currency'],
    note: payment.note,
    periodCount: payment.periodCount,
  }))
  const at = new Date(now)
  const active = items.filter((item) => item.isActive)
  // Read once and shared with the budget: the headline and the ceiling have to be the same number, and
  // computing the month twice would let them disagree if the clock ticked over between the two.
  const monthly = calculateMonthlyExpense(samples, settings.timezone, rates, at)
  // Hoisted for the same reason as the month: the yearly headline and the yearly ceiling are read by the
  // reader as one statement about one year.
  const yearly = calculateYearlyExpense(samples, settings.timezone, rates, at)
  // The category shares are read twice — once for the card, once for the ceilings the reader set against
  // them — and a second pass would be a second answer to the same question.
  const byCategory = getExpenseByCategory(items, samples, settings.timezone, rates, at)

  return {
    monthly,
    yearly,
    active: {
      active: active.length,
      total: items.length,
      expiringSoon: active.filter((item) => !isPausedAt(item, now) && item.daysRemaining >= 0 && item.daysRemaining <= SOON_DAYS).length,
    },
    recentPayments: getRecentPayments(items, samples, settings.timezone, at),
    upcoming: getUpcomingRenewals(items, settings.timezone, at),
    byType: getExpenseByType(items, samples, settings.timezone, rates, at),
    byCategory,
    categoryBudgets: categoryBudgetsOf(byCategory, settings.budgetCategories),
    months: expenseByMonth(samples, settings.timezone, rates, at, TREND_MONTHS),
    daily: dailySpend(samples, settings.timezone, rates, at),
    timezone: settings.timezone,
    scheduler: history[0] ?? null,
    history,
    budget: {
      limit: settings.budgetMonthly,
      amount: monthly.amount,
      // Only an over-budget month is worth a colour, and a limit of 0 is a real one, not an absence.
      over: settings.budgetMonthly !== null && settings.budgetMonthly > 0 && monthly.amount > settings.budgetMonthly,
    },
    yearlyBudget: yearlyBudgetOf(yearly, settings.budgetYearly, settings.timezone, at),
    committedYearly: annualisedCost(items, rates, now),
    trials: trialsEnding(items, settings.timezone, at),
    priceChanges: findPriceChanges(items, samples),
    rates: {
      source: ratesToday.source,
      at: ratesToday.at,
      base: settings.baseCurrency,
      // A base with no rate means `rateTableFor` could not re-base anything, so the totals below are
      // really CNY while the setting names another currency. Said here rather than hidden there.
      basePriced: hasRate(settings.baseCurrency, cnyRates),
      unpriced: unpricedCurrencies(used, rates),
      pinned: Object.keys(settings.rateOverrides),
      table: rates,
    },
  }
}
