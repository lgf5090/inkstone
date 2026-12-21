/** Usage and statistics routes for the assistant API. */
import { Hono } from 'hono'
import { type AssistantKeyUsage, type AssistantModel, type AssistantUsageDay, type AssistantUsageSlice, type UsageFilter } from '@shared/assistant'
import type { AppBindings } from '../env'
import { dayBefore } from '../assistant/store'
import { store } from './assistant-route-support'
export const usageRoutes = new Hono<AppBindings>()
usageRoutes.get('/usage', async (c) => {
  const s = store(c)
  const settings = await s.getSettings()
  // The reader's own day, which is the key the counters are filed under: a screen that named the server's
  // day would quote a row the quota is not measured against.
  const day = await s.currentUsageDay()
  const [today, week] = await Promise.all([s.todayUsage(), s.usageRange(dayBefore(day, 6), day)])
  return c.json({ day, today, last7Days: week, limits: settings.limits })
})

/**
 * What the assistant has spent, per day and per model.
 *
 * `range` is a window rather than a pair of dates because the screen offers three windows and nothing
 * else: a reader picking "last 30 days" is asking about a window, and a caller free to send arbitrary
 * dates could only ask the same question with more ways to get it wrong.
 *
 * Cost is summed per currency and never across them. A model the reader has not priced is reported as
 * unpriced rather than as free: "no price" and "costs nothing" are different claims, and a total that
 * silently treats one as the other is worse than no total.
 */
usageRoutes.get('/stats', async (c) => {
  const s = store(c)
  const settings = await s.getSettings()
  const asked = c.req.query('range')
  const range = asked === '30' ? 30 : asked === 'all' ? 0 : 7
  const day = await s.currentUsageDay()
  const from = range === 0 ? (await s.firstUsageDay()) ?? day : dayBefore(day, range - 1)
  // A day recorded before the by-model dimension existed has totals and no model rows, which reads as a
  // chart of zeros. The messages are the truth those totals came from, so the missing rows are rebuilt
  // here, on the read that needs them; the write is idempotent and only ever touches past days.
  await s.backfillModelUsage(day)
  // A filter narrows the window to one model, one provider key, or both. `key` is `providerId` or
  // `providerId:keyId`; the key half is empty until a provider carries more than one key.
  const filter: UsageFilter = {}
  const modelParam = c.req.query('model')?.trim()
  if (modelParam) filter.model = modelParam.slice(0, 120)
  const keyParam = c.req.query('key')?.trim()
  if (keyParam) {
    const [providerId, keyId] = keyParam.split(':')
    if (providerId) filter.providerId = providerId.slice(0, 60)
    if (keyId !== undefined) filter.keyId = keyId.slice(0, 60)
  }
  // Only the dimension table can answer a filtered question: the plain day table has no model or key.
  const narrowed = Boolean(filter.model || filter.providerId)
  const [total, days, modelRows, keyRows, seriesRows, periodRows, conversations, models, optionRows] = await Promise.all([
    narrowed ? s.usageRangeIn(from, day, filter) : s.usageRange(from, day),
    narrowed ? s.usageDaysIn(from, day, filter) : s.usageDays(from, day),
    narrowed ? s.modelUsageRangeIn(from, day, filter) : s.modelUsageRange(from, day),
    s.keyUsageRange(from, day),
    s.usageSeries(from, day, filter),
    s.periodUsageRange(from, day),
    s.usageByConversation(from, day),
    s.listModels(),
    // The model picker keeps offering every model in the window even while the window is filtered by
    // one: a list narrowed to the choice already made would strand the reader with no way back.
    narrowed ? s.modelUsageRange(from, day) : Promise.resolve([]),
  ])
  const periods = collectPeriods(periodRows)
  const spend = new Map<string, number>()
  let unpriced = 0
  const byModel = modelRows.map((row) => {
    const base = {
      label: row.modelLabel,
      requests: row.requests,
      inputTokens: row.inputTokens,
      outputTokens: row.outputTokens,
      toolCalls: row.toolCalls,
      errors: row.errors,
    }
    const price = priceUsage(models, row.modelLabel, row.inputTokens, row.outputTokens, row.modelId, periods.model.get(row.modelLabel))
    if (!price) {
      unpriced++
      return { ...base, currency: '', cost: null }
    }
    spend.set(price.currency, (spend.get(price.currency) ?? 0) + price.amount)
    return { ...base, currency: price.currency, cost: price.amount }
  })
  return c.json({
    range: range === 0 ? 'all' : String(range),
    from,
    to: day,
    total,
    days,
    models: byModel,
    keys: foldKeyUsage(keyRows, models, periods.key),
    series: buildUsageSeries(seriesRows, models, periods.dayModel, periods.dayKey),
    // Built from the key rows, which the filter never narrows, so picking one filter cannot empty the
    // other picker.
    modelOptions: [...new Set([
      ...keyRows.map((row) => row.modelLabel),
      ...(narrowed ? optionRows : modelRows).map((row) => row.modelLabel),
    ].filter(Boolean))].sort((left, right) => left.localeCompare(right)),
    conversations,
    spend: [...spend].map(([currency, amount]) => ({ currency, amount })),
    unpricedModels: unpriced,
    generatedAt: Date.now(),
    limits: settings.limits,
  })
})

/**
 * What one model's tokens cost, or null when the reader has not priced it.
 *
 * Null is a claim of its own: an unpriced model is not a free one, and a chart that counted it as zero would
 * understate the bill for exactly the models the reader has not got round to entering. A model that carries a
 * price but no currency is null for the same reason — there is no unit to state the number in, and inventing
 * dollars would total up money in a currency nobody chose.
 *
 * Resolved by id first when the usage row carries one: a model that has been renamed keeps its id, so its
 * history stays priced at its own rate even though the label on those rows is the word it used to answer to.
 */
export function priceUsage(
  models: AssistantModel[],
  label: string,
  inputTokens: number,
  outputTokens: number,
  modelId?: string,
  periods?: PeriodBuckets,
): { currency: string, amount: number } | null {
  const model = (modelId ? models.find((entry) => entry.id === modelId) : undefined)
    ?? models.find((entry) => entry.label === label || entry.model === label)
  if (!model) return null
  const buckets = [...(periods ?? [])]
  const pricedBuckets = buckets.filter(([id]) => {
    const period = model.pricePeriods.find((entry) => entry.id === id)
    return period && (period.inputPrice !== null || period.outputPrice !== null)
  })
  if (model.inputPrice === null && model.outputPrice === null && pricedBuckets.length === 0) return null
  if (!model.priceCurrency) return null
  let amount = 0
  let baseInput = inputTokens
  let baseOutput = outputTokens
  for (const [id, tokens] of buckets) {
    const period = model.pricePeriods.find((entry) => entry.id === id)
    const inputPrice = period?.inputPrice ?? model.inputPrice
    const outputPrice = period?.outputPrice ?? model.outputPrice
    amount += ((inputPrice ?? 0) * tokens.inputTokens + (outputPrice ?? 0) * tokens.outputTokens) / 1_000_000
    baseInput -= tokens.inputTokens
    baseOutput -= tokens.outputTokens
  }
  amount += ((model.inputPrice ?? 0) * Math.max(0, baseInput) + (model.outputPrice ?? 0) * Math.max(0, baseOutput)) / 1_000_000
  return { currency: model.priceCurrency, amount }
}

export type PeriodBuckets = ReadonlyMap<string, { inputTokens: number, outputTokens: number }>

export interface CollectedPeriods {
  /** Whole-window buckets for the by-model totals. */
  model: Map<string, Map<string, { inputTokens: number, outputTokens: number }>>
  /** Whole-window buckets for the by-key totals; a row with no key belongs to no key. */
  key: Map<string, Map<string, { inputTokens: number, outputTokens: number }>>
  /** Per-day buckets for the chart, where each day is priced on its own. */
  dayModel: Map<string, Map<string, { inputTokens: number, outputTokens: number }>>
  /** The same day buckets narrowed to a key, so a key slice is priced on its own tokens. */
  dayKey: Map<string, Map<string, { inputTokens: number, outputTokens: number }>>
}

export const PERIOD_KEY = '\u0000'

export function collectPeriods(rows: Awaited<ReturnType<ReturnType<typeof store>['periodUsageRange']>>): CollectedPeriods {
  const collected: CollectedPeriods = { model: new Map(), key: new Map(), dayModel: new Map(), dayKey: new Map() }
  const add = (
    into: Map<string, Map<string, { inputTokens: number, outputTokens: number }>>,
    key: string,
    row: { periodId: string, inputTokens: number, outputTokens: number },
  ) => {
    const buckets = into.get(key) ?? new Map<string, { inputTokens: number, outputTokens: number }>()
    const bucket = buckets.get(row.periodId) ?? { inputTokens: 0, outputTokens: 0 }
    bucket.inputTokens += row.inputTokens
    bucket.outputTokens += row.outputTokens
    buckets.set(row.periodId, bucket)
    into.set(key, buckets)
  }
  for (const row of rows) {
    add(collected.model, row.modelLabel, row)
    add(collected.dayModel, `${row.day}${PERIOD_KEY}${row.modelLabel}`, row)
    if (row.providerId) {
      add(collected.key, `${row.providerId}${PERIOD_KEY}${row.keyId}${PERIOD_KEY}${row.modelLabel}`, row)
      add(collected.dayKey, `${row.day}${PERIOD_KEY}${row.providerId}${PERIOD_KEY}${row.keyId}${PERIOD_KEY}${row.modelLabel}`, row)
    }
  }
  return collected
}

/** One bar's worth of a day, while the rows are still being folded into it. */
export interface SliceTally {
  id: string
  label: string
  requests: number
  inputTokens: number
  outputTokens: number
  unpriced: boolean
  costs: Map<string, number>
}

export interface DayTally {
  requests: number
  inputTokens: number
  outputTokens: number
  models: Map<string, SliceTally>
  keys: Map<string, SliceTally>
}

/**
 * The window day by day, priced and split both ways.
 *
 * The chart's toggle asks the same days to be grouped by model and by key, so both splits are built here
 * from one set of rows — and the slices are ordered by their whole-window weight rather than per day, or a
 * stack would reorder itself every time a quiet day came round and the chart would be unreadable.
 */
export function buildUsageSeries(
  rows: Awaited<ReturnType<ReturnType<typeof store>['usageSeries']>>,
  models: AssistantModel[],
  dayPeriods: Map<string, Map<string, { inputTokens: number, outputTokens: number }>>,
  dayKeyPeriods: Map<string, Map<string, { inputTokens: number, outputTokens: number }>>,
): AssistantUsageDay[] {
  const byDay = new Map<string, DayTally>()
  const weight = new Map<string, number>()
  for (const row of rows) {
    const tally = byDay.get(row.day) ?? { requests: 0, inputTokens: 0, outputTokens: 0, models: new Map(), keys: new Map() }
    byDay.set(row.day, tally)
    tally.requests += row.requests
    tally.inputTokens += row.inputTokens
    tally.outputTokens += row.outputTokens
    const modelPrice = priceUsage(models, row.modelLabel, row.inputTokens, row.outputTokens, row.modelId,
      dayPeriods.get(`${row.day}${PERIOD_KEY}${row.modelLabel}`))
    // The day is split by model and by key over the same rows, so one unpriced row marks both of its
    // slices.
    foldSlice('m', weight, tally.models, row.modelLabel || '', row.modelLabel, row, modelPrice)
    // A rebuilt history row carries no provider or key, so it belongs to the model split and not to a
    // nameless bar in the key split: the key it was paid with was never recorded, which is the honest
    // reading and not a key called ''.
    if (row.providerId) {
      // The key slice is priced from this key's own buckets. The model buckets include turns that never
      // resolved a key, and charging those to this key would make its bar larger than its tokens.
      const keyPrice = priceUsage(models, row.modelLabel, row.inputTokens, row.outputTokens, row.modelId,
        dayKeyPeriods.get(`${row.day}${PERIOD_KEY}${row.providerId}${PERIOD_KEY}${row.keyId}${PERIOD_KEY}${row.modelLabel}`))
      foldSlice('k', weight, tally.keys, `${row.providerId}:${row.keyId}`, keySliceLabel(row), row, keyPrice)
    }
  }
  const order = (prefix: 'm' | 'k') => (left: SliceTally, right: SliceTally) =>
    (weight.get(`${prefix}:${right.id}`) ?? 0) - (weight.get(`${prefix}:${left.id}`) ?? 0) || left.label.localeCompare(right.label)
  return [...byDay]
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([day, tally]) => ({
      day,
      requests: tally.requests,
      inputTokens: tally.inputTokens,
      outputTokens: tally.outputTokens,
      // The day's own cost is the models' — the key split describes the same money, not more of it.
      costs: sumCosts([...tally.models.values()]),
      models: [...tally.models.values()].sort(order('m')).map(finishSlice),
      keys: [...tally.keys.values()].sort(order('k')).map(finishSlice),
    }))
}

export function foldSlice(
  prefix: 'm' | 'k',
  weight: Map<string, number>,
  into: Map<string, SliceTally>,
  id: string,
  label: string,
  row: { requests: number, inputTokens: number, outputTokens: number },
  price: { currency: string, amount: number } | null,
): void {
  const slice = into.get(id) ?? { id, label, requests: 0, inputTokens: 0, outputTokens: 0, unpriced: false, costs: new Map() }
  into.set(id, slice)
  slice.requests += row.requests
  slice.inputTokens += row.inputTokens
  slice.outputTokens += row.outputTokens
  if (price) slice.costs.set(price.currency, (slice.costs.get(price.currency) ?? 0) + price.amount)
  else if (label) slice.unpriced = true
  const key = `${prefix}:${id}`
  weight.set(key, (weight.get(key) ?? 0) + row.inputTokens + row.outputTokens)
}

export function finishSlice(tally: SliceTally): AssistantUsageSlice {
  return {
    id: tally.id,
    label: tally.label,
    requests: tally.requests,
    inputTokens: tally.inputTokens,
    outputTokens: tally.outputTokens,
    costs: [...tally.costs].map(([currency, amount]) => ({ currency, amount })),
    unpriced: tally.unpriced,
  }
}

/** One currency's entries added up, kept apart rather than summed across: a bill is in one currency. */
export function sumCosts(slices: readonly SliceTally[]): Array<{ currency: string, amount: number }> {
  const out = new Map<string, number>()
  for (const slice of slices) for (const [currency, amount] of slice.costs) out.set(currency, (out.get(currency) ?? 0) + amount)
  return [...out].map(([currency, amount]) => ({ currency, amount }))
}

/** How a key slice is named, spelled the way the usage panel's own key picker spells it. */
export function keySliceLabel(row: { providerLabel: string, keyId: string, keyLabel: string }): string {
  return row.keyId ? `${row.providerLabel} · ${row.keyLabel}` : row.providerLabel
}

/**
 * Folds the per-(key, model) rows into one row per key, pricing each model's tokens as it goes.
 *
 * A key that paid for two models is one row here, because the reader rotates keys and not models — the
 * model split is what the `models` list already answers. Cost is kept per currency and never summed
 * across them, the same rule the model rows follow.
 */
export function foldKeyUsage(
  rows: Awaited<ReturnType<ReturnType<typeof store>['keyUsageRange']>>,
  models: AssistantModel[],
  periods: Map<string, Map<string, { inputTokens: number, outputTokens: number }>>,
): AssistantKeyUsage[] {
  const byKey = new Map<string, AssistantKeyUsage>()
  const spend = new Map<string, Map<string, number>>()
  for (const row of rows) {
    const id = `${row.providerId}\u0000${row.keyId}`
    const entry = byKey.get(id) ?? {
      providerId: row.providerId,
      providerLabel: row.providerLabel,
      keyId: row.keyId,
      keyLabel: row.keyLabel,
      requests: 0,
      inputTokens: 0,
      outputTokens: 0,
      toolCalls: 0,
      errors: 0,
      costs: [],
      unpriced: false,
    }
    entry.requests += row.requests
    entry.inputTokens += row.inputTokens
    entry.outputTokens += row.outputTokens
    entry.toolCalls += row.toolCalls
    entry.errors += row.errors
    byKey.set(id, entry)
    // The key dimension matches models by label — only the model table carries an id — which is the
    // rename limit of this view. A model with no price at all is reported as unpriced rather than free.
    const price = priceUsage(models, row.modelLabel, row.inputTokens, row.outputTokens, undefined,
      periods.get(`${row.providerId}${PERIOD_KEY}${row.keyId}${PERIOD_KEY}${row.modelLabel}`))
    if (!price) {
      // Only a row that names a model can be unpriced. A bare request charge carries no model and
      // prices nothing, so it must not mark the whole key as unpriced.
      if (row.modelLabel) entry.unpriced = true
      continue
    }
    const perCurrency = spend.get(id) ?? new Map<string, number>()
    perCurrency.set(price.currency, (perCurrency.get(price.currency) ?? 0) + price.amount)
    spend.set(id, perCurrency)
  }
  for (const [id, perCurrency] of spend) {
    const entry = byKey.get(id)
    if (entry) entry.costs = [...perCurrency].map(([currency, amount]) => ({ currency, amount }))
  }
  return [...byKey.values()].sort((left, right) => (right.inputTokens + right.outputTokens) - (left.inputTokens + left.outputTokens))
}
