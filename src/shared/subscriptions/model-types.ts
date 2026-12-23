

export const PERIOD_UNITS = ['day', 'week', 'month', 'year'] as const

export type PeriodUnit = (typeof PERIOD_UNITS)[number]

export const SUBSCRIPTION_MODES = ['cycle', 'reset'] as const

export type SubscriptionMode = (typeof SUBSCRIPTION_MODES)[number]

export const CURRENCY_CODES = [
  'CNY',
  'AUD', 'BRL', 'CAD', 'CHF', 'CZK', 'DKK', 'EUR', 'GBP', 'HKD', 'HUF', 'IDR', 'ILS', 'INR', 'ISK',
  'JPY', 'KRW', 'MXN', 'MYR', 'NOK', 'NZD', 'PHP', 'PLN', 'RON', 'SEK', 'SGD', 'THB', 'TRY', 'TWD',
  'USD', 'ZAR',
] as const

export type CurrencyCode = (typeof CURRENCY_CODES)[number]

export type RateOverrides = { [K in Exclude<CurrencyCode, 'CNY'>]?: number }

export const REMINDER_KINDS = ['before_expiry', 'before_trial_end', 'on_expiry', 'after_expiry'] as const

export type ReminderKind = (typeof REMINDER_KINDS)[number]

export const REMINDER_UNITS = ['days', 'hours'] as const

export type ReminderUnit = (typeof REMINDER_UNITS)[number]

export const REPEAT_UNTIL = ['renewed', 'acknowledged', 'never'] as const

export type RepeatUntil = (typeof REPEAT_UNTIL)[number]

export const CHANNEL_KINDS = [
  'inapp',
  'telegram',
  'notifyx',
  'webhook',
  'wechatbot',
  'email',
  'bark',
  'gotify',
  'serverchan',
  'pushplus',
] as const

export type ChannelKind = (typeof CHANNEL_KINDS)[number]

export const PAYMENT_KINDS = ['initial', 'manual', 'auto', 'refund'] as const

export type PaymentKind = (typeof PAYMENT_KINDS)[number]

export const CATEGORY_SEPARATOR = /[/\uFF0C,\s]+/

export interface LabelEntry {
  name: string
  /** `lucide:<ComponentName>`, or empty when nobody chose one. See `identity.ts`. */
  icon: string
  /** A palette hex, or empty when nobody chose one. */
  color: string
}

export const LABEL_KINDS = ['type', 'category'] as const

export type LabelKind = (typeof LABEL_KINDS)[number]

export function isLabelKind(value: unknown): value is LabelKind {
  return value === 'type' || value === 'category'
}

export function labelNamesOf(raw: string | null | undefined, kind: LabelKind): string[] {
  const value = (raw ?? '').trim()
  if (!value) return []
  const parts = kind === 'category' ? value.split(CATEGORY_SEPARATOR) : [value]
  const out: string[] = []
  for (const part of parts) {
    const name = part.trim()
    if (name && !out.includes(name)) out.push(name)
  }
  return out
}

export type SubscriptionStatus = 'active' | 'soon' | 'today' | 'expired' | 'disabled'

export const SOON_DAYS = 7

export const TREND_MONTHS = 12

export const HEAT_WEEKS = 26

export interface DayExpense {
  date: string
  amount: number
}

export const RULES_LIMIT = 10

export const BULK_ACTIONS = ['activate', 'deactivate', 'trash', 'set_category'] as const

export type BulkAction = (typeof BULK_ACTIONS)[number]

export const BULK_LIMIT = 200

export const IMPORT_LIMIT = 500

export const IMPORT_MAX_BYTES = 512 * 1024

export const PAYMENT_LIMIT_MIN = 10

export const PAYMENT_LIMIT_MAX = 1000

export const PAYMENT_LIMIT_DEFAULT = 100

export const NAME_MAX = 120

export const LABEL_MAX = 40

export const NOTES_MAX = 2000

export const PERIOD_VALUE_MAX = 120

export const PERIOD_MULTIPLIER_MAX = 120

export const PAYMENT_NOTE_MAX = 200

export const AMOUNT_MAX = 1_000_000_000

export const RULE_VALUE_MAX = 3650

export const REPEAT_INTERVAL_MAX = 720

export const LOG_RETENTION_MS = 30 * 24 * 60 * 60 * 1000

export const DEDUPE_RETENTION_MS = 48 * 60 * 60 * 1000

export const NOTIFY_LOCALES = ['zh-CN', 'en-US'] as const

export type NotifyLocale = (typeof NOTIFY_LOCALES)[number]

export const DIGEST_FREQUENCIES = ['off', 'daily', 'weekly'] as const

export type DigestFrequency = (typeof DIGEST_FREQUENCIES)[number]

export const DIGEST_HOUR_DEFAULT = 8

export interface SubscriptionExpiry {
  id: string
  name: string
  amount: number | null
  currency: CurrencyCode
  expiryDate: string
  isActive: boolean
}

export interface SubscriptionExpiryPage {
  items: SubscriptionExpiry[]
  nextCursor: string | null
}

export interface SubscriptionItem {
  id: string
  name: string
  customType: string
  category: string
  amount: number | null
  currency: CurrencyCode
  startDate: string | null
  expiryDate: string
  periodValue: number
  periodUnit: PeriodUnit
  subscriptionMode: SubscriptionMode
  useLunar: boolean
  isActive: boolean
  autoRenew: boolean
  notes: string
  lastPaymentDate: string | null
  /** When a free trial stops being free, or null when this is not a trial. */
  trialEndsAt: string | null
  paymentMethod: string
  managementUrl: string
  pausedUntil: string | null
  fixedTerm: boolean
  introPrice: number | null
  /** When this went to the trash, or null while it is live. A trashed row is never in the list. */
  deletedAt: string | null
  createdAt: string
  updatedAt: string

  daysRemaining: number
  hoursRemaining: number
  /** Whole days until a trial starts charging, in the account's own zone. Null when not a trial. */
  trialDaysRemaining: number | null
  nextReminderAt: string | null
  paymentCount: number
  /**
   * What the receipts add up to, kept apart by the currency each was written in.
   *
   * One number was the first shape, and it was wrong the day a reader paid a dollar bill on a yuan plan:
   * `¥1,200 + $60` is not ¥1,260, and the total that said so was neither of the two true answers. The
   * pairs are printed as they are — `formatPaid` joins them — and anything that wants one number has to
   * convert through the rate table and say which one it used.
   */
  paidByCurrency: PaidAmount[]
  reminderRules?: ReminderRule[]
}

export interface PaidAmount {
  currency: CurrencyCode
  amount: number
}

export interface SubscriptionInput {
  name: string
  customType?: string
  category?: string
  amount?: number | null
  currency?: CurrencyCode
  startDate?: string | null
  expiryDate: string
  periodValue?: number
  periodUnit?: PeriodUnit
  subscriptionMode?: SubscriptionMode
  useLunar?: boolean
  isActive?: boolean
  autoRenew?: boolean
  notes?: string
  trialEndsAt?: string | null
  paymentMethod?: string
  managementUrl?: string
  pausedUntil?: string | null
  fixedTerm?: boolean
  introPrice?: number | null
  reminderRules?: ReminderRuleInput[]
}

export interface PaymentRecord {
  id: string
  subscriptionId: string
  paidAt: string
  amount: number
  currency: CurrencyCode
  kind: PaymentKind
  note: string
  periodStart: string | null
  periodEnd: string | null
  periodCount?: number
}

export interface ReminderRule {
  id: string
  type: ReminderKind
  value: number
  unit: ReminderUnit
  repeatInterval: number | null
  repeatUntil: RepeatUntil
  /** When the reader acknowledged this rule for an already-expired subscription, if they ever did. */
  acknowledgedAt: string | null
  isEnabled: boolean
  createdAt: string
}

export interface ReminderRuleInput {
  id?: string
  type?: ReminderKind
  value?: number
  unit?: ReminderUnit
  repeatInterval?: number | null
  repeatUntil?: RepeatUntil
  acknowledgedAt?: string | null
  isEnabled?: boolean
  createdAt?: string
}

export interface SubscriptionSettings {
  timezone: string
  notificationHours: string[]
  digest: DigestFrequency
  digestHour: number
  showLunar: boolean
  paymentHistoryLimit: number
  locale: NotifyLocale
  /** Which currency the dashboard totals are expressed in. Each row still shows its own. */
  baseCurrency: CurrencyCode
  /** What a month of subscriptions is allowed to cost, in the total currency. Null means no budget. */
  budgetMonthly: number | null
  /**
   * What a year of them is allowed to cost, counted against this calendar year's receipts.
   *
   * A separate number rather than twelve times the monthly one, because the plans that bite once a year
   * — the ¥360 office suite, the annual domain — land in one month and make a monthly ceiling useless for
   * them. Null means the reader set no ceiling for the year.
   */
  budgetYearly: number | null
  /**
   * What one category of plans is allowed to cost across this calendar year, by the name the reader gave it.
   *
   * The year rather than the month, because that is the period the dashboard already breaks spending up by
   * — a monthly share of a category would be a second number the reader has to reconcile against the first.
   */
  budgetCategories: CategoryBudgets
  /**
   * Rates the reader pinned, as `1 unit of the currency = N CNY`, used wherever the app converts.
   *
   * Anchored on CNY because that is the direction the feed is asked in and the direction the built-in
   * table is written in; the account's total currency is a separate choice applied afterwards. CNY itself
   * is never pinned — it is the anchor, and pinning it would rescale every other number by a factor the
   * reader would then have to undo by hand.
   */
  rateOverrides: RateOverrides
  /** The last four characters of the inbound token, or empty when none was ever made. */
  inboundTokenHint: string
  calendarTokenHint?: string
}

export const RATE_DECIMALS = 6

export function normalizeRateOverrides(input: unknown): RateOverrides {
  if (!input || typeof input !== 'object') return {}
  const out: Record<string, number> = {}
  for (const [code, value] of Object.entries(input as Record<string, unknown>)) {
    const upper = code.toUpperCase()
    if (!isCurrencyCode(upper) || upper === 'CNY') continue
    const numeric = Number(value)
    if (!Number.isFinite(numeric) || numeric <= 0) continue
    out[upper] = roundRate(numeric)
  }
  return out as RateOverrides
}

export function isRateValue(value: unknown): value is number {
  const numeric = Number(value)
  return Number.isFinite(numeric) && numeric > 0
}

export function roundRate(value: number): number {
  const factor = 10 ** RATE_DECIMALS
  return Math.round(value * factor) / factor
}

export type CategoryBudgets = Readonly<Record<string, number>>

export interface CategoryBudget {
  label: string
  limit: number
  amount: number
  over: boolean
}

export function normalizeBudgetCategories(input: unknown): CategoryBudgets {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return {}
  const out: Record<string, number> = {}
  for (const [name, value] of Object.entries(input as Record<string, unknown>)) {
    const label = name.trim()
    if (!label || label.length > LABEL_MAX) continue
    const numeric = Number(value)
    if (!Number.isFinite(numeric) || numeric <= 0) continue
    out[label] = Math.round(numeric * 100) / 100
  }
  return out
}

export interface ChannelState {
  kind: ChannelKind
  enabled: boolean
  configured: boolean
  hint: string
  config: Record<string, unknown>
  configuredFields: string[]
  lastTestAt: string | null
  lastTestStatus: '' | 'success' | 'failed'
  lastTestError: string
}

export interface PaymentHighlight {
  name: string
  amount: number
  currency: CurrencyCode
  customType: string
  paymentDate: string
  note: string
}

export interface UpcomingRenewal {
  id: string
  name: string
  amount: number
  currency: CurrencyCode
  customType: string
  renewalDate: string
  daysUntilRenewal: number
}

export interface ExpenseShare {
  label: string
  amount: number
  percentage: number
}

export interface MonthExpense {
  /** `YYYY-MM`, so the axis reads the same in either language. */
  month: string
  amount: number
}

export interface NotifyLogEntry {
  id: string
  subscriptionId: string
  subscriptionName: string
  ruleId: string
  channel: ChannelKind
  status: 'success' | 'failed'
  title: string
  body: string
  error: string
  detail: string
  createdAt: string
}

export interface ScheduleLogEntry {
  id: string
  startedAt: string
  finishedAt: string
  timezone: string
  hour: string
  hours: string[]
  inWindow: boolean
  checkedCount: number
  matchedCount: number
  dedupedCount: number
  sentCount: number
  renewedCount: number
  status: 'ok' | 'skipped' | 'error'
  reason: string
  detail: string
}

export type ScheduleLogSummary = Omit<ScheduleLogEntry, 'finishedAt' | 'timezone' | 'hour' | 'hours' | 'detail'>

export interface SubscriptionOverview {
  monthly: { amount: number; trend: number; direction: 'up' | 'down' | 'flat' }
  yearly: { amount: number; monthlyAverage: number }
  active: { active: number; total: number; expiringSoon: number }
  recentPayments: PaymentHighlight[]
  upcoming: UpcomingRenewal[]
  byType: ExpenseShare[]
  byCategory: ExpenseShare[]
  months: MonthExpense[]
  /** The last `HEAT_WEEKS` weeks, day by day, for the grid that shows when the money actually left. */
  daily: DayExpense[]
  timezone: string
  scheduler: ScheduleLogSummary | null
  history: ScheduleLogSummary[]
  /** What this month has cost against the ceiling the reader set. `limit` null means no budget. */
  budget: { limit: number | null; amount: number; over: boolean }
  /**
   * The same question asked of the whole year, and the number that makes a yearly ceiling actionable.
   *
   * `monthsLeft` counts this month as still to run — in October it is three, not two — because October's
   * receipts are not all in yet. `perMonthLeft` is what those months could each spend and still land on
   * the ceiling; null means there is no ceiling to work towards, or it is already spent.
   */
  yearlyBudget: { limit: number | null; amount: number; over: boolean; monthsLeft: number; perMonthLeft: number | null }
  /** The categories the reader capped, each with where its year stands against that cap. */
  categoryBudgets: CategoryBudget[]
  /** What the current plans would cost across a full year if nothing were cancelled. */
  committedYearly: number
  /** Trials still running, soonest first — the ones that turn into a charge. */
  trials: TrialEnding[]
  /** Plans whose last receipt differs from the one before it, most recent first. */
  priceChanges: PriceChange[]
  /**
   * How the money above was converted, and what could not be converted at all.
   *
   * Every total on the dashboard is one currency's number, so the dashboard has to say which one, where
   * the exchange rate came from, and which of the account's currencies were left out for want of a rate.
   * A reader asking "is this live?" has to be answerable from the screen, not from the code.
   */
  rates: {
    /** `feed`: a real day's rates. `approximate`: the built-in table, because nothing could be fetched. */
    source: 'feed' | 'approximate'
    /** When those rates were taken, in epoch milliseconds; null for the built-in table. */
    at: number | null
    /** Which currency every total here is added up in. */
    base: CurrencyCode
    /** Whether that base currency itself has a rate. False means the totals are really in CNY. */
    basePriced: boolean
    /** Codes this account uses that no rate could be found for, so they sit in no total. */
    unpriced: string[]
    /** Codes this account pinned by hand, which beat the feed for that one currency. */
    pinned: string[]
    /**
     * The rates those totals were added with, per unit of the base currency, `1 = base`.
     *
     * Sent because the browser orders and prices the same money the server just totalled: a list that
     * sorted "what costs most per month" at face value would file a $20 plan under a ¥150 one, and the
     * reader would be left wondering which of the two numbers the app believed.
     */
    table: Readonly<Record<string, number>>
  }
}

export interface TrialEnding {
  id: string
  name: string
  endsAt: string
  daysRemaining: number
  /** What it will cost per period once the trial ends, in its own currency. */
  amount: number | null
  currency: CurrencyCode
}

export interface PriceChange {
  id: string
  name: string
  currency: CurrencyCode
  previous: number
  current: number
  /** Percentage, signed. Positive is a rise. */
  change: number
  /** The day the newer receipt was written. */
  at: string
}

export interface SubscriptionBundle {
  items: SubscriptionItem[]
  /** Both registries, so a label's face resolves without a second round trip per subscription. */
  types: LabelEntry[]
  categories: LabelEntry[]
  settings: SubscriptionSettings
  channels: ChannelState[]
  overview: SubscriptionOverview
  /** How many rows are waiting in the trash, so the rail can show a count without fetching them. */
  trashCount: number
}

export interface SubscriptionDetail {
  item: SubscriptionItem
  payments: PaymentRecord[]
  rules: ReminderRule[]
  nextReminder: NextReminder | null
  upcoming: NextReminder[]
  /** What the receipts actually added up to, one entry per year and currency. */
  yearlySpend: YearSpend[]
}

export interface YearSpend {
  year: number
  currency: CurrencyCode
  amount: number
  receipts: number
}

export interface NextReminder {
  ruleId: string
  type: ReminderKind
  value: number
  unit: ReminderUnit
  nextFireTime: string
}

export interface RenewOptions {
  paymentDate?: string
  amount?: number
  periodMultiplier?: number
  note?: string
}

export interface NotifyLogFilter {
  subscriptionId?: string
  channel?: ChannelKind
  status?: 'success' | 'failed'
  since?: string
  until?: string
  limit?: number
}

export const PRESET_RULE_DRAFTS: readonly ReminderRuleInput[] = [
  { type: 'before_expiry', value: 7, unit: 'days' },
  { type: 'before_expiry', value: 3, unit: 'days' },
  { type: 'before_expiry', value: 1, unit: 'days' },
  { type: 'on_expiry', value: 0, unit: 'days' },
]

export function isCurrencyCode(value: unknown): value is CurrencyCode {
  return typeof value === 'string' && (CURRENCY_CODES as readonly string[]).includes(value)
}
