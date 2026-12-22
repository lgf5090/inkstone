/** Shared access, rate and presentation helpers for subscription tool modules. */
import { ToolError, type ToolContext } from './tool-contract'
import { loadRates } from '../subscriptions/overview'
import { applyRateOverrides, rateTableFor, type RateTable } from '@shared/subscriptions/currency'
import { loadSettings } from '../subscriptions/settings'
import { SubscriptionsStore, storeContext, type StoreContext } from '../subscriptions/store'
import { RULES_LIMIT, type ReminderRuleInput, type SubscriptionDetail, type SubscriptionItem, type SubscriptionSettings } from '@shared/subscriptions/model'
import { formatLocalDate } from '@shared/subscriptions/time'

export async function subscriptionAccess(ctx: ToolContext): Promise<{ store: SubscriptionsStore; context: StoreContext; settings: Awaited<ReturnType<typeof loadSettings>> }> {
  const settings = await loadSettings(ctx.env.DB, ctx.store.userId)
  return {
    store: new SubscriptionsStore(ctx.env.DB, ctx.store.userId),
    context: storeContext(settings),
    settings,
  }
}

/**
 * The rate table the account's own money is added up with — the same three steps the dashboard runs:
 * the day's rates against the yuan, this account's pins over them, then re-based to the currency it
 * counts in. A list ordered "by what costs most" has to use that table or it disagrees with the total
 * printed above it.
 */
export async function accountRateTable(ctx: ToolContext, settings: Awaited<ReturnType<typeof loadSettings>>): Promise<RateTable> {
  const { table } = await loadRates(ctx.env)
  return rateTableFor(applyRateOverrides(table, settings.rateOverrides), settings.baseCurrency)
}

/**
 * What the settings look like to the model, in the words the reader would use back.
 *
 * The inbound token hint is left out on purpose: it is a fragment of a credential, and a tool result
 * travels to the model provider with the rest of the turn. Each ceiling carries a sentence for its own
 * absence, because "no ceiling" is an answer the account gave and not a field the tool forgot.
 */
export function presentSettings(settings: SubscriptionSettings): Record<string, unknown> {
  return {
    timezone: settings.timezone,
    notificationHours: settings.notificationHours,
    showLunar: settings.showLunar,
    paymentHistoryLimit: settings.paymentHistoryLimit,
    locale: settings.locale,
    baseCurrency: settings.baseCurrency,
    budgetMonthly: settings.budgetMonthly,
    budgetNote: settings.budgetMonthly === null
      ? 'No monthly ceiling is set, so the dashboard never calls a month over budget.'
      : undefined,
    budgetYearly: settings.budgetYearly,
    budgetYearlyNote: settings.budgetYearly === null
      ? 'No yearly ceiling is set, so the dashboard never calls a year over budget.'
      : undefined,
    budgetCategories: settings.budgetCategories,
    categoryBudgetsNote: Object.keys(settings.budgetCategories).length === 0
      ? 'No category is capped, so the dashboard sets no ceiling on any part of the year.'
      : undefined,
    rateOverrides: settings.rateOverrides,
    ratesNote: Object.keys(settings.rateOverrides).length === 0
      ? 'No rate is pinned, so every total converts at the daily exchange feed.'
      : undefined,
  }
}

/** What a subscription looks like to the model: the fields a question about money or dates actually needs. */
export function presentSubscription(item: SubscriptionItem, timezone: string): Record<string, unknown> {
  return {
    id: item.id,
    name: item.name,
    type: item.customType,
    category: item.category,
    amount: item.amount,
    currency: item.currency,
    period: `${item.periodValue} ${item.periodUnit}`,
    expiryDate: formatLocalDate(item.expiryDate, timezone, 'date'),
    startDate: item.startDate ? formatLocalDate(item.startDate, timezone, 'date') : null,
    trialEndsAt: item.trialEndsAt ? formatLocalDate(item.trialEndsAt, timezone, 'date') : null,
    useLunar: item.useLunar,
    daysRemaining: item.daysRemaining,
    isActive: item.isActive,
    autoRenew: item.autoRenew,
    // Per currency, because the receipts are: a plan paid in two currencies has two answers to "what
    // have I spent on it", and adding them would be a number that means nothing.
    paidByCurrency: item.paidByCurrency,
    paymentCount: item.paymentCount,
    nextReminderAt: item.nextReminderAt,
  }
}

/**
 * The reminder shorthand, in both directions.
 *
 * A tool argument that is an array of objects would need `FieldSpec` to grow an array kind, and the model
 * would need to get three nested fields right per rule. `7d,3d,1d,on` is one string it can write from
 * what the reader said, and anything it cannot express is refused with the accepted shapes named back.
 */
export function parseReminderSpec(spec: string): ReminderRuleInput[] {
  const tokens = spec.split(',').map((token) => token.trim()).filter(Boolean)
  if (tokens.length > RULES_LIMIT) throw new ToolError(`That is ${tokens.length} rules; one subscription carries at most ${RULES_LIMIT}.`)
  return tokens.map((token): ReminderRuleInput => {
    if (token === 'on') return { type: 'on_expiry', value: 0, unit: 'days', isEnabled: true }
    const after = /^after:?(\d+)$/.exec(token)
    if (after) return { type: 'after_expiry', value: 0, unit: 'days', repeatInterval: Number(after[1]), isEnabled: true }
    const ahead = /^(\d+)([dh])$/.exec(token)
    if (ahead) {
      return {
        type: 'before_expiry',
        value: Number(ahead[1]),
        unit: ahead[2] === 'h' ? 'hours' : 'days',
        isEnabled: true,
      }
    }
    throw new ToolError(`"${token}" is not a reminder. Use "7d", "12h", "on" or "after:24".`)
  })
}

/** A subscription by id or by the name the reader used. Ambiguity is answered, never guessed at. */
export async function resolveSubscriptionOrThrow(ref: unknown, ctx: ToolContext): Promise<Awaited<ReturnType<typeof subscriptionAccess>> & { detail: SubscriptionDetail }> {
  const access = await subscriptionAccess(ctx)
  const wanted = String(ref).trim()
  const direct = await access.store.get(wanted, access.context)
  if (direct) return { ...access, detail: direct }
  const items = await access.store.list(access.context)
  const folded = wanted.toLocaleLowerCase()
  const exact = items.filter((item) => item.name.toLocaleLowerCase() === folded)
  const matches = exact.length ? exact : items.filter((item) => item.name.toLocaleLowerCase().includes(folded))
  if (matches.length === 1) {
    const detail = await access.store.get(matches[0].id, access.context)
    if (detail) return { ...access, detail }
  }
  if (matches.length > 1) {
    throw new ToolError(`"${wanted.slice(0, 80)}" matches ${matches.length} subscriptions: ${matches.slice(0, 5).map((item) => item.name).join(', ')}. Name one exactly.`)
  }
  throw new ToolError(`No subscription matches "${wanted.slice(0, 80)}". List them to find the exact name.`)
}
